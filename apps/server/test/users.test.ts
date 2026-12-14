import { describe, expect, it } from 'vitest';
import { invitations, users } from '../src/db/schema.ts';
import { inviteAndAccept, setupWorkspace, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

describe('invitations', () => {
  it('invited user joins with the invited role and gets a session', async () => {
    const admin = await setupWorkspace(app);
    const invite = await app.inject({
      method: 'POST',
      url: '/api/v1/invitations',
      headers: { cookie: admin },
      payload: { email: 'Bob@Example.com', workspaceRole: 'member' },
    });
    expect(invite.statusCode).toBe(200);
    const { url, invitation } = invite.json();
    expect(invitation.email).toBe('bob@example.com');
    expect(url).toMatch(/^http:\/\/localhost:8080\/invite\//);

    const token = new URL(url).pathname.split('/').pop();
    const preview = await app.inject({ method: 'GET', url: `/api/v1/invitations/by-token/${token}` });
    expect(preview.json()).toEqual({ email: 'bob@example.com', workspaceName: 'Acme' });

    const accept = await app.inject({
      method: 'POST',
      url: `/api/v1/invitations/by-token/${token}/accept`,
      payload: { name: 'Bob', password: 'bob-password', locale: 'ru' },
    });
    expect(accept.statusCode).toBe(200);
    expect(accept.json().user).toMatchObject({
      email: 'bob@example.com',
      workspaceRole: 'member',
      locale: 'ru',
    });

    const reuse = await app.inject({
      method: 'POST',
      url: `/api/v1/invitations/by-token/${token}/accept`,
      payload: { name: 'Bob', password: 'bob-password', locale: 'ru' },
    });
    expect(reuse.json()).toEqual({ error: { code: 'INVITATION_INVALID' } });
  });

  it('rejects expired invitations', async () => {
    const admin = await setupWorkspace(app);
    const invite = await app.inject({
      method: 'POST',
      url: '/api/v1/invitations',
      headers: { cookie: admin },
      payload: { email: 'expired@example.com', workspaceRole: 'member' },
    });
    const token = new URL(invite.json().url).pathname.split('/').pop();
    await db.update(invitations).set({ expiresAt: new Date(Date.now() - 1000) });

    const preview = await app.inject({ method: 'GET', url: `/api/v1/invitations/by-token/${token}` });
    expect(preview.statusCode).toBe(404);
    expect(preview.json()).toEqual({ error: { code: 'INVITATION_INVALID' } });

    const accept = await app.inject({
      method: 'POST',
      url: `/api/v1/invitations/by-token/${token}/accept`,
      payload: { name: 'Expired', password: 'valid-password', locale: 'en' },
    });
    expect(accept.statusCode).toBe(404);
    expect(accept.json()).toEqual({ error: { code: 'INVITATION_INVALID' } });
    expect(await db.select({ id: users.id }).from(users)).toHaveLength(1);
  });

  it('validates the acceptance password without consuming the invitation', async () => {
    const admin = await setupWorkspace(app);
    const invite = await app.inject({
      method: 'POST',
      url: '/api/v1/invitations',
      headers: { cookie: admin },
      payload: { email: 'short@example.com', workspaceRole: 'member' },
    });
    const token = new URL(invite.json().url).pathname.split('/').pop();

    const weak = await app.inject({
      method: 'POST',
      url: `/api/v1/invitations/by-token/${token}/accept`,
      payload: { name: 'Short', password: 'short', locale: 'en' },
    });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().error.code).toBe('VALIDATION_ERROR');

    const preview = await app.inject({ method: 'GET', url: `/api/v1/invitations/by-token/${token}` });
    expect(preview.statusCode).toBe(200);
    const accepted = await app.inject({
      method: 'POST',
      url: `/api/v1/invitations/by-token/${token}/accept`,
      payload: { name: 'Short', password: 'valid-password', locale: 'en' },
    });
    expect(accepted.statusCode).toBe(200);
  });

  it('rejects inviting an existing user', async () => {
    const admin = await setupWorkspace(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/invitations',
      headers: { cookie: admin },
      payload: { email: 'admin@example.com', workspaceRole: 'member' },
    });
    expect(response.json()).toEqual({ error: { code: 'EMAIL_TAKEN' } });
  });

  it('re-inviting replaces the previous pending invitation; revoke removes it', async () => {
    const admin = await setupWorkspace(app);
    const invite = () =>
      app.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: { cookie: admin },
        payload: { email: 'c@example.com', workspaceRole: 'guest' },
      });
    const first = (await invite()).json();
    const second = (await invite()).json();

    const oldToken = new URL(first.url).pathname.split('/').pop();
    const old = await app.inject({ method: 'GET', url: `/api/v1/invitations/by-token/${oldToken}` });
    expect(old.statusCode).toBe(404);

    const list = await app.inject({ method: 'GET', url: '/api/v1/invitations', headers: { cookie: admin } });
    expect(list.json().invitations.map((i: { id: string }) => i.id)).toEqual([second.invitation.id]);

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/invitations/${second.invitation.id}`,
      headers: { cookie: admin },
    });
    const after = await app.inject({ method: 'GET', url: '/api/v1/invitations', headers: { cookie: admin } });
    expect(after.json().invitations).toEqual([]);
  });
});

describe('permissions', () => {
  it('member can list users but cannot invite or manage', async () => {
    const admin = await setupWorkspace(app);
    const { cookie } = await inviteAndAccept(app, admin, { email: 'm@example.com', workspaceRole: 'member' });

    const list = await app.inject({ method: 'GET', url: '/api/v1/users', headers: { cookie } });
    expect(list.statusCode).toBe(200);
    expect(list.json().users).toHaveLength(2);

    const invite = await app.inject({
      method: 'POST',
      url: '/api/v1/invitations',
      headers: { cookie },
      payload: { email: 'x@example.com', workspaceRole: 'member' },
    });
    expect(invite.statusCode).toBe(403);
    expect(invite.json()).toEqual({ error: { code: 'FORBIDDEN' } });
  });

  it('guest cannot list users', async () => {
    const admin = await setupWorkspace(app);
    const { cookie } = await inviteAndAccept(app, admin, { email: 'g@example.com', workspaceRole: 'guest' });
    const list = await app.inject({ method: 'GET', url: '/api/v1/users', headers: { cookie } });
    expect(list.statusCode).toBe(403);
  });

  it('only admin can change workspace settings', async () => {
    const admin = await setupWorkspace(app);
    const { cookie } = await inviteAndAccept(app, admin, { email: 'm@example.com', workspaceRole: 'member' });
    const payload = { name: 'Renamed', defaultLocale: 'ru' };
    const denied = await app.inject({
      method: 'PATCH',
      url: '/api/v1/workspace',
      headers: { cookie },
      payload,
    });
    expect(denied.statusCode).toBe(403);
    const ok = await app.inject({
      method: 'PATCH',
      url: '/api/v1/workspace',
      headers: { cookie: admin },
      payload,
    });
    expect(ok.json()).toEqual({ ...payload, timeZone: 'UTC' });
  });
});

describe('user management', () => {
  it('admin deactivates a user, which revokes their sessions and blocks login', async () => {
    const admin = await setupWorkspace(app);
    const { cookie, me } = await inviteAndAccept(app, admin, {
      email: 'd@example.com',
      workspaceRole: 'member',
    });

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${me.user.id}`,
      headers: { cookie: admin },
      payload: { isActive: false },
    });
    expect(response.json().isActive).toBe(false);

    const session = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(session.statusCode).toBe(401);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'd@example.com', password: 'user-password' },
    });
    expect(login.statusCode).toBe(401);
  });

  it('admin cannot modify themselves', async () => {
    const admin = await setupWorkspace(app);
    const me = (
      await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: admin } })
    ).json();
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/users/${me.user.id}`,
      headers: { cookie: admin },
      payload: { workspaceRole: 'member' },
    });
    expect(response.json()).toEqual({ error: { code: 'CANNOT_MODIFY_SELF' } });
  });
});
