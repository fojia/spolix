import { canProject, type DocumentContent } from '@app/shared';
import { Hocuspocus } from '@hocuspocus/server';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { applyUpdate, Doc as YDoc, encodeStateAsUpdate } from 'yjs';
import { prosemirrorJSONToYDoc, yDocToProsemirrorJSON } from 'y-prosemirror';
import type { Db } from '../db/client.ts';
import {
  documents,
  issues,
  pages,
  projectMembers,
  projects,
  type ProjectRow,
  type UserRow,
} from '../db/schema.ts';
import { documentDerived, EMPTY_DOC } from './documents.ts';
import { docSchema } from './doc-schema.ts';
import { AppError } from './errors.ts';
import { extractAndStoreRefs, notifyUsers } from './notify.ts';
import { effectiveRole, projectPeople } from './project-access.ts';
import { refreshIssueSearchVector } from './search-vector.ts';
import { resolveSession, SESSION_COOKIE } from './sessions.ts';

/** Fragment name inside the Y.Doc — must match Tiptap Collaboration's `field` option. */
const FRAGMENT = 'default';
export const DOC_NAME_PREFIX = 'doc:';

export type CollabOwner =
  | {
      kind: 'issue';
      issueId: string;
      issueKey: string;
      issueTitle: string;
      project: ProjectRow;
    }
  | { kind: 'page'; pageId: string; pageTitle: string; project: ProjectRow };

export type CollabContext = { user: UserRow; documentId: string; owner: CollabOwner };

type OwnerRow = {
  documentId: string;
  projectId: string | null;
  issueId: string | null;
  issueNumber: number | null;
  issueTitle: string | null;
  pageId: string | null;
  pageTitle: string | null;
};

/** Resolves a `doc:<documentId>` name to the owning issue/page. */
async function resolveDocument(db: Db, documentId: string): Promise<OwnerRow | null> {
  const [row] = await db
    .select({
      documentId: documents.id,
      projectId: sql<string | null>`coalesce(${issues.projectId}, ${pages.projectId})`,
      issueId: issues.id,
      issueNumber: issues.number,
      issueTitle: issues.title,
      pageId: pages.id,
      pageTitle: pages.title,
    })
    .from(documents)
    .leftJoin(issues, eq(issues.documentId, documents.id))
    .leftJoin(pages, eq(pages.documentId, documents.id))
    .where(eq(documents.id, documentId))
    .limit(1);
  return row ?? null;
}

function parseSid(headers: Headers): string | null {
  const cookie = headers.get('cookie');
  if (!cookie) return null;
  for (const part of cookie.split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === SESSION_COOKIE) return rest.join('=') || null;
  }
  return null;
}

async function loadOwner(app: FastifyInstance, documentName: string) {
  if (!documentName.startsWith(DOC_NAME_PREFIX)) return null;
  const documentId = documentName.slice(DOC_NAME_PREFIX.length);
  const row = await resolveDocument(app.db, documentId);
  if (!row?.projectId) return null;
  const [project] = await app.db.select().from(projects).where(eq(projects.id, row.projectId)).limit(1);
  if (!project) return null;
  const owner: CollabOwner = row.issueId
    ? {
        kind: 'issue',
        issueId: row.issueId,
        issueKey: `${project.key}-${row.issueNumber}`,
        issueTitle: row.issueTitle ?? '',
        project,
      }
    : {
        kind: 'page',
        pageId: row.pageId!,
        pageTitle: row.pageTitle ?? '',
        project,
      };
  return { documentId, owner };
}

/**
 * Hocuspocus instance backing collaborative document editing.
 * Documents are keyed `doc:<documents.id>`; the Yjs state is persisted in `documents.ydoc`
 * and mirrored into `documents.content` (ProseMirror JSON) on every debounced store.
 */
export function createCollabServer(app: FastifyInstance) {
  return new Hocuspocus<CollabContext>({
    name: 'app-collab',
    quiet: true,
    debounce: 2_000,
    maxDebounce: 10_000,
    timeout: 30_000,
    async onAuthenticate({ documentName, requestHeaders }) {
      const token = parseSid(requestHeaders);
      const session = token ? await resolveSession(app.db, token) : null;
      if (!session) throw new AppError('UNAUTHORIZED');
      const resolved = await loadOwner(app, documentName);
      if (!resolved) throw new AppError('NOT_FOUND');
      const [member] = await app.db
        .select({ role: projectMembers.role })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, resolved.owner.project.id),
            eq(projectMembers.userId, session.user.id),
          ),
        )
        .limit(1);
      const role = effectiveRole(session.user, resolved.owner.project, member?.role ?? null);
      if (!role || !canProject(role, 'issues.write')) throw new AppError('FORBIDDEN');
      return { user: session.user, documentId: resolved.documentId, owner: resolved.owner };
    },
    async onLoadDocument({ context }) {
      const [doc] = await app.db
        .select({ content: documents.content, ydoc: documents.ydoc })
        .from(documents)
        .where(eq(documents.id, context.documentId))
        .limit(1);
      if (!doc) throw new AppError('NOT_FOUND');
      if (doc.ydoc) {
        const ydoc = new YDoc();
        applyUpdate(ydoc, new Uint8Array(doc.ydoc));
        return ydoc;
      }
      return prosemirrorJSONToYDoc(docSchema, doc.content ?? EMPTY_DOC, FRAGMENT);
    },
    async onStoreDocument({ document, lastContext: context }) {
      const content = yDocToProsemirrorJSON(document, FRAGMENT) as DocumentContent;
      const { owner, user, documentId } = context;
      const addedUserIds = await app.db.transaction(async (tx) => {
        await tx
          .update(documents)
          .set({
            ydoc: encodeStateAsUpdate(document),
            content,
            ...documentDerived(content),
            version: sql`${documents.version} + 1`,
            updatedAt: new Date(),
            updatedBy: user.id,
          })
          .where(eq(documents.id, documentId));

        const people = await projectPeople(tx, owner.project);
        const refs = await extractAndStoreRefs(
          tx,
          { documentId },
          content,
          people,
          owner.kind === 'issue' ? owner.issueId : undefined,
          documentId,
        );

        if (owner.kind === 'issue') {
          await tx.update(issues).set({ updatedAt: new Date() }).where(eq(issues.id, owner.issueId));
          await refreshIssueSearchVector(tx, owner.issueId);
        } else {
          await tx.update(pages).set({ updatedAt: new Date() }).where(eq(pages.id, owner.pageId));
        }
        return refs.addedUserIds;
      });

      if (owner.kind === 'issue') {
        app.events.publish({ type: 'issue.changed', projectKey: owner.project.key, issueId: owner.issueId });
      } else {
        app.events.publish({ type: 'project.changed', projectKey: owner.project.key });
      }

      if (addedUserIds.length) {
        await notifyUsers(app, {
          userIds: addedUserIds,
          type: 'mention',
          issueId: owner.kind === 'issue' ? owner.issueId : null,
          projectId: owner.kind === 'page' ? owner.project.id : null,
          actorId: user.id,
          data: owner.kind === 'page' ? { pageId: owner.pageId, pageTitle: owner.pageTitle } : undefined,
        });
      }
    },
  });
}
