import { expect, setupAdmin, test } from './fixtures.ts';

test('inserts an inline image into an issue description and keeps it after reload', async ({ page }) => {
  await setupAdmin(page.request);
  const project = await page.request.post('/api/v1/projects', {
    data: { key: 'IMG', name: 'Images', template: 'kanban' },
  });
  expect(project.ok()).toBe(true);
  const issueResponse = await page.request.post('/api/v1/projects/IMG/issues', {
    data: { title: 'Document the webhook flow' },
  });
  expect(issueResponse.ok()).toBe(true);
  const issue = await issueResponse.json();

  await page.goto(`/issues/${issue.key}`);
  await expect(page.getByLabel('Title')).toHaveValue('Document the webhook flow');

  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Insert image' }).first().click();
  await (
    await chooser
  ).setFiles({
    name: 'webhook-flow.png',
    mimeType: 'image/png',
    buffer: Buffer.from('89504e470d0a1a0a', 'hex'),
  });

  const image = page.locator('.ProseMirror img.editor-image').first();
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute('src', /\/api\/v1\/attachments\/[0-9a-f-]{36}/);

  // Collaborative editing synchronizes the insertion over its websocket; give the
  // provider a moment before verifying persistence with a fresh page load.
  await page.waitForTimeout(1000);
  await page.reload();
  const persisted = page.locator('.ProseMirror img.editor-image').first();
  await expect(persisted).toBeVisible();
  await expect(persisted).toHaveAttribute('src', /\/api\/v1\/attachments\/[0-9a-f-]{36}/);
});
