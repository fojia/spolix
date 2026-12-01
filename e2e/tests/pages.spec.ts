import { expect, setupAdmin, test } from './fixtures.ts';

test('pages: create, nest, move, template and delete', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (dialog) => void dialog.accept());
  await setupAdmin(page.request);

  // Create a project and open the Pages section.
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Docs Hub');
  await page.getByRole('button', { name: /^Scrum/ }).click();
  await page.getByRole('button', { name: 'Create project' }).click();
  await page.getByRole('link', { name: 'Pages' }).click();

  // Empty state → quick create via the tree "+" menu.
  await page.getByRole('button', { name: 'New page' }).first().click();
  await page.getByRole('menuitem', { name: 'Blank page' }).click();

  // ?new=1 focuses and selects the title; typing replaces "Untitled".
  const title = page.getByLabel('Title', { exact: true });
  await expect(title).toBeFocused();
  await expect(title).toHaveValue('Untitled');
  await page.keyboard.type('Guide');
  await title.press('Enter');
  await expect(title).toHaveValue('Guide');
  const tree = page.locator('aside');
  await expect(tree.getByText('Guide')).toBeVisible();

  // Add a subpage through the row menu of the active page.
  await tree.getByRole('button', { name: 'Actions for “Guide”' }).click();
  await page.getByRole('menuitem', { name: 'Add subpage' }).click();
  const subTitle = page.getByLabel('Title', { exact: true });
  await expect(subTitle).toBeFocused();
  await page.keyboard.type('Install');
  await subTitle.press('Enter');
  await expect(tree.getByText('Install')).toBeVisible();

  // Move the subpage to the top level.
  const installRow = page.getByRole('link', { name: 'Install', exact: true }).locator('..');
  await installRow.hover();
  await installRow.getByRole('button', { name: 'Actions for “Install”' }).click();
  await page.getByRole('menuitem', { name: 'Move to…' }).click();
  await page.getByRole('button', { name: 'Top level' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  // Template from the "+" menu creates a page with content.
  await page.getByRole('button', { name: 'New page' }).click();
  await page.getByRole('menuitem', { name: 'Meeting notes' }).click();
  const doc = page.locator('.ProseMirror').first();
  await expect(doc.getByText('Attendees')).toBeVisible();
  await expect(doc.getByText('Action items')).toBeVisible();

  // Deleting the parent removes the subtree (confirm dialog auto-accepted).
  const guideRow = page.locator('aside').getByRole('link', { name: 'Guide', exact: true }).locator('..');
  await guideRow.hover();
  await guideRow.getByRole('button', { name: 'Actions for “Guide”' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(tree.getByText('Guide')).toBeHidden();

  expect(errors).toEqual([]);
});
