import {
  automationRuleInputSchema,
  automationRuleSchema,
  customFieldInputSchema,
  customFieldSchema,
  deleteWithMoveQuerySchema,
  issueTypeInputSchema,
  issueTypeSchema,
  labelInputSchema,
  labelSchema,
  reorderInputSchema,
  statusInputSchema,
  statusSchema,
  updateAutomationRuleInputSchema,
  updateCustomFieldInputSchema,
} from '@app/shared';
import { and, asc, count, eq, max, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Tx } from '../db/client.ts';
import {
  automationRules,
  customFields,
  issueFieldValues,
  issues,
  issueTypes,
  labels,
  statuses,
} from '../db/schema.ts';
import { toRuleDto } from '../lib/automation.ts';
import { toFieldDto } from '../lib/custom-fields.ts';
import { isUniqueViolation } from '../lib/db-errors.ts';
import { AppError } from '../lib/errors.ts';
import { requireProject } from '../lib/project-access.ts';

const keyParams = z.object({ key: z.string().min(1).max(10) });
const itemParams = keyParams.extend({ id: z.uuid() });

export const projectConfigRoutes: FastifyPluginAsyncZod = async (app) => {
  const changed = (projectKey: string) => app.events.publish({ type: 'project.changed', projectKey });

  // ---------- Statuses ----------

  app.post(
    '/projects/:key/statuses',
    { schema: { params: keyParams, body: statusInputSchema, response: { 200: statusSchema } } },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      const [{ value }] = (await app.db
        .select({ value: max(statuses.position) })
        .from(statuses)
        .where(eq(statuses.projectId, project.id))) as [{ value: number | null }];
      const [row] = await app.db
        .insert(statuses)
        .values({ ...request.body, projectId: project.id, position: (value ?? -1) + 1 })
        .returning();
      changed(project.key);
      return row!;
    },
  );

  app.patch(
    '/projects/:key/statuses/:id',
    { schema: { params: itemParams, body: statusInputSchema.partial(), response: { 200: statusSchema } } },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      const row = await app.db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(statuses)
          .where(and(eq(statuses.id, request.params.id), eq(statuses.projectId, project.id)));
        if (!existing) throw new AppError('NOT_FOUND');
        if (!Object.keys(request.body).length) return existing;
        const [updated] = await tx
          .update(statuses)
          .set(request.body)
          .where(eq(statuses.id, existing.id))
          .returning();
        if (request.body.category && request.body.category !== existing.category) {
          if (request.body.category === 'done') {
            await tx
              .update(issues)
              .set({ completedAt: sql`coalesce(${issues.completedAt}, now())` })
              .where(eq(issues.statusId, existing.id));
          } else if (existing.category === 'done') {
            await tx.update(issues).set({ completedAt: null }).where(eq(issues.statusId, existing.id));
          }
        }
        return updated!;
      });
      changed(project.key);
      return row;
    },
  );

  app.post(
    '/projects/:key/statuses/reorder',
    { schema: { params: keyParams, body: reorderInputSchema } },
    async (request, reply) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      await reorder(project.id, request.body.ids, statuses);
      changed(project.key);
      return reply.status(204).send();
    },
  );

  app.delete(
    '/projects/:key/statuses/:id',
    { schema: { params: itemParams, querystring: deleteWithMoveQuerySchema } },
    async (request, reply) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      await app.db.transaction(async (tx) => {
        const all = await tx.select().from(statuses).where(eq(statuses.projectId, project.id));
        if (!all.some((s) => s.id === request.params.id)) throw new AppError('NOT_FOUND');
        if (all.length === 1) throw new AppError('LAST_ITEM');
        await moveIssuesAway(
          tx,
          'status',
          request.params.id,
          request.query.moveTo,
          all.map((s) => s.id),
        );
        await tx.delete(statuses).where(eq(statuses.id, request.params.id));
      });
      changed(project.key);
      return reply.status(204).send();
    },
  );

  // ---------- Issue types ----------

  app.post(
    '/projects/:key/issue-types',
    { schema: { params: keyParams, body: issueTypeInputSchema, response: { 200: issueTypeSchema } } },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      const [{ value }] = (await app.db
        .select({ value: max(issueTypes.position) })
        .from(issueTypes)
        .where(eq(issueTypes.projectId, project.id))) as [{ value: number | null }];
      const [row] = await app.db
        .insert(issueTypes)
        .values({ ...request.body, projectId: project.id, position: (value ?? -1) + 1 })
        .returning();
      changed(project.key);
      return row!;
    },
  );

  app.patch(
    '/projects/:key/issue-types/:id',
    {
      // The level can't change: existing issues and hierarchy depend on it.
      schema: {
        params: itemParams,
        body: issueTypeInputSchema.omit({ level: true }).partial(),
        response: { 200: issueTypeSchema },
      },
    },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      if (!Object.keys(request.body).length) {
        const [row] = await app.db
          .select()
          .from(issueTypes)
          .where(and(eq(issueTypes.id, request.params.id), eq(issueTypes.projectId, project.id)));
        if (!row) throw new AppError('NOT_FOUND');
        return row;
      }
      const [row] = await app.db
        .update(issueTypes)
        .set(request.body)
        .where(and(eq(issueTypes.id, request.params.id), eq(issueTypes.projectId, project.id)))
        .returning();
      if (!row) throw new AppError('NOT_FOUND');
      changed(project.key);
      return row;
    },
  );

  app.post(
    '/projects/:key/issue-types/reorder',
    { schema: { params: keyParams, body: reorderInputSchema } },
    async (request, reply) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      await reorder(project.id, request.body.ids, issueTypes);
      changed(project.key);
      return reply.status(204).send();
    },
  );

  app.delete(
    '/projects/:key/issue-types/:id',
    { schema: { params: itemParams, querystring: deleteWithMoveQuerySchema } },
    async (request, reply) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      await app.db.transaction(async (tx) => {
        const all = await tx.select().from(issueTypes).where(eq(issueTypes.projectId, project.id));
        const target = all.find((t) => t.id === request.params.id);
        if (!target) throw new AppError('NOT_FOUND');
        const sameLevel = all.filter((t) => t.level === target.level);
        if (sameLevel.length === 1) throw new AppError('LAST_ITEM');
        await moveIssuesAway(
          tx,
          'type',
          target.id,
          request.query.moveTo,
          sameLevel.map((t) => t.id),
        );
        await tx.delete(issueTypes).where(eq(issueTypes.id, target.id));
      });
      changed(project.key);
      return reply.status(204).send();
    },
  );

  // ---------- Labels ----------

  app.post(
    '/projects/:key/labels',
    { schema: { params: keyParams, body: labelInputSchema, response: { 200: labelSchema } } },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'issues.write');
      try {
        const [row] = await app.db
          .insert(labels)
          .values({ ...request.body, projectId: project.id })
          .returning();
        changed(project.key);
        return row!;
      } catch (error) {
        if (isUniqueViolation(error))
          throw new AppError('VALIDATION_ERROR', { field: 'name', reason: 'duplicate' });
        throw error;
      }
    },
  );

  app.patch(
    '/projects/:key/labels/:id',
    { schema: { params: itemParams, body: labelInputSchema.partial(), response: { 200: labelSchema } } },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      if (!Object.keys(request.body).length) {
        const [row] = await app.db
          .select()
          .from(labels)
          .where(and(eq(labels.id, request.params.id), eq(labels.projectId, project.id)));
        if (!row) throw new AppError('NOT_FOUND');
        return row;
      }
      try {
        const [row] = await app.db
          .update(labels)
          .set(request.body)
          .where(and(eq(labels.id, request.params.id), eq(labels.projectId, project.id)))
          .returning();
        if (!row) throw new AppError('NOT_FOUND');
        changed(project.key);
        return row;
      } catch (error) {
        if (isUniqueViolation(error))
          throw new AppError('VALIDATION_ERROR', { field: 'name', reason: 'duplicate' });
        throw error;
      }
    },
  );

  app.delete('/projects/:key/labels/:id', { schema: { params: itemParams } }, async (request, reply) => {
    const { project } = await requireProject(request, request.params, 'project.manage');
    await app.db
      .delete(labels)
      .where(and(eq(labels.id, request.params.id), eq(labels.projectId, project.id)));
    changed(project.key);
    return reply.status(204).send();
  });

  // ---------- Custom fields ----------

  const fieldSelectTypes = new Set(['select', 'multi_select']);

  app.post(
    '/projects/:key/fields',
    { schema: { params: keyParams, body: customFieldInputSchema, response: { 200: customFieldSchema } } },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      const { options, ...rest } = request.body;
      const needsOptions = fieldSelectTypes.has(rest.type);
      if (needsOptions && !options?.length)
        throw new AppError('VALIDATION_ERROR', { field: 'options', reason: 'required' });
      if (!needsOptions && options?.length)
        throw new AppError('VALIDATION_ERROR', { field: 'options', reason: 'not allowed' });
      const [{ value }] = (await app.db
        .select({ value: max(customFields.position) })
        .from(customFields)
        .where(eq(customFields.projectId, project.id))) as [{ value: number | null }];
      const [row] = await app.db
        .insert(customFields)
        .values({
          ...rest,
          projectId: project.id,
          position: (value ?? -1) + 1,
          options: needsOptions
            ? options!.map((o, i) => ({
                id: `opt-${i + 1}-${Math.random().toString(36).slice(2, 8)}`,
                name: o.name,
                color: o.color,
              }))
            : null,
        })
        .returning();
      changed(project.key);
      return toFieldDto(row!);
    },
  );

  app.patch(
    '/projects/:key/fields/:id',
    {
      schema: {
        params: itemParams,
        body: updateCustomFieldInputSchema,
        response: { 200: customFieldSchema },
      },
    },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      const [existing] = await app.db
        .select()
        .from(customFields)
        .where(and(eq(customFields.id, request.params.id), eq(customFields.projectId, project.id)));
      if (!existing) throw new AppError('NOT_FOUND');
      const { options, ...rest } = request.body;
      const type = rest.type ?? existing.type;
      const needsOptions = fieldSelectTypes.has(type);
      let nextOptions = existing.options;
      if (options !== undefined) {
        if (!needsOptions)
          throw new AppError('VALIDATION_ERROR', { field: 'options', reason: 'not allowed' });
        // Keep existing option ids stable where names match, so stored values survive renames.
        nextOptions = options.map((o, i) => {
          const prev = existing.options?.find((p) => p.name === o.name);
          return {
            id: prev?.id ?? `opt-${i + 1}-${Math.random().toString(36).slice(2, 8)}`,
            name: o.name,
            color: o.color ?? prev?.color,
          };
        });
      } else if (needsOptions && !nextOptions?.length) {
        throw new AppError('VALIDATION_ERROR', { field: 'options', reason: 'required' });
      }
      // Type changes would invalidate stored values; only allow when no values exist.
      if (rest.type && rest.type !== existing.type) {
        const [{ value }] = (await app.db
          .select({ value: count() })
          .from(issueFieldValues)
          .where(eq(issueFieldValues.fieldId, existing.id))) as [{ value: number }];
        if (value > 0) throw new AppError('VALIDATION_ERROR', { field: 'type', reason: 'in use' });
      }
      const [row] = await app.db
        .update(customFields)
        .set({ ...rest, options: nextOptions })
        .where(eq(customFields.id, existing.id))
        .returning();
      changed(project.key);
      return toFieldDto(row!);
    },
  );

  app.delete('/projects/:key/fields/:id', { schema: { params: itemParams } }, async (request, reply) => {
    const { project } = await requireProject(request, request.params, 'project.manage');
    const deleted = await app.db
      .delete(customFields)
      .where(and(eq(customFields.id, request.params.id), eq(customFields.projectId, project.id)))
      .returning({ id: customFields.id });
    if (!deleted.length) throw new AppError('NOT_FOUND');
    changed(project.key);
    return reply.status(204).send();
  });

  // ---------- Automation rules ----------

  app.get(
    '/projects/:key/automation',
    { schema: { params: keyParams, response: { 200: z.object({ rules: z.array(automationRuleSchema) }) } } },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.view');
      const rows = await app.db
        .select()
        .from(automationRules)
        .where(eq(automationRules.projectId, project.id))
        .orderBy(asc(automationRules.createdAt), asc(automationRules.id));
      return { rules: rows.map(toRuleDto) };
    },
  );

  app.post(
    '/projects/:key/automation',
    {
      schema: { params: keyParams, body: automationRuleInputSchema, response: { 200: automationRuleSchema } },
    },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      validateEstimateActions(request.body.actions);
      const [row] = await app.db
        .insert(automationRules)
        .values({ ...request.body, projectId: project.id })
        .returning();
      changed(project.key);
      return toRuleDto(row!);
    },
  );

  app.patch(
    '/projects/:key/automation/:id',
    {
      schema: {
        params: itemParams,
        body: updateAutomationRuleInputSchema,
        response: { 200: automationRuleSchema },
      },
    },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      validateEstimateActions(request.body.actions);
      if (!Object.keys(request.body).length) {
        const [row] = await app.db
          .select()
          .from(automationRules)
          .where(and(eq(automationRules.id, request.params.id), eq(automationRules.projectId, project.id)));
        if (!row) throw new AppError('NOT_FOUND');
        return toRuleDto(row);
      }
      const [row] = await app.db
        .update(automationRules)
        // Editing a rule is the remediation for a broken one, so any change clears the recorded failure.
        .set({ ...request.body, lastError: null, lastErrorAt: null })
        .where(and(eq(automationRules.id, request.params.id), eq(automationRules.projectId, project.id)))
        .returning();
      if (!row) throw new AppError('NOT_FOUND');
      changed(project.key);
      return toRuleDto(row);
    },
  );

  app.delete('/projects/:key/automation/:id', { schema: { params: itemParams } }, async (request, reply) => {
    const { project } = await requireProject(request, request.params, 'project.manage');
    const deleted = await app.db
      .delete(automationRules)
      .where(and(eq(automationRules.id, request.params.id), eq(automationRules.projectId, project.id)))
      .returning({ id: automationRules.id });
    if (!deleted.length) throw new AppError('NOT_FOUND');
    changed(project.key);
    return reply.status(204).send();
  });

  async function reorder(projectId: string, ids: string[], table: typeof statuses | typeof issueTypes) {
    await app.db.transaction(async (tx) => {
      const rows = await tx.select({ id: table.id }).from(table).where(eq(table.projectId, projectId));
      const existing = new Set(rows.map((r) => r.id));
      if (ids.length !== existing.size || !ids.every((id) => existing.has(id))) {
        throw new AppError('VALIDATION_ERROR', { reason: 'ids must list every item exactly once' });
      }
      for (const [position, id] of ids.entries())
        await tx.update(table).set({ position }).where(eq(table.id, id));
    });
  }
};

function validateEstimateActions(actions: { type: string; field?: string; value?: unknown }[] | undefined) {
  for (const action of actions ?? []) {
    if (action.type !== 'set' || action.field !== 'estimate' || action.value === '') continue;
    const value = Number(action.value);
    if (!Number.isInteger(value) || value < 0 || value > 1000) {
      throw new AppError('VALIDATION_ERROR', { field: 'actions' });
    }
  }
}

/** Before deleting a status/type: move its issues to `moveTo` (required if any issues use it). */
async function moveIssuesAway(
  tx: Tx,
  kind: 'status' | 'type',
  id: string,
  moveTo: string | undefined,
  allowed: string[],
) {
  const column = kind === 'status' ? issues.statusId : issues.typeId;
  const [{ value }] = (await tx.select({ value: count() }).from(issues).where(eq(column, id))) as [
    { value: number },
  ];
  if (value === 0) return;
  if (!moveTo || moveTo === id || !allowed.includes(moveTo)) throw new AppError('IN_USE', { issues: value });
  if (kind === 'type') {
    await tx.update(issues).set({ typeId: moveTo }).where(eq(column, id));
    return;
  }
  const [target] = await tx
    .select({ category: statuses.category })
    .from(statuses)
    .where(eq(statuses.id, moveTo));
  await tx
    .update(issues)
    .set({
      statusId: moveTo,
      completedAt: target!.category === 'done' ? sql`coalesce(${issues.completedAt}, now())` : null,
    })
    .where(eq(column, id));
}
