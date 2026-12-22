import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { purgeExpiredAuth } from '../src/lib/auth-sweep.ts';
import { passwordResets, sessions, users } from '../src/db/schema.ts';
import { setupTeam, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

describe('purgeExpiredAuth', () => {
  it('deletes expired sessions and stale password resets only', async () => {
    const { admin } = await setupTeam(app);
    const now = new Date();
    const expired = new Date(now.getTime() - 60_000);
    const live = new Date(now.getTime() + 60_000);
    const stale = new Date(now.getTime() - 25 * 60 * 60 * 1000);
    const fresh = new Date(now.getTime() - 60_000);

    await db.insert(sessions).values([
      { id: 'expired-session', userId: admin.id, expiresAt: expired },
      { id: 'live-session', userId: admin.id, expiresAt: live },
    ]);
    await db.insert(passwordResets).values([
      { userId: admin.id, tokenHash: 'rst-stale', expiresAt: stale },
      { userId: admin.id, tokenHash: 'rst-fresh', expiresAt: fresh },
    ]);

    const result = await purgeExpiredAuth(db, now);
    expect(result).toEqual({ sessions: 1, passwordResets: 1 });

    const remainingSessions = await db.select({ id: sessions.id }).from(sessions);
    const ids = remainingSessions.map((r) => r.id);
    expect(ids).toContain('live-session');
    expect(ids).not.toContain('expired-session');
    const remainingResets = await db.select({ tokenHash: passwordResets.tokenHash }).from(passwordResets);
    expect(remainingResets.map((r) => r.tokenHash)).toEqual(['rst-fresh']);
    expect(await db.select({ id: users.id }).from(users).where(eq(users.id, admin.id))).toHaveLength(1);
  });
});
