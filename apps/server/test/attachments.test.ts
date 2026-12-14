import { describe, expect, it } from 'vitest';
import type { App } from '../src/app.ts';
import { contentDisposition, sanitizeContentType } from '../src/modules/attachments.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

function multipartFile(content: Buffer, filename = 'hello.txt', contentType = 'text/plain') {
  const boundary = '----spolix-test-boundary';
  return {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
          `Content-Type: ${contentType}\r\n\r\n`,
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

async function uploadTo(
  app: App,
  cookie: string,
  path: string,
  content: Buffer,
  filename = 'image.png',
  contentType = 'image/png',
) {
  const form = multipartFile(content, filename, contentType);
  return app.inject({
    method: 'POST',
    url: `/api/v1${path}`,
    headers: { cookie, ...form.headers },
    payload: form.payload,
  });
}

const drivers: { name: string; env: NodeJS.ProcessEnv }[] = [
  { name: 'local', env: { ATTACHMENT_MAX_MB: '1' } },
];
if (process.env.TEST_S3_ENDPOINT) {
  drivers.push({
    name: 's3',
    env: {
      ATTACHMENT_MAX_MB: '1',
      STORAGE_DRIVER: 's3',
      S3_ENDPOINT: process.env.TEST_S3_ENDPOINT,
      S3_BUCKET: 'spolix-attachments-test',
      S3_ACCESS_KEY_ID: 'test-access-key',
      S3_SECRET_ACCESS_KEY: 'test-secret-key',
    },
  });
}

for (const driver of drivers) {
  const { app } = await useTestApp({ env: driver.env });

  describe(`attachment endpoints (${driver.name} storage)`, () => {
    it('uploads, lists, downloads and deletes an attachment', async () => {
      const { admin } = await setupTeam(app);
      await createProject(admin, 'WEB', 'kanban');
      const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'With attachment' });
      const content = Buffer.from(`hello from ${driver.name}`);

      const created = await upload(app, admin.cookie, issue.key, content);
      expect(created.statusCode).toBe(201);
      const attachment = created.json();
      expect(attachment).toMatchObject({
        issueId: issue.id,
        filename: 'hello.txt',
        contentType: 'text/plain',
        size: content.length,
      });

      const list = await admin.ok('GET', `/issues/${issue.key}/attachments`);
      expect(list.attachments.map((a: { id: string }) => a.id)).toEqual([attachment.id]);
      expect(await app.storage.exists(attachment.id)).toBe(true);

      const download = await app.inject({
        method: 'GET',
        url: `/api/v1/attachments/${attachment.id}`,
        headers: { cookie: admin.cookie },
      });
      expect(download.statusCode).toBe(200);
      expect(download.headers['content-type']).toBe('text/plain');
      expect(download.headers['content-disposition']).toContain('hello.txt');
      expect(download.body).toBe(content.toString());

      const removed = await app.inject({
        method: 'DELETE',
        url: `/api/v1/attachments/${attachment.id}`,
        headers: { cookie: admin.cookie },
      });
      expect(removed.statusCode).toBe(204);
      expect(await app.storage.exists(attachment.id)).toBe(false);
      expect((await admin.ok('GET', `/issues/${issue.key}/attachments`)).attachments).toEqual([]);
    });

    it('rejects oversized files without leaving an object behind', async () => {
      const { admin } = await setupTeam(app);
      await createProject(admin, 'WEB', 'kanban');
      const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Large attachment' });
      const before = await app.storage.list();

      const response = await upload(app, admin.cookie, issue.key, Buffer.alloc(1024 * 1024 + 1, 1));
      expect(response.statusCode).toBe(413);
      expect(response.json().error.code).toBe('PAYLOAD_TOO_LARGE');
      expect((await admin.ok('GET', `/issues/${issue.key}/attachments`)).attachments).toEqual([]);
      expect(await app.storage.list()).toEqual(before);
    });

    it('keeps attachment objects when their issue is moved to trash', async () => {
      const { admin } = await setupTeam(app);
      await createProject(admin, 'WEB', 'kanban');
      const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Delete me' });
      const created = await upload(app, admin.cookie, issue.key, Buffer.from('delete with issue'));
      expect(created.statusCode).toBe(201);
      const key = created.json().id;
      expect(await app.storage.exists(key)).toBe(true);

      const removed = await admin.call('DELETE', `/issues/${issue.key}`);
      expect(removed.status).toBe(204);
      expect(await app.storage.exists(key)).toBe(true);
    });

    it('bulk delete keeps attachment objects from a parent and its subtask in trash', async () => {
      const { admin } = await setupTeam(app);
      const details = await createProject(admin, 'WEB');
      const subtaskType = details.issueTypes.find((t: { level: string }) => t.level === 'subtask').id;
      const parent = await admin.ok('POST', '/projects/WEB/issues', { title: 'Parent' });
      const child = await admin.ok('POST', '/projects/WEB/issues', {
        title: 'Child',
        parentId: parent.id,
        typeId: subtaskType,
      });
      const parentUpload = await upload(app, admin.cookie, parent.key, Buffer.from('parent object'));
      const childUpload = await upload(app, admin.cookie, child.key, Buffer.from('child object'));
      const keys = [parentUpload.json().id, childUpload.json().id];
      for (const key of keys) expect(await app.storage.exists(key)).toBe(true);

      const removed = await admin.call('POST', '/projects/WEB/issues/bulk-delete', {
        ids: [parent.id, child.id],
      });
      expect(removed.status).toBe(200);
      for (const key of keys) expect(await app.storage.exists(key)).toBe(true);
    });

    it('forces active content types into downloads and serves passive media inline', async () => {
      const { admin } = await setupTeam(app);
      await createProject(admin, 'WEB', 'kanban');
      const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'XSS attempts' });

      async function uploadTyped(filename: string, contentType: string) {
        const form = multipartFile(Buffer.from('<script>alert(1)</script>'), filename, contentType);
        const created = await app.inject({
          method: 'POST',
          url: `/api/v1/issues/${issue.key}/attachments`,
          headers: { cookie: admin.cookie, ...form.headers },
          payload: form.payload,
        });
        expect(created.statusCode).toBe(201);
        return app.inject({
          method: 'GET',
          url: `/api/v1/attachments/${created.json().id}`,
          headers: { cookie: admin.cookie },
        });
      }

      // Active content must never render inline in the app origin.
      for (const [filename, contentType] of [
        ['evil.html', 'text/html'],
        ['evil.svg', 'image/svg+xml'],
        ['evil.xml', 'application/xml'],
        ['evil.xhtml', 'application/xhtml+xml'],
        ['evil.bin', 'application/octet-stream'],
      ] as const) {
        const download = await uploadTyped(filename, contentType);
        expect(download.statusCode).toBe(200);
        expect(download.headers['content-disposition']).toMatch(/^attachment;/);
        expect(download.headers['x-content-type-options']).toBe('nosniff');
      }

      // Passive media still renders inline for preview.
      for (const contentType of ['image/png', 'image/jpeg', 'text/plain', 'application/pdf']) {
        const download = await uploadTyped('ok.bin', contentType);
        expect(download.headers['content-disposition']).toMatch(/^inline;/);
        expect(download.headers['x-content-type-options']).toBe('nosniff');
      }
    });

    it('hides inline issue images from the attachment list but serves them by id', async () => {
      const { admin } = await setupTeam(app);
      await createProject(admin, 'WEB', 'kanban');
      const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Inline image' });

      const created = await uploadTo(
        app,
        admin.cookie,
        `/issues/${issue.key}/attachments?inline=true`,
        Buffer.from('png-bytes'),
      );
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({ issueId: issue.id, pageId: null, inline: true });
      expect((await admin.ok('GET', `/issues/${issue.key}/attachments`)).attachments).toEqual([]);

      const download = await app.inject({
        method: 'GET',
        url: `/api/v1/attachments/${created.json().id}`,
        headers: { cookie: admin.cookie },
      });
      expect(download.statusCode).toBe(200);
      expect(download.headers['content-type']).toBe('image/png');
      expect(download.body).toBe('png-bytes');
    });

    it('does not publish realtime events for inline or page attachment writes', async () => {
      const { admin } = await setupTeam(app);
      await createProject(admin, 'WEB', 'kanban');
      const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Quiet inline uploads' });
      const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Quiet page uploads' });
      const seen: unknown[] = [];
      const unsubscribe = app.events.subscribe((event) => seen.push(event));
      try {
        const inline = await uploadTo(
          app,
          admin.cookie,
          `/issues/${issue.key}/attachments?inline=true`,
          Buffer.from('png'),
        );
        expect(inline.statusCode).toBe(201);
        expect(seen).toEqual([]);

        const pageImage = await uploadTo(
          app,
          admin.cookie,
          `/pages/${page.id}/attachments`,
          Buffer.from('png'),
        );
        expect(pageImage.statusCode).toBe(201);
        expect(seen).toEqual([]);

        expect((await admin.call('DELETE', `/attachments/${inline.json().id}`)).status).toBe(204);
        expect((await admin.call('DELETE', `/attachments/${pageImage.json().id}`)).status).toBe(204);
        expect(seen).toEqual([]);

        const regular = await upload(app, admin.cookie, issue.key, Buffer.from('regular'));
        expect(regular.statusCode).toBe(201);
        expect(seen).toEqual([{ type: 'issue.changed', projectKey: 'WEB', issueId: issue.id }]);
        expect((await admin.call('DELETE', `/attachments/${regular.json().id}`)).status).toBe(204);
        expect(seen).toEqual([
          { type: 'issue.changed', projectKey: 'WEB', issueId: issue.id },
          { type: 'issue.changed', projectKey: 'WEB', issueId: issue.id },
        ]);
      } finally {
        unsubscribe();
      }
    });

    it('rejects non-image inline uploads and removes the stored object', async () => {
      const { admin } = await setupTeam(app);
      await createProject(admin, 'WEB', 'kanban');
      const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Bad inline' });
      const before = await app.storage.list();

      const created = await uploadTo(
        app,
        admin.cookie,
        `/issues/${issue.key}/attachments?inline=true`,
        Buffer.from('not an image'),
        'notes.txt',
        'text/plain',
      );
      expect(created.statusCode).toBe(400);
      expect(created.json().error).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(await app.storage.list()).toEqual(before);
    });

    it('uploads page images, checks project access and keeps files when the page is moved to trash', async () => {
      const { admin, member, guest } = await setupTeam(app);
      await createProject(admin, 'SEC', 'kanban', { visibility: 'private' });
      const page = await admin.ok('POST', '/projects/SEC/pages', { title: 'Architecture' });

      const denied = await uploadTo(app, guest.cookie, `/pages/${page.id}/attachments`, Buffer.from('png'));
      expect(denied.statusCode).toBe(404);

      await admin.ok('POST', '/projects/SEC/members', { userId: member.id, role: 'member' });
      const created = await uploadTo(app, member.cookie, `/pages/${page.id}/attachments`, Buffer.from('png'));
      expect(created.statusCode).toBe(201);
      expect(created.json()).toMatchObject({ issueId: null, pageId: page.id, inline: true });

      const download = await app.inject({
        method: 'GET',
        url: `/api/v1/attachments/${created.json().id}`,
        headers: { cookie: member.cookie },
      });
      expect(download.statusCode).toBe(200);
      const noAccess = await app.inject({
        method: 'GET',
        url: `/api/v1/attachments/${created.json().id}`,
        headers: { cookie: guest.cookie },
      });
      expect(noAccess.statusCode).toBe(404);

      expect(await app.storage.exists(created.json().id)).toBe(true);
      expect((await member.call('DELETE', `/pages/${page.id}`)).status).toBe(204);
      expect(await app.storage.exists(created.json().id)).toBe(true);
    });

    it('rejects non-image page attachments', async () => {
      const { admin } = await setupTeam(app);
      await createProject(admin, 'WEB', 'kanban');
      const page = await admin.ok('POST', '/projects/WEB/pages', { title: 'Images' });
      const response = await uploadTo(
        app,
        admin.cookie,
        `/pages/${page.id}/attachments`,
        Buffer.from('text'),
        'notes.txt',
        'text/plain',
      );
      expect(response.statusCode).toBe(400);
    });

    it('accepts UUID image references in documents and rejects invalid attachment ids', async () => {
      const { admin } = await setupTeam(app);
      await createProject(admin, 'WEB', 'kanban');
      const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Document image' });
      const imageDoc = (attachmentId: unknown) => ({
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
          { type: 'image', attrs: { attachmentId, alt: 'diagram' } },
        ],
      });

      const valid = await admin.call('PUT', `/issues/${issue.key}/document`, {
        content: imageDoc(crypto.randomUUID()),
        version: 1,
      });
      expect(valid.status).toBe(200);
      expect(valid.body.content.content[1].type).toBe('image');

      for (const bad of ['not-a-uuid', null, 42]) {
        const invalid = await admin.call('PUT', `/issues/${issue.key}/document`, {
          content: imageDoc(bad),
          version: 2,
        });
        expect(invalid.status).toBe(400);
        expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
      }
    });

    it('stores only well-formed content types for malformed uploads', async () => {
      const { admin } = await setupTeam(app);
      await createProject(admin, 'WEB', 'kanban');
      const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Weird types' });

      const wellFormed =
        /^[a-z0-9][a-z0-9!#$&.+^_-]{0,63}\/[a-z0-9][a-z0-9!#$&.+^_-]{0,63}(;\s?charset=[a-z0-9._-]{1,32})?$/;
      for (const weird of ['not-a-mime-type', 'text//html', 'text/html; x=1', '<script>', '']) {
        const form = multipartFile(Buffer.from('x'), 'weird.bin', weird);
        const created = await app.inject({
          method: 'POST',
          url: `/api/v1/issues/${issue.key}/attachments`,
          headers: { cookie: admin.cookie, ...form.headers },
          payload: form.payload,
        });
        expect(created.statusCode).toBe(201);
        expect(created.json().contentType).toMatch(wellFormed);
      }
    });
  });
}

describe('attachment content-type handling', () => {
  it('sanitizeContentType keeps well-formed types and rejects malformed ones', () => {
    expect(sanitizeContentType('text/html')).toBe('text/html');
    expect(sanitizeContentType('TEXT/HTML')).toBe('text/html');
    expect(sanitizeContentType(' image/png ')).toBe('image/png');
    expect(sanitizeContentType('text/plain; charset=utf-8')).toBe('text/plain; charset=utf-8');
    expect(sanitizeContentType(undefined)).toBe('application/octet-stream');
    expect(sanitizeContentType('')).toBe('application/octet-stream');
    expect(sanitizeContentType('not-a-mime-type')).toBe('application/octet-stream');
    expect(sanitizeContentType('text//html')).toBe('application/octet-stream');
    expect(sanitizeContentType('text/html; x=1')).toBe('application/octet-stream');
    expect(sanitizeContentType('text/html\r\nx-evil: 1')).toBe('application/octet-stream');
    expect(sanitizeContentType('<script>')).toBe('application/octet-stream');
  });

  it('contentDisposition renders passive media inline and forces active content into downloads', () => {
    expect(contentDisposition('image/png')).toBe('inline');
    expect(contentDisposition('text/plain')).toBe('inline');
    expect(contentDisposition('text/plain; charset=utf-8')).toBe('inline');
    expect(contentDisposition('application/pdf')).toBe('inline');
    expect(contentDisposition('text/html')).toBe('attachment');
    expect(contentDisposition('image/svg+xml')).toBe('attachment');
    expect(contentDisposition('application/xml')).toBe('attachment');
    expect(contentDisposition('application/xhtml+xml')).toBe('attachment');
    expect(contentDisposition('application/octet-stream')).toBe('attachment');
  });
});
