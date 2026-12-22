import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, or } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { apiTokens, users } from '../db/schema.ts';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export function generateToken() {
  const token = `spx_${randomBytes(24).toString('hex')}`;
  return { token, tokenHash: hash(token), prefix: token.slice(0, 12) };
}

/** Revokes all active API tokens of a user (password reset). */
export async function revokeApiTokens(db: Db | Tx, userId: string) {
  await db
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)));
}

/** Resolves a Bearer API token to its user; updates lastUsedAt at most once a minute. */
export async function resolveApiToken(db: Db, token: string) {
  if (!token.startsWith('spx_')) return null;
  const [row] = await db
    .select({ token: apiTokens, user: users })
    .from(apiTokens)
    .innerJoin(users, eq(users.id, apiTokens.userId))
    .where(
      and(
        eq(apiTokens.tokenHash, hash(token)),
        isNull(apiTokens.revokedAt),
        or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, new Date())),
      ),
    )
    .limit(1);
  if (!row || !row.user.isActive) return null;
  if (!row.token.lastUsedAt || Date.now() - row.token.lastUsedAt.getTime() > 60_000) {
    await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, row.token.id));
  }
  return { user: row.user, tokenId: row.token.id, scope: row.token.scope, agent: row.token.agent };
}
