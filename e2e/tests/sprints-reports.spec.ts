import { expect, setupAdmin, test } from './fixtures.ts';

test('sprints and reports: closed sprint report, burndown, velocity, CFD and fresh-project empty state', async ({
  page,
}) => {
  await setupAdmin(page.request);
  await page.request.post('/api/v1/projects', { data: { key: 'REP', name: 'Reports', template: 'scrum' } });
  const project = await (await page.request.get('/api/v1/projects/REP')).json();
  const done = project.statuses.find((s: { category: string }) => s.category === 'done');
  const sprintResponse = await page.request.post('/api/v1/projects/REP/sprints', {
    data: { name: 'Sprint 1' },
  });
  const sprint = await sprintResponse.json();
  const issueResponse = await page.request.post('/api/v1/projects/REP/issues', {
    data: { title: 'Completed reporting work', sprintId: sprint.id, estimate: 5 },
  });
  const issue = await issueResponse.json();
  await page.request.patch(`/api/v1/issues/${issue.key}`, { data: { statusId: done.id } });
  const now = Date.now();
  const iso = (offset: number) => new Date(now + offset * 86_400_000).toISOString().slice(0, 10);
  await page.request.post(`/api/v1/projects/REP/sprints/${sprint.id}/start`, {
    data: { startDate: iso(-7), endDate: iso(0) },
  });
  await page.request.post(`/api/v1/projects/REP/sprints/${sprint.id}/complete`, {
    data: { moveOpenIssuesTo: 'backlog' },
  });

  await page.goto('/p/REP/sprints');
  await expect(page.getByRole('heading', { name: 'Closed sprints' })).toBeVisible();
  await expect(page.getByText('Completed: 1/1')).toBeVisible();
  await page.getByRole('link', { name: /Sprint 1/ }).click();
  await expect(page.getByRole('heading', { name: 'Sprint 1' })).toBeVisible();
  await expect(page.getByText('Completed reporting work')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Burndown' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Sprint report' })).toBeVisible();
  await expect(page.getByText('Committed')).toBeVisible();
  await expect(page.getByText('5 points').first()).toBeVisible();

  await page.goto('/p/REP/reports');
  await expect(page.getByRole('img', { name: 'Velocity' })).toBeVisible();
  await expect(page.getByText('Avg. points per sprint:')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Cumulative flow' })).toBeVisible();
  await expect(page.locator('svg[aria-label="Cumulative flow"] path').first()).toBeAttached();

  await page.request.post('/api/v1/projects', {
    data: { key: 'EMP', name: 'Empty Reports', template: 'scrum' },
  });
  await page.goto('/p/EMP/reports');
  await expect(page.getByText('No closed sprints yet')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Cumulative flow' })).toBeVisible();
});
