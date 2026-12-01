import { expect, setupAdmin, test } from './fixtures.ts';

test('internal comments are visible to members but hidden from guests', async ({ page, browser }) => {
  await setupAdmin(page.request);
  const project = await page.request.post('/api/v1/projects', {
    data: { key: 'COM', name: 'Comments', template: 'kanban' },
  });
  expect(project.ok()).toBe(true);
  const issueResponse = await page.request.post('/api/v1/projects/COM/issues', {
    data: { title: 'Discuss release plan' },
  });
  expect(issueResponse.ok()).toBe(true);
  const issue = await issueResponse.json();

  const invite = await page.request.post('/api/v1/invitations', {
    data: { email: 'guest@example.com', workspaceRole: 'guest' },
  });
  expect(invite.ok()).toBe(true);
  const inviteBody = await invite.json();
  const token = new URL(inviteBody.url).pathname.split('/').pop();
  // Accept in a temporary context so the new guest session does not replace admin's cookie.
  const acceptContext = await browser.newContext();
  const accept = await acceptContext.request.post(`/api/v1/invitations/by-token/${token}/accept`, {
    data: { name: 'Grace Guest', password: 'guest-password', locale: 'en' },
  });
  expect(accept.ok()).toBe(true);
  const guest = await accept.json();
  await acceptContext.close();
  const addMember = await page.request.post('/api/v1/projects/COM/members', {
    data: { userId: guest.user.id, role: 'member' },
  });
  expect(addMember.ok()).toBe(true);

  await page.goto(`/issues/${issue.key}`);
  await expect(page.getByLabel('Title')).toHaveValue('Discuss release plan');

  const composer = () => page.locator('.ProseMirror').last();
  await composer().click();
  await page.keyboard.type('Public update for everyone');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(page.locator('[data-comment]', { hasText: 'Public update for everyone' })).toBeVisible();

  await composer().click();
  await page.keyboard.type('Secret internal note');
  await page.getByLabel('Internal', { exact: true }).check();
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  const internalComment = page.locator('[data-comment]', { hasText: 'Secret internal note' });
  await expect(internalComment).toBeVisible();
  await expect(internalComment).toContainText('Internal');

  const guestContext = await browser.newContext();
  const guestPage = await guestContext.newPage();
  await guestPage.goto('/login');
  await guestPage.getByLabel('Email').fill('guest@example.com');
  await guestPage.getByLabel('Password').fill('guest-password');
  await guestPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(guestPage.getByRole('heading', { name: 'My tasks' })).toBeVisible();

  await guestPage.goto(`/issues/${issue.key}`);
  await expect(guestPage.locator('[data-comment]')).toHaveCount(1);
  await expect(guestPage.locator('[data-comment]')).toContainText('Public update for everyone');
  await expect(guestPage.getByText('Secret internal note')).toHaveCount(0);
  await expect(guestPage.getByLabel('Internal', { exact: true })).toHaveCount(0);
  await guestContext.close();
});
