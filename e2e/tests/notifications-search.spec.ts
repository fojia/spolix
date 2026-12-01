import { expect, inviteUser, login, setupAdmin, test } from './fixtures.ts';

test('notifications: unread bell, notifications page, mark read and navigate', async ({ page, browser }) => {
  await setupAdmin(page.request);
  await inviteUser(page.request, { email: 'bob@example.com', name: 'Bob Member', password: 'bob-password' });
  await page.request.post('/api/v1/projects', {
    data: { key: 'NOT', name: 'Notifications', template: 'kanban' },
  });
  await page.request.post('/api/v1/projects/NOT/issues', { data: { title: 'Discuss notification flow' } });

  const bobContext = await browser.newContext();
  const bob = await bobContext.newPage();
  await login(bob, 'bob@example.com', 'bob-password');
  await bob.goto('/issues/NOT-1');
  await bob.locator('.ProseMirror').last().click();
  await bob.keyboard.type('A comment Alice should notice');
  await bob.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(bob.locator('[data-comment]')).toContainText('A comment Alice should notice');

  await expect
    .poll(async () => (await (await page.request.get('/api/v1/notifications/unread-count')).json()).count)
    .toBe(1);
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Notifications' }).getByText('1')).toBeVisible();
  await page.getByRole('button', { name: 'Notifications' }).click();
  await expect(page.getByRole('link', { name: /Bob Member commented on/ })).toBeVisible();
  await page.getByRole('link', { name: 'All notifications' }).click();
  await expect(page).toHaveURL(/\/notifications$/);
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();

  const item = page.getByRole('link', { name: /Bob Member commented on/ });
  await item.hover();
  await page.getByRole('button', { name: 'Mark as read' }).click();
  await expect
    .poll(async () => (await (await page.request.get('/api/v1/notifications/unread-count')).json()).count)
    .toBe(0);
  await item.click();
  await expect(page).toHaveURL(/\/issues\/NOT-1$/);
  await expect(page.getByLabel('Title')).toHaveValue('Discuss notification flow');
  await bobContext.close();
});

test('search page: issue and page results, empty state and navigation', async ({ page }) => {
  await setupAdmin(page.request);
  await page.request.post('/api/v1/projects', {
    data: { key: 'SEA', name: 'Search Project', template: 'kanban' },
  });
  await page.request.post('/api/v1/projects/SEA/issues', { data: { title: 'Unicorn rollout plan' } });
  await page.request.post('/api/v1/projects/SEA/pages', { data: { title: 'Unicorn runbook' } });

  await page.goto('/search');
  await expect(page.getByText('Type to search')).toBeVisible();
  const input = page.getByPlaceholder('Search issues, projects and documents…');
  await input.fill('definitely-no-results');
  await expect(page.getByText('Nothing found')).toBeVisible();

  await input.fill('unicorn');
  await expect(page.getByRole('heading', { name: 'Issues' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pages' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Unicorn rollout plan/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Unicorn runbook/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/search\?q=unicorn/);
  await page.reload();
  await expect(input).toHaveValue('unicorn');
  await expect(page.getByRole('link', { name: /Unicorn rollout plan/ })).toBeVisible();

  await page.getByRole('link', { name: /Unicorn rollout plan/ }).click();
  await expect(page).toHaveURL(/\/issues\/SEA-1$/);
  await expect(page.getByLabel('Title')).toHaveValue('Unicorn rollout plan');

  await page.goto('/search?q=unicorn');
  await page.getByRole('link', { name: /Unicorn runbook/ }).click();
  await expect(page).toHaveURL(/\/p\/SEA\/pages\//);
  await expect(page.getByLabel('Title')).toHaveValue('Unicorn runbook');
});
