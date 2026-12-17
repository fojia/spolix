import { markdownInlineText, parseMarkdown, serializeMarkdown } from '@app/editor-core';
import type { DocumentContent } from '@app/shared';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { AppError } from './errors.ts';
import {
  attachments,
  comments,
  customFields,
  issueLinks,
  issues,
  issueTypes,
  labels,
  pages,
  projects,
  sprints,
  statuses,
  users,
} from '../db/schema.ts';
import type { UserRow } from '../db/schema.ts';
import type { IssueRecord } from './dto.ts';
import { accessibleProjectsCondition } from './project-access.ts';

/** Collects `pageRef` page ids mentioned anywhere in a document tree. */
function pageRefIds(doc: unknown, into = new Set<string>()): Set<string> {
  if (!node_IsObject(doc)) return into;
  if (doc.type === 'pageRef' && typeof doc.attrs?.pageId === 'string') into.add(doc.attrs.pageId);
  if (Array.isArray(doc.content)) for (const child of doc.content) pageRefIds(child, into);
  return into;
}

function node_IsObject(
  value: unknown,
): value is { type?: string; attrs?: { pageId?: unknown }; content?: unknown[] } {
  return typeof value === 'object' && value !== null;
}

/** Parses user-supplied Markdown, surfacing parser failures as validation errors (not 500s). */
export function parseMarkdownDocument(markdown: string): DocumentContent {
  try {
    return parseMarkdown(markdown) as DocumentContent;
  } catch (error) {
    throw new AppError('VALIDATION_ERROR', {
      field: 'markdown',
      reason: error instanceof Error ? error.message : 'unparseable',
    });
  }
}

/** Serializes a document to Markdown, resolving wiki page reference titles from the database. */
export async function serializeDocumentMarkdown(
  db: Db,
  content: DocumentContent,
  origin: string,
  user: UserRow,
): Promise<string> {
  const ids = [...pageRefIds(content)];
  const titles = new Map<string, string>();
  if (ids.length) {
    // Titles of pages the requesting user cannot access stay unresolved — the web
    // editor hides them as well (the summary endpoint requires project.view).
    const rows = await db
      .select({ id: pages.id, title: pages.title })
      .from(pages)
      .innerJoin(projects, eq(projects.id, pages.projectId))
      .where(and(inArray(pages.id, ids), accessibleProjectsCondition(user)));
    for (const row of rows) titles.set(row.id, row.title);
  }
  return serializeMarkdown(content as never, {
    origin,
    resolvePageTitle: (pageId) => titles.get(pageId),
  });
}

const LINK_PHRASES: Record<string, { outward: string; inward: string }> = {
  blocks: { outward: 'blocks', inward: 'is blocked by' },
  relates: { outward: 'relates to', inward: 'relates to' },
  duplicates: { outward: 'duplicates', inward: 'is duplicated by' },
};

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Builds a self-contained Markdown snapshot of an issue for AI agents and scripts.
 * Scaffolding labels are intentionally English in every UI language: the text is
 * machine-directed context, not UI. Document/comment bodies keep their original language.
 */
export async function issueMarkdownSnapshot(
  db: Db,
  issue: IssueRecord,
  user: UserRow,
  documentContent: DocumentContent,
  origin: string,
  customValues: Record<string, unknown>,
): Promise<string> {
  const base = origin.replace(/\/$/, '');
  const key = issue.key;

  const linked = async (direction: 'outward' | 'inward') => {
    const [self, other] =
      direction === 'outward'
        ? [issueLinks.sourceId, issueLinks.targetId]
        : [issueLinks.targetId, issueLinks.sourceId];
    const rows = await db
      .select({
        type: issueLinks.type,
        key: sql<string>`${projects.key} || '-' || ${issues.number}`,
        title: issues.title,
        statusId: issues.statusId,
      })
      .from(issueLinks)
      .innerJoin(issues, eq(issues.id, other))
      .innerJoin(projects, eq(projects.id, issues.projectId))
      .where(and(eq(self, issue.id), accessibleProjectsCondition(user)));
    return rows.map((row) => ({ ...row, direction }));
  };

  const [childRows, parentRows, outward, inward, commentRows, attachmentRows] = await Promise.all([
    db
      .select({
        number: issues.number,
        projectId: issues.projectId,
        title: issues.title,
        statusId: issues.statusId,
      })
      .from(issues)
      .where(eq(issues.parentId, issue.id)),
    issue.parentId
      ? db
          .select({ number: issues.number, projectId: issues.projectId, title: issues.title })
          .from(issues)
          .where(eq(issues.id, issue.parentId))
          .limit(1)
      : Promise.resolve([]),
    linked('outward'),
    linked('inward'),
    db
      .select()
      .from(comments)
      .where(
        and(
          eq(comments.issueId, issue.id),
          user.workspaceRole === 'guest' ? eq(comments.internal, false) : undefined,
        ),
      )
      .orderBy(asc(comments.createdAt)),
    db
      .select({
        id: attachments.id,
        filename: attachments.filename,
        contentType: attachments.contentType,
        size: attachments.size,
        inline: attachments.inline,
        commentId: attachments.commentId,
      })
      .from(attachments)
      .where(and(eq(attachments.issueId, issue.id), sql`${attachments.commentId} is null`)),
  ]);
  const labelIds = issue.labelIds;
  const linkRows = [...outward, ...inward];

  // Resolve display names for statuses, types, labels, people, sprints and custom fields.
  // Direct id lookups (not project-scoped) so cross-project links resolve too.
  const statusIds = new Set<string>([issue.statusId]);
  for (const row of childRows) statusIds.add(row.statusId);
  for (const row of linkRows) statusIds.add(row.statusId);
  const peopleIds = new Set<string>();
  if (issue.assigneeId) peopleIds.add(issue.assigneeId);
  if (issue.reporterId) peopleIds.add(issue.reporterId);
  for (const comment of commentRows) if (comment.authorId) peopleIds.add(comment.authorId);

  const [statusRows, typeRows, labelRows, peopleRows, sprintRows, fieldRows, projectKeys] = await Promise.all(
    [
      db
        .select({ id: statuses.id, name: statuses.name })
        .from(statuses)
        .where(inArray(statuses.id, [...statusIds])),
      db
        .select({ id: issueTypes.id, name: issueTypes.name })
        .from(issueTypes)
        .where(eq(issueTypes.id, issue.typeId)),
      labelIds.length
        ? db.select({ id: labels.id, name: labels.name }).from(labels).where(inArray(labels.id, labelIds))
        : Promise.resolve([]),
      peopleIds.size
        ? db
            .select({ id: users.id, name: users.name, deletedAt: users.deletedAt })
            .from(users)
            .where(inArray(users.id, [...peopleIds]))
        : Promise.resolve([]),
      issue.sprintId
        ? db
            .select({ id: sprints.id, name: sprints.name, state: sprints.state })
            .from(sprints)
            .where(eq(sprints.id, issue.sprintId))
        : Promise.resolve([]),
      db.select().from(customFields).where(eq(customFields.projectId, issue.projectId)),
      db.select({ id: projects.id, key: projects.key }).from(projects),
    ],
  );
  const statusName = new Map(statusRows.map((row) => [row.id, row.name]));
  const personName = new Map(peopleRows.map((row) => [row.id, row.deletedAt ? 'Deleted user' : row.name]));
  const projectKey = new Map(projectKeys.map((row) => [row.id, row.key]));
  const keyOf = (projectId: string, number: number) => `${projectKey.get(projectId) ?? '?'}-${number}`;

  const lines: string[] = [`# ${key} — ${markdownInlineText(issue.title)}`, ''];
  const props: string[] = [];
  const push = (label: string, value: string | null | undefined) => {
    if (value) props.push(`- ${markdownInlineText(label)}: ${markdownInlineText(value)}`);
  };
  push('URL', `${base}/issues/${key}`);
  push('Status', statusName.get(issue.statusId) ?? null);
  push('Type', typeRows[0]?.name ?? null);
  if (issue.priority !== 'none') push('Priority', capitalize(issue.priority));
  push('Assignee', issue.assigneeId ? (personName.get(issue.assigneeId) ?? null) : null);
  push('Reporter', issue.reporterId ? (personName.get(issue.reporterId) ?? null) : null);
  if (sprintRows[0]) push('Sprint', `${sprintRows[0].name} (${sprintRows[0].state})`);
  if (issue.estimate != null) push('Estimate', `${issue.estimate} points`);
  push('Due date', issue.dueDate);
  const labelNames = labelIds
    .map((labelId: string) => labelRows.find((row) => row.id === labelId)?.name)
    .filter(Boolean)
    .join(', ');
  push('Labels', labelNames || null);
  const parent = parentRows[0];
  if (parent) push('Parent', `${keyOf(parent.projectId, parent.number)} — ${parent.title}`);
  for (const field of fieldRows) {
    const value = customValues[field.id];
    const text = customValueText(field, value);
    if (text) push(field.name, text);
  }
  push('Created', issue.createdAt.toISOString());
  lines.push(...props, '');

  const description = (await serializeDocumentMarkdown(db, documentContent, base, user)).trim();
  if (description) lines.push('## Description', '', description, '');

  if (childRows.length) {
    lines.push('## Subtasks', '');
    for (const child of childRows) {
      const status = statusName.get(child.statusId);
      lines.push(
        `- ${keyOf(child.projectId, child.number)} — ${markdownInlineText(child.title)}${status ? ` (${markdownInlineText(status)})` : ''}`,
      );
    }
    lines.push('');
  }

  if (linkRows.length) {
    lines.push('## Linked issues', '');
    for (const link of linkRows) {
      const phrase = LINK_PHRASES[link.type]?.[link.direction] ?? link.type;
      const status = statusName.get(link.statusId);
      lines.push(
        `- ${phrase} ${link.key} — ${markdownInlineText(link.title)}${status ? ` (${markdownInlineText(status)})` : ''}`,
      );
    }
    lines.push('');
  }

  if (attachmentRows.length) {
    lines.push('## Attachments', '');
    for (const file of attachmentRows) {
      const inline = file.inline ? ' (inline in the description)' : '';
      lines.push(
        `- [${markdownInlineText(file.filename)}](${base}/api/v1/attachments/${file.id}) — ${file.contentType}, ${file.size} bytes${inline}`,
      );
    }
    lines.push('');
    lines.push('Downloading attachments requires the same authentication as this snapshot.', '');
  }

  if (commentRows.length) {
    lines.push('## Comments', '');
    for (const [index, comment] of commentRows.entries()) {
      const author = comment.authorId ? (personName.get(comment.authorId) ?? 'Unknown user') : 'Unknown user';
      const internal = comment.internal ? ' (internal)' : '';
      lines.push(`### ${markdownInlineText(author)} — ${comment.createdAt.toISOString()}${internal}`, '');
      lines.push((await serializeDocumentMarkdown(db, comment.body as DocumentContent, base, user)).trim());
      if (index < commentRows.length - 1) lines.push('', '---');
      lines.push('');
    }
  }

  return `${lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()}\n`;
}

/** Display text of a custom field value; null when unset. Mirrors the web rendering. */
function customValueText(
  field: { type: string; options: { id: string; name: string }[] | null },
  value: unknown,
): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (Array.isArray(value)) {
    return value.length
      ? value.map((id) => field.options?.find((o) => o.id === id)?.name ?? String(id)).join(', ')
      : null;
  }
  if (field.type === 'select') return field.options?.find((o) => o.id === value)?.name ?? String(value);
  if (field.type === 'checkbox') return value === true ? 'yes' : null;
  return String(value);
}
