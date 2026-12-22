import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  checkWebhookUrl,
  guardedFetch,
  isPrivateIp,
  pinnedFetch,
  resolvePublicAddresses,
} from '../src/lib/ssrf.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

describe('isPrivateIp', () => {
  it('flags loopback, private and reserved IPv4 ranges', () => {
    for (const ip of [
      '127.0.0.1',
      '127.1.2.3',
      '10.0.0.1',
      '10.255.255.255',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.0.1',
      '169.254.169.254', // cloud metadata
      '169.254.0.1',
      '100.64.0.1', // CGNAT
      '100.127.255.255',
      '0.0.0.0',
      '192.0.0.1',
      '192.0.2.1', // documentation
      '198.18.0.1', // benchmarking
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1', // multicast
      '240.0.0.1', // reserved
      '255.255.255.255',
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it('accepts public IPv4 addresses', () => {
    for (const ip of [
      '8.8.8.8',
      '1.1.1.1',
      '140.82.121.4',
      '172.15.0.1',
      '172.32.0.1',
      '100.63.0.1',
      '11.0.0.1',
    ]) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it('flags loopback, private and reserved IPv6 ranges', () => {
    for (const ip of [
      '::1',
      '::',
      'fe80::1',
      'fe80::ffff:1',
      'fc00::1',
      'fd00::1',
      'ff02::1', // multicast
      '2001:db8::1', // documentation
      '::ffff:127.0.0.1', // v4-mapped loopback
      '::ffff:10.0.0.1',
      '::ffff:169.254.169.254',
      '::ffff:a00:1', // hex-form v4-mapped 10.0.0.1
      '::ffff:7f00:1', // hex-form v4-mapped 127.0.0.1
      '64:ff9b::10.0.0.1', // NAT64 well-known prefix embedding private v4
      '64:ff9b::a00:1', // hex-form NAT64-embedded 10.0.0.1
      '64:ff9b::7f00:1', // NAT64-embedded loopback
      '64:ff9b::a9fe:a9fe', // NAT64-embedded 169.254.169.254 cloud metadata
      '64:ff9b:1::1', // local-use NAT64 prefix
      '[::1]', // bracketed, as URL.hostname renders IPv6
      '[fe80::1]',
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
  });

  it('accepts NAT64-embedded public IPv4 addresses', () => {
    expect(isPrivateIp('64:ff9b::8.8.8.8')).toBe(false);
    expect(isPrivateIp('64:ff9b::808:808')).toBe(false);
  });

  it('accepts public IPv6 addresses', () => {
    for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8', '::ffff:808:808']) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });
});

describe('checkWebhookUrl', () => {
  it('rejects non-http(s) schemes', () => {
    expect(checkWebhookUrl('file:///etc/passwd')).toBeTruthy();
    expect(checkWebhookUrl('ftp://example.com/x')).toBeTruthy();
    expect(checkWebhookUrl('gopher://example.com/')).toBeTruthy();
    expect(checkWebhookUrl('javascript:alert(1)')).toBeTruthy();
    expect(checkWebhookUrl('not a url')).toBeTruthy();
  });

  it('rejects private IP literals in any notation', () => {
    expect(checkWebhookUrl('http://127.0.0.1/hook')).toBeTruthy();
    expect(checkWebhookUrl('http://2130706433/hook')).toBeTruthy(); // decimal 127.0.0.1
    expect(checkWebhookUrl('http://0x7f000001/hook')).toBeTruthy(); // hex 127.0.0.1
    expect(checkWebhookUrl('http://127.1/hook')).toBeTruthy(); // shorthand
    expect(checkWebhookUrl('http://169.254.169.254/latest/meta-data')).toBeTruthy();
    expect(checkWebhookUrl('http://[::1]/hook')).toBeTruthy();
    expect(checkWebhookUrl('http://[::ffff:127.0.0.1]/hook')).toBeTruthy();
    expect(checkWebhookUrl('http://[fe80::1]/hook')).toBeTruthy();
  });

  it('rejects credentials in the URL', () => {
    expect(checkWebhookUrl('http://user:pass@example.com/hook')).toBeTruthy();
  });

  it('passes public URLs and hostnames (validated by DNS at delivery)', () => {
    expect(checkWebhookUrl('https://example.com/hook')).toBeNull();
    expect(checkWebhookUrl('http://example.com:8443/hook')).toBeNull();
    expect(checkWebhookUrl('http://140.82.121.4/hook')).toBeNull();
    expect(checkWebhookUrl('https://hooks.example.org/path?q=1')).toBeNull();
  });
});

describe('resolvePublicAddresses', () => {
  it('rejects hostnames resolving to private addresses', async () => {
    // localhost resolves to 127.0.0.1/::1 via the system resolver — no network needed.
    await expect(resolvePublicAddresses('localhost')).rejects.toThrow('private');
  });

  it('rejects unresolvable hostnames', async () => {
    await expect(resolvePublicAddresses('nonexistent.invalid.example')).rejects.toThrow('does not resolve');
  });

  it('rejects private literals through checkWebhookUrl without DNS', () => {
    expect(checkWebhookUrl('http://127.0.0.1/')).toContain('private');
    expect(checkWebhookUrl('http://[::1]/')).toContain('private');
  });
});

async function withServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  run: (server: Server, port: number) => Promise<void>,
) {
  const server = createServer(handler);
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  try {
    await run(server, (server.address() as AddressInfo).port);
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
}

describe('pinnedFetch', () => {
  // hook.example is not real DNS: the injected resolver pins it to the loopback test server.
  const pinToLoopback = async (host: string) => {
    if (host !== 'hook.example') throw new Error(`unexpected lookup of ${host}`);
    return [{ address: '127.0.0.1', family: 4 }];
  };

  it('connects to the pinned address while keeping Host on the hostname', async () => {
    let seen: { method?: string; host?: string; header?: string; body: string } | null = null;
    await withServer(
      (req, res) => {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          seen = {
            method: req.method,
            host: req.headers.host,
            header: req.headers['x-custom'] as string,
            body,
          };
          res.writeHead(200).end();
        });
      },
      async (_server, port) => {
        const response = await pinnedFetch(
          `http://hook.example:${port}/hook`,
          { method: 'POST', headers: { 'x-custom': 'yes' }, body: '{"ok":true}' },
          pinToLoopback,
        );
        expect(response.status).toBe(200);
        expect(seen).toEqual({
          method: 'POST',
          host: `hook.example:${port}`,
          header: 'yes',
          body: '{"ok":true}',
        });
      },
    );
  });

  it('does not follow redirects', async () => {
    await withServer(
      (_req, res) => {
        res.writeHead(302, { location: 'http://elsewhere.example/' }).end();
      },
      async (_server, port) => {
        const response = await pinnedFetch(`http://hook.example:${port}/hook`, {}, pinToLoopback);
        expect(response.status).toBe(302);
        expect(response.headers.get('location')).toBe('http://elsewhere.example/');
      },
    );
  });

  it('resolves exactly once per request and a failing resolver means no connection', async () => {
    let lookups = 0;
    let connections = 0;
    await withServer(
      (_req, res) => {
        connections++;
        res.writeHead(200).end();
      },
      async (_server, port) => {
        const countingResolver = async () => {
          lookups++;
          return [{ address: '127.0.0.1', family: 4 }];
        };
        const response = await pinnedFetch(`http://hook.example:${port}/`, {}, countingResolver);
        expect(response.status).toBe(200);
        expect(lookups).toBe(1);
        expect(connections).toBe(1);

        const failingResolver = async () => {
          throw new Error('host does not resolve');
        };
        connections = 0;
        await expect(pinnedFetch(`http://hook.example:${port}/`, {}, failingResolver)).rejects.toThrow(
          'does not resolve',
        );
        expect(connections).toBe(0);
      },
    );
  });

  it('default resolver rejects loopback targets without connecting', async () => {
    let connections = 0;
    await withServer(
      (_req, res) => {
        connections++;
        res.writeHead(200).end();
      },
      async (_server, port) => {
        await expect(pinnedFetch(`http://localhost:${port}/`)).rejects.toThrow('private');
        expect(connections).toBe(0);
      },
    );
  });

  it('rejects when the signal aborts', async () => {
    await withServer(
      () => {
        // never answers
      },
      async (_server, port) => {
        const controller = new AbortController();
        const pending = pinnedFetch(
          `http://hook.example:${port}/`,
          { signal: controller.signal },
          pinToLoopback,
        );
        controller.abort();
        await expect(pending).rejects.toThrow('aborted');
      },
    );
  });

  it('does not hang on a response with a never-ending body', async () => {
    await withServer(
      (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        // Body never ends and keeps flowing: the 64 KB drain cap must cut the socket.
        const filler = Buffer.alloc(8192, 'x');
        const interval = setInterval(() => res.write(filler), 5);
        res.on('close', () => clearInterval(interval));
      },
      async (_server, port) => {
        const response = await pinnedFetch(`http://hook.example:${port}/`, {}, pinToLoopback);
        expect(response.status).toBe(200);
      },
    );
  });

  it('lets the receiver finish a small delayed body cleanly', async () => {
    let finished = false;
    let closed = false;
    await withServer(
      (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain' });
        setTimeout(() => {
          res.write('small body');
          res.end();
        }, 50);
        res.on('finish', () => {
          finished = true;
        });
        res.on('close', () => {
          closed = res.writableFinished;
        });
      },
      async (_server, port) => {
        const response = await pinnedFetch(`http://hook.example:${port}/`, {}, pinToLoopback);
        expect(response.status).toBe(200);
        await new Promise((resolveWait) => setTimeout(resolveWait, 300));
        expect(finished).toBe(true);
        expect(closed).toBe(true);
      },
    );
  });

  it('cuts a trickling body when the signal aborts after resolution', async () => {
    let disconnected = false;
    await withServer(
      (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        res.write('start');
        const interval = setInterval(() => res.write('tick'), 25);
        res.on('close', () => {
          clearInterval(interval);
          if (!res.writableFinished) disconnected = true;
        });
      },
      async (_server, port) => {
        const controller = new AbortController();
        const response = await pinnedFetch(
          `http://hook.example:${port}/`,
          { signal: controller.signal },
          pinToLoopback,
        );
        expect(response.status).toBe(200);
        controller.abort(new Error('timed out'));
        await new Promise((resolveWait) => setTimeout(resolveWait, 200));
        expect(disconnected).toBe(true);
      },
    );
  });
});

describe('guardedFetch redirect handling', () => {
  const jsonResponse = (status: number, location?: string) =>
    new Response('{}', { status, headers: location ? { location } : {} });

  it('follows redirect chains that stay public', async () => {
    const seen: string[] = [];
    const fetchFn = async (input: string | URL | Request) => {
      const url = String(input);
      seen.push(url);
      if (url === 'http://140.82.121.4/a') return jsonResponse(302, 'http://140.82.121.5/b');
      if (url === 'http://140.82.121.5/b') return jsonResponse(200);
      throw new Error(`unexpected fetch to ${url}`);
    };
    const response = await guardedFetch(
      'http://140.82.121.4/a',
      {},
      { allowPrivate: false, fetchFn: fetchFn as typeof fetch },
    );
    expect(response.status).toBe(200);
    expect(seen).toEqual(['http://140.82.121.4/a', 'http://140.82.121.5/b']);
  });

  it('blocks redirects to private targets before connecting', async () => {
    const seen: string[] = [];
    const fetchFn = async (input: string | URL | Request) => {
      const url = String(input);
      seen.push(url);
      return jsonResponse(302, 'http://169.254.169.254/latest/meta-data');
    };
    await expect(
      guardedFetch('http://140.82.121.4/a', {}, { allowPrivate: false, fetchFn: fetchFn as typeof fetch }),
    ).rejects.toThrow('private');
    // Only the first (public) URL was fetched; the redirect target was never connected.
    expect(seen).toEqual(['http://140.82.121.4/a']);
  });

  it('skips validation when the operator opted in to private networks', async () => {
    const fetchFn = async () => jsonResponse(200);
    const response = await guardedFetch(
      'http://127.0.0.1/hook',
      {},
      { allowPrivate: true, fetchFn: fetchFn as typeof fetch },
    );
    expect(response.status).toBe(200);
  });
});

const { app } = await useTestApp();

describe('webhook SSRF protection (default configuration)', () => {
  it('rejects registration of private-literal and non-http webhook URLs', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');

    for (const url of [
      'http://127.0.0.1:9000/hook',
      'http://169.254.169.254/latest/meta-data',
      'file:///etc/passwd',
      'ftp://example.com/x',
    ]) {
      const response = await admin.call('POST', '/projects/WEB/webhooks', { url, events: ['issue.updated'] });
      expect(response.status, url).toBe(400);
      expect(response.body.error.code).toBe('VALIDATION_ERROR');
    }

    // Public-looking hostnames still register (DNS is enforced at delivery).
    const ok = await admin.call('POST', '/projects/WEB/webhooks', {
      url: 'https://example.com/hook',
      events: ['issue.created'],
    });
    expect(ok.status).toBe(200);
  });

  it('rejects private URLs on update too', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const hook = await admin.ok('POST', '/projects/WEB/webhooks', {
      url: 'https://example.com/hook',
      events: ['issue.created'],
    });
    const response = await admin.call('PATCH', `/projects/WEB/webhooks/${hook.id}`, {
      url: 'http://192.168.1.1/hook',
    });
    expect(response.status).toBe(400);
  });

  it('blocks delivery to hostnames resolving to private addresses', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');

    const received: string[] = [];
    const { createServer } = await import('node:http');
    const server = createServer((req, res) => {
      received.push(req.url ?? '/');
      res.writeHead(200).end('ok');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;

    try {
      // `localhost` passes the static registration check but resolves to a private address.
      const hook = await admin.ok('POST', '/projects/WEB/webhooks', {
        url: `http://localhost:${port}/hook`,
        events: ['issue.created'],
      });
      await admin.ok('POST', '/projects/WEB/issues', { title: 'Trigger delivery' });

      let hooks: { lastError: string | null; lastStatus: number | null }[] = [];
      for (let i = 0; i < 50; i++) {
        ({ webhooks: hooks } = await admin.ok('GET', '/projects/WEB/webhooks'));
        if (hooks[0]!.lastError || hooks[0]!.lastStatus) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(received).toEqual([]);
      expect(hooks[0]!.lastStatus).toBeNull();
      expect(hooks[0]!.lastError).toMatch(/private|resolve/i);
      expect(hook.id).toBeTruthy();
    } finally {
      server.close();
    }
  });
});
