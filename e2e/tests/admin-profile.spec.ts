import { request as playwrightRequest } from '@playwright/test';
import { ADMIN, expect, inviteUser, login, setupAdmin, test } from './fixtures.ts';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test('admin: users, invitations, workspace settings and about', async ({ page }) => {
  await setupAdmin(page.request);
  await inviteUser(page.request, { email: 'bob@example.com', name: 'Bob Member', password: 'bob-password' });
  await page.goto('/admin');

  const bobRow = page.getByRole('row').filter({ hasText: 'bob@example.com' });
  await expect(bobRow).toBeVisible();
  await bobRow.getByRole('combobox').selectOption('guest');
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/v1/users')).json()).users.find(
          (u: { email: string }) => u.email === 'bob@example.com',
        ).workspaceRole,
    )
    .toBe('guest');
  await bobRow.getByRole('button', { name: 'Deactivate' }).click();
  await expect(bobRow.getByText('Deactivated')).toBeVisible();
  await bobRow.getByRole('button', { name: 'Activate' }).click();
  await expect(bobRow.getByText('Active')).toBeVisible();

  await page.getByLabel('Email', { exact: true }).fill('carol@example.com');
  await page.getByLabel('Role').selectOption('member');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const inviteInput = page.getByLabel('Invitation link');
  await expect(inviteInput).toBeVisible();
  expect(await inviteInput.inputValue()).toContain('/invite/');
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  await expect(page.getByText('carol@example.com')).toBeVisible();
  await page.getByRole('button', { name: 'Revoke' }).click();
  await expect(page.getByText('carol@example.com')).toHaveCount(0);
  await expect
    .poll(async () => (await (await page.request.get('/api/v1/invitations')).json()).invitations.length)
    .toBe(0);

  await page.getByLabel('Workspace name').fill('Acme Renamed');
  await page.getByLabel('Default language').selectOption('ru');
  await page.getByRole('button', { name: 'Save' }).first().click();
  await expect(page.locator('header').getByText('Acme Renamed')).toBeVisible();
  const me = await (await page.request.get('/api/v1/auth/me')).json();
  expect(me.workspace).toMatchObject({ name: 'Acme Renamed', defaultLocale: 'ru' });
  await expect(page.getByText(/Version dev/)).toBeVisible();
});

test('profile: identity, locale, theme, password and API tokens', async ({ page, browser }) => {
  await setupAdmin(page.request);
  await page.goto('/profile');

  await page.getByLabel('Name', { exact: true }).fill('Alice Renamed');
  await page.getByRole('button', { name: 'Save' }).first().click();
  await expect(page.getByText('Saved').first()).toBeVisible();
  await expect(page.locator('header').getByRole('link', { name: 'Alice Renamed' })).toBeVisible();

  await page.getByLabel('Language').selectOption('ru');
  await expect(page.getByRole('heading', { name: 'Профиль' })).toBeVisible();
  await page.getByLabel('Тема').selectOption('dark');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByLabel('Тема').selectOption('light');
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  await page.getByLabel('Язык').selectOption('en');
  await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible();

  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await login(otherPage);
  await page.getByLabel('Current password').fill(ADMIN.password);
  await page.getByLabel('New password').fill('new-password');
  await page
    .locator('form')
    .filter({ hasText: 'Current password' })
    .getByRole('button', { name: 'Save' })
    .click();
  await expect(page.getByText('Saved').first()).toBeVisible();
  await otherPage.reload();
  await expect(otherPage).toHaveURL(/\/login/);
  await other.close();

  await page.getByTitle('Log out').click();
  await login(page, ADMIN.email, 'new-password');

  await page.goto('/profile');
  await page.getByLabel('Token name').fill('CLI token');
  await page
    .locator('form', { has: page.getByLabel('Token name') })
    .getByRole('button', { name: 'Create', exact: true })
    .click();
  const token = await page.locator('code').first().textContent();
  expect(token).toBeTruthy();
  const fresh = await playwrightRequest.newContext({ baseURL: new URL(page.url()).origin });
  const authed = await fresh.get('/api/v1/auth/me', { headers: { authorization: `Bearer ${token}` } });
  expect(authed.status()).toBe(200);
  await page.getByRole('button', { name: 'Revoke' }).click();
  await expect
    .poll(async () =>
      (await fresh.get('/api/v1/auth/me', { headers: { authorization: `Bearer ${token}` } })).status(),
    )
    .toBe(401);
  await fresh.dispose();
});
