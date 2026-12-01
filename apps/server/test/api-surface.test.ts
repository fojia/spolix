import { describe, expect, it } from 'vitest';
import { client, createProject, inviteAndAccept, setupTeam, setupWorkspace, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

const uuid = '00000000-0000-4000-8000-000000000000';

describe('previously uncovered API surface', () => {
  it('serves an OpenAPI document and answers the non-slash docs route', async () => {
    const json = await app.inject({ method: 'GET', url: '/api/docs/json' });
    expect(json.statusCode).toBe(200);
    const document = json.json();
    expect(document.openapi).toMatch(/^3\./);
    expect(document.paths['/api/v1/health']).toBeTruthy();
    expect(document.paths['/api/v1/projects']).toBeTruthy();
    expect(document.paths['/api/v1/issues/{issueKey}']).toBeTruthy();

    const docs = await app.inject({ method: 'GET', url: '/api/docs' });
    expect([200, 301, 302]).toContain(docs.statusCode);
  });

  it('creates and deletes issue links', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const a = await admin.ok('POST', '/projects/WEB/issues', { title: 'A' });
    const b = await admin.ok('POST', '/projects/WEB/issues', { title: 'B' });
    await admin.ok('POST', `/issues/${a.key}/links`, { type: 'relates', targetKey: b.key });
    let details = await admin.ok('GET', `/issues/${a.key}`);
    expect(details.links).toHaveLength(1);
    const linkId = details.links[0].id;

    await admin.ok('DELETE', `/issues/${a.key}/links/${linkId}`);
    details = await admin.ok('GET', `/issues/${a.key}`);
    expect(details.links).toHaveLength(0);

    const forbidden = await admin.call('POST', `/issues/${a.key}/links`, {
      type: 'relates',
      targetKey: a.key,
    });
    expect(forbidden.body.error.code).toBe('INVALID_REFERENCE');
  });

  it('updates and removes project members and rejects guest project admins', async () => {
    const { admin, member, guest } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await admin.ok('POST', '/projects/WEB/members', { userId: member.id, role: 'member' });
    await admin.ok('PATCH', `/projects/WEB/members/${member.id}`, { role: 'viewer' });
    let details = await admin.ok('GET', '/projects/WEB');
    expect(details.members.find((m: { userId: string }) => m.userId === member.id).role).toBe('viewer');

    const guestAdmin = await admin.call('PATCH', `/projects/WEB/members/${guest.id}`, { role: 'admin' });
    expect(guestAdmin.body.error.code).toBe('GUEST_ROLE_LIMIT');
    const missing = await admin.call('PATCH', `/projects/WEB/members/${uuid}`, { role: 'viewer' });
    expect(missing.body.error.code).toBe('NOT_FOUND');

    await admin.ok('DELETE', `/projects/WEB/members/${member.id}`);
    details = await admin.ok('GET', '/projects/WEB');
    expect(details.members.some((m: { userId: string }) => m.userId === member.id)).toBe(false);
  });

  it('updates sprints and validates their dates and state', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const sprint = await admin.ok('POST', '/projects/WEB/sprints', {});
    const renamed = await admin.ok('PATCH', `/projects/WEB/sprints/${sprint.id}`, {
      name: 'Iteration 1',
      goal: 'Ship',
      startDate: '2026-01-05',
      endDate: '2026-01-16',
    });
    expect(renamed.name).toBe('Iteration 1');
    expect(renamed.goal).toBe('Ship');

    const bad = await admin.call('PATCH', `/projects/WEB/sprints/${sprint.id}`, { endDate: '2026-01-01' });
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    await admin.ok('POST', `/projects/WEB/sprints/${sprint.id}/start`, {
      startDate: '2026-01-05',
      endDate: '2026-01-16',
    });
    await admin.ok('POST', `/projects/WEB/sprints/${sprint.id}/complete`, { moveOpenIssuesTo: 'backlog' });
    const closed = await admin.call('PATCH', `/projects/WEB/sprints/${sprint.id}`, { name: 'No' });
    expect(closed.body.error.code).toBe('SPRINT_INVALID_STATE');
  });

  it('creates, updates and reorders issue types while keeping levels immutable', async () => {
    const { admin, member } = await setupTeam(app);
    const project = await createProject(admin, 'WEB');
    const type = await admin.ok('POST', '/projects/WEB/issue-types', {
      name: 'Spike',
      icon: 'zap',
      color: '#aa00ff',
      level: 'standard',
    });
    expect(type.position).toBeGreaterThan(0);
    const updated = await admin.ok('PATCH', `/projects/WEB/issue-types/${type.id}`, {
      name: 'Research',
      color: '#00aaff',
      level: 'epic',
    });
    expect(updated.name).toBe('Research');
    expect(updated.color).toBe('#00aaff');
    expect(updated.level).toBe('standard');

    const ids = [type.id, ...project.issueTypes.map((t: { id: string }) => t.id)];
    await admin.ok('POST', '/projects/WEB/issue-types/reorder', { ids });
    const after = await admin.ok('GET', '/projects/WEB');
    expect(after.issueTypes.map((t: { id: string }) => t.id)).toEqual(ids);

    const forbidden = await member.call('PATCH', `/projects/WEB/issue-types/${type.id}`, { name: 'Nope' });
    expect(forbidden.status).toBe(403);
    const missing = await admin.call('PATCH', `/projects/WEB/issue-types/${uuid}`, { name: 'Nope' });
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });

  it('updates labels with project-manage permission', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const label = await member.ok('POST', '/projects/WEB/labels', { name: 'Frontend', color: '#00ff00' });
    const forbidden = await member.call('PATCH', `/projects/WEB/labels/${label.id}`, { name: 'Blocked' });
    expect(forbidden.status).toBe(403);
    const updated = await admin.ok('PATCH', `/projects/WEB/labels/${label.id}`, {
      name: 'Blocked',
      color: '#ff0000',
    });
    expect(updated).toMatchObject({ name: 'Blocked', color: '#ff0000' });
    const missing = await admin.call('PATCH', `/projects/WEB/labels/${uuid}`, { name: 'Nope' });
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });

  it('updates custom fields, keeps option ids stable and rejects in-use type changes', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const field = await admin.ok('POST', '/projects/WEB/fields', {
      name: 'Severity',
      type: 'select',
      options: [{ name: 'Low' }, { name: 'High' }],
    });
    const issue = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Bug',
      customValues: { [field.id]: field.options[0].id },
    });

    const renamed = await admin.ok('PATCH', `/projects/WEB/fields/${field.id}`, {
      name: 'Impact',
      options: [{ name: 'Low', color: '#00ff00' }, { name: 'Critical' }],
    });
    expect(renamed.name).toBe('Impact');
    expect(renamed.options[0].id).toBe(field.options[0].id);
    expect(renamed.options[0].color).toBe('#00ff00');

    const inUse = await admin.call('PATCH', `/projects/WEB/fields/${field.id}`, { type: 'text' });
    expect(inUse.body).toEqual({
      error: { code: 'VALIDATION_ERROR', details: { field: 'type', reason: 'in use' } },
    });
    const text = await admin.ok('POST', '/projects/WEB/fields', { name: 'Notes', type: 'text' });
    const changed = await admin.ok('PATCH', `/projects/WEB/fields/${text.id}`, { type: 'checkbox' });
    expect(changed.type).toBe('checkbox');
    expect((await admin.ok('GET', `/issues/${issue.key}`)).issue.key).toBe(issue.key);
  });

  it('deletes webhooks and reports a missing webhook', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const hook = await admin.ok('POST', '/projects/WEB/webhooks', {
      url: 'https://example.com/hook',
      events: ['issue.updated'],
    });
    await admin.ok('DELETE', `/projects/WEB/webhooks/${hook.id}`);
    const missing = await admin.call('DELETE', `/projects/WEB/webhooks/${hook.id}`);
    expect(missing.body.error.code).toBe('NOT_FOUND');
  });

  it('returns unread notification counts and updates them after marking read', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Watched' });
    await member.ok('PUT', `/issues/${issue.key}/watch`, { watched: true });
    expect((await member.ok('GET', '/notifications/unread-count')).count).toBe(0);
    await admin.ok('POST', `/issues/${issue.key}/comments`, {
      body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'update' }] }] },
    });
    expect((await member.ok('GET', '/notifications/unread-count')).count).toBe(1);
    const list = await member.ok('GET', '/notifications');
    const marked = await member.ok('POST', '/notifications/read', { ids: [list.notifications[0].id] });
    expect(marked.count).toBe(0);
    expect((await member.ok('GET', '/notifications/unread-count')).count).toBe(0);
  });

  it('covers common unauthenticated, forbidden, not-found and validation failures', async () => {
    const unauthenticated = await app.inject({ method: 'GET', url: '/api/v1/projects' });
    expect(unauthenticated.statusCode).toBe(401);

    const cookie = await setupWorkspace(app);
    const admin = client(app, cookie);
    const invalid = await admin.call('POST', '/projects', { key: '', name: '' });
    expect(invalid.status).toBe(400);
    const missing = await admin.call('GET', '/projects/NOPE');
    expect(missing.body.error.code).toBe('NOT_FOUND');

    const invited = await inviteAndAccept(app, cookie, {
      email: 'guest-negative@example.com',
      workspaceRole: 'guest',
    });
    const guest = client(app, invited.cookie);
    const forbidden = await guest.call('POST', '/projects', {
      key: 'GUE',
      name: 'Guest',
      template: 'kanban',
    });
    expect(forbidden.status).toBe(403);
  });
});
