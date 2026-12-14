import { describe, expect, it } from 'vitest';
import type { Emailer, EmailMessage } from '../src/lib/email.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const sent: EmailMessage[] = [];
const emailer: Emailer = {
  send: async (message) => {
    sent.push(message);
  },
};
const { app } = await useTestApp({ emailer });

const mentionDoc = (userId: string, label: string) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'mention', attrs: { id: userId, label } },
        { type: 'text', text: ' please look' },
      ],
    },
  ],
});

describe('email notification preferences', () => {
  it('defaults to mention/comment/assigned on and issueUpdated off, and merges partial patches', async () => {
    const { member } = await setupTeam(app);
    const before = await member.ok('GET', '/auth/me');
    expect(before.user.emailNotifications).toEqual({
      mention: true,
      comment: true,
      assigned: true,
      issueUpdated: false,
      due: true,
    });

    const enabled = await member.ok('PATCH', '/auth/me', { emailNotifications: { issueUpdated: true } });
    expect(enabled.user.emailNotifications).toEqual({
      mention: true,
      comment: true,
      assigned: true,
      issueUpdated: true,
      due: true,
    });
    const merged = await member.ok('PATCH', '/auth/me', { emailNotifications: { mention: false } });
    expect(merged.user.emailNotifications).toEqual({
      mention: false,
      comment: true,
      assigned: true,
      issueUpdated: true,
      due: true,
    });
  });

  it('suppresses an opted-out mention email but keeps the in-app notification', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await member.ok('PATCH', '/auth/me', { emailNotifications: { mention: false } });
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Task' });

    sent.length = 0;
    await admin.ok('POST', `/issues/${issue.key}/comments`, { body: mentionDoc(member.id, 'Member') });

    const inbox = await member.ok('GET', '/notifications?type=mention');
    expect(inbox.notifications).toHaveLength(1);
    expect(sent.filter((message) => message.to === 'member@example.com')).toHaveLength(0);
  });

  it('keeps issue.updated email off by default, sends it when enabled, throttles repeats, and links settings', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Task' });
    await member.ok('PUT', `/issues/${issue.key}/watch`, { watched: true });

    sent.length = 0;
    await admin.ok('PATCH', `/issues/${issue.key}`, { title: 'Renamed once' });
    expect(sent.filter((message) => message.to === 'member@example.com')).toHaveLength(0);

    await member.ok('PATCH', '/auth/me', { emailNotifications: { issueUpdated: true } });
    const second = await admin.ok('POST', '/projects/WEB/issues', { title: 'Second task' });
    await member.ok('PUT', `/issues/${second.key}/watch`, { watched: true });
    sent.length = 0;
    await admin.ok('PATCH', `/issues/${second.key}`, { title: 'Renamed twice' });
    const first = sent.filter((message) => message.to === 'member@example.com');
    expect(first).toHaveLength(1);
    expect(first[0]!.text).toContain('http://localhost:8080/profile');

    await admin.ok('PATCH', `/issues/${second.key}`, { priority: 'high' });
    expect(sent.filter((message) => message.to === 'member@example.com')).toHaveLength(1);
    const inbox = await member.ok('GET', '/notifications?type=issue.updated');
    expect(inbox.notifications.length).toBeGreaterThanOrEqual(3);
  });
});
