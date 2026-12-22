import {
  activitySchema,
  bulkDeleteInputSchema,
  type DocumentContent,
  bulkUpdateInputSchema,
  commentInputSchema,
  commentSchema,
  createIssueInputSchema,
  createLinkInputSchema,
  documentSchema,
  issueDetailsSchema,
  issueSchema,
  linkPageInputSchema,
  moveIssueInputSchema,
  MY_ISSUE_SCOPES,
  myIssueSchema,
  parseIssueKey,
  setWatchInputSchema,
  type ProjectAction,
  saveDocumentInputSchema,
  searchResultSchema,
  updateCommentInputSchema,
  updateIssueInputSchema,
} from '@app/shared';
import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  activity,
  comments,
  documentRefs,
  documents,
  issueLinks,
  issuePages,
  issues,
  issueWatchers,
  pages,
  projects,
  statuses,
  type UserRow,
} from '../db/schema.ts';
import { recordActivity } from '../lib/activity.ts';
import { provenanceOf, requireAuth } from '../lib/auth.ts';
import { loadFieldValues } from '../lib/custom-fields.ts';
import { issueMarkdownSnapshot, parseMarkdownDocument } from '../lib/markdown.ts';
import { collabContext, replaceDocumentContent } from '../lib/collab.ts';
import { parseDocContent } from '../lib/doc-schema.ts';
import { toCommentDto, toIssueDto, type IssueRecord } from '../lib/dto.ts';
import { AppError } from '../lib/errors.ts';
import {
  createIssue,
  deleteIssue,
  findIssue,
  findIssues,
  issueColumns,
  moveIssue,
  updateIssue,
} from '../lib/issues.ts';
import {
  backlinksOf,
  excludeGuests,
  extractAndStoreRefs,
  notifyUsers,
  unwatchIssue,
  watchersOf,
  watchIssue,
} from '../lib/notify.ts';
import {
  accessibleProjectsCondition,
  assertProjectWritable,
  projectPeople,
  requireProject,
} from '../lib/project-access.ts';

const keyParams = z.object({ key: z.string().min(1).max(10) });
const issueParams = z.object({ issueKey: z.string().min(3).max(25) });
const commentParams = issueParams.extend({ commentId: z.uuid() });
const linkParams = issueParams.extend({ linkId: z.uuid() });
const pageLinkParams = issueParams.extend({ pageId: z.uuid() });

async function requireIssue(request: FastifyRequest, issueKey: string, action: ProjectAction) {
  const parsed = parseIssueKey(issueKey);
  if (!parsed) throw new AppError('NOT_FOUND');
  const access = await requireProject(request, { key: parsed.projectKey }, action);
  const issue = await findIssue(request.server.db, access.project.id, parsed.number);
  return { ...access, issue };
}

export const issuesRoutes: FastifyPluginAsyncZod = async (app) => {
  const issueChanged = (projectKey: string, issueId: string, created = false) =>
    app.events.publish({ type: 'issue.changed', projectKey, issueId, ...(created && { created: true }) });

  const TRACKED_FIELDS = [
    'title',
    'typeId',
    'statusId',
    'priority',
    'assigneeId',
    'sprintId',
    'parentId',
    'estimate',
    'dueDate',
    'labelIds',
  ] as const;

  /** Notifies watchers about tracked field changes and the new assignee about assignment. */
  async function notifyIssueUpdated(before: IssueRecord, after: IssueRecord, actorId: string) {
    const changed = TRACKED_FIELDS.filter((f) => JSON.stringify(before[f]) !== JSON.stringify(after[f]));
    if (!changed.length) return;
    const data = { changes: changed };
    if (after.assigneeId && after.assigneeId !== before.assigneeId && after.assigneeId !== actorId) {
      await notifyUsers(app, {
        userIds: [after.assigneeId],
        type: 'assigned',
        issueId: after.id,
        actorId,
        data,
      });
    }
    const watchers = await watchersOf(app.db, after.id);
    const recipients = watchers.filter((id) => id !== actorId && id !== after.assigneeId);
    if (recipients.length) {
      await notifyUsers(app, {
        userIds: recipients,
        type: 'issue.updated',
        issueId: after.id,
        actorId,
        data,
      });
    }
  }

  app.post(
    '/projects/:key/issues',
    { schema: { params: keyParams, body: createIssueInputSchema, response: { 200: issueSchema } } },
    async (request) => {
      const { project, user } = await requireProject(request, request.params, 'issues.write');
      const { issue, mentionedUserIds } = await app.db.transaction((tx) =>
        createIssue(tx, project, user.id, request.body, provenanceOf(request)),
      );
      issueChanged(project.key, issue.id, true);
      if (mentionedUserIds.length) {
        await notifyUsers(app, {
          userIds: mentionedUserIds,
          type: 'mention',
          issueId: issue.id,
          actorId: user.id,
        });
      }
      if (issue.assigneeId && issue.assigneeId !== user.id) {
        await notifyUsers(app, {
          userIds: [issue.assigneeId],
          type: 'assigned',
          issueId: issue.id,
          actorId: user.id,
        });
      }
      return toIssueDto(issue);
    },
  );

  app.get(
    '/issues/:issueKey',
    { schema: { params: issueParams, response: { 200: issueDetailsSchema } } },
    async (request) => {
      const { issue, user } = await requireIssue(request, request.params.issueKey, 'project.view');
      const [[doc], children, parentRows, outward, inward, watcherRows, backlinkRows] = await Promise.all([
        app.db
          .select({
            id: documents.id,
            content: documents.content,
            version: documents.version,
            updatedAt: documents.updatedAt,
          })
          .from(documents)
          .innerJoin(issues, eq(issues.documentId, documents.id))
          .where(eq(issues.id, issue.id)),
        findIssues(app.db, eq(issues.parentId, issue.id)),
        issue.parentId ? findIssues(app.db, eq(issues.id, issue.parentId)) : Promise.resolve([]),
        linkedIssues(issue.id, 'outward', user),
        linkedIssues(issue.id, 'inward', user),
        app.db
          .select({ userId: issueWatchers.userId })
          .from(issueWatchers)
          .where(eq(issueWatchers.issueId, issue.id)),
        backlinksOf(app.db, issue.id, user),
      ]);
      const parent = parentRows[0];
      const watchers = watcherRows.map((w) => w.userId);
      const fieldValues = await loadFieldValues(app.db, [issue.id]);

      const sources = new Map<string, Set<'linked' | 'mentioned' | 'mentions'>>();
      const addSource = (pageId: string, source: 'linked' | 'mentioned' | 'mentions') => {
        const set = sources.get(pageId) ?? new Set();
        set.add(source);
        sources.set(pageId, set);
      };
      const [linkedPageRows, mentionedPageRows] = await Promise.all([
        app.db.select({ pageId: issuePages.pageId }).from(issuePages).where(eq(issuePages.issueId, issue.id)),
        app.db
          .select({ pageId: pages.id })
          .from(documentRefs)
          .innerJoin(pages, eq(pages.documentId, documentRefs.refId))
          .where(
            and(
              eq(documentRefs.refType, 'document'),
              or(
                eq(documentRefs.documentId, doc!.id),
                inArray(
                  documentRefs.commentId,
                  app.db
                    .select({ id: comments.id })
                    .from(comments)
                    .where(
                      and(
                        eq(comments.issueId, issue.id),
                        user.workspaceRole === 'guest' ? eq(comments.internal, false) : undefined,
                      ),
                    ),
                ),
              ),
            ),
          ),
      ]);
      for (const row of linkedPageRows) addSource(row.pageId, 'linked');
      for (const row of mentionedPageRows) addSource(row.pageId, 'mentioned');
      for (const link of backlinkRows)
        if (link.kind === 'page_document' && link.pageId) addSource(link.pageId, 'mentions');
      const pageIds = [...sources.keys()];
      const pageRows = pageIds.length
        ? await app.db
            .select({ id: pages.id, title: pages.title, icon: pages.icon, projectKey: projects.key })
            .from(pages)
            .innerJoin(projects, eq(projects.id, pages.projectId))
            .where(and(inArray(pages.id, pageIds), accessibleProjectsCondition(user)))
        : [];
      const issuePageRefs = pageRows.map((row) => ({
        pageId: row.id,
        title: row.title,
        icon: row.icon,
        projectKey: row.projectKey,
        sources: [...sources.get(row.id)!],
      }));
      return {
        issue: { ...toIssueDto(issue), customValues: fieldValues.get(issue.id) ?? {} },
        document: {
          documentId: doc!.id,
          content: doc!.content,
          version: doc!.version,
          updatedAt: doc!.updatedAt.toISOString(),
        },
        parent: parent ? { id: parent.id, key: parent.key, title: parent.title } : null,
        children: children.map(toIssueDto),
        links: [...outward, ...inward],
        watchers,
        watchedByMe: watchers.includes(user.id),
        backlinks: backlinkRows,
        pages: issuePageRefs,
      };
    },
  );

  /** Links to issues in projects the user can't access are hidden. */
  async function linkedIssues(issueId: string, direction: 'outward' | 'inward', user: UserRow) {
    const [self, other] =
      direction === 'outward'
        ? [issueLinks.sourceId, issueLinks.targetId]
        : [issueLinks.targetId, issueLinks.sourceId];
    const rows = await app.db
      .select({
        id: issueLinks.id,
        type: issueLinks.type,
        issueId: issues.id,
        key: sql<string>`${projects.key} || '-' || ${issues.number}`,
        title: issues.title,
        statusId: issues.statusId,
      })
      .from(issueLinks)
      .innerJoin(issues, eq(issues.id, other))
      .innerJoin(projects, eq(projects.id, issues.projectId))
      .where(and(eq(self, issueId), accessibleProjectsCondition(user)))
      .orderBy(asc(issueLinks.createdAt));
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      direction,
      issue: { id: r.issueId, key: r.key, title: r.title, statusId: r.statusId },
    }));
  }

  app.patch(
    '/issues/:issueKey',
    { schema: { params: issueParams, body: updateIssueInputSchema, response: { 200: issueSchema } } },
    async (request) => {
      const { issue, project, user } = await requireIssue(request, request.params.issueKey, 'issues.write');
      const updated = await app.db.transaction((tx) =>
        updateIssue(tx, project, user.id, issue, request.body, { via: provenanceOf(request) }),
      );
      issueChanged(project.key, issue.id);
      await notifyIssueUpdated(issue, updated, user.id);
      return toIssueDto(updated);
    },
  );

  app.post(
    '/issues/:issueKey/move',
    { schema: { params: issueParams, body: moveIssueInputSchema, response: { 200: issueSchema } } },
    async (request) => {
      const { issue, project, user } = await requireIssue(request, request.params.issueKey, 'issues.write');
      const updated = await app.db.transaction((tx) =>
        moveIssue(tx, project, user.id, issue, request.body, provenanceOf(request)),
      );
      issueChanged(project.key, issue.id);
      await notifyIssueUpdated(issue, updated, user.id);
      return toIssueDto(updated);
    },
  );

  app.post(
    '/projects/:key/issues/bulk',
    {
      schema: {
        params: keyParams,
        body: bulkUpdateInputSchema,
        response: { 200: z.object({ issues: z.array(issueSchema) }) },
      },
    },
    async (request) => {
      const { project, user } = await requireProject(request, request.params, 'issues.write');
      const pairs = await app.db.transaction(async (tx) => {
        const current = await findIssues(
          tx,
          and(eq(issues.projectId, project.id), inArray(issues.id, request.body.ids)),
        );
        if (current.length !== new Set(request.body.ids).size) throw new AppError('NOT_FOUND');
        const updated = [];
        for (const issue of current) {
          updated.push({
            before: issue,
            after: await updateIssue(tx, project, user.id, issue, request.body.patch, {
              via: provenanceOf(request),
            }),
          });
        }
        return updated;
      });
      for (const { before, after } of pairs) {
        issueChanged(project.key, after.id);
        await notifyIssueUpdated(before, after, user.id);
      }
      return { issues: pairs.map((p) => toIssueDto(p.after)) };
    },
  );

  app.post(
    '/projects/:key/issues/bulk-delete',
    {
      schema: {
        params: keyParams,
        body: bulkDeleteInputSchema,
        response: { 200: z.object({ deleted: z.number() }) },
      },
    },
    async (request) => {
      const { project, user } = await requireProject(request, request.params, 'issues.write');
      const deleted = await app.db.transaction(async (tx) => {
        const current = await findIssues(
          tx,
          and(eq(issues.projectId, project.id), inArray(issues.id, request.body.ids)),
        );
        if (current.length !== new Set(request.body.ids).size) throw new AppError('NOT_FOUND');
        const deletedIds = new Set<string>();
        const keys: Record<string, string> = {};
        const storageKeys: string[] = [];
        for (const issue of current) {
          // A parent selected together with its subtask deletes it once via the cascade.
          if (deletedIds.has(issue.id)) continue;
          const result = await deleteIssue(tx, project, user.id, issue, provenanceOf(request));
          for (const id of result.ids) deletedIds.add(id);
          Object.assign(keys, result.keys);
          storageKeys.push(...result.storageKeys);
        }
        return { ids: [...deletedIds], keys, storageKeys };
      });
      for (const issueId of deleted.ids)
        app.events.publish({
          type: 'issue.deleted',
          projectKey: project.key,
          issueId,
          issueKey: deleted.keys[issueId],
        });
      return { deleted: deleted.ids.length };
    },
  );

  app.delete('/issues/:issueKey', { schema: { params: issueParams } }, async (request, reply) => {
    const { issue, project, user } = await requireIssue(request, request.params.issueKey, 'issues.write');
    const deleted = await app.db.transaction((tx) =>
      deleteIssue(tx, project, user.id, issue, provenanceOf(request)),
    );
    for (const issueId of deleted.ids)
      app.events.publish({
        type: 'issue.deleted',
        projectKey: project.key,
        issueId,
        issueKey: deleted.keys[issueId],
      });
    return reply.status(204).send();
  });

  // ---------- Document ----------

  app.put(
    '/issues/:issueKey/document',
    { schema: { params: issueParams, body: saveDocumentInputSchema, response: { 200: documentSchema } } },
    async (request) => {
      const access = await requireIssue(request, request.params.issueKey, 'issues.write');
      const { issue } = access;
      const { content, markdown, version } = request.body;
      const resolved = content ?? parseMarkdownDocument(markdown!);
      const [owner] = await app.db
        .select({ documentId: issues.documentId })
        .from(issues)
        .where(eq(issues.id, issue.id))
        .limit(1);
      const row = await replaceDocumentContent(
        app,
        await collabContext(app, request.auth!, owner!.documentId),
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

  /** Self-contained Markdown snapshot of the issue: properties, description, relations and comments. */
  app.get('/issues/:issueKey/markdown', { schema: { params: issueParams } }, async (request, reply) => {
    const { issue, user } = await requireIssue(request, request.params.issueKey, 'project.view');
    const [[doc], fieldValues] = await Promise.all([
      app.db
        .select({ content: documents.content })
        .from(documents)
        .innerJoin(issues, eq(issues.documentId, documents.id))
        .where(eq(issues.id, issue.id)),
      loadFieldValues(app.db, [issue.id]),
    ]);
    const markdown = await issueMarkdownSnapshot(
      app.db,
      issue,
      user,
      doc!.content as DocumentContent,
      app.config.APP_URL,
      fieldValues.get(issue.id) ?? {},
    );
    return reply.type('text/markdown; charset=utf-8').send(markdown);
  });

  // ---------- Comments ----------

  app.get(
    '/issues/:issueKey/comments',
    { schema: { params: issueParams, response: { 200: z.object({ comments: z.array(commentSchema) }) } } },
    async (request) => {
      const { issue, user } = await requireIssue(request, request.params.issueKey, 'project.view');
      const rows = await app.db
        .select()
        .from(comments)
        .where(
          and(
            eq(comments.issueId, issue.id),
            user.workspaceRole === 'guest' ? eq(comments.internal, false) : undefined,
          ),
        )
        .orderBy(asc(comments.createdAt));
      return { comments: rows.map(toCommentDto) };
    },
  );

  app.post(
    '/issues/:issueKey/comments',
    { schema: { params: issueParams, body: commentInputSchema, response: { 200: commentSchema } } },
    async (request) => {
      const { issue, project, user } = await requireIssue(request, request.params.issueKey, 'issues.write');
      const internal = request.body.internal ?? false;
      if (internal && user.workspaceRole === 'guest') throw new AppError('FORBIDDEN');
      parseDocContent(request.body.body, 'body');
      const { comment, mentioned, commentRecipients } = await app.db.transaction(async (tx) => {
        const [created] = await tx
          .insert(comments)
          .values({ issueId: issue.id, authorId: user.id, body: request.body.body, internal })
          .returning();
        await recordActivity(tx, {
          projectId: project.id,
          issueId: issue.id,
          actorId: user.id,
          action: 'comment.created',
          via: provenanceOf(request),
          payload: { commentId: created!.id, ...(internal ? { internal: true } : {}) },
        });
        // Commenters watch the issue; mentions and issue keys become references.
        await watchIssue(tx, issue.id, user.id);
        const people = await projectPeople(tx, project);
        const refs = await extractAndStoreRefs(
          tx,
          { commentId: created!.id },
          request.body.body,
          people,
          issue.id,
        );
        const watchers = await watchersOf(tx, issue.id);
        const recipients = new Set(watchers);
        if (issue.assigneeId) recipients.add(issue.assigneeId);
        if (issue.reporterId) recipients.add(issue.reporterId);
        for (const id of refs.addedUserIds) recipients.delete(id);
        recipients.delete(user.id);
        const mentioned = internal ? await excludeGuests(tx, refs.addedUserIds) : refs.addedUserIds;
        const commentRecipients = internal ? await excludeGuests(tx, recipients) : [...recipients];
        return {
          comment: created!,
          mentioned,
          commentRecipients,
        };
      });
      app.events.publish({
        type: 'comments.changed',
        projectKey: project.key,
        issueId: issue.id,
        commentId: comment.id,
        action: 'created',
        internal: comment.internal,
      });
      if (mentioned.length) {
        await notifyUsers(app, {
          userIds: mentioned,
          type: 'mention',
          issueId: issue.id,
          commentId: comment.id,
          actorId: user.id,
        });
      }
      if (commentRecipients.length) {
        await notifyUsers(app, {
          userIds: commentRecipients,
          type: 'comment',
          issueId: issue.id,
          commentId: comment.id,
          actorId: user.id,
        });
      }
      return toCommentDto(comment);
    },
  );

  app.patch(
    '/issues/:issueKey/comments/:commentId',
    { schema: { params: commentParams, body: updateCommentInputSchema, response: { 200: commentSchema } } },
    async (request) => {
      const { issue, project, user } = await requireIssue(request, request.params.issueKey, 'issues.write');
      const [current] = await app.db
        .select()
        .from(comments)
        .where(and(eq(comments.id, request.params.commentId), eq(comments.issueId, issue.id)));
      if (!current || (user.workspaceRole === 'guest' && current.internal)) throw new AppError('NOT_FOUND');
      if (current.authorId !== user.id) throw new AppError('NOT_AUTHOR');
      parseDocContent(request.body.body, 'body');
      const mentioned = await app.db.transaction(async (tx) => {
        await tx
          .update(comments)
          .set({ body: request.body.body, editedAt: new Date() })
          .where(eq(comments.id, current.id));
        const people = await projectPeople(tx, project);
        const refs = await extractAndStoreRefs(
          tx,
          { commentId: current.id },
          request.body.body,
          people,
          issue.id,
        );
        return current.internal ? excludeGuests(tx, refs.addedUserIds) : refs.addedUserIds;
      });
      app.events.publish({
        type: 'comments.changed',
        projectKey: project.key,
        issueId: issue.id,
        commentId: current.id,
        action: 'updated',
        internal: current.internal,
      });
      if (mentioned.length) {
        await notifyUsers(app, {
          userIds: mentioned,
          type: 'mention',
          issueId: issue.id,
          commentId: current.id,
          actorId: user.id,
        });
      }
      const [row] = await app.db.select().from(comments).where(eq(comments.id, current.id));
      return toCommentDto(row!);
    },
  );

  app.delete(
    '/issues/:issueKey/comments/:commentId',
    { schema: { params: commentParams } },
    async (request, reply) => {
      const { issue, project, user, role } = await requireIssue(
        request,
        request.params.issueKey,
        'issues.write',
      );
      const [current] = await app.db
        .select()
        .from(comments)
        .where(and(eq(comments.id, request.params.commentId), eq(comments.issueId, issue.id)));
      if (!current || (user.workspaceRole === 'guest' && current.internal)) throw new AppError('NOT_FOUND');
      if (current.authorId !== user.id && role !== 'admin') throw new AppError('NOT_AUTHOR');
      await app.db.delete(comments).where(eq(comments.id, current.id));
      app.events.publish({
        type: 'comments.changed',
        projectKey: project.key,
        issueId: issue.id,
        commentId: current.id,
        action: 'deleted',
        internal: current.internal,
      });
      return reply.status(204).send();
    },
  );

  // ---------- Links ----------

  app.post(
    '/issues/:issueKey/links',
    { schema: { params: issueParams, body: createLinkInputSchema } },
    async (request, reply) => {
      const { issue, project, user } = await requireIssue(request, request.params.issueKey, 'issues.write');
      const target = await requireIssue(request, request.body.targetKey, 'project.view').catch(() => {
        throw new AppError('INVALID_REFERENCE', { field: 'target' });
      });
      assertProjectWritable(target.project);
      if (target.issue.id === issue.id) throw new AppError('INVALID_REFERENCE', { field: 'target' });
      const created = await app.db.transaction(async (tx) => {
        const rows = await tx
          .insert(issueLinks)
          .values({ sourceId: issue.id, targetId: target.issue.id, type: request.body.type })
          .onConflictDoNothing()
          .returning({ id: issueLinks.id });
        if (!rows.length) return false;
        await recordActivity(tx, {
          projectId: project.id,
          issueId: issue.id,
          actorId: user.id,
          action: 'link.added',
          via: provenanceOf(request),
          payload: { type: request.body.type, target: target.issue.key },
        });
        return true;
      });
      if (created) {
        issueChanged(project.key, issue.id);
        issueChanged(target.project.key, target.issue.id);
      }
      return reply.status(204).send();
    },
  );

  app.delete(
    '/issues/:issueKey/links/:linkId',
    { schema: { params: linkParams } },
    async (request, reply) => {
      const { issue, project, user } = await requireIssue(request, request.params.issueKey, 'issues.write');
      const removed = await app.db.transaction(async (tx) => {
        const rows = await tx
          .delete(issueLinks)
          .where(
            and(
              eq(issueLinks.id, request.params.linkId),
              or(eq(issueLinks.sourceId, issue.id), eq(issueLinks.targetId, issue.id)),
            ),
          )
          .returning({ sourceId: issueLinks.sourceId, targetId: issueLinks.targetId, type: issueLinks.type });
        if (!rows.length) return null;
        const row = rows[0]!;
        const otherIssueId = row.sourceId === issue.id ? row.targetId : row.sourceId;
        const other = await tx.query.issues.findFirst({ where: eq(issues.id, otherIssueId) });
        if (!other) return null;
        const otherProject = await tx.query.projects.findFirst({ where: eq(projects.id, other.projectId) });
        if (!otherProject) return null;
        await recordActivity(tx, {
          projectId: project.id,
          issueId: issue.id,
          actorId: user.id,
          action: 'link.removed',
          via: provenanceOf(request),
          payload: { type: row.type, target: `${otherProject.key}-${other.number}` },
        });
        return { key: otherProject.key, issueId: other.id };
      });
      if (removed) {
        issueChanged(project.key, issue.id);
        issueChanged(removed.key, removed.issueId);
      }
      return reply.status(204).send();
    },
  );

  // ---------- Page links ----------

  app.post(
    '/issues/:issueKey/pages',
    { schema: { params: issueParams, body: linkPageInputSchema } },
    async (request, reply) => {
      const { issue, project, user } = await requireIssue(request, request.params.issueKey, 'issues.write');
      const [page] = await app.db.select().from(pages).where(eq(pages.id, request.body.pageId)).limit(1);
      if (!page) throw new AppError('INVALID_REFERENCE', { field: 'pageId' });
      const pageAccess = await requireProject(request, { id: page.projectId }, 'project.view').catch(() => {
        throw new AppError('INVALID_REFERENCE', { field: 'pageId' });
      });
      assertProjectWritable(pageAccess.project);
      await app.db
        .insert(issuePages)
        .values({ issueId: issue.id, pageId: page.id, createdBy: user.id })
        .onConflictDoNothing();
      issueChanged(project.key, issue.id);
      return reply.status(204).send();
    },
  );

  app.delete(
    '/issues/:issueKey/pages/:pageId',
    { schema: { params: pageLinkParams } },
    async (request, reply) => {
      const { issue, project } = await requireIssue(request, request.params.issueKey, 'issues.write');
      await app.db
        .delete(issuePages)
        .where(and(eq(issuePages.issueId, issue.id), eq(issuePages.pageId, request.params.pageId)));
      issueChanged(project.key, issue.id);
      return reply.status(204).send();
    },
  );

  // ---------- Watchers ----------

  app.put(
    '/issues/:issueKey/watch',
    { schema: { params: issueParams, body: setWatchInputSchema } },
    async (request, reply) => {
      const { issue, project, user } = await requireIssue(request, request.params.issueKey, 'project.view');
      await app.db.transaction(async (tx) => {
        if (request.body.watched) await watchIssue(tx, issue.id, user.id);
        else await unwatchIssue(tx, issue.id, user.id);
      });
      issueChanged(project.key, issue.id);
      return reply.status(204).send();
    },
  );

  // ---------- Activity ----------

  app.get(
    '/issues/:issueKey/activity',
    { schema: { params: issueParams, response: { 200: z.object({ activity: z.array(activitySchema) }) } } },
    async (request) => {
      const { issue, user } = await requireIssue(request, request.params.issueKey, 'project.view');
      const rows = await app.db
        .select()
        .from(activity)
        .where(eq(activity.issueId, issue.id))
        .orderBy(asc(activity.createdAt))
        .limit(500);
      const visible =
        user.workspaceRole === 'guest'
          ? rows.filter(
              (r) =>
                r.action !== 'comment.created' || (r.payload as { internal?: boolean }).internal !== true,
            )
          : rows;
      return { activity: visible.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) };
    },
  );

  // ---------- Cross-project ----------

  app.get(
    '/me/issues',
    {
      schema: {
        querystring: z.object({
          scope: z.enum(MY_ISSUE_SCOPES).default('assigned'),
        }),
        response: { 200: z.object({ issues: z.array(myIssueSchema) }) },
      },
    },
    async (request) => {
      const { user } = requireAuth(request);
      const scope = request.query.scope;
      const base = [
        sql`${projects.archivedAt} is null`,
        inArray(
          issues.statusId,
          sql`(select ${statuses.id} from ${statuses} where ${ne(statuses.category, 'done')})`,
        ),
        accessibleProjectsCondition(user),
      ];
      const columns = { ...issueColumns, projectKey: projects.key, projectName: projects.name };
      const rows =
        scope === 'watching'
          ? await app.db
              .select(columns)
              .from(issues)
              .innerJoin(projects, eq(projects.id, issues.projectId))
              .innerJoin(documents, eq(documents.id, issues.documentId))
              .innerJoin(
                issueWatchers,
                and(eq(issueWatchers.issueId, issues.id), eq(issueWatchers.userId, user.id)),
              )
              .where(and(...base))
              .orderBy(desc(issues.updatedAt))
              .limit(200)
          : await app.db
              .select(columns)
              .from(issues)
              .innerJoin(projects, eq(projects.id, issues.projectId))
              .innerJoin(documents, eq(documents.id, issues.documentId))
              .where(
                and(
                  ...base,
                  scope === 'assigned' ? eq(issues.assigneeId, user.id) : eq(issues.reporterId, user.id),
                ),
              )
              .orderBy(desc(issues.updatedAt))
              .limit(200);
      return {
        issues: rows.map((r) => ({ ...toIssueDto(r), projectKey: r.projectKey, projectName: r.projectName })),
      };
    },
  );

  app.get(
    '/search',
    {
      schema: {
        querystring: z.object({ q: z.string().trim().max(200) }),
        response: { 200: searchResultSchema },
      },
    },
    async (request) => {
      const { user } = requireAuth(request);
      const q = request.query.q;
      if (!q) return { issues: [], projects: [], pages: [] };
      const pattern = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      const key = parseIssueKey(q);
      const access = accessibleProjectsCondition(user);
      // Prefix matching: sanitized words (letters/digits only — no tsquery syntax can survive)
      // become an AND-ed `w:*` query, so partial words match descriptions too. When nothing
      // survives sanitization the empty plainto fallback simply never matches the vector,
      // leaving the title ILIKE/trigram logic as the only textual path.
      const words = q
        .split(/\s+/)
        .slice(0, 8)
        .map((word) => word.replace(/[^\p{L}\p{N}]/gu, ''))
        .filter(Boolean);
      const tsQuery = words.length
        ? sql`to_tsquery('simple', ${words.map((word) => `${word}:*`).join(' & ')})`
        : sql`plainto_tsquery('simple', ${q})`;
      const [issueRows, projectRows, pageRows] = await Promise.all([
        app.db
          .select({
            id: issues.id,
            key: sql<string>`${projects.key} || '-' || ${issues.number}`,
            title: issues.title,
            projectKey: projects.key,
            statusId: issues.statusId,
            typeId: issues.typeId,
            assigneeId: issues.assigneeId,
            priority: issues.priority,
          })
          .from(issues)
          .innerJoin(projects, eq(projects.id, issues.projectId))
          .where(
            and(
              access,
              isNull(projects.archivedAt),
              or(
                sql`${issues.searchVector} @@ ${tsQuery}`,
                ilike(issues.title, pattern),
                sql`${issues.title} % ${q}`,
                key ? and(eq(projects.key, key.projectKey), eq(issues.number, key.number)) : undefined,
              ),
            ),
          )
          .orderBy(
            key
              ? sql`(${projects.key} = ${key.projectKey} and ${issues.number} = ${key.number}) desc`
              : sql`ts_rank(${issues.searchVector}, ${tsQuery}) desc`,
            desc(issues.updatedAt),
          )
          .limit(20),
        app.db
          .select({ id: projects.id, key: projects.key, name: projects.name })
          .from(projects)
          .where(
            and(
              access,
              isNull(projects.archivedAt),
              or(ilike(projects.name, pattern), ilike(projects.key, pattern)),
            ),
          )
          .orderBy(asc(projects.name))
          .limit(10),
        app.db
          .select({
            id: pages.id,
            title: pages.title,
            icon: pages.icon,
            projectKey: projects.key,
            projectId: projects.id,
          })
          .from(pages)
          .innerJoin(projects, eq(projects.id, pages.projectId))
          .where(and(access, isNull(projects.archivedAt), ilike(pages.title, pattern)))
          .orderBy(desc(pages.updatedAt))
          .limit(10),
      ]);
      return { issues: issueRows, projects: projectRows, pages: pageRows };
    },
  );
};
