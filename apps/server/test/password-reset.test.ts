import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { passwordResets, users } from '../src/db/schema.ts';
import type { Emailer, EmailMessage } from '../src/lib/email.ts';
import { ADMIN, sessionCookie, setupWorkspace, useTestApp } from './helpers.ts';

const sent: EmailMessage[] = [];
const emailer: Emailer = {
  send: async (message) => {
    sent.push(message);
  },
};
const { app, db } = await useTestApp({ emailer });

const resetToken = () => {
  const message = sent.at(-1);
  if (!message) throw new Error('No email sent');
  return new URL(message.text.match(/https?:\/\/\S+/)![0]).pathname.split('/').pop()!;
};

describe('password reset', () => {
  it('providers flag reflects SMTP configuration', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/auth/providers' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ passwordReset: true });
  });

  it('returns 204 without enumeration and emails only active local users', async () => {
    await setupWorkspace(app);
    sent.length = 0;
    for (const email of ['missing@example.com', ADMIN.email]) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password-reset',
        payload: { email },
      });
      expect(response.statusCode).toBe(204);
    }
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: ADMIN.email });
    expect(sent[0]!.text).toContain('/reset-password/');
    expect(sent[0]!.text).toContain('expires in 1 hour');

    await db
      .insert(users)
      .values({ email: 'sso@example.com', name: 'SSO', locale: 'en', workspaceRole: 'member' });
    sent.length = 0;
    const sso = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset',
      payload: { email: 'sso@example.com' },
    });
    expect(sso.statusCode).toBe(204);
    expect(sent).toHaveLength(0);
  });

  it('throttle repeated self-service requests to one email per minute', async () => {
    await setupWorkspace(app);
    sent.length = 0;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/password-reset',
        payload: { email: ADMIN.email },
      });
      expect(response.statusCode).toBe(204);
    }
    expect(sent).toHaveLength(1);
    expect(await db.select().from(passwordResets)).toHaveLength(1);
  });

  it('previews a valid token and rejects invalid or expired tokens', async () => {
    await setupWorkspace(app);
    sent.length = 0;
    await app.inject({ method: 'POST', url: '/api/v1/auth/password-reset', payload: { email: ADMIN.email } });
    const token = resetToken();
    const preview = await app.inject({ method: 'GET', url: `/api/v1/auth/password-reset/${token}` });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toEqual({ email: ADMIN.email });

    const invalid = await app.inject({ method: 'GET', url: '/api/v1/auth/password-reset/not-a-token' });
    expect(invalid.statusCode).toBe(404);
    expect(invalid.json()).toEqual({ error: { code: 'RESET_TOKEN_INVALID' } });

    await db.update(passwordResets).set({ expiresAt: new Date(Date.now() - 1000) });
    const expired = await app.inject({ method: 'GET', url: `/api/v1/auth/password-reset/${token}` });
    expect(expired.statusCode).toBe(404);
  });

  it('resets once, revokes all sessions, and allows login only with the new password', async () => {
    const cookie = await setupWorkspace(app);
    sent.length = 0;
    await app.inject({ method: 'POST', url: '/api/v1/auth/password-reset', payload: { email: ADMIN.email } });
    const token = resetToken();

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/auth/password-reset/${token}`,
      payload: { password: 'replacement-password' },
    });
    expect(response.statusCode).toBe(204);

    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          payload: { email: ADMIN.email, password: ADMIN.password },
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          payload: { email: ADMIN.email, password: 'replacement-password' },
        })
      ).statusCode,
    ).toBe(200);

    for (const method of ['GET', 'POST'] as const) {
      const reuse = await app.inject({
        method,
        url: `/api/v1/auth/password-reset/${token}`,
        ...(method === 'POST' ? { payload: { password: 'another-password' } } : {}),
      });
      expect(reuse.statusCode).toBe(404);
    }
  });

  it('admin reset links are manageable, work for passwordless users, and reflect email delivery', async () => {
    const adminCookie = await setupWorkspace(app);
    const [sso] = await db
      .insert(users)
      .values({ email: 'oidc-only@example.com', name: 'OIDC', locale: 'en', workspaceRole: 'member' })
      .returning();

    const memberCookie = sessionCookie(
      await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { email: ADMIN.email, password: ADMIN.password },
      }),
    );
    await db.update(users).set({ workspaceRole: 'member' }).where(eq(users.email, ADMIN.email));
    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${sso!.id}/password-reset`,
      headers: { cookie: memberCookie },
    });
    expect(forbidden.statusCode).toBe(403);

    // The setup admin was demoted above, so promote it again for the success case.
    await db.update(users).set({ workspaceRole: 'admin' }).where(eq(users.email, ADMIN.email));
    sent.length = 0;
    const created = await app.inject({
      method: 'POST',
      url: `/api/v1/users/${sso!.id}/password-reset`,
      headers: { cookie: adminCookie },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toMatchObject({ emailed: true });
    expect(created.json().url).toContain('/reset-password/');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('expires in 24 hours');

    const token = new URL(created.json().url).pathname.split('/').pop();
    const reset = await app.inject({
      method: 'POST',
      url: `/api/v1/auth/password-reset/${token}`,
      payload: { password: 'first-local-password' },
    });
    expect(reset.statusCode).toBe(204);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: 'oidc-only@example.com', password: 'first-local-password' },
    });
    expect(login.statusCode).toBe(200);
  });
});

describe('password reset without SMTP', async () => {
  const bare = await useTestApp();

  it('reports passwordReset false, sends no email, and admin returns emailed false', async () => {
    const providers = await bare.app.inject({ method: 'GET', url: '/api/v1/auth/providers' });
    expect(providers.json().passwordReset).toBe(false);

    const cookie = await setupWorkspace(bare.app);
    const self = await bare.app.inject({
      method: 'POST',
      url: '/api/v1/auth/password-reset',
      payload: { email: ADMIN.email },
    });
    expect(self.statusCode).toBe(204);

    const me = await bare.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });
    const created = await bare.app.inject({
      method: 'POST',
      url: `/api/v1/users/${me.json().user.id}/password-reset`,
      headers: { cookie },
    });
    expect(created.statusCode).toBe(200);
    expect(created.json()).toMatchObject({ emailed: false });
    expect(created.json().url).toContain('/reset-password/');
  });
});
