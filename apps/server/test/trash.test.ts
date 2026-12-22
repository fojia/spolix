import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { App } from '../src/app.ts';
import {
  comments,
  documents,
  issueFieldValues,
  issueLabels,
  issueLinks,
  issuePages,
  issues,
  issueWatchers,
  pages,
  trashItems,
} from '../src/db/schema.ts';
import { purgeExpiredTrash } from '../src/lib/trash.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

function multipartFile(content: Buffer, filename = 'file.txt', contentType = 'text/plain') {
  const boundary = '----trash-test-boundary';
  return {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
      ),
      content,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}

async function upload(
  app: App,
  cookie: string,
  path: string,
  content = Buffer.from('payload'),
  filename = 'file.txt',
  contentType = 'text/plain',
) {
  const form = multipartFile(content, filename, contentType);
  const response = await app.inject({
    method: 'POST',
    url: `/api/v1${path}`,
    headers: { cookie, ...form.headers },
    payload: form.payload,
  });
  expect(response.statusCode).toBe(201);
  return response.json();
}

describe('project trash', () => {
  it('moves an issue tree to trash and restores its rows, documents, links and files', async () => {
    const { admin, member } = await setupTeam(app);
    const project = await createProject(admin, 'WEB');
    const subtaskType = project.issueTypes.find((type: { level: string }) => type.level === 'subtask');
    const parent = await admin.ok('POST', '/projects/WEB/issues', { title: 'Trash parent' });
    const child = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Trash child',
      parentId: parent.id,
      typeId: subtaskType.id,
    });
    const target = await admin.ok('POST', '/projects/WEB/issues', { title: 'Link target' });
    await admin.ok('POST', `/issues/${parent.key}/links`, { type: 'relates', targetKey: target.key });
    const label = await admin.ok('POST', '/projects/WEB/labels', { name: 'Restore me', color: '#00ff00' });
    const field = await admin.ok('POST', '/projects/WEB/fields', { name: 'Effort', type: 'number' });
    await admin.ok('PATCH', `/issues/${parent.key}`, {
      labelIds: [label.id],
      customValues: { [field.id]: 7 },
    });
    await member.ok('PUT', `/issues/${parent.key}/watch`, { watched: true });
    await member.ok('POST', `/issues/${parent.key}/comments`, {
      body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'keep me' }] }] },
    });
    const wiki = await admin.ok('POST', '/projects/WEB/pages', { title: 'Linked page' });
    await admin.ok('POST', `/issues/${parent.key}/pages`, { pageId: wiki.id });
    await admin.ok('PUT', `/issues/${parent.key}/document`, {
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'document text' }] }],
      },
      version: 1,
    });
    const ydoc = Buffer.from('yjs-state');
    await db
      .update(documents)
      .set({ ydoc })
      .where(
        eq(documents.id, (await db.select().from(issues).where(eq(issues.id, parent.id)))[0]!.documentId),
      );
    const attachment = await upload(app, admin.cookie, `/issues/${parent.key}/attachments`);
    expect(await app.storage.exists(attachment.id)).toBe(true);

    const removed = await admin.call('DELETE', `/issues/${parent.key}`);
    expect(removed.status).toBe(204);
    expect((await admin.call('GET', `/issues/${parent.key}`)).status).toBe(404);
    expect(await app.storage.exists(attachment.id)).toBe(true);
    const trash = await admin.ok('GET', '/projects/WEB/trash');
    expect(trash.items).toHaveLength(1);
    expect(trash.items[0]).toMatchObject({ kind: 'issue', title: 'Trash parent', label: parent.key });
    expect(trash.items[0].deletedBy).toMatchObject({ id: admin.id, deleted: false });

    const restored = await admin.ok('POST', `/projects/WEB/trash/${trash.items[0].id}/restore`, {});
    expect(restored).toMatchObject({ kind: 'issue', issueKey: parent.key });
    expect((await admin.ok('GET', `/issues/${parent.key}`)).issue.id).toBe(parent.id);
    expect((await admin.ok('GET', `/issues/${child.key}`)).issue.id).toBe(child.id);
    expect((await admin.ok('GET', `/issues/${parent.key}/comments`)).comments).toHaveLength(1);
    expect(await db.select().from(issueLabels).where(eq(issueLabels.issueId, parent.id))).toHaveLength(1);
    expect(
      await db.select().from(issueFieldValues).where(eq(issueFieldValues.issueId, parent.id)),
    ).toHaveLength(1);
    expect(await db.select().from(issueWatchers).where(eq(issueWatchers.issueId, parent.id))).toHaveLength(2);
    expect(await db.select().from(issueLinks).where(eq(issueLinks.sourceId, parent.id))).toHaveLength(1);
    expect(await db.select().from(issuePages).where(eq(issuePages.issueId, parent.id))).toHaveLength(1);
    expect(await app.storage.exists(attachment.id)).toBe(true);
    const download = await app.inject({
      method: 'GET',
      url: `/api/v1/attachments/${attachment.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(download.statusCode).toBe(200);
    const [restoredIssue] = await db.select().from(issues).where(eq(issues.id, parent.id));
    const [restoredDocument] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, restoredIssue!.documentId));
    expect(Buffer.from(restoredDocument!.ydoc!)).toEqual(ydoc);
    expect(restoredDocument!.contentText).toContain('document text');
    expect(await db.select().from(trashItems)).toHaveLength(0);
    expect((await db.select().from(comments).where(eq(comments.issueId, parent.id))).length).toBe(1);
  });

  it('restores a page subtree and purges files only on permanent deletion', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    const root = await admin.ok('POST', '/projects/WEB/pages', { title: 'Root' });
    const child = await admin.ok('POST', '/projects/WEB/pages', { title: 'Child', parentId: root.id });
    const attachment = await upload(
      app,
      admin.cookie,
      `/pages/${child.id}/attachments`,
      Buffer.from('page file'),
      'image.png',
      'image/png',
    );
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Page linked issue' });
    await admin.ok('POST', `/issues/${issue.key}/pages`, { pageId: child.id });

    expect((await admin.call('DELETE', `/pages/${root.id}`)).status).toBe(204);
    expect((await admin.ok('GET', '/projects/WEB/pages')).pages).toEqual([]);
    expect(await app.storage.exists(attachment.id)).toBe(true);
    const trash = await admin.ok('GET', '/projects/WEB/trash');
    expect(trash.items[0]).toMatchObject({ kind: 'page', title: 'Root', label: 'Root' });

    const restored = await admin.ok('POST', `/projects/WEB/trash/${trash.items[0].id}/restore`, {});
    expect(restored).toMatchObject({ kind: 'page', pageId: root.id });
    const list = await admin.ok('GET', '/projects/WEB/pages');
    expect(list.pages.map((page: { id: string }) => page.id).sort()).toEqual([root.id, child.id].sort());
    expect(list.pages.find((page: { id: string }) => page.id === child.id).parentId).toBe(root.id);
    expect(await db.select().from(issuePages).where(eq(issuePages.pageId, child.id))).toHaveLength(1);

    const secondTrash = await admin.ok('GET', '/projects/WEB/trash');
    expect(secondTrash.items).toEqual([]);
  });

  it('enforces permissions and purges retained files manually and through the sweep', async () => {
    const { admin, member, guest } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    await admin.ok('POST', '/projects/WEB/members', { userId: member.id, role: 'member' });
    await admin.ok('POST', '/projects/WEB/members', { userId: guest.id, role: 'viewer' });
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Purge me' });
    const attachment = await upload(app, admin.cookie, `/issues/${issue.key}/attachments`);
    await admin.ok('DELETE', `/issues/${issue.key}`);
    const trash = await admin.ok('GET', '/projects/WEB/trash');
    const item = trash.items[0];

    expect((await guest.call('GET', '/projects/WEB/trash')).status).toBe(403);
    expect((await member.call('DELETE', `/projects/WEB/trash/${item.id}`)).status).toBe(403);
    expect((await admin.call('DELETE', `/projects/WEB/trash/${item.id}`)).status).toBe(204);
    expect(await app.storage.exists(attachment.id)).toBe(false);

    const second = await admin.ok('POST', '/projects/WEB/issues', { title: 'Expire me' });
    const secondAttachment = await upload(app, admin.cookie, `/issues/${second.key}/attachments`);
    await admin.ok('DELETE', `/issues/${second.key}`);
    await db.update(trashItems).set({ deletedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000) });
    const purged = await purgeExpiredTrash(app);
    expect(purged.count).toBe(1);
    expect(await app.storage.exists(secondAttachment.id)).toBe(false);
  });

  it('restores with fallbacks when status, label, sprint and linked issue are gone', async () => {
    const { admin } = await setupTeam(app);
    const { statuses } = await createProject(admin, 'WEB', 'scrum');
    const issue = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Conflicted',
      statusId: statuses[1].id,
    });
    const label = await admin.ok('POST', '/projects/WEB/labels', { name: 'Gone', color: '#00ff00' });
    await admin.ok('PATCH', `/issues/${issue.key}`, { labelIds: [label.id] });
    const target = await admin.ok('POST', '/projects/WEB/issues', { title: 'Target' });
    await admin.ok('POST', `/issues/${issue.key}/links`, { type: 'relates', targetKey: target.key });
    const sprint = await admin.ok('POST', '/projects/WEB/sprints', { name: 'S1' });
    await admin.ok('PATCH', `/issues/${issue.key}`, { sprintId: sprint.id });
    await admin.ok('POST', `/projects/WEB/sprints/${sprint.id}/start`, {
      startDate: '2026-01-05',
      endDate: '2026-01-16',
    });

    await admin.ok('DELETE', `/issues/${target.key}`);
    await admin.ok('DELETE', `/issues/${issue.key}`);
    await admin.ok('DELETE', `/projects/WEB/labels/${label.id}`);
    await admin.ok('DELETE', `/projects/WEB/statuses/${statuses[1].id}`);
    await admin.ok('POST', `/projects/WEB/sprints/${sprint.id}/complete`, { moveOpenIssuesTo: 'backlog' });

    const trash = await admin.ok('GET', '/projects/WEB/trash');
    const item = trash.items.find((row: { title: string }) => row.title === 'Conflicted');
    const restored = await admin.ok('POST', `/projects/WEB/trash/${item.id}/restore`, {});
    expect(restored.issueKey).toBe(issue.key);
    const details = await admin.ok('GET', `/issues/${issue.key}`);
    expect(details.issue.statusId).toBe(statuses[0].id);
    expect(details.issue.sprintId).toBeNull();
    expect(details.issue.labels ?? []).toEqual([]);
    expect(await db.select().from(issueLabels).where(eq(issueLabels.issueId, issue.id))).toHaveLength(0);
    expect(await db.select().from(issueLinks).where(eq(issueLinks.sourceId, issue.id))).toHaveLength(0);
  });

  it('restores open issues assigned to since-deleted users without the assignee', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Assigned',
      assigneeId: member.id,
    });

    await admin.ok('DELETE', `/issues/${issue.key}`);
    await admin.ok('DELETE', `/users/${member.id}`);

    const trash = await admin.ok('GET', '/projects/WEB/trash');
    const item = trash.items.find((row: { title: string }) => row.title === 'Assigned');
    await admin.ok('POST', `/projects/WEB/trash/${item.id}/restore`, {});
    const details = await admin.ok('GET', `/issues/${issue.key}`);
    expect(details.issue.assigneeId).toBeNull();
  });

  it('relinks epic children and promotes orphaned subtasks to standard issues', async () => {
    const { admin } = await setupTeam(app);
    const project = await createProject(admin, 'WEB', 'scrum');
    const epicType = project.issueTypes.find((type: { level: string }) => type.level === 'epic');
    const subtaskType = project.issueTypes.find((type: { level: string }) => type.level === 'subtask');
    const epic = await admin.ok('POST', '/projects/WEB/issues', { title: 'Epic', typeId: epicType.id });
    const child = await admin.ok('POST', '/projects/WEB/issues', { title: 'Epic child', parentId: epic.id });

    await admin.ok('DELETE', `/issues/${epic.key}`);
    expect((await db.select().from(issues).where(eq(issues.id, child.id)))[0]!.parentId).toBeNull();
    let trash = await admin.ok('GET', '/projects/WEB/trash');
    await admin.ok('POST', `/projects/WEB/trash/${trash.items[0].id}/restore`, {});
    expect((await db.select().from(issues).where(eq(issues.id, child.id)))[0]!.parentId).toBe(epic.id);

    const parent = await admin.ok('POST', '/projects/WEB/issues', { title: 'Parent' });
    const subtask = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Subtask',
      parentId: parent.id,
      typeId: subtaskType.id,
    });
    await admin.ok('DELETE', `/issues/${subtask.key}`);
    await admin.ok('DELETE', `/issues/${parent.key}`);
    trash = await admin.ok('GET', '/projects/WEB/trash');
    const parentItem = trash.items.find((row: { title: string }) => row.title === 'Parent');
    await admin.ok('DELETE', `/projects/WEB/trash/${parentItem.id}`);
    const subtaskItem = trash.items.find((row: { title: string }) => row.title === 'Subtask');
    const restored = await admin.ok('POST', `/projects/WEB/trash/${subtaskItem.id}/restore`, {});
    expect(restored.issueKey).toBe(subtask.key);
    const [row] = await db.select().from(issues).where(eq(issues.id, subtask.id));
    expect(row!.parentId).toBeNull();
    const types = (await admin.ok('GET', '/projects/WEB')).issueTypes;
    expect(types.find((type: { id: string }) => type.id === row!.typeId).level).toBe('standard');
  });

  it('restores orphaned pages at root and enforces restore permissions', async () => {
    const { admin, member, guest } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    await admin.ok('POST', '/projects/WEB/members', { userId: member.id, role: 'member' });
    await admin.ok('POST', '/projects/WEB/members', { userId: guest.id, role: 'viewer' });
    const root = await admin.ok('POST', '/projects/WEB/pages', { title: 'Root' });
    const child = await admin.ok('POST', '/projects/WEB/pages', { title: 'Child', parentId: root.id });

    await admin.ok('DELETE', `/pages/${child.id}`);
    await admin.ok('DELETE', `/pages/${root.id}`);
    const trash = await admin.ok('GET', '/projects/WEB/trash');
    const rootItem = trash.items.find((row: { title: string }) => row.title === 'Root');
    await admin.ok('DELETE', `/projects/WEB/trash/${rootItem.id}`);
    const childItem = trash.items.find((row: { title: string }) => row.title === 'Child');

    expect((await guest.call('POST', `/projects/WEB/trash/${childItem.id}/restore`, {})).status).toBe(403);
    const restored = await member.ok('POST', `/projects/WEB/trash/${childItem.id}/restore`, {});
    expect(restored).toMatchObject({ kind: 'page', pageId: child.id });
    expect((await db.select().from(pages).where(eq(pages.id, child.id)))[0]!.parentId).toBeNull();

    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Archived restore' });
    await admin.ok('DELETE', `/issues/${issue.key}`);
    await admin.ok('PATCH', '/projects/WEB', { archived: true });
    const archivedTrash = await admin.ok('GET', '/projects/WEB/trash');
    const denied = await admin.call('POST', `/projects/WEB/trash/${archivedTrash.items[0].id}/restore`, {});
    expect(denied.body.error.code).toBe('PROJECT_ARCHIVED');
  });

  it('creates one trash row per top-level issue in bulk delete', async () => {
    const { admin } = await setupTeam(app);
    const project = await createProject(admin, 'WEB', 'kanban');
    const subtaskType = project.issueTypes.find((type: { level: string }) => type.level === 'subtask');
    const first = await admin.ok('POST', '/projects/WEB/issues', { title: 'First' });
    await admin.ok('POST', '/projects/WEB/issues', {
      title: 'First sub',
      parentId: first.id,
      typeId: subtaskType.id,
    });
    const second = await admin.ok('POST', '/projects/WEB/issues', { title: 'Second' });
    const result = await admin.ok('POST', '/projects/WEB/issues/bulk-delete', { ids: [first.id, second.id] });
    expect(result.deleted).toBe(3);
    const trash = await admin.ok('GET', '/projects/WEB/trash');
    expect(trash.items).toHaveLength(2);
    expect(trash.items.map((row: { title: string }) => row.title).sort()).toEqual(['First', 'Second']);
  });

  it('keeps trash files out of storage gc and deletes them with the project', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'GC candidate' });
    const attachment = await upload(app, admin.cookie, `/issues/${issue.key}/attachments`);
    await admin.ok('DELETE', `/issues/${issue.key}`);

    const { findOrphanedObjects } = await import('../src/lib/storage-gc.ts');
    const future = new Date(Date.now() + 48 * 60 * 60 * 1000);
    const objects = await app.storage.listObjects();
    const trashRows = await db.select().from(trashItems);
    const referenced = trashRows.flatMap((row) => row.storageKeys);
    const kept = findOrphanedObjects(objects, referenced, future).map((object) => object.key);
    expect(kept).not.toContain(attachment.id);
    expect(findOrphanedObjects(objects, [], future).map((object) => object.key)).toContain(attachment.id);

    await admin.ok('PATCH', '/projects/WEB', { archived: true });
    await admin.ok('DELETE', '/projects/WEB', { confirmKey: 'WEB' });
    expect(await app.storage.exists(attachment.id)).toBe(false);
  });
});
