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
const linksDoc = (links: { href: string; label: string }[]) => ({
  type: 'doc',
  content: links.map(({ href, label }) => ({
    type: 'paragraph',
    content: [{ type: 'text', text: label, marks: [{ type: 'link', attrs: { href } }] }],
  })),
});

describe('backlink project privacy', () => {
  it('hides backlinks from projects the viewer cannot access', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'PUB', 'kanban', { visibility: 'workspace' });
    await createProject(admin, 'PRIV', 'kanban', { visibility: 'private' });
    const pub = await admin.ok('POST', '/projects/PUB/issues', { title: 'Public issue' });
    const pubPage = await admin.ok('POST', '/projects/PUB/pages', { title: 'Public page' });

    // Private sources mentioning the public issue and linking the public page.
    const privIssue = await admin.ok('POST', '/projects/PRIV/issues', {
      title: 'Secret issue',
      content: doc(`see PUB-1 for details`),
    });
    await admin.ok('POST', `/issues/${privIssue.key}/comments`, { body: doc('again PUB-1 here') });
    await admin.ok('POST', '/projects/PRIV/pages', { title: 'Secret page' });
    const privPages = await admin.ok('GET', '/projects/PRIV/pages');
    const privPage = privPages.pages.find((p: { title: string }) => p.title === 'Secret page');
    await admin.ok('PUT', `/pages/${privPage.id}/document`, {
      content: linksDoc([
        { href: `/wiki/${pubPage.id}`, label: 'public page' },
        { href: `/issues/${pub.key}`, label: 'public issue' },
      ]),
      version: 1,
    });

    // The admin still sees every backlink.
    const adminIssue = await admin.ok('GET', `/issues/${pub.key}`);
    expect((adminIssue.backlinks as { kind: string }[]).length).toBeGreaterThanOrEqual(3);
    const adminPage = await admin.ok('GET', `/pages/${pubPage.id}`);
    expect(adminPage.backlinks).toHaveLength(1);

    // The member (not in PRIV) sees nothing from the private project.
    const memberIssue = await member.ok('GET', `/issues/${pub.key}`);
    expect(memberIssue.backlinks).toEqual([]);
    const memberPage = await member.ok('GET', `/pages/${pubPage.id}`);
    expect(memberPage.backlinks).toEqual([]);
  });

  it('still shows backlinks from accessible projects', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'PUB', 'kanban', { visibility: 'workspace' });
    const pub = await admin.ok('POST', '/projects/PUB/issues', { title: 'Public issue' });
    await admin.ok('POST', '/projects/PUB/issues', {
      title: 'Other public',
      content: doc(`refers to ${pub.key}`),
    });

    const memberIssue = await member.ok('GET', `/issues/${pub.key}`);
    expect(memberIssue.backlinks).toHaveLength(1);
    expect(memberIssue.backlinks[0]).toMatchObject({ kind: 'issue_document', issueKey: 'PUB-2' });
  });
});
