import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { apiTokens } from '../src/db/schema.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

async function createToken(cookie: string, input: Record<string, unknown> = {}) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/tokens',
    headers: { cookie },
    payload: { name: 'test token', ...input },
  });
  expect(response.statusCode).toBe(200);
  return response.json();
}

describe('API token hardening', () => {
  it('gives read tokens GET access but rejects writes, while write tokens can write', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const read = await createToken(admin.cookie, { scope: 'read' });
    const write = await createToken(admin.cookie, { scope: 'write' });
    expect(read.scope).toBe('read');
    expect(read.expiresAt).toBeNull();
    expect(write.scope).toBe('write');

    const get = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: bearer(read.token),
    });
    expect(get.statusCode).toBe(200);

    for (const method of ['POST', 'PATCH', 'DELETE'] as const) {
      const response = await app.inject({
        method,
        url: '/api/v1/projects',
        headers: bearer(read.token),
        payload: method === 'POST' ? { key: 'NO', name: 'No', template: 'kanban' } : {},
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('TOKEN_READ_ONLY');
    }

    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: bearer(write.token),
      payload: { key: 'WRITE', name: 'Write', template: 'kanban' },
    });
    expect(created.statusCode).toBe(200);
  });

  it('rejects expired tokens on REST and websocket authentication', async () => {
    const { admin } = await setupTeam(app);
    const token = await createToken(admin.cookie, { expiresInDays: 30 });
    expect(token.expiresAt).toBeTruthy();
    await db
      .update(apiTokens)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(apiTokens.id, token.id));

    const rest = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: bearer(token.token),
    });
    expect(rest.statusCode).toBe(401);

    const ws = await app.injectWS('/api/v1/ws', { headers: bearer(token.token) });
    const code = await new Promise((resolve) => ws.once('close', (closeCode) => resolve(closeCode)));
    expect(code).toBe(4401);

    const collab = await app.injectWS('/api/v1/collab', { headers: bearer(token.token) });
    const collabCode = await new Promise((resolve) =>
      collab.once('close', (closeCode) => resolve(closeCode)),
    );
    expect([4401, 1008]).toContain(collabCode);
  });

  it('does not accept API tokens for collaborative editing connections', async () => {
    const { admin } = await setupTeam(app);
    const token = await createToken(admin.cookie, { scope: 'read' });
    const ws = await app.injectWS('/api/v1/collab', { headers: bearer(token.token) });
    const code = await new Promise((resolve) => ws.once('close', (closeCode) => resolve(closeCode)));
    expect(code).toBe(4401);
  });

  it('keeps session-only operations unavailable to write tokens', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const token = await createToken(admin.cookie, { scope: 'write' });
    const attempts: [string, string, unknown][] = [
      ['POST', '/api/v1/auth/tokens', { name: 'replacement' }],
      ['DELETE', `/api/v1/auth/tokens/${token.id}`, undefined],
      [
        'POST',
        '/api/v1/auth/me/password',
        { currentPassword: 'admin-password', newPassword: 'another-password' },
      ],
      ['POST', `/api/v1/users/${member.id}/password-reset`, {}],
      ['POST', '/api/v1/invitations', { email: 'token-user@example.com', workspaceRole: 'member' }],
      ['PATCH', `/api/v1/users/${member.id}`, { workspaceRole: 'member' }],
      ['DELETE', '/api/v1/projects/WEB', { confirmKey: 'WEB' }],
    ];
    for (const [method, url, payload] of attempts) {
      const response = await app.inject({
        method: method as 'POST',
        url,
        headers: bearer(token.token),
        ...(payload !== undefined && { payload: payload as object }),
      });
      expect(response.statusCode, `${method} ${url}`).toBe(403);
      expect(response.json().error.code).toBe('SESSION_REQUIRED');
    }

    const list = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/tokens',
      headers: bearer(token.token),
    });
    expect(list.statusCode).toBe(200);

    const invite = await admin.ok('POST', '/invitations', {
      email: 'session-user@example.com',
      workspaceRole: 'member',
    });
    expect(invite.url).toContain('/invite/');
  });
});
