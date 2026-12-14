import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

// The delivery test posts to a 127.0.0.1 receiver — the operator opt-out for private
// webhook targets is required; webhook-ssrf.test.ts covers the default blocking behavior.
const { app } = await useTestApp({ env: { WEBHOOKS_ALLOW_PRIVATE_NETWORKS: 'true' } });

describe('api tokens', () => {
  it('creates, lists, uses and revokes bearer tokens', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');

    const created = await admin.ok('POST', '/auth/tokens', { name: 'ci' });
    expect(created.token).toMatch(/^spx_/);
    expect(created.prefix).toBe(created.token.slice(0, 12));

    const { tokens } = await admin.ok('GET', '/auth/tokens');
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.name).toBe('ci');
    expect(JSON.stringify(tokens)).not.toContain(created.token);

    // Bearer token authenticates API calls.
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${created.token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().user.email).toBe('admin@example.com');

    // Projects list works too.
    const projects = await app.inject({
      method: 'GET',
      url: '/api/v1/projects',
      headers: { authorization: `Bearer ${created.token}` },
    });
    expect(projects.statusCode).toBe(200);

    // Tokens with the legacy prefix are rejected like any other unknown token.
    const legacy = `jtn_${randomBytes(24).toString('hex')}`;
    const legacyRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${legacy}` },
    });
    expect(legacyRes.statusCode).toBe(401);

    await admin.ok('DELETE', `/auth/tokens/${created.id}`);
    const after = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${created.token}` },
    });
    expect(after.statusCode).toBe(401);
  });
  it('stops authenticating tokens when their user is deactivated', async () => {
    const { admin, member } = await setupTeam(app);
    const created = await member.ok('POST', '/auth/tokens', { name: 'automation' });

    const before = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${created.token}` },
    });
    expect(before.statusCode).toBe(200);

    await admin.ok('PATCH', `/users/${member.id}`, { isActive: false });
    const after = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { authorization: `Bearer ${created.token}` },
    });
    expect(after.statusCode).toBe(401);
  });
});

describe('webhooks', () => {
  it('delivers signed payloads on issue changes', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');

    // Local receiver capturing requests.
    const received: { headers: Record<string, unknown>; body: string }[] = [];
    const { createServer } = await import('node:http');
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        received.push({ headers: req.headers, body });
        res.writeHead(200).end('ok');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;

    try {
      const hook = await admin.ok('POST', '/projects/WEB/webhooks', {
        url: `http://127.0.0.1:${port}/hook`,
        events: [
          'issue.created',
          'issue.updated',
          'project.updated',
          'comment.created',
          'comment.updated',
          'comment.deleted',
        ],
      });
      expect(hook.secret).toBeTruthy();

      const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Webhook me' });
      // Delivery is async; poll briefly.
      for (let i = 0; i < 50 && received.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
      expect(received.length).toBeGreaterThan(0);
      const payload = JSON.parse(received[0]!.body);
      expect(payload.event).toBe('issue.created');
      expect(payload.projectKey).toBe('WEB');
      expect(payload.data.type).toBe('issue.changed');
      expect(received[0]!.headers['x-app-signature']).toMatch(/^sha256=/);

      const body = { type: 'doc', content: [] };
      const comment = await admin.ok('POST', `/issues/${issue.key}/comments`, { body, internal: true });
      await admin.ok('PATCH', `/issues/${issue.key}/comments/${comment.id}`, { body });
      await admin.ok('DELETE', `/issues/${issue.key}/comments/${comment.id}`);
      for (let i = 0; i < 50; i++) {
        const events = received.map((r) => JSON.parse(r.body).event).filter((e) => e.startsWith('comment.'));
        if (events.length >= 3) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const commentPayloads = received
        .map((r) => JSON.parse(r.body))
        .filter((p) => p.event.startsWith('comment.'));
      expect(commentPayloads.map((p) => p.event)).toEqual([
        'comment.created',
        'comment.updated',
        'comment.deleted',
      ]);
      expect(commentPayloads.map((p) => p.data.action)).toEqual(['created', 'updated', 'deleted']);
      for (const p of commentPayloads) {
        expect(p.data).toMatchObject({ commentId: comment.id, internal: true, issueId: issue.id });
      }

      const { webhooks: hooks } = await admin.ok('GET', '/projects/WEB/webhooks');
      expect(hooks[0]!.lastStatus).toBe(200);
      expect(hooks[0]!.lastError).toBeNull();

      // Disabled hook stops delivery.
      await admin.ok('PATCH', `/projects/WEB/webhooks/${hook.id}`, { enabled: false });
      const before = received.length;
      await admin.ok('POST', '/projects/WEB/issues', { title: 'Second' });
      await new Promise((r) => setTimeout(r, 300));
      expect(received.length).toBe(before);
    } finally {
      server.close();
    }
  });
});

describe('oidc', () => {
  it('reports providers and 404s login when OIDC is not configured', async () => {
    const providers = await app.inject({ method: 'GET', url: '/api/v1/auth/providers' });
    expect(providers.statusCode).toBe(200);
    expect(providers.json()).toEqual({ oidc: false, ldap: false, passwordReset: false });

    const login = await app.inject({ method: 'GET', url: '/api/v1/auth/oidc/login' });
    expect(login.statusCode).toBe(404);
  });
});
