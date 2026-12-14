import { createServer, type Server } from 'node:http';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { webhookDeliveries } from '../src/db/schema.ts';
import { attemptWebhookDelivery, processDueWebhookDeliveries, webhooksIdle } from '../src/lib/webhooks.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp({ env: { WEBHOOKS_ALLOW_PRIVATE_NETWORKS: 'true' } });

const servers: Server[] = [];
afterEach(() => {
  while (servers.length) servers.pop()!.close();
});

async function receiver(respond: (count: number) => number = () => 200) {
  const received: { headers: Record<string, unknown>; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      received.push({ headers: req.headers, body });
      res.writeHead(respond(received.length)).end('ok');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { received, url: `http://127.0.0.1:${(server.address() as { port: number }).port}/hook` };
}

async function deliveriesFor(hookId: string) {
  return db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, hookId));
}

describe('webhook deliveries', () => {
  it('stores successful deliveries and sends rich issue and comment payloads', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const target = await receiver();
    const hook = await admin.ok('POST', '/projects/WEB/webhooks', {
      url: target.url,
      events: ['issue.created', 'issue.updated', 'issue.deleted', 'comment.created', 'comment.deleted'],
    });

    const issue = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Webhook me',
      assigneeId: admin.id,
    });
    await webhooksIdle(app);

    expect(target.received).toHaveLength(1);
    const created = JSON.parse(target.received[0]!.body);
    expect(created).toMatchObject({
      event: 'issue.created',
      projectKey: 'WEB',
      data: {
        type: 'issue.changed',
        issueId: issue.id,
        issue: {
          id: issue.id,
          key: issue.key,
          title: 'Webhook me',
          status: { name: 'To Do', category: 'todo' },
          assignee: { id: admin.id, email: 'admin@example.com' },
        },
      },
    });
    expect(created.data.issue.url).toContain(`/issues/${issue.key}`);
    expect(target.received[0]!.headers['x-app-delivery']).toBe(created.id);
    expect(target.received[0]!.headers['x-app-signature']).toMatch(/^sha256=/);

    const rows = await deliveriesFor(hook.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'success',
      attempts: 1,
      responseStatus: 200,
      nextAttemptAt: null,
    });

    await admin.ok('PATCH', `/issues/${issue.key}`, { title: 'Renamed' });
    await webhooksIdle(app);
    const updated = JSON.parse(target.received[1]!.body);
    expect(updated.event).toBe('issue.updated');
    expect(updated.data.issue.title).toBe('Renamed');

    const comment = await admin.ok('POST', `/issues/${issue.key}/comments`, {
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'secret note' }] }],
      },
      internal: true,
    });
    await webhooksIdle(app);
    const commentPayload = JSON.parse(target.received[2]!.body);
    expect(commentPayload).toMatchObject({
      event: 'comment.created',
      data: {
        issue: { id: issue.id, key: issue.key, title: 'Renamed' },
        comment: { id: comment.id, internal: true, authorId: admin.id, bodyText: 'secret note' },
      },
    });

    await admin.ok('DELETE', `/issues/${issue.key}/comments/${comment.id}`);
    await admin.ok('DELETE', `/issues/${issue.key}`);
    await webhooksIdle(app);
    const deletedComment = JSON.parse(target.received[3]!.body);
    expect(deletedComment.event).toBe('comment.deleted');
    expect(deletedComment.data.comment).toEqual({ id: comment.id, internal: true });
    const deletedIssue = JSON.parse(target.received[4]!.body);
    expect(deletedIssue.event).toBe('issue.deleted');
    expect(deletedIssue.data.issue).toEqual({ id: issue.id, key: issue.key });
  });

  it('retries 5xx responses with backoff and succeeds through the sweep processor', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    let calls = 0;
    const target = await receiver(() => (++calls === 1 ? 500 : 200));
    const hook = await admin.ok('POST', '/projects/WEB/webhooks', {
      url: target.url,
      events: ['issue.created'],
    });
    await admin.ok('POST', '/projects/WEB/issues', { title: 'Retry me' });
    await webhooksIdle(app);

    let [row] = await deliveriesFor(hook.id);
    expect(row).toMatchObject({ status: 'pending', attempts: 1, responseStatus: 500, error: 'HTTP 500' });
    const delay = row!.nextAttemptAt!.getTime() - row!.lastAttemptAt!.getTime();
    expect(delay).toBeGreaterThan(55_000);
    expect(delay).toBeLessThan(65_000);

    await db
      .update(webhookDeliveries)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(webhookDeliveries.id, row!.id));
    await processDueWebhookDeliveries(app);
    [row] = await deliveriesFor(hook.id);
    expect(row).toMatchObject({ status: 'success', attempts: 2, responseStatus: 200, nextAttemptAt: null });
    expect(target.received).toHaveLength(2);
  });

  it('does not retry permanent HTTP failures', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const target = await receiver(() => 404);
    const hook = await admin.ok('POST', '/projects/WEB/webhooks', {
      url: target.url,
      events: ['issue.created'],
    });
    await admin.ok('POST', '/projects/WEB/issues', { title: 'No retry' });
    await webhooksIdle(app);
    const [row] = await deliveriesFor(hook.id);
    expect(row).toMatchObject({ status: 'failed', attempts: 1, responseStatus: 404, nextAttemptAt: null });
  });

  it('gives up after six attempts', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const target = await receiver(() => 500);
    const hook = await admin.ok('POST', '/projects/WEB/webhooks', {
      url: target.url,
      events: ['issue.created'],
    });
    await admin.ok('POST', '/projects/WEB/issues', { title: 'Six strikes' });
    await webhooksIdle(app);
    const [initial] = await deliveriesFor(hook.id);
    for (let i = 1; i < 6; i++) await attemptWebhookDelivery(app, initial!.id);
    const [row] = await deliveriesFor(hook.id);
    expect(row).toMatchObject({ status: 'failed', attempts: 6, nextAttemptAt: null });
    expect(target.received).toHaveLength(6);
  });

  it('exposes list, redeliver and test endpoints with project manage permission', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const target = await receiver();
    const hook = await admin.ok('POST', '/projects/WEB/webhooks', {
      url: target.url,
      events: ['issue.created'],
    });

    expect((await member.call('GET', `/projects/WEB/webhooks/${hook.id}/deliveries`)).status).toBe(403);
    expect((await member.call('POST', `/projects/WEB/webhooks/${hook.id}/test`)).status).toBe(403);

    const ping = await admin.ok('POST', `/projects/WEB/webhooks/${hook.id}/test`);
    expect(ping).toMatchObject({ event: 'ping', status: 'pending', attempts: 0 });
    await webhooksIdle(app);
    const pingPayload = JSON.parse(target.received[0]!.body);
    expect(pingPayload).toMatchObject({
      id: ping.id,
      event: 'ping',
      projectKey: 'WEB',
      data: { webhookId: hook.id },
    });

    const { deliveries } = await admin.ok('GET', `/projects/WEB/webhooks/${hook.id}/deliveries`);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ id: ping.id, event: 'ping' });
    expect(deliveries[0].payload).toBeUndefined();

    const redelivered = await admin.ok(
      'POST',
      `/projects/WEB/webhooks/${hook.id}/deliveries/${ping.id}/redeliver`,
    );
    expect(redelivered.id).not.toBe(ping.id);
    expect(redelivered).toMatchObject({ event: 'ping', status: 'pending', attempts: 0 });
    await webhooksIdle(app);
    expect(target.received).toHaveLength(2);
    const copy = JSON.parse(target.received[1]!.body);
    expect(copy.id).toBe(redelivered.id);
    expect(copy.data).toEqual({ webhookId: hook.id });
  });

  it('deduplicates document-sourced issue updates for one minute only', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const target = await receiver();
    const hook = await admin.ok('POST', '/projects/WEB/webhooks', {
      url: target.url,
      events: ['issue.updated'],
    });
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Autosave' });
    await webhooksIdle(app);
    expect(target.received).toHaveLength(0);

    app.events.publish({ type: 'issue.changed', projectKey: 'WEB', issueId: issue.id, source: 'document' });
    app.events.publish({ type: 'issue.changed', projectKey: 'WEB', issueId: issue.id, source: 'document' });
    await webhooksIdle(app);
    expect(target.received).toHaveLength(1);
    expect((await deliveriesFor(hook.id)).filter((row) => row.event === 'issue.updated')).toHaveLength(1);

    app.events.publish({ type: 'issue.changed', projectKey: 'WEB', issueId: issue.id });
    await webhooksIdle(app);
    expect(target.received).toHaveLength(2);
  });

  it('includes project snapshots and retries network errors', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const target = await receiver();
    await admin.ok('POST', '/projects/WEB/webhooks', {
      url: target.url,
      events: ['project.updated'],
    });
    await admin.ok('PATCH', '/projects/WEB', { name: 'Renamed project' });
    await webhooksIdle(app);
    const payload = JSON.parse(target.received[0]!.body);
    expect(payload).toMatchObject({
      event: 'project.updated',
      data: { project: { key: 'WEB', name: 'Renamed project', archived: false } },
    });

    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = (closed.address() as { port: number }).port;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const failing = await admin.ok('POST', '/projects/WEB/webhooks', {
      url: `http://127.0.0.1:${port}/hook`,
      events: ['issue.created'],
    });
    await admin.ok('POST', '/projects/WEB/issues', { title: 'Network failure' });
    await webhooksIdle(app);
    const [row] = await deliveriesFor(failing.id);
    expect(row).toMatchObject({ status: 'pending', attempts: 1, responseStatus: null });
    expect(row!.error).toBeTruthy();
    expect(row!.nextAttemptAt).toBeTruthy();
  });

  it('deletes delivery log rows older than thirty days', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const target = await receiver();
    const hook = await admin.ok('POST', '/projects/WEB/webhooks', {
      url: target.url,
      events: ['issue.created'],
    });
    const oldId = crypto.randomUUID();
    await db.insert(webhookDeliveries).values({
      id: oldId,
      webhookId: hook.id,
      event: 'issue.created',
      payload: {
        id: oldId,
        event: 'issue.created',
        projectKey: 'WEB',
        createdAt: new Date().toISOString(),
        data: {},
      },
      status: 'success',
      attempts: 1,
      createdAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
    });
    await processDueWebhookDeliveries(app);
    expect(await deliveriesFor(hook.id)).toHaveLength(0);
  });
});
