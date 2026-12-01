import type { Page } from '@playwright/test';
import { expect, setupAdmin, test } from './fixtures.ts';

const today = () => new Date().toISOString().slice(0, 10);

async function createView(page: Page, name: string, layout: string, personal = false) {
  await page.getByTitle('New view').click();
  const dialog = page.getByRole('dialog', { name: 'New view' });
  await dialog.getByLabel('View name').fill(name);
  await dialog.getByLabel('Layout').selectOption({ label: layout });
  if (personal) await dialog.getByLabel('Only for me').check();
  await dialog.getByRole('button', { name: 'New view' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
}

test('views: list, table, calendar and timeline render dated issues; custom field visible in table', async ({
  page,
}) => {
  await setupAdmin(page.request);
  await page.request.post('/api/v1/projects', { data: { key: 'VIE', name: 'Views', template: 'kanban' } });
  const fieldResponse = await page.request.post('/api/v1/projects/VIE/fields', {
    data: { name: 'Customer impact', type: 'select', options: [{ name: 'Low' }, { name: 'High' }] },
  });
  const field = await fieldResponse.json();
  await page.request.post('/api/v1/projects/VIE/issues', {
    data: {
      title: 'Dated customer issue',
      dueDate: today(),
      customValues: { [field.id]: field.options[1].id },
    },
  });

  await page.goto('/p/VIE');
  await createView(page, 'List layout', 'List');
  await expect(page.locator('[data-issue="VIE-1"]')).toContainText('Dated customer issue');

  await createView(page, 'Table layout', 'Table');
  await expect(page.locator('tr[data-issue="VIE-1"]')).toContainText('Dated customer issue');
  await page.getByTitle('View settings').click();
  const settings = page.getByRole('dialog', { name: 'View settings' });
  await settings.getByLabel('Customer impact').check();
  await settings.getByRole('button', { name: 'Save view' }).click();
  await expect(settings).toBeHidden();
  await expect(page.getByRole('columnheader', { name: 'Customer impact' })).toBeVisible();
  await expect(page.locator('tr[data-issue="VIE-1"]')).toContainText('High');

  await createView(page, 'Calendar layout', 'Calendar');
  await expect(page.getByRole('button', { name: /VIE-1 Dated customer issue/ })).toBeVisible();

  await createView(page, 'Timeline layout', 'Timeline');
  await expect(page.getByRole('button', { name: /VIE-1 Dated customer issue/ }).first()).toBeVisible();
  await expect(page.locator('button[title*="Dated customer issue"][style*="width"]')).toBeVisible();
});

test('views: filter builder URL state, grouping, sorting and CSV export', async ({ page }) => {
  await setupAdmin(page.request);
  await page.request.post('/api/v1/projects', { data: { key: 'FLT', name: 'Filters', template: 'kanban' } });
  const me = await (await page.request.get('/api/v1/auth/me')).json();
  await page.request.post('/api/v1/projects/FLT/issues', {
    data: { title: 'High priority match', priority: 'high', assigneeId: me.user.id },
  });
  await page.request.post('/api/v1/projects/FLT/issues', {
    data: { title: 'Other low work', priority: 'low' },
  });

  await page.goto('/p/FLT');
  await page.getByRole('link', { name: 'All issues' }).click();
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByRole('button', { name: 'Add filter' }).click();
  const row = page.locator('[data-filter-row="0"]');
  await row.locator('select').nth(0).selectOption('priority');
  await row.locator('select').nth(2).selectOption({ label: 'High' });
  await expect(page.locator('tr[data-issue="FLT-1"]')).toBeVisible();
  await expect(page.locator('tr[data-issue="FLT-2"]')).toHaveCount(0);
  await expect(page).toHaveURL(/[?&]c=/);
  const filteredUrl = page.url();
  await page.reload();
  await expect(page).toHaveURL(filteredUrl);
  await expect(page.locator('tr[data-issue="FLT-1"]')).toBeVisible();
  await expect(page.locator('tr[data-issue="FLT-2"]')).toHaveCount(0);

  const fltViews = await (await page.request.get('/api/v1/projects/FLT/views')).json();
  const fltBoard = fltViews.views.find((view: { name: string }) => view.name === 'Board');
  await page.goto(`/p/FLT/v/${fltBoard.id}`);
  await page.getByLabel('Group by').selectOption('priority');
  await expect(page).toHaveURL(/[?&]g=/);
  await expect(page.locator('section[data-group]').filter({ hasText: 'High' })).toBeVisible();
  await page.getByLabel('Sort by').selectOption('priority');
  await page.getByTitle('Ascending').click();
  await expect(page).toHaveURL(/[?&]s=/);
  await page.reload();
  await expect(page.getByLabel('Group by')).toHaveValue('priority');

  await page.getByRole('link', { name: 'All issues' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('flt-all-issues.csv');
  const path = await download.path();
  const csv = await import('node:fs/promises').then((fs) => fs.readFile(path!, 'utf8'));
  expect(csv.replace(/^\uFEFF/, '').split('\r\n')[0]).toContain('key,title,status,type,priority');
  expect(csv).toContain('High priority match');
});

test('views: saved personal/shared views, rename, reorder, delete, bulk actions and compact cards', async ({
  page,
}) => {
  await setupAdmin(page.request);
  await page.request.post('/api/v1/projects', { data: { key: 'SAV', name: 'Saved', template: 'kanban' } });
  for (const title of ['Bulk one', 'Bulk two', 'Bulk three'])
    await page.request.post('/api/v1/projects/SAV/issues', { data: { title } });

  await page.goto('/p/SAV');
  await createView(page, 'Shared working view', 'List');
  await createView(page, 'Personal working view', 'Table', true);
  await createView(page, 'Personal second view', 'Table', true);
  let views = (await (await page.request.get('/api/v1/projects/SAV/views')).json()).views;
  expect(views.find((v: { name: string }) => v.name === 'Shared working view').isPersonal).toBe(false);
  expect(views.find((v: { name: string }) => v.name === 'Personal working view').isPersonal).toBe(true);

  await page.getByRole('link', { name: 'Personal working view' }).click();
  await page.getByTitle('View settings').click();
  let settings = page.getByRole('dialog', { name: 'View settings' });
  await settings.getByLabel('View name').fill('Personal renamed');
  await settings.getByRole('button', { name: 'Move later' }).click();
  await settings.getByRole('button', { name: 'Save view' }).click();
  await expect(settings).toBeHidden();
  await expect(page.getByRole('link', { name: 'Personal renamed' })).toBeVisible();
  views = (await (await page.request.get('/api/v1/projects/SAV/views')).json()).views;
  const personal = views.find((v: { name: string }) => v.name === 'Personal renamed');
  expect(personal.position).toBe(1);

  await page.getByTitle('Delete view').click();
  await expect(page.getByRole('link', { name: 'Personal renamed' })).toHaveCount(0);
  views = (await (await page.request.get('/api/v1/projects/SAV/views')).json()).views;
  expect(views.some((v: { name: string }) => v.name === 'Personal renamed')).toBe(false);

  const savViews = await (await page.request.get('/api/v1/projects/SAV/views')).json();
  const savBoard = savViews.views.find((view: { name: string }) => view.name === 'Board');
  await page.goto(`/p/SAV/v/${savBoard.id}`);
  await page.getByTitle('View settings').click();
  settings = page.getByRole('dialog', { name: 'View settings' });
  await settings.getByLabel('Compact cards').check();
  await settings.getByRole('button', { name: 'Save view' }).click();
  await expect(settings).toBeHidden();
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/v1/projects/SAV/views')).json()).views.find(
          (v: { isSystem?: boolean; name: string }) => v.isSystem && v.name === 'Board',
        )?.display.dense,
    )
    .toBe(true);
  await expect(page.locator('[data-issue="SAV-1"]')).toHaveClass(/gap-1/);

  await page.getByRole('link', { name: 'All issues' }).click();
  await page.getByLabel('Select SAV-1').check();
  await page.getByLabel('Select SAV-2').check();
  await expect(page.getByText('2 selected')).toBeVisible();
  await page.getByLabel('Priority').click();
  await page.getByRole('menuitem', { name: 'High' }).click();
  await expect
    .poll(async () => [
      (await (await page.request.get('/api/v1/issues/SAV-1')).json()).issue.priority,
      (await (await page.request.get('/api/v1/issues/SAV-2')).json()).issue.priority,
    ])
    .toEqual(['high', 'high']);

  await page.getByLabel('Select SAV-1').check();
  await page.getByLabel('Select SAV-2').check();
  let confirmMessage = '';
  page.once('dialog', (dialog) => {
    confirmMessage = dialog.message();
    void dialog.accept();
  });
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  expect(confirmMessage).toContain('Delete 2 issues?');
  await expect(page.locator('[data-issue="SAV-1"]')).toHaveCount(0);
  expect((await page.request.get('/api/v1/issues/SAV-1')).status()).toBe(404);
});
