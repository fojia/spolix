import { describe, expect, it } from 'vitest';
import { ADMIN, setupWorkspace, useTestApp } from './helpers.ts';

const { app } = await useTestApp({ env: { APP_VERSION: '1.2.3-test' } });

describe('setup', () => {
  it('reports that setup is needed on an empty database', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/setup/status' });
    expect(response.json()).toEqual({ needsSetup: true });
  });

  it('creates the workspace and an admin session', async () => {
    const cookie = await setupWorkspace(app);
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({
      user: { email: ADMIN.email, workspaceRole: 'admin', locale: 'en' },
      workspace: { name: 'Acme', defaultLocale: 'en' },
    });
    const status = await app.inject({ method: 'GET', url: '/api/v1/setup/status' });
    expect(status.json()).toEqual({ needsSetup: false });
  });

  it('cannot run setup twice, even concurrently', async () => {
    const payload = { workspaceName: 'Acme', locale: 'en', ...ADMIN };
    const responses = await Promise.all(
      [0, 1, 2].map((i) =>
        app.inject({
          method: 'POST',
          url: '/api/v1/setup',
          payload: { ...payload, email: `a${i}@example.com` },
        }),
      ),
    );
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);
    expect(responses.find((r) => r.statusCode === 409)!.json()).toEqual({
      error: { code: 'SETUP_ALREADY_DONE' },
    });
  });

  it('rejects invalid input with VALIDATION_ERROR', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/setup',
      payload: { workspaceName: '', name: 'x', email: 'not-an-email', password: 'short', locale: 'de' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
  });
});

describe('health', () => {
  it('returns ok with the running version', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(response.json()).toEqual({ status: 'ok', version: '1.2.3-test' });
  });

  it('returns NOT_FOUND json for unknown api routes', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/nope' });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: { code: 'NOT_FOUND' } });
  });
});
