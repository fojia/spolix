import { expect, test } from './fixtures.ts';

test('first run: setup, invite a member, member joins in Russian', async ({ page, browser }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/setup$/);

  await page.getByLabel('Workspace name').fill('Acme');
  await page.getByLabel('Name', { exact: true }).fill('Alice Admin');
  await page.getByLabel('Email', { exact: true }).fill('alice@example.com');
  await page.getByLabel('Password', { exact: true }).fill('alice-password');
  await page.getByRole('button', { name: 'Create workspace' }).click();

  await expect(page.getByRole('heading', { name: 'My tasks' })).toBeVisible();
  await page.getByRole('link', { name: 'Administration' }).click();

  await page.getByLabel('Email', { exact: true }).fill('bob@example.com');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const inviteUrl = await page.getByLabel('Invitation link').inputValue();
  expect(inviteUrl).toContain('/invite/');
  await expect(page.getByText('bob@example.com')).toBeVisible();

  const bob = await browser.newContext({ locale: 'ru-RU' });
  const bobPage = await bob.newPage();
  await bobPage.goto(inviteUrl);
  await expect(bobPage.getByText('Вас пригласили как bob@example.com')).toBeVisible();
  await bobPage.getByLabel('Имя', { exact: true }).fill('Bob');
  await bobPage.getByLabel('Пароль', { exact: true }).fill('bob-password');
  await bobPage.getByRole('button', { name: 'Присоединиться' }).click();

  await expect(bobPage.getByRole('heading', { name: 'Мои задачи' })).toBeVisible();
  await expect(bobPage.getByRole('link', { name: 'Администрирование' })).toHaveCount(0);
  await bob.close();

  await page.getByTitle('Log out').click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email', { exact: true }).fill('alice@example.com');
  await page.getByLabel('Password', { exact: true }).fill('wrong-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Wrong email or password');
});
