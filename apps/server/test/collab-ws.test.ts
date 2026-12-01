import { HocuspocusProvider, type HocuspocusProviderConfiguration } from '@hocuspocus/provider';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { Doc as YDoc } from 'yjs';
import { DOC_NAME_PREFIX } from '../src/lib/collab.ts';
import { createProject, sessionCookie, setupTeam, useTestApp } from './helpers.ts';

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
});
