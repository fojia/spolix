import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { prosemirrorJSONToYDoc, prosemirrorJSONToYXmlFragment, yDocToProsemirrorJSON } from 'y-prosemirror';
import { documents, issues, users } from '../src/db/schema.ts';
import { collabContext, DOC_NAME_PREFIX } from '../src/lib/collab.ts';
import { docSchema } from '../src/lib/doc-schema.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

const doc = (...paras: string[]) => ({
  type: 'doc',
  content: paras.map((text) => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  })),
});

describe('collaborative editing (Yjs)', () => {
  it('round-trips ProseMirror JSON through the shared schema', () => {
    const content = doc('hello', 'world');
    const ydoc = prosemirrorJSONToYDoc(docSchema, content, 'default');
    expect(yDocToProsemirrorJSON(ydoc, 'default')).toEqual(content);
  });

  it('persists Yjs edits into documents.content/ydoc and reloads them', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Task' });
    const [row] = await db.select().from(issues).where(eq(issues.id, issue.id));
    const [user] = await db.select().from(users).where(eq(users.email, 'admin@example.com'));
    const documentId = row!.documentId;

    const hocuspocus = app.collab;
    const context = await collabContext(
      app,
      { user: user!, sessionId: 'test-session', via: 'session' as const },
      documentId,
    );

    const connection = await hocuspocus.openDirectConnection(`${DOC_NAME_PREFIX}${documentId}`, context);
    await connection.transact((document) => {
      const fragment = document.getXmlFragment('default');
      fragment.delete(0, fragment.length);
      prosemirrorJSONToYXmlFragment(docSchema, doc('edited via yjs'), fragment);
    });
    await connection.disconnect();

    const [stored] = await db.select().from(documents).where(eq(documents.id, documentId));
    expect(stored!.ydoc).toBeTruthy();
    expect(stored!.version).toBe(2);
    expect(stored!.contentText).toContain('edited via yjs');
    expect(JSON.stringify(stored!.content)).toContain('edited via yjs');

    // A second load reads the persisted Yjs state, not the JSON column.
    const again = await hocuspocus.openDirectConnection(`${DOC_NAME_PREFIX}${documentId}`, context);
    let seen: unknown = null;
    await again.transact((document) => {
      seen = yDocToProsemirrorJSON(document, 'default');
    });
    await again.disconnect();
    expect(JSON.stringify(seen)).toContain('edited via yjs');
  });

  it('does not persist or version a trailing-empty-paragraph normalization', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const listDoc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'intro' }] },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'item' }] }] },
          ],
        },
      ],
    };
    const page = await admin.ok('POST', '/projects/WEB/pages', {
      title: 'Normalized page',
      content: listDoc,
    });
    const details = await admin.ok('GET', `/pages/${page.id}`);
    const [user] = await db.select().from(users).where(eq(users.email, 'admin@example.com'));
    const documentId = details.document.documentId;
    const context = await collabContext(
      app,
      { user: user!, sessionId: 'test-session', via: 'session' as const },
      documentId,
    );

    const connection = await app.collab.openDirectConnection(`${DOC_NAME_PREFIX}${documentId}`, context);
    await connection.transact((document) => {
      const fragment = document.getXmlFragment('default');
      fragment.delete(0, fragment.length);
      prosemirrorJSONToYXmlFragment(
        docSchema,
        { ...listDoc, content: [...listDoc.content, { type: 'paragraph' }] },
        fragment,
      );
    });
    await connection.disconnect();

    const after = await admin.ok('GET', `/pages/${page.id}`);
    expect(after.document.version).toBe(details.document.version);
    expect(after.document.content).toEqual(listDoc);
    const versions = await admin.ok('GET', `/pages/${page.id}/versions`);
    expect(versions.versions).toHaveLength(1);
  });

  it('REST issue document save uses the collaborative document state', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Task' });
    let details = await admin.ok('GET', `/issues/${issue.key}`);
    const [user] = await db.select().from(users).where(eq(users.email, 'admin@example.com'));
    const documentId = details.document.documentId;
    const context = await collabContext(
      app,
      { user: user!, sessionId: 'test-session', via: 'session' as const },
      documentId,
    );
    const first = await app.collab.openDirectConnection(`${DOC_NAME_PREFIX}${documentId}`, context);
    await first.transact((document) => {
      const fragment = document.getXmlFragment('default');
      fragment.delete(0, fragment.length);
      prosemirrorJSONToYXmlFragment(docSchema, doc('AAAA'), fragment);
    });
    await first.disconnect();
    details = await admin.ok('GET', `/issues/${issue.key}`);
    const put = await admin.call('PUT', `/issues/${issue.key}/document`, {
      content: doc('BBBB'),
      version: details.document.version,
    });
    expect(put.status).toBe(200);
    expect(put.body.version).toBe(details.document.version + 1);
    const again = await app.collab.openDirectConnection(`${DOC_NAME_PREFIX}${documentId}`, context);
    let seen: unknown;
    await again.transact((document) => {
      seen = yDocToProsemirrorJSON(document, 'default');
    });
    await again.disconnect();
    expect(JSON.stringify(seen)).toContain('BBBB');
    expect(JSON.stringify(seen)).not.toContain('AAAA');
    const after = await admin.ok('GET', `/issues/${issue.key}`);
    expect(JSON.stringify(after.document.content)).toContain('BBBB');
  });

  it('rejects stale versions and schema-invalid content without changing the document', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Task' });
    const details = await admin.ok('GET', `/issues/${issue.key}`);
    const original = details.document.content;
    const stale = await admin.call('PUT', `/issues/${issue.key}/document`, {
      content: doc('stale'),
      version: details.document.version + 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    const invalid = await admin.call('PUT', `/issues/${issue.key}/document`, {
      content: { type: 'doc', content: [{ type: 'bogus' }] },
      version: details.document.version,
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
    const after = await admin.ok('GET', `/issues/${issue.key}`);
    expect(after.document.content).toEqual(original);
    expect(after.document.version).toBe(details.document.version);
  });

  it('REST page document save uses the collaborative document state', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Page' });
    let details = await admin.ok('GET', `/pages/${page.id}`);
    const [user] = await db.select().from(users).where(eq(users.email, 'admin@example.com'));
    const documentId = details.document.documentId;
    const context = await collabContext(
      app,
      { user: user!, sessionId: 'test-session', via: 'session' as const },
      documentId,
    );
    const first = await app.collab.openDirectConnection(`${DOC_NAME_PREFIX}${documentId}`, context);
    await first.transact((document) => {
      const fragment = document.getXmlFragment('default');
      fragment.delete(0, fragment.length);
      prosemirrorJSONToYXmlFragment(docSchema, doc('AAAA'), fragment);
    });
    await first.disconnect();
    details = await admin.ok('GET', `/pages/${page.id}`);
    const put = await admin.call('PUT', `/pages/${page.id}/document`, {
      content: doc('BBBB'),
      version: details.document.version,
    });
    expect(put.status).toBe(200);
    const after = await admin.ok('GET', `/pages/${page.id}`);
    expect(JSON.stringify(after.document.content)).toContain('BBBB');
    expect(JSON.stringify(after.document.content)).not.toContain('AAAA');
  });
});
