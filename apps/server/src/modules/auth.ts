import {
  authSessionListSchema,
  changePasswordInputSchema,
  loginInputSchema,
  meSchema,
  passwordResetInputSchema,
  passwordResetPreviewSchema,
  passwordResetRequestSchema,
  updateMeInputSchema,
} from '@app/shared';
import { and, desc, eq, gt, isNull, ne } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { passwordResets, sessions, users } from '../db/schema.ts';
import { requireAuth, requireSession } from '../lib/auth.ts';
import { ldapAuthenticate, LdapUnavailableError, ldapEnabled } from '../lib/ldap.ts';
import { findOrProvisionExternalUser } from '../lib/provisioning.ts';
import { hashPassword, hashToken, verifyPassword } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { issuePasswordReset } from '../lib/password-reset.ts';
import { revokeApiTokens } from '../lib/tokens.ts';
import { clearSessionCookie, createSession, setSessionCookie } from '../lib/sessions.ts';
import { buildMe } from './workspace.ts';

let dummyHash: Promise<string> | null = null;
// Verify against a dummy hash for unknown users so response time doesn't reveal which emails exist.
const getDummyHash = () => (dummyHash ??= hashPassword('dummy-password-for-timing'));

const RESET_TTL = 60 * 60 * 1000;
const resetTokenParams = z.object({ token: z.string().min(1).max(200) });

function resetTokenCondition(token: string) {
  return and(
    eq(passwordResets.tokenHash, hashToken(token)),
    isNull(passwordResets.usedAt),
    gt(passwordResets.expiresAt, new Date()),
  );
}

/** Background password-reset issuance, drained on shutdown so tests and restarts don't race the pool. */
const pendingResets = new Set<Promise<void>>();

/** Waits for password-reset issuance already queued (test seam, like webhooksIdle). */
export function passwordResetsIdle() {
  return Promise.all([...pendingResets]);
}

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  app.addHook('onClose', async () => {
    await Promise.all([...pendingResets]);
  });

  app.post(
    '/auth/login',
    {
      config: { rateLimit: {} },
      schema: { body: loginInputSchema, response: { 200: meSchema } },
    },
    async (request, reply) => {
      const { email: login, password } = request.body;
      const localEmail = login.toLowerCase();
      let [user] = await app.db.select().from(users).where(eq(users.email, localEmail)).limit(1);
      const valid = await verifyPassword(user?.passwordHash ?? (await getDummyHash()), password);
      if (!user || !user.passwordHash || !user.isActive || !valid) {
        if (!ldapEnabled(app.config)) throw new AppError('INVALID_CREDENTIALS');
        let identity;
        try {
          identity = await ldapAuthenticate(app.config, login, password, undefined, request.log);
        } catch (error) {
          if (error instanceof LdapUnavailableError) throw new AppError('LDAP_UNAVAILABLE');
          throw error;
        }
        if (!identity) throw new AppError('INVALID_CREDENTIALS');
        const provisioned = await findOrProvisionExternalUser(app.db, identity);
        if (!provisioned) throw new AppError('INVALID_CREDENTIALS');
        user = provisioned;
      }

      const session = await createSession(app.db, user.id, request);
      setSessionCookie(reply, app.config, session.token, session.expiresAt);
      return buildMe(app.db, user);
    },
  );

  app.post(
    '/auth/password-reset',
    { config: { rateLimit: {} }, schema: { body: passwordResetRequestSchema } },
    async (request, reply) => {
      // Uniform timing: the response never depends on whether the account exists.
      const email = request.body.email;
      const log = request.log;
      const task = (async () => {
        try {
          const [user] = await app.db.select().from(users).where(eq(users.email, email)).limit(1);
          if (app.emailer && user?.isActive && user.passwordHash) {
            const [recent] = await app.db
              .select({ id: passwordResets.id })
              .from(passwordResets)
              .where(
                and(
                  eq(passwordResets.userId, user.id),
                  isNull(passwordResets.usedAt),
                  gt(passwordResets.expiresAt, new Date()),
                  gt(passwordResets.createdAt, new Date(Date.now() - 60_000)),
                ),
              )
              .limit(1);
            if (!recent) await issuePasswordReset(app, user, RESET_TTL, 'short');
          }
        } catch (error) {
          log.warn({ err: error }, 'password reset request failed');
        }
      })();
      pendingResets.add(task);
      void task.finally(() => pendingResets.delete(task));
      return reply.status(204).send();
    },
  );

  app.get(
    '/auth/password-reset/:token',
    { schema: { params: resetTokenParams, response: { 200: passwordResetPreviewSchema } } },
    async (request) => {
      const [row] = await app.db
        .select({ user: users })
        .from(passwordResets)
        .innerJoin(users, eq(users.id, passwordResets.userId))
        .where(resetTokenCondition(request.params.token))
        .limit(1);
      if (!row?.user.isActive) throw new AppError('RESET_TOKEN_INVALID');
      return { email: row.user.email };
    },
  );

  app.post(
    '/auth/password-reset/:token',
    {
      config: { rateLimit: {} },
      schema: { params: resetTokenParams, body: passwordResetInputSchema },
    },
    async (request, reply) => {
      const token = request.params.token;
      const passwordHash = await hashPassword(request.body.password);
      const userId = await app.db.transaction(async (tx) => {
        const [reset] = await tx
          .update(passwordResets)
          .set({ usedAt: new Date() })
          .where(resetTokenCondition(token))
          .returning();
        if (!reset) throw new AppError('RESET_TOKEN_INVALID');
        const [user] = await tx.select().from(users).where(eq(users.id, reset.userId)).limit(1);
        if (!user?.isActive) throw new AppError('RESET_TOKEN_INVALID');
        await tx.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, user.id));
        await tx
          .delete(passwordResets)
          .where(and(eq(passwordResets.userId, user.id), isNull(passwordResets.usedAt)));
        await tx.delete(sessions).where(eq(sessions.userId, user.id));
        await revokeApiTokens(tx, user.id);
        return user.id;
      });
      app.events.revoke({ userId });
      return reply.status(204).send();
    },
  );

  app.post('/auth/logout', async (request, reply) => {
    if (request.auth) {
      await app.db.delete(sessions).where(eq(sessions.id, request.auth.sessionId));
      app.events.revoke({ sessionId: request.auth.sessionId });
    }
    clearSessionCookie(reply);
    return reply.status(204).send();
  });

  app.get('/auth/sessions', { schema: { response: { 200: authSessionListSchema } } }, async (request) => {
    const { user, sessionId } = requireSession(request);
    const rows = await app.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, user.id))
      .orderBy(desc(sessions.lastSeenAt), desc(sessions.createdAt));
    return {
      sessions: rows.map((row) => ({
        id: row.publicId,
        current: row.id === sessionId,
        userAgent: row.userAgent,
        ip: row.ip,
        createdAt: row.createdAt.toISOString(),
        lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
        expiresAt: row.expiresAt.toISOString(),
      })),
    };
  });

  app.delete(
    '/auth/sessions/:id',
    { schema: { params: z.object({ id: z.uuid() }) } },
    async (request, reply) => {
      const { user, sessionId } = requireSession(request);
      const [deleted] = await app.db
        .delete(sessions)
        .where(and(eq(sessions.publicId, request.params.id), eq(sessions.userId, user.id)))
        .returning({ internalId: sessions.id });
      if (!deleted) throw new AppError('NOT_FOUND');
      app.events.revoke({ sessionId: deleted.internalId });
      if (deleted.internalId === sessionId) clearSessionCookie(reply);
      return reply.status(204).send();
    },
  );

  app.delete('/auth/sessions', async (request, reply) => {
    const { user, sessionId } = requireSession(request);
    const deleted = await app.db
      .delete(sessions)
      .where(and(eq(sessions.userId, user.id), ne(sessions.id, sessionId)))
      .returning({ internalId: sessions.id });
    for (const row of deleted) app.events.revoke({ sessionId: row.internalId });
    return reply.status(204).send();
  });

  app.get('/auth/me', { schema: { response: { 200: meSchema } } }, async (request) =>
    buildMe(app.db, requireAuth(request).user),
  );

  app.patch(
    '/auth/me',
    { schema: { body: updateMeInputSchema, response: { 200: meSchema } } },
    async (request) => {
      const { user } = requireAuth(request);
      if (Object.keys(request.body).length === 0) return buildMe(app.db, user);
      const { emailNotifications, ...scalarInput } = request.body;
      const input: Partial<typeof users.$inferInsert> = { ...scalarInput, updatedAt: new Date() };
      if (emailNotifications) {
        input.emailNotifications = { ...user.emailNotifications };
        for (const [key, value] of Object.entries(emailNotifications)) {
          if (value !== undefined)
            input.emailNotifications[key as keyof typeof input.emailNotifications] = value;
        }
      }
      const [updated] = await app.db.update(users).set(input).where(eq(users.id, user.id)).returning();
      return buildMe(app.db, updated!);
    },
  );

  app.post(
    '/auth/me/password',
    { config: { rateLimit: {} }, schema: { body: changePasswordInputSchema } },
    async (request, reply) => {
      const { user, sessionId } = requireSession(request);
      const { currentPassword, newPassword } = request.body;
      if (!user.passwordHash || !(await verifyPassword(user.passwordHash, currentPassword))) {
        throw new AppError('WRONG_PASSWORD');
      }
      const passwordHash = await hashPassword(newPassword);
      await app.db.transaction(async (tx) => {
        await tx.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, user.id));
        await tx.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.id, sessionId)));
      });
      app.events.revoke({ userId: user.id });
      return reply.status(204).send();
    },
  );
};
