import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

const mentionDoc = (userId: string, label: string) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'mention', attrs: { id: userId, label } },
        { type: 'text', text: ' look' },
      ],
    },
  ],
});

describe('notification visibility after access loss', () => {
  it('hides notifications for issues in projects the user can no longer access', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'SEC', 'kanban', { visibility: 'private' });
    await admin.ok('POST', '/projects/SEC/members', { userId: member.id, role: 'member' });
    const issue = await admin.ok('POST', '/projects/SEC/issues', { title: 'Secret' });
    await admin.ok('POST', `/issues/${issue.key}/comments`, { body: mentionDoc(member.id, 'Member') });

    let inbox = await member.ok('GET', '/notifications');
    expect(inbox.unread).toBe(1);
    expect(inbox.notifications[0]).toMatchObject({ type: 'mention', issueKey: 'SEC-1' });
    expect((await member.ok('GET', '/notifications/unread-count')).count).toBe(1);

    await admin.ok('DELETE', `/projects/SEC/members/${member.id}`);

    inbox = await member.ok('GET', '/notifications');
    expect(inbox.notifications).toEqual([]);
    expect(inbox.unread).toBe(0);
    expect((await member.ok('GET', '/notifications/unread-count')).count).toBe(0);
    expect((await member.ok('POST', '/notifications/read', {})).count).toBe(0);

    // The admin still sees the notification target fine — sanity: notifications of others unaffected.
    const adminInbox = await admin.ok('GET', '/notifications');
    expect(adminInbox.notifications).toEqual([]);
  });
});
