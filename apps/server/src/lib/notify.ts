import { APP_NAME, type EmailNotifications, type Locale, type NotificationType } from '@app/shared';
import { and, eq, gt, inArray, ne, notInArray, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Db, Tx } from '../db/client.ts';
import {
  comments,
  documentRefs,
  issues,
  issueWatchers,
  notifications,
  pages,
  projectMembers,
  projects,
  users,
  type ProjectRow,
  type UserRow,
} from '../db/schema.ts';
import { resources } from '@app/i18n';
import { accessibleProjectsCondition } from './project-access.ts';
import { extractRefs, type MentionCandidate } from './refs.ts';

export async function watchIssue(tx: Tx, issueId: string, userId: string) {
  await tx.insert(issueWatchers).values({ issueId, userId }).onConflictDoNothing();
}

export async function unwatchIssue(tx: Tx, issueId: string, userId: string) {
  await tx
    .delete(issueWatchers)
    .where(and(eq(issueWatchers.issueId, issueId), eq(issueWatchers.userId, userId)));
}

export async function watchersOf(db: Db | Tx, issueId: string): Promise<string[]> {
  const rows = await db
    .select({ userId: issueWatchers.userId })
    .from(issueWatchers)
    .where(eq(issueWatchers.issueId, issueId));
  return rows.map((r) => r.userId);
}

/** Removes workspace guests from recipient ids, preserving the input order. */
export async function excludeGuests(db: Db | Tx, userIds: Iterable<string>): Promise<string[]> {
  const ids = [...new Set(userIds)];
  if (!ids.length) return [];
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, ids), ne(users.workspaceRole, 'guest')));
  const allowed = new Set(rows.map((r) => r.id));
  return ids.filter((id) => allowed.has(id));
}

/** Users who can currently see the project (active; member, admin, or non-guest in workspace-visible projects). */
async function visibleUserIds(db: Db | Tx, project: ProjectRow, userIds: string[]) {
  if (!userIds.length) return new Set<string>();
  const memberOf = inArray(
    users.id,
    sql`(select ${projectMembers.userId} from ${projectMembers} where ${projectMembers.projectId} = ${project.id})`,
  );
  const canSee =
    project.visibility === 'workspace'
      ? or(eq(users.workspaceRole, 'admin'), memberOf, ne(users.workspaceRole, 'guest'))
      : or(eq(users.workspaceRole, 'admin'), memberOf);
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, userIds), eq(users.isActive, true), canSee));
  return new Set(rows.map((r) => r.id));
}

export type NotifyInput = {
  userIds: Iterable<string>;
  type: NotificationType;
  issueId?: string | null;
  commentId?: string | null;
  /** Scopes visibility filtering and data.projectKey when there is no issue (e.g. page mentions). */
  projectId?: string | null;
  actorId?: string | null;
  data?: Record<string, unknown>;
};

/**
 * Inserts notifications, publishes realtime events and enqueues emails.
 * Recipients are filtered to active users who can see the issue's project;
 * the actor never notifies themselves.
 */
export async function notifyUsers(app: FastifyInstance, input: NotifyInput, tx?: Tx) {
  const db: Db | Tx = tx ?? app.db;
  const ids = [...new Set(input.userIds)].filter((id) => id && id !== input.actorId);
  if (!ids.length) return;

  let project: ProjectRow | null = null;
  let issueKey: string | null = null;
  let issueTitle: string | null = null;
  let projectKey: string | null = null;
  if (input.issueId) {
    const [row] = await db
      .select({
        project: projects,
        key: sql<string>`${projects.key} || '-' || ${issues.number}`,
        title: issues.title,
      })
      .from(issues)
      .innerJoin(projects, eq(projects.id, issues.projectId))
      .where(eq(issues.id, input.issueId))
      .limit(1);
    if (!row) return;
    project = row.project;
    issueKey = row.key;
    issueTitle = row.title;
    projectKey = row.project.key;
  } else if (input.projectId) {
    const [row] = await db.select().from(projects).where(eq(projects.id, input.projectId)).limit(1);
    if (!row) return;
    project = row;
    projectKey = row.key;
  }

  const recipients = project
    ? await visibleUserIds(db, project, ids)
    : new Set(
        (
          await db
            .select({ id: users.id })
            .from(users)
            .where(and(inArray(users.id, ids), eq(users.isActive, true)))
        ).map((r) => r.id),
      );
  if (!recipients.size) return;

  const recipientIds = [...recipients];
  const inserted = await db
    .insert(notifications)
    .values(
      recipientIds.map((userId) => ({
        userId,
        actorId: input.actorId ?? null,
        type: input.type,
        issueId: input.issueId ?? null,
        commentId: input.commentId ?? null,
        data: { ...(input.data ?? {}), issueKey, projectKey },
      })),
    )
    .returning({ id: notifications.id, userId: notifications.userId });

  for (const userId of recipientIds) {
    app.events.publish({ type: 'notifications.changed', userId });
  }

  const emailer = app.emailer;
  if (!emailer || !issueKey || !issueTitle || !projectKey) return;
  const [actor] = input.actorId
    ? await db.select({ name: users.name }).from(users).where(eq(users.id, input.actorId)).limit(1)
    : [null];
  const recipientRows = await db
    .select({
      id: users.id,
      email: users.email,
      locale: users.locale,
      emailNotifications: users.emailNotifications,
    })
    .from(users)
    .where(inArray(users.id, recipientIds));
  const preferenceKeys = {
    mention: 'mention',
    comment: 'comment',
    assigned: 'assigned',
    'issue.updated': 'issueUpdated',
    'due.soon': 'due',
    'due.overdue': 'due',
  } satisfies Record<NotificationType, keyof EmailNotifications>;
  const preferenceKey = preferenceKeys[input.type];
  let emailRows = recipientRows.filter((r) => r.emailNotifications[preferenceKey]);
  if (input.type === 'issue.updated' && emailRows.length) {
    const recent = await db
      .select({ userId: notifications.userId })
      .from(notifications)
      .where(
        and(
          eq(notifications.issueId, input.issueId!),
          inArray(
            notifications.userId,
            emailRows.map((r) => r.id),
          ),
          gt(notifications.createdAt, new Date(Date.now() - 15 * 60 * 1000)),
          notInArray(
            notifications.id,
            inserted.map((row) => row.id),
          ),
        ),
      );
    const throttled = new Set(recent.map((row) => row.userId));
    emailRows = emailRows.filter((row) => !throttled.has(row.id));
  }

  const url = new URL(`/issues/${issueKey}`, app.config.APP_URL).toString();
  const settings = new URL('/profile', app.config.APP_URL).toString();
  const actorName = actor?.name ?? '';
  await Promise.all(
    emailRows.map((r) => {
      const strings = emailStrings(r.locale as Locale, input.type);
      const fill = (s: string) =>
        s
          .replaceAll('{{key}}', issueKey)
          .replaceAll('{{title}}', issueTitle)
          .replaceAll('{{actor}}', actorName)
          .replaceAll('{{project}}', projectKey)
          .replaceAll('{{app}}', APP_NAME)
          .replaceAll('{{url}}', url)
          .replaceAll('{{settings}}', settings);
      return emailer
        .send({
          to: r.email,
          subject: fill(strings.subject),
          text: fill(strings.body),
        })
        .catch(() => {});
    }),
  );
}

function emailStrings(locale: Locale, type: NotificationType) {
  const emails = resources[locale].emails;
  return emails[type] ?? emails['issue.updated'];
}

// ---------- Document references (mentions & issue keys) ----------

export type RefContainer = { documentId: string } | { commentId: string };

/**
 * Replaces the stored references of a document/comment body.
 * Returns the user ids that were mentioned before but are new now
 * (used to notify only about fresh mentions on edits).
 */
export async function storeRefs(
  tx: Tx,
  container: RefContainer,
  refs: { userIds: string[]; issueIds: string[]; documentIds?: string[] },
  excludeIssueId?: string,
  excludeDocumentId?: string,
): Promise<{ addedUserIds: string[] }> {
  const where =
    'documentId' in container
      ? eq(documentRefs.documentId, container.documentId)
      : eq(documentRefs.commentId, container.commentId);

  const previous = await tx
    .select({ refType: documentRefs.refType, refId: documentRefs.refId })
    .from(documentRefs)
    .where(where);
  await tx.delete(documentRefs).where(where);

  const containerFields =
    'documentId' in container ? { documentId: container.documentId } : { commentId: container.commentId };
  const rows: (typeof documentRefs.$inferInsert)[] = [
    ...refs.userIds.map((refId) => ({ ...containerFields, refType: 'user' as const, refId })),
    ...refs.issueIds
      .filter((id) => id !== excludeIssueId)
      .map((refId) => ({ ...containerFields, refType: 'issue' as const, refId })),
    ...(refs.documentIds ?? [])
      .filter((id) => id !== excludeDocumentId)
      .map((refId) => ({ ...containerFields, refType: 'document' as const, refId })),
  ];
  if (rows.length) await tx.insert(documentRefs).values(rows);

  const previousUsers = new Set(previous.filter((r) => r.refType === 'user').map((r) => r.refId));
  return { addedUserIds: refs.userIds.filter((id) => !previousUsers.has(id)) };
}

/** Resolves "PRJ-12"-style keys to issue ids across all projects. */
export async function resolveIssueKeys(db: Db | Tx, keys: Iterable<string>) {
  const parsed = [...new Set(keys)]
    .map((key) => {
      const match = /^([A-Z][A-Z0-9]{1,9})-(\d{1,9})$/.exec(key);
      return match ? { key, projectKey: match[1]!, number: Number(match[2]) } : null;
    })
    .filter((k): k is { key: string; projectKey: string; number: number } => k !== null);
  if (!parsed.length) return new Map<string, string>();
  const rows = await db
    .select({ id: issues.id, key: sql<string>`${projects.key} || '-' || ${issues.number}` })
    .from(issues)
    .innerJoin(projects, eq(projects.id, issues.projectId))
    .where(or(...parsed.map((p) => and(eq(projects.key, p.projectKey), eq(issues.number, p.number)))));
  return new Map(rows.map((r) => [r.key, r.id]));
}

/** Resolve `/wiki/<pageId>` links to the target pages' document ids. */
async function resolvePageDocumentIds(db: Db | Tx, pageIds: Iterable<string>) {
  const ids = [...new Set(pageIds)];
  if (!ids.length) return [] as string[];
  const rows = await db.select({ documentId: pages.documentId }).from(pages).where(inArray(pages.id, ids));
  return rows.map((r) => r.documentId);
}

/** Extract refs from a ProseMirror doc, resolve issue keys and page links, store them; returns fresh mentions. */
export async function extractAndStoreRefs(
  tx: Tx,
  container: RefContainer,
  doc: unknown,
  people: MentionCandidate[],
  excludeIssueId?: string,
  excludeDocumentId?: string,
) {
  const extracted = extractRefs(doc, people);
  const [resolved, documentIds] = await Promise.all([
    resolveIssueKeys(tx, extracted.issueKeys),
    resolvePageDocumentIds(tx, extracted.pageIds),
  ]);
  return storeRefs(
    tx,
    container,
    {
      userIds: [...extracted.userIds],
      issueIds: [...resolved.values()],
      documentIds,
    },
    excludeIssueId,
    excludeDocumentId,
  );
}

type RefSource =
  | {
      kind: 'comment' | 'issue_document';
      issueId: string;
      issueKey: string;
      issueTitle: string;
      commentId: string | null;
      internal?: boolean;
    }
  | { kind: 'page_document'; pageId: string; pageTitle: string; commentId: null };

/** Resolves ref containers (comments, issue documents, page documents) to display info. */
async function resolveRefSources(
  db: Db,
  rows: { id: string; commentId: string | null; documentId: string | null }[],
  user: UserRow,
): Promise<Map<string, RefSource>> {
  const access = accessibleProjectsCondition(user);
  const commentIds = rows.map((r) => r.commentId).filter((id): id is string => id !== null);
  const documentIds = rows.map((r) => r.documentId).filter((id): id is string => id !== null);

  const [commentRows, docIssueRows, docPageRows] = await Promise.all([
    commentIds.length
      ? db
          .select({
            commentId: comments.id,
            issueId: issues.id,
            key: sql<string>`${projects.key} || '-' || ${issues.number}`,
            title: issues.title,
            internal: comments.internal,
          })
          .from(comments)
          .innerJoin(issues, eq(issues.id, comments.issueId))
          .innerJoin(projects, eq(projects.id, issues.projectId))
          .where(and(inArray(comments.id, commentIds), access))
      : Promise.resolve([]),
    documentIds.length
      ? db
          .select({
            documentId: issues.documentId,
            issueId: issues.id,
            key: sql<string>`${projects.key} || '-' || ${issues.number}`,
            title: issues.title,
          })
          .from(issues)
          .innerJoin(projects, eq(projects.id, issues.projectId))
          .where(and(inArray(issues.documentId, documentIds), access))
      : Promise.resolve([]),
    documentIds.length
      ? db
          .select({ documentId: pages.documentId, pageId: pages.id, title: pages.title })
          .from(pages)
          .innerJoin(projects, eq(projects.id, pages.projectId))
          .where(and(inArray(pages.documentId, documentIds), access))
      : Promise.resolve([]),
  ]);

  const commentById = new Map(commentRows.map((r) => [r.commentId, r]));
  const docIssueById = new Map(docIssueRows.map((r) => [r.documentId, r]));
  const docPageById = new Map(docPageRows.map((r) => [r.documentId, r]));

  const sources = new Map<string, RefSource>();
  for (const r of rows) {
    if (r.commentId) {
      const c = commentById.get(r.commentId);
      if (c)
        sources.set(r.id, {
          kind: 'comment',
          issueId: c.issueId,
          issueKey: c.key,
          issueTitle: c.title,
          commentId: r.commentId,
          internal: c.internal,
        });
    } else if (r.documentId) {
      const docIssue = docIssueById.get(r.documentId);
      if (docIssue) {
        sources.set(r.id, {
          kind: 'issue_document',
          issueId: docIssue.issueId,
          issueKey: docIssue.key,
          issueTitle: docIssue.title,
          commentId: null,
        });
      } else {
        const page = docPageById.get(r.documentId);
        if (page)
          sources.set(r.id, {
            kind: 'page_document',
            pageId: page.pageId,
            pageTitle: page.title,
            commentId: null,
          });
      }
    }
  }
  return sources;
}

/** Backlinks: refs pointing at an issue, resolved to their container for display. */
export async function backlinksOf(db: Db, issueId: string, user: UserRow) {
  const hideInternalComments = user.workspaceRole === 'guest';
  const rows = await db
    .select({
      id: documentRefs.id,
      commentId: documentRefs.commentId,
      documentId: documentRefs.documentId,
    })
    .from(documentRefs)
    .where(and(eq(documentRefs.refType, 'issue'), eq(documentRefs.refId, issueId)));
  if (!rows.length) return [];

  const sources = await resolveRefSources(db, rows, user);
  return rows.flatMap((r) => {
    const source = sources.get(r.id);
    // Skip self-references (a document/comment on the same issue mentioning it).
    if (!source || ('issueId' in source && source.issueId === issueId)) return [];
    if (hideInternalComments && source.kind === 'comment' && source.internal) return [];
    return [
      {
        id: r.id,
        kind: source.kind,
        issueKey: 'issueKey' in source ? source.issueKey : null,
        issueTitle: 'issueTitle' in source ? source.issueTitle : null,
        pageId: source.kind === 'page_document' ? source.pageId : null,
        pageTitle: source.kind === 'page_document' ? source.pageTitle : null,
        commentId: source.commentId,
      },
    ];
  });
}

/** Backlinks to a page's document (`/wiki/<id>` links and mentions inside other documents). */
export async function backlinksOfDocument(db: Db, documentId: string, user: UserRow) {
  const hideInternalComments = user.workspaceRole === 'guest';
  const rows = await db
    .select({
      id: documentRefs.id,
      commentId: documentRefs.commentId,
      documentId: documentRefs.documentId,
    })
    .from(documentRefs)
    .where(and(eq(documentRefs.refType, 'document'), eq(documentRefs.refId, documentId)));
  if (!rows.length) return [];

  const sources = await resolveRefSources(db, rows, user);
  return rows.flatMap((r) => {
    const source = sources.get(r.id);
    if (!source) return [];
    if (hideInternalComments && source.kind === 'comment' && source.internal) return [];
    return [
      {
        id: r.id,
        kind: source.kind,
        issueKey: 'issueKey' in source ? source.issueKey : null,
        issueTitle: 'issueTitle' in source ? source.issueTitle : null,
        pageId: source.kind === 'page_document' ? source.pageId : null,
        pageTitle: source.kind === 'page_document' ? source.pageTitle : null,
        commentId: source.commentId,
      },
    ];
  });
}
