import { and, eq, gt, isNull, or } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.ts';
import type { Db, Tx } from '../db/client.ts';
import { apiTokens, sessions, users, type UserRow } from '../db/schema.ts';
import type { AuthContext } from './auth.ts';
import { createToken, hashToken } from './crypto.ts';

export const SESSION_COOKIE = 'sid';
const DAY = 24 * 60 * 60 * 1000;
const SESSION_TTL = 30 * DAY;
const RENEW_THRESHOLD = 15 * DAY;
const SEEN_THROTTLE = 5 * 60 * 1000;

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
  const renew = row.session.expiresAt.getTime() - Date.now() < RENEW_THRESHOLD;
  if (renew) renewedExpiresAt = new Date(Date.now() + SESSION_TTL);
  // Activity timestamps are written at most once per 5 minutes per session.
  const seenDue = !row.session.lastSeenAt || Date.now() - row.session.lastSeenAt.getTime() > SEEN_THROTTLE;
  if (renew || seenDue) {
    await db
      .update(sessions)
      .set({
        ...(renewedExpiresAt ? { expiresAt: renewedExpiresAt } : {}),
        ...(seenDue ? { lastSeenAt: new Date() } : {}),
      })
      .where(eq(sessions.id, id));
  }
  return { sessionId: id, user: row.user, renewedExpiresAt };
}

/** Reloads the identity behind an existing auth context, or null when it is no longer valid. */
export async function refreshAuth(db: Db, auth: AuthContext): Promise<UserRow | null> {
  if (auth.sessionId.startsWith('token:')) {
    const tokenId = auth.sessionId.slice('token:'.length);
    const [row] = await db
      .select({ user: users })
      .from(apiTokens)
      .innerJoin(users, eq(users.id, apiTokens.userId))
      .where(
        and(
          eq(apiTokens.id, tokenId),
          isNull(apiTokens.revokedAt),
          eq(users.isActive, true),
          or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, new Date())),
        ),
      )
      .limit(1);
    return row?.user ?? null;
  }
  const [row] = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, auth.sessionId), gt(sessions.expiresAt, new Date()), eq(users.isActive, true)))
    .limit(1);
  return row?.user ?? null;
}
