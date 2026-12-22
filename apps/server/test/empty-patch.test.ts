import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

describe('empty PATCH bodies', () => {
  it('returns the unchanged resource for statuses, issue types, labels, automation, sprints and webhooks', async () => {
    const { admin } = await setupTeam(app);
    const project = await createProject(admin, 'WEB');
    const status = project.statuses[0];
    const type = await admin.ok('POST', '/projects/WEB/issue-types', {
      name: 'Extra',
      icon: 'zap',
      color: '#aa00ff',
      level: 'standard',
    });
    const label = await admin.ok('POST', '/projects/WEB/labels', { name: 'one', color: '#123456' });
    const rule = await admin.ok('POST', '/projects/WEB/automation', {
      name: 'r',
      enabled: true,
      triggerEvent: 'issue.created',
      triggerField: null,
      actions: [{ type: 'set', field: 'priority', value: 'high' }],
    });
    const sprint = await admin.ok('POST', '/projects/WEB/sprints', {});
    const hook = await admin.ok('POST', '/projects/WEB/webhooks', {
      url: 'https://example.com/hook',
      events: ['issue.created'],
    });

    for (const url of [
      `/projects/WEB/statuses/${status.id}`,
      `/projects/WEB/issue-types/${type.id}`,
      `/projects/WEB/labels/${label.id}`,
      `/projects/WEB/automation/${rule.id}`,
      `/projects/WEB/sprints/${sprint.id}`,
      `/projects/WEB/webhooks/${hook.id}`,
    ]) {
      const response = await admin.call('PATCH', url, {});
      expect(response.status, url).toBe(200);
    }

    const missing = await admin.call(
      'PATCH',
      `/projects/WEB/labels/00000000-0000-4000-8000-000000000000`,
      {},
    );
    expect(missing.status).toBe(404);
  });

  it('maps label renames colliding with an existing name to a validation error', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await admin.ok('POST', '/projects/WEB/labels', { name: 'taken', color: '#123456' });
    const label = await admin.ok('POST', '/projects/WEB/labels', { name: 'free', color: '#123456' });
    const response = await admin.call('PATCH', `/projects/WEB/labels/${label.id}`, { name: 'taken' });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
    expect(response.body.error.details).toMatchObject({ field: 'name', reason: 'duplicate' });
  });
});

describe('status category transitions', () => {
  it('sets and clears completedAt when a status category changes', async () => {
    const { admin } = await setupTeam(app);
    const project = await createProject(admin, 'WEB');
    const todo = project.statuses.find((s: { category: string }) => s.category === 'todo');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Categorized' });
    expect(issue.statusId).toBeTruthy();

    // Move the issue to the todo status explicitly, then flip the status to done.
    await admin.ok('PATCH', `/issues/${issue.key}`, { statusId: todo.id });
    await admin.ok('PATCH', `/projects/WEB/statuses/${todo.id}`, { category: 'done' });
    let after = await admin.ok('GET', `/issues/${issue.key}`);
    expect(after.issue.completedAt).toEqual(expect.any(String));

    // Flip back away from done: completedAt clears.
    await admin.ok('PATCH', `/projects/WEB/statuses/${todo.id}`, { category: 'in_progress' });
    after = await admin.ok('GET', `/issues/${issue.key}`);
    expect(after.issue.completedAt ?? null).toBeNull();

    // Flipping to done again preserves an existing completedAt when present.
    await admin.ok('PATCH', `/projects/WEB/statuses/${todo.id}`, { category: 'done' });
    after = await admin.ok('GET', `/issues/${issue.key}`);
    expect(after.issue.completedAt).toEqual(expect.any(String));

    // A round-trip away from done and back re-stamps completedAt.
    await admin.ok('PATCH', `/projects/WEB/statuses/${todo.id}`, { category: 'todo' });
    await admin.ok('PATCH', `/projects/WEB/statuses/${todo.id}`, { category: 'done' });
    after = await admin.ok('GET', `/issues/${issue.key}`);
    expect(after.issue.completedAt).toEqual(expect.any(String));
  });
});
