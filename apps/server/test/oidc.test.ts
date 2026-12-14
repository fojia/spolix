import { createHash, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { sessions, users, workspace } from '../src/db/schema.ts';
import { OIDC_COOKIE, oidcRedirectUri } from '../src/lib/oidc.ts';
import { ADMIN, cookieHeader, sessionCookie, setupWorkspace, useTestApp } from './helpers.ts';
import { startMockOidcProvider } from './mock-oidc.ts';

const idp = await startMockOidcProvider();
const clientId = `test-client-${randomUUID()}`;
const clientSecret = 'test-client-secret';
const appUrl = 'https://app.example';
const callbackHost = 'app.example';

const { app, db } = await useTestApp({
  env: {
    APP_URL: appUrl,
    OIDC_ISSUER: idp.issuer,
    OIDC_CLIENT_ID: clientId,
    OIDC_CLIENT_SECRET: clientSecret,
  },
});

const restrictedClientId = `restricted-client-${randomUUID()}`;
const { app: restrictedApp } = await useTestApp({
  env: {
    APP_URL: appUrl,
    OIDC_ISSUER: idp.issuer,
    OIDC_CLIENT_ID: restrictedClientId,
    OIDC_CLIENT_SECRET: clientSecret,
    OIDC_ALLOWED_DOMAINS: ' Example.COM, sub.example.com ',
  },
});

const noProvisionClientId = `no-provision-client-${randomUUID()}`;
const { app: noProvisionApp } = await useTestApp({
  env: {
    APP_URL: appUrl,
    OIDC_ISSUER: idp.issuer,
    OIDC_CLIENT_ID: noProvisionClientId,
    OIDC_CLIENT_SECRET: clientSecret,
    OIDC_AUTO_PROVISION: 'false',
  },
});

const publicClientId = `public-client-${randomUUID()}`;
const publicRedirectUri = 'https://proxy.example.com/sso/callback';
const { app: publicApp } = await useTestApp({
  env: {
    APP_URL: appUrl,
    OIDC_ISSUER: idp.issuer,
    OIDC_CLIENT_ID: publicClientId,
    OIDC_REDIRECT_URI: publicRedirectUri,
  },
});

type InjectResponse = Awaited<ReturnType<typeof app.inject>>;
type OidcTx = { state: string; nonce: string; verifier: string };

afterAll(async () => {
  await idp.close();
});
beforeEach(() => {
  idp.reset();
});

function decodeTx(cookie: string): OidcTx {
  const value = cookie.slice(`${OIDC_COOKIE}=`.length);
  const [payload] = value.split('.');
  return JSON.parse(Buffer.from(payload!, 'base64url').toString()) as OidcTx;
}

async function startFlow(targetApp: typeof app = app, host = callbackHost) {
  const login = await targetApp.inject({
    method: 'GET',
    url: '/api/v1/auth/oidc/login',
    headers: { host },
  });
  expect(login.statusCode).toBe(302);
  expect(typeof login.headers.location).toBe('string');
  const authorizationUrl = new URL(login.headers.location as string);
  const txCookie = cookieHeader(login, OIDC_COOKIE);
  return { login, authorizationUrl, txCookie, tx: decodeTx(txCookie) };
}

async function completeFlow(
  claims: Record<string, unknown> = {},
  targetApp: typeof app = app,
  host = callbackHost,
) {
  idp.claims = claims;
  const flow = await startFlow(targetApp, host);
  const authorization = await fetch(flow.authorizationUrl, { redirect: 'manual' });
  expect(authorization.status).toBe(302);
  const location = authorization.headers.get('location');
  expect(location).toBeTruthy();
  const callbackUrl = new URL(location!);
  const callback = await targetApp.inject({
    method: 'GET',
    url: `/api/v1/auth/oidc/callback${callbackUrl.search}`,
    headers: { cookie: flow.txCookie, host },
  });
  return { ...flow, authorization, callbackUrl, callback };
}

function expectOidcFailure(response: InjectResponse) {
  expect(response.statusCode).toBe(302);
  expect(response.headers.location).toBe('/login?error=oidc');
  expect(response.cookies.some((cookie) => cookie.name === 'sid' && cookie.value)).toBe(false);
}

const userCount = async () => (await db.select({ id: users.id }).from(users)).length;

describe('oidc sso', () => {
  it('reports OIDC as configured', async () => {
    const providers = await app.inject({ method: 'GET', url: '/api/v1/auth/providers' });
    expect(providers.statusCode).toBe(200);
    expect(providers.json()).toEqual({ oidc: true, ldap: false, passwordReset: false });
  });

  it('normalizes a trailing slash in APP_URL for the default redirect URI', () => {
    const config = loadConfig({
      DATABASE_URL: 'postgres://app:app@localhost:5433/app_test',
      NODE_ENV: 'test',
      APP_URL: 'https://app.example/',
      OIDC_ISSUER: idp.issuer,
      OIDC_CLIENT_ID: clientId,
    });
    expect(oidcRedirectUri(config)).toBe('https://app.example/api/v1/auth/oidc/callback');
  });

  it('redirects to the provider with state, nonce and PKCE, then creates a working session', async () => {
    await setupWorkspace(app);
    const { login, authorizationUrl, tx, callback } = await completeFlow({
      email: 'sso@example.com',
      name: 'Sofia SSO',
    });

    const params = authorizationUrl.searchParams;
    expect(authorizationUrl.origin).toBe(new URL(idp.issuer).origin);
    expect(authorizationUrl.pathname).toBe('/authorize');
    expect(params.get('response_type')).toBe('code');
    expect(params.get('client_id')).toBe(clientId);
    expect(params.get('redirect_uri')).toBe(`${appUrl}/api/v1/auth/oidc/callback`);
    expect(params.get('scope')).toBe('openid profile email');
    expect(params.get('state')).toBe(tx.state);
    expect(params.get('nonce')).toBe(tx.nonce);
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('code_challenge')).toBe(createHash('sha256').update(tx.verifier).digest('base64url'));

    const txCookie = login.cookies.find((cookie) => cookie.name === OIDC_COOKIE);
    expect(txCookie).toMatchObject({
      path: '/api/v1/auth/oidc',
      httpOnly: true,
      sameSite: 'Lax',
      maxAge: 600,
    });

    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe('/');
    expect(idp.tokenRequests).toHaveLength(1);
    expect(idp.tokenRequests[0]!.get('client_secret')).toBe(clientSecret);

    const cookie = sessionCookie(callback);
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json().user).toMatchObject({ email: 'sso@example.com', name: 'Sofia SSO' });
  });

  it('supports public clients and custom redirect URIs', async () => {
    await setupWorkspace(publicApp);
    const { authorizationUrl, callback } = await completeFlow(
      { email: 'public@example.com' },
      publicApp,
      'proxy.example.com',
    );

    expect(authorizationUrl.searchParams.get('client_id')).toBe(publicClientId);
    expect(authorizationUrl.searchParams.get('redirect_uri')).toBe(publicRedirectUri);
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe('/');
    expect(idp.tokenRequests).toHaveLength(1);
    expect(idp.tokenRequests[0]!.get('client_id')).toBe(publicClientId);
    expect(idp.tokenRequests[0]!.get('client_secret')).toBeNull();
    expect(idp.tokenRequests[0]!.get('code_verifier')).toBeTruthy();

    const me = await publicApp.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: sessionCookie(callback) },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe('public@example.com');
  });

  it('auto-provisions a new user as a member with the workspace default locale', async () => {
    await setupWorkspace(app);
    await db.update(workspace).set({ defaultLocale: 'ru' });

    const { callback } = await completeFlow({ email: 'new@example.com' });
    expect(callback.statusCode).toBe(302);

    const [user] = await db.select().from(users).where(eq(users.email, 'new@example.com'));
    expect(user).toMatchObject({
      workspaceRole: 'member',
      locale: 'ru',
      isActive: true,
      passwordHash: null,
    });
  });

  it('logs an existing password account in by verified email without duplicating it', async () => {
    await setupWorkspace(app);
    const { callback } = await completeFlow({ email: ADMIN.email.toUpperCase() });
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe('/');

    const rows = await db.select().from(users).where(eq(users.email, ADMIN.email));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.passwordHash).toBeTruthy();
  });

  it('provisions allowed domains case-insensitively and rejects new users from other domains', async () => {
    await setupWorkspace(restrictedApp);

    const allowed = await completeFlow({ email: 'New.User@EXAMPLE.COM', name: 'Allowed' }, restrictedApp);
    expect(allowed.callback.statusCode).toBe(302);
    expect(allowed.callback.headers.location).toBe('/');
    const [created] = await db.select().from(users).where(eq(users.email, 'new.user@example.com'));
    expect(created).toBeTruthy();

    const rejected = await completeFlow({ email: 'outsider@evil.example.com' }, restrictedApp);
    expect(rejected.callback.statusCode).toBe(302);
    expect(rejected.callback.headers.location).toBe('/login?error=oidc_not_allowed');
    expect(rejected.callback.cookies.some((cookie) => cookie.name === 'sid' && cookie.value)).toBe(false);
    expect(await db.select().from(users).where(eq(users.email, 'outsider@evil.example.com'))).toHaveLength(0);
  });

  it('lets an existing user sign in through SSO regardless of domain restrictions', async () => {
    await setupWorkspace(restrictedApp);
    await db
      .insert(users)
      .values({ email: 'existing@outside.test', name: 'Existing', locale: 'en', workspaceRole: 'member' });

    const { callback } = await completeFlow({ email: 'Existing@Outside.Test' }, restrictedApp);
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe('/');
    expect(sessionCookie(callback)).toContain('sid=');
  });

  it('rejects only new users when OIDC auto-provisioning is disabled', async () => {
    await setupWorkspace(noProvisionApp);
    await db
      .insert(users)
      .values({ email: 'member@outside.test', name: 'Invited', locale: 'en', workspaceRole: 'member' });

    const rejected = await completeFlow({ email: 'new@example.com' }, noProvisionApp);
    expect(rejected.callback.statusCode).toBe(302);
    expect(rejected.callback.headers.location).toBe('/login?error=oidc_not_allowed');
    expect(await db.select().from(users).where(eq(users.email, 'new@example.com'))).toHaveLength(0);

    const existing = await completeFlow({ email: 'member@outside.test' }, noProvisionApp);
    expect(existing.callback.statusCode).toBe(302);
    expect(existing.callback.headers.location).toBe('/');
  });

  it('parses OIDC domain restrictions and rejects invalid entries', async () => {
    const base = {
      DATABASE_URL: 'postgres://app:app@localhost:5433/app_test',
      NODE_ENV: 'test' as const,
      OIDC_ISSUER: idp.issuer,
      OIDC_CLIENT_ID: clientId,
    };
    const parsed = loadConfig({ ...base, OIDC_ALLOWED_DOMAINS: ' Example.COM,sub.example.com,example.com ' });
    expect(parsed.OIDC_ALLOWED_DOMAINS).toEqual(['example.com', 'sub.example.com']);
    expect(parsed.OIDC_AUTO_PROVISION).toBe(true);
    expect(loadConfig({ ...base, OIDC_AUTO_PROVISION: 'false' }).OIDC_AUTO_PROVISION).toBe(false);
    for (const value of ['localhost', 'user@example.com', 'bad domain.example']) {
      expect(() => loadConfig({ ...base, OIDC_ALLOWED_DOMAINS: value })).toThrow(/OIDC_ALLOWED_DOMAINS/);
    }
  });

  it('rejects missing or mismatched state and missing or malformed transaction cookies', async () => {
    const flow = await startFlow();
    const state = flow.authorizationUrl.searchParams.get('state')!;
    const attempts = [
      {
        name: 'missing state',
        url: '/api/v1/auth/oidc/callback?code=anything',
        cookie: flow.txCookie,
      },
      {
        name: 'wrong state',
        url: '/api/v1/auth/oidc/callback?code=anything&state=wrong-state',
        cookie: flow.txCookie,
      },
      {
        name: 'missing transaction cookie',
        url: `/api/v1/auth/oidc/callback?code=anything&state=${state}`,
        cookie: undefined,
      },
      {
        name: 'malformed transaction cookie',
        url: `/api/v1/auth/oidc/callback?code=anything&state=${state}`,
        cookie: `${OIDC_COOKIE}=not-a-signed-cookie`,
      },
      {
        name: 'provider error',
        url: `/api/v1/auth/oidc/callback?error=access_denied&state=${state}`,
        cookie: flow.txCookie,
      },
    ];

    for (const attempt of attempts) {
      const response = await app.inject({
        method: 'GET',
        url: attempt.url,
        headers: { host: callbackHost, ...(attempt.cookie ? { cookie: attempt.cookie } : {}) },
      });
      expectOidcFailure(response);
    }
    expect(idp.tokenRequests).toHaveLength(0);
    expect(await userCount()).toBe(0);
  });

  it('rejects a tampered transaction cookie signature', async () => {
    const flow = await startFlow();
    const state = flow.authorizationUrl.searchParams.get('state')!;
    const value = flow.txCookie.slice(`${OIDC_COOKIE}=`.length);
    const [payload] = value.split('.');
    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/auth/oidc/callback?code=anything&state=${state}`,
      headers: { cookie: `${OIDC_COOKIE}=${payload}.tampered`, host: callbackHost },
    });
    expectOidcFailure(response);
    expect(idp.tokenRequests).toHaveLength(0);
  });

  it.each([
    ['email_verified is false', { email_verified: false }],
    ['email_verified is missing', { email_verified: undefined }],
    ['the email claim is missing', { email: undefined }],
  ])('rejects the login when %s', async (_label, claims) => {
    await setupWorkspace(app);
    const { callback } = await completeFlow(claims);
    expectOidcFailure(callback);
    expect(await userCount()).toBe(1);
  });

  it('rejects an id token with the wrong nonce', async () => {
    await setupWorkspace(app);
    const { callback } = await completeFlow({ nonce: 'wrong-nonce' });
    expectOidcFailure(callback);
    expect(await userCount()).toBe(1);
  });

  it('rejects a deactivated user without creating a session', async () => {
    await setupWorkspace(app);
    const [inactive] = await db
      .insert(users)
      .values({
        email: 'inactive@example.com',
        name: 'Inactive',
        locale: 'en',
        workspaceRole: 'member',
        isActive: false,
      })
      .returning();

    const { callback } = await completeFlow({ email: 'inactive@example.com' });
    expectOidcFailure(callback);
    const rows = await db.select().from(sessions).where(eq(sessions.userId, inactive!.id));
    expect(rows).toHaveLength(0);
  });

  it('provisions a new account for the former email of a deleted user', async () => {
    const admin = await setupWorkspace(app);
    const email = 'deleted-sso@example.com';
    const first = await completeFlow({ email, name: 'Original SSO' });
    expect(first.callback.headers.location).toBe('/');
    const firstMe = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: sessionCookie(first.callback) },
    });
    const firstId = firstMe.json().user.id as string;

    const deleted = await app.inject({
      method: 'DELETE',
      url: `/api/v1/users/${firstId}`,
      headers: { cookie: admin },
    });
    expect(deleted.statusCode).toBe(204);

    const second = await completeFlow({ email, name: 'Replacement SSO' });
    expect(second.callback.statusCode).toBe(302);
    expect(second.callback.headers.location).toBe('/');
    const secondMe = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: sessionCookie(second.callback) },
    });
    expect(secondMe.statusCode).toBe(200);
    expect(secondMe.json().user).toMatchObject({ email, name: 'Replacement SSO' });
    expect(secondMe.json().user.id).not.toBe(firstId);
    expect(await db.select().from(users).where(eq(users.email, email))).toHaveLength(1);
    const [oldRow] = await db.select().from(users).where(eq(users.id, firstId));
    expect(oldRow).toMatchObject({ email: `deleted-${firstId}@deleted.invalid`, isActive: false });
    expect(oldRow!.deletedAt).toBeInstanceOf(Date);
  });

  it('does not provision users before workspace setup', async () => {
    const { callback } = await completeFlow();
    expectOidcFailure(callback);
    expect(await userCount()).toBe(0);
  });
});
