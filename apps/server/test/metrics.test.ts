import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { createProject, sessionCookie, setupTeam, useTestApp } from './helpers.ts';
import { TEST_DATABASE_URL } from './env.ts';

const token = 'metrics-test-token-123';
const { app: disabledApp } = await useTestApp();
const { app } = await useTestApp({ env: { METRICS_TOKEN: token } });

describe('metrics', () => {
  it('is disabled without METRICS_TOKEN', async () => {
    const response = await disabledApp.inject({ method: 'GET', url: '/metrics' });
    expect(response.statusCode).toBe(404);
  });

  it('requires the bearer token and exposes app, HTTP, pool, runtime and websocket metrics', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'A' });
    await admin.ok('GET', `/issues/${issue.key}`);

    expect((await app.inject({ method: 'GET', url: '/metrics' })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'GET', url: '/metrics', headers: { authorization: 'Bearer wrong' } }))
        .statusCode,
    ).toBe(401);

    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'admin@example.com', password: 'admin-password' },
    });
    const ws = await app.injectWS('/api/v1/ws', { headers: { cookie: sessionCookie(login) } });
    const response = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/plain');
    expect(response.body).toContain('spolix_app_info{version="dev"} 1');
    expect(response.body).toContain(
      'spolix_http_requests_total{method="GET",route="/api/v1/issues/:issueKey",status_code="200"}',
    );
    expect(response.body).toContain('spolix_db_pool_connections{state="total"}');
    expect(response.body).toContain('process_cpu_user_seconds_total');
    expect(response.body).toContain('spolix_websocket_connections{endpoint="realtime"} 1');
    ws.terminate();
  });

  it('rejects a short metrics token', () => {
    expect(() =>
      loadConfig({ DATABASE_URL: TEST_DATABASE_URL, NODE_ENV: 'test', METRICS_TOKEN: 'short' }),
    ).toThrow('METRICS_TOKEN');
  });
});
