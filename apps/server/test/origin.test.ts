import { describe, expect, it } from 'vitest';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app } = await useTestApp();

type Options = {
  cookie?: string;
  origin?: string;
  host?: string;
  payload?: unknown;
};

function request(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, options: Options = {}) {
  return app.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      ...(options.cookie ? { cookie: options.cookie } : {}),
      ...(options.origin !== undefined ? { origin: options.origin } : {}),
      ...(options.host ? { host: options.host } : {}),
    },
    ...(options.payload !== undefined ? { payload: options.payload as object } : {}),
  });
}

describe('Origin validation', () => {
  it('rejects state-changing API requests from foreign origins', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Origin target' });
    const foreign = 'https://evil.example';

    for (const [method, url, payload] of [
      ['POST', '/projects/WEB/issues', { title: 'CSRF' }],
      ['PATCH', `/issues/${issue.key}`, { title: 'CSRF' }],
      ['DELETE', `/issues/${issue.key}`, undefined],
    ] as const) {
      const response = await request(method, url, { cookie: admin.cookie, origin: foreign, payload });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: { code: 'FORBIDDEN' } });
    }

    const login = await request('POST', '/auth/login', {
      origin: foreign,
      payload: { email: 'admin@example.com', password: 'admin-password' },
    });
    expect(login.statusCode).toBe(403);
    expect(login.json()).toEqual({ error: { code: 'FORBIDDEN' } });

    const nullOrigin = await request('POST', '/projects/WEB/issues', {
      cookie: admin.cookie,
      origin: 'null',
      payload: { title: 'CSRF' },
    });
    expect(nullOrigin.statusCode).toBe(403);

    const get = await request('GET', '/projects/WEB', { cookie: admin.cookie, origin: foreign });
    expect(get.statusCode).toBe(200);
  });

  it('allows matching Host, missing Origin and the configured APP_URL origin', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');

    const sameHost = await request('POST', '/projects/WEB/issues', {
      cookie: admin.cookie,
      host: 'spolix.example',
      origin: 'http://spolix.example',
      payload: { title: 'Same host' },
    });
    expect(sameHost.statusCode).toBe(200);

    const absent = await request('POST', '/projects/WEB/issues', {
      cookie: admin.cookie,
      payload: { title: 'No origin' },
    });
    expect(absent.statusCode).toBe(200);

    const appUrl = await request('POST', '/projects/WEB/issues', {
      cookie: admin.cookie,
      host: 'internal-backend:9999',
      origin: 'http://localhost:8080',
      payload: { title: 'Configured public URL' },
    });
    expect(appUrl.statusCode).toBe(200);
  });
});
