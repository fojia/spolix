import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

describe('sprints', () => {
  it('names sprints, allows only one active sprint', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const s1 = await admin.ok('POST', '/projects/WEB/sprints', {});
    const s2 = await admin.ok('POST', '/projects/WEB/sprints', { goal: 'Ship it' });
    expect([s1.name, s2.name]).toEqual(['Sprint 1', 'Sprint 2']);

    const dates = { startDate: '2026-01-05', endDate: '2026-01-16' };
    expect((await admin.ok('POST', `/projects/WEB/sprints/${s1.id}/start`, dates)).state).toBe('active');
    const second = await admin.call('POST', `/projects/WEB/sprints/${s2.id}/start`, dates);
    expect(second.body).toEqual({ error: { code: 'SPRINT_ALREADY_ACTIVE' } });
    const again = await admin.call('POST', `/projects/WEB/sprints/${s1.id}/start`, dates);
    expect(again.body.error.code).toBe('SPRINT_INVALID_STATE');
    const badDates = await admin.call('POST', `/projects/WEB/sprints/${s2.id}/start`, {
      startDate: '2026-02-10',
      endDate: '2026-02-01',
    });
    expect(badDates.status).toBe(400);
  });

  it('is unavailable when sprints are disabled', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'OPS', 'kanban');
    expect((await admin.call('POST', '/projects/OPS/sprints', {})).body.error.code).toBe('FEATURE_DISABLED');
    const issue = await admin.call('POST', '/projects/OPS/issues', {
      title: 'x',
      sprintId: '00000000-0000-4000-8000-000000000000',
    });
    expect(issue.body.error.code).toBe('FEATURE_DISABLED');
  });

  it('subtasks follow their parent sprint; epics stay out of sprints', async () => {
    const { admin } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    const type = (l: string) => d.issueTypes.find((t: { level: string }) => t.level === l).id;
    const sprint = await admin.ok('POST', '/projects/WEB/sprints', {});
    const story = await admin.ok('POST', '/projects/WEB/issues', { title: 'Story' });
    const sub = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Sub',
      typeId: type('subtask'),
      parentId: story.id,
    });
    await admin.ok('PATCH', `/issues/${story.key}`, { sprintId: sprint.id });
    expect((await admin.ok('GET', `/issues/${sub.key}`)).issue.sprintId).toBe(sprint.id);
    const epic = await admin.call('POST', '/projects/WEB/issues', {
      title: 'Epic',
      typeId: type('epic'),
      sprintId: sprint.id,
    });
    expect(epic.body.error.code).toBe('INVALID_HIERARCHY');
  });

  it('completes a sprint: moves open issues, keeps done ones, writes a report', async () => {
    const { admin } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    const done = d.statuses.find((s: { category: string }) => s.category === 'done').id;
    const s1 = await admin.ok('POST', '/projects/WEB/sprints', {});
    const s2 = await admin.ok('POST', '/projects/WEB/sprints', {});
    const a = await admin.ok('POST', '/projects/WEB/issues', { title: 'A', sprintId: s1.id, estimate: 5 });
    const b = await admin.ok('POST', '/projects/WEB/issues', { title: 'B', sprintId: s1.id, estimate: 3 });
    await admin.ok('POST', `/projects/WEB/sprints/${s1.id}/start`, {
      startDate: '2026-01-05',
      endDate: '2026-01-16',
    });
    const c = await admin.ok('POST', '/projects/WEB/issues', { title: 'C', sprintId: s1.id, estimate: 2 });
    await admin.ok('PATCH', `/issues/${a.key}`, { statusId: done });

    const closed = await admin.ok('POST', `/projects/WEB/sprints/${s1.id}/complete`, {
      moveOpenIssuesTo: s2.id,
    });
    expect(closed.state).toBe('closed');
    expect(closed.report).toEqual({
      committed: { count: 2, points: 8 },
      completed: { count: 1, points: 5 },
      added: { count: 1, points: 2 },
      removed: { count: 0, points: 0 },
      moved: { count: 2, points: 5 },
    });
    expect((await admin.ok('GET', `/issues/${a.key}`)).issue.sprintId).toBe(s1.id);
    expect((await admin.ok('GET', `/issues/${b.key}`)).issue.sprintId).toBe(s2.id);
    expect((await admin.ok('GET', `/issues/${c.key}`)).issue.sprintId).toBe(s2.id);

    const details = await admin.ok('GET', '/projects/WEB');
    expect(details.sprints.map((s: { id: string }) => s.id)).toEqual([s2.id]);
    const closedList = await admin.ok('GET', '/projects/WEB/sprints?state=closed');
    expect(closedList.sprints.map((s: { id: string }) => s.id)).toEqual([s1.id]);

    const moveToClosed = await admin.call('PATCH', `/issues/${b.key}`, { sprintId: s1.id });
    expect(moveToClosed.body.error.code).toBe('SPRINT_INVALID_STATE');
  });

  it('burndown reflects work done during the sprint (moves at completion excluded)', async () => {
    const { admin } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    const done = d.statuses.find((s: { category: string }) => s.category === 'done').id;
    const sprint = await admin.ok('POST', '/projects/WEB/sprints', {});
    const a = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'A',
      sprintId: sprint.id,
      estimate: 5,
    });
    await admin.ok('POST', '/projects/WEB/issues', { title: 'B', sprintId: sprint.id, estimate: 3 });
    const today = new Date().toISOString().slice(0, 10);
    const end = new Date(Date.now() + 9 * 864e5).toISOString().slice(0, 10);
    await admin.ok('POST', `/projects/WEB/sprints/${sprint.id}/start`, { startDate: today, endDate: end });
    await admin.ok('PATCH', `/issues/${a.key}`, { statusId: done });

    const active = await admin.ok('GET', `/projects/WEB/sprints/${sprint.id}/burndown`);
    expect(active.unit).toBe('points');
    expect(active.ideal).toHaveLength(10);
    expect(active.ideal[0]).toEqual({ date: today, remaining: 8 });
    expect(active.actual).toEqual([{ date: today, remaining: 3 }]);

    await admin.ok('POST', `/projects/WEB/sprints/${sprint.id}/complete`, { moveOpenIssuesTo: 'backlog' });
    const closed = await admin.ok('GET', `/projects/WEB/sprints/${sprint.id}/burndown`);
    expect(closed.actual).toEqual([{ date: today, remaining: 3 }]);
  });

  it('deletes planned sprints only, returning issues to the backlog', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const sprint = await admin.ok('POST', '/projects/WEB/sprints', {});
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'A', sprintId: sprint.id });
    await member.ok('DELETE', `/projects/WEB/sprints/${sprint.id}`);
    expect((await admin.ok('GET', `/issues/${issue.key}`)).issue.sprintId).toBeNull();
  });
});
