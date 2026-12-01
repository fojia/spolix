import { meSchema, setupInputSchema, setupStatusSchema } from '@app/shared';
import { sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { users, workspace } from '../db/schema.ts';
import { hashPassword } from '../lib/crypto.ts';
import { AppError } from '../lib/errors.ts';
import { createSession, setSessionCookie } from '../lib/sessions.ts';
import { buildMe, getWorkspace } from './workspace.ts';

const SETUP_LOCK_ID = 1;

export const setupRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/setup/status', { schema: { response: { 200: setupStatusSchema } } }, async () => ({
    needsSetup: (await getWorkspace(app.db)) === null,
  }));

  app.post(
    '/setup',
    {
      config: { rateLimit: {} },
      schema: { body: setupInputSchema, response: { 200: meSchema } },
    },
    async (request, reply) => {
      const { workspaceName, name, email, password, locale } = request.body;
      const passwordHash = await hashPassword(password);

      const { me, session } = await app.db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(${SETUP_LOCK_ID})`);
        if (await getWorkspace(tx)) throw new AppError('SETUP_ALREADY_DONE');
        await tx.insert(workspace).values({ name: workspaceName, defaultLocale: locale });
        const [user] = await tx
          .insert(users)
          .values({ email, name, passwordHash, locale, workspaceRole: 'admin' })
          .returning();
        const session = await createSession(tx, user!.id, request);
        return { me: await buildMe(tx, user!), session };
      });

      setSessionCookie(reply, app.config, session.token, session.expiresAt);
      return me;
    },
  );
};
