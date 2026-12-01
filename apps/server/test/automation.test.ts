import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

describe('automation rules', () => {
  it('applies actions on issue.created and issue.updated with field trigger', async () => {
    const { admin, member } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    const done = d.statuses.find((s: { category: string }) => s.category === 'done')!;
    const label = await admin.ok('POST', '/projects/WEB/labels', { name: 'auto', color: '#123456' });

    await admin.ok('POST', '/projects/WEB/automation', {
      name: 'Triage',
      enabled: true,
      triggerEvent: 'issue.created',
      triggerField: null,
      actions: [
        { type: 'set', field: 'priority', value: 'high' },
        { type: 'add_label', labelId: label.id },
      ],
    });
    await admin.ok('POST', '/projects/WEB/automation', {
      name: 'On done',
      enabled: true,
      triggerEvent: 'issue.updated',
      triggerField: 'statusId',
      actions: [{ type: 'set', field: 'assigneeId', value: member.id }],
    });

    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Auto' });
    expect(issue.priority).toBe('high');
    expect(issue.labelIds).toContain(label.id);

    // statusId trigger fires only when status actually changes.
    await admin.ok('PATCH', `/issues/${issue.key}`, { title: 'Renamed' });
    const renamed = await admin.ok('GET', `/issues/${issue.key}`);
    expect(renamed.issue.assigneeId).toBeNull();

    await admin.ok('PATCH', `/issues/${issue.key}`, { statusId: done.id });
    const finished = await admin.ok('GET', `/issues/${issue.key}`);
    expect(finished.issue.assigneeId).toBe(member.id);
    expect(finished.issue.statusId).toBe(done.id);
  });

  it('respects enabled flag and CRUD', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const rule = await admin.ok('POST', '/projects/WEB/automation', {
      name: 'Off',
      enabled: false,
      triggerEvent: 'issue.created',
      triggerField: null,
      actions: [{ type: 'set', field: 'priority', value: 'urgent' }],
    });
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'X' });
    expect(issue.priority).toBe('none');

    await admin.ok('PATCH', `/projects/WEB/automation/${rule.id}`, { enabled: true });
    const issue2 = await admin.ok('POST', '/projects/WEB/issues', { title: 'Y' });
    expect(issue2.priority).toBe('urgent');

    const { rules } = await admin.ok('GET', '/projects/WEB/automation');
    expect(rules).toHaveLength(1);
    await admin.ok('DELETE', `/projects/WEB/automation/${rule.id}`);
    expect((await admin.ok('GET', '/projects/WEB/automation')).rules).toHaveLength(0);
  });
});
