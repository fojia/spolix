import { updateWebhookInputSchema, webhookInputSchema, webhookSchema, type Webhook } from '@app/shared';
import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { webhooks } from '../db/schema.ts';
import { AppError } from '../lib/errors.ts';
import { requireProject } from '../lib/project-access.ts';
import { checkWebhookUrl } from '../lib/ssrf.ts';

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

export const webhooksRoutes: FastifyPluginAsyncZod = async (app) => {
  /**
   * Static registration-time validation (scheme + literal IPs). Hostnames are
   * re-validated after DNS resolution on every delivery, so a rejected URL here
   * would never succeed at delivery anyway.
   */
  function assertUrlAllowed(url: string) {
    if (app.config.WEBHOOKS_ALLOW_PRIVATE_NETWORKS) return;
    const reason = checkWebhookUrl(url);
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
      const [row] = await app.db
        .update(webhooks)
        .set({ ...rest, ...(enabled !== undefined && { enabled }) })
        .where(and(eq(webhooks.id, request.params.id), eq(webhooks.projectId, project.id)))
        .returning();
      if (!row) throw new AppError('NOT_FOUND');
      return toDto(row);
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
