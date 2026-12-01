import {
  test as base,
  type APIRequestContext,
  expect,
  request as playwrightRequest,
  type Page,
} from '@playwright/test';
import pg from 'pg';

export const DATABASE_URL = process.env.E2E_DATABASE_URL ?? 'postgres://app:app@localhost:5432/app_e2e';

export async function resetDatabase() {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  await client.query(
    'TRUNCATE workspace, users, sessions, invitations, projects, documents, activity RESTART IDENTITY CASCADE',
  );
  await client.end();
}

export const ADMIN = { name: 'Alice Admin', email: 'alice@example.com', password: 'alice-password' };

/** Creates the workspace and logs the request context (shared with the page) in as admin. */
export async function setupAdmin(request: APIRequestContext) {
  const response = await request.post('/api/v1/setup', {
    data: { workspaceName: 'Acme', locale: 'en', ...ADMIN },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

export async function login(page: Page, email = ADMIN.email, password = ADMIN.password) {
  await page.goto('/login');
  await page.getByLabel(/^Email/).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'My tasks' })).toBeVisible();
}

/** Creates a workspace user through the real invitation API without disturbing the admin session. */
export async function inviteUser(
  adminRequest: APIRequestContext,
  user: { email: string; name: string; password: string },
  workspaceRole: 'admin' | 'member' | 'guest' = 'member',
) {
  const created = await adminRequest.post('/api/v1/invitations', {
    data: { email: user.email, workspaceRole },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { url } = await created.json();
  const token = new URL(url).pathname.split('/').pop();
  const fresh = await playwrightRequest.newContext();
  try {
    const accepted = await fresh.post(`/api/v1/invitations/by-token/${token}/accept`, {
      data: { name: user.name, password: user.password, locale: 'en' },
    });
    expect(accepted.ok(), await accepted.text()).toBe(true);
    return await accepted.json();
  } finally {
    await fresh.dispose();
  }
}

export async function createProject(
  request: APIRequestContext,
  key: string,
  template: 'kanban' | 'scrum' = 'kanban',
) {
  const response = await request.post('/api/v1/projects', {
    data: { key, name: `${key} Project`, template },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

/** Every test starts with an empty database. */
export const test = base.extend<{ cleanDatabase: void }>({
  cleanDatabase: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      await resetDatabase();
      await use();
    },
    { auto: true },
  ],
});

export { expect };
