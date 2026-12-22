import { and, asc, eq, inArray, isNull, lt, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Tx } from '../db/client.ts';
import {
  activity,
  attachments,
  comments,
  customFields,
  documentRefs,
  documents,
  issueFieldValues,
  issueLabels,
  issueLinks,
  issuePages,
  issues,
  issueTypes,
  issueWatchers,
  labels,
  pages,
  pageVersions,
  sprints,
  statuses,
  trashItems,
  users,
  type ProjectRow,
  type TrashItemRow,
} from '../db/schema.ts';
import { recordActivity } from './activity.ts';
import { AppError } from './errors.ts';
import { refreshIssueSearchVector } from './search-vector.ts';
import { deleteStoredObjects } from './storage.ts';

export type SnapshotRow = Record<string, unknown>;
export type TrashSnapshot = {
  version: 1;
  rootId: string;
  typeLevels?: Record<string, string>;
  epicChildren?: string[];
  tables: Record<string, SnapshotRow[]>;
};

const serializeValue = (value: unknown): unknown => {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array) return Buffer.from(value).toString('base64');
  if (Array.isArray(value)) return value.map(serializeValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, serializeValue(item)]));
  }
  return value;
};

function serializeRows<T extends object>(rows: T[]): SnapshotRow[] {
  return rows.map((row) => serializeValue(row) as SnapshotRow);
}

const tableKinds = new Map<unknown, 'documents' | 'issues' | 'pages'>([
  [documents, 'documents'],
  [issues, 'issues'],
  [pages, 'pages'],
]);
const dateColumns = new Map<unknown, string[]>([
  [documents, ['updatedAt']],
  [pages, ['createdAt', 'updatedAt']],
  [issues, ['dueDate', 'createdAt', 'updatedAt', 'completedAt']],
  [comments, ['createdAt', 'editedAt']],
  [attachments, ['createdAt']],
  [issueLinks, ['createdAt']],
  [issuePages, ['createdAt']],
  [issueWatchers, ['createdAt']],
  [documentRefs, ['createdAt']],
  [activity, ['createdAt']],
  [issueFieldValues, ['dayVal']],
  [pageVersions, ['createdAt']],
]);

function insertableRows(table: unknown, rows: SnapshotRow[]) {
  const kind = tableKinds.get(table);
  const dates = dateColumns.get(table) ?? [];
  return rows.map((row) => {
    const copy = { ...row };
    for (const column of dates)
      if (typeof copy[column] === 'string') copy[column] = new Date(copy[column] as string);
    if (kind === 'documents' && typeof copy.ydoc === 'string') copy.ydoc = Buffer.from(copy.ydoc, 'base64');
    if (kind === 'issues') delete copy.searchVector;
    return copy;
  });
}

async function insertRows(tx: Tx, table: never, rows: SnapshotRow[]) {
  if (!rows.length) return;
  await tx.insert(table).values(insertableRows(table, rows) as never);
}

function topoSort(rows: SnapshotRow[], parentKey = 'parentId') {
  const remaining = new Map(rows.map((row) => [row.id as string, row]));
  const ordered: SnapshotRow[] = [];
  while (remaining.size) {
    let progressed = false;
    for (const [id, row] of [...remaining]) {
      const parent = row[parentKey] as string | null;
      if (!parent || !remaining.has(parent)) {
        ordered.push(row);
        remaining.delete(id);
        progressed = true;
      }
    }
    if (!progressed) {
      ordered.push(...remaining.values());
      break;
    }
  }
  return ordered;
}

function tableRows(snapshot: TrashSnapshot, name: string) {
  return snapshot.tables[name] ?? [];
}

/** Captures the complete database-owned graph removed when an issue and its subtasks are deleted. */
export async function snapshotIssueTree(
  tx: Tx,
  issueIds: string[],
  rootIssueId: string,
): Promise<TrashSnapshot> {
  const issueRows = await tx.select().from(issues).where(inArray(issues.id, issueIds));
  const documentIds = issueRows.map((row) => row.documentId);
  const [
    documentRows,
    commentRows,
    attachmentRows,
    labelRows,
    fieldRows,
    watcherRows,
    linkRows,
    pageLinkRows,
    activityRows,
  ] = await Promise.all([
    tx.select().from(documents).where(inArray(documents.id, documentIds)),
    tx.select().from(comments).where(inArray(comments.issueId, issueIds)),
    tx.select().from(attachments).where(inArray(attachments.issueId, issueIds)),
    tx.select().from(issueLabels).where(inArray(issueLabels.issueId, issueIds)),
    tx.select().from(issueFieldValues).where(inArray(issueFieldValues.issueId, issueIds)),
    tx.select().from(issueWatchers).where(inArray(issueWatchers.issueId, issueIds)),
    tx
      .select()
      .from(issueLinks)
      .where(or(inArray(issueLinks.sourceId, issueIds), inArray(issueLinks.targetId, issueIds))),
    tx.select().from(issuePages).where(inArray(issuePages.issueId, issueIds)),
    tx.select().from(activity).where(inArray(activity.issueId, issueIds)),
  ]);
  const commentIds = commentRows.map((row) => row.id);
  const refRows = await tx
    .select()
    .from(documentRefs)
    .where(
      or(
        documentIds.length ? inArray(documentRefs.documentId, documentIds) : undefined,
        commentIds.length ? inArray(documentRefs.commentId, commentIds) : undefined,
      ),
    );
  const typeRows = await tx
    .select({ id: issueTypes.id, level: issueTypes.level })
    .from(issueTypes)
    .where(
      inArray(
        issueTypes.id,
        issueRows.map((row) => row.typeId),
      ),
    );
  return {
    version: 1 as const,
    rootId: rootIssueId,
    typeLevels: Object.fromEntries(typeRows.map((row) => [row.id, row.level])),
    tables: {
      issues: serializeRows(issueRows),
      documents: serializeRows(documentRows),
      comments: serializeRows(commentRows),
      attachments: serializeRows(attachmentRows),
      issue_labels: serializeRows(labelRows),
      issue_field_values: serializeRows(fieldRows),
      issue_watchers: serializeRows(watcherRows),
      issue_links: serializeRows(linkRows),
      issue_pages: serializeRows(pageLinkRows),
      document_refs: serializeRows(refRows),
      activity: serializeRows(activityRows),
    },
  } satisfies TrashSnapshot;
}

/** Captures the complete database-owned graph removed when a wiki page subtree is deleted. */
export async function snapshotPageTree(
  tx: Tx,
  pageIds: string[],
  rootPageId: string,
): Promise<TrashSnapshot> {
  const pageRows = await tx.select().from(pages).where(inArray(pages.id, pageIds));
  const documentIds = pageRows.map((row) => row.documentId);
  const [documentRows, attachmentRows, pageLinkRows, versionRows] = await Promise.all([
    tx.select().from(documents).where(inArray(documents.id, documentIds)),
    tx.select().from(attachments).where(inArray(attachments.pageId, pageIds)),
    tx.select().from(issuePages).where(inArray(issuePages.pageId, pageIds)),
    tx.select().from(pageVersions).where(inArray(pageVersions.pageId, pageIds)),
  ]);
  const refRows = documentIds.length
    ? await tx.select().from(documentRefs).where(inArray(documentRefs.documentId, documentIds))
    : [];
  return {
    version: 1 as const,
    rootId: rootPageId,
    tables: {
      pages: serializeRows(pageRows),
      documents: serializeRows(documentRows),
      attachments: serializeRows(attachmentRows),
      issue_pages: serializeRows(pageLinkRows),
      document_refs: serializeRows(refRows),
      page_versions: serializeRows(versionRows),
    },
  } satisfies TrashSnapshot;
}

export async function insertTrashItem(
  tx: Tx,
  input: {
    projectId: string;
    kind: 'issue' | 'page';
    title: string;
    label: string;
    deletedBy: string;
    snapshot: TrashSnapshot;
    storageKeys: string[];
  },
) {
  await tx.insert(trashItems).values(input);
}

async function restoreIssueSnapshot(tx: Tx, project: ProjectRow, actorId: string, snapshot: TrashSnapshot) {
  const issueRows = tableRows(snapshot, 'issues');
  const issueIds = issueRows.map((row) => row.id as string);
  const numbers = issueRows.map((row) => row.number as number);
  const collisions = await tx
    .select({ number: issues.number })
    .from(issues)
    .where(and(eq(issues.projectId, project.id), inArray(issues.number, numbers)));
  if (collisions.length) throw new AppError('TRASH_RESTORE_CONFLICT', { field: 'number' });

  const [statusRows, typeRows, sprintRows, labelRows, fieldRows, userRows] = await Promise.all([
    tx.select().from(statuses).where(eq(statuses.projectId, project.id)).orderBy(asc(statuses.position)),
    tx
      .select()
      .from(issueTypes)
      .where(eq(issueTypes.projectId, project.id))
      .orderBy(asc(issueTypes.position)),
    tx
      .select({ id: sprints.id, state: sprints.state })
      .from(sprints)
      .where(eq(sprints.projectId, project.id)),
    tx.select({ id: labels.id }).from(labels).where(eq(labels.projectId, project.id)),
    tx.select({ id: customFields.id }).from(customFields).where(eq(customFields.projectId, project.id)),
    tx.select({ id: users.id }).from(users).where(isNull(users.deletedAt)),
  ]);
  const statusIds = new Set(statusRows.map((row) => row.id));
  const statusById = new Map(statusRows.map((row) => [row.id, row]));
  const userIds = new Set(userRows.map((row) => row.id));
  const typesById = new Map(typeRows.map((row) => [row.id, row]));
  const defaultStatus = statusRows[0];
  const defaultType = (level: string) =>
    typeRows.find((row) => row.level === level) ??
    typeRows.find((row) => row.level === 'standard') ??
    typeRows[0];
  if (!defaultStatus || !typeRows.length) throw new AppError('TRASH_RESTORE_CONFLICT');
  const sprintById = new Map(sprintRows.map((row) => [row.id, row.state]));

  const restoredIds = new Set(issueIds);
  const parentIds = [
    ...new Set(
      issueRows.map((row) => row.parentId as string | null).filter((id): id is string => Boolean(id)),
    ),
  ];
  const existingParents = parentIds.length
    ? new Set(
        (await tx.select({ id: issues.id }).from(issues).where(inArray(issues.id, parentIds))).map(
          (row) => row.id,
        ),
      )
    : new Set<string>();

  const adjustedIssues = issueRows.map((source) => {
    const row = { ...source };
    const originalLevel =
      snapshot.typeLevels?.[row.typeId as string] ?? typesById.get(row.typeId as string)?.level ?? 'standard';
    if (!statusIds.has(row.statusId as string)) row.statusId = defaultStatus.id;
    if (!typesById.has(row.typeId as string)) row.typeId = defaultType(originalLevel)!.id;
    const sprintId = row.sprintId as string | null;
    if (sprintId && (!sprintById.has(sprintId) || sprintById.get(sprintId) === 'closed')) row.sprintId = null;
    const parentId = row.parentId as string | null;
    if (parentId && !restoredIds.has(parentId) && !existingParents.has(parentId)) {
      row.parentId = null;
      if (originalLevel === 'subtask') row.typeId = defaultType('standard')!.id;
    }
    // User deletion unassigns open issues; mirror that for assignees deleted since the snapshot.
    const assigneeId = row.assigneeId as string | null;
    if (assigneeId && !userIds.has(assigneeId) && statusById.get(row.statusId as string)?.category !== 'done')
      row.assigneeId = null;
    return row;
  });

  await insertRows(tx, documents as never, tableRows(snapshot, 'documents'));
  await insertRows(tx, issues as never, topoSort(adjustedIssues));
  for (const id of issueIds) await refreshIssueSearchVector(tx, id);
  await insertRows(tx, comments as never, tableRows(snapshot, 'comments'));

  const labelIds = new Set(labelRows.map((row) => row.id));
  const fieldIds = new Set(fieldRows.map((row) => row.id));
  const linkEndpointIds = [
    ...new Set(
      tableRows(snapshot, 'issue_links').flatMap((row) => [row.sourceId as string, row.targetId as string]),
    ),
  ];
  const pageEndpointIds = [...new Set(tableRows(snapshot, 'issue_pages').map((row) => row.pageId as string))];
  const [existingLinkIssues, existingPages] = await Promise.all([
    linkEndpointIds.length
      ? tx.select({ id: issues.id }).from(issues).where(inArray(issues.id, linkEndpointIds))
      : [],
    pageEndpointIds.length
      ? tx.select({ id: pages.id }).from(pages).where(inArray(pages.id, pageEndpointIds))
      : [],
  ]);
  const existingLinkIssueIds = new Set(existingLinkIssues.map((row) => row.id));
  const existingPageIds = new Set(existingPages.map((row) => row.id));

  await insertRows(tx, attachments as never, tableRows(snapshot, 'attachments'));
  await insertRows(
    tx,
    issueLabels as never,
    tableRows(snapshot, 'issue_labels').filter((row) => labelIds.has(row.labelId as string)),
  );
  await insertRows(
    tx,
    issueFieldValues as never,
    tableRows(snapshot, 'issue_field_values').filter((row) => fieldIds.has(row.fieldId as string)),
  );
  await insertRows(
    tx,
    issueWatchers as never,
    tableRows(snapshot, 'issue_watchers').filter((row) => userIds.has(row.userId as string)),
  );
  const links = tableRows(snapshot, 'issue_links').filter(
    (row) =>
      existingLinkIssueIds.has(row.sourceId as string) && existingLinkIssueIds.has(row.targetId as string),
  );
  const uniqueLinks = [
    ...new Map(links.map((row) => [`${row.sourceId}:${row.targetId}:${row.type}`, row])).values(),
  ];
  await insertRows(tx, issueLinks as never, uniqueLinks);
  await insertRows(
    tx,
    issuePages as never,
    tableRows(snapshot, 'issue_pages').filter((row) => existingPageIds.has(row.pageId as string)),
  );
  await insertRows(tx, documentRefs as never, tableRows(snapshot, 'document_refs'));
  await insertRows(tx, activity as never, tableRows(snapshot, 'activity'));

  for (const childId of snapshot.epicChildren ?? []) {
    await tx
      .update(issues)
      .set({ parentId: snapshot.rootId })
      .where(and(eq(issues.id, childId), isNull(issues.parentId)));
  }
  await recordActivity(tx, {
    projectId: project.id,
    issueId: snapshot.rootId,
    actorId,
    action: 'issue.restored',
    payload: { issueId: snapshot.rootId },
  });
  const root = adjustedIssues.find((row) => row.id === snapshot.rootId);
  return {
    kind: 'issue' as const,
    issueId: snapshot.rootId,
    issueKey: `${project.key}-${root?.number}`,
    pageId: null,
  };
}

async function restorePageSnapshot(tx: Tx, project: ProjectRow, snapshot: TrashSnapshot) {
  const pageRows = tableRows(snapshot, 'pages');
  const restoredIds = new Set(pageRows.map((row) => row.id as string));
  const parentIds = [
    ...new Set(
      pageRows.map((row) => row.parentId as string | null).filter((id): id is string => Boolean(id)),
    ),
  ];
  const existingParents = parentIds.length
    ? new Set(
        (await tx.select({ id: pages.id }).from(pages).where(inArray(pages.id, parentIds))).map(
          (row) => row.id,
        ),
      )
    : new Set<string>();
  const adjustedPages = pageRows.map((source) => {
    const row = { ...source };
    const parentId = row.parentId as string | null;
    if (parentId && !restoredIds.has(parentId) && !existingParents.has(parentId)) row.parentId = null;
    return row;
  });
  const issueEndpointIds = [
    ...new Set(tableRows(snapshot, 'issue_pages').map((row) => row.issueId as string)),
  ];
  const existingIssues = issueEndpointIds.length
    ? await tx.select({ id: issues.id }).from(issues).where(inArray(issues.id, issueEndpointIds))
    : [];
  const existingIssueIds = new Set(existingIssues.map((row) => row.id));

  await insertRows(tx, documents as never, tableRows(snapshot, 'documents'));
  await insertRows(tx, pages as never, topoSort(adjustedPages));
  await insertRows(tx, attachments as never, tableRows(snapshot, 'attachments'));
  await insertRows(
    tx,
    issuePages as never,
    tableRows(snapshot, 'issue_pages').filter((row) => existingIssueIds.has(row.issueId as string)),
  );
  await insertRows(tx, documentRefs as never, tableRows(snapshot, 'document_refs'));
  await insertRows(tx, pageVersions as never, tableRows(snapshot, 'page_versions'));
  return { kind: 'page' as const, issueId: null, issueKey: null, pageId: snapshot.rootId };
}

/** Restores one trash row inside an already locked project transaction and removes the trash row. */
export async function restoreTrashItem(tx: Tx, project: ProjectRow, actorId: string, item: TrashItemRow) {
  const snapshot = item.snapshot as TrashSnapshot;
  if (snapshot.version !== 1) throw new AppError('TRASH_RESTORE_CONFLICT');
  const result =
    item.kind === 'issue'
      ? await restoreIssueSnapshot(tx, project, actorId, snapshot)
      : await restorePageSnapshot(tx, project, snapshot);
  await tx.delete(trashItems).where(eq(trashItems.id, item.id));
  return result;
}

/** Deletes expired trash rows in one transaction; callers delete returned storage objects after commit. */
export async function purgeExpiredTrash(
  app: FastifyInstance,
  now = new Date(),
): Promise<{ count: number; storageKeys: string[] }> {
  const cutoff = new Date(now.getTime() - app.config.TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const result = await app.db.transaction(async (tx) => {
    const rows = await tx.select().from(trashItems).where(lt(trashItems.deletedAt, cutoff));
    if (!rows.length) return { count: 0, storageKeys: [] };
    await tx.delete(trashItems).where(
      inArray(
        trashItems.id,
        rows.map((row) => row.id),
      ),
    );
    return { count: rows.length, storageKeys: rows.flatMap((row) => row.storageKeys) };
  });
  await deleteStoredObjects(app.storage, result.storageKeys, (key, error) =>
    app.log.warn({ err: error, key }, 'failed to delete purged trash object'),
  );
  return result;
}

export function registerTrashSweep(app: FastifyInstance) {
  const sweep = setInterval(
    () => {
      void purgeExpiredTrash(app).catch((error) => app.log.warn({ err: error }, 'trash sweep failed'));
    },
    60 * 60 * 1000,
  );
  sweep.unref();
  app.addHook('onClose', async () => clearInterval(sweep));
}
