import { expect, inviteUser, login, setupAdmin, test } from './fixtures.ts';

test('guest restrictions: assigned projects only, no creation, direct URL denied, viewer read-only', async ({
  browser,
}) => {
  const context = await browser.newContext();
  const adminPage = await context.newPage();
  await setupAdmin(adminPage.request);
  await adminPage.request.post('/api/v1/projects', {
    data: { key: 'GIN', name: 'Guest Inside', template: 'kanban' },
  });
  await adminPage.request.post('/api/v1/projects', {
    data: { key: 'GOUT', name: 'Guest Outside', template: 'kanban' },
  });
  await adminPage.request.post('/api/v1/projects/GIN/issues', { data: { title: 'Guest visible issue' } });
  const guest = await inviteUser(
    adminPage.request,
    {
      email: 'guest@example.com',
      name: 'Grace Guest',
      password: 'guest-password',
    },
    'guest',
  );
  await adminPage.request.post('/api/v1/projects/GIN/members', {
    data: { userId: guest.user.id, role: 'viewer' },
  });

  const guestContext = await browser.newContext();
  const guestPage = await guestContext.newPage();
  await login(guestPage, 'guest@example.com', 'guest-password');
  await adminPage.close();
  const page = guestPage;
  await page.goto('/projects');
  await expect(page.getByRole('link', { name: /Guest Inside/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Guest Outside/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New project' })).toHaveCount(0);

  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette.getByText('Guest Inside')).toBeVisible();
  await expect(palette.getByText('Guest Outside')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.goto('/p/GOUT');
  await expect(page.getByText('Not found')).toBeVisible();

  await page.goto('/p/GIN');
  await expect(page.getByRole('button', { name: 'New issue' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add issue' })).toHaveCount(0);
  await page.locator('[data-issue="GIN-1"]').press('Enter');
  const drawer = page.getByRole('dialog', { name: 'GIN-1' });
  await expect(drawer.getByLabel('Title')).toHaveAttribute('readonly', '');
  await expect(drawer.locator('.ProseMirror').first()).toHaveAttribute('contenteditable', 'false');
  await expect(drawer.getByRole('button', { name: 'Attach file' })).toHaveCount(0);
  await context.close();
  await guestContext.close();
});
