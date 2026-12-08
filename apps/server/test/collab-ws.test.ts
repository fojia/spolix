import { HocuspocusProvider, type HocuspocusProviderConfiguration } from '@hocuspocus/provider';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { Doc as YDoc, XmlElement as YXmlElement, XmlText as YXmlText } from 'yjs';
import { yDocToProsemirrorJSON } from 'y-prosemirror';
import { DOC_NAME_PREFIX } from '../src/lib/collab.ts';
import { client, createProject, sessionCookie, setupTeam, useTestApp, type Client } from './helpers.ts';

const { app } = await useTestApp();

function closeCode(socket: WebSocket) {
  return new Promise((resolve) => socket.once('close', (code) => resolve(code)));
}

function cookieWebSocket(cookie: string) {
  return class CookieWebSocket extends WebSocket {
    constructor(url: string) {
      super(url, { headers: { cookie } });
    }
  };
}

function providerOptions(options: HocuspocusProviderConfiguration & { WebSocketPolyfill: unknown }) {
  return options;
}

async function listenPort() {
  if (!app.server.listening) await app.listen({ host: '127.0.0.1', port: 0 });
  return (app.server.address() as AddressInfo).port;
}

function appendText(document: YDoc, text: string) {
  const fragment = document.getXmlFragment('default');
  const paragraph = new YXmlElement('paragraph');
  paragraph.insert(0, [new YXmlText(text)]);
  fragment.insert(fragment.length, [paragraph]);
}

async function syncedPrivateEditor(member: { id: string; cookie: string }, issueKey: string, port: number) {
  const details = await client(app, member.cookie).ok('GET', `/issues/${issueKey}`);
  const document = new YDoc();
  const provider = new HocuspocusProvider(
    providerOptions({
      url: `ws://127.0.0.1:${port}/api/v1/collab`,
      name: `${DOC_NAME_PREFIX}${details.document.documentId}`,
      document,
      WebSocketPolyfill: cookieWebSocket(member.cookie),
    }),
  );
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('sync timeout')), 5000);
    provider.on('synced', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  return { provider, document, details };
}

function providerClose(provider: HocuspocusProvider, resolve: (value: unknown) => void) {
  provider.on('close', () => resolve(true));
}

async function expectEditAfterCloseNotPersisted(
  admin: Client,
  member: { id: string; cookie: string },
  revoke: () => Promise<unknown>,
) {
  await createProject(admin, 'PRV', 'kanban', { visibility: 'private' });
  await admin.ok('POST', '/projects/PRV/members', { userId: member.id, role: 'member' });
  const issue = await admin.ok('POST', '/projects/PRV/issues', { title: 'Revoked editor' });
  const port = await listenPort();
  const editor = await syncedPrivateEditor(member, issue.key, port);
  const closed = new Promise((resolve) => providerClose(editor.provider, resolve));
  await revoke();
  await closed;
  appendText(editor.document, 'LOST-ACCESS-EDIT');
  editor.provider.destroy();
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const after = await admin.ok('GET', `/issues/${issue.key}`);
  expect(JSON.stringify(after.document.content)).not.toContain('LOST-ACCESS-EDIT');
}

describe('collaboration websocket endpoint', () => {
  it('rejects anonymous and cross-origin upgrades', async () => {
    await setupTeam(app);
    const anonymous = await app.injectWS('/api/v1/collab');
    expect(await closeCode(anonymous)).toBe(4401);

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'admin@example.com', password: 'admin-password' },
    });
    const foreign = await app.injectWS('/api/v1/collab', {
      headers: { cookie: sessionCookie(login), origin: 'https://evil.example.com' },
    });
    expect(await closeCode(foreign)).toBe(4403);
  });

  it('denies viewer project members and syncs a member document', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Collaborative' });
    await admin.ok('POST', '/projects/WEB/members', { userId: member.id, role: 'viewer' });
    const port = await listenPort();
    const url = `ws://127.0.0.1:${port}/api/v1/collab`;
    const details = await admin.ok('GET', `/issues/${issue.key}`);
    const name = `${DOC_NAME_PREFIX}${details.document.documentId}`;

    const viewerFailed = new Promise<void>((resolve) => {
      const provider = new HocuspocusProvider(
        providerOptions({
          url,
          name,
          document: new YDoc(),
          WebSocketPolyfill: cookieWebSocket(member.cookie),
          onAuthenticationFailed: () => {
            provider.destroy();
            resolve();
          },
          onSynced: () => {
            provider.destroy();
            throw new Error('viewer unexpectedly synchronized');
          },
        }),
      );
    });
    await viewerFailed;

    await admin.ok('PATCH', `/projects/WEB/members/${member.id}`, { role: 'member' });
    const document = new YDoc();
    const synced = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('timed out waiting for collab sync')), 5000);
      const provider = new HocuspocusProvider(
        providerOptions({
          url,
          name,
          document,
          WebSocketPolyfill: cookieWebSocket(member.cookie),
          onSynced: () => {
            clearTimeout(timeout);
            provider.destroy();
            resolve();
          },
          onAuthenticationFailed: () => {
            clearTimeout(timeout);
            provider.destroy();
            reject(new Error('member authentication failed'));
          },
        }),
      );
    });
    await synced;
    expect(document.getXmlFragment('default')).toBeTruthy();
  });

  it('closes live editing and denies reconnects after the project is archived', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'PRV', 'kanban', { visibility: 'private' });
    await admin.ok('POST', '/projects/PRV/members', { userId: member.id, role: 'member' });
    const issue = await admin.ok('POST', '/projects/PRV/issues', { title: 'Archived editor' });
    const port = await listenPort();
    const editor = await syncedPrivateEditor(member, issue.key, port);

    const closed = new Promise((resolve) => providerClose(editor.provider, resolve));
    await admin.ok('PATCH', '/projects/PRV', { archived: true });
    await closed;
    appendText(editor.document, 'ARCHIVED-PROJECT-EDIT');
    editor.provider.destroy();
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const after = await admin.ok('GET', `/issues/${issue.key}`);
    expect(JSON.stringify(after.document.content)).not.toContain('ARCHIVED-PROJECT-EDIT');

    const reconnectFailed = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('timed out waiting for archived collab rejection')),
        5000,
      );
      const provider = new HocuspocusProvider(
        providerOptions({
          url: `ws://127.0.0.1:${port}/api/v1/collab`,
          name: `${DOC_NAME_PREFIX}${editor.details.document.documentId}`,
          document: new YDoc(),
          WebSocketPolyfill: cookieWebSocket(member.cookie),
          onAuthenticationFailed: () => {
            clearTimeout(timeout);
            provider.destroy();
            resolve();
          },
          onSynced: () => {
            clearTimeout(timeout);
            provider.destroy();
            reject(new Error('archived project unexpectedly synchronized'));
          },
        }),
      );
    });
    await reconnectFailed;
  });

  it('broadcasts REST document saves to a live collaboration session', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Collaborative' });
    const details = await admin.ok('GET', `/issues/${issue.key}`);
    const port = await listenPort();
    const document = new YDoc();
    const provider = new HocuspocusProvider(
      providerOptions({
        url: `ws://127.0.0.1:${port}/api/v1/collab`,
        name: `${DOC_NAME_PREFIX}${details.document.documentId}`,
        document,
        WebSocketPolyfill: cookieWebSocket(admin.cookie),
      }),
    );
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('sync timeout')), 5000);
      provider.on('synced', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    const put = await admin.call('PUT', `/issues/${issue.key}/document`, {
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'LIVE' }] }],
      },
      version: details.document.version,
    });
    expect(put.status).toBe(200);
    const deadline = Date.now() + 5000;
    while (!JSON.stringify(yDocToProsemirrorJSON(document, 'default')).includes('LIVE')) {
      if (Date.now() > deadline) throw new Error('live document did not receive REST save');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const fragment = document.getXmlFragment('default');
    const paragraph = new YXmlElement('paragraph');
    paragraph.insert(0, [new YXmlText('EDIT')]);
    fragment.insert(fragment.length, [paragraph]);
    provider.destroy();
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const after = await admin.ok('GET', `/issues/${issue.key}`);
    const stored = JSON.stringify(after.document.content);
    expect(stored).toContain('LIVE');
    expect(stored).toContain('EDIT');
  });

  it('closes collaboration access after project membership removal', async () => {
    const { admin, member } = await setupTeam(app);
    await expectEditAfterCloseNotPersisted(admin, member, async () => {
      await admin.ok('DELETE', `/projects/PRV/members/${member.id}`);
    });
  }, 10000);

  it('closes collaboration access after user deactivation', async () => {
    const { admin, member } = await setupTeam(app);
    await expectEditAfterCloseNotPersisted(admin, member, async () => {
      await admin.ok('PATCH', `/users/${member.id}`, { isActive: false });
    });
  }, 10000);

  it('closes collaboration access after downgrade to viewer', async () => {
    const { admin, member } = await setupTeam(app);
    await expectEditAfterCloseNotPersisted(admin, member, async () => {
      await admin.ok('PATCH', `/projects/PRV/members/${member.id}`, { role: 'viewer' });
    });
  }, 10000);
});
