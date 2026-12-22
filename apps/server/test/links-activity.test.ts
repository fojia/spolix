import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

describe('issue link activity', () => {
  async function linkedPair(admin: Awaited<ReturnType<typeof setupTeam>>['admin']) {
    await createProject(admin, 'WEB');
    const a = await admin.ok('POST', '/projects/WEB/issues', { title: 'A' });
    const b = await admin.ok('POST', '/projects/WEB/issues', { title: 'B' });
    await admin.ok('POST', `/issues/${a.key}/links`, { type: 'blocks', targetKey: b.key });
    return { a, b };
  }

  it('records link.removed when deleting from the source side', async () => {
    const { admin } = await setupTeam(app);
    const { a, b } = await linkedPair(admin);
    const detail = await admin.ok('GET', `/issues/${a.key}`);
    const link = detail.links.find((l: { issue: { key: string } }) => l.issue.key === b.key);
    await admin.ok('DELETE', `/issues/${a.key}/links/${link.id}`);
    const { activity } = await admin.ok('GET', `/issues/${a.key}/activity`);
    const removed = activity.find((x: { action: string }) => x.action === 'link.removed');
    expect(removed).toMatchObject({ action: 'link.removed', payload: { type: 'blocks', target: b.key } });
    const after = await admin.ok('GET', `/issues/${a.key}`);
    expect(after.links).toHaveLength(0);
  });

  it('records link.removed when deleting from the target side', async () => {
    const { admin } = await setupTeam(app);
    const { a, b } = await linkedPair(admin);
    const detail = await admin.ok('GET', `/issues/${b.key}`);
    const link = detail.links.find((l: { issue: { key: string } }) => l.issue.key === a.key);
    await admin.ok('DELETE', `/issues/${b.key}/links/${link.id}`);
    const { activity } = await admin.ok('GET', `/issues/${b.key}/activity`);
    const removed = activity.find((x: { action: string }) => x.action === 'link.removed');
    expect(removed).toMatchObject({ action: 'link.removed', payload: { type: 'blocks', target: a.key } });
  });

  it('is silent for unknown link ids', async () => {
    const { admin } = await setupTeam(app);
    const { a } = await linkedPair(admin);
    const missing = await admin.call('DELETE', `/issues/${a.key}/links/00000000-0000-0000-0000-000000000000`);
    expect(missing.status).toBe(204);
    const { activity } = await admin.ok('GET', `/issues/${a.key}/activity`);
    expect(activity.some((x: { action: string }) => x.action === 'link.removed')).toBe(false);
    const detail = await admin.ok('GET', `/issues/${a.key}`);
    expect(detail.links).toHaveLength(1);
  });

  it('is silent when adding a duplicate link', async () => {
    const { admin } = await setupTeam(app);
    const { a, b } = await linkedPair(admin);
    const dup = await admin.call('POST', `/issues/${a.key}/links`, { type: 'blocks', targetKey: b.key });
    expect(dup.status).toBe(204);
    const { activity } = await admin.ok('GET', `/issues/${a.key}/activity`);
    expect(activity.filter((x: { action: string }) => x.action === 'link.added')).toHaveLength(1);
  });
});
