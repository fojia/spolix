import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { MIGRATIONS_DIR } from '../paths.ts';
import * as schema from './schema.ts';

export function createDb(url: string) {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const db = drizzle(pool, { schema, casing: 'snake_case' });
  return { db, pool };
}

export type Db = ReturnType<typeof createDb>['db'];
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Fixed PostgreSQL advisory lock key that serializes migrations across app instances:
 * 0x73706f6c6978, the ASCII bytes of "spolix" as a big-endian integer. Any fixed int64
 * would do; it only has to be identical for every instance sharing one database.
 */
export const MIGRATION_ADVISORY_LOCK_KEY = 0x73706f6c6978;

type MigrationJournalEntry = { tag: string; when: number };

function readMigrationJournal(): MigrationJournalEntry[] {
  const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8')) as {
    entries: MigrationJournalEntry[];
  };
  return journal.entries;
}

/**
 * Mirrors drizzle's migrator logic (see pg-core dialect): a migration is pending when its
 * journal timestamp is newer than the latest `created_at` in `drizzle.__drizzle_migrations`.
 * Creates the bookkeeping schema/table when missing, exactly like the migrator itself does.
 */
export async function hasPendingMigrations(pool: pg.Pool) {
  await pool.query('create schema if not exists drizzle');
  await pool.query(
    'create table if not exists drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)',
  );
  const { rows } = await pool.query(
    'select created_at from drizzle.__drizzle_migrations order by created_at desc limit 1',
  );
  const lastCreatedAt = rows[0]?.created_at == null ? null : Number(rows[0].created_at);
  return readMigrationJournal().some((entry) => lastCreatedAt === null || entry.when > lastCreatedAt);
}

/**
 * Applies pending migrations. A session-level advisory lock serializes all app instances:
 * the lock is acquired first and only released after `migrate` finishes, so concurrent
 * starters queue up instead of racing. `beforeMigrate` runs inside the locked section with
 * the pending flag — callers use it for pre-migration backups, which must not be skipped
 * or duplicated when several instances start at once.
 */
export async function runMigrations(
  db: Db,
  pool: pg.Pool,
  beforeMigrate?: (pending: boolean) => Promise<void>,
) {
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
    try {
      const pending = await hasPendingMigrations(pool);
      await beforeMigrate?.(pending);
      await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    } finally {
      // The lock is session-scoped: if the connection dies, PostgreSQL releases it.
      await client.query('select pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}
