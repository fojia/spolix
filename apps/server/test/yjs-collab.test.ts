import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { prosemirrorJSONToYDoc, prosemirrorJSONToYXmlFragment, yDocToProsemirrorJSON } from 'y-prosemirror';
import { documents, issues, projects, users } from '../src/db/schema.ts';
import { createCollabServer, DOC_NAME_PREFIX, type CollabContext } from '../src/lib/collab.ts';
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
    const [project] = await db.select().from(projects).where(eq(projects.key, 'WEB'));
    const [user] = await db.select().from(users).where(eq(users.email, 'admin@example.com'));
    const documentId = row!.documentId;

    const hocuspocus = createCollabServer(app);
    const context: CollabContext = {
      user: user!,
      documentId,
      owner: {
        kind: 'issue',
        issueId: issue.id,
        issueKey: `${project!.key}-${row!.number}`,
        issueTitle: issue.title,
        project: project!,
      },
    };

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
});
