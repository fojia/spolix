import { sql } from 'drizzle-orm';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL } from './env.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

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

  it('rejects fractional or out-of-range estimate actions', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const fractional = await admin.call('POST', '/projects/WEB/automation', {
      name: 'Bad estimate',
      enabled: true,
      triggerEvent: 'issue.created',
      triggerField: null,
      actions: [{ type: 'set', field: 'estimate', value: '0.5' }],
    });
    expect(fractional.status).toBe(400);
    expect(fractional.body.error.code).toBe('VALIDATION_ERROR');

    const rule = await admin.ok('POST', '/projects/WEB/automation', {
      name: 'Estimate',
      enabled: true,
      triggerEvent: 'issue.created',
      triggerField: null,
      actions: [{ type: 'set', field: 'estimate', value: '3' }],
    });
    const invalidPatch = await admin.call('PATCH', `/projects/WEB/automation/${rule.id}`, {
      actions: [{ type: 'set', field: 'estimate', value: '1001' }],
    });
    expect(invalidPatch.status).toBe(400);
    expect(invalidPatch.body.error.code).toBe('VALIDATION_ERROR');

    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Estimated' });
    expect(issue.estimate).toBe(3);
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

it('a broken rule does not block other rules or the user request', async () => {
  const { admin } = await setupTeam(app);
  await createProject(admin, 'WEB');
  const label = await admin.ok('POST', '/projects/WEB/labels', { name: 'doomed', color: '#123456' });

  await admin.ok('POST', '/projects/WEB/automation', {
    name: 'Broken',
    enabled: true,
    triggerEvent: 'issue.created',
    triggerField: null,
    actions: [{ type: 'add_label', labelId: label.id }],
  });
  await admin.ok('POST', '/projects/WEB/automation', {
    name: 'Healthy',
    enabled: true,
    triggerEvent: 'issue.created',
    triggerField: null,
    actions: [{ type: 'set', field: 'priority', value: 'high' }],
  });
  await admin.ok('DELETE', `/projects/WEB/labels/${label.id}`);

  const created = await admin.call('POST', '/projects/WEB/issues', { title: 'Survives' });
  expect(created.status).toBe(200);
  expect(created.body.priority).toBe('high');
  expect(created.body.labelIds).toEqual([]);

  // Same for the update trigger.
  await admin.ok('POST', '/projects/WEB/automation', {
    name: 'Broken update',
    enabled: true,
    triggerEvent: 'issue.updated',
    triggerField: 'priority',
    actions: [{ type: 'add_label', labelId: label.id }],
  });
  const updated = await admin.call('PATCH', `/issues/${created.body.key}`, { priority: 'low' });
  expect(updated.status).toBe(200);
  expect((await admin.ok('GET', `/issues/${created.body.key}`)).issue.labelIds).toEqual([]);
});

it('multiple rules on the same trigger accumulate their effects', async () => {
  const { admin } = await setupTeam(app);
  const d = await createProject(admin, 'WEB');
  const done = d.statuses.find((s: { category: string }) => s.category === 'done')!;
  const label = await admin.ok('POST', '/projects/WEB/labels', { name: 'kept', color: '#123456' });
  const mk = (name: string, triggerEvent: string, actions: object[], triggerField: string | null = null) =>
    admin.ok('POST', '/projects/WEB/automation', {
      name,
      enabled: true,
      triggerEvent,
      triggerField,
      actions,
    });

  await mk('Priority', 'issue.created', [{ type: 'set', field: 'priority', value: 'high' }]);
  await mk('Label', 'issue.created', [{ type: 'add_label', labelId: label.id }]);
  const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Both' });
  expect(issue.priority).toBe('high');
  expect(issue.labelIds).toContain(label.id);

  // Update-triggered pair: both effects present after a status change.
  await mk(
    'Update priority',
    'issue.updated',
    [{ type: 'set', field: 'priority', value: 'urgent' }],
    'statusId',
  );
  await mk('Update label', 'issue.updated', [{ type: 'add_label', labelId: label.id }], 'statusId');
  const other = await admin.ok('POST', '/projects/WEB/issues', { title: 'Update both' });
  await admin.ok('PATCH', `/issues/${other.key}`, { statusId: done.id });
  const after = await admin.ok('GET', `/issues/${other.key}`);
  expect(after.issue.priority).toBe('urgent');
  expect(after.issue.labelIds).toContain(label.id);
});

it('two add_label rules both apply', async () => {
  const { admin } = await setupTeam(app);
  await createProject(admin, 'WEB');
  const l1 = await admin.ok('POST', '/projects/WEB/labels', { name: 'one', color: '#123456' });
  const l2 = await admin.ok('POST', '/projects/WEB/labels', { name: 'two', color: '#654321' });
  for (const [name, label] of [
    ['L1', l1],
    ['L2', l2],
  ] as const) {
    await admin.ok('POST', '/projects/WEB/automation', {
      name,
      enabled: true,
      triggerEvent: 'issue.created',
      triggerField: null,
      actions: [{ type: 'add_label', labelId: label.id }],
    });
  }
  const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Two labels' });
  expect(issue.labelIds).toContain(l1.id);
  expect(issue.labelIds).toContain(l2.id);
});

it('records lastError for a broken rule while other rules still apply', async () => {
  const { admin } = await setupTeam(app);
  await createProject(admin, 'WEB');
  const label = await admin.ok('POST', '/projects/WEB/labels', { name: 'doomed', color: '#123456' });
  const broken = await admin.ok('POST', '/projects/WEB/automation', {
    name: 'Broken',
    enabled: true,
    triggerEvent: 'issue.created',
    triggerField: null,
    actions: [{ type: 'add_label', labelId: label.id }],
  });
  await admin.ok('POST', '/projects/WEB/automation', {
    name: 'Healthy',
    enabled: true,
    triggerEvent: 'issue.created',
    triggerField: null,
    actions: [{ type: 'set', field: 'priority', value: 'high' }],
  });
  await admin.ok('DELETE', `/projects/WEB/labels/${label.id}`);

  const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Trigger' });
  expect(issue.priority).toBe('high');

  const { rules } = await admin.ok('GET', '/projects/WEB/automation');
  const brokenAfter = rules.find((r: { id: string }) => r.id === broken.id);
  expect(brokenAfter.lastError).toBe('INVALID_REFERENCE');
  expect(brokenAfter.lastErrorAt).toBeTruthy();
  const healthyAfter = rules.find((r: { name: string }) => r.name === 'Healthy');
  expect(healthyAfter.lastError).toBeNull();

  // A PATCH clears the recorded failure.
  const patched = await admin.ok('PATCH', `/projects/WEB/automation/${broken.id}`, { name: 'Renamed' });
  expect(patched.lastError).toBeNull();
  expect(patched.lastErrorAt).toBeNull();
});

it('clears lastError on a later successful run', async () => {
  const { admin } = await setupTeam(app);
  const d = await createProject(admin, 'WEB');
  const label = await admin.ok('POST', '/projects/WEB/labels', { name: 'doomed', color: '#123456' });
  const rule = await admin.ok('POST', '/projects/WEB/automation', {
    name: 'Sometimes broken',
    enabled: true,
    triggerEvent: 'issue.created',
    triggerField: null,
    actions: [{ type: 'add_label', labelId: label.id }],
  });
  await admin.ok('DELETE', `/projects/WEB/labels/${label.id}`);
  await admin.ok('POST', '/projects/WEB/issues', { title: 'One' });
  let { rules } = await admin.ok('GET', '/projects/WEB/automation');
  expect(rules[0].lastError).toBe('INVALID_REFERENCE');

  // Recreate the label with the same name: the action cannot succeed since the id is gone.
  // Instead point the rule at a live label via PATCH (which clears), then verify a success keeps it clear.
  void d;
  void rule;
  const label2 = await admin.ok('POST', '/projects/WEB/labels', { name: 'live', color: '#123456' });
  await admin.ok('PATCH', `/projects/WEB/automation/${rule.id}`, {
    actions: [{ type: 'add_label', labelId: label2.id }],
  });
  const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Two' });
  expect(issue.labelIds).toContain(label2.id);
  ({ rules } = await admin.ok('GET', '/projects/WEB/automation'));
  expect(rules[0].lastError).toBeNull();
  expect(rules[0].lastErrorAt).toBeNull();
});

it('does not allow lastError to be set through the API', async () => {
  const { admin } = await setupTeam(app);
  await createProject(admin, 'WEB');
  // Input schemas omit both fields, so injected values are stripped by validation.
  const created = await admin.ok('POST', '/projects/WEB/automation', {
    name: 'Injected',
    enabled: true,
    triggerEvent: 'issue.created',
    triggerField: null,
    actions: [{ type: 'set', field: 'priority', value: 'high' }],
    lastError: 'INTERNAL_ERROR',
    lastErrorAt: new Date().toISOString(),
  });
  expect(created.lastError).toBeNull();
  expect(created.lastErrorAt).toBeNull();
  const patched = await admin.ok('PATCH', `/projects/WEB/automation/${created.id}`, {
    lastError: 'INTERNAL_ERROR',
  });
  expect(patched.lastError).toBeNull();
});

describe('automation rule ordering and diagnostics', () => {
  it('applies rules in creation order even after tuple-moving updates', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const first = await admin.ok('POST', '/projects/WEB/automation', {
      name: 'First',
      enabled: true,
      triggerEvent: 'issue.created',
      triggerField: null,
      actions: [{ type: 'set', field: 'priority', value: 'high' }],
    });
    await admin.ok('POST', '/projects/WEB/automation', {
      name: 'Second',
      enabled: true,
      triggerEvent: 'issue.created',
      triggerField: null,
      actions: [{ type: 'set', field: 'priority', value: 'low' }],
    });

    const before = await admin.ok('POST', '/projects/WEB/issues', { title: 'Ordering' });
    expect(before.priority).toBe('low');

    // Update the first rule's row directly (moves the tuple physically), then verify order stability.
    await db.execute(sql`update automation_rules set name = 'First renamed' where id = ${first.id}`);
    const after = await admin.ok('POST', '/projects/WEB/issues', { title: 'Ordering 2' });
    expect(after.priority).toBe('low');

    const { rules } = await admin.ok('GET', '/projects/WEB/automation');
    expect(rules.map((r: { name: string }) => r.name)).toEqual(['First renamed', 'Second']);
  });

  it('does not wait on a locked rule row when recording a failure', async () => {
    const { admin } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    const done = d.statuses.find((s: { category: string }) => s.category === 'done')!;
    const label = await admin.ok('POST', '/projects/WEB/labels', { name: 'doomed', color: '#123456' });
    const rule = await admin.ok('POST', '/projects/WEB/automation', {
      name: 'Broken',
      enabled: true,
      triggerEvent: 'issue.updated',
      triggerField: 'statusId',
      actions: [{ type: 'add_label', labelId: label.id }],
    });
    await admin.ok('DELETE', `/projects/WEB/labels/${label.id}`);
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Trigger' });

    const holder = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await holder.connect();
    await holder.query('begin');
    await holder.query('select id from automation_rules where id = $1 for update', [rule.id]);
    try {
      const update = admin.call('PATCH', `/issues/${issue.key}`, { statusId: done.id });
      const result = await Promise.race([
        update,
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 5000)),
      ]);
      expect(result).not.toBe('timeout');
      expect((result as { status: number }).status).toBe(200);
    } finally {
      await holder.query('rollback').catch(() => {});
      await holder.end().catch(() => {});
    }
  });

  it('a later successful run clears lastError without a PATCH', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const rule = await admin.ok('POST', '/projects/WEB/automation', {
      name: 'Valid',
      enabled: true,
      triggerEvent: 'issue.created',
      triggerField: null,
      actions: [{ type: 'set', field: 'priority', value: 'high' }],
    });
    await db.execute(
      sql`update automation_rules set last_error = 'INVALID_REFERENCE', last_error_at = now() where id = ${rule.id}`,
    );
    await admin.ok('POST', '/projects/WEB/issues', { title: 'Clears' });
    const { rules } = await admin.ok('GET', '/projects/WEB/automation');
    expect(rules[0].lastError).toBeNull();
    expect(rules[0].lastErrorAt).toBeNull();
  });
});
