import { describe, expect, it } from 'vitest';
import { type Client, createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

async function seed(admin: Client, memberId: string) {
  const d = await createProject(admin, 'WEB');
  const status = (c: string) => d.statuses.find((s: { category: string }) => s.category === c).id;
  const label = await admin.ok('POST', '/projects/WEB/labels', { name: 'ui', color: '#123456' });
  const sprint = await admin.ok('POST', '/projects/WEB/sprints', {});
  const create = (body: object) => admin.ok('POST', '/projects/WEB/issues', body);
  const issues = {
    login: await create({
      title: 'Login page',
      assigneeId: memberId,
      labelIds: [label.id],
      sprintId: sprint.id,
    }),
    api: await create({ title: 'API rate limit', priority: 'high', statusId: status('in_progress') }),
    docs: await create({ title: 'Write docs', statusId: status('done') }),
  };
  return { d, label, sprint, issues };
}

const titles = (r: { issues: { title: string }[] }) => r.issues.map((i) => i.title).sort();

describe('view engine', () => {
  it('filters by status category, assignee @me, labels, priority and text', async () => {
    const { admin, member } = await setupTeam(app);
    const { label } = await seed(admin, member.id);
    const run = (c: Client, filter: object) => c.ok('POST', '/projects/WEB/views/run', { query: { filter } });

    expect(titles(await run(admin, { field: 'statusCategory', op: 'neq', value: 'done' }))).toEqual([
      'API rate limit',
      'Login page',
    ]);
    expect(titles(await run(member, { field: 'assignee', op: 'eq', value: '@me' }))).toEqual(['Login page']);
    expect(titles(await run(admin, { field: 'assignee', op: 'isEmpty' }))).toEqual([
      'API rate limit',
      'Write docs',
    ]);
    expect(titles(await run(admin, { field: 'assignee', op: 'neq', value: '@me' }))).toHaveLength(3);
    expect(titles(await run(admin, { field: 'label', op: 'in', value: [label.id] }))).toEqual(['Login page']);
    expect(titles(await run(admin, { field: 'label', op: 'isEmpty' }))).toEqual([
      'API rate limit',
      'Write docs',
    ]);
    expect(titles(await run(admin, { field: 'priority', op: 'in', value: ['high', 'urgent'] }))).toEqual([
      'API rate limit',
    ]);
    expect(titles(await run(admin, { field: 'text', op: 'contains', value: 'DOCS' }))).toEqual([
      'Write docs',
    ]);
    expect(titles(await run(admin, { field: 'text', op: 'contains', value: 'WEB-2' }))).toEqual([
      'API rate limit',
    ]);
    expect(titles(await run(admin, { field: 'completedAt', op: 'gt', value: '-1d' }))).toEqual([
      'Write docs',
    ]);
    expect(
      titles(
        await run(admin, {
          or: [
            { field: 'priority', op: 'eq', value: 'high' },
            {
              and: [
                { field: 'sprint', op: 'isNotEmpty' },
                { field: 'level', op: 'eq', value: 'standard' },
              ],
            },
          ],
        }),
      ),
    ).toEqual(['API rate limit', 'Login page']);
  });

  it('filters by estimate numerically and by relative dates', async () => {
    const { admin, member } = await setupTeam(app);
    await seed(admin, member.id);
    const day = 864e5;
    const iso = (offset: number) => new Date(Date.now() + offset * day).toISOString().slice(0, 10);
    await admin.ok('PATCH', '/issues/WEB-1', { estimate: 5 });
    await admin.ok('PATCH', '/issues/WEB-2', { estimate: 2, dueDate: iso(3) });
    await admin.ok('PATCH', '/issues/WEB-3', { dueDate: iso(-10) });
    const run = (filter: object) => admin.ok('POST', '/projects/WEB/views/run', { query: { filter } });

    expect(titles(await run({ field: 'estimate', op: 'eq', value: '5' }))).toEqual(['Login page']);
    expect(titles(await run({ field: 'estimate', op: 'neq', value: '5' }))).toEqual([
      'API rate limit',
      'Write docs',
    ]);
    expect(titles(await run({ field: 'estimate', op: 'lt', value: '3' }))).toEqual(['API rate limit']);
    expect(titles(await run({ field: 'estimate', op: 'gt', value: '3' }))).toEqual(['Login page']);
    expect(titles(await run({ field: 'estimate', op: 'isEmpty' }))).toEqual(['Write docs']);
    expect(titles(await run({ field: 'estimate', op: 'isNotEmpty' }))).toEqual([
      'API rate limit',
      'Login page',
    ]);
    const bad = await admin.call('POST', '/projects/WEB/views/run', {
      query: { filter: { field: 'estimate', op: 'eq', value: 'abc' } },
    });
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');

    // 0d = today; +Nd = N days ahead.
    expect(titles(await run({ field: 'dueDate', op: 'gt', value: '0d' }))).toEqual(['API rate limit']);
    expect(titles(await run({ field: 'dueDate', op: 'lt', value: '0d' }))).toEqual(['Write docs']);
    expect(titles(await run({ field: 'dueDate', op: 'lt', value: '+7d' }))).toEqual([
      'API rate limit',
      'Write docs',
    ]);
    expect(titles(await run({ field: 'dueDate', op: 'gt', value: '-14d' }))).toEqual([
      'API rate limit',
      'Write docs',
    ]);
    expect(titles(await run({ field: 'dueDate', op: 'lt', value: '-7d' }))).toEqual(['Write docs']);
  });

  it('resolves @active sprint and sprint state filters', async () => {
    const { admin, member } = await setupTeam(app);
    const { sprint } = await seed(admin, member.id);
    const run = (filter: object) => admin.ok('POST', '/projects/WEB/views/run', { query: { filter } });
    expect(titles(await run({ field: 'sprint', op: 'eq', value: '@active' }))).toEqual([]);
    await admin.ok('POST', `/projects/WEB/sprints/${sprint.id}/start`, {
      startDate: '2026-01-01',
      endDate: '2026-01-14',
    });
    expect(titles(await run({ field: 'sprint', op: 'eq', value: '@active' }))).toEqual(['Login page']);
    expect(titles(await run({ field: 'sprint', op: 'neq', value: '@active' }))).toEqual([
      'API rate limit',
      'Write docs',
    ]);
    expect(titles(await run({ field: 'sprintState', op: 'nin', value: ['active'] }))).toEqual([
      'API rate limit',
      'Write docs',
    ]);
  });

  it('rejects unknown fields, operators and malformed values', async () => {
    const { admin, member } = await setupTeam(app);
    await seed(admin, member.id);
    const run = (filter: object) => admin.call('POST', '/projects/WEB/views/run', { query: { filter } });
    for (const filter of [
      { field: 'password', op: 'eq', value: 'x' },
      { field: 'status', op: 'contains', value: 'x' },
      { field: 'status', op: 'eq', value: "'; drop table issues; --" },
      { field: 'priority', op: 'eq', value: 'critical' },
      { field: 'dueDate', op: 'lt', value: 'not-a-date' },
    ]) {
      const response = await run(filter);
      expect(response.status, JSON.stringify(filter)).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('groups by status (all columns) and by sprint (backlog last)', async () => {
    const { admin, member } = await setupTeam(app);
    const { d, sprint, issues } = await seed(admin, member.id);
    const byStatus = await admin.ok('POST', '/projects/WEB/views/run', { query: { groupBy: 'status' } });
    expect(byStatus.groups.map((g: { value: string }) => g.value)).toEqual(
      d.statuses.map((s: { id: string }) => s.id),
    );
    expect(byStatus.groups[2].issueIds).toEqual([]);

    const bySprint = await admin.ok('POST', '/projects/WEB/views/run', { query: { groupBy: 'sprint' } });
    expect(bySprint.groups.map((g: { key: string }) => g.key)).toEqual([sprint.id, 'none']);
    expect(bySprint.groups[0].issueIds).toEqual([issues.login.id]);
    expect(bySprint.groups[1].issueIds).toHaveLength(2);
  });

  it('groups by assignee, priority, type, parent and custom fields', async () => {
    const { admin, member } = await setupTeam(app);
    const { d, issues } = await seed(admin, member.id);
    const subtaskType = d.issueTypes.find((t: { level: string }) => t.level === 'subtask').id;
    const child = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Grouped child',
      typeId: subtaskType,
      parentId: issues.api.id,
    });

    const byAssignee = await admin.ok('POST', '/projects/WEB/views/run', { query: { groupBy: 'assignee' } });
    expect(byAssignee.groups.map((g: { value: string | null }) => g.value)).toEqual([member.id, null]);
    expect(byAssignee.groups[0].issueIds).toEqual([issues.login.id]);

    const byPriority = await admin.ok('POST', '/projects/WEB/views/run', { query: { groupBy: 'priority' } });
    const high = byPriority.groups.find((g: { value: string }) => g.value === 'high');
    const none = byPriority.groups.find((g: { value: string }) => g.value === 'none');
    expect(high.issueIds).toEqual([issues.api.id]);
    expect(none.issueIds).toHaveLength(3);

    await admin.ok('POST', '/projects/WEB/sprints', { name: 'Later' });
    const byType = await admin.ok('POST', '/projects/WEB/views/run', { query: { groupBy: 'type' } });
    expect(byType.groups.some((g: { issueIds: string[] }) => g.issueIds.includes(issues.api.id))).toBe(true);

    const bySprint = await admin.ok('POST', '/projects/WEB/views/run', { query: { groupBy: 'sprint' } });
    expect(bySprint.groups).toHaveLength(3);

    const byParent = await admin.ok('POST', '/projects/WEB/views/run', { query: { groupBy: 'parent' } });
    expect(byParent.groups[0].value).toBe(issues.api.id);
    expect(byParent.groups[0].issueIds).toEqual([child.id]);
    expect(byParent.groups.at(-1).value).toBeNull();

    const field = await admin.ok('POST', '/projects/WEB/fields', {
      name: 'Impact',
      type: 'select',
      options: [
        { id: 'low', name: 'Low' },
        { id: 'high', name: 'High' },
      ],
    });
    await admin.ok('PATCH', `/issues/${issues.login.key}`, {
      customValues: { [field.id]: field.options[1].id },
    });
    await admin.ok('PATCH', `/issues/${issues.api.key}`, {
      customValues: { [field.id]: field.options[0].id },
    });
    const byCustom = await admin.ok('POST', '/projects/WEB/views/run', {
      query: { groupBy: `cf:${field.id}` },
    });
    expect(byCustom.groups.map((g: { key: string }) => g.key)).toEqual([
      field.options[0].id,
      field.options[1].id,
      'none',
    ]);

    for (const groupBy of ['owner', `cf:${crypto.randomUUID()}`]) {
      const bad = await admin.call('POST', '/projects/WEB/views/run', { query: { groupBy } });
      expect(bad.status, groupBy).toBe(400);
      expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('system backlog view excludes subtasks and closed sprints', async () => {
    const { admin, member } = await setupTeam(app);
    const { d, issues } = await seed(admin, member.id);
    const subtaskType = d.issueTypes.find((t: { level: string }) => t.level === 'subtask').id;
    await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Sub',
      typeId: subtaskType,
      parentId: issues.api.id,
    });
    const { views } = await admin.ok('GET', '/projects/WEB/views');
    const backlog = views.find((v: { layout: string }) => v.layout === 'backlog');
    const result = await admin.ok('POST', '/projects/WEB/views/run', { query: backlog.query });
    expect(titles(result)).toEqual(['API rate limit', 'Login page', 'Write docs']);
  });

  it('saved views: shared and personal, system views are protected', async () => {
    const { admin, member } = await setupTeam(app);
    await seed(admin, member.id);
    const view = {
      name: 'High prio',
      layout: 'list',
      query: { filter: { field: 'priority', op: 'eq', value: 'high' } },
      display: { properties: [] },
    };
    const shared = await member.ok('POST', '/projects/WEB/views', view);
    const personal = await member.ok('POST', '/projects/WEB/views', {
      ...view,
      name: 'Mine',
      personal: true,
    });
    expect(personal.isPersonal).toBe(true);

    const adminViews = (await admin.ok('GET', '/projects/WEB/views')).views.map(
      (v: { name: string }) => v.name,
    );
    expect(adminViews).toContain('High prio');
    expect(adminViews).not.toContain('Mine');
    expect((await admin.call('PATCH', `/projects/WEB/views/${personal.id}`, { name: 'x' })).status).toBe(404);
    await admin.ok('PATCH', `/projects/WEB/views/${shared.id}`, { name: 'Urgent' });

    const system = (await member.ok('GET', '/projects/WEB/views')).views.find(
      (v: { isSystem: boolean }) => v.isSystem,
    );
    expect((await member.call('PATCH', `/projects/WEB/views/${system.id}`, { name: 'x' })).status).toBe(403);
    expect((await admin.call('DELETE', `/projects/WEB/views/${system.id}`)).status).toBe(403);
  });

  it('locks the layout of system views and backlog requires sprints', async () => {
    const { admin, member } = await setupTeam(app);
    await seed(admin, member.id);
    const { views } = await admin.ok('GET', '/projects/WEB/views');
    const system = views.find((v: { isSystem: boolean }) => v.isSystem);

    const locked = await admin.call('PATCH', `/projects/WEB/views/${system.id}`, {
      layout: 'calendar',
    });
    expect(locked.status).toBe(403);
    // Same-layout and non-layout updates still go through.
    await admin.ok('PATCH', `/projects/WEB/views/${system.id}`, { layout: system.layout });
    await admin.ok('PATCH', `/projects/WEB/views/${system.id}`, { name: 'Renamed system' });

    // A kanban project has no sprints feature: backlog layout is rejected there.
    await createProject(admin, 'KAN', 'kanban');
    const created = await admin.call('POST', '/projects/KAN/views', {
      name: 'B',
      layout: 'backlog',
      query: {},
      display: { properties: [] },
    });
    expect(created.body.error.code).toBe('FEATURE_DISABLED');
    const custom = await admin.ok('POST', '/projects/KAN/views', {
      name: 'Custom',
      layout: 'list',
      query: {},
      display: { properties: [] },
    });
    const patched = await admin.call('PATCH', `/projects/KAN/views/${custom.id}`, {
      layout: 'backlog',
    });
    expect(patched.body.error.code).toBe('FEATURE_DISABLED');
  });

  it('PATCH updates view fields and reorders tabs by position', async () => {
    const { admin, member } = await setupTeam(app);
    await seed(admin, member.id);
    const created = await admin.ok('POST', '/projects/WEB/views', {
      name: 'Custom',
      layout: 'list',
      query: {},
      display: { properties: [] },
    });
    const patched = await admin.ok('PATCH', `/projects/WEB/views/${created.id}`, {
      name: 'Renamed',
      display: { properties: ['status', 'dueDate'] },
    });
    expect(patched.name).toBe('Renamed');
    expect(patched.display.properties).toEqual(['status', 'dueDate']);

    const views = (await admin.ok('GET', '/projects/WEB/views')).views;
    const last = views[views.length - 1]!;
    const moved = await admin.ok('PATCH', `/projects/WEB/views/${last.id}`, { position: 0 });
    expect(moved.position).toBe(0);
    const after = (await admin.ok('GET', '/projects/WEB/views')).views;
    expect(after[0]!.id).toBe(last.id);
    expect(after.map((v: { position: number }) => v.position)).toEqual(
      after.map((_: unknown, i: number) => i),
    );

    // Members can edit shared views but cannot reorder them.
    expect((await member.call('PATCH', `/projects/WEB/views/${after[0].id}`, { position: 1 })).status).toBe(
      403,
    );

    // Personal views are numbered in a separate set: moving them leaves shared positions untouched.
    const personalOf = (name: string) => ({
      name,
      layout: 'list',
      query: {},
      display: { properties: [] },
      personal: true,
    });
    const p1 = await member.ok('POST', '/projects/WEB/views', personalOf('P1'));
    const p2 = await member.ok('POST', '/projects/WEB/views', personalOf('P2'));
    await member.ok('PATCH', `/projects/WEB/views/${p2.id}`, { position: 0 });
    const memberViews = (await member.ok('GET', '/projects/WEB/views')).views;
    const personal = memberViews.filter((v: { isPersonal: boolean }) => v.isPersonal);
    const shared = memberViews.filter((v: { isPersonal: boolean }) => !v.isPersonal);
    expect(personal.map((v: { id: string }) => v.id)).toEqual([p2.id, p1.id]);
    expect(personal.map((v: { position: number }) => v.position)).toEqual([0, 1]);
    expect(shared.map((v: { id: string }) => v.id)).toEqual(after.map((v: { id: string }) => v.id));
    expect(shared.map((v: { position: number }) => v.position)).toEqual(
      after.map((v: { position: number }) => v.position),
    );
  });
});
