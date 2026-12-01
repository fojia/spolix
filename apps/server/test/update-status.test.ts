import { describe, expect, it } from 'vitest';
import type { FetchLike } from '../src/lib/update-check.ts';
import { inviteAndAccept, setupWorkspace, useTestApp } from './helpers.ts';

const release =
  (tag: string): FetchLike =>
  async () => ({
    ok: true,
    json: async () => ({ tag_name: tag, html_url: `https://github.com/fojia/spolix/releases/tag/${tag}` }),
  });

const { app } = await useTestApp({
  env: { APP_VERSION: '0.1.0' },
  updateCheckFetch: release('v0.2.0'),
});
const disabled = await useTestApp({ env: { APP_VERSION: '0.1.0', UPDATE_CHECK: 'false' } });

describe('admin update-status', () => {
  it('requires an admin', async () => {
    const anonymous = await app.inject({ method: 'GET', url: '/api/v1/admin/update-status' });
    expect(anonymous.statusCode).toBe(401);

    const adminCookie = await setupWorkspace(app);
    const member = await inviteAndAccept(app, adminCookie, {
      email: 'member@example.com',
      workspaceRole: 'member',
    });
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/update-status',
      headers: { cookie: member.cookie },
    });
    expect(forbidden.statusCode).toBe(403);

    const allowed = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/update-status',
      headers: { cookie: adminCookie },
    });
    expect(allowed.statusCode).toBe(200);
  });

  it('reports no update before the first check runs', async () => {
    const cookie = await setupWorkspace(app);
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/update-status',
      headers: { cookie },
    });
    expect(response.json()).toEqual({
      currentVersion: '0.1.0',
      disabled: false,
      checkedAt: null,
      update: null,
    });
  });

  it('reports a newer release after a successful check', async () => {
    const cookie = await setupWorkspace(app);
    await app.updateChecker.checkNow();
    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/update-status',
      headers: { cookie },
    });
    const body = response.json();
    expect(body.currentVersion).toBe('0.1.0');
    expect(body.update).toEqual({
      version: '0.2.0',
      url: 'https://github.com/fojia/spolix/releases/tag/v0.2.0',
    });
    expect(typeof body.checkedAt).toBe('string');
  });

  it('reports disabled when the check is turned off', async () => {
    const cookie = await setupWorkspace(disabled.app);
    const response = await disabled.app.inject({
      method: 'GET',
      url: '/api/v1/admin/update-status',
      headers: { cookie },
    });
    expect(response.json()).toEqual({
      currentVersion: '0.1.0',
      disabled: true,
      checkedAt: null,
      update: null,
    });
  });
});
