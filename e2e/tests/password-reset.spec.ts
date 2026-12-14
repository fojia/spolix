import { expect, inviteUser, setupAdmin, test } from './fixtures.ts';

test('admin creates a reset link and the user signs in with the new password', async ({ page, browser }) => {
  await setupAdmin(page.request);
  await inviteUser(page.request, {
    email: 'bob@example.com',
    name: 'Bob Member',
    password: 'initial-password',
  });

  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible();

  const bobRow = page.getByRole('row', { name: /bob@example\.com/ });
  await bobRow.getByRole('button', { name: 'Reset password' }).click();
  const resetUrl = await page.getByLabel('Password reset link').inputValue();
  expect(resetUrl).toContain('/reset-password/');
  await expect(page.getByText('Link valid for 24 hours')).toBeVisible();

  const bobContext = await browser.newContext();
  const bobPage = await bobContext.newPage();
  await bobPage.goto(resetUrl);
  await expect(bobPage.getByLabel('Email', { exact: true })).toHaveValue('bob@example.com');
  await bobPage.getByLabel('New password', { exact: true }).fill('reset-password-123');
  await bobPage.getByLabel('Confirm password', { exact: true }).fill('reset-password-123');
  await bobPage.getByRole('button', { name: 'Change password' }).click();

  await expect(bobPage).toHaveURL(/\/login\?reset=1/);
  await expect(bobPage.getByText('Password changed. Sign in with your new password.')).toBeVisible();
  await bobPage.getByLabel('Email', { exact: true }).fill('bob@example.com');
  await bobPage.getByLabel('Password', { exact: true }).fill('reset-password-123');
  await bobPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(bobPage.getByRole('heading', { name: 'My tasks' })).toBeVisible();
  await bobContext.close();

  // The original password no longer works.
  const oldLogin = await page.request.post('/api/v1/auth/login', {
    data: { email: 'bob@example.com', password: 'initial-password' },
  });
  expect(oldLogin.status()).toBe(401);
  const newLogin = await page.request.post('/api/v1/auth/login', {
    data: { email: 'bob@example.com', password: 'reset-password-123' },
  });
  expect(newLogin.ok()).toBe(true);
});
