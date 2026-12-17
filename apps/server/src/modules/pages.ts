import {
  type DocumentContent,
  documentSchema,
  pageDetailsSchema,
  pageInputSchema,
  pageListSchema,
  pageSchema,
  pageSummarySchema,
  pageVersionDetailsSchema,
  pageVersionListSchema,
  saveDocumentInputSchema,
  updatePageInputSchema,
} from '@app/shared';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  attachments,
  documents,
  issuePages,
  issues,
  pages,
  pageVersions,
  projects,
  users,
  type PageRow,
} from '../db/schema.ts';
import { collabContext, replaceDocumentContent } from '../lib/collab.ts';
import { parseDocContent } from '../lib/doc-schema.ts';
import { documentDerived, EMPTY_DOC } from '../lib/documents.ts';
import { AppError } from '../lib/errors.ts';
import { markdownInlineText } from '@app/editor-core';
import { parseMarkdownDocument, serializeDocumentMarkdown } from '../lib/markdown.ts';
import { backlinksOfDocument } from '../lib/notify.ts';
import { accessibleProjectsCondition, lockProject, requireProject } from '../lib/project-access.ts';
import { provenanceOf } from '../lib/auth.ts';
import { recordPageVersion } from '../lib/page-versions.ts';
import { insertTrashItem, snapshotPageTree } from '../lib/trash.ts';
import type { Db, Tx } from '../db/client.ts';

const keyParams = z.object({ key: z.string().min(1).max(10) });
const pageParams = z.object({ pageId: z.uuid() });
const versionParams = z.object({ pageId: z.uuid(), versionId: z.uuid() });

const versionAuthorSelect = {
  authorUserId: users.id,
  authorName: users.name,
  authorDeleted: users.deletedAt,
} as const;

type VersionJoinRow = {
  id: string;
  title: string;
  createdAt: Date;
  via: string | null;
  authorUserId: string | null;
  authorName: string | null;
  authorDeleted: Date | null;
};

function versionDto(row: VersionJoinRow) {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.createdAt.toISOString(),
    via: row.via,
    author: row.authorUserId
      ? { id: row.authorUserId, name: row.authorName!, deleted: row.authorDeleted !== null }
      : null,
  };
}

function toPageDto(row: PageRow) {
  return {
    id: row.id,
    projectId: row.projectId,
    parentId: row.parentId,
    title: row.title,
    icon: row.icon,
    position: row.position,
    documentId: row.documentId,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Pages sharing one parent, ordered the way they are displayed. */
async function siblingsOf(db: Db | Tx, projectId: string, parentId: string | null) {
  const condition =
    parentId === null
      ? and(eq(pages.projectId, projectId), isNull(pages.parentId))
      : and(eq(pages.projectId, projectId), eq(pages.parentId, parentId));
  return db
    .select({ id: pages.id })
    .from(pages)
    .where(condition)
    .orderBy(asc(pages.position), asc(pages.createdAt));
}

/** Writes dense 0..n-1 positions for the given ordered page ids. */
async function writePositions(tx: Tx, orderedIds: string[]) {
  for (const [position, pageId] of orderedIds.entries())
    await tx.update(pages).set({ position }).where(eq(pages.id, pageId));
}

async function loadPage(request: FastifyRequest, pageId: string) {
  const [row] = await request.server.db.select().from(pages).where(eq(pages.id, pageId)).limit(1);
  if (!row) throw new AppError('NOT_FOUND');
  return row;
}

/** Ensures `parentId` is a page in the same project and not the page itself or its descendant. */
async function assertValidParent(db: Db | Tx, page: PageRow, parentId: string | null) {
  if (parentId === null) return;
  if (parentId === page.id) throw new AppError('VALIDATION_ERROR', { field: 'parentId' });
  const [parent] = await db.select().from(pages).where(eq(pages.id, parentId)).limit(1);
  if (!parent || parent.projectId !== page.projectId)
    throw new AppError('VALIDATION_ERROR', { field: 'parentId' });
  // Cycle check: walking up from the parent must never reach the page.
  const seen = new Set<string>([page.id]);
  let cursor: string | null = parent.parentId;
  while (cursor) {
    if (seen.has(cursor)) throw new AppError('VALIDATION_ERROR', { field: 'parentId' });
    seen.add(cursor);
    const [next] = await db
      .select({ parentId: pages.parentId })
      .from(pages)
      .where(eq(pages.id, cursor))
      .limit(1);
    cursor = next?.parentId ?? null;
  }
}

export const pagesRoutes: FastifyPluginAsyncZod = async (app) => {
  const changed = (projectKey: string) => app.events.publish({ type: 'project.changed', projectKey });

  app.get(
    '/projects/:key/pages',
    { schema: { params: keyParams, response: { 200: pageListSchema } } },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.view');
      const rows = await app.db
        .select()
        .from(pages)
        .where(eq(pages.projectId, project.id))
        .orderBy(asc(pages.position), asc(pages.createdAt));
      return { pages: rows.map(toPageDto) };
    },
  );

  app.post(
    '/projects/:key/pages',
    { schema: { params: keyParams, body: pageInputSchema, response: { 200: pageSchema } } },
    async (request) => {
      const { project, user } = await requireProject(request, request.params, 'issues.write');
      const { title, parentId = null, icon = null, content } = request.body;
      if (content) parseDocContent(content);
      const page = await app.db.transaction(async (tx) => {
        await lockProject(tx, project.id);
        if (parentId) {
          const [parent] = await tx.select().from(pages).where(eq(pages.id, parentId)).limit(1);
          if (!parent || parent.projectId !== project.id)
            throw new AppError('VALIDATION_ERROR', { field: 'parentId' });
        }
        const docContent = content ?? EMPTY_DOC;
        const [doc] = await tx
          .insert(documents)
          .values({
            content: docContent,
            ...documentDerived(docContent),
            updatedBy: user.id,
          })
          .returning({ id: documents.id });
        const siblings = await siblingsOf(tx, project.id, parentId);
        const [row] = await tx
          .insert(pages)
          .values({
            projectId: project.id,
            parentId,
            title,
            icon,
            position: siblings.length,
            documentId: doc!.id,
            createdBy: user.id,
          })
          .returning();
        await recordPageVersion(tx, {
          pageId: row!.id,
          title,
          content: docContent,
          authorId: user.id,
          via: provenanceOf(request),
          force: true,
        });
        return row!;
      });
      changed(project.key);
      return toPageDto(page);
    },
  );

  app.get(
    '/pages/:pageId',
    { schema: { params: pageParams, response: { 200: pageDetailsSchema } } },
    async (request) => {
      const page = await loadPage(request, request.params.pageId);
      const { project, user } = await requireProject(request, { id: page.projectId }, 'project.view');
      const [doc] = await app.db
        .select({
          id: documents.id,
          content: documents.content,
          version: documents.version,
          updatedAt: documents.updatedAt,
        })
        .from(documents)
        .where(eq(documents.id, page.documentId))
        .limit(1);
      const [backlinks, linkedIssueRows] = await Promise.all([
        backlinksOfDocument(app.db, page.documentId, user.workspaceRole === 'guest'),
        app.db
          .select({
            key: sql<string>`${projects.key} || '-' || ${issues.number}`,
            title: issues.title,
          })
          .from(issuePages)
          .innerJoin(issues, eq(issues.id, issuePages.issueId))
          .innerJoin(projects, eq(projects.id, issues.projectId))
          .where(and(eq(issuePages.pageId, page.id), accessibleProjectsCondition(user)))
          .orderBy(asc(projects.key), asc(issues.number)),
      ]);
      return {
        page: toPageDto(page),
        document: {
          documentId: doc!.id,
          content: doc!.content,
          version: doc!.version,
          updatedAt: doc!.updatedAt.toISOString(),
        },
        backlinks,
        linkedIssues: linkedIssueRows,
        projectKey: project.key,
      };
    },
  );

  app.get(
    '/pages/:pageId/summary',
    { schema: { params: pageParams, response: { 200: pageSummarySchema } } },
    async (request) => {
      const page = await loadPage(request, request.params.pageId);
      const { project } = await requireProject(request, { id: page.projectId }, 'project.view');
      return { id: page.id, title: page.title, icon: page.icon, projectKey: project.key };
    },
  );

  app.patch(
    '/pages/:pageId',
    { schema: { params: pageParams, body: updatePageInputSchema, response: { 200: pageSchema } } },
    async (request) => {
      const page = await loadPage(request, request.params.pageId);
      const { project, user } = await requireProject(request, { id: page.projectId }, 'issues.write');
      const patch = request.body;
      const updated = await app.db.transaction(async (tx) => {
        await lockProject(tx, project.id);
        const [current] = await tx.select().from(pages).where(eq(pages.id, page.id)).limit(1);
        if (!current) throw new AppError('NOT_FOUND');
        if (patch.title !== undefined && patch.title !== current.title) {
          const [doc] = await tx
            .select({ content: documents.content })
            .from(documents)
            .where(eq(documents.id, current.documentId))
            .limit(1);
          await recordPageVersion(tx, {
            pageId: current.id,
            title: patch.title,
            content: doc?.content ?? {},
            authorId: user.id,
            via: provenanceOf(request),
          });
        }
        const moves = patch.parentId !== undefined || patch.position !== undefined;
        const targetParent = patch.parentId !== undefined ? patch.parentId : current.parentId;
        if (moves) await assertValidParent(tx, current, targetParent);
        const [row] = await tx
          .update(pages)
          .set({
            ...(patch.title !== undefined ? { title: patch.title } : {}),
            ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
            ...(patch.parentId !== undefined ? { parentId: patch.parentId } : {}),
            updatedAt: new Date(),
          })
          .where(eq(pages.id, page.id))
          .returning();
        if (moves) {
          // Place the page at `position` (or append) among its new siblings, then
          // renumber both the old and the new sibling set densely.
          const siblings = (await siblingsOf(tx, current.projectId, targetParent))
            .map((s) => s.id)
            .filter((id) => id !== current.id);
          const index =
            patch.position === undefined ? siblings.length : Math.min(patch.position, siblings.length);
          siblings.splice(index, 0, current.id);
          await writePositions(tx, siblings);
          row!.position = index;
          if (current.parentId !== targetParent) {
            const oldSiblings = (await siblingsOf(tx, current.projectId, current.parentId)).map((s) => s.id);
            await writePositions(tx, oldSiblings);
          }
        }
        return row!;
      });
      changed(project.key);
      return toPageDto(updated);
    },
  );

  app.delete('/pages/:pageId', { schema: { params: pageParams } }, async (request, reply) => {
    const page = await loadPage(request, request.params.pageId);
    const { project, user } = await requireProject(request, { id: page.projectId }, 'issues.write');
    await app.db.transaction(async (tx) => {
      await lockProject(tx, project.id);
      // Collect the whole subtree so children are deleted with their documents.
      const all = await tx
        .select({ id: pages.id, parentId: pages.parentId, documentId: pages.documentId, title: pages.title })
        .from(pages)
        .where(eq(pages.projectId, page.projectId));
      const removed = new Set<string>([page.id]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const row of all)
          if (row.parentId && removed.has(row.parentId) && !removed.has(row.id)) {
            removed.add(row.id);
            grew = true;
          }
      }
      const removedIds = [...removed];
      const attachmentRows = await tx
        .select({ storageKey: attachments.storageKey })
        .from(attachments)
        .where(inArray(attachments.pageId, removedIds));
      const byId = new Map(all.map((row) => [row.id, row]));
      const path = [];
      let cursor: (typeof all)[number] | undefined = byId.get(page.id);
      while (cursor) {
        path.unshift(cursor.title);
        cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
      }
      const documentIds = all.filter((row) => removed.has(row.id)).map((row) => row.documentId);
      const snapshot = await snapshotPageTree(tx, removedIds, page.id);
      await insertTrashItem(tx, {
        projectId: project.id,
        kind: 'page',
        title: page.title,
        label: path.join(' / '),
        deletedBy: user.id,
        snapshot,
        storageKeys: attachmentRows.map((row) => row.storageKey),
      });
      await tx.delete(pages).where(inArray(pages.id, removedIds));
      await tx.delete(documents).where(inArray(documents.id, documentIds));
    });
    changed(project.key);
    return reply.status(204).send();
  });

  /** The page as Markdown: title as H1 followed by the content. */
  app.get('/pages/:pageId/markdown', { schema: { params: pageParams } }, async (request, reply) => {
    const page = await loadPage(request, request.params.pageId);
    const { user } = await requireProject(request, { id: page.projectId }, 'project.view');
    const [doc] = await app.db
      .select({ content: documents.content })
      .from(documents)
      .where(eq(documents.id, page.documentId))
      .limit(1);
    const body = (
      await serializeDocumentMarkdown(app.db, doc!.content as DocumentContent, app.config.APP_URL, user)
    ).trim();
    const markdown = `# ${markdownInlineText(page.title)}\n\n${body ? `${body}\n` : ''}`;
    return reply.type('text/markdown; charset=utf-8').send(markdown);
  });

  app.put(
    '/pages/:pageId/document',
    { schema: { params: pageParams, body: saveDocumentInputSchema, response: { 200: documentSchema } } },
    async (request) => {
      const page = await loadPage(request, request.params.pageId);
      await requireProject(request, { id: page.projectId }, 'issues.write');
      const { content, markdown, version } = request.body;
      const resolved = content ?? parseMarkdownDocument(markdown!);
      const row = await replaceDocumentContent(
        app,
        await collabContext(app, request.auth!, page.documentId, provenanceOf(request)),
        resolved,
        version,
      );
      return {
        documentId: row.id,
        content: row.content,
        version: row.version,
        updatedAt: row.updatedAt.toISOString(),
      };
    },
  );

  app.get(
    '/pages/:pageId/versions',
    { schema: { params: pageParams, response: { 200: pageVersionListSchema } } },
    async (request) => {
      const page = await loadPage(request, request.params.pageId);
      await requireProject(request, { id: page.projectId }, 'project.view');
      const rows = await app.db
        .select({
          id: pageVersions.id,
          title: pageVersions.title,
          createdAt: pageVersions.createdAt,
          via: pageVersions.via,
          ...versionAuthorSelect,
        })
        .from(pageVersions)
        .leftJoin(users, eq(users.id, pageVersions.authorId))
        .where(eq(pageVersions.pageId, page.id))
        .orderBy(desc(pageVersions.createdAt));
      return { versions: rows.map(versionDto) };
    },
  );

  app.get(
    '/pages/:pageId/versions/:versionId',
    { schema: { params: versionParams, response: { 200: pageVersionDetailsSchema } } },
    async (request) => {
      const page = await loadPage(request, request.params.pageId);
      await requireProject(request, { id: page.projectId }, 'project.view');
      const [row] = await app.db
        .select({
          id: pageVersions.id,
          title: pageVersions.title,
          content: pageVersions.content,
          createdAt: pageVersions.createdAt,
          via: pageVersions.via,
          ...versionAuthorSelect,
        })
        .from(pageVersions)
        .leftJoin(users, eq(users.id, pageVersions.authorId))
        .where(and(eq(pageVersions.id, request.params.versionId), eq(pageVersions.pageId, page.id)))
        .limit(1);
      if (!row) throw new AppError('NOT_FOUND');
      return { ...versionDto(row), content: row.content as DocumentContent };
    },
  );

  app.post(
    '/pages/:pageId/versions/:versionId/restore',
    { schema: { params: versionParams, response: { 200: documentSchema } } },
    async (request) => {
      const page = await loadPage(request, request.params.pageId);
      const { project, user } = await requireProject(request, { id: page.projectId }, 'issues.write');
      const [version] = await app.db
        .select()
        .from(pageVersions)
        .where(and(eq(pageVersions.id, request.params.versionId), eq(pageVersions.pageId, page.id)))
        .limit(1);
      if (!version) throw new AppError('NOT_FOUND');
      const [currentDocument] = await app.db
        .select()
        .from(documents)
        .where(eq(documents.id, page.documentId))
        .limit(1);
      if (!currentDocument) throw new AppError('NOT_FOUND');
      // Snapshot the state being replaced, then write the version through the collab-aware
      // path with version recording suppressed — both history entries are inserted explicitly.
      await recordPageVersion(app.db, {
        pageId: page.id,
        title: page.title,
        content: currentDocument.content,
        authorId: user.id,
        via: provenanceOf(request),
        force: true,
      });
      const context = await collabContext(app, request.auth!, page.documentId, provenanceOf(request));
      context.skipPageVersion = true;
      const row = await replaceDocumentContent(
        app,
        context,
        version.content as DocumentContent,
        currentDocument.version,
      );
      await app.db
        .update(pages)
        .set({ title: version.title, updatedAt: new Date() })
        .where(eq(pages.id, page.id));
      await recordPageVersion(app.db, {
        pageId: page.id,
        title: version.title,
        content: row.content,
        authorId: user.id,
        via: provenanceOf(request),
        force: true,
      });
      changed(project.key);
      return {
        documentId: row.id,
        content: row.content,
        version: row.version,
        updatedAt: row.updatedAt.toISOString(),
      };
    },
  );
};
