import { changePasswordInputSchema, loginInputSchema, meSchema, updateMeInputSchema } from '@app/shared';
import { and, eq, ne } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { sessions, users } from '../db/schema.ts';
import { requireAuth } from '../lib/auth.ts';
import { ldapAuthenticate, LdapUnavailableError, ldapEnabled } from '../lib/ldap.ts';
import { findOrProvisionExternalUser } from '../lib/provisioning.ts';
import { hashPassword, verifyPassword } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { clearSessionCookie, createSession, setSessionCookie } from '../lib/sessions.ts';
import { buildMe } from './workspace.ts';

let dummyHash: Promise<string> | null = null;
// Verify against a dummy hash for unknown users so response time doesn't reveal which emails exist.
const getDummyHash = () => (dummyHash ??= hashPassword('dummy-password-for-timing'));

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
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

  app.post('/auth/logout', async (request, reply) => {
    if (request.auth) {
      await app.db.delete(sessions).where(eq(sessions.id, request.auth.sessionId));
      app.events.revoke({ sessionId: request.auth.sessionId });
    }
    clearSessionCookie(reply);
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
      const [updated] = await app.db
        .update(users)
        .set({ ...request.body, updatedAt: new Date() })
        .where(eq(users.id, user.id))
        .returning();
      return buildMe(app.db, updated!);
    },
  );

  app.post(
    '/auth/me/password',
    { config: { rateLimit: {} }, schema: { body: changePasswordInputSchema } },
    async (request, reply) => {
      const { user, sessionId } = requireAuth(request);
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
