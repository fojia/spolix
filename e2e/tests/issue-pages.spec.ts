import { expect, setupAdmin, test } from './fixtures.ts';

test('issue pages: link a page, insert a chip with [[, live rename', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await setupAdmin(page.request);
  await page.request.post('/api/v1/projects', {
    data: { key: 'OPS', name: 'Ops', template: 'kanban' },
  });
  await page.request.post('/api/v1/projects/OPS/issues', { data: { title: 'Upgrade database' } });
  const runbook = await (
    await page.request.post('/api/v1/projects/OPS/pages', { data: { title: 'Runbook' } })
  ).json();

  // Link the page from the drawer via the search picker.
  await page.goto('/p/OPS');
  await page.locator('[data-issue="OPS-1"]').click();
  const drawer = page.getByRole('dialog', { name: 'OPS-1' });
  await drawer.getByRole('button', { name: 'Link page' }).click();
  await drawer.getByPlaceholder('Search pages…').fill('Run');
  await drawer.getByRole('option', { name: 'Runbook OPS' }).click();
  const row = drawer.getByRole('link', { name: /Runbook/ });
  await expect(row).toBeVisible();
  await expect(drawer.getByText('Linked')).toBeVisible();

  // The row opens the page.
  await row.click();
  await expect(drawer).toBeHidden();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Runbook');

  // Back in the drawer, [[ inserts a live chip in the description.
  await page.goto('/p/OPS');
  await page.locator('[data-issue="OPS-1"]').click();
  const editor = drawer.locator('.ProseMirror').first();
  await editor.click();
  await page.keyboard.type('see ');
  await page.keyboard.type('[[');
  await expect(page.locator('.mention-popup')).toBeVisible();
  await page.keyboard.type('Run');
  await page
    .locator('.mention-popup')
    .getByRole('button', { name: /Runbook/ })
    .click();
  const chip = editor.locator('a[data-page-ref]');
  await expect(chip).toHaveCount(1);
  await expect(chip).toContainText('Runbook');

  // Renaming the page updates the chip live via project.changed.
  await page.request.patch(`/api/v1/pages/${runbook.id}`, { data: { title: 'Playbook' } });
  await expect(chip).toContainText('Playbook');

  expect(errors).toEqual([]);
});
