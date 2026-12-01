import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach } from 'vitest';
import { buildApp, type App } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { createDb } from '../src/db/client.ts';
import type { Emailer } from '../src/lib/email.ts';
import type { FetchLike } from '../src/lib/update-check.ts';
import { webhooksIdle } from '../src/lib/webhooks.ts';
import { TEST_DATABASE_URL } from './env.ts';

export const ADMIN = { email: 'admin@example.com', password: 'admin-password', name: 'Admin' };

/** Builds an app against the test database and truncates all tables before each test. */
export async function useTestApp(
  options: {
    authRateLimit?: number;
    emailer?: Emailer | null;
    uploadDir?: string;
    env?: NodeJS.ProcessEnv;
    updateCheckFetch?: FetchLike;
  } = {},
) {
  const uploadDir = options.uploadDir ?? mkdtempSync(join(tmpdir(), 'app-uploads-'));
  const config = loadConfig({
    DATABASE_URL: TEST_DATABASE_URL,
    NODE_ENV: 'test',
    UPLOAD_DIR: uploadDir,
    ...options.env,
  });
  const { db, pool } = createDb(TEST_DATABASE_URL);
  const app: App = await buildApp({
    config,
    db,
    authRateLimit: options.authRateLimit ?? 1000,
    emailer: options.emailer ?? null,
    updateCheckFetch: options.updateCheckFetch,
  });

  beforeEach(async () => {
    await webhooksIdle(app);
    await db.execute(
      sql`TRUNCATE workspace, users, sessions, invitations, projects, pages, documents, activity, notifications, issue_watchers, attachments, document_refs RESTART IDENTITY CASCADE`,
    );
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  return { app, db, uploadDir, config };
}

export function cookieHeader(response: { cookies: { name: string; value: string }[] }, name: string) {
  const cookie = response.cookies.find((c) => c.name === name);
  if (!cookie) throw new Error(`No ${name} cookie in response`);
  return `${name}=${cookie.value}`;
}

export function sessionCookie(response: { cookies: { name: string; value: string }[] }) {
  return cookieHeader(response, 'sid');
}

export async function setupWorkspace(app: App) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/setup',
    payload: { workspaceName: 'Acme', locale: 'en', ...ADMIN },
  });
  if (response.statusCode !== 200) throw new Error(`Setup failed: ${response.body}`);
  return sessionCookie(response);
}

export async function inviteAndAccept(
  app: App,
  adminCookie: string,
  user: { email: string; workspaceRole: 'admin' | 'member' | 'guest' },
) {
  const invite = await app.inject({
    method: 'POST',
    url: '/api/v1/invitations',
    headers: { cookie: adminCookie },
    payload: user,
  });
  const token = new URL(invite.json().url).pathname.split('/').pop();
  const accept = await app.inject({
    method: 'POST',
    url: `/api/v1/invitations/by-token/${token}/accept`,
    payload: { name: user.email, password: 'user-password', locale: 'ru' },
  });
  return { cookie: sessionCookie(accept), me: accept.json() };
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/** Small API client bound to a session cookie. */
export function client(app: App, cookie: string) {
  const call = async (method: Method, url: string, payload?: unknown) => {
    const response = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { cookie },
      ...(payload !== undefined && { payload: payload as object }),
    });
    return { status: response.statusCode, body: response.body ? response.json() : undefined };
  };
  /** Like `call`, but fails the test on a non-2xx response. */
  const ok = async (method: Method, url: string, payload?: unknown) => {
    const response = await call(method, url, payload);
    if (response.status >= 300)
      throw new Error(`${method} ${url} → ${response.status} ${JSON.stringify(response.body)}`);
    return response.body;
  };
  return { call, ok, app, cookie };
}

export type Client = ReturnType<typeof client>;

/** Sets up a workspace with an admin, a member and a guest. */
export async function setupTeam(app: App) {
  const adminCookie = await setupWorkspace(app);
  const member = await inviteAndAccept(app, adminCookie, {
    email: 'member@example.com',
    workspaceRole: 'member',
  });
  const guest = await inviteAndAccept(app, adminCookie, {
    email: 'guest@example.com',
    workspaceRole: 'guest',
  });
  const admin = client(app, adminCookie);
  const me = await admin.ok('GET', '/auth/me');
  return {
    admin: Object.assign(admin, { id: me.user.id as string }),
    member: Object.assign(client(app, member.cookie), { id: member.me.user.id as string }),
    guest: Object.assign(client(app, guest.cookie), { id: guest.me.user.id as string }),
  };
}

export async function createProject(
  c: Client,
  key: string,
  template: 'kanban' | 'scrum' = 'scrum',
  extra = {},
) {
  await c.ok('POST', '/projects', { key, name: `Project ${key}`, template, ...extra });
  return c.ok('GET', `/projects/${key}`);
}
