import { canProject, type DocumentContent } from '@app/shared';
import { sanitizeLinkProtocols } from '@app/editor-core';
import { Hocuspocus } from '@hocuspocus/server';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { applyUpdate, Doc as YDoc, encodeStateAsUpdate } from 'yjs';
import { prosemirrorJSONToYDoc, prosemirrorToYXmlFragment, yDocToProsemirrorJSON } from 'y-prosemirror';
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
import { documentContentEquivalent, documentDerived, EMPTY_DOC } from './documents.ts';
import { docSchema, parseDocContent } from './doc-schema.ts';
import { AppError } from './errors.ts';
import { extractAndStoreRefs, notifyUsers } from './notify.ts';
import { recordPageVersion } from './page-versions.ts';
import { effectiveRole, projectPeople } from './project-access.ts';
import { refreshIssueSearchVector } from './search-vector.ts';
import { refreshAuth, resolveSession, SESSION_COOKIE } from './sessions.ts';
import type { AuthContext } from './auth.ts';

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

export type CollabContext = {
  user: UserRow;
  sessionId: string;
  documentId: string;
  owner: CollabOwner;
  /** Restore flows record versions explicitly instead of through the store hook. */
  skipPageVersion?: boolean;
  via?: string | null;
};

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

/** Builds the collab context for a document owned by an issue or page. */
export async function collabContext(
  app: FastifyInstance,
  auth: AuthContext,
  documentId: string,
  via: string | null = null,
): Promise<CollabContext> {
  const resolved = await loadOwner(app, `${DOC_NAME_PREFIX}${documentId}`);
  if (!resolved) throw new AppError('NOT_FOUND');
  return {
    user: auth.user,
    sessionId: auth.sessionId,
    documentId: resolved.documentId,
    owner: resolved.owner,
    via,
  };
}

/** Saves a whole document through Hocuspocus so REST and live collaboration share one persistence path. */
export async function replaceDocumentContent(
  app: FastifyInstance,
  context: CollabContext,
  content: DocumentContent,
  version: number,
) {
  const node = parseDocContent(content);
  const [current] = await app.db
    .select({
      id: documents.id,
      content: documents.content,
      version: documents.version,
      updatedAt: documents.updatedAt,
    })
    .from(documents)
    .where(eq(documents.id, context.documentId))
    .limit(1);
  if (!current) throw new AppError('NOT_FOUND');
  if (current.version !== version) throw new AppError('VERSION_CONFLICT');
  if (documentContentEquivalent(current.content, content)) return current;
  const name = `${DOC_NAME_PREFIX}${context.documentId}`;
  const connection = await app.collab.openDirectConnection(name, context);
  try {
    await connection.transact((document) => {
      prosemirrorToYXmlFragment(node, document.getXmlFragment(FRAGMENT));
    });
  } finally {
    await connection.disconnect();
  }
  const [row] = await app.db
    .select({
      id: documents.id,
      content: documents.content,
      version: documents.version,
      updatedAt: documents.updatedAt,
    })
    .from(documents)
    .where(eq(documents.id, context.documentId))
    .limit(1);
  if (!row || row.version <= version) throw new Error('document store failed');
  return row;
}

async function canEdit(
  app: FastifyInstance,
  user: UserRow,
  projectId: string,
): Promise<{ project: ProjectRow } | null> {
  const [project] = await app.db.select().from(projects).where(eq(projects.id, projectId)).limit(1);
  if (!project || project.archivedAt) return null;
  const [member] = await app.db
    .select({ role: projectMembers.role })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, user.id)))
    .limit(1);
  const role = effectiveRole(user, project, member?.role ?? null);
  return role && canProject(role, 'issues.write') ? { project } : null;
}

/**
 * Hocuspocus instance backing collaborative document editing.
 * Documents are keyed `doc:<documents.id>`; the Yjs state is persisted in `documents.ydoc`
 * and mirrored into `documents.content` (ProseMirror JSON) on every debounced store.
 */
export function createCollabServer(app: FastifyInstance) {
  const instance = new Hocuspocus<CollabContext>({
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
      const access = await canEdit(app, session.user, resolved.owner.project.id);
      if (!access) throw new AppError('FORBIDDEN');
      return {
        user: session.user,
        sessionId: session.sessionId,
        documentId: resolved.documentId,
        owner: { ...resolved.owner, project: access.project },
      };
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
      const content = sanitizeLinkProtocols(
        yDocToProsemirrorJSON(document, FRAGMENT) as never,
      ) as DocumentContent;
      const { owner, user, documentId } = context;
      const addedUserIds = await app.db.transaction(async (tx) => {
        const [current] = await tx
          .select({ content: documents.content })
          .from(documents)
          .where(eq(documents.id, documentId))
          .limit(1);
        if (current && documentContentEquivalent(current.content, content)) return null;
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
          const [page] = await tx
            .update(pages)
            .set({ updatedAt: new Date() })
            .where(eq(pages.id, owner.pageId))
            .returning({ title: pages.title });
          if (page && !context.skipPageVersion)
            await recordPageVersion(tx, {
              pageId: owner.pageId,
              title: page.title,
              content,
              authorId: user.id,
              via: context.via ?? null,
            });
        }
        return refs.addedUserIds;
      });

      if (addedUserIds !== null) {
        if (owner.kind === 'issue') {
          app.events.publish({
            type: 'issue.changed',
            projectKey: owner.project.key,
            issueId: owner.issueId,
            source: 'document',
          });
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
      }
    },
  });

  const checking = new Set<object>();
  const dirty = new Set<object>();
  const revalidateConnection = async (connection: {
    context: CollabContext;
    close: (event?: { code: number; reason: string }) => void;
  }) => {
    if (checking.has(connection)) {
      dirty.add(connection);
      return;
    }
    checking.add(connection);
    try {
      const context = connection.context;
      const user = await refreshAuth(app.db, {
        sessionId: context.sessionId,
        user: context.user,
        via: 'session',
      });
      if (!user) {
        connection.close({ code: 4401, reason: 'Unauthorized' });
        return;
      }
      const access = await canEdit(app, user, context.owner.project.id);
      if (!access) {
        connection.close({ code: 4403, reason: 'Forbidden' });
        return;
      }
      context.user = user;
      context.owner.project = access.project;
    } catch (error) {
      app.log.warn({ err: error }, 'collaboration access revalidation failed');
    } finally {
      checking.delete(connection);
      if (dirty.delete(connection)) void revalidateConnection(connection);
    }
  };

  const revokeUnsubscribe = app.events.onRevoke((scope) => {
    for (const document of instance.documents.values()) {
      for (const connection of document.getConnections()) {
        const context = connection.context as CollabContext;
        if (
          ('userId' in scope && scope.userId === context.user.id) ||
          ('sessionId' in scope && scope.sessionId === context.sessionId) ||
          ('projectId' in scope && scope.projectId === context.owner.project.id)
        ) {
          void revalidateConnection(connection as never);
        }
      }
    }
  });
  const revalidateTimer = setInterval(() => {
    for (const document of instance.documents.values()) {
      for (const connection of document.getConnections()) void revalidateConnection(connection as never);
    }
  }, 5 * 60_000);
  app.addHook('onClose', async () => {
    revokeUnsubscribe();
    clearInterval(revalidateTimer);
  });

  return instance;
}
