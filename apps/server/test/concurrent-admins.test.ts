import { and, eq, isNull } from 'drizzle-orm';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { users } from '../src/db/schema.ts';
import { TEST_DATABASE_URL } from './env.ts';
import { inviteAndAccept, setupWorkspace, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

describe('last-admin protection under concurrency', () => {
  it('two admins demoting each other leave exactly one active admin', async () => {
    const adminCookie = await setupWorkspace(app);
    const second = await inviteAndAccept(app, adminCookie, {
      email: 'admin2@example.com',
      workspaceRole: 'admin',
    });
    const firstMe = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: { cookie: adminCookie },
    });
    const firstId = firstMe.json().user.id as string;
    const secondId = second.me.user.id as string;

    // Hold the advisory lock externally so both requests pass authentication and
    // permission checks (as admins) and then queue inside their transactions.
    const holder = new pg.Client({ connectionString: TEST_DATABASE_URL });
    await holder.connect();
    await holder.query('begin');
    await holder.query('select pg_advisory_xact_lock(2)');

    const demote = (cookie: string, id: string) =>
      app.inject({
        method: 'PATCH',
        url: `/api/v1/users/${id}`,
        headers: { cookie },
        payload: { workspaceRole: 'member' },
      });

    try {
      const pending = Promise.all([demote(adminCookie, secondId), demote(second.cookie, firstId)]);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await holder.query('commit');
      const results = await pending;
      const codes = results.map((r) => r.statusCode).sort();
      expect(codes).toEqual([200, 409]);
      const loser = results.find((r) => r.statusCode === 409)!;
      expect(loser.json().error.code).toBe('LAST_ADMIN');
    } finally {
      await holder.query('rollback').catch(() => {});
      await holder.end();
    }

    const activeAdmins = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.workspaceRole, 'admin'), eq(users.isActive, true), isNull(users.deletedAt)));
    expect(activeAdmins).toHaveLength(1);
  });
});
