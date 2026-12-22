import {
  updateWebhookInputSchema,
  webhookDeliverySchema,
  webhookInputSchema,
  webhookSchema,
  type Webhook,
  type WebhookDelivery,
} from '@app/shared';
import { randomBytes } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { webhookDeliveries, webhooks } from '../db/schema.ts';
import { AppError } from '../lib/errors.ts';
import { requireProject } from '../lib/project-access.ts';
import { checkWebhookUrl, checkWebhookUrlFormat } from '../lib/ssrf.ts';
import { createWebhookDelivery, redeliverWebhookPayload } from '../lib/webhooks.ts';

const keyParams = z.object({ key: z.string().min(1).max(10) });
const itemParams = keyParams.extend({ id: z.uuid() });

const toDto = (row: typeof webhooks.$inferSelect): Webhook => ({
  id: row.id,
  url: row.url,
  events: row.events as Webhook['events'],
  enabled: row.enabled,
  lastDeliveryAt: row.lastDeliveryAt?.toISOString() ?? null,
  lastStatus: row.lastStatus,
  lastError: row.lastError,
});

const toDeliveryDto = (row: typeof webhookDeliveries.$inferSelect): WebhookDelivery => ({
  id: row.id,
  event: row.event,
  status: row.status,
  attempts: row.attempts,
  responseStatus: row.responseStatus,
  error: row.error,
  createdAt: row.createdAt.toISOString(),
  lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
  nextAttemptAt: row.nextAttemptAt?.toISOString() ?? null,
});

async function requireHook(app: FastifyInstance, projectId: string, id: string) {
  const [hook] = await app.db
    .select()
    .from(webhooks)
    .where(and(eq(webhooks.id, id), eq(webhooks.projectId, projectId)))
    .limit(1);
  if (!hook) throw new AppError('NOT_FOUND');
  return hook;
}

export const webhooksRoutes: FastifyPluginAsyncZod = async (app) => {
  /**
   * Static registration-time validation (scheme + literal IPs). Hostnames are
   * re-validated after DNS resolution on every delivery, so a rejected URL here
   * would never succeed at delivery anyway.
   */
  function assertUrlAllowed(url: string) {
    const reason = app.config.WEBHOOKS_ALLOW_PRIVATE_NETWORKS
      ? checkWebhookUrlFormat(url)
      : checkWebhookUrl(url);
    if (reason) throw new AppError('VALIDATION_ERROR', { field: 'url', reason });
  }

  app.get(
    '/projects/:key/webhooks',
    { schema: { params: keyParams, response: { 200: z.object({ webhooks: z.array(webhookSchema) }) } } },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      const rows = await app.db.select().from(webhooks).where(eq(webhooks.projectId, project.id));
      return { webhooks: rows.map(toDto) };
    },
  );

  app.post(
    '/projects/:key/webhooks',
    {
      schema: {
        params: keyParams,
        body: webhookInputSchema,
        response: { 200: webhookSchema.extend({ secret: z.string() }) },
      },
    },
    async (request) => {
      const { project, user } = await requireProject(request, request.params, 'project.manage');
      assertUrlAllowed(request.body.url);
      const secret = randomBytes(24).toString('hex');
      const [row] = await app.db
        .insert(webhooks)
        .values({
          projectId: project.id,
          url: request.body.url,
          secret,
          events: request.body.events,
          createdBy: user.id,
        })
        .returning();
      return { ...toDto(row!), secret };
    },
  );

  app.patch(
    '/projects/:key/webhooks/:id',
    {
      schema: {
        params: itemParams,
        body: updateWebhookInputSchema,
        response: { 200: webhookSchema },
      },
    },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      if (request.body.url !== undefined) assertUrlAllowed(request.body.url);
      const { enabled, ...rest } = request.body;
      if (!Object.keys(request.body).length) {
        const hook = await requireHook(app, project.id, request.params.id);
        return toDto(hook);
      }
      const [row] = await app.db
        .update(webhooks)
        .set({ ...rest, ...(enabled !== undefined && { enabled }) })
        .where(and(eq(webhooks.id, request.params.id), eq(webhooks.projectId, project.id)))
        .returning();
      if (!row) throw new AppError('NOT_FOUND');
      return toDto(row);
    },
  );

  app.get(
    '/projects/:key/webhooks/:id/deliveries',
    {
      schema: {
        params: itemParams,
        response: { 200: z.object({ deliveries: z.array(webhookDeliverySchema) }) },
      },
    },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      await requireHook(app, project.id, request.params.id);
      const rows = await app.db
        .select()
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.webhookId, request.params.id))
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(50);
      return { deliveries: rows.map(toDeliveryDto) };
    },
  );

  app.post(
    '/projects/:key/webhooks/:id/deliveries/:deliveryId/redeliver',
    {
      schema: {
        params: itemParams.extend({ deliveryId: z.uuid() }),
        response: { 200: webhookDeliverySchema },
      },
    },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      const hook = await requireHook(app, project.id, request.params.id);
      const [source] = await app.db
        .select()
        .from(webhookDeliveries)
        .where(
          and(eq(webhookDeliveries.id, request.params.deliveryId), eq(webhookDeliveries.webhookId, hook.id)),
        )
        .limit(1);
      if (!source) throw new AppError('NOT_FOUND');
      return toDeliveryDto(await redeliverWebhookPayload(app, hook, source));
    },
  );

  app.post(
    '/projects/:key/webhooks/:id/test',
    {
      schema: { params: itemParams, response: { 200: webhookDeliverySchema } },
    },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.manage');
      const hook = await requireHook(app, project.id, request.params.id);
      return toDeliveryDto(
        await createWebhookDelivery(app, hook, 'ping', { webhookId: hook.id }, project.key),
      );
    },
  );

  app.delete('/projects/:key/webhooks/:id', { schema: { params: itemParams } }, async (request, reply) => {
    const { project } = await requireProject(request, request.params, 'project.manage');
    const deleted = await app.db
      .delete(webhooks)
      .where(and(eq(webhooks.id, request.params.id), eq(webhooks.projectId, project.id)))
      .returning({ id: webhooks.id });
    if (!deleted.length) throw new AppError('NOT_FOUND');
    return reply.status(204).send();
  });
};
