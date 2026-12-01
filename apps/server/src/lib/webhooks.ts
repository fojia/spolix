import { createHmac, randomUUID } from 'node:crypto';
import type { RealtimeEvent } from '@app/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { projects, webhooks } from '../db/schema.ts';
import { guardedFetch } from './ssrf.ts';

const EVENT_MAP: Partial<Record<RealtimeEvent['type'], string>> = {
  'issue.changed': 'issue.updated',
  'issue.deleted': 'issue.deleted',
  'project.changed': 'project.updated',
};

/** Maps realtime events to webhook event names; returns null for non-webhook events. */
export function webhookEventName(event: RealtimeEvent): string | null {
  if (event.type === 'comments.changed') return `comment.${event.action}`;
  return EVENT_MAP[event.type] ?? null;
}

async function deliver(app: FastifyInstance, hook: typeof webhooks.$inferSelect, payload: unknown) {
  const body = JSON.stringify(payload);
  const signature = createHmac('sha256', hook.secret).update(body).digest('hex');
  try {
    const response = await guardedFetch(
      hook.url,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-app-event': String((payload as { event: string }).event),
          'x-app-delivery': String((payload as { id: string }).id),
          'x-app-signature': `sha256=${signature}`,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      },
      { allowPrivate: app.config.WEBHOOKS_ALLOW_PRIVATE_NETWORKS },
    );
    await app.db
      .update(webhooks)
      .set({
        lastDeliveryAt: new Date(),
        lastStatus: response.status,
        lastError: response.ok ? null : `HTTP ${response.status}`,
      })
      .where(eq(webhooks.id, hook.id));
  } catch (error) {
    await app.db
      .update(webhooks)
      .set({
        lastDeliveryAt: new Date(),
        lastStatus: null,
        lastError: error instanceof Error ? error.message.slice(0, 500) : 'delivery failed',
      })
      .where(eq(webhooks.id, hook.id));
    app.log.warn({ err: error, webhook: hook.id }, 'webhook delivery failed');
  }
}

const idleCallbacks = new WeakMap<FastifyInstance, () => Promise<void>>();

/** Waits for webhook dispatch work already queued by this app. */
export function webhooksIdle(app: FastifyInstance) {
  return idleCallbacks.get(app)?.() ?? Promise.resolve();
}

/** Subscribes to the event bus once; deliveries are fire-and-forget but tracked for graceful shutdown/tests. */
export function registerWebhookDelivery(app: FastifyInstance) {
  const pending = new Set<Promise<void>>();
  const idle = async () => {
    while (pending.size) await Promise.allSettled([...pending]);
  };
  idleCallbacks.set(app, idle);
  app.addHook('onClose', idle);

  app.events.subscribe((event) => {
    const name = webhookEventName(event);
    if (!name || !('projectKey' in event)) return;
    const task = (async () => {
      const [project] = await app.db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.key, event.projectKey));
      if (!project) return;
      const hooks = await app.db
        .select()
        .from(webhooks)
        .where(and(eq(webhooks.projectId, project.id), eq(webhooks.enabled, true)));
      const payload = {
        id: randomUUID(),
        event: name,
        projectKey: event.projectKey,
        createdAt: new Date().toISOString(),
        data: event,
      };
      await Promise.all(
        hooks
          .filter((hook) => (hook.events as string[]).includes(name))
          .map((hook) => deliver(app, hook, payload)),
      );
    })().catch((error) => app.log.warn({ err: error }, 'webhook dispatch failed'));
    pending.add(task);
    void task.finally(() => pending.delete(task));
  });
}
