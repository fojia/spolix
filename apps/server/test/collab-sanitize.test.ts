import { HocuspocusProvider, type HocuspocusProviderConfiguration } from '@hocuspocus/provider';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { Doc as YDoc } from 'yjs';
import { prosemirrorToYXmlFragment } from 'y-prosemirror';
import { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { DOC_NAME_PREFIX } from '../src/lib/collab.ts';
import { docSchema } from '../src/lib/doc-schema.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

function cookieWebSocket(cookie: string) {
  return class CookieWebSocket extends WebSocket {
    constructor(url: string) {
      super(url, { headers: { cookie } });
    }
  };
}

async function listenPort() {
  if (!app.server.listening) await app.listen({ host: '127.0.0.1', port: 0 });
  return (app.server.address() as AddressInfo).port;
}

describe('collaborative store sanitization', () => {
  it('strips javascript: link marks from the stored JSON mirror', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Collab sanitize' });
    const details = await admin.ok('GET', `/issues/${issue.key}`);
    const port = await listenPort();
    const document = new YDoc();
    const provider = new HocuspocusProvider({
      url: `ws://127.0.0.1:${port}/api/v1/collab`,
      name: `${DOC_NAME_PREFIX}${details.document.documentId}`,
      document,
      WebSocketPolyfill: cookieWebSocket(admin.cookie),
    } as HocuspocusProviderConfiguration & { WebSocketPolyfill: unknown });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('sync timeout')), 5000);
      provider.on('synced', () => {
        clearTimeout(timer);
        resolve();
      });
    });

    const json = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'click me',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
            },
          ],
        },
      ],
    };
    const node = ProseMirrorNode.fromJSON(docSchema, json);
    document.transact(() => {
      prosemirrorToYXmlFragment(node, document.getXmlFragment('default'));
    });
    provider.destroy();

    let content: unknown;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 200));
      const after = await admin.ok('GET', `/issues/${issue.key}`);
      if (JSON.stringify(after.document.content).includes('click me')) {
        content = after.document.content;
        break;
      }
    }
    const serialized = JSON.stringify(content);
    expect(serialized).toContain('click me');
    expect(serialized).not.toContain('javascript:');
    expect(serialized).not.toContain('"link"');
  });
});
