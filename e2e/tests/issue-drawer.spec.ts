import { expect, inviteUser, login, setupAdmin, test } from './fixtures.ts';

test('issue drawer: hotkey creation, subtasks, links, clone, history and delete', async ({ page }) => {
  await setupAdmin(page.request);
  await page.request.post('/api/v1/projects', { data: { key: 'DRW', name: 'Drawer', template: 'scrum' } });
  await page.request.post('/api/v1/projects/DRW/issues', { data: { title: 'Link target' } });

  await page.goto('/p/DRW');
  await expect(page.locator('[data-issue="DRW-1"]')).toBeVisible();
  await page.keyboard.press('c');
  const createDialog = page.getByRole('dialog', { name: 'New issue' });
  await createDialog.getByRole('textbox', { name: 'Title' }).fill('Parent drawer issue');
  await createDialog.getByLabel('Priority').selectOption('high');
  await createDialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(createDialog).toBeHidden();
  await expect(page.locator('[data-issue="DRW-2"]')).toBeVisible();
  expect((await (await page.request.get('/api/v1/issues/DRW-2')).json()).issue.priority).toBe('high');

  await page.locator('[data-issue="DRW-2"]').click();
  const parent = page.getByRole('dialog', { name: 'DRW-2' });
  await parent.getByPlaceholder('Add subtask').fill('First child');
  await parent.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(parent.getByRole('button', { name: /DRW-3.*First child/ })).toBeVisible();
  await parent.getByRole('button', { name: /DRW-3.*First child/ }).click();

  const child = page.getByRole('dialog', { name: 'DRW-3' });
  await expect(child.getByLabel('Title')).toHaveValue('First child');
  await expect(child.getByRole('heading', { name: 'Subtasks' })).toHaveCount(0);
  expect((await (await page.request.get('/api/v1/issues/DRW-3')).json()).issue.parentId).toBe(
    (await (await page.request.get('/api/v1/issues/DRW-2')).json()).issue.id,
  );
  await child.getByRole('button', { name: 'DRW-2' }).click();
  await expect(page.getByRole('dialog', { name: 'DRW-2' })).toBeVisible();

  await parent.getByRole('button', { name: 'Add link' }).click();
  await parent.getByLabel('Links').selectOption('blocks');
  await parent.getByRole('combobox', { name: /Issue key/ }).fill('DRW-1');
  await parent.getByRole('button', { name: 'Add link' }).last().click();
  await expect(parent.getByText('blocks', { exact: true })).toBeVisible();
  await expect(parent.getByRole('button', { name: /DRW-1.*Link target/ })).toBeVisible();
  const details = await (await page.request.get('/api/v1/issues/DRW-2')).json();
  expect(details.links.some((link: { type: string }) => link.type === 'blocks')).toBe(true);
  await parent.getByTitle('Remove link').click();
  await expect(parent.getByRole('button', { name: /DRW-1.*Link target/ })).toHaveCount(0);

  await parent.getByRole('button', { name: 'History' }).click();
  await expect(parent.getByText(/created the issue/)).toBeVisible();
  await parent.getByTitle('Duplicate').click();
  await expect(page.getByRole('dialog', { name: 'DRW-4' })).toBeVisible();
  const clone = page.getByRole('dialog', { name: 'DRW-4' });
  await expect(clone.getByLabel('Title')).toHaveValue('Copy of Parent drawer issue');
  expect((await (await page.request.get('/api/v1/issues/DRW-4')).json()).issue.title).toBe(
    'Copy of Parent drawer issue',
  );

  let confirmMessage = '';
  page.once('dialog', (dialog) => {
    confirmMessage = dialog.message();
    void dialog.accept();
  });
  await clone.getByTitle('Delete').click();
  expect(confirmMessage).toContain('Move DRW-4 to the project trash?');
  await expect(clone).toBeHidden();
  expect((await page.request.get('/api/v1/issues/DRW-4')).status()).toBe(404);
});

test('issue drawer: attachments upload/download/delete and mention notification', async ({
  page,
  browser,
}) => {
  await setupAdmin(page.request);
  await inviteUser(page.request, { email: 'bob@example.com', name: 'Bob Member', password: 'bob-password' });
  await page.request.post('/api/v1/projects', {
    data: { key: 'ATT', name: 'Attachments', template: 'kanban' },
  });
  await page.request.post('/api/v1/projects/ATT/issues', { data: { title: 'Attach evidence' } });

  await page.goto('/p/ATT');
  await page.locator('[data-issue="ATT-1"]').click();
  const drawer = page.getByRole('dialog', { name: 'ATT-1' });
  const chooserPromise = page.waitForEvent('filechooser');
  await drawer.getByRole('button', { name: 'Attach file' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'evidence.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('attachment body'),
  });
  await expect(drawer.getByRole('link', { name: 'evidence.txt' })).toBeVisible();

  const href = await drawer.getByRole('link', { name: 'evidence.txt' }).getAttribute('href');
  expect(href).toBeTruthy();
  const download = await page.request.get(href!);
  expect(download.ok()).toBe(true);
  expect(await download.text()).toBe('attachment body');
  await drawer.getByTitle('Delete attachment').click();
  await expect(drawer.getByText('No attachments')).toBeVisible();

  await drawer.locator('.ProseMirror').last().click();
  await page.keyboard.type('Hello @Bob');
  await page.getByRole('button', { name: 'Bob Member' }).click();
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(drawer.locator('[data-comment]')).toContainText('Bob Member');

  const bobContext = await browser.newContext();
  const bob = await bobContext.newPage();
  await login(bob, 'bob@example.com', 'bob-password');
  await expect
    .poll(async () => (await (await bob.request.get('/api/v1/notifications/unread-count')).json()).count)
    .toBe(1);
  await bob.goto('/');
  await expect(bob.getByRole('button', { name: 'Notifications' }).getByText('1')).toBeVisible();
  await bobContext.close();
});
