import { describe, expect, it } from 'vitest';
import type { Client } from './helpers.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

async function saveDocument(client: Client, issueKey: string, text: string) {
  const details = await client.ok('GET', `/issues/${issueKey}`);
  const response = await client.call('PUT', `/issues/${issueKey}/document`, {
    content: doc(text),
    version: details.document.version,
  });
  expect(response.status).toBe(200);
}

const search = (client: Client, q: string) => client.call('GET', `/search?q=${encodeURIComponent(q)}`);

describe('search prefix matching', () => {
  it('finds description-only words by prefix, AND-ed across words, incl. Cyrillic', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Backend work' });
    await saveDocument(admin, issue.key, 'deployment pipeline notes');
    const cyrillic = await admin.ok('POST', '/projects/WEB/issues', { title: 'Сервис' });
    await saveDocument(admin, cyrillic.key, 'развертывание сервиса в облако');

    const found = await admin.ok('GET', `/search?q=${encodeURIComponent('deploym')}`);
    expect(found.issues.map((i: { key: string }) => i.key)).toContain(issue.key);

    const multi = await admin.ok('GET', `/search?q=${encodeURIComponent('deploym pipel')}`);
    expect(multi.issues.map((i: { key: string }) => i.key)).toContain(issue.key);

    const missing = await admin.ok('GET', `/search?q=${encodeURIComponent('deploym absent')}`);
    expect(missing.issues.map((i: { key: string }) => i.key)).not.toContain(issue.key);

    const cyr = await admin.ok('GET', `/search?q=${encodeURIComponent('разверт')}`);
    expect(cyr.issues.map((i: { key: string }) => i.key)).toContain(cyrillic.key);
  });

  it('treats tsquery operators and punctuation as text without errors', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Webhook integration' });
    await saveDocument(admin, issue.key, 'foo bar baz');

    for (const q of ['foo & | ! :* ( )', '"quoted"', 'foo\\bar', '& | !', '***', '()', 'foo:*']) {
      const response = await search(admin, q);
      expect(response.status, `q=${q}`).toBe(200);
    }
    // The surviving word in an operator-heavy query still prefix-matches descriptions.
    const ops = await admin.ok('GET', `/search?q=${encodeURIComponent('foo & | !')}`);
    expect(ops.issues.map((i: { key: string }) => i.key)).toContain(issue.key);
    // Punctuation-only input matches nothing via the vector but titles still use ILIKE.
    const empty = await search(admin, '***');
    expect(empty.body.issues).toEqual([]);
    const title = await admin.ok('GET', `/search?q=${encodeURIComponent('webho')}`);
    expect(title.issues.map((i: { key: string }) => i.key)).toContain(issue.key);
    // Pages keep their title substring matching.
    await admin.ok('POST', '/projects/WEB/pages', { title: 'Webhook guide' });
    const pages = await admin.ok('GET', `/search?q=${encodeURIComponent('webho')}`);
    expect(pages.pages).toHaveLength(1);
    expect(pages.pages[0].title).toBe('Webhook guide');
  });
});
