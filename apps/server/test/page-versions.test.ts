import { desc, eq } from 'drizzle-orm';
import { prosemirrorJSONToYXmlFragment } from 'y-prosemirror';
import { describe, expect, it } from 'vitest';
import { pageVersions, pages, users } from '../src/db/schema.ts';
import { collabContext, DOC_NAME_PREFIX } from '../src/lib/collab.ts';
import { docSchema } from '../src/lib/doc-schema.ts';
import { recordPageVersion } from '../src/lib/page-versions.ts';
import type { Client } from './helpers.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

async function saveDocument(client: Client, pageId: string, text: string) {
  const details = await client.ok('GET', `/pages/${pageId}`);
  const response = await client.call('PUT', `/pages/${pageId}/document`, {
    content: doc(text),
    version: details.document.version,
  });
  expect(response.status).toBe(200);
  return response.body;
}

async function versionRows(pageId: string) {
  return db
    .select()
    .from(pageVersions)
    .where(eq(pageVersions.pageId, pageId))
    .orderBy(desc(pageVersions.createdAt));
}

describe('page version history', () => {
  it('records, coalesces and separates versions by author and time', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    await admin.ok('POST', '/projects/WEB/members', { userId: member.id, role: 'member' });
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'History' });

    await saveDocument(admin, page.id, 'first');
    let rows = await versionRows(page.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.title).toBe('History');
    expect(rows[0]!.authorId).toBe(admin.id);

    // Identical content does not create a new version.
    await saveDocument(admin, page.id, 'first');
    expect(await versionRows(page.id)).toHaveLength(1);

    // Same author within 10 minutes coalesces into the existing row.
    await saveDocument(admin, page.id, 'second');
    rows = await versionRows(page.id);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0]!.content)).toContain('second');

    // A different author starts a new version.
    await saveDocument(member, page.id, 'third');
    rows = await versionRows(page.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.authorId).toBe(member.id);

    // A save after the 10 minute window starts a new version even for the same author.
    await db
      .update(pageVersions)
      .set({ createdAt: new Date(Date.now() - 11 * 60 * 1000) })
      .where(eq(pageVersions.pageId, page.id));
    await saveDocument(member, page.id, 'fourth');
    rows = await versionRows(page.id);
    expect(rows).toHaveLength(3);

    // Title-only changes are recorded through the page PATCH route.
    await admin.ok('PATCH', `/pages/${page.id}`, { title: 'Renamed' });
    rows = await versionRows(page.id);
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows[0]!.title).toBe('Renamed');
  });

  it('does not coalesce versions across different provenance', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Provenance split' });
    await recordPageVersion(db, {
      pageId: page.id,
      title: 'Provenance split',
      content: doc('human edit'),
      authorId: admin.id,
      via: null,
    });
    await recordPageVersion(db, {
      pageId: page.id,
      title: 'Provenance split',
      content: doc('agent edit'),
      authorId: admin.id,
      via: 'mcp:test',
    });
    const rows = await versionRows(page.id);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0]!.via).toBe('mcp:test');
    expect(rows.some((row) => row.via === null)).toBe(true);
  });

  it('records versions for collaborative saves', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Collab' });
    const [row] = await db.select().from(pages).where(eq(pages.id, page.id));
    const [user] = await db.select().from(users).where(eq(users.email, 'admin@example.com'));
    const context = await collabContext(
      app,
      { user: user!, sessionId: 'test-session', via: 'session' as const },
      row!.documentId,
    );
    const connection = await app.collab.openDirectConnection(`${DOC_NAME_PREFIX}${row!.documentId}`, context);
    await connection.transact((document) => {
      const fragment = document.getXmlFragment('default');
      fragment.delete(0, fragment.length);
      prosemirrorJSONToYXmlFragment(docSchema, doc('collab text'), fragment);
    });
    await connection.disconnect();
    const rows = await versionRows(page.id);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0]!.content)).toContain('collab text');
    expect(rows[0]!.authorId).toBe(user!.id);
  });

  it('keeps at most 200 versions per page', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Capped' });
    const base = new Date(Date.now() - 300 * 60 * 1000);
    await db.insert(pageVersions).values(
      Array.from({ length: 200 }, (_, index) => ({
        pageId: page.id,
        title: 'Capped',
        content: doc(`old ${index}`),
        contentHash: `hash-${index}`,
        authorId: admin.id,
        createdAt: new Date(base.getTime() + index * 1000),
      })),
    );
    await recordPageVersion(db, {
      pageId: page.id,
      title: 'Capped',
      content: doc('newest'),
      authorId: admin.id,
      force: true,
    });
    const rows = await versionRows(page.id);
    expect(rows).toHaveLength(200);
    expect(JSON.stringify(rows.at(-1)!.content)).toContain('old 2');
    expect(rows.some((row) => row.contentHash === 'hash-0')).toBe(false);
  });

  it('enforces access control on list and detail', async () => {
    const { admin, member, guest } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban', { visibility: 'private' });
    await admin.ok('POST', '/projects/WEB/members', { userId: member.id, role: 'viewer' });
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Private' });
    await saveDocument(admin, page.id, 'content');
    const list = await admin.ok('GET', `/pages/${page.id}/versions`);
    expect(list.versions).toHaveLength(1);
    expect(list.versions[0].author).toMatchObject({ id: admin.id, deleted: false });

    expect((await member.call('GET', `/pages/${page.id}/versions`)).status).toBe(200);
    const detail = await member.ok('GET', `/pages/${page.id}/versions/${list.versions[0].id}`);
    expect(JSON.stringify(detail.content)).toContain('content');
    // Private projects are invisible to non-members, so access denial surfaces as 404.
    expect((await guest.call('GET', `/pages/${page.id}/versions`)).status).toBe(404);
    expect((await guest.call('GET', `/pages/${page.id}/versions/${list.versions[0].id}`)).status).toBe(404);
  });

  it('restores a version with the current state saved first', async () => {
    const { admin, member, guest } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    await admin.ok('POST', '/projects/WEB/members', { userId: member.id, role: 'member' });
    await admin.ok('POST', '/projects/WEB/members', { userId: guest.id, role: 'viewer' });
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Original title' });
    await saveDocument(admin, page.id, 'original content');
    // Age the first version so the next save does not coalesce into it.
    await db
      .update(pageVersions)
      .set({ createdAt: new Date(Date.now() - 11 * 60 * 1000) })
      .where(eq(pageVersions.pageId, page.id));
    await saveDocument(admin, page.id, 'current content');
    await admin.ok('PATCH', `/pages/${page.id}`, { title: 'Current title' });
    const before = await versionRows(page.id);
    const original = before.find((row) => JSON.stringify(row.content).includes('original content'));
    expect(original).toBeTruthy();

    expect((await guest.call('POST', `/pages/${page.id}/versions/${original!.id}/restore`, {})).status).toBe(
      403,
    );
    const restored = await member.ok('POST', `/pages/${page.id}/versions/${original!.id}/restore`, {});
    expect(JSON.stringify(restored.content)).toContain('original content');

    const details = await admin.ok('GET', `/pages/${page.id}`);
    expect(JSON.stringify(details.document.content)).toContain('original content');
    expect(details.page.title).toBe('Original title');

    const after = await versionRows(page.id);
    expect(after.length).toBe(before.length + 2);
    expect(JSON.stringify(after[0]!.content)).toContain('original content');
    expect(JSON.stringify(after[1]!.content)).toContain('current content');
    expect(after[1]!.title).toBe('Current title');
  });

  it('rejects restore in archived projects and keeps versions through the trash round-trip', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Trashed' });
    await saveDocument(admin, page.id, 'versioned content');
    const countBefore = (await versionRows(page.id)).length;
    expect(countBefore).toBeGreaterThan(0);

    await admin.ok('DELETE', `/pages/${page.id}`);
    const trash = await admin.ok('GET', '/projects/WEB/trash');
    await admin.ok('POST', `/projects/WEB/trash/${trash.items[0].id}/restore`, {});
    expect(await versionRows(page.id)).toHaveLength(countBefore);

    await admin.ok('PATCH', '/projects/WEB', { archived: true });
    const versions = await versionRows(page.id);
    const denied = await admin.call('POST', `/pages/${page.id}/versions/${versions[0]!.id}/restore`, {});
    expect(denied.body.error.code).toBe('PROJECT_ARCHIVED');
  });
});
