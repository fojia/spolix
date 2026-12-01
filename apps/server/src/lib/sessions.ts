import { and, eq, gt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.ts';
import type { Db, Tx } from '../db/client.ts';
import { sessions, users } from '../db/schema.ts';
import { createToken, hashToken } from './crypto.ts';

export const SESSION_COOKIE = 'sid';
const DAY = 24 * 60 * 60 * 1000;
const SESSION_TTL = 30 * DAY;
const RENEW_THRESHOLD = 15 * DAY;

export async function createSession(db: Db | Tx, userId: string, request: FastifyRequest) {
  const { token, hash } = createToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL);
  await db.insert(sessions).values({
    id: hash,
    userId,
    expiresAt,
    userAgent: request.headers['user-agent']?.slice(0, 500) ?? null,
    ip: request.ip,
  });
  return { token, expiresAt };
}

export function setSessionCookie(reply: FastifyReply, config: Config, token: string, expiresAt: Date) {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.COOKIE_SECURE,
    expires: expiresAt,
  });
}

export function clearSessionCookie(reply: FastifyReply) {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

export async function resolveSession(db: Db, token: string) {
  const id = hashToken(token);
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date()), eq(users.isActive, true)))
    .limit(1);
  if (!row) return null;

  let renewedExpiresAt: Date | null = null;
  if (row.session.expiresAt.getTime() - Date.now() < RENEW_THRESHOLD) {
    renewedExpiresAt = new Date(Date.now() + SESSION_TTL);
    await db.update(sessions).set({ expiresAt: renewedExpiresAt }).where(eq(sessions.id, id));
  }
  return { sessionId: id, user: row.user, renewedExpiresAt };
}
