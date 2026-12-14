import type { Page } from '@playwright/test';
import { createProject, expect, inviteUser, setupAdmin, test } from './fixtures.ts';

const section = (page: Page, name: string) =>
  page
    .getByRole('heading', { name, exact: true })
    .locator('xpath=ancestor::div[contains(@class,"rounded-lg")][1]');

test('projects list and creation: kanban and scrum templates', async ({ page }) => {
  await setupAdmin(page.request);
  await page.goto('/projects');
  await expect(page.getByText('No projects yet. Create the first one.')).toBeVisible();

  await page.getByRole('button', { name: 'New project' }).click();
  let dialog = page.getByRole('dialog', { name: 'New project' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Kanban Product');
  await dialog.getByRole('textbox', { name: 'Key' }).fill('KAN');
  await dialog.getByRole('button', { name: /^Kanban/ }).click();
  await dialog.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\/p\/KAN/);
  await expect(page.getByRole('heading', { name: 'Kanban Product' })).toBeVisible();

  await page.goto('/projects');
  await page.getByRole('button', { name: 'New project' }).click();
  dialog = page.getByRole('dialog', { name: 'New project' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Scrum Product');
  await dialog.getByRole('textbox', { name: 'Key' }).fill('SCR');
  await dialog.getByRole('button', { name: /^Scrum/ }).click();
  await dialog.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\/p\/SCR/);
  await expect(page.getByRole('link', { name: 'Backlog' })).toBeVisible();

  await page.goto('/projects');
  await expect(page.getByRole('link', { name: /Kanban Product/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Scrum Product/ })).toBeVisible();
  const projects = (await (await page.request.get('/api/v1/projects')).json()).projects;
  expect(projects.map((p: { key: string }) => p.key).sort()).toEqual(['KAN', 'SCR']);
});

test('project settings: archive and permanently delete a project', async ({ page }) => {
  await setupAdmin(page.request);
  await createProject(page.request, 'DEL');

  await page.goto('/p/DEL/settings');
  await page.getByRole('button', { name: 'Archive project' }).click();
  await expect(page.getByRole('button', { name: 'Restore project' })).toBeVisible();

  await page.getByRole('button', { name: 'Delete project permanently' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete DEL permanently?' });
  await expect(dialog.getByText(/All issues, pages, attachments and history/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Delete project permanently' })).toBeDisabled();
  await dialog.getByLabel('Type DEL to confirm').fill('DEL');
  await dialog.getByRole('button', { name: 'Delete project permanently' }).click();

  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByRole('link', { name: /DEL Project/ })).toHaveCount(0);
  expect((await page.request.get('/api/v1/projects/DEL')).status()).toBe(404);
});

test('project settings: general, features, members, statuses, types, labels and fields', async ({ page }) => {
  await setupAdmin(page.request);
  const bob = await inviteUser(page.request, {
    email: 'bob@example.com',
    name: 'Bob Member',
    password: 'bob-password',
  });
  await page.request.post('/api/v1/projects', {
    data: { key: 'SET', name: 'Settings Project', template: 'scrum' },
  });

  await page.goto('/p/SET/settings');
  const general = section(page, 'General');
  await general.getByLabel('Name').fill('Renamed Settings Project');
  await general.getByLabel('Description').fill('Configured through the UI');
  await general.getByRole('button', { name: 'Save' }).click();
  await expect(general.getByText('Saved')).toBeVisible();
  await expect
    .poll(async () => (await (await page.request.get('/api/v1/projects/SET')).json()).project.name)
    .toBe('Renamed Settings Project');

  const features = section(page, 'Features');
  await features.getByLabel('Sprints').click();
  await expect
    .poll(
      async () => (await (await page.request.get('/api/v1/projects/SET')).json()).project.features.sprints,
    )
    .toBe(false);
  await page.goto('/p/SET');
  await expect(page.getByRole('link', { name: 'Backlog' })).toHaveCount(0);
  await page.goto('/p/SET/settings');
  await section(page, 'Features').getByLabel('Sprints').click();
  await expect
    .poll(
      async () => (await (await page.request.get('/api/v1/projects/SET')).json()).project.features.sprints,
    )
    .toBe(true);

  const members = section(page, 'Members');
  await members.getByLabel('Select a user').selectOption({ label: 'Bob Member (bob@example.com)' });
  await members.getByRole('button', { name: 'Add member' }).click();
  await expect(members.getByText('Bob Member')).toBeVisible();
  const bobRow = members
    .getByText('Bob Member')
    .locator('xpath=ancestor::div[contains(@class,"flex items-center")][1]');
  await bobRow.getByLabel('Project role').selectOption('viewer');
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/v1/projects/SET')).json()).members.find(
          (m: { userId: string; role: string }) => m.userId === bob.user.id && m.role === 'viewer',
        )?.role,
    )
    .toBe('viewer');
  await bobRow.getByTitle('Remove').click();
  await expect(bobRow).toHaveCount(0);

  const statuses = section(page, 'Statuses');
  await statuses.getByLabel('Name').last().fill('Triage');
  await statuses.getByLabel('Category').selectOption('todo');
  await statuses.getByRole('button', { name: 'Add' }).click();
  await expect(page.locator('input[value="Triage"]')).toBeVisible();
  const triageRow = page
    .locator('input[value="Triage"]')
    .locator('xpath=ancestor::div[contains(@class,"flex items-center")][1]');
  await triageRow.getByTitle('Move up').click();
  await expect
    .poll(async () => (await (await page.request.get('/api/v1/projects/SET')).json()).statuses.at(-1)?.name)
    .not.toBe('Triage');
  await page
    .locator('input[value="Triage"]')
    .locator('xpath=ancestor::div[contains(@class,"flex items-center")][1]')
    .getByTitle('Delete')
    .click();
  await expect(page.locator('input[value="Triage"]')).toHaveCount(0);

  const types = section(page, 'Issue types');
  await page.locator('input[value="Task"]').fill('Chore');
  await page.locator('input[value="Task"]').blur();
  await expect
    .poll(async () =>
      (await (await page.request.get('/api/v1/projects/SET')).json()).issueTypes.some(
        (type: { name: string }) => type.name === 'Chore',
      ),
    )
    .toBe(true);
  await types.getByLabel('Name').last().fill('spike');
  await types.getByLabel('Icon').selectOption('zap');
  await types.getByLabel('Level').selectOption('standard');
  await types.getByRole('button', { name: 'Add' }).click();
  await expect(page.locator('input[value="spike"]')).toBeVisible();

  const labels = section(page, 'Labels');
  await labels.getByLabel('Name').last().fill('release');
  await labels.getByRole('button', { name: 'Add' }).click();
  await expect(labels.getByText('release')).toBeVisible();
  await expect
    .poll(async () =>
      (await (await page.request.get('/api/v1/projects/SET')).json()).labels.some(
        (label: { name: string }) => label.name === 'release',
      ),
    )
    .toBe(true);

  const fields = section(page, 'Custom fields');
  await fields.getByLabel('Name').fill('Customer impact');
  await fields.getByLabel('Type').selectOption('select');
  await fields.getByLabel('Options (comma-separated)').fill('Low, High');
  await fields.getByRole('button', { name: 'Add' }).click();
  await expect(fields.getByText('Customer impact')).toBeVisible();
  const project = await (await page.request.get('/api/v1/projects/SET')).json();
  const customField = project.fields.find(
    (field: { name: string; type: string }) => field.name === 'Customer impact' && field.type === 'select',
  );
  expect(customField).toBeTruthy();

  await page.request.post('/api/v1/projects/SET/issues', { data: { title: 'Needs impact assessment' } });
  await page.goto('/p/SET');
  await page.locator('[data-issue="SET-1"]').click();
  const drawer = page.getByRole('dialog', { name: 'SET-1' });
  await drawer.getByRole('button', { name: 'Add property' }).click();
  await page.getByRole('menuitem', { name: 'Customer impact' }).click();
  await page.locator('select[aria-label="Customer impact"]').selectOption({ label: 'High' });
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/v1/issues/SET-1')).json()).issue.customValues[customField.id],
    )
    .toBe(customField.options[1].id);
  await expect(drawer.getByRole('button', { name: 'Customer impact: High' })).toBeVisible();
});

test('project settings: automation, webhooks and Jira CSV import', async ({ page }) => {
  await setupAdmin(page.request);
  await page.request.post('/api/v1/projects', {
    data: { key: 'OPS', name: 'Automation Ops', template: 'scrum' },
  });
  await page.request.post('/api/v1/projects/OPS/issues', { data: { title: 'Automate me' } });

  await page.goto('/p/OPS/settings');
  const automation = section(page, 'Automation');
  await automation.getByLabel('Name').fill('High priority when completed');
  await automation.getByLabel('Field').first().selectOption('statusId');
  await automation.getByLabel('Field').nth(1).selectOption('priority');
  await automation.getByLabel('Value').selectOption('high');
  await automation.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(automation.getByText('High priority when completed')).toBeVisible();

  await page.goto('/p/OPS');
  await page.locator('[data-issue="OPS-1"]').click();
  const drawer = page.getByRole('dialog', { name: 'OPS-1' });
  await drawer
    .locator('[data-issue-properties]')
    .getByRole('button', { name: /Status:/ })
    .click();
  await page.getByRole('menuitem', { name: 'Done' }).click();
  await expect
    .poll(async () => (await (await page.request.get('/api/v1/issues/OPS-1')).json()).issue.priority)
    .toBe('high');
  await expect(
    drawer.locator('[data-issue-properties]').getByRole('button', { name: /Priority: High/ }),
  ).toBeVisible();
  await drawer.getByTitle('Close').click();

  await page.goto('/p/OPS/settings');
  const webhooks = section(page, 'Webhooks');
  await webhooks.getByLabel('Endpoint URL').fill('https://example.com/spolix-hook');
  await webhooks.getByRole('button', { name: 'Add webhook' }).click();
  await expect(webhooks.locator('code')).toBeVisible();
  await expect(webhooks.getByText('https://example.com/spolix-hook')).toBeVisible();
  const hookId = (await (await page.request.get('/api/v1/projects/OPS/webhooks')).json()).webhooks[0].id;
  await webhooks
    .getByRole('button')
    .filter({ has: page.locator('svg') })
    .last()
    .click();
  await expect(webhooks.getByText('https://example.com/spolix-hook')).toHaveCount(0);
  expect((await page.request.delete(`/api/v1/projects/OPS/webhooks/${hookId}`)).status()).toBe(404);

  const importer = section(page, 'Import');
  const csv = 'Summary,Status,Issue Type,Assignee\nImported task,To Do,Task,Alice Admin\n';
  await importer
    .getByLabel('Choose file')
    .setInputFiles({ name: 'jira.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await importer.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(importer.getByText('Created 1, skipped 0')).toBeVisible();
  const imported = await page.request.get('/api/v1/issues/OPS-2');
  expect(imported.ok()).toBe(true);
  expect((await imported.json()).issue.title).toBe('Imported task');
});
