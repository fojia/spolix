import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

describe('projects', () => {
  it('creates a scrum project with defaults and the creator as admin', async () => {
    const { admin } = await setupTeam(app);
    const details = await createProject(admin, 'web');
    expect(details.project).toMatchObject({
      key: 'WEB',
      visibility: 'workspace',
      features: { sprints: true, estimates: true, epics: true },
      myRole: 'admin',
    });
    expect(details.statuses.map((s: { category: string }) => s.category)).toEqual([
      'todo',
      'in_progress',
      'in_progress',
      'done',
    ]);
    expect(details.statuses[0].name).toBe('To Do');
    // Spolix palette and neutral, monochrome issue types.
    expect(details.statuses.map((s: { color: string }) => s.color)).toEqual([
      '#78716c',
      '#d97706',
      '#8b5cf6',
      '#16a34a',
    ]);
    expect(
      details.issueTypes.map((t: { name: string; icon: string; color: string }) => [t.name, t.icon, t.color]),
    ).toEqual([
      ['Task', 'square', '#78716c'],
      ['Story', 'bookmark', '#78716c'],
      ['Bug', 'bug', '#78716c'],
      ['Epic', 'layers', '#78716c'],
      ['Subtask', 'corner-down-right', '#78716c'],
    ]);
    expect(details.issueTypes.map((t: { level: string }) => t.level).sort()).toEqual([
      'epic',
      'standard',
      'standard',
      'standard',
      'subtask',
    ]);
    expect(details.members).toEqual([{ userId: admin.id, role: 'admin' }]);
    const { views } = await admin.ok('GET', '/projects/WEB/views');
    expect(views.map((v: { name: string }) => v.name)).toEqual(['Backlog', 'Board', 'All issues']);
    // Scrum board is scoped to the active sprint.
    const board = views.find((v: { name: string }) => v.name === 'Board');
    expect(JSON.stringify(board.query)).toContain('@active');
  });

  it('kanban project has no sprint views until sprints are enabled', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'OPS', 'kanban');
    const before = await admin.ok('GET', '/projects/OPS/views');
    expect(before.views.map((v: { name: string }) => v.name)).toEqual(['Board', 'All issues']);
    expect(JSON.stringify(before.views[0]!.query)).not.toContain('@active');

    await admin.ok('PATCH', '/projects/OPS', { features: { sprints: true } });
    const after = await admin.ok('GET', '/projects/OPS/views');
    expect(after.views.map((v: { name: string }) => v.name)).toEqual(['Backlog', 'Board', 'All issues']);
    // The untouched default board re-scopes to the active sprint.
    const board = after.views.find((v: { name: string }) => v.name === 'Board');
    expect(JSON.stringify(board.query)).toContain('@active');
  });

  it('uses the workspace language for default names', async () => {
    const { admin } = await setupTeam(app);
    await admin.ok('PATCH', '/workspace', { defaultLocale: 'ru' });
    const details = await createProject(admin, 'RU', 'kanban');
    expect(details.statuses.map((s: { name: string }) => s.name)).toEqual([
      'К выполнению',
      'В работе',
      'Готово',
    ]);
    expect(details.issueTypes.map((t: { name: string }) => t.name)).toEqual(
      expect.arrayContaining(['Баг', 'Стори']),
    );
  });

  it('rejects duplicate and invalid keys', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const dup = await admin.call('POST', '/projects', { key: 'web', name: 'x', template: 'kanban' });
    expect(dup.body).toEqual({ error: { code: 'PROJECT_KEY_TAKEN' } });
    const bad = await admin.call('POST', '/projects', { key: '1AB', name: 'x', template: 'kanban' });
    expect(bad.status).toBe(400);
  });
});

describe('project access', () => {
  it('members see workspace projects, private ones only when added; admins see all', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'PUB');
    await createProject(admin, 'SEC', 'kanban', { visibility: 'private' });

    const list = await member.ok('GET', '/projects');
    expect(list.projects.map((p: { key: string }) => p.key)).toEqual(['PUB']);
    expect(list.projects[0].myRole).toBe('member');
    expect((await member.call('GET', '/projects/SEC')).status).toBe(404);

    await admin.ok('POST', '/projects/SEC/members', { userId: member.id, role: 'viewer' });
    const sec = await member.ok('GET', '/projects/SEC');
    expect(sec.project.myRole).toBe('viewer');
    const write = await member.call('POST', '/projects/SEC/issues', { title: 'x' });
    expect(write.body).toEqual({ error: { code: 'FORBIDDEN' } });
  });

  it('guests only see projects they were added to, never as admin', async () => {
    const { admin, guest } = await setupTeam(app);
    await createProject(admin, 'PUB');
    await createProject(admin, 'CLI');
    expect((await guest.ok('GET', '/projects')).projects).toEqual([]);
    expect((await guest.call('GET', '/projects/PUB')).status).toBe(404);

    const asAdmin = await admin.call('POST', '/projects/CLI/members', { userId: guest.id, role: 'admin' });
    expect(asAdmin.body).toEqual({ error: { code: 'GUEST_ROLE_LIMIT' } });
    await admin.ok('POST', '/projects/CLI/members', { userId: guest.id, role: 'member' });

    const list = await guest.ok('GET', '/projects');
    expect(list.projects.map((p: { key: string }) => p.key)).toEqual(['CLI']);
    const issue = await guest.ok('POST', '/projects/CLI/issues', { title: 'From client' });
    expect(issue.key).toBe('CLI-1');
    expect((await guest.call('PATCH', '/projects/CLI', { name: 'x' })).status).toBe(403);
  });

  it('guests only see project participants as people', async () => {
    const { admin, member, guest } = await setupTeam(app);
    await createProject(admin, 'CLI');
    await admin.ok('POST', '/projects/CLI/members', { userId: guest.id, role: 'member' });
    const people = (await guest.ok('GET', '/projects/CLI')).people.map((p: { email: string }) => p.email);
    // Workspace-visible project: all non-guest users have access, plus the invited guest.
    expect(people.sort()).toEqual(['admin@example.com', 'guest@example.com', 'member@example.com']);

    await admin.ok('PATCH', '/projects/CLI', { visibility: 'private' });
    const privatePeople = (await guest.ok('GET', '/projects/CLI')).people.map(
      (p: { email: string }) => p.email,
    );
    expect(privatePeople.sort()).toEqual(['admin@example.com', 'guest@example.com']);
    expect(privatePeople).not.toContain(member.id);
  });

  it('only project admins change settings', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'PUB');
    expect((await member.call('PATCH', '/projects/PUB', { name: 'Renamed' })).status).toBe(403);
    await admin.ok('POST', '/projects/PUB/members', { userId: member.id, role: 'admin' });
    expect((await member.ok('PATCH', '/projects/PUB', { name: 'Renamed' })).name).toBe('Renamed');
  });
});
