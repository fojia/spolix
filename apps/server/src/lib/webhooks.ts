import { createHmac, randomUUID } from 'node:crypto';
import type { RealtimeEvent } from '@app/shared';
import { and, asc, eq, gt, inArray, lt, lte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  comments,
  issueLabels,
  issues,
  issueTypes,
  labels,
  projects,
  statuses,
  users,
  webhookDeliveries,
  webhooks,
} from '../db/schema.ts';
import { documentText } from './documents.ts';
import { guardedFetch } from './ssrf.ts';

const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000];
const MAX_ATTEMPTS = 6;

const EVENT_MAP: Partial<Record<RealtimeEvent['type'], string>> = {
  'issue.deleted': 'issue.deleted',
  'project.changed': 'project.updated',
};

/** Maps realtime events to webhook event names; returns null for non-webhook events. */
export function webhookEventName(event: RealtimeEvent): string | null {
  if (event.type === 'issue.changed') return event.created ? 'issue.created' : 'issue.updated';
  if (event.type === 'comments.changed') return `comment.${event.action}`;
  return EVENT_MAP[event.type] ?? null;
}

type AppDb = FastifyInstance['db'];

async function person(db: AppDb, id: string | null) {
  if (!id) return null;
  const [row] = await db
    .select({ id: users.id, name: users.name, email: users.email, deleted: users.deletedAt })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  return row ? { ...row, deleted: row.deleted !== null } : null;
}

async function issueSnapshot(app: FastifyInstance, issueId: string) {
  const [row] = await app.db
    .select({
      issue: issues,
      projectKey: projects.key,
      typeName: issueTypes.name,
      statusName: statuses.name,
      statusCategory: statuses.category,
    })
    .from(issues)
    .innerJoin(projects, eq(projects.id, issues.projectId))
    .innerJoin(issueTypes, eq(issueTypes.id, issues.typeId))
    .innerJoin(statuses, eq(statuses.id, issues.statusId))
    .where(eq(issues.id, issueId))
    .limit(1);
  if (!row) return null;
  const key = `${row.projectKey}-${row.issue.number}`;
  const labelRows = await app.db
    .select({ name: labels.name })
    .from(issueLabels)
    .innerJoin(labels, eq(labels.id, issueLabels.labelId))
    .where(eq(issueLabels.issueId, issueId));
  const [assignee, reporter] = await Promise.all([
    person(app.db, row.issue.assigneeId),
    person(app.db, row.issue.reporterId),
  ]);
  return {
    id: row.issue.id,
    key,
    title: row.issue.title,
    url: new URL(`/issues/${key}`, app.config.APP_URL).toString(),
    type: { id: row.issue.typeId, name: row.typeName },
    status: { id: row.issue.statusId, name: row.statusName, category: row.statusCategory },
    priority: row.issue.priority,
    assignee,
    reporter,
    estimate: row.issue.estimate,
    dueDate: row.issue.dueDate,
    sprintId: row.issue.sprintId,
    labels: labelRows.map((label) => label.name),
    createdAt: row.issue.createdAt.toISOString(),
    updatedAt: row.issue.updatedAt.toISOString(),
  };
}

async function commentSnapshot(
  app: FastifyInstance,
  event: Extract<RealtimeEvent, { type: 'comments.changed' }>,
) {
  const snapshot = await issueSnapshot(app, event.issueId);
  const issue = snapshot
    ? { id: snapshot.id, key: snapshot.key, title: snapshot.title, url: snapshot.url }
    : null;
  if (event.action === 'deleted') {
    return { issue, comment: { id: event.commentId, internal: event.internal } };
  }
  const [comment] = await app.db.select().from(comments).where(eq(comments.id, event.commentId)).limit(1);
  return {
    issue,
    comment: comment
      ? {
          id: comment.id,
          internal: comment.internal,
          authorId: comment.authorId,
          bodyText: documentText(comment.body),
        }
      : { id: event.commentId, internal: event.internal },
  };
}

async function deliveryData(app: FastifyInstance, event: RealtimeEvent, name: string) {
  const data: Record<string, unknown> = { ...event };
  if ((name === 'issue.created' || name === 'issue.updated') && event.type === 'issue.changed') {
    data.issue = await issueSnapshot(app, event.issueId);
  } else if (name === 'issue.deleted' && event.type === 'issue.deleted') {
    data.issue = { id: event.issueId, key: event.issueKey ?? null };
  } else if (event.type === 'comments.changed') {
    Object.assign(data, await commentSnapshot(app, event));
  } else if (event.type === 'project.changed') {
    const [project] = await app.db.select().from(projects).where(eq(projects.key, event.projectKey)).limit(1);
    if (project)
      data.project = { key: project.key, name: project.name, archived: Boolean(project.archivedAt) };
  }
  return data;
}

/** Inserts a durable delivery and starts its first in-process attempt. */
export async function createWebhookDelivery(
  app: FastifyInstance,
  hook: typeof webhooks.$inferSelect,
  event: string,
  data: Record<string, unknown>,
  projectKey = data.projectKey as string,
) {
  const id = randomUUID();
  const createdAt = new Date();
  const payload = { id, event, projectKey, createdAt: createdAt.toISOString(), data };
  const [row] = await app.db
    .insert(webhookDeliveries)
    .values({
      id,
      webhookId: hook.id,
      event,
      payload,
      status: 'pending',
      nextAttemptAt: new Date(),
      createdAt,
    })
    .returning();
  trackAttempt(app, attemptWebhookDelivery(app, row!.id));
  return row!;
}

export async function redeliverWebhookPayload(
  app: FastifyInstance,
  hook: typeof webhooks.$inferSelect,
  source: typeof webhookDeliveries.$inferSelect,
) {
  const id = randomUUID();
  const createdAt = new Date();
  const payload = { ...(source.payload as Record<string, unknown>), id };
  const [row] = await app.db
    .insert(webhookDeliveries)
    .values({
      id,
      webhookId: hook.id,
      event: source.event,
      payload,
      status: 'pending',
      nextAttemptAt: new Date(),
      createdAt,
    })
    .returning();
  trackAttempt(app, attemptWebhookDelivery(app, row!.id));
  return row!;
}

async function attemptWebhookDeliveryInner(app: FastifyInstance, deliveryId: string) {
  const [row] = await app.db
    .select({ delivery: webhookDeliveries, hook: webhooks })
    .from(webhookDeliveries)
    .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
    .where(eq(webhookDeliveries.id, deliveryId))
    .limit(1);
  if (!row || row.delivery.status !== 'pending') return;
  if (!row.hook.enabled) {
    await app.db
      .update(webhookDeliveries)
      .set({ status: 'failed', nextAttemptAt: null, error: 'webhook disabled' })
      .where(eq(webhookDeliveries.id, row.delivery.id));
    return;
  }
  const attempts = row.delivery.attempts + 1;
  const body = JSON.stringify(row.delivery.payload);
  const signature = createHmac('sha256', row.hook.secret).update(body).digest('hex');
  let responseStatus: number | null = null;
  let error: string | null = null;
  let retryable: boolean;
  try {
    const response = await guardedFetch(
      row.hook.url,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-app-event': row.delivery.event,
          'x-app-delivery': row.delivery.id,
          'x-app-signature': `sha256=${signature}`,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      },
      { allowPrivate: app.config.WEBHOOKS_ALLOW_PRIVATE_NETWORKS },
    );
    responseStatus = response.status;
    retryable = response.status >= 500 || response.status === 429;
    if (!response.ok) error = `HTTP ${response.status}`;
  } catch (cause) {
    retryable = true;
    error = cause instanceof Error ? cause.message.slice(0, 500) : 'delivery failed';
    app.log.warn({ err: cause, webhook: row.hook.id }, 'webhook delivery failed');
  }

  const success = responseStatus !== null && responseStatus >= 200 && responseStatus < 300;
  const retry = !success && retryable && attempts < MAX_ATTEMPTS;
  await app.db
    .update(webhookDeliveries)
    .set({
      status: success ? 'success' : retry ? 'pending' : 'failed',
      attempts,
      lastAttemptAt: new Date(),
      nextAttemptAt: retry
        ? new Date(Date.now() + BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)]!)
        : null,
      responseStatus,
      error,
    })
    .where(eq(webhookDeliveries.id, row.delivery.id));
  await app.db
    .update(webhooks)
    .set({ lastDeliveryAt: new Date(), lastStatus: responseStatus, lastError: error })
    .where(eq(webhooks.id, row.hook.id));
}

const activeAttempts = new WeakMap<AppDb, Set<string>>();

/** Attempts a delivery once per process at a time; database claiming covers the sweep. */
export async function attemptWebhookDelivery(app: FastifyInstance, deliveryId: string) {
  let active = activeAttempts.get(app.db);
  if (!active) {
    active = new Set();
    activeAttempts.set(app.db, active);
  }
  if (active.has(deliveryId)) return;
  active.add(deliveryId);
  try {
    await attemptWebhookDeliveryInner(app, deliveryId);
  } catch (err) {
    app.log.warn({ err, delivery: deliveryId }, 'webhook delivery attempt failed');
  } finally {
    active.delete(deliveryId);
  }
}

/** Claims due deliveries and retries them; also prunes the 30-day delivery log. */
export async function processDueWebhookDeliveries(app: FastifyInstance) {
  const ids = await app.db.transaction(async (tx) => {
    const due = await tx
      .select({ id: webhookDeliveries.id })
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.status, 'pending'), lte(webhookDeliveries.nextAttemptAt, new Date())))
      .orderBy(asc(webhookDeliveries.nextAttemptAt))
      .limit(25)
      .for('update', { skipLocked: true });
    if (!due.length) return [];
    await tx
      .update(webhookDeliveries)
      .set({ nextAttemptAt: new Date(Date.now() + 60_000) })
      .where(
        inArray(
          webhookDeliveries.id,
          due.map((row) => row.id),
        ),
      );
    return due.map((row) => row.id);
  });
  await Promise.all(ids.map((id) => trackAttempt(app, attemptWebhookDelivery(app, id))));
  await app.db
    .delete(webhookDeliveries)
    .where(lt(webhookDeliveries.createdAt, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)));
}

const idleCallbacks = new WeakMap<AppDb, () => Promise<void>>();
const pendingAttempts = new WeakMap<AppDb, Set<Promise<void>>>();

function trackAttempt(app: FastifyInstance, task: Promise<void>) {
  const pending = pendingAttempts.get(app.db);
  if (!pending) return task;
  pending.add(task);
  void task.finally(() => pending.delete(task));
  return task;
}

/** Waits for webhook dispatch work already queued by this app. */
export function webhooksIdle(app: FastifyInstance) {
  return idleCallbacks.get(app.db)?.() ?? Promise.resolve();
}

/** Subscribes to the event bus once; due rows are additionally retried by the sweep. */
export function registerWebhookDelivery(app: FastifyInstance) {
  const pending = new Set<Promise<void>>();
  pendingAttempts.set(app.db, pending);
  const idle = async () => {
    while (pending.size) await Promise.allSettled([...pending]);
  };
  idleCallbacks.set(app.db, idle);
  app.addHook('onClose', idle);

  const sweep = setInterval(() => {
    trackAttempt(
      app,
      processDueWebhookDeliveries(app).catch((error) => app.log.warn({ err: error }, 'webhook sweep failed')),
    );
  }, 30_000);
  sweep.unref();
  app.addHook('onClose', async () => clearInterval(sweep));

  let dispatchChain: Promise<void> = Promise.resolve();
  app.events.subscribe((event) => {
    const name = webhookEventName(event);
    if (!name || !('projectKey' in event)) return;
    const task = dispatchChain
      .then(async () => {
        const [project] = await app.db
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.key, event.projectKey));
        if (!project) return;
        const hooks = await app.db
          .select()
          .from(webhooks)
          .where(and(eq(webhooks.projectId, project.id), eq(webhooks.enabled, true)));
        const matching = hooks.filter((hook) => (hook.events as string[]).includes(name));
        if (!matching.length) return;
        const data = await deliveryData(app, event, name);
        data.projectKey = event.projectKey;
        await Promise.all(
          matching.map(async (hook) => {
            if (event.type === 'issue.changed' && event.source === 'document' && name === 'issue.updated') {
              const [recent] = await app.db
                .select({ id: webhookDeliveries.id })
                .from(webhookDeliveries)
                .where(
                  and(
                    eq(webhookDeliveries.webhookId, hook.id),
                    eq(webhookDeliveries.event, 'issue.updated'),
                    gt(webhookDeliveries.createdAt, new Date(Date.now() - 60_000)),
                    sql`${webhookDeliveries.payload}->'data'->>'issueId' = ${event.issueId}`,
                  ),
                )
                .limit(1);
              if (recent) return;
            }
            await createWebhookDelivery(app, hook, name, data);
          }),
        );
      })
      .catch((error) => app.log.warn({ err: error }, 'webhook dispatch failed'));
    dispatchChain = task.catch(() => {});
    trackAttempt(app, task);
  });
}
