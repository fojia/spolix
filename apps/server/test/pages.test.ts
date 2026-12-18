import { and, asc, eq, isNull } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { pages as pagesTable } from '../src/db/schema.ts';
import { extractRefs } from '../src/lib/refs.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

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

const pageRefDoc = (pageId: string) => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'pageRef', attrs: { pageId } },
        { type: 'text', text: ' ' },
      ],
    },
  ],
});

async function expectNoPageCycles(projectId: string) {
  const rows = await db
    .select({ id: pagesTable.id, parentId: pagesTable.parentId })
    .from(pagesTable)
    .where(eq(pagesTable.projectId, projectId));
  const byId = new Map(rows.map((row) => [row.id, row.parentId]));
  for (const row of rows) {
    const seen = new Set([row.id]);
    let cursor = row.parentId;
    while (cursor) {
      expect(seen.has(cursor)).toBe(false);
      seen.add(cursor);
      cursor = byId.get(cursor) ?? null;
    }
  }
}

describe('wiki pages', () => {
  it('creates, lists, updates and deletes pages', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');

    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Home', icon: '🏠' });
    expect(page.title).toBe('Home');
    expect(page.projectId).toBeTruthy();

    const list = await admin.ok('GET', '/projects/WEB/pages');
    expect(list.pages).toHaveLength(1);
    expect(list.pages[0].id).toBe(page.id);

    const updated = await admin.ok('PATCH', `/pages/${page.id}`, { title: 'Welcome', icon: null });
    expect(updated.title).toBe('Welcome');
    expect(updated.icon).toBeNull();

    const details = await admin.ok('GET', `/pages/${page.id}`);
    expect(details.page.title).toBe('Welcome');
    expect(details.document.version).toBe(1);
    expect(details.projectKey).toBe('WEB');

    await admin.ok('DELETE', `/pages/${page.id}`);
    const after = await admin.ok('GET', '/projects/WEB/pages');
    expect(after.pages).toHaveLength(0);
    expect((await admin.call('GET', `/pages/${page.id}`)).status).toBe(404);
  });

  it('builds a hierarchy and rejects cycles', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');

    const parent = await admin.ok('POST', '/projects/WEB/pages', { title: 'Parent' });
    const child = await admin.ok('POST', '/projects/WEB/pages', { title: 'Child', parentId: parent.id });
    const grandchild = await admin.ok('POST', '/projects/WEB/pages', {
      title: 'Grandchild',
      parentId: child.id,
    });
    expect(grandchild.parentId).toBe(child.id);

    // Moving a page under its own descendant creates a cycle → rejected.
    for (const descendantId of [child.id, grandchild.id]) {
      const cyclic = await admin.call('PATCH', `/pages/${parent.id}`, { parentId: descendantId });
      expect(cyclic.status).toBe(400);
    }
    // Moving under itself is rejected too.
    const self = await admin.call('PATCH', `/pages/${parent.id}`, { parentId: parent.id });
    expect(self.status).toBe(400);

    // Re-parenting to the root works.
    const moved = await admin.ok('PATCH', `/pages/${grandchild.id}`, { parentId: null });
    expect(moved.parentId).toBeNull();

    // A page from another project cannot be a parent.
    await createProject(admin, 'OPS');
    const foreign = await admin.ok('POST', '/projects/OPS/pages', { title: 'Foreign' });
    const badParent = await admin.call('PATCH', `/pages/${parent.id}`, { parentId: foreign.id });
    expect(badParent.status).toBe(400);
  });

  it('saves page documents with optimistic locking', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Doc' });

    const saved = await member.ok('PUT', `/pages/${page.id}/document`, {
      content: doc('version one'),
      version: 1,
    });
    expect(saved.version).toBe(2);

    // Stale version → conflict.
    const conflict = await admin.call('PUT', `/pages/${page.id}/document`, {
      content: doc('stale'),
      version: 1,
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('VERSION_CONFLICT');

    const details = await admin.ok('GET', `/pages/${page.id}`);
    expect(details.document.version).toBe(2);
  });

  it('tracks backlinks between pages and issues in both directions', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Bug' });
    const pageA = await admin.ok('POST', '/projects/WEB/pages', { title: 'Page A' });
    const pageB = await admin.ok('POST', '/projects/WEB/pages', { title: 'Page B' });

    // Page A links to the issue and to page B via /wiki/ links.
    await admin.ok('PUT', `/pages/${pageA.id}/document`, {
      content: linksDoc([
        { href: `/issues/${issue.key}`, label: 'the bug' },
        { href: `/wiki/${pageB.id}`, label: 'page b' },
      ]),
      version: 1,
    });
    // Issue description links back to page A.
    await admin.ok('PUT', `/issues/${issue.key}/document`, {
      content: linksDoc([{ href: `/wiki/${pageA.id}`, label: 'see page a' }]),
      version: 1,
    });

    const issueDetails = await admin.ok('GET', `/issues/${issue.key}`);
    const issueBacklinks = issueDetails.backlinks as {
      kind: string;
      pageId: string | null;
      issueKey: string | null;
    }[];
    expect(issueBacklinks).toHaveLength(1);
    expect(issueBacklinks[0]).toMatchObject({ kind: 'page_document', pageId: pageA.id });

    const pageBDetails = await admin.ok('GET', `/pages/${pageB.id}`);
    expect(pageBDetails.backlinks).toHaveLength(1);
    expect(pageBDetails.backlinks[0]).toMatchObject({
      kind: 'page_document',
      pageId: pageA.id,
      pageTitle: 'Page A',
    });

    const pageADetails = await admin.ok('GET', `/pages/${pageA.id}`);
    const pageABacklinks = pageADetails.backlinks as { kind: string; issueKey: string | null }[];
    expect(pageABacklinks).toHaveLength(1);
    expect(pageABacklinks[0]).toMatchObject({ kind: 'issue_document', issueKey: issue.key });
  });

  it('stores page references from the initial issue description', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Linked from creation' });
    const issue = await admin.ok('POST', '/projects/WEB/issues', {
      title: 'Created with a page link',
      content: linksDoc([{ href: `/wiki/${page.id}`, label: 'creation spec' }]),
    });

    const pageDetails = await admin.ok('GET', `/pages/${page.id}`);
    expect(pageDetails.backlinks).toHaveLength(1);
    expect(pageDetails.backlinks[0]).toMatchObject({ kind: 'issue_document', issueKey: issue.key });
  });

  it('notifies users mentioned in page documents', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Notes' });

    await member.ok('PUT', `/pages/${page.id}/document`, {
      content: doc('@Admin take a look'),
      version: 1,
    });
    const inbox = await admin.ok('GET', '/notifications');
    expect(inbox.unread).toBe(1);
    expect(inbox.notifications[0]).toMatchObject({ type: 'mention' });
    expect((inbox.notifications[0].data as { pageId?: string }).pageId).toBe(page.id);
  });

  it('appends new pages last and reorders siblings by position', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');

    const a = await admin.ok('POST', '/projects/WEB/pages', { title: 'A' });
    const b = await admin.ok('POST', '/projects/WEB/pages', { title: 'B' });
    const c = await admin.ok('POST', '/projects/WEB/pages', { title: 'C' });

    let list = await admin.ok('GET', '/projects/WEB/pages');
    expect(list.pages.map((p: { id: string }) => p.id)).toEqual([a.id, b.id, c.id]);
    expect(list.pages.map((p: { position: number }) => p.position)).toEqual([0, 1, 2]);

    // Reorder within the same sibling set.
    const moved = await admin.ok('PATCH', `/pages/${c.id}`, { position: 0 });
    expect(moved.position).toBe(0);
    list = await admin.ok('GET', '/projects/WEB/pages');
    expect(list.pages.map((p: { id: string }) => p.id)).toEqual([c.id, a.id, b.id]);
    expect(list.pages.map((p: { position: number }) => p.position)).toEqual([0, 1, 2]);
  });

  it('moving to another parent renumbers both sibling sets densely', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');

    const p1 = await admin.ok('POST', '/projects/WEB/pages', { title: 'P1' });
    const p2 = await admin.ok('POST', '/projects/WEB/pages', { title: 'P2' });
    const x = await admin.ok('POST', '/projects/WEB/pages', { title: 'X', parentId: p1.id });
    const y = await admin.ok('POST', '/projects/WEB/pages', { title: 'Y', parentId: p1.id });
    const z = await admin.ok('POST', '/projects/WEB/pages', { title: 'Z', parentId: p2.id });

    // Move x from p1 to p2 at index 0.
    const moved = await admin.ok('PATCH', `/pages/${x.id}`, { parentId: p2.id, position: 0 });
    expect(moved.parentId).toBe(p2.id);
    expect(moved.position).toBe(0);

    const list = await admin.ok('GET', '/projects/WEB/pages');
    const under = (pid: string) =>
      list.pages
        .filter((p: { parentId: string | null }) => p.parentId === pid)
        .sort((a: { position: number }, b: { position: number }) => a.position - b.position);
    expect(under(p1.id).map((p: { id: string }) => p.id)).toEqual([y.id]);
    expect(under(p1.id).map((p: { position: number }) => p.position)).toEqual([0]);
    expect(under(p2.id).map((p: { id: string }) => p.id)).toEqual([x.id, z.id]);
    expect(under(p2.id).map((p: { position: number }) => p.position)).toEqual([0, 1]);
  });

  it('deleting a page removes its whole subtree and documents', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');

    const parent = await admin.ok('POST', '/projects/WEB/pages', { title: 'Parent' });
    const child = await admin.ok('POST', '/projects/WEB/pages', { title: 'Child', parentId: parent.id });
    const grand = await admin.ok('POST', '/projects/WEB/pages', {
      title: 'Grand',
      parentId: child.id,
    });
    const other = await admin.ok('POST', '/projects/WEB/pages', { title: 'Other' });

    await admin.ok('DELETE', `/pages/${parent.id}`);
    const list = await admin.ok('GET', '/projects/WEB/pages');
    expect(list.pages.map((p: { id: string }) => p.id)).toEqual([other.id]);
    for (const id of [parent.id, child.id, grand.id])
      expect((await admin.call('GET', `/pages/${id}`)).status).toBe(404);
  });

  it('creates a page with initial document content', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');

    const page = await admin.ok('POST', '/projects/WEB/pages', {
      title: 'Spec',
      content: doc('hello', 'world'),
    });
    const details = await admin.ok('GET', `/pages/${page.id}`);
    expect(details.document.content).toEqual(doc('hello', 'world'));

    const invalid = await admin.call('POST', '/projects/WEB/pages', {
      title: 'Bad',
      content: { type: 'doc', content: [{ type: 'bogus' }] },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toEqual({ code: 'VALIDATION_ERROR', details: { field: 'content' } });
  });

  it('serializes opposite concurrent parent moves without 500s or cycles', async () => {
    const { admin } = await setupTeam(app);
    const details = await createProject(admin, 'WEB');
    const first = await admin.ok('POST', '/projects/WEB/pages', { title: 'P1' });
    const second = await admin.ok('POST', '/projects/WEB/pages', { title: 'P2' });

    for (let round = 0; round < 20; round++) {
      await admin.ok('PATCH', `/pages/${first.id}`, { parentId: null });
      await admin.ok('PATCH', `/pages/${second.id}`, { parentId: null });
      const [moveFirst, moveSecond] = await Promise.all([
        admin.call('PATCH', `/pages/${first.id}`, { parentId: second.id }),
        admin.call('PATCH', `/pages/${second.id}`, { parentId: first.id }),
      ]);
      expect(moveFirst.status).not.toBe(500);
      expect(moveSecond.status).not.toBe(500);
      const responses = [moveFirst, moveSecond];
      const successes = responses.filter((r) => r.status === 200);
      expect(successes.length).toBeLessThanOrEqual(1);
      for (const response of responses) {
        if (response.status !== 200) {
          expect(response.status).toBe(400);
          expect(response.body.error).toEqual({ code: 'VALIDATION_ERROR', details: { field: 'parentId' } });
        }
      }
      await expectNoPageCycles(details.project.id);
    }
  }, 20000);

  it('keeps sibling positions dense during concurrent reorders', async () => {
    const { admin } = await setupTeam(app);
    const details = await createProject(admin, 'WEB');
    const rows = await Promise.all(
      Array.from({ length: 5 }, (_, i) => admin.ok('POST', '/projects/WEB/pages', { title: `P${i}` })),
    );

    for (let round = 0; round < 10; round++) {
      const responses = await Promise.all(
        rows.map((row) =>
          admin.call('PATCH', `/pages/${row.id}`, { position: Math.floor(Math.random() * rows.length) }),
        ),
      );
      expect(responses.map((r) => r.status)).toEqual(rows.map(() => 200));
    }

    const roots = await db
      .select({ position: pagesTable.position })
      .from(pagesTable)
      .where(and(eq(pagesTable.projectId, details.project.id), isNull(pagesTable.parentId)))
      .orderBy(asc(pagesTable.position));
    expect(roots.map((r) => r.position)).toEqual([0, 1, 2, 3, 4]);
    expect(new Set(roots.map((r) => r.position)).size).toBe(rows.length);
  }, 15000);

  it('enforces project permissions on pages', async () => {
    const { admin, guest } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Secret' });

    // Guest is not a project member and the project is private → no access.
    expect((await guest.call('GET', `/pages/${page.id}`)).status).toBe(404);
    expect((await guest.call('GET', '/projects/WEB/pages')).status).toBe(404);
    expect((await guest.call('POST', '/projects/WEB/pages', { title: 'Nope' })).status).toBe(404);
  });

  it('links issues and pages and resolves sources', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Bug' });
    const linked = await admin.ok('POST', '/projects/WEB/pages', { title: 'Notes', icon: '📝' });
    const mentioned = await admin.ok('POST', '/projects/WEB/pages', { title: 'Spec' });
    const mentioning = await admin.ok('POST', '/projects/WEB/pages', { title: 'Retro' });

    // Linking is idempotent.
    await admin.ok('POST', `/issues/${issue.key}/pages`, { pageId: linked.id });
    await admin.ok('POST', `/issues/${issue.key}/pages`, { pageId: linked.id });

    // A pageRef chip in the description marks the page as mentioned here.
    await admin.ok('PUT', `/issues/${issue.key}/document`, {
      content: pageRefDoc(mentioned.id),
      version: 1,
    });
    // A page whose document references the issue key marks it as mentioning this issue.
    await admin.ok('PUT', `/pages/${mentioning.id}/document`, {
      content: doc(`see ${issue.key}`),
      version: 1,
    });

    const details = await admin.ok('GET', `/issues/${issue.key}`);
    const byId = Object.fromEntries(
      (details.pages as { pageId: string; sources: string[] }[]).map((p) => [p.pageId, p]),
    );
    expect(byId[linked.id]).toMatchObject({ title: 'Notes', icon: '📝', sources: ['linked'] });
    expect(byId[mentioned.id]?.sources).toEqual(['mentioned']);
    expect(byId[mentioning.id]?.sources).toEqual(['mentions']);
    // Page backlinks stay in the API even though the UI moves them to the Pages section.
    expect((details.backlinks as { kind: string }[]).filter((b) => b.kind === 'page_document')).toHaveLength(
      1,
    );

    const pageDetails = await admin.ok('GET', `/pages/${linked.id}`);
    expect(pageDetails.linkedIssues).toEqual([{ key: issue.key, title: 'Bug' }]);

    const summary = await admin.ok('GET', `/pages/${mentioned.id}/summary`);
    expect(summary).toMatchObject({ id: mentioned.id, title: 'Spec', icon: null, projectKey: 'WEB' });
    await admin.ok('DELETE', `/pages/${mentioned.id}`);
    expect((await admin.call('GET', `/pages/${mentioned.id}/summary`)).status).toBe(404);

    await admin.ok('DELETE', `/issues/${issue.key}/pages/${linked.id}`);
    const after = await admin.ok('GET', `/issues/${issue.key}`);
    expect((after.pages as { pageId: string }[]).map((p) => p.pageId)).not.toContain(linked.id);
  });

  it('enforces write access and page visibility for issue page links', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB', 'scrum', { visibility: 'private' });
    await admin.ok('POST', '/projects/WEB/members', { userId: member.id, role: 'viewer' });
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Bug' });
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Notes' });

    // A project viewer cannot link pages to the issue.
    expect((await member.call('POST', `/issues/${issue.key}/pages`, { pageId: page.id })).status).toBe(403);

    // Promote to member: writing the issue is fine, but the page must be visible too.
    await admin.ok('POST', '/projects/WEB/members', { userId: member.id, role: 'member' });
    await createProject(admin, 'OPS', 'scrum', { visibility: 'private' });
    const foreign = await admin.ok('POST', '/projects/OPS/pages', { title: 'Secret' });
    const rejected = await member.call('POST', `/issues/${issue.key}/pages`, { pageId: foreign.id });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error.code).toBe('INVALID_REFERENCE');

    await member.ok('POST', `/issues/${issue.key}/pages`, { pageId: page.id });
    const details = await member.ok('GET', `/issues/${issue.key}`);
    // The linked page is in WEB which the member can view → listed.
    expect((details.pages as { pageId: string }[]).map((p) => p.pageId)).toEqual([page.id]);
    // Linking the hidden page still does not leak it into the response.
    await admin.ok('POST', `/issues/${issue.key}/pages`, { pageId: foreign.id });
    const hidden = await member.ok('GET', `/issues/${issue.key}`);
    expect((hidden.pages as { pageId: string }[]).map((p) => p.pageId)).toEqual([page.id]);
  });

  it('collects pageRef nodes into page ids', () => {
    const pageId = '11111111-2222-3333-4444-555555555555';
    const refs = extractRefs(
      {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'pageRef', attrs: { pageId } }] }],
      },
      [],
    );
    expect([...refs.pageIds]).toEqual([pageId]);
  });
});
