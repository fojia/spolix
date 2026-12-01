import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

const titles = (r: { issues: { title: string }[] }) => r.issues.map((i) => i.title).sort();

describe('my issues', () => {
  it('returns per-scope sets, excluding done and inaccessible issues', async () => {
    const { admin, member } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    const doneStatus = d.statuses.find((s: { category: string }) => s.category === 'done').id;
    await createProject(admin, 'SEC', 'kanban');

    await admin.ok('POST', '/projects/WEB/issues', { title: 'Assigned open', assigneeId: member.id });
    await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Assigned done',
      assigneeId: member.id,
      statusId: doneStatus,
    });
    // Assigned to member, but in a project made private afterwards → excluded from every scope.
    await admin.ok('POST', '/projects/SEC/issues', { title: 'Secret assigned', assigneeId: member.id });
    await admin.ok('PATCH', '/projects/SEC', { visibility: 'private' });
    await member.ok('POST', '/projects/WEB/issues', { title: 'Reported by member' });
    const other = await admin.ok('POST', '/projects/WEB/issues', { title: 'Watched only' });

    // Default scope is assigned.
    const fallback = await member.ok('GET', '/me/issues');
    expect(titles(fallback)).toEqual(['Assigned open']);

    const assigned = await member.ok('GET', '/me/issues?scope=assigned');
    expect(titles(assigned)).toEqual(['Assigned open']);

    const reported = await member.ok('GET', '/me/issues?scope=reported');
    expect(titles(reported)).toEqual(['Reported by member']);

    // Reporters and assignees watch automatically; explicit opt-in adds the rest.
    const watched = await member.ok('GET', '/me/issues?scope=watching');
    expect(titles(watched)).toEqual(['Assigned open', 'Reported by member']);

    await member.ok('PUT', `/issues/${other.key}/watch`, { watched: true });
    expect(titles(await member.ok('GET', '/me/issues?scope=watching'))).toEqual([
      'Assigned open',
      'Reported by member',
      'Watched only',
    ]);

    // Unwatching removes the issue from the scope.
    await member.ok('PUT', `/issues/${other.key}/watch`, { watched: false });
    expect(titles(await member.ok('GET', '/me/issues?scope=watching'))).toEqual([
      'Assigned open',
      'Reported by member',
    ]);
  });
});
