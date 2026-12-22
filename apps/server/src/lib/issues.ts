import {
  type CreateIssueInput,
  type IssueLevel,
  LEVEL_ORDER,
  type StatusCategory,
  type UpdateIssueInput,
} from '@app/shared';
import { and, asc, desc, eq, gt, inArray, lt, ne, type SQL, sql } from 'drizzle-orm';
import { generateKeyBetween } from 'fractional-indexing';
import type { Db, Tx } from '../db/client.ts';
import {
  attachments,
  documents,
  issueLabels,
  issues,
  issueTypes,
  labels,
  type ProjectRow,
  projects,
  sprints,
  statuses,
} from '../db/schema.ts';
import { runAutomation } from './automation.ts';
import { loadFieldValues, normalizeCustomValues, storeFieldValues } from './custom-fields.ts';
import { recordActivity } from './activity.ts';
import { parseDocContent } from './doc-schema.ts';
import { documentDerived, EMPTY_DOC } from './documents.ts';
import type { IssueRecord } from './dto.ts';
import { AppError } from './errors.ts';
import { extractAndStoreRefs, watchIssue } from './notify.ts';
import { assertAssignable, lockProject, projectPeople } from './project-access.ts';
import { insertTrashItem, snapshotIssueTree } from './trash.ts';
import { refreshIssueSearchVector } from './search-vector.ts';

const labelIdsSql = sql<
  string[]
>`coalesce((select array_agg(${issueLabels.labelId} order by ${issueLabels.labelId}) from ${issueLabels} where ${issueLabels.issueId} = ${issues.id}), '{}')`;

export const issueColumns = {
  id: issues.id,
  key: sql<string>`${projects.key} || '-' || ${issues.number}`,
  number: issues.number,
  projectId: issues.projectId,
  title: issues.title,
  typeId: issues.typeId,
  statusId: issues.statusId,
  priority: issues.priority,
  assigneeId: issues.assigneeId,
  reporterId: issues.reporterId,
  sprintId: issues.sprintId,
  parentId: issues.parentId,
  estimate: issues.estimate,
  dueDate: issues.dueDate,
  rank: issues.rank,
  labelIds: labelIdsSql,
  checklist: sql<{
    done: number;
    total: number;
  } | null>`case when ${documents.taskTotal} > 0 then json_build_object('done', ${documents.taskDone}, 'total', ${documents.taskTotal}) end`,
  createdAt: issues.createdAt,
  updatedAt: issues.updatedAt,
  completedAt: issues.completedAt,
};

export function selectIssues(db: Db | Tx) {
  return db
    .select(issueColumns)
    .from(issues)
    .innerJoin(projects, eq(projects.id, issues.projectId))
    .innerJoin(documents, eq(documents.id, issues.documentId));
}

export async function findIssues(db: Db | Tx, where: SQL | undefined): Promise<IssueRecord[]> {
  return selectIssues(db).where(where).orderBy(asc(issues.rank));
}

export async function findIssue(db: Db | Tx, projectId: string, number: number) {
  const [issue] = await findIssues(db, and(eq(issues.projectId, projectId), eq(issues.number, number)));
  if (!issue) throw new AppError('NOT_FOUND');
  return issue;
}

type ProjectConfig = Awaited<ReturnType<typeof loadConfig>>;

async function loadConfig(tx: Tx, projectId: string) {
  const [statusRows, typeRows, labelRows] = await Promise.all([
    tx.select().from(statuses).where(eq(statuses.projectId, projectId)).orderBy(asc(statuses.position)),
    tx.select().from(issueTypes).where(eq(issueTypes.projectId, projectId)).orderBy(asc(issueTypes.position)),
    tx.select({ id: labels.id }).from(labels).where(eq(labels.projectId, projectId)),
  ]);
  return {
    statuses: new Map(statusRows.map((s) => [s.id, s])),
    types: new Map(typeRows.map((t) => [t.id, t])),
    labelIds: new Set(labelRows.map((l) => l.id)),
    defaultStatus: statusRows.find((s) => s.category === 'todo') ?? statusRows[0],
    defaultType: typeRows.find((t) => t.level === 'standard') ?? typeRows[0],
  };
}

function invalid(field: string): never {
  throw new AppError('INVALID_REFERENCE', { field });
}

type IssueState = {
  typeId: string;
  statusId: string;
  parentId: string | null;
  sprintId: string | null;
  estimate: number | null;
  assigneeId: string | null;
  labelIds: string[];
};

/** Validates the resulting issue state against project config, features and hierarchy rules. */
async function validateState(
  tx: Tx,
  project: ProjectRow,
  config: ProjectConfig,
  issueId: string | null,
  next: IssueState,
  changed: Set<keyof IssueState>,
): Promise<IssueState> {
  const type = config.types.get(next.typeId) ?? invalid('type');
  if (!config.statuses.has(next.statusId)) invalid('status');
  for (const id of next.labelIds) if (!config.labelIds.has(id)) invalid('labels');
  if (changed.has('assigneeId') && next.assigneeId) await assertAssignable(tx, project, next.assigneeId);

  if (type.level === 'epic' && !project.features.epics)
    throw new AppError('FEATURE_DISABLED', { feature: 'epics' });
  if (changed.has('estimate') && next.estimate !== null && !project.features.estimates) {
    throw new AppError('FEATURE_DISABLED', { feature: 'estimates' });
  }

  let parentLevel: IssueLevel | null = null;
  let parentSprintId: string | null = null;
  if (next.parentId) {
    if (next.parentId === issueId) throw new AppError('INVALID_HIERARCHY');
    const [parent] = await tx
      .select({ level: issueTypes.level, sprintId: issues.sprintId })
      .from(issues)
      .innerJoin(issueTypes, eq(issueTypes.id, issues.typeId))
      .where(and(eq(issues.id, next.parentId), eq(issues.projectId, project.id)));
    if (!parent) invalid('parent');
    parentLevel = parent.level;
    parentSprintId = parent.sprintId;
  }
  const expectedParent: Record<IssueLevel, IssueLevel[]> = {
    epic: [],
    standard: ['epic'],
    subtask: ['standard'],
  };
  if (parentLevel && !expectedParent[type.level].includes(parentLevel))
    throw new AppError('INVALID_HIERARCHY');
  if (type.level === 'subtask' && !parentLevel) throw new AppError('INVALID_HIERARCHY');

  if (issueId && (changed.has('typeId') || changed.has('parentId'))) {
    const children = await tx
      .select({ level: issueTypes.level })
      .from(issues)
      .innerJoin(issueTypes, eq(issueTypes.id, issues.typeId))
      .where(eq(issues.parentId, issueId));
    if (children.some((c) => LEVEL_ORDER[c.level] !== LEVEL_ORDER[type.level] + 1)) {
      throw new AppError('INVALID_HIERARCHY');
    }
  }

  // Sprint placement: epics span sprints; subtasks always follow their parent.
  let sprintId = next.sprintId;
  if (type.level === 'epic') {
    if (changed.has('sprintId') && sprintId) throw new AppError('INVALID_HIERARCHY');
    sprintId = null;
  } else if (type.level === 'subtask') {
    sprintId = parentSprintId;
  } else if (changed.has('sprintId') && sprintId) {
    if (!project.features.sprints) throw new AppError('FEATURE_DISABLED', { feature: 'sprints' });
    const [sprint] = await tx
      .select({ state: sprints.state })
      .from(sprints)
      .where(and(eq(sprints.id, sprintId), eq(sprints.projectId, project.id)));
    if (!sprint) invalid('sprint');
    if (sprint.state === 'closed') throw new AppError('SPRINT_INVALID_STATE');
  }
  return { ...next, sprintId };
}

async function lastRank(tx: Tx, projectId: string) {
  const [row] = await tx
    .select({ rank: issues.rank })
    .from(issues)
    .where(eq(issues.projectId, projectId))
    .orderBy(desc(issues.rank))
    .limit(1);
  return row?.rank ?? null;
}

export async function createIssue(
  tx: Tx,
  project: ProjectRow,
  actorId: string,
  input: CreateIssueInput,
  via: string | null = null,
) {
  if (input.content) parseDocContent(input.content);
  const [counter] = await tx
    .update(projects)
    .set({ issueCounter: sql`${projects.issueCounter} + 1` })
    .where(eq(projects.id, project.id))
    .returning({ number: projects.issueCounter });
  const config = await loadConfig(tx, project.id);

  const provided = new Set(Object.keys(input) as (keyof IssueState)[]);
  const state = await validateState(
    tx,
    project,
    config,
    null,
    {
      typeId: input.typeId ?? config.defaultType!.id,
      statusId: input.statusId ?? config.defaultStatus!.id,
      parentId: input.parentId ?? null,
      sprintId: input.sprintId ?? null,
      estimate: input.estimate ?? null,
      assigneeId: input.assigneeId ?? null,
      labelIds: [...new Set(input.labelIds ?? [])],
    },
    provided,
  );

  let mentionedUserIds: string[] = [];
  const content = input.content ?? EMPTY_DOC;
  const [doc] = await tx
    .insert(documents)
    .values({ content, ...documentDerived(content), updatedBy: actorId })
    .returning({ id: documents.id });
  const category = config.statuses.get(state.statusId)!.category;
  const { labelIds, ...columns } = state;
  const [row] = await tx
    .insert(issues)
    .values({
      ...columns,
      projectId: project.id,
      number: counter!.number,
      title: input.title,
      priority: input.priority ?? 'none',
      dueDate: input.dueDate ?? null,
      reporterId: actorId,
      rank: generateKeyBetween(await lastRank(tx, project.id), null),
      documentId: doc!.id,
      completedAt: category === 'done' ? new Date() : null,
    })
    .returning({ id: issues.id });
  if (labelIds.length)
    await tx.insert(issueLabels).values(labelIds.map((labelId) => ({ issueId: row!.id, labelId })));
  if (input.customValues) {
    const { values, fields } = await normalizeCustomValues(tx, project.id, input.customValues);
    await storeFieldValues(tx, row!.id, values, fields);
  }
  if (input.content) {
    const people = await projectPeople(tx, project);
    const refs = await extractAndStoreRefs(tx, { documentId: doc!.id }, content, people, row!.id, doc!.id);
    mentionedUserIds = refs.addedUserIds;
  }

  // Reporter and assignee watch their new issue.
  await watchIssue(tx, row!.id, actorId);
  if (state.assigneeId && state.assigneeId !== actorId) await watchIssue(tx, row!.id, state.assigneeId);
  await refreshIssueSearchVector(tx, row!.id);

  await recordActivity(tx, {
    projectId: project.id,
    issueId: row!.id,
    actorId,
    action: 'issue.created',
    via,
    payload: {
      sprintId: state.sprintId,
      estimate: state.estimate,
      done: category === 'done',
      statusCategory: category,
    },
  });
  const created = (await findIssues(tx, eq(issues.id, row!.id)))[0]!;
  await runAutomation(tx, project, actorId, created, 'issue.created', new Set(), new Set());
  return { issue: (await findIssues(tx, eq(issues.id, row!.id)))[0]!, mentionedUserIds };
}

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
] as const;

export async function updateIssue(
  tx: Tx,
  project: ProjectRow,
  actorId: string,
  current: IssueRecord,
  patch: UpdateIssueInput,
  options: { rank?: string; depth?: number; via?: string | null } = {},
) {
  const config = await loadConfig(tx, project.id);
  const changed = new Set(
    (Object.keys(patch) as (keyof UpdateIssueInput)[]).filter((k) =>
      k === 'labelIds'
        ? [...new Set(patch.labelIds)].sort().join() !== [...current.labelIds].sort().join()
        : patch[k] !== current[k],
    ),
  );
  const state = await validateState(
    tx,
    project,
    config,
    current.id,
    {
      typeId: patch.typeId ?? current.typeId,
      statusId: patch.statusId ?? current.statusId,
      parentId: patch.parentId !== undefined ? patch.parentId : current.parentId,
      sprintId: patch.sprintId !== undefined ? patch.sprintId : current.sprintId,
      estimate: patch.estimate !== undefined ? patch.estimate : current.estimate,
      assigneeId: patch.assigneeId !== undefined ? patch.assigneeId : current.assigneeId,
      labelIds: patch.labelIds ? [...new Set(patch.labelIds)] : current.labelIds,
    },
    changed as Set<keyof IssueState>,
  );

  const next = { ...current, ...patch, ...state };
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of TRACKED_FIELDS) {
    if (next[field] !== current[field]) changes[field] = { from: current[field], to: next[field] };
  }
  if (changed.has('labelIds')) changes.labelIds = { from: current.labelIds, to: state.labelIds };

  let cfValues: Awaited<ReturnType<typeof normalizeCustomValues>> | null = null;
  if (patch.customValues) {
    cfValues = await normalizeCustomValues(tx, project.id, patch.customValues);
    const currentValues = (await loadFieldValues(tx, [current.id])).get(current.id) ?? {};
    for (const [fieldId, value] of cfValues.values) {
      const name = cfValues.fields.get(fieldId)?.name ?? fieldId;
      if (JSON.stringify(currentValues[fieldId] ?? null) !== JSON.stringify(value)) {
        changes[`cf:${name}`] = { from: currentValues[fieldId] ?? null, to: value };
      }
    }
  }

  const fromCategory: StatusCategory = config.statuses.get(current.statusId)!.category;
  const toCategory: StatusCategory = config.statuses.get(next.statusId)!.category;
  let completedAt = current.completedAt;
  if (fromCategory !== 'done' && toCategory === 'done') completedAt = new Date();
  if (toCategory !== 'done') completedAt = null;
  if (changes.statusId && fromCategory !== toCategory) {
    changes.done = { from: fromCategory === 'done', to: toCategory === 'done' };
  }

  if (Object.keys(changes).length === 0 && !options.rank && !patch.customValues) return current;

  await tx
    .update(issues)
    .set({
      title: next.title,
      typeId: next.typeId,
      statusId: next.statusId,
      priority: next.priority,
      assigneeId: next.assigneeId,
      sprintId: next.sprintId,
      parentId: next.parentId,
      estimate: next.estimate,
      dueDate: next.dueDate,
      completedAt,
      rank: options.rank ?? current.rank,
      updatedAt: new Date(),
    })
    .where(eq(issues.id, current.id));

  if (changes.labelIds) {
    await tx.delete(issueLabels).where(eq(issueLabels.issueId, current.id));
    if (state.labelIds.length) {
      await tx
        .insert(issueLabels)
        .values(state.labelIds.map((labelId) => ({ issueId: current.id, labelId })));
    }
  }
  if (cfValues) await storeFieldValues(tx, current.id, cfValues.values, cfValues.fields);
  if (changes.assigneeId && next.assigneeId && next.assigneeId !== actorId) {
    await watchIssue(tx, current.id, next.assigneeId);
  }
  if (changes.sprintId) {
    await tx.update(issues).set({ sprintId: next.sprintId }).where(eq(issues.parentId, current.id));
  }
  if (changes.title) await refreshIssueSearchVector(tx, current.id);
  if (Object.keys(changes).length > 0) {
    await recordActivity(tx, {
      projectId: project.id,
      issueId: current.id,
      actorId,
      action: 'issue.updated',
      via: options.via ?? null,
      payload: { changes, snapshot: { estimate: next.estimate, done: toCategory === 'done' } },
    });
  }
  const updated = (await findIssues(tx, eq(issues.id, current.id)))[0]!;
  if (Object.keys(changes).length > 0 || options.rank) {
    await runAutomation(
      tx,
      project,
      actorId,
      updated,
      'issue.updated',
      new Set(Object.keys(changes)),
      new Set(cfValues ? [...cfValues.values.keys()] : []),
      options.depth ?? 0,
    );
  }
  return (await findIssues(tx, eq(issues.id, current.id)))[0]!;
}

/** Computes a rank that places the issue between the given neighbours of the visible list. */
export async function rankBetween(
  tx: Tx,
  projectId: string,
  issueId: string,
  prevId?: string | null,
  nextId?: string | null,
) {
  const rankOf = async (id: string | null | undefined) => {
    if (!id || id === issueId) return null;
    const [row] = await tx
      .select({ rank: issues.rank })
      .from(issues)
      .where(and(eq(issues.id, id), eq(issues.projectId, projectId)));
    return row?.rank ?? invalid('neighbour');
  };
  let lo = await rankOf(prevId);
  let hi = await rankOf(nextId);
  const others = and(eq(issues.projectId, projectId), ne(issues.id, issueId));
  if (lo !== null && hi === null) {
    const [row] = await tx
      .select({ rank: issues.rank })
      .from(issues)
      .where(and(others, gt(issues.rank, lo)))
      .orderBy(asc(issues.rank))
      .limit(1);
    hi = row?.rank ?? null;
  } else if (hi !== null && lo === null) {
    const [row] = await tx
      .select({ rank: issues.rank })
      .from(issues)
      .where(and(others, lt(issues.rank, hi)))
      .orderBy(desc(issues.rank))
      .limit(1);
    lo = row?.rank ?? null;
  }
  if (lo !== null && hi !== null && lo >= hi)
    throw new AppError('VALIDATION_ERROR', { reason: 'neighbours out of order' });
  return generateKeyBetween(lo, hi);
}

export async function moveIssue(
  tx: Tx,
  project: ProjectRow,
  actorId: string,
  current: IssueRecord,
  input: { prevId?: string | null; nextId?: string | null; patch?: UpdateIssueInput },
  via: string | null = null,
) {
  await lockProject(tx, project.id);
  const rank =
    input.prevId !== undefined || input.nextId !== undefined
      ? await rankBetween(tx, project.id, current.id, input.prevId, input.nextId)
      : undefined;
  return updateIssue(tx, project, actorId, current, input.patch ?? {}, { ...(rank ? { rank } : {}), via });
}

/** Deletes the issue and its subtasks; returns the ids actually deleted (empty if already gone). */
export async function deleteIssue(
  tx: Tx,
  project: ProjectRow,
  actorId: string,
  issue: IssueRecord,
  via: string | null = null,
): Promise<{ ids: string[]; keys: Record<string, string>; storageKeys: string[] }> {
  const subtasks = await tx
    .select({ id: issues.id, number: issues.number, documentId: issues.documentId })
    .from(issues)
    .innerJoin(issueTypes, eq(issueTypes.id, issues.typeId))
    .where(and(eq(issues.parentId, issue.id), eq(issueTypes.level, 'subtask')));
  const [own] = await tx
    .select({ documentId: issues.documentId })
    .from(issues)
    .where(eq(issues.id, issue.id));
  if (!own) return { ids: [], keys: {}, storageKeys: [] };
  const ids = [issue.id, ...subtasks.map((s) => s.id)];
  const attachmentRows = await tx
    .select({ storageKey: attachments.storageKey })
    .from(attachments)
    .where(inArray(attachments.issueId, ids));
  const storageKeys = attachmentRows.map((row) => row.storageKey);
  const epicChildren = await tx
    .select({ id: issues.id })
    .from(issues)
    .innerJoin(issueTypes, eq(issueTypes.id, issues.typeId))
    .where(and(eq(issues.parentId, issue.id), ne(issueTypes.level, 'subtask')));
  const snapshot = await snapshotIssueTree(tx, ids, issue.id);
  snapshot.epicChildren = epicChildren.map((row) => row.id);
  await insertTrashItem(tx, {
    projectId: project.id,
    kind: 'issue',
    title: issue.title,
    label: issue.key,
    deletedBy: actorId,
    snapshot,
    storageKeys,
  });
  await tx.delete(issues).where(inArray(issues.id, ids));
  await tx
    .delete(documents)
    .where(inArray(documents.id, [own.documentId, ...subtasks.map((s) => s.documentId)]));
  await recordActivity(tx, {
    projectId: project.id,
    actorId,
    action: 'issue.deleted',
    via,
    payload: { issueId: issue.id, key: issue.key, title: issue.title },
  });
  const keys = Object.fromEntries([
    [issue.id, issue.key],
    ...subtasks.map((subtask) => [subtask.id, `${project.key}-${subtask.number}`] as const),
  ]);
  return { ids, keys, storageKeys };
}
