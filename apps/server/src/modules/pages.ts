import {
  documentSchema,
  pageDetailsSchema,
  pageInputSchema,
  pageListSchema,
  pageSchema,
  pageSummarySchema,
  saveDocumentInputSchema,
  updatePageInputSchema,
} from '@app/shared';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { documents, issuePages, issues, pages, projects, type PageRow } from '../db/schema.ts';
import { documentDerived, EMPTY_DOC } from '../lib/documents.ts';
import { AppError } from '../lib/errors.ts';
import { backlinksOfDocument, extractAndStoreRefs, notifyUsers } from '../lib/notify.ts';
import { accessibleProjectsCondition, projectPeople, requireProject } from '../lib/project-access.ts';
import type { Db, Tx } from '../db/client.ts';

const keyParams = z.object({ key: z.string().min(1).max(10) });
const pageParams = z.object({ pageId: z.uuid() });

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
      const page = await app.db.transaction(async (tx) => {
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
      const { project } = await requireProject(request, { id: page.projectId }, 'issues.write');
      const patch = request.body;
      const updated = await app.db.transaction(async (tx) => {
        const moves = patch.parentId !== undefined || patch.position !== undefined;
        const targetParent = patch.parentId !== undefined ? patch.parentId : page.parentId;
        if (moves) await assertValidParent(tx, page, targetParent);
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
          const siblings = (await siblingsOf(tx, page.projectId, targetParent))
            .map((s) => s.id)
            .filter((id) => id !== page.id);
          const index =
            patch.position === undefined ? siblings.length : Math.min(patch.position, siblings.length);
          siblings.splice(index, 0, page.id);
          await writePositions(tx, siblings);
          row!.position = index;
          if (page.parentId !== targetParent) {
            const oldSiblings = (await siblingsOf(tx, page.projectId, page.parentId)).map((s) => s.id);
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
    const { project } = await requireProject(request, { id: page.projectId }, 'issues.write');
    await app.db.transaction(async (tx) => {
      // Collect the whole subtree so children are deleted with their documents.
      const all = await tx
        .select({ id: pages.id, parentId: pages.parentId, documentId: pages.documentId })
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
      const documentIds = all.filter((row) => removed.has(row.id)).map((row) => row.documentId);
      await tx.delete(pages).where(inArray(pages.id, [...removed]));
      await tx.delete(documents).where(inArray(documents.id, documentIds));
    });
    changed(project.key);
    return reply.status(204).send();
  });

  app.put(
    '/pages/:pageId/document',
    { schema: { params: pageParams, body: saveDocumentInputSchema, response: { 200: documentSchema } } },
    async (request) => {
      const page = await loadPage(request, request.params.pageId);
      const { project, user } = await requireProject(request, { id: page.projectId }, 'issues.write');
      const { content, version } = request.body;
      const { row, addedUserIds } = await app.db.transaction(async (tx) => {
        const [updated] = await tx
          .update(documents)
          .set({
            content,
            ...documentDerived(content),
            version: sql`${documents.version} + 1`,
            updatedAt: new Date(),
            updatedBy: user.id,
          })
          .where(and(eq(documents.version, version), eq(documents.id, page.documentId)))
          .returning({
            id: documents.id,
            content: documents.content,
            version: documents.version,
            updatedAt: documents.updatedAt,
          });
        if (!updated) throw new AppError('VERSION_CONFLICT');
        await tx.update(pages).set({ updatedAt: new Date() }).where(eq(pages.id, page.id));
        const people = await projectPeople(tx, project);
        const refs = await extractAndStoreRefs(
          tx,
          { documentId: page.documentId },
          content,
          people,
          undefined,
          page.documentId,
        );
        return { row: updated, addedUserIds: refs.addedUserIds };
      });
      changed(project.key);
      if (addedUserIds.length) {
        await notifyUsers(app, {
          userIds: addedUserIds,
          type: 'mention',
          projectId: project.id,
          actorId: user.id,
          data: { pageId: page.id, pageTitle: page.title },
        });
      }
      return {
        documentId: row.id,
        content: row.content,
        version: row.version,
        updatedAt: row.updatedAt.toISOString(),
      };
    },
  );
};
