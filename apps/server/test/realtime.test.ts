import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type WebSocket from 'ws';
import { projectMembers, projects, users } from '../src/db/schema.ts';
import { client, createProject, sessionCookie, setupTeam, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

function nextMessage(ws: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve) => ws.once('message', (data) => resolve(JSON.parse(String(data)))));
}

async function loginWs(email: string, password: string) {
  const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } });
  const cookie = sessionCookie(login);
  const ws = await app.injectWS('/api/v1/ws', { headers: { cookie } });
  return { ws, cookie };
}

async function connect(email: string, password: string) {
  return (await loginWs(email, password)).ws;
}

function closeCode(ws: WebSocket) {
  return new Promise((resolve) => ws.once('close', (code) => resolve(code)));
}

function noClose(ws: WebSocket, ms: number) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    ws.once('close', (code) => {
      clearTimeout(timer);
      reject(new Error(`socket closed with ${code}`));
    });
  });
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
    expect(await received).toEqual({
      type: 'issue.changed',
      projectKey: 'WEB',
      issueId: issue.id,
      created: true,
    });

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

  it('drops access after project membership removal and does not deliver later events', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'PRV', 'kanban', { visibility: 'private' });
    await admin.ok('POST', '/projects/PRV/members', { userId: member.id, role: 'member' });
    const ws = await connect('member@example.com', 'user-password');
    ws.send(JSON.stringify({ type: 'subscribe', projectKey: 'PRV' }));
    expect(await nextMessage(ws)).toEqual({ type: 'subscribed', projectKey: 'PRV' });

    await admin.ok('DELETE', `/projects/PRV/members/${member.id}`);
    expect(await nextMessage(ws)).toEqual({ type: 'error', code: 'NOT_FOUND', projectKey: 'PRV' });

    const messages: unknown[] = [];
    ws.on('message', (data) => messages.push(JSON.parse(String(data))));
    await admin.ok('POST', '/projects/PRV/issues', { title: 'after removal' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(messages.filter((m) => JSON.stringify(m).includes('PRV'))).toEqual([]);
    ws.terminate();
  });

  it('closes with 4401 when the user is deactivated', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const ws = await connect('member@example.com', 'user-password');
    const closed = closeCode(ws);
    await admin.ok('PATCH', `/users/${member.id}`, { isActive: false });
    expect(await closed).toBe(4401);
  });

  it('closes the logged-out session with 4401', async () => {
    await setupTeam(app);
    const { ws, cookie } = await loginWs('member@example.com', 'user-password');
    const closed = closeCode(ws);
    await client(app, cookie).call('POST', '/auth/logout');
    expect(await closed).toBe(4401);
  });

  it('password change closes other sessions but keeps the changing session open', async () => {
    await setupTeam(app);
    const first = await loginWs('member@example.com', 'user-password');
    const second = await loginWs('member@example.com', 'user-password');
    const secondClosed = closeCode(second.ws);
    const firstOpen = noClose(first.ws, 300);
    const changed = await client(app, first.cookie).call('POST', '/auth/me/password', {
      currentPassword: 'user-password',
      newPassword: 'changed-password',
    });
    expect(changed.status).toBe(204);
    expect(await secondClosed).toBe(4401);
    await expect(firstOpen).resolves.toBeUndefined();
    first.ws.terminate();
  });

  it('drops an implicit workspace subscription when the member is demoted to guest', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const ws = await connect('member@example.com', 'user-password');
    ws.send(JSON.stringify({ type: 'subscribe', projectKey: 'WEB' }));
    expect(await nextMessage(ws)).toEqual({ type: 'subscribed', projectKey: 'WEB' });
    await admin.ok('PATCH', `/users/${member.id}`, { workspaceRole: 'guest' });
    expect(await nextMessage(ws)).toEqual({ type: 'error', code: 'NOT_FOUND', projectKey: 'WEB' });
    ws.terminate();
  });
  it('reruns revalidation when revocations overlap', async () => {
    const { admin, member } = await setupTeam(app);
    const details = await createProject(admin, 'PRV', 'kanban', { visibility: 'private' });
    await admin.ok('POST', '/projects/PRV/members', { userId: member.id, role: 'member' });
    const fillerKeys = Array.from({ length: 150 }, (_, i) => `Z${String(i).padStart(3, '0')}`);
    await db.insert(projects).values(
      fillerKeys.map((key) => ({
        key,
        name: key,
        visibility: 'workspace' as const,
        features: { sprints: false, estimates: false, epics: false },
      })),
    );

    const ws = await connect('member@example.com', 'user-password');
    ws.send(JSON.stringify({ type: 'subscribe', projectKey: 'PRV' }));
    for (const key of fillerKeys) ws.send(JSON.stringify({ type: 'subscribe', projectKey: key }));
    for (let i = 0; i < fillerKeys.length + 1; i++) {
      expect((await nextMessage(ws)).type).toBe('subscribed');
    }

    const closed = closeCode(ws);
    await db
      .delete(projectMembers)
      .where(and(eq(projectMembers.projectId, details.project.id), eq(projectMembers.userId, member.id)));
    app.events.revoke({ projectId: details.project.id });
    expect(await nextMessage(ws)).toEqual({ type: 'error', code: 'NOT_FOUND', projectKey: 'PRV' });

    // The first revalidation is still working through the remaining subscriptions here;
    // the second revocation must make it run again rather than be dropped.
    await db.update(users).set({ isActive: false, updatedAt: new Date() }).where(eq(users.id, member.id));
    app.events.revoke({ userId: member.id });
    expect(await closed).toBe(4401);
  }, 15000);
});
