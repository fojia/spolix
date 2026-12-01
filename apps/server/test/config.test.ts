import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

describe('project configuration', () => {
  it('creates, renames and reorders statuses', async () => {
    const { admin } = await setupTeam(app);
    const { statuses } = await createProject(admin, 'WEB', 'kanban');
    const created = await admin.ok('POST', '/projects/WEB/statuses', {
      name: 'Blocked',
      color: '#ff0000',
      category: 'in_progress',
    });
    expect(created.position).toBe(3);
    await admin.ok('PATCH', `/projects/WEB/statuses/${created.id}`, { name: 'On hold' });
    const ids = [created.id, ...statuses.map((s: { id: string }) => s.id)];
    await admin.ok('POST', '/projects/WEB/statuses/reorder', { ids });
    const after = await admin.ok('GET', '/projects/WEB');
    expect(after.statuses.map((s: { id: string }) => s.id)).toEqual(ids);
    expect(after.statuses[0].name).toBe('On hold');

    const partial = await admin.call('POST', '/projects/WEB/statuses/reorder', { ids: ids.slice(1) });
    expect(partial.status).toBe(400);
  });

  it('deleting a used status requires a target and moves issues there', async () => {
    const { admin } = await setupTeam(app);
    const { statuses } = await createProject(admin, 'WEB', 'kanban');
    const [todo, , done] = statuses;
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'A', statusId: todo.id });

    const denied = await admin.call('DELETE', `/projects/WEB/statuses/${todo.id}`);
    expect(denied.body).toEqual({ error: { code: 'IN_USE', details: { issues: 1 } } });
    await admin.ok('DELETE', `/projects/WEB/statuses/${todo.id}?moveTo=${done.id}`);

    const moved = await admin.ok('GET', `/issues/${issue.key}`);
    expect(moved.issue.statusId).toBe(done.id);
    expect(moved.issue.completedAt).not.toBeNull();
  });

  it('keeps at least one status and one type per level', async () => {
    const { admin } = await setupTeam(app);
    const { statuses, issueTypes } = await createProject(admin, 'WEB', 'kanban');
    await admin.ok('DELETE', `/projects/WEB/statuses/${statuses[0].id}`);
    await admin.ok('DELETE', `/projects/WEB/statuses/${statuses[1].id}`);
    expect((await admin.call('DELETE', `/projects/WEB/statuses/${statuses[2].id}`)).body.error.code).toBe(
      'LAST_ITEM',
    );
    const epic = issueTypes.find((t: { level: string }) => t.level === 'epic');
    expect((await admin.call('DELETE', `/projects/WEB/issue-types/${epic.id}`)).body.error.code).toBe(
      'LAST_ITEM',
    );
  });

  it('labels are unique per project (case-insensitive); members can create them', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    await member.ok('POST', '/projects/WEB/labels', { name: 'Frontend', color: '#00ff00' });
    const dup = await member.call('POST', '/projects/WEB/labels', { name: 'frontend', color: '#00ff00' });
    expect(dup.status).toBe(400);
    const { labels } = await admin.ok('GET', '/projects/WEB');
    expect(labels).toHaveLength(1);
    expect((await member.call('DELETE', `/projects/WEB/labels/${labels[0].id}`)).status).toBe(403);
  });
});
