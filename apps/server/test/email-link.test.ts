import { describe, expect, it } from 'vitest';
import type { Emailer, EmailMessage } from '../src/lib/email.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const sent: EmailMessage[] = [];
const emailer: Emailer = {
  send: async (message) => {
    sent.push(message);
  },
};
const { app } = await useTestApp({ emailer, env: { APP_URL: 'http://localhost:8080/' } });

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

describe('notification email links', () => {
  it('builds a well-formed issue link even with a trailing-slash APP_URL', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Linked' });
    sent.length = 0;
    await admin.ok('POST', `/issues/${issue.key}/comments`, { body: mentionDoc(member.id, 'Member') });
    const mail = sent.find((message) => message.to === 'member@example.com');
    expect(mail).toBeTruthy();
    expect(mail!.text).toContain('http://localhost:8080/issues/WEB-1');
    expect(mail!.text).not.toContain('//issues/WEB-1');
  });
});
