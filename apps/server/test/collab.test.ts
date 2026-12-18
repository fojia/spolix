import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Emailer, EmailMessage } from '../src/lib/email.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const sent: EmailMessage[] = [];
const emailer: Emailer = {
  send: async (message) => {
    sent.push(message);
  },
};
const { app, uploadDir } = await useTestApp({ emailer });

const doc = (...paras: string[]) => ({
  type: 'doc',
  content: paras.map((text) => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  })),
});
const mentionDoc = (userId: string, label: string, text: string) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'mention', attrs: { id: userId, label } },
        { type: 'text', text },
      ],
    },
  ],
});

function multipart(filename: string, content: string, contentType = 'text/plain') {
  const boundary = `----vitest${Math.random().toString(36).slice(2)}`;
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
    ),
    Buffer.from(content),
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

describe('mentions and notifications', () => {
  it('notifies mentioned users in comments (node and @text) and sends email', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Task' });

    // Mention node
    await member.ok('POST', `/issues/${issue.key}/comments`, {
      body: mentionDoc(admin.id, 'Admin', ' please look'),
    });
    // @text mention of member by admin
    await admin.ok('POST', `/issues/${issue.key}/comments`, {
      body: doc('@member@example.com hi there'),
    });

    const adminInbox = await admin.ok('GET', '/notifications');
    expect(adminInbox.unread).toBe(1);
    expect(adminInbox.notifications[0]).toMatchObject({
      type: 'mention',
      issueKey: 'WEB-1',
      actorName: 'member@example.com',
    });

    const memberInbox = await member.ok('GET', '/notifications');
    expect(memberInbox.unread).toBe(1);
    expect(memberInbox.notifications[0]).toMatchObject({ type: 'mention', issueKey: 'WEB-1' });

    // Emails were enqueued for both mentions.
    const emails = sent.filter((m) => m.to === 'admin@example.com' || m.to === 'member@example.com');
    expect(emails.length).toBeGreaterThanOrEqual(2);
    expect(emails.some((m) => m.subject.includes('WEB-1'))).toBe(true);

    const after = await member.ok('POST', '/notifications/read', {});
    expect(after.count).toBe(0);
    sent.length = 0;
  });

  it('notifies users mentioned in the initial issue description', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');

    await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Created with a mention',
      content: mentionDoc(member.id, 'member', ' please review the initial scope'),
    });

    const inbox = await member.ok('GET', '/notifications');
    expect(inbox.unread).toBe(1);
    expect(inbox.notifications[0]).toMatchObject({ type: 'mention', issueKey: 'WEB-1' });
    sent.length = 0;
  });

  it('filters notifications by type/unread and paginates with a cursor', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Task' });

    for (let i = 0; i < 3; i++)
      await member.ok('POST', `/issues/${issue.key}/comments`, {
        body: mentionDoc(admin.id, 'Admin', ` ping ${i}`),
      });
    await member.ok('PATCH', `/issues/${issue.key}`, { assigneeId: admin.id });

    const mentions = await admin.ok('GET', '/notifications?type=mention');
    expect(mentions.notifications).toHaveLength(3);
    expect(mentions.notifications.every((n: { type: string }) => n.type === 'mention')).toBe(true);
    const assigned = await admin.ok('GET', '/notifications?type=assigned');
    expect(assigned.notifications.map((n: { type: string }) => n.type)).toEqual(['assigned']);

    // Cursor pagination: 3 mentions over 2-item pages.
    const p1 = await admin.ok('GET', '/notifications?type=mention&limit=2');
    expect(p1.notifications).toHaveLength(2);
    expect(p1.nextBefore).toBeTruthy();
    const p2 = await admin.ok(
      'GET',
      `/notifications?type=mention&limit=2&before=${encodeURIComponent(p1.nextBefore)}`,
    );
    expect(p2.notifications).toHaveLength(1);
    expect(p2.nextBefore).toBeNull();
    const seen = new Set(p1.notifications.map((n: { id: string }) => n.id));
    expect(seen.has(p2.notifications[0].id)).toBe(false);

    const unreadOnly = await admin.ok('GET', '/notifications?unread=true');
    expect(unreadOnly.notifications.length).toBeGreaterThanOrEqual(4);
    await admin.ok('POST', '/notifications/read', {
      ids: [unreadOnly.notifications[0].id],
    });
    const stillUnread = await admin.ok('GET', '/notifications?unread=true');
    expect(stillUnread.notifications).toHaveLength(unreadOnly.notifications.length - 1);
    const readOnly = await admin.ok('GET', '/notifications?unread=false');
    expect(readOnly.notifications).toHaveLength(1);
    sent.length = 0;
  });

  it('records issue-key references and shows backlinks on the target issue', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const first = await admin.ok('POST', '/projects/WEB/issues', { title: 'First' });
    const second = await admin.ok('POST', '/projects/WEB/issues', { title: 'Second' });

    await member.ok('POST', `/issues/${first.key}/comments`, { body: doc(`see ${second.key} for details`) });
    await member.ok('PUT', `/issues/${first.key}/document`, {
      content: doc(`related to ${second.key}`),
      version: 1,
    });

    const target = await admin.ok('GET', `/issues/${second.key}`);
    expect(target.backlinks).toHaveLength(2);
    expect(target.backlinks.map((b: { kind: string }) => b.kind).sort()).toEqual([
      'comment',
      'issue_document',
    ]);
    expect(target.backlinks.every((b: { issueKey: string }) => b.issueKey === first.key)).toBe(true);

    const source = await admin.ok('GET', `/issues/${first.key}`);
    expect(source.backlinks).toHaveLength(0);
  });

  it('watches issues and notifies watchers about comments and updates', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Task' });

    // Reporter (admin) is auto-watching; member is not.
    let details = await member.ok('GET', `/issues/${issue.key}`);
    expect(details.watchers).toContain(admin.id);
    expect(details.watchedByMe).toBe(false);

    await member.ok('PUT', `/issues/${issue.key}/watch`, { watched: true });
    details = await member.ok('GET', `/issues/${issue.key}`);
    expect(details.watchedByMe).toBe(true);

    sent.length = 0;
    await admin.ok('POST', `/issues/${issue.key}/comments`, { body: doc('hello') });
    await admin.ok('PATCH', `/issues/${issue.key}`, { title: 'Renamed' });

    const memberInbox = await member.ok('GET', '/notifications');
    const types = memberInbox.notifications.map((n: { type: string }) => n.type).sort();
    expect(types).toEqual(['comment', 'issue.updated']);
    expect(sent.filter((m) => m.to === 'member@example.com')).toHaveLength(1);

    await member.ok('PUT', `/issues/${issue.key}/watch`, { watched: false });
    details = await member.ok('GET', `/issues/${issue.key}`);
    expect(details.watchedByMe).toBe(false);
    expect(details.watchers).not.toContain(member.id);
  });
});

describe('attachments', () => {
  it('uploads, lists, downloads and deletes files with access checks', async () => {
    const { admin, member, guest } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Task' });

    const upload = multipart('notes.txt', 'hello attachment');
    const created = await member.app.inject({
      method: 'POST',
      url: `/api/v1/issues/${issue.key}/attachments`,
      headers: { cookie: member.cookie, ...upload.headers },
      payload: upload.payload,
    });
    expect(created.statusCode).toBe(201);
    const attachment = created.json();
    expect(attachment.filename).toBe('notes.txt');
    expect(attachment.size).toBe(16);

    const list = await admin.ok('GET', `/issues/${issue.key}/attachments`);
    expect(list.attachments).toHaveLength(1);

    const download = await app.inject({
      method: 'GET',
      url: `/api/v1/attachments/${attachment.id}`,
      headers: { cookie: admin.cookie },
    });
    expect(download.statusCode).toBe(200);
    expect(download.body).toBe('hello attachment');
    expect(download.headers['content-type']).toContain('text/plain');

    // Stored on disk under the configured upload dir.
    expect(existsSync(join(uploadDir, attachment.id))).toBe(true);

    // Guests without membership cannot download.
    const denied = await app.inject({
      method: 'GET',
      url: `/api/v1/attachments/${attachment.id}`,
      headers: { cookie: guest.cookie },
    });
    expect(denied.statusCode).toBe(404);

    // Only the uploader or a project admin can delete.
    const forbidden = await guest.call('DELETE', `/attachments/${attachment.id}`);
    expect([403, 404]).toContain(forbidden.status);
    const byMember = await member.call('DELETE', `/attachments/${attachment.id}`);
    expect(byMember.status).toBe(204);
    expect(existsSync(join(uploadDir, attachment.id))).toBe(false);
  });
});

describe('search and reports', () => {
  it('finds issues by description text (full-text)', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await admin.ok('POST', '/projects/WEB/issues', { title: 'Plain title' });
    const special = await admin.ok('POST', '/projects/WEB/issues', { title: 'Another' });
    await admin.ok('PUT', `/issues/${special.key}/document`, {
      content: doc('contains the word quixotic inside'),
      version: 1,
    });

    const result = await admin.ok('GET', '/search?q=quixotic');
    expect(result.issues.map((i: { key: string }) => i.key)).toEqual([special.key]);
    const byTitle = await admin.ok('GET', '/search?q=plain');
    expect(byTitle.issues.length).toBeGreaterThanOrEqual(1);
  });

  it('returns velocity for closed sprints and cumulative flow days', async () => {
    const { admin } = await setupTeam(app);
    const d = await createProject(admin, 'WEB');
    const todoStatus = d.statuses.find((s: { category: string }) => s.category === 'todo');
    const doneStatus = d.statuses.find((s: { category: string }) => s.category === 'done');

    const sprint = await admin.ok('POST', '/projects/WEB/sprints', { name: 'S1' });
    await admin.ok('POST', `/projects/WEB/sprints/${sprint.id}/start`, {
      startDate: '2026-01-01',
      endDate: '2026-01-14',
    });
    const issue = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Estimated',
      estimate: 5,
      sprintId: sprint.id,
    });
    await admin.ok('PATCH', `/issues/${issue.key}`, { statusId: doneStatus.id });
    await admin.ok('POST', `/projects/WEB/sprints/${sprint.id}/complete`, { moveOpenIssuesTo: 'backlog' });

    const velocity = await admin.ok('GET', '/projects/WEB/reports/velocity');
    expect(velocity.sprints).toHaveLength(1);
    expect(velocity.sprints[0]).toMatchObject({ points: 5, count: 1 });
    expect(velocity.averagePoints).toBe(5);

    const flow = await admin.ok('GET', '/projects/WEB/reports/cumulative-flow?days=30');
    expect(flow.days).toHaveLength(30);
    const today = flow.days[flow.days.length - 1];
    expect(today).toMatchObject({ todo: 0, inProgress: 0, done: 1 });
    expect(todoStatus).toBeDefined();
  });
});
