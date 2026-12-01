import type { Page } from '@playwright/test';
import { expect, setupAdmin, test } from './fixtures.ts';

/** Drags with real mouse moves so dnd-kit's pointer sensor activates. */
async function drag(page: Page, source: string, target: string) {
  const from = await page.locator(source).boundingBox();
  const to = await page.locator(target).boundingBox();
  if (!from || !to) throw new Error('drag: element not found');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 5 });
  await page.mouse.move(to.x + to.width / 2, to.y + 40, { steps: 15 });
  await page.mouse.up();
}

test('scrum: project → backlog → sprint → board → complete', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await setupAdmin(page.request);

  // Create a Scrum project.
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Web Shop');
  await expect(page.getByLabel('Key', { exact: true })).toHaveValue('WS');
  await page.getByRole('button', { name: /^Scrum/ }).click();
  await page.getByRole('button', { name: 'Create project' }).click();

  // Lands on the backlog (first view of the Scrum template).
  await expect(page.getByRole('link', { name: 'Backlog' })).toBeVisible();
  const backlog = page.locator('section[data-group="none"]');
  await backlog.getByRole('button', { name: 'Add issue' }).click();
  for (const title of ['Checkout page', 'Payment provider', 'Order emails']) {
    await backlog.getByPlaceholder('Issue title').fill(title);
    await backlog.getByPlaceholder('Issue title').press('Enter');
    await expect(backlog.getByText(title)).toBeVisible();
  }
  await backlog.getByPlaceholder('Issue title').press('Escape');

  // Plan a sprint: create it and drag two issues into it.
  await page.getByRole('button', { name: 'Create sprint' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Create sprint' }).click();
  const sprintSection = page.locator('section[data-group]').filter({ hasText: 'Sprint 1' });
  await expect(sprintSection).toBeVisible();
  await drag(page, '[data-issue="WS-1"]', 'section[data-group]:has-text("Sprint 1") header');
  await expect(sprintSection.locator('[data-issue="WS-1"]')).toBeVisible();
  await drag(page, '[data-issue="WS-2"]', 'section[data-group]:has-text("Sprint 1") header');
  await expect(sprintSection.locator('[data-issue="WS-2"]')).toBeVisible();

  // Estimate an issue in the drawer and describe it.
  await page.locator('[data-issue="WS-1"]').click();
  const drawer = page.getByRole('dialog', { name: 'WS-1' });
  // Unset optional properties are added from the "+ Property" menu of the chips bar.
  await drawer.getByRole('button', { name: 'Add property' }).click();
  await page.getByRole('menuitem', { name: 'Estimate' }).click();
  await page.getByLabel('Estimate', { exact: true }).fill('5');
  await page.getByLabel('Estimate', { exact: true }).press('Enter');
  await expect(drawer.getByRole('button', { name: 'Estimate: 5' })).toBeVisible();
  await page.keyboard.press('Escape');
  await drawer.locator('.ProseMirror').first().click();
  await page.keyboard.type('Accept cards and wallets');
  await expect
    .poll(async () =>
      JSON.stringify((await (await page.request.get('/api/v1/issues/WS-1')).json()).document.content),
    )
    .toContain('Accept cards and wallets');
  await drawer.locator('.ProseMirror').last().click();
  await page.keyboard.type('Looks good');
  await drawer.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(drawer.locator('[data-comment]')).toContainText('Looks good');
  await drawer.getByRole('button', { name: 'History' }).click();
  await expect(drawer.getByText(/changed estimate: None → 5/)).toBeVisible();
  await drawer.getByTitle('Close').click();
  await expect(drawer).toBeHidden();

  // Start the sprint.
  await sprintSection.getByRole('button', { name: 'Start sprint' }).click();
  await page.getByRole('button', { name: 'Start sprint' }).last().click();
  await expect(sprintSection.getByText('Active', { exact: true })).toBeVisible();

  // Work on the sprint board: drag WS-1 to Done.
  await page.getByRole('link', { name: 'Board', exact: true }).click();
  const doneColumn = page.locator('section[data-group]').filter({ hasText: 'Done' });
  await expect(page.locator('[data-issue="WS-1"]')).toBeVisible();
  await drag(page, '[data-issue="WS-1"]', 'section[data-group]:has-text("Done") header');
  await expect(doneColumn.locator('[data-issue="WS-1"]')).toBeVisible();
  await page.reload();
  await expect(doneColumn.locator('[data-issue="WS-1"]')).toBeVisible();

  // Burndown shows 0 remaining points after the 5-pointer is done.
  await page.getByRole('link', { name: 'Backlog' }).click();
  await sprintSection.getByRole('link', { name: 'Burndown' }).click();
  await expect(page.getByRole('img', { name: 'Burndown' })).toBeVisible();

  // Complete the sprint, moving the open issue back to the backlog.
  await page.getByRole('link', { name: 'Backlog' }).click();
  await sprintSection.getByRole('button', { name: 'Complete sprint' }).click();
  await expect(page.getByText('1 open issue')).toBeVisible();
  await page.getByRole('button', { name: 'Complete sprint' }).last().click();
  await expect(page.locator('section[data-group]').filter({ hasText: 'Sprint 1' })).toHaveCount(0);
  await expect(page.locator('section[data-group="none"] [data-issue="WS-2"]')).toBeVisible();

  expect(errors).toEqual([]);
});

test('realtime: a second user sees new issues without reloading', async ({ page, browser }) => {
  await setupAdmin(page.request);
  const project = await page.request.post('/api/v1/projects', {
    data: { key: 'OPS', name: 'Ops', template: 'kanban' },
  });
  expect(project.ok()).toBe(true);

  await page.goto('/p/OPS');
  await expect(page.getByRole('link', { name: 'Board' })).toBeVisible();

  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await otherPage.goto('/login');
  await otherPage.getByLabel('Email').fill('alice@example.com');
  await otherPage.getByLabel('Password').fill('alice-password');
  await otherPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(otherPage.getByRole('heading', { name: 'My tasks' })).toBeVisible();
  await otherPage.goto('/p/OPS');
  await expect(otherPage.getByRole('link', { name: 'Board' })).toBeVisible();

  await page.keyboard.press('c');
  await page.getByLabel('Title').fill('Rotate TLS certificates');
  await page.getByRole('button', { name: 'Create', exact: true }).click();

  await expect(otherPage.getByText('Rotate TLS certificates')).toBeVisible();
  await other.close();
});

test('command palette finds issues by key', async ({ page }) => {
  await setupAdmin(page.request);
  await page.request.post('/api/v1/projects', { data: { key: 'OPS', name: 'Ops', template: 'kanban' } });
  await page.request.post('/api/v1/projects/OPS/issues', { data: { title: 'Upgrade database' } });
  await page.goto('/');
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder(/Search issues and projects/).fill('ops-1');
  await page.getByRole('option', { name: /Upgrade database/ }).click();
  await expect(page).toHaveURL(/\/issues\/OPS-1$/);
  await expect(page.getByLabel('Title')).toHaveValue('Upgrade database');
});

test('issue actions: status picker in drawer and assignee via card quick menu', async ({ page }) => {
  await setupAdmin(page.request);
  await page.request.post('/api/v1/projects', { data: { key: 'OPS', name: 'Ops', template: 'kanban' } });
  const task = (text: string) => ({
    type: 'taskItem',
    attrs: { checked: false },
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  });
  await page.request.post('/api/v1/projects/OPS/issues', {
    data: {
      title: 'Upgrade database',
      content: { type: 'doc', content: [{ type: 'taskList', content: [task('Backup'), task('Migrate')] }] },
    },
  });

  await page.goto('/p/OPS');
  await expect(page.locator('[data-issue="OPS-1"]')).toBeVisible();

  // Change status via the picker in the drawer.
  const doneId = (await (await page.request.get('/api/v1/projects/OPS')).json()).statuses.find(
    (s: { category: string }) => s.category === 'done',
  ).id;
  await page.locator('[data-issue="OPS-1"]').click();
  const drawer = page.getByRole('dialog', { name: 'OPS-1' });
  // The status chip in the inline properties bar.
  const properties = drawer.locator('[data-issue-properties]');
  await properties.getByRole('button', { name: 'Status: To Do' }).click();
  await page.getByRole('menuitem', { name: 'Done' }).click();
  await expect
    .poll(async () => (await (await page.request.get('/api/v1/issues/OPS-1')).json()).issue.statusId)
    .toBe(doneId);
  await expect(properties.getByRole('button', { name: 'Status: Done' })).toBeVisible();
  // The card moved to the Done column behind the drawer.
  await expect(
    page.locator('section[data-group]').filter({ hasText: 'Done' }).locator('[data-issue="OPS-1"]'),
  ).toBeVisible();

  // The properties panel (inspector) toggles the full property list and stays open across issues.
  const inspectorToggle = drawer.getByRole('button', { name: 'Properties panel' });
  await expect(inspectorToggle).toHaveAttribute('aria-pressed', 'false');
  await expect(drawer.locator('[data-inspector]')).toHaveCount(0);
  await inspectorToggle.click();
  await expect(inspectorToggle).toHaveAttribute('aria-pressed', 'true');
  const inspector = drawer.locator('[data-inspector]');
  await expect(inspector.getByText('Reporter')).toBeVisible();
  await expect(inspector.getByText('Watchers')).toBeVisible();
  await expect(inspector.getByRole('button', { name: 'Status: Done' })).toBeVisible();
  await page.reload();
  await expect(drawer.locator('[data-inspector]')).toBeVisible();
  await drawer.getByRole('button', { name: 'Properties panel' }).click();
  await expect(drawer.locator('[data-inspector]')).toHaveCount(0);

  // Checking a task in the description updates the card's checklist badge (collab save + realtime).
  const card = page.locator('[data-issue="OPS-1"]');
  await expect(card.locator('[data-checklist="0/2"]')).toBeVisible();
  await drawer.getByRole('checkbox', { name: 'Task item checkbox for Backup' }).check();
  await expect(card.locator('[data-checklist="1/2"]')).toBeVisible({ timeout: 15_000 });

  await drawer.getByTitle('Close').click();
  await expect(drawer).toBeHidden();

  // Change assignee via the board card's quick menu.
  const me = await (await page.request.get('/api/v1/auth/me')).json();
  await card.hover();
  await card.getByRole('button', { name: 'Quick actions' }).click();
  await page.getByRole('menuitem', { name: 'Alice Admin' }).click();
  await expect
    .poll(async () => (await (await page.request.get('/api/v1/issues/OPS-1')).json()).issue.assigneeId)
    .toBe(me.user.id);
});
