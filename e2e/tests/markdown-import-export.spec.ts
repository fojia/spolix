import { expect, setupAdmin, test } from './fixtures.ts';

test('markdown: import a .md file as a page and export it back', async ({ page }) => {
  await setupAdmin(page.request);

  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Markdown Hub');
  await page.getByRole('button', { name: /^Scrum/ }).click();
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('link', { name: 'Pages' }).click();

  // Import a markdown file through the tree "+" menu.
  await page.getByRole('button', { name: 'New page' }).first().click();
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Import Markdown' }).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: 'guide.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# Imported Guide\n\nSome **bold** text.\n\n- [ ] first task\n'),
  });

  const tree = page.locator('aside');
  await expect(tree.getByText('Imported Guide')).toBeVisible({ timeout: 10000 });
  await tree.getByText('Imported Guide').click();
  await expect(page.locator('h1, [contenteditable], .ProseMirror').first()).toBeVisible();
  await expect(page.getByText('Some')).toBeVisible();
  await expect(page.getByText('bold')).toBeVisible();
  await expect(page.getByText('first task', { exact: true })).toBeVisible();

  // Export from the "…" menu and verify the download content.
  await page.locator('button[aria-label="Copy link"] ~ button').first().click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Export as Markdown' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('imported-guide.md');
  const path = await download.path();
  const text = await (await import('node:fs/promises')).readFile(path!, 'utf8');
  expect(text).toContain('bold');
  expect(text).toContain('- [ ] first task');
});
