import { describe, expect, it } from 'vitest';
import type WebSocket from 'ws';
import { createProject, sessionCookie, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

function nextMessage(ws: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve) => ws.once('message', (data) => resolve(JSON.parse(String(data)))));
}

async function connect(email: string, password: string) {
  const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } });
  return app.injectWS('/api/v1/ws', { headers: { cookie: sessionCookie(login) } });
}

describe('realtime', () => {
  it('delivers change events for subscribed projects only', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await createProject(admin, 'OPS', 'kanban');
    const ws = await connect('admin@example.com', 'admin-password');

    ws.send(JSON.stringify({ type: 'subscribe', projectKey: 'web' }));
    expect(await nextMessage(ws)).toEqual({ type: 'subscribed', projectKey: 'WEB' });

    const received = nextMessage(ws);
    await admin.ok('POST', '/projects/OPS/issues', { title: 'Not delivered' });
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Delivered' });
    expect(await received).toEqual({ type: 'issue.changed', projectKey: 'WEB', issueId: issue.id });

    const commentEvent = nextMessage(ws);
    const comment = await admin.ok('POST', `/issues/${issue.key}/comments`, {
      body: { type: 'doc', content: [] },
      internal: true,
    });
    expect(await commentEvent).toEqual({
      type: 'comments.changed',
      projectKey: 'WEB',
      issueId: issue.id,
      commentId: comment.id,
      action: 'created',
      internal: true,
    });
    ws.terminate();
  });

  it('refuses subscriptions to inaccessible projects and anonymous sockets', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const ws = await connect('guest@example.com', 'user-password');
    ws.send(JSON.stringify({ type: 'subscribe', projectKey: 'WEB' }));
    expect(await nextMessage(ws)).toEqual({ type: 'error', code: 'NOT_FOUND', projectKey: 'WEB' });
    ws.terminate();

    const anonymous = await app.injectWS('/api/v1/ws');
    const code = await new Promise((resolve) => anonymous.once('close', (c) => resolve(c)));
    expect(code).toBe(4401);
  });

  it('rejects cross-origin websocket upgrades but accepts matching or absent Origin', async () => {
    await setupTeam(app);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'admin@example.com', password: 'admin-password' },
    });
    const cookie = sessionCookie(login);

    const evil = await app.injectWS('/api/v1/ws', {
      headers: { cookie, origin: 'https://evil.example.com' },
    });
    const code = await new Promise((resolve) => evil.once('close', (c) => resolve(c)));
    expect(code).toBe(4403);

    // A browser same-origin upgrade carries Origin matching the Host header.
    const host = 'localhost';
    const good = await app.injectWS('/api/v1/ws', {
      headers: { cookie, origin: `http://${host}`, host },
    });
    good.send(JSON.stringify({ type: 'subscribe', projectKey: 'NOPE' }));
    const message = await nextMessage(good);
    expect(message.type).toBe('error');
    good.terminate();
  });
});
