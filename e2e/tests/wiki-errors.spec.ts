import { expect, setupAdmin, test } from './fixtures.ts';

test('wiki short links redirect to pages and invalid ids show not found', async ({ page }) => {
  await setupAdmin(page.request);
  await page.request.post('/api/v1/projects', { data: { key: 'WIK', name: 'Wiki', template: 'kanban' } });
  const response = await page.request.post('/api/v1/projects/WIK/pages', {
    data: { title: 'Redirect target' },
  });
  const wikiPage = await response.json();

  await page.goto(`/wiki/${wikiPage.id}`);
  await expect(page).toHaveURL(new RegExp(`/p/WIK/pages/${wikiPage.id}$`));
  await expect(page.getByLabel('Title')).toHaveValue('Redirect target');

  await page.goto('/wiki/00000000-0000-0000-0000-000000000000');
  await expect(page.getByText('Not found')).toBeVisible();
});

test('error states: forced API failure renders an error and OIDC button is hidden without configuration', async ({
  page,
  browser,
}) => {
  await setupAdmin(page.request);
  await page.request.post('/api/v1/projects', { data: { key: 'ERR', name: 'Errors', template: 'kanban' } });
  await page.request.post('/api/v1/projects/ERR/issues', { data: { title: 'Failure target' } });
  await page.route('**/api/v1/issues/ERR-1', async (route) => {
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'INTERNAL_ERROR' } }),
    });
  });
  await page.goto('/issues/ERR-1');
  await expect(page.getByText('Something went wrong')).toBeVisible();
  await page.unroute('**/api/v1/issues/ERR-1');

  const fresh = await browser.newContext();
  const loginPage = await fresh.newPage();
  await loginPage.goto('/login');
  await expect(loginPage.getByRole('button', { name: /sign in with/i })).toHaveCount(0);
  await expect(loginPage.getByLabel(/^Email$/)).toBeVisible();
  await fresh.close();
});
