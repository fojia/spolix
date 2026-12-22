import { lt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/client.ts';
import { passwordResets, sessions } from '../db/schema.ts';

/** Deletes expired sessions and password-reset rows stale for over a day past expiry. */
export async function purgeExpiredAuth(db: Db, now = new Date()) {
  const removedSessions = await db
    .delete(sessions)
    .where(lt(sessions.expiresAt, now))
    .returning({ id: sessions.id });
  const cutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const removedResets = await db
    .delete(passwordResets)
    .where(lt(passwordResets.expiresAt, cutoff))
    .returning({ id: passwordResets.id });
  return { sessions: removedSessions.length, passwordResets: removedResets.length };
}

export function registerAuthSweep(app: FastifyInstance) {
  const sweep = setInterval(
    () => {
      void purgeExpiredAuth(app.db).catch((error) => app.log.warn({ err: error }, 'auth sweep failed'));
    },
    60 * 60 * 1000,
  );
  sweep.unref();
  app.addHook('onClose', async () => clearInterval(sweep));
}
