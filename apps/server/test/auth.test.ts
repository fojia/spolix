import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { sessions, users } from '../src/db/schema.ts';
import { createToken } from '../src/lib/crypto.ts';
import { ADMIN, sessionCookie, setupWorkspace, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

const login = (email: string, password: string) =>
  app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } });

describe('auth', () => {
  it('logs in with valid credentials, case-insensitive email', async () => {
    await setupWorkspace(app);
    const response = await login(ADMIN.email.toUpperCase(), ADMIN.password);
    expect(response.statusCode).toBe(200);
    const cookie = response.cookies.find((c) => c.name === 'sid')!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.sameSite).toBe('Lax');
    expect(cookie.secure).toBeUndefined();
  });

  it('rejects wrong password and unknown email with the same error', async () => {
    await setupWorkspace(app);
    for (const response of [
      await login(ADMIN.email, 'wrong-password'),
      await login('x@example.com', 'whatever'),
      await login('not-an-email', 'whatever'),
    ]) {
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({ error: { code: 'INVALID_CREDENTIALS' } });
    }
  });

  it('requires a session for /auth/me', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/auth/me' });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: { code: 'UNAUTHORIZED' } });
  });

  it('logout invalidates the session', async () => {
    const cookie = await setupWorkspace(app);
    const logout = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: { cookie } });
    expect(logout.statusCode).toBe(204);
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  it('logout with only an API token is a safe no-op', async () => {
    const cookie = await setupWorkspace(app);
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/tokens',
      headers: { cookie },
      payload: { name: 'ci' },
    });
    const token = created.json().token as string;

    const logout = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(logout.statusCode).toBe(204);

    const tokenMe = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    const sessionMe = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(tokenMe.statusCode).toBe(200);
    expect(sessionMe.statusCode).toBe(200);
  });

  it('rejects expired sessions', async () => {
    const cookie = await setupWorkspace(app);
    await db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) });
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  it('renews sessions inside the last 15 days and re-sets the cookie', async () => {
    const cookie = await setupWorkspace(app);
    const token = cookie.slice('sid='.length);

    const fresh = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.cookies.find((c) => c.name === 'sid')).toBeUndefined();

    const almostExpired = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    await db.update(sessions).set({ expiresAt: almostExpired });
    const renewed = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(renewed.statusCode).toBe(200);

    const renewedCookie = renewed.cookies.find((c) => c.name === 'sid');
    expect(renewedCookie).toMatchObject({ value: token, path: '/', httpOnly: true, sameSite: 'Lax' });
    expect(renewedCookie?.expires).toBeInstanceOf(Date);

    const [session] = await db.select().from(sessions);
    expect(session!.expiresAt.getTime()).toBeGreaterThan(almostExpired.getTime());
    expect(Math.abs(session!.expiresAt.getTime() - renewedCookie!.expires!.getTime())).toBeLessThanOrEqual(
      1000,
    );
  });

  it('rejects password login and password change for OIDC-only accounts', async () => {
    await setupWorkspace(app);
    const [ssoUser] = await db
      .insert(users)
      .values({ email: 'sso@example.com', name: 'SSO User', locale: 'en', workspaceRole: 'member' })
      .returning();

    const passwordLogin = await login('sso@example.com', 'any-password');
    expect(passwordLogin.statusCode).toBe(401);
    expect(passwordLogin.json()).toEqual({ error: { code: 'INVALID_CREDENTIALS' } });

    const { token, hash } = createToken();
    await db.insert(sessions).values({
      id: hash,
      userId: ssoUser!.id,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const change = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/me/password',
      headers: { cookie: `sid=${token}` },
      payload: { currentPassword: 'any-password', newPassword: 'new-password' },
    });
    expect(change.statusCode).toBe(400);
    expect(change.json()).toEqual({ error: { code: 'WRONG_PASSWORD' } });
  });

  it('updates profile name and locale', async () => {
    const cookie = await setupWorkspace(app);
    const response = await app.inject({
      method: 'PATCH',
      url: '/api/v1/auth/me',
      headers: { cookie },
      payload: { name: 'New Name', locale: 'ru' },
    });
    expect(response.json().user).toMatchObject({ name: 'New Name', locale: 'ru' });
  });

  it('changes password and revokes other sessions', async () => {
    const cookie = await setupWorkspace(app);
    const other = sessionCookie(await login(ADMIN.email, ADMIN.password));

    const wrong = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/me/password',
      headers: { cookie },
      payload: { currentPassword: 'nope', newPassword: 'new-password' },
    });
    expect(wrong.json()).toEqual({ error: { code: 'WRONG_PASSWORD' } });

    const ok = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/me/password',
      headers: { cookie },
      payload: { currentPassword: ADMIN.password, newPassword: 'new-password' },
    });
    expect(ok.statusCode).toBe(204);

    const current = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    const revoked = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: other } });
    expect(current.statusCode).toBe(200);
    expect(revoked.statusCode).toBe(401);
    expect((await login(ADMIN.email, 'new-password')).statusCode).toBe(200);
  });

  it('password change requires a session rather than an API token', async () => {
    const first = await setupWorkspace(app);
    const second = sessionCookie(await login(ADMIN.email, ADMIN.password));
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/tokens',
      headers: { cookie: first },
      payload: { name: 'automation' },
    });
    const token = created.json().token as string;

    const changed = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/me/password',
      headers: { authorization: `Bearer ${token}` },
      payload: { currentPassword: ADMIN.password, newPassword: 'new-password' },
    });
    expect(changed.statusCode).toBe(403);
    expect(changed.json().error.code).toBe('SESSION_REQUIRED');

    for (const cookie of [first, second]) {
      const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
      expect(me.statusCode).toBe(200);
    }
    const tokenMe = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(tokenMe.statusCode).toBe(200);
  });
});

describe('session cookie security', async () => {
  const { app: httpsApp } = await useTestApp({ env: { APP_URL: 'https://app.example' } });
  const { app: insecureOverrideApp } = await useTestApp({
    env: { APP_URL: 'https://app.example', COOKIE_SECURE: 'false' },
  });

  it('derives the secure flag from APP_URL and honors COOKIE_SECURE', () => {
    const base = { DATABASE_URL: 'postgres://app:app@localhost:5433/app_test', NODE_ENV: 'test' };
    expect(loadConfig({ ...base, APP_URL: 'http://app.example' }).COOKIE_SECURE).toBe(false);
    expect(loadConfig({ ...base, APP_URL: 'https://app.example' }).COOKIE_SECURE).toBe(true);
    expect(loadConfig({ ...base, APP_URL: 'http://app.example', COOKIE_SECURE: 'true' }).COOKIE_SECURE).toBe(
      true,
    );
    expect(
      loadConfig({ ...base, APP_URL: 'https://app.example', COOKIE_SECURE: 'false' }).COOKIE_SECURE,
    ).toBe(false);
  });

  it('sets secure session cookies when APP_URL is https', async () => {
    const response = await httpsApp.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: { workspaceName: 'Acme', locale: 'en', ...ADMIN },
    });
    expect(response.statusCode).toBe(200);
    expect(response.cookies.find((c) => c.name === 'sid')?.secure).toBe(true);
  });

  it('can override secure cookies off for special deployments', async () => {
    const response = await insecureOverrideApp.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: { workspaceName: 'Acme', locale: 'en', ...ADMIN },
    });
    expect(response.statusCode).toBe(200);
    expect(response.cookies.find((c) => c.name === 'sid')?.secure).toBeUndefined();
  });
});

describe('auth rate limiting', async () => {
  const { app: limited } = await useTestApp({ authRateLimit: 3 });

  it('limits login attempts per IP', async () => {
    const attempt = () =>
      limited.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'a@b.co', password: 'x' },
      });
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push((await attempt()).statusCode);
    expect(codes).toEqual([401, 401, 401, 429]);
    expect((await attempt()).json()).toEqual({ error: { code: 'RATE_LIMITED' } });
  });

  it('limits OIDC login and callback entrypoints', async () => {
    for (const url of ['/api/v1/auth/oidc/login', '/api/v1/auth/oidc/callback']) {
      const codes = [];
      for (let i = 0; i < 4; i++) {
        codes.push((await limited.inject({ method: 'GET', url })).statusCode);
      }
      expect(codes).toEqual([404, 404, 404, 429]);
    }
  });
});
