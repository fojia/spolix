import { describe, expect, it } from 'vitest';
import type { App } from '../src/app.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

function multipartFile(content: Buffer, filename = 'archived.txt') {
  const boundary = '----spolix-test-boundary';
  return {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
          'Content-Type: text/plain\r\n\r\n',
      ),
      content,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}

async function upload(app: App, cookie: string, issueKey: string, content: Buffer) {
  const form = multipartFile(content);
  return app.inject({
    method: 'POST',
    url: `/api/v1/issues/${issueKey}/attachments`,
    headers: { cookie, ...form.headers },
    payload: form.payload,
  });
}

const DOC = { type: 'doc', content: [{ type: 'paragraph' }] };

describe('archived projects', () => {
  it('are read-only except member management and unarchiving, and disappear from search', async () => {
    const { admin, guest } = await setupTeam(app);
    await createProject(admin, 'ARC');
    await admin.ok('PATCH', '/projects/ARC', { name: 'ArchiveUnique project' });
    const issue = await admin.ok('POST', '/projects/ARC/issues', { title: 'ArchiveUnique issue' });
    const page = await admin.ok('POST', '/projects/ARC/pages', { title: 'ArchiveUnique page' });
    await createProject(admin, 'ACT', 'kanban');
    const activeIssue = await admin.ok('POST', '/projects/ACT/issues', { title: 'Active issue' });
    const comment = await admin.ok('POST', `/issues/${issue.key}/comments`, { body: DOC });
    const personalView = await admin.ok('POST', '/projects/ARC/views', {
      name: 'Personal archive check',
      layout: 'list',
      query: {},
      display: {},
      personal: true,
    });
    const uploaded = await upload(app, admin.cookie, issue.key, Buffer.from('keep for delete'));
    expect(uploaded.statusCode).toBe(201);
    const attachmentId = uploaded.json().id;

    const beforeSearch = await admin.ok('GET', '/search?q=ArchiveUnique');
    expect(beforeSearch.issues).toHaveLength(1);
    expect(beforeSearch.pages).toHaveLength(1);
    expect(beforeSearch.projects).toHaveLength(1);

    const archived = await admin.ok('PATCH', '/projects/ARC', { archived: true });
    expect(archived.archivedAt).not.toBeNull();

    async function expectArchived(call: Promise<{ status: number; body: unknown }>) {
      const response = await call;
      expect(response.status).toBe(409);
      expect(response.body).toEqual({ error: { code: 'PROJECT_ARCHIVED' } });
    }

    await expectArchived(admin.call('POST', '/projects/ARC/issues', { title: 'Nope' }));
    await expectArchived(admin.call('PATCH', `/issues/${issue.key}`, { title: 'Nope' }));
    await expectArchived(admin.call('POST', `/issues/${issue.key}/move`, {}));
    await expectArchived(
      admin.call('POST', '/projects/ARC/issues/bulk', { ids: [issue.id], patch: { priority: 'high' } }),
    );
    await expectArchived(admin.call('DELETE', `/issues/${issue.key}`));
    await expectArchived(admin.call('PUT', `/issues/${issue.key}/document`, { content: DOC, version: 1 }));
    await expectArchived(admin.call('POST', `/issues/${issue.key}/comments`, { body: DOC }));
    await expectArchived(admin.call('PATCH', `/issues/${issue.key}/comments/${comment.id}`, { body: DOC }));
    await expectArchived(admin.call('DELETE', `/issues/${issue.key}/comments/${comment.id}`));
    await expectArchived(admin.call('POST', '/projects/ARC/pages', { title: 'Nope' }));
    await expectArchived(admin.call('PATCH', `/pages/${page.id}`, { title: 'Nope' }));
    await expectArchived(admin.call('POST', '/projects/ARC/sprints', { name: 'Nope' }));
    await expectArchived(
      admin.call('POST', '/projects/ARC/statuses', { name: 'Nope', color: '#78716c', category: 'todo' }),
    );
    await expectArchived(admin.call('POST', '/projects/ARC/labels', { name: 'Nope', color: '#78716c' }));
    await expectArchived(
      admin.call('POST', '/projects/ARC/views', {
        name: 'Nope',
        layout: 'list',
        query: {},
        display: {},
        personal: true,
      }),
    );
    await expectArchived(admin.call('PATCH', `/projects/ARC/views/${personalView.id}`, { name: 'Nope' }));
    await expectArchived(admin.call('DELETE', `/projects/ARC/views/${personalView.id}`));
    await expectArchived(
      admin.call('POST', '/projects/ARC/webhooks', {
        url: 'https://example.com/hook',
        events: ['issue.updated'],
      }),
    );
    await expectArchived(
      admin.call('POST', '/projects/ARC/import', { source: 'jira-csv', data: '"Summary"\n"Nope"' }),
    );
    await expectArchived(admin.call('PATCH', '/projects/ARC', { name: 'Nope' }));
    await expectArchived(
      admin.call('POST', `/issues/${activeIssue.key}/links`, { type: 'relates', targetKey: issue.key }),
    );
    await expectArchived(admin.call('POST', `/issues/${activeIssue.key}/pages`, { pageId: page.id }));

    const blockedUpload = await upload(app, admin.cookie, issue.key, Buffer.from('blocked'));
    expect(blockedUpload.statusCode).toBe(409);
    expect(blockedUpload.json()).toEqual({ error: { code: 'PROJECT_ARCHIVED' } });
    const blockedAttachmentDelete = await app.inject({
      method: 'DELETE',
      url: `/api/v1/attachments/${attachmentId}`,
      headers: { cookie: admin.cookie },
    });
    expect(blockedAttachmentDelete.statusCode).toBe(409);
    expect(blockedAttachmentDelete.json()).toEqual({ error: { code: 'PROJECT_ARCHIVED' } });

    expect((await admin.call('GET', `/issues/${issue.key}`)).status).toBe(200);
    expect((await admin.call('POST', '/projects/ARC/views/run', { query: {} })).status).toBe(200);
    expect((await admin.call('GET', '/projects/ARC/pages')).status).toBe(200);
    expect((await admin.call('GET', `/pages/${page.id}`)).status).toBe(200);

    const afterSearch = await admin.ok('GET', '/search?q=ArchiveUnique');
    expect(afterSearch).toEqual({ issues: [], projects: [], pages: [] });

    expect((await admin.call('PUT', `/issues/${issue.key}/watch`, { watched: true })).status).toBe(204);

    const memberAdd = await admin.call('POST', '/projects/ARC/members', { userId: guest.id, role: 'viewer' });
    expect(memberAdd.status).toBe(204);
    expect((await admin.call('PATCH', `/projects/ARC/members/${guest.id}`, { role: 'member' })).status).toBe(
      204,
    );
    expect((await admin.call('DELETE', `/projects/ARC/members/${guest.id}`)).status).toBe(204);

    const restored = await admin.ok('PATCH', '/projects/ARC', { archived: false, name: 'Restored project' });
    expect(restored.archivedAt).toBeNull();
    expect(restored.name).toBe('Restored project');
    const afterRestore = await admin.ok('POST', '/projects/ARC/issues', { title: 'Writable again' });
    expect(afterRestore.key).toBe('ARC-2');
  });
});
