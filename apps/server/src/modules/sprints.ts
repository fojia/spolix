import { resources } from '@app/i18n';
import {
  burndownSchema,
  completeSprintInputSchema,
  createSprintInputSchema,
  SPRINT_STATES,
  type SprintReport,
  sprintSchema,
  startSprintInputSchema,
  updateSprintInputSchema,
} from '@app/shared';
import { and, asc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../db/client.ts';
import {
  activity,
  issues,
  issueTypes,
  type ProjectRow,
  projects,
  type SprintRow,
  sprints,
  statuses,
} from '../db/schema.ts';
import { recordActivity } from '../lib/activity.ts';
import { provenanceOf } from '../lib/auth.ts';
import { type BurndownEvent, computeBurndown } from '../lib/burndown.ts';
import { isUniqueViolation } from '../lib/db-errors.ts';
import { toSprintDto } from '../lib/dto.ts';
import { AppError } from '../lib/errors.ts';
import { type ProjectAccess, requireProject } from '../lib/project-access.ts';
import { getWorkspace } from './workspace.ts';

const keyParams = z.object({ key: z.string().min(1).max(10) });
const sprintParams = keyParams.extend({ id: z.uuid() });

/** Non-subtask issues currently in the sprint, with their done state. */
async function sprintIssues(tx: Tx, sprintId: string) {
  return tx
    .select({ id: issues.id, estimate: issues.estimate, done: sql<boolean>`${statuses.category} = 'done'` })
    .from(issues)
    .innerJoin(statuses, eq(statuses.id, issues.statusId))
    .innerJoin(issueTypes, eq(issueTypes.id, issues.typeId))
    .where(and(eq(issues.sprintId, sprintId), sql`${issueTypes.level} <> 'subtask'`));
}

const summarize = (list: { estimate: number | null }[]) => ({
  count: list.length,
  points: list.reduce((sum, i) => sum + (i.estimate ?? 0), 0),
});

export const sprintsRoutes: FastifyPluginAsyncZod = async (app) => {
  const changed = (projectKey: string) => app.events.publish({ type: 'project.changed', projectKey });

  async function loadSprint(access: ProjectAccess, id: string, tx: Tx | typeof app.db = app.db) {
    const [sprint] = await tx
      .select()
      .from(sprints)
      .where(and(eq(sprints.id, id), eq(sprints.projectId, access.project.id)));
    if (!sprint) throw new AppError('NOT_FOUND');
    return sprint;
  }

  function requireSprints(project: ProjectRow) {
    if (!project.features.sprints) throw new AppError('FEATURE_DISABLED', { feature: 'sprints' });
  }

  app.get(
    '/projects/:key/sprints',
    {
      schema: {
        params: keyParams,
        querystring: z.object({ state: z.enum(SPRINT_STATES).optional() }),
        response: { 200: z.object({ sprints: z.array(sprintSchema) }) },
      },
    },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.view');
      const rows = await app.db
        .select()
        .from(sprints)
        .where(
          and(
            eq(sprints.projectId, project.id),
            request.query.state ? eq(sprints.state, request.query.state) : undefined,
          ),
        )
        .orderBy(asc(sprints.createdAt));
      return { sprints: rows.map(toSprintDto) };
    },
  );

  app.post(
    '/projects/:key/sprints',
    { schema: { params: keyParams, body: createSprintInputSchema, response: { 200: sprintSchema } } },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'sprints.manage');
      requireSprints(project);
      const locale = (await getWorkspace(app.db))?.defaultLocale ?? 'en';
      const sprint = await app.db.transaction(async (tx) => {
        const [counter] = await tx
          .update(projects)
          .set({ sprintCounter: sql`${projects.sprintCounter} + 1` })
          .where(eq(projects.id, project.id))
          .returning({ number: projects.sprintCounter });
        const name =
          request.body.name ??
          resources[locale].templates.sprint.replace('{{number}}', String(counter!.number));
        const [row] = await tx
          .insert(sprints)
          .values({ projectId: project.id, name, goal: request.body.goal ?? null })
          .returning();
        return row!;
      });
      changed(project.key);
      return toSprintDto(sprint);
    },
  );

  app.patch(
    '/projects/:key/sprints/:id',
    { schema: { params: sprintParams, body: updateSprintInputSchema, response: { 200: sprintSchema } } },
    async (request) => {
      const access = await requireProject(request, request.params, 'sprints.manage');
      const sprint = await loadSprint(access, request.params.id);
      if (sprint.state === 'closed') throw new AppError('SPRINT_INVALID_STATE');
      const next = { ...sprint, ...request.body };
      if (next.startDate && next.endDate && next.endDate < next.startDate) {
        throw new AppError('VALIDATION_ERROR', { field: 'endDate' });
      }
      if (!Object.keys(request.body).length) return toSprintDto(sprint);
      const [row] = await app.db
        .update(sprints)
        .set(request.body)
        .where(eq(sprints.id, sprint.id))
        .returning();
      changed(access.project.key);
      return toSprintDto(row!);
    },
  );

  app.delete('/projects/:key/sprints/:id', { schema: { params: sprintParams } }, async (request, reply) => {
    const access = await requireProject(request, request.params, 'sprints.manage');
    const sprint = await loadSprint(access, request.params.id);
    if (sprint.state !== 'planned') throw new AppError('SPRINT_INVALID_STATE');
    await app.db.transaction(async (tx) => {
      await tx.update(issues).set({ sprintId: null }).where(eq(issues.sprintId, sprint.id));
      await tx.delete(sprints).where(eq(sprints.id, sprint.id));
    });
    changed(access.project.key);
    return reply.status(204).send();
  });

  app.post(
    '/projects/:key/sprints/:id/start',
    { schema: { params: sprintParams, body: startSprintInputSchema, response: { 200: sprintSchema } } },
    async (request) => {
      const access = await requireProject(request, request.params, 'sprints.manage');
      requireSprints(access.project);
      const sprint = await loadSprint(access, request.params.id);
      if (sprint.state !== 'planned') throw new AppError('SPRINT_INVALID_STATE');
      let row: SprintRow;
      try {
        row = await app.db.transaction(async (tx) => {
          const snapshot = { issues: await sprintIssues(tx, sprint.id) };
          const [updated] = await tx
            .update(sprints)
            .set({
              state: 'active',
              startDate: request.body.startDate,
              endDate: request.body.endDate,
              goal: request.body.goal ?? sprint.goal,
              startedAt: sql`now()`,
              startSnapshot: snapshot,
            })
            .where(and(eq(sprints.id, sprint.id), eq(sprints.state, 'planned')))
            .returning();
          if (!updated) throw new AppError('SPRINT_INVALID_STATE');
          await recordActivity(tx, {
            projectId: access.project.id,
            actorId: access.user.id,
            action: 'sprint.started',
            via: provenanceOf(request),
            payload: { sprintId: sprint.id, name: sprint.name },
          });
          return updated;
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new AppError('SPRINT_ALREADY_ACTIVE');
        throw error;
      }
      changed(access.project.key);
      return toSprintDto(row);
    },
  );

  app.post(
    '/projects/:key/sprints/:id/complete',
    { schema: { params: sprintParams, body: completeSprintInputSchema, response: { 200: sprintSchema } } },
    async (request) => {
      const access = await requireProject(request, request.params, 'sprints.manage');
      const { project, user } = access;
      const row = await app.db.transaction(async (tx) => {
        const [sprint] = await tx
          .select()
          .from(sprints)
          .where(and(eq(sprints.id, request.params.id), eq(sprints.projectId, project.id)))
          .for('update');
        if (!sprint) throw new AppError('NOT_FOUND');
        if (sprint.state !== 'active') throw new AppError('SPRINT_INVALID_STATE');

        const target = request.body.moveOpenIssuesTo === 'backlog' ? null : request.body.moveOpenIssuesTo;
        if (target) {
          const destination = await loadSprint(access, target, tx);
          if (destination.state !== 'planned') throw new AppError('SPRINT_INVALID_STATE');
        }

        const current = await sprintIssues(tx, sprint.id);
        const committed = sprint.startSnapshot?.issues ?? [];
        const committedIds = new Set(committed.map((i) => i.id));
        const currentIds = new Set(current.map((i) => i.id));
        const open = current.filter((i) => !i.done);
        const report: SprintReport = {
          committed: summarize(committed),
          completed: summarize(current.filter((i) => i.done)),
          added: summarize(current.filter((i) => !committedIds.has(i.id))),
          removed: summarize(committed.filter((i) => !currentIds.has(i.id))),
          moved: summarize(open),
        };

        if (open.length) {
          const openIds = open.map((i) => i.id);
          await tx
            .update(issues)
            .set({ sprintId: target, updatedAt: new Date() })
            .where(sql`${inArray(issues.id, openIds)} or ${inArray(issues.parentId, openIds)}`);
          await tx.insert(activity).values(
            open.map((i) => ({
              projectId: project.id,
              issueId: i.id,
              actorId: user.id,
              action: 'issue.updated',
              via: provenanceOf(request),
              payload: {
                changes: { sprintId: { from: sprint.id, to: target } },
                snapshot: { estimate: i.estimate, done: false },
              },
            })),
          );
        }
        const [updated] = await tx
          .update(sprints)
          .set({ state: 'closed', completedAt: sql`now()`, report })
          .where(eq(sprints.id, sprint.id))
          .returning();
        await recordActivity(tx, {
          projectId: project.id,
          actorId: user.id,
          action: 'sprint.completed',
          via: provenanceOf(request),
          payload: { sprintId: sprint.id, name: sprint.name, report },
        });
        return updated!;
      });
      changed(project.key);
      return toSprintDto(row);
    },
  );

  app.get(
    '/projects/:key/sprints/:id/burndown',
    { schema: { params: sprintParams, response: { 200: burndownSchema } } },
    async (request) => {
      const access = await requireProject(request, request.params, 'project.view');
      const sprint = await loadSprint(access, request.params.id);
      if (sprint.state === 'planned' || !sprint.startDate || !sprint.endDate || !sprint.startedAt) {
        throw new AppError('SPRINT_INVALID_STATE');
      }
      const rows = await app.db
        .select({
          issueId: activity.issueId,
          action: activity.action,
          payload: activity.payload,
          createdAt: activity.createdAt,
        })
        .from(activity)
        .where(
          and(
            eq(activity.projectId, access.project.id),
            gte(activity.createdAt, sprint.startedAt),
            inArray(activity.action, ['issue.created', 'issue.updated', 'issue.deleted']),
            // Moves made by the completion itself share its timestamp and are excluded.
            sprint.completedAt ? lt(activity.createdAt, sprint.completedAt) : undefined,
          ),
        )
        .orderBy(asc(activity.createdAt));

      const subtasks = await app.db
        .select({ id: issues.id })
        .from(issues)
        .innerJoin(issueTypes, eq(issueTypes.id, issues.typeId))
        .where(and(eq(issues.projectId, access.project.id), eq(issueTypes.level, 'subtask')));

      type Payload = {
        issueId?: string;
        sprintId?: string | null;
        estimate?: number | null;
        done?: boolean;
        changes?: Record<string, { from: never; to: never }>;
        snapshot?: BurndownEvent['snapshot'];
      };
      const events = rows.flatMap((r): BurndownEvent[] => {
        const payload = r.payload as Payload;
        if (r.action === 'issue.deleted')
          return payload.issueId ? [{ issueId: payload.issueId, at: r.createdAt, deleted: true }] : [];
        if (!r.issueId) return [];
        if (r.action === 'issue.created') {
          const created = {
            sprintId: payload.sprintId ?? null,
            estimate: payload.estimate ?? null,
            done: payload.done ?? false,
          };
          return [{ issueId: r.issueId, at: r.createdAt, created }];
        }
        const changes = payload.changes ?? {};
        return [
          {
            issueId: r.issueId,
            at: r.createdAt,
            sprintId: changes.sprintId,
            estimate: changes.estimate,
            done: changes.done,
            snapshot: payload.snapshot,
          },
        ];
      });

      const ws = await getWorkspace(app.db);
      const unit = access.project.features.estimates ? ('points' as const) : ('issues' as const);
      const { ideal, actual } = computeBurndown({
        sprintId: sprint.id,
        startDate: sprint.startDate,
        endDate: sprint.endDate,
        snapshot: sprint.startSnapshot ?? { issues: [] },
        events,
        unit,
        until: sprint.completedAt ?? new Date(),
        timeZone: ws?.timeZone ?? 'UTC',
        ignored: new Set(subtasks.map((s) => s.id)),
      });
      return { unit, startDate: sprint.startDate, endDate: sprint.endDate, ideal, actual };
    },
  );
};
