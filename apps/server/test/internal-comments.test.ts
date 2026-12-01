import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

const doc = (...paras: string[]) => ({
  type: 'doc',
  content: paras.map((text) => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  })),
});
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
const linksDoc = (links: { href: string; label: string }[]) => ({
  type: 'doc',
  content: links.map(({ href, label }) => ({
    type: 'paragraph',
    content: [{ type: 'text', text: label, marks: [{ type: 'link', attrs: { href } }] }],
  })),
});

async function setupProjectWithGuest() {
  const team = await setupTeam(app);
  await createProject(team.admin, 'WEB');
  await team.admin.ok('POST', '/projects/WEB/members', { userId: team.guest.id, role: 'member' });
  return team;
}

describe('internal comments', () => {
  it('hides internal comments from guests and keeps visibility immutable', async () => {
    const { admin, member, guest } = await setupProjectWithGuest();
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'A' });

    const internal = await member.ok('POST', `/issues/${issue.key}/comments`, {
      body: doc('secret'),
      internal: true,
    });
    expect(internal.internal).toBe(true);
    const normal = await guest.ok('POST', `/issues/${issue.key}/comments`, { body: doc('public') });
    expect(normal.internal).toBe(false);

    const memberList = await member.ok('GET', `/issues/${issue.key}/comments`);
    expect(memberList.comments.map((c: { id: string }) => c.id).sort()).toEqual(
      [internal.id, normal.id].sort(),
    );
    const guestList = await guest.ok('GET', `/issues/${issue.key}/comments`);
    expect(guestList.comments.map((c: { id: string }) => c.id)).toEqual([normal.id]);
    expect(guestList.comments[0].internal).toBe(false);

    const deniedPost = await guest.call('POST', `/issues/${issue.key}/comments`, {
      body: doc('guest secret'),
      internal: true,
    });
    expect(deniedPost.status).toBe(403);
    expect(deniedPost.body.error.code).toBe('FORBIDDEN');

    const patch = await guest.call('PATCH', `/issues/${issue.key}/comments/${internal.id}`, {
      body: doc('edited'),
    });
    expect(patch.status).toBe(404);
    const remove = await guest.call('DELETE', `/issues/${issue.key}/comments/${internal.id}`);
    expect(remove.status).toBe(404);

    const updated = await member.ok('PATCH', `/issues/${issue.key}/comments/${internal.id}`, {
      body: doc('still secret'),
      internal: false,
    });
    expect(updated.internal).toBe(true);
    const adminList = await admin.ok('GET', `/issues/${issue.key}/comments`);
    expect(adminList.comments.find((c: { id: string }) => c.id === internal.id).internal).toBe(true);
  });

  it('excludes guests from internal comment and mention notifications on create and edit', async () => {
    const { admin, member, guest } = await setupProjectWithGuest();
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'A' });
    await member.ok('PUT', `/issues/${issue.key}/watch`, { watched: true });
    await guest.ok('PUT', `/issues/${issue.key}/watch`, { watched: true });

    const internal = await admin.ok('POST', `/issues/${issue.key}/comments`, {
      body: mentionDoc(guest.id, 'Guest'),
      internal: true,
    });
    expect((await guest.ok('GET', '/notifications')).notifications).toEqual([]);
    const memberInbox = await member.ok('GET', '/notifications');
    expect(memberInbox.notifications.map((n: { type: string }) => n.type)).toEqual(['comment']);

    await admin.ok('PATCH', `/issues/${issue.key}/comments/${internal.id}`, {
      body: mentionDoc(member.id, 'Member'),
    });
    const memberAfterEdit = await member.ok('GET', '/notifications?type=mention');
    expect(memberAfterEdit.notifications).toHaveLength(1);
    expect((await guest.ok('GET', '/notifications')).notifications).toEqual([]);

    await admin.ok('POST', `/issues/${issue.key}/comments`, { body: doc('normal') });
    const guestInbox = await guest.ok('GET', '/notifications?type=comment');
    expect(guestInbox.notifications).toHaveLength(1);
  });

  it('hides internal-comment backlinks and mentioned pages from guests', async () => {
    const { admin, member, guest } = await setupProjectWithGuest();
    const source = await admin.ok('POST', '/projects/WEB/issues', { title: 'Source' });
    const target = await admin.ok('POST', '/projects/WEB/issues', { title: 'Target' });
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Spec' });

    await member.ok('POST', `/issues/${source.key}/comments`, {
      body: {
        type: 'doc',
        content: [
          ...doc(`see ${target.key}`).content,
          ...linksDoc([{ href: `/wiki/${page.id}`, label: 'spec' }]).content,
        ],
      },
      internal: true,
    });

    const memberTarget = await member.ok('GET', `/issues/${target.key}`);
    expect(memberTarget.backlinks.some((b: { kind: string }) => b.kind === 'comment')).toBe(true);
    const guestTarget = await guest.ok('GET', `/issues/${target.key}`);
    expect(guestTarget.backlinks.some((b: { kind: string }) => b.kind === 'comment')).toBe(false);

    const memberPage = await member.ok('GET', `/pages/${page.id}`);
    expect(memberPage.backlinks.some((b: { kind: string }) => b.kind === 'comment')).toBe(true);
    const guestPage = await guest.ok('GET', `/pages/${page.id}`);
    expect(guestPage.backlinks.some((b: { kind: string }) => b.kind === 'comment')).toBe(false);

    const memberSource = await member.ok('GET', `/issues/${source.key}`);
    expect(memberSource.pages.some((p: { pageId: string }) => p.pageId === page.id)).toBe(true);
    const guestSource = await guest.ok('GET', `/issues/${source.key}`);
    expect(guestSource.pages.some((p: { pageId: string }) => p.pageId === page.id)).toBe(false);

    void admin;
  });

  it('filters internal comment activity for guests', async () => {
    const { admin, member, guest } = await setupProjectWithGuest();
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'A' });
    await admin.ok('POST', `/issues/${issue.key}/comments`, { body: doc('public') });
    await admin.ok('POST', `/issues/${issue.key}/comments`, { body: doc('secret'), internal: true });

    const memberActivity = await member.ok('GET', `/issues/${issue.key}/activity`);
    const memberCreates = memberActivity.activity.filter(
      (a: { action: string }) => a.action === 'comment.created',
    );
    expect(memberCreates).toHaveLength(2);
    expect(memberCreates.some((a: { payload: { internal?: boolean } }) => a.payload.internal === true)).toBe(
      true,
    );

    const guestActivity = await guest.ok('GET', `/issues/${issue.key}/activity`);
    const guestCreates = guestActivity.activity.filter(
      (a: { action: string }) => a.action === 'comment.created',
    );
    expect(guestCreates).toHaveLength(1);
    expect(guestCreates[0].payload.internal).not.toBe(true);
  });
});
