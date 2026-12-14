import { eq } from 'drizzle-orm';
import { Client } from 'ldapts';
import { beforeAll, describe, expect, it } from 'vitest';
import { users } from '../src/db/schema.ts';
import { inviteAndAccept, sessionCookie, setupWorkspace, useTestApp } from './helpers.ts';

const LDAP_URL = process.env.TEST_LDAP_URL;
const BASE = 'dc=spolix,dc=test';
const ADMIN_DN = `cn=admin,${BASE}`;
const PEOPLE = `ou=people,${BASE}`;

const env = {
  LDAP_URL,
  LDAP_BIND_DN: ADMIN_DN,
  LDAP_BIND_PASSWORD: 'admin',
  LDAP_SEARCH_BASE: PEOPLE,
};
const { app, db } = await useTestApp({ env, authRateLimit: 1000 });
const { app: ambiguousApp } = await useTestApp({
  env: { ...env, LDAP_SEARCH_FILTER: '(cn={{login}})' },
  authRateLimit: 1000,
});
const { app: downApp } = await useTestApp({
  env: { ...env, LDAP_URL: 'ldap://127.0.0.1:39999' },
  authRateLimit: 1000,
});
const { app: limitedApp } = await useTestApp({ env, authRateLimit: 2 });

async function ldapAdmin() {
  const client = new Client({ url: LDAP_URL!, timeout: 5000, connectTimeout: 5000 });
  await client.bind(ADMIN_DN, 'admin');
  return client;
}

async function addIfMissing(client: Client, dn: string, attributes: Record<string, string | string[]>) {
  try {
    await client.add(dn, attributes);
  } catch (error) {
    if ((error as Error).name !== 'AlreadyExistsError') throw error;
  }
}

async function deleteIfExists(client: Client, dn: string) {
  try {
    await client.del(dn);
  } catch (error) {
    if ((error as Error).name !== 'NoSuchObjectError') throw error;
  }
}

async function seedUser(uid: string, mail: string, cn: string, password: string) {
  const client = await ldapAdmin();
  try {
    const dn = `uid=${uid},${PEOPLE}`;
    await deleteIfExists(client, dn);
    await client.add(dn, {
      objectClass: ['inetOrgPerson', 'organizationalPerson', 'person', 'top'],
      cn,
      sn: 'User',
      uid,
      mail,
      userPassword: password,
    });
  } finally {
    await client.unbind().catch(() => {});
  }
}

beforeAll(async () => {
  const client = await ldapAdmin();
  try {
    await addIfMissing(client, PEOPLE, { objectClass: ['organizationalUnit', 'top'], ou: 'people' });
  } finally {
    await client.unbind().catch(() => {});
  }
  await seedUser('alice', 'alice@example.com', 'Alice LDAP', 'alice-secret');
  await seedUser('shared1', 'shared1@example.com', 'Shared Person', 'shared-secret');
  await seedUser('shared2', 'shared2@example.com', 'Shared Person', 'shared-secret');
  await seedUser('shared3', 'shared3@example.com', 'Shared Person', 'shared-secret');
});

const login = (email: string, password: string) =>
  app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } });

describe.skipIf(!LDAP_URL)('LDAP authentication integration', () => {
  it('reports the LDAP provider', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/providers' })).json()).toEqual({
      oidc: false,
      ldap: true,
      passwordReset: false,
    });
  });

  it('logs in by uid and by mail, provisions once, and creates a session', async () => {
    await setupWorkspace(app);
    const byUid = await login('alice', 'alice-secret');
    expect(byUid.statusCode).toBe(200);
    expect(byUid.json().user.email).toBe('alice@example.com');
    expect(byUid.json().user.workspaceRole).toBe('member');
    expect(sessionCookie(byUid)).toContain('sid=');
    const firstId = byUid.json().user.id;

    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: { cookie: sessionCookie(byUid) },
    });
    const byMail = await login('alice@example.com', 'alice-secret');
    expect(byMail.statusCode).toBe(200);
    expect(byMail.json().user.id).toBe(firstId);
  });

  it('links an existing local user with the same email and keeps the local password working', async () => {
    const adminCookie = await setupWorkspace(app);
    const invited = await inviteAndAccept(app, adminCookie, {
      email: 'alice@example.com',
      workspaceRole: 'member',
    });
    const byLdap = await login('alice', 'alice-secret');
    expect(byLdap.statusCode).toBe(200);
    expect(byLdap.json().user.id).toBe(invited.me.user.id);
    const byLocal = await login('alice@example.com', 'user-password');
    expect(byLocal.statusCode).toBe(200);
    expect(byLocal.json().user.id).toBe(invited.me.user.id);
  });

  it('rejects wrong passwords, unknown users and filter injection', async () => {
    await setupWorkspace(app);
    for (const [loginName, password] of [
      ['alice', 'wrong-password'],
      ['nobody', 'whatever-password'],
      ['*', 'whatever-password'],
      [')(uid=*', 'whatever-password'],
    ] as [string, string][]) {
      const response = await login(loginName, password);
      expect(response.statusCode).toBe(401);
      expect(response.json().error.code).toBe('INVALID_CREDENTIALS');
    }
  });

  it('rejects ambiguous directory matches', async () => {
    await setupWorkspace(ambiguousApp);
    const response = await ambiguousApp.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'Shared Person', password: 'shared-secret' },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects a deactivated linked user', async () => {
    await setupWorkspace(app);
    const created = await login('alice', 'alice-secret');
    expect(created.statusCode).toBe(200);
    await db.update(users).set({ isActive: false }).where(eq(users.email, 'alice@example.com'));
    const response = await login('alice', 'alice-secret');
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('INVALID_CREDENTIALS');
  });

  it('returns LDAP_UNAVAILABLE when the directory is unreachable', async () => {
    await setupWorkspace(downApp);
    const response = await downApp.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'alice', password: 'alice-secret' },
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('LDAP_UNAVAILABLE');
  });

  it('still applies the auth rate limit', async () => {
    await setupWorkspace(limitedApp);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await limitedApp.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: 'missing', password: 'bad-password' },
      });
    }
    const response = await limitedApp.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'missing', password: 'bad-password' },
    });
    expect(response.statusCode).toBe(429);
  });
});
