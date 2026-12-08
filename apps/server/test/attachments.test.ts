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

    it('deletes attachment objects when their issue is deleted', async () => {
      const { admin } = await setupTeam(app);
      await createProject(admin, 'WEB', 'kanban');
      const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Delete me' });
      const created = await upload(app, admin.cookie, issue.key, Buffer.from('delete with issue'));
      expect(created.statusCode).toBe(201);
      const key = created.json().id;
      expect(await app.storage.exists(key)).toBe(true);

      const removed = await admin.call('DELETE', `/issues/${issue.key}`);
      expect(removed.status).toBe(204);
      expect(await app.storage.exists(key)).toBe(false);
    });

    it('bulk delete removes attachment objects from a parent and its subtask', async () => {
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
      for (const key of keys) expect(await app.storage.exists(key)).toBe(false);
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
