import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { sessions } from '../src/db/schema.ts';
import { hashToken } from '../src/lib/crypto.ts';
import { ADMIN, sessionCookie, setupWorkspace, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

const login = (email: string, password: string) =>
  app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } });

async function loginTwice() {
  await setupWorkspace(app);
  const first = sessionCookie(await login(ADMIN.email, ADMIN.password));
  const second = sessionCookie(await login(ADMIN.email, ADMIN.password));
  return { first, second };
}

const listSessions = (cookie: string) =>
  app.inject({ method: 'GET', url: '/api/v1/auth/sessions', headers: { cookie } });

describe('active sessions', () => {
  it('lists sessions with current flags and opaque public ids', async () => {
    const { first, second } = await loginTwice();
    const response = await listSessions(first);
    expect(response.statusCode).toBe(200);
    const rows = response.json().sessions;
    // setupWorkspace logs the admin in, so there are three sessions in total.
    expect(rows).toHaveLength(3);
    const current = rows.filter((row: { current: boolean }) => row.current);
    expect(current).toHaveLength(1);
    const token = first.split('=')[1]!;
    const hash = createHash('sha256').update(token).digest('hex');
    for (const row of rows) {
      expect(row.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(row.id).not.toBe(token);
      expect(row.id).not.toBe(hash);
      expect(row).not.toHaveProperty('token');
    }
    // The other session sees the inverse current flag.
    const other = await listSessions(second);
    const currentIds = new Set(
      other
        .json()
        .sessions.filter((row: { current: boolean }) => row.current)
        .map((row: { id: string }) => row.id),
    );
    expect(currentIds.size).toBe(1);
    expect(currentIds.has(current[0].id)).toBe(false);
  });

  it('deleting another session invalidates it and revokes realtime access', async () => {
    const { first, second } = await loginTwice();
    const revokes: unknown[] = [];
    const off = app.events.onRevoke((scope) => revokes.push(scope));
    const rows = (await listSessions(first)).json().sessions;
    const other = rows.find((row: { current: boolean }) => !row.current);
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/v1/auth/sessions/${other.id}`,
      headers: { cookie: first },
    });
    expect(response.statusCode).toBe(204);
    expect(revokes.some((scope) => scope && typeof scope === 'object' && 'sessionId' in scope)).toBe(true);
    off();
    expect((await listSessions(second)).statusCode).toBe(401);
    expect((await listSessions(first)).statusCode).toBe(200);
  });

  it('deleting the current session clears the cookie like logout', async () => {
    const { first } = await loginTwice();
    const rows = (await listSessions(first)).json().sessions;
    const current = rows.find((row: { current: boolean }) => row.current);
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/v1/auth/sessions/${current.id}`,
      headers: { cookie: first },
    });
    expect(response.statusCode).toBe(204);
    const cleared = response.cookies.find((c) => c.name === 'sid');
    expect(cleared).toBeTruthy();
    expect(cleared!.value).toBe('');
    expect((await listSessions(first)).statusCode).toBe(401);
  });

  it('sign out everywhere else keeps only the current session', async () => {
    const { first, second } = await loginTwice();
    const third = sessionCookie(await login(ADMIN.email, ADMIN.password));
    const response = await app.inject({
      method: 'DELETE',
      url: '/api/v1/auth/sessions',
      headers: { cookie: first },
    });
    expect(response.statusCode).toBe(204);
    expect((await listSessions(first)).statusCode).toBe(200);
    expect((await listSessions(second)).statusCode).toBe(401);
    expect((await listSessions(third)).statusCode).toBe(401);
    expect((await listSessions(first)).json().sessions).toHaveLength(1);
  });

  it('returns 404 for unknown or foreign session ids', async () => {
    const { first } = await loginTwice();
    const unknown = await app.inject({
      method: 'DELETE',
      url: `/api/v1/auth/sessions/${crypto.randomUUID()}`,
      headers: { cookie: first },
    });
    expect(unknown.statusCode).toBe(404);
    // A foreign session belongs to another user: invite-based second user.
    const invite = await app.inject({
      method: 'POST',
      url: '/api/v1/invitations',
      headers: { cookie: first },
      payload: { email: 'other@example.com', workspaceRole: 'member' },
    });
    const inviteToken = new URL(invite.json().url).pathname.split('/').pop();
    const accept = await app.inject({
      method: 'POST',
      url: `/api/v1/invitations/by-token/${inviteToken}/accept`,
      payload: { name: 'Other', password: 'other-password', locale: 'en' },
    });
    const foreignRows = (await listSessions(sessionCookie(accept))).json().sessions;
    const foreign = await app.inject({
      method: 'DELETE',
      url: `/api/v1/auth/sessions/${foreignRows[0].id}`,
      headers: { cookie: first },
    });
    expect(foreign.statusCode).toBe(404);
  });

  it('requires an interactive session, not an API token', async () => {
    const { first } = await loginTwice();
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/tokens',
      headers: { cookie: first },
      payload: { name: 'cli' },
    });
    expect(created.statusCode).toBe(200);
    const token = created.json().token;
    for (const method of ['GET', 'DELETE'] as const) {
      const response = await app.inject({
        method,
        url: '/api/v1/auth/sessions',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('SESSION_REQUIRED');
    }
  });

  it('throttles lastSeenAt writes to once per five minutes', async () => {
    const { first } = await loginTwice();
    const id = hashToken(first.split('=')[1]!);
    const now = new Date();
    await db.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, id));
    // A request within the window leaves the timestamp untouched.
    await listSessions(first);
    let [row] = await db.select().from(sessions).where(eq(sessions.id, id));
    expect(row!.lastSeenAt!.getTime()).toBe(now.getTime());
    // After the window the next request refreshes it.
    const stale = new Date(Date.now() - 6 * 60 * 1000);
    await db.update(sessions).set({ lastSeenAt: stale }).where(eq(sessions.id, id));
    await listSessions(first);
    [row] = await db.select().from(sessions).where(eq(sessions.id, id));
    expect(row!.lastSeenAt!.getTime()).toBeGreaterThan(stale.getTime());
  });
});
