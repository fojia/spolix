import {
  customFieldIdOf,
  isCustomFieldRef,
  PRIORITIES,
  runViewInputSchema,
  updateViewInputSchema,
  viewInputSchema,
  viewResultSchema,
  viewSchema,
  type ViewGroup,
  type ViewQuery,
} from '@app/shared';
import { and, asc, eq, inArray, isNull, max, ne, or } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db/client.ts';
import {
  customFields as customFieldsTable,
  issues,
  issueTypes,
  type ProjectRow,
  sprints,
  statuses,
  views,
} from '../db/schema.ts';
import { loadFieldValues, projectFields, type FieldValue } from '../lib/custom-fields.ts';
import type { IssueRecord } from '../lib/dto.ts';
import { toIssueDto, toViewDto } from '../lib/dto.ts';
import { AppError } from '../lib/errors.ts';
import { selectIssues } from '../lib/issues.ts';
import {
  assertProjectWritable,
  type ProjectAccess,
  projectPeople,
  requireProject,
} from '../lib/project-access.ts';
import { SYSTEM_VIEWS } from '../lib/templates.ts';
import { compileFilter, compileSort } from '../lib/view-query.ts';
import { getWorkspace } from './workspace.ts';

const keyParams = z.object({ key: z.string().min(1).max(10) });
const viewParams = keyParams.extend({ id: z.uuid() });
const MAX_ISSUES = 2000;

const SPRINT_ONLY = new Set(SYSTEM_VIEWS.filter((v) => v.requires === 'sprints').map((v) => v.systemKey));

export async function runViewQuery(db: Db, project: ProjectRow, userId: string, query: ViewQuery) {
  const fields = new Map((await projectFields(db, project.id)).map((f) => [f.id, f]));
  const ws = await getWorkspace(db);
  const ctx = { userId, fields, timeZone: ws?.timeZone ?? 'UTC' };
  const rows = await selectIssues(db)
    .where(and(eq(issues.projectId, project.id), compileFilter(query.filter, ctx)))
    .orderBy(...compileSort(query.sort, ctx))
    .limit(MAX_ISSUES + 1);
  const truncated = rows.length > MAX_ISSUES;
  const list = truncated ? rows.slice(0, MAX_ISSUES) : rows;
  const values = fields.size
    ? await loadFieldValues(
        db,
        list.map((i) => i.id),
      )
    : new Map();
  return {
    issues: list.map((i) => ({
      ...toIssueDto(i),
      customValues: values.get(i.id) ?? {},
    })),
    groups: query.groupBy ? await buildGroups(db, project, query.groupBy, list, values) : null,
    truncated,
  };
}

async function buildGroups(
  db: Db,
  project: ProjectRow,
  groupBy: string,
  list: IssueRecord[],
  values: Map<string, Record<string, FieldValue>>,
): Promise<ViewGroup[]> {
  if (isCustomFieldRef(groupBy)) {
    const fieldId = customFieldIdOf(groupBy);
    const [field] = await db
      .select()
      .from(customFieldsTable)
      .where(and(eq(customFieldsTable.id, fieldId), eq(customFieldsTable.projectId, project.id)));
    if (!field) throw new AppError('VALIDATION_ERROR', { filter: groupBy, reason: 'unknown custom field' });
    const fieldOf = (i: IssueRecord) => {
      const v = values.get(i.id)?.[fieldId];
      return v === undefined || v === null ? null : String(Array.isArray(v) ? v.join(',') : v);
    };
    const optionOrder =
      field.type === 'select' || field.type === 'multi_select'
        ? (field.options ?? []).map((o) => o.id)
        : null;
    const buckets = new Map<string | null, string[]>();
    for (const issue of list) {
      const v = fieldOf(issue);
      const key = v ?? null;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key)!.push(issue.id);
    }
    const entries = [...buckets.entries()];
    entries.sort(([a], [b]) => {
      if (a === null) return 1;
      if (b === null) return -1;
      if (optionOrder) {
        const ia = optionOrder.indexOf(a);
        const ib = optionOrder.indexOf(b);
        return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      }
      return a.localeCompare(b);
    });
    return entries.map(([value, issueIds]) => ({ key: value ?? 'none', value, issueIds }));
  }
  const GROUP_FIELD_FNS = {
    status: (i: IssueRecord) => i.statusId,
    assignee: (i: IssueRecord) => i.assigneeId,
    priority: (i: IssueRecord) => i.priority,
    type: (i: IssueRecord) => i.typeId,
    parent: (i: IssueRecord) => i.parentId,
    sprint: (i: IssueRecord) => i.sprintId,
  } as const;
  const fieldOf = GROUP_FIELD_FNS[groupBy as keyof typeof GROUP_FIELD_FNS];
  if (!fieldOf) throw new AppError('VALIDATION_ERROR', { filter: groupBy, reason: 'unknown group field' });

  // Group order: the configured order for fixed sets; the empty group ("none"/"backlog") comes last.
  let order: (string | null)[];
  switch (groupBy) {
    case 'status':
      order = (
        await db
          .select({ id: statuses.id })
          .from(statuses)
          .where(eq(statuses.projectId, project.id))
          .orderBy(asc(statuses.position))
      ).map((s) => s.id);
      break;
    case 'type':
      order = (
        await db
          .select({ id: issueTypes.id })
          .from(issueTypes)
          .where(
            and(
              eq(issueTypes.projectId, project.id),
              project.features.epics ? undefined : ne(issueTypes.level, 'epic'),
            ),
          )
          .orderBy(asc(issueTypes.position))
      ).map((t) => t.id);
      break;
    case 'priority':
      order = [...PRIORITIES].reverse();
      break;
    case 'sprint': {
      const used = [...new Set(list.map((i) => i.sprintId).filter((id): id is string => id !== null))];
      const rows = await db
        .select({ id: sprints.id, state: sprints.state })
        .from(sprints)
        .where(
          and(
            eq(sprints.projectId, project.id),
            or(ne(sprints.state, 'closed'), used.length ? inArray(sprints.id, used) : undefined),
          ),
        )
        .orderBy(asc(sprints.createdAt));
      const stateOrder = { active: 0, planned: 1, closed: 2 };
      order = [...rows.sort((a, b) => stateOrder[a.state] - stateOrder[b.state]).map((s) => s.id), null];
      break;
    }
    case 'assignee': {
      const people = await projectPeople(db, project);
      const used = new Set(list.map((i) => i.assigneeId));
      order = [
        ...people.filter((p) => used.has(p.id)).map((p) => p.id),
        ...[...used].filter((id) => id && !people.some((p) => p.id === id)),
        null,
      ];
      break;
    }
    case 'parent': {
      const used = new Set(list.map((i) => i.parentId));
      order = [...used].filter((id): id is string => id !== null);
      order.push(null);
      break;
    }
    default:
      throw new AppError('VALIDATION_ERROR', { filter: groupBy, reason: 'unknown group field' });
  }

  const buckets = new Map<string | null, string[]>(order.map((v) => [v, []]));
  for (const issue of list) {
    const value = fieldOf(issue);
    if (!buckets.has(value)) buckets.set(value, []);
    buckets.get(value)!.push(issue.id);
  }
  return [...buckets.entries()].map(([value, issueIds]) => ({ key: value ?? 'none', value, issueIds }));
}

export const viewsRoutes: FastifyPluginAsyncZod = async (app) => {
  const changed = (projectKey: string) => app.events.publish({ type: 'project.changed', projectKey });

  async function loadView(access: ProjectAccess, id: string) {
    const [view] = await app.db
      .select()
      .from(views)
      .where(and(eq(views.id, id), eq(views.projectId, access.project.id)));
    if (!view || (view.ownerId && view.ownerId !== access.user.id)) throw new AppError('NOT_FOUND');
    return view;
  }

  function assertCanEdit(access: ProjectAccess, view: typeof views.$inferSelect) {
    const allowed = view.systemKey ? access.role === 'admin' : view.ownerId ? true : access.role !== 'viewer';
    if (!allowed) throw new AppError('FORBIDDEN');
  }

  app.get(
    '/projects/:key/views',
    { schema: { params: keyParams, response: { 200: z.object({ views: z.array(viewSchema) }) } } },
    async (request) => {
      const { project, user } = await requireProject(request, request.params, 'project.view');
      const rows = await app.db
        .select()
        .from(views)
        .where(and(eq(views.projectId, project.id), or(isNull(views.ownerId), eq(views.ownerId, user.id))))
        .orderBy(asc(views.position), asc(views.createdAt));
      const visible = rows.filter(
        (v) => project.features.sprints || !v.systemKey || !SPRINT_ONLY.has(v.systemKey),
      );
      return { views: visible.map(toViewDto) };
    },
  );

  app.post(
    '/projects/:key/views',
    { schema: { params: keyParams, body: viewInputSchema, response: { 200: viewSchema } } },
    async (request) => {
      const { personal, ...input } = request.body;
      const { project, user } = await requireProject(
        request,
        request.params,
        personal ? 'project.view' : 'issues.write',
      );
      assertProjectWritable(project);
      if (input.layout === 'backlog' && !project.features.sprints)
        throw new AppError('FEATURE_DISABLED', { feature: 'sprints' });
      const [{ value }] = (await app.db
        .select({ value: max(views.position) })
        .from(views)
        .where(eq(views.projectId, project.id))) as [{ value: number | null }];
      const [row] = await app.db
        .insert(views)
        .values({
          ...input,
          projectId: project.id,
          ownerId: personal ? user.id : null,
          position: (value ?? 0) + 1,
        })
        .returning();
      if (!personal) changed(project.key);
      return toViewDto(row!);
    },
  );

  app.patch(
    '/projects/:key/views/:id',
    { schema: { params: viewParams, body: updateViewInputSchema, response: { 200: viewSchema } } },
    async (request) => {
      const access = await requireProject(request, request.params, 'project.view');
      assertProjectWritable(access.project);
      const view = await loadView(access, request.params.id);
      assertCanEdit(access, view);
      const { position, ...fields } = request.body;
      if (view.systemKey && fields.layout !== undefined && fields.layout !== view.layout)
        throw new AppError('FORBIDDEN');
      if (fields.layout === 'backlog' && !access.project.features.sprints)
        throw new AppError('FEATURE_DISABLED', { feature: 'sprints' });
      if (position !== undefined && !view.ownerId && access.role !== 'admin') throw new AppError('FORBIDDEN');
      let sharedChanged = false;
      const updated = await app.db.transaction(async (tx) => {
        if (position !== undefined) {
          // Shared views and each user's personal views are numbered in separate sets.
          const siblings = await tx
            .select()
            .from(views)
            .where(
              and(
                eq(views.projectId, access.project.id),
                view.ownerId ? eq(views.ownerId, view.ownerId) : isNull(views.ownerId),
              ),
            )
            .orderBy(asc(views.position), asc(views.createdAt));
          const set = view.ownerId
            ? siblings
            : siblings.filter(
                (v) => access.project.features.sprints || !v.systemKey || !SPRINT_ONLY.has(v.systemKey),
              );
          const from = set.findIndex((v) => v.id === view.id);
          const to = Math.min(Math.max(position, 0), set.length - 1);
          if (from !== -1 && from !== to) {
            const reordered = [...set];
            const [moved] = reordered.splice(from, 1);
            reordered.splice(to, 0, moved!);
            for (const [index, sibling] of reordered.entries()) {
              if (sibling.position !== index) {
                await tx.update(views).set({ position: index }).where(eq(views.id, sibling.id));
                sharedChanged = sharedChanged || !sibling.ownerId;
              }
            }
          }
        }
        if (Object.keys(fields).length) {
          sharedChanged = sharedChanged || !view.ownerId;
          const rows = await tx.update(views).set(fields).where(eq(views.id, view.id)).returning();
          return rows[0]!;
        }
        const [row] = await tx.select().from(views).where(eq(views.id, view.id));
        return row!;
      });
      if (sharedChanged) changed(access.project.key);
      return toViewDto(updated!);
    },
  );

  app.delete('/projects/:key/views/:id', { schema: { params: viewParams } }, async (request, reply) => {
    const access = await requireProject(request, request.params, 'project.view');
    assertProjectWritable(access.project);
    const view = await loadView(access, request.params.id);
    if (view.systemKey) throw new AppError('FORBIDDEN');
    assertCanEdit(access, view);
    await app.db.delete(views).where(eq(views.id, view.id));
    if (!view.ownerId) changed(access.project.key);
    return reply.status(204).send();
  });

  app.post(
    '/projects/:key/views/run',
    {
      config: { readScope: true },
      schema: { params: keyParams, body: runViewInputSchema, response: { 200: viewResultSchema } },
    },
    async (request) => {
      const { project, user } = await requireProject(request, request.params, 'project.view');
      return runViewQuery(app.db, project, user.id, request.body.query);
    },
  );
};
