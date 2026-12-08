import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

type Details = Awaited<ReturnType<typeof createProject>>;
const typeOf = (d: Details, level: string) =>
  d.issueTypes.find((t: { level: string }) => t.level === level).id;
const statusOf = (d: Details, category: string) =>
  d.statuses.find((s: { category: string }) => s.category === category).id;

describe('issues', () => {
  it('creates issues with sequential keys and defaults, also concurrently', async () => {
    const { admin } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    const first = await admin.ok('POST', '/projects/WEB/issues', { title: 'First' });
    expect(first).toMatchObject({
      key: 'WEB-1',
      statusId: statusOf(d, 'todo'),
      typeId: typeOf(d, 'standard'),
      priority: 'none',
      reporterId: admin.id,
      sprintId: null,
    });
    const many = await Promise.all(
      Array.from({ length: 8 }, (_, i) => admin.ok('POST', '/projects/WEB/issues', { title: `Issue ${i}` })),
    );
    expect(many.map((i) => i.number).sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
    expect(new Set(many.map((i) => i.rank)).size).toBe(8);
  });

  it('enforces the hierarchy: epic → standard → subtask', async () => {
    const { admin } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    const epic = await admin.ok('POST', '/projects/WEB/issues', { title: 'Epic', typeId: typeOf(d, 'epic') });
    const story = await admin.ok('POST', '/projects/WEB/issues', { title: 'Story', parentId: epic.id });
    const sub = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Sub',
      typeId: typeOf(d, 'subtask'),
      parentId: story.id,
    });
    expect(sub.parentId).toBe(story.id);

    const orphan = await admin.call('POST', '/projects/WEB/issues', {
      title: 'x',
      typeId: typeOf(d, 'subtask'),
    });
    expect(orphan.body.error.code).toBe('INVALID_HIERARCHY');
    const subUnderEpic = await admin.call('POST', '/projects/WEB/issues', {
      title: 'x',
      typeId: typeOf(d, 'subtask'),
      parentId: epic.id,
    });
    expect(subUnderEpic.body.error.code).toBe('INVALID_HIERARCHY');
    const epicWithParent = await admin.call('PATCH', `/issues/${epic.key}`, { parentId: story.id });
    expect(epicWithParent.body.error.code).toBe('INVALID_HIERARCHY');
    const storyToEpic = await admin.call('PATCH', `/issues/${story.key}`, {
      typeId: typeOf(d, 'epic'),
      parentId: null,
    });
    expect(storyToEpic.body.error.code).toBe('INVALID_HIERARCHY');

    const details = await admin.ok('GET', `/issues/${story.key}`);
    expect(details.parent).toMatchObject({ key: epic.key });
    expect(details.children.map((c: { key: string }) => c.key)).toEqual([sub.key]);
  });

  it('accepts only integer story point estimates', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const fractionalCreate = await admin.call('POST', '/projects/WEB/issues', { title: 'x', estimate: 1.5 });
    expect(fractionalCreate.status).toBe(400);
    expect(fractionalCreate.body.error.code).toBe('VALIDATION_ERROR');

    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'x', estimate: 3 });
    expect(issue.estimate).toBe(3);
    const fractionalPatch = await admin.call('PATCH', `/issues/${issue.key}`, { estimate: 0.5 });
    expect(fractionalPatch.status).toBe(400);
    expect(fractionalPatch.body.error.code).toBe('VALIDATION_ERROR');
    const integerPatch = await admin.ok('PATCH', `/issues/${issue.key}`, { estimate: 3 });
    expect(integerPatch.estimate).toBe(3);
  });

  it('respects disabled features', async () => {
    const { admin } = await setupTeam(app);
    const d = await createProject(admin, 'OPS', 'kanban');
    const epic = await admin.call('POST', '/projects/OPS/issues', { title: 'x', typeId: typeOf(d, 'epic') });
    expect(epic.body).toEqual({ error: { code: 'FEATURE_DISABLED', details: { feature: 'epics' } } });
    const estimate = await admin.call('POST', '/projects/OPS/issues', { title: 'x', estimate: 3 });
    expect(estimate.body.error.details).toEqual({ feature: 'estimates' });
  });

  it('validates references to other projects and inaccessible assignees', async () => {
    const { admin, guest } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const other = await createProject(admin, 'OPS');
    const wrongStatus = await admin.call('POST', '/projects/WEB/issues', {
      title: 'x',
      statusId: other.statuses[0].id,
    });
    expect(wrongStatus.body.error).toEqual({ code: 'INVALID_REFERENCE', details: { field: 'status' } });
    const guestAssignee = await admin.call('POST', '/projects/WEB/issues', {
      title: 'x',
      assigneeId: guest.id,
    });
    expect(guestAssignee.body.error).toEqual({ code: 'INVALID_REFERENCE', details: { field: 'assignee' } });
  });

  it('tracks completion and records changes in activity', async () => {
    const { admin, member } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'A' });
    const done = await admin.ok('PATCH', `/issues/${issue.key}`, {
      statusId: statusOf(d, 'done'),
      assigneeId: member.id,
      estimate: 3,
    });
    expect(done.completedAt).not.toBeNull();
    const reopened = await admin.ok('PATCH', `/issues/${issue.key}`, { statusId: statusOf(d, 'todo') });
    expect(reopened.completedAt).toBeNull();

    const { activity } = await admin.ok('GET', `/issues/${issue.key}/activity`);
    expect(activity.map((a: { action: string }) => a.action)).toEqual([
      'issue.created',
      'issue.updated',
      'issue.updated',
    ]);
    expect(activity[1].payload.changes).toMatchObject({
      assigneeId: { from: null, to: member.id },
      estimate: { from: null, to: 3 },
      done: { from: false, to: true },
    });
  });

  it('moves issues between neighbours and changes group fields', async () => {
    const { admin } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    const [a, b, c] = await Promise.all(
      ['A', 'B', 'C'].map((t) => admin.ok('POST', '/projects/WEB/issues', { title: t })),
    );
    const order = async () =>
      (await admin.ok('POST', '/projects/WEB/views/run', { query: {} })).issues.map(
        (i: { title: string }) => i.title,
      );
    const sorted = [a, b, c].sort((x, y) => (x.rank < y.rank ? -1 : 1));

    await admin.ok('POST', `/issues/${sorted[2].key}/move`, { prevId: null, nextId: sorted[0].id });
    expect(await order()).toEqual([sorted[2].title, sorted[0].title, sorted[1].title]);

    const moved = await admin.ok('POST', `/issues/${sorted[2].key}/move`, {
      prevId: sorted[0].id,
      patch: { statusId: statusOf(d, 'in_progress') },
    });
    expect(moved.statusId).toBe(statusOf(d, 'in_progress'));
    expect(await order()).toEqual([sorted[0].title, sorted[2].title, sorted[1].title]);

    const wrongOrder = await admin.call('POST', `/issues/${sorted[0].key}/move`, {
      prevId: sorted[1].id,
      nextId: sorted[2].id,
    });
    expect(wrongOrder.status).toBe(400);
  });

  it('bulk updates and deletes issues with their subtasks', async () => {
    const { admin, member } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    const a = await admin.ok('POST', '/projects/WEB/issues', { title: 'A' });
    const b = await admin.ok('POST', '/projects/WEB/issues', { title: 'B' });
    const sub = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'S',
      typeId: typeOf(d, 'subtask'),
      parentId: a.id,
    });
    const bulk = await admin.ok('POST', '/projects/WEB/issues/bulk', {
      ids: [a.id, b.id],
      patch: { assigneeId: member.id, priority: 'high' },
    });
    expect(
      bulk.issues.every(
        (i: { assigneeId: string; priority: string }) => i.assigneeId === member.id && i.priority === 'high',
      ),
    ).toBe(true);

    await admin.ok('DELETE', `/issues/${a.key}`);
    expect((await admin.call('GET', `/issues/${a.key}`)).status).toBe(404);
    expect((await admin.call('GET', `/issues/${sub.key}`)).status).toBe(404);
    expect((await admin.call('GET', `/issues/${b.key}`)).status).toBe(200);
  });

  it('bulk deletes issues transactionally', async () => {
    const { admin, member } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    await createProject(admin, 'OPS');
    const a = await admin.ok('POST', '/projects/WEB/issues', { title: 'A' });
    const b = await admin.ok('POST', '/projects/WEB/issues', { title: 'B' });
    const foreign = await admin.ok('POST', '/projects/OPS/issues', { title: 'F' });

    const res = await admin.ok('POST', '/projects/WEB/issues/bulk-delete', { ids: [a.id, b.id] });
    expect(res.deleted).toBe(2);
    expect((await admin.call('GET', `/issues/${a.key}`)).status).toBe(404);
    expect((await admin.call('GET', `/issues/${b.key}`)).status).toBe(404);

    // A parent selected together with its subtask deletes each row once.
    const parent = await admin.ok('POST', '/projects/WEB/issues', { title: 'P' });
    const sub = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'S',
      typeId: typeOf(d, 'subtask'),
      parentId: parent.id,
    });
    const res2 = await admin.ok('POST', '/projects/WEB/issues/bulk-delete', {
      ids: [parent.id, sub.id],
    });
    expect(res2.deleted).toBe(2);
    expect((await admin.call('GET', `/issues/${parent.key}`)).status).toBe(404);
    expect((await admin.call('GET', `/issues/${sub.key}`)).status).toBe(404);

    // A foreign id aborts the whole batch.
    const c = await admin.ok('POST', '/projects/WEB/issues', { title: 'C' });
    const bad = await admin.call('POST', '/projects/WEB/issues/bulk-delete', {
      ids: [c.id, foreign.id],
    });
    expect(bad.body.error.code).toBe('NOT_FOUND');
    expect((await admin.call('GET', `/issues/${c.key}`)).status).toBe(200);

    // Viewers can't bulk delete.
    await admin.ok('POST', '/projects/WEB/members', { userId: member.id, role: 'viewer' });
    const denied = await member.call('POST', '/projects/WEB/issues/bulk-delete', { ids: [c.id] });
    expect(denied.body.error.code).toBe('FORBIDDEN');
  });

  it('saves documents with optimistic locking', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const content = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }],
    };
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'A', content });
    const { document } = await admin.ok('GET', `/issues/${issue.key}`);
    expect(document).toMatchObject({ content, version: 1 });

    const saved = await admin.ok('PUT', `/issues/${issue.key}/document`, {
      content: { type: 'doc', content: [] },
      version: 1,
    });
    expect(saved.version).toBe(2);
    const stale = await admin.call('PUT', `/issues/${issue.key}/document`, { content, version: 1 });
    expect(stale.body).toEqual({ error: { code: 'VERSION_CONFLICT' } });
  });

  it('validates initial document content and accepts editor-produced nodes', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const invalid = await admin.call('POST', '/projects/WEB/issues', {
      title: 'Bad doc',
      content: { type: 'doc', content: [{ type: 'bogus' }] },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toEqual({ code: 'VALIDATION_ERROR', details: { field: 'content' } });

    const content = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
            { type: 'text', text: 'italic', marks: [{ type: 'italic' }] },
            {
              type: 'text',
              text: 'link',
              marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
            },
            { type: 'mention', attrs: { id: admin.id, label: 'Admin' } },
            { type: 'pageRef', attrs: { pageId: crypto.randomUUID() } },
          ],
        },
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Heading' }] },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'bullet' }] }],
            },
          ],
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: true },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'done' }] }],
            },
          ],
        },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'h1' }] }],
                },
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'h2' }] }],
                },
              ],
            },
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'c1' }] }],
                },
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'c2' }] }],
                },
              ],
            },
          ],
        },
        { type: 'codeBlock', content: [{ type: 'text', text: 'const x = 1;' }] },
        { type: 'viewEmbed', attrs: { viewId: crypto.randomUUID() } },
        { type: 'taskRef', attrs: { issueKey: 'WEB-1' } },
      ],
    };
    const created = await admin.ok('POST', '/projects/WEB/issues', { title: 'Rich doc', content });
    const details = await admin.ok('GET', `/issues/${created.key}`);
    expect(details.document.content).toEqual(content);
  });

  it('exposes checklist progress of the description on issue DTOs', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'A', assigneeId: admin.id });
    expect(issue.checklist).toBeNull();
    const task = (checked: boolean, ...nested: unknown[]) => ({
      type: 'taskItem',
      attrs: { checked },
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'step' }] }, ...nested],
    });
    const content = {
      type: 'doc',
      content: [
        {
          type: 'taskList',
          content: [task(true, { type: 'taskList', content: [task(true), task(false)] }), task(false)],
        },
      ],
    };
    await admin.ok('PUT', `/issues/${issue.key}/document`, { content, version: 1 });

    const expected = { done: 2, total: 4 };
    expect((await admin.ok('GET', `/issues/${issue.key}`)).issue.checklist).toEqual(expected);
    const run = await admin.ok('POST', '/projects/WEB/views/run', { query: {} });
    expect(run.issues.find((i: { key: string }) => i.key === issue.key).checklist).toEqual(expected);
    const mine = await admin.ok('GET', '/me/issues?scope=assigned');
    expect(mine.issues.find((i: { key: string }) => i.key === issue.key).checklist).toEqual(expected);
    const patched = await admin.ok('PATCH', `/issues/${issue.key}`, { title: 'B' });
    expect(patched.checklist).toEqual(expected);

    await admin.ok('PUT', `/issues/${issue.key}/document`, {
      content: { type: 'doc', content: [] },
      version: 2,
    });
    expect((await admin.ok('GET', `/issues/${issue.key}`)).issue.checklist).toBeNull();
  });

  it('comments: author edits, project admin deletes', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'A' });
    const body = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hi' }] }] };
    const comment = await member.ok('POST', `/issues/${issue.key}/comments`, { body });
    expect(
      (await admin.call('PATCH', `/issues/${issue.key}/comments/${comment.id}`, { body })).body.error.code,
    ).toBe('NOT_AUTHOR');
    const edited = await member.ok('PATCH', `/issues/${issue.key}/comments/${comment.id}`, { body });
    expect(edited.editedAt).not.toBeNull();
    const bogus = { type: 'doc', content: [{ type: 'bogus' }] };
    const badCreate = await member.call('POST', `/issues/${issue.key}/comments`, { body: bogus });
    expect(badCreate.status).toBe(400);
    expect(badCreate.body.error).toEqual({ code: 'VALIDATION_ERROR', details: { field: 'body' } });
    const badUpdate = await member.call('PATCH', `/issues/${issue.key}/comments/${comment.id}`, {
      body: bogus,
    });
    expect(badUpdate.status).toBe(400);
    expect(badUpdate.body.error).toEqual({ code: 'VALIDATION_ERROR', details: { field: 'body' } });
    await admin.ok('DELETE', `/issues/${issue.key}/comments/${comment.id}`);
    expect((await member.ok('GET', `/issues/${issue.key}/comments`)).comments).toEqual([]);
  });

  it('links issues and hides links to inaccessible projects', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await createProject(admin, 'SEC', 'kanban', { visibility: 'private' });
    const a = await admin.ok('POST', '/projects/WEB/issues', { title: 'A' });
    const b = await admin.ok('POST', '/projects/WEB/issues', { title: 'B' });
    const secret = await admin.ok('POST', '/projects/SEC/issues', { title: 'Secret' });
    await admin.ok('POST', `/issues/${a.key}/links`, { type: 'blocks', targetKey: b.key });
    await admin.ok('POST', `/issues/${a.key}/links`, { type: 'relates', targetKey: secret.key });

    const forAdmin = await admin.ok('GET', `/issues/${a.key}`);
    expect(forAdmin.links).toHaveLength(2);
    const forMember = await member.ok('GET', `/issues/${a.key}`);
    expect(forMember.links).toEqual([
      expect.objectContaining({
        type: 'blocks',
        direction: 'outward',
        issue: expect.objectContaining({ key: b.key }),
      }),
    ]);
    const inward = await member.ok('GET', `/issues/${b.key}`);
    expect(inward.links[0]).toMatchObject({ direction: 'inward', issue: { key: a.key } });

    const denied = await member.call('POST', `/issues/${a.key}/links`, {
      type: 'relates',
      targetKey: secret.key,
    });
    expect(denied.body.error.code).toBe('INVALID_REFERENCE');
  });

  it('lists my open issues across projects and searches', async () => {
    const { admin, member } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    await createProject(admin, 'OPS', 'kanban');
    await admin.ok('POST', '/projects/WEB/issues', { title: 'Fix login', assigneeId: member.id });
    await admin.ok('POST', '/projects/OPS/issues', { title: 'Rotate keys', assigneeId: member.id });
    await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Done thing',
      assigneeId: member.id,
      statusId: statusOf(d, 'done'),
    });

    const mine = await member.ok('GET', '/me/issues');
    expect(mine.issues.map((i: { title: string }) => i.title).sort()).toEqual(['Fix login', 'Rotate keys']);
    expect(mine.issues.find((i: { title: string }) => i.title === 'Rotate keys').projectKey).toBe('OPS');

    expect((await member.ok('GET', '/search?q=login')).issues.map((i: { key: string }) => i.key)).toEqual([
      'WEB-1',
    ]);
    expect((await member.ok('GET', '/search?q=ops-1')).issues[0]).toMatchObject({
      key: 'OPS-1',
      projectKey: 'OPS',
    });
    expect((await member.ok('GET', '/search?q=web')).projects.map((p: { key: string }) => p.key)).toEqual([
      'WEB',
    ]);
  });
});
