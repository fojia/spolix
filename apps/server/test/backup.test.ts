import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import {
  createDb,
  hasPendingMigrations,
  MIGRATION_ADVISORY_LOCK_KEY,
  runMigrations,
} from '../src/db/client.ts';
import { attachments } from '../src/db/schema.ts';
import {
  backupDatabase,
  backupToDirectory,
  preMigrationBackupName,
  prunePreMigrationBackups,
} from '../src/lib/backup.ts';
import { createStorage } from '../src/lib/storage.ts';
import { TEST_DATABASE_URL } from './env.ts';
import { client, createProject, setupWorkspace, useTestApp } from './helpers.ts';

const { app, db, uploadDir } = await useTestApp();

function testConfig(env: NodeJS.ProcessEnv = {}) {
  return loadConfig({ DATABASE_URL: TEST_DATABASE_URL, NODE_ENV: 'test', ...env });
}

function scratchUrl(dbName: string) {
  const url = new URL(TEST_DATABASE_URL);
  url.pathname = `/${dbName}`;
  return url.toString();
}

async function withScratchDb<T>(name: string, fn: (url: string) => Promise<T>) {
  const url = new URL(TEST_DATABASE_URL);
  const admin = new pg.Client({
    connectionString: Object.assign(new URL(url), { pathname: '/postgres' }).toString(),
  });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();
  try {
    return await fn(scratchUrl(name));
  } finally {
    const cleaner = new pg.Client({
      connectionString: Object.assign(new URL(url), { pathname: '/postgres' }).toString(),
    });
    await cleaner.connect();
    await cleaner.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await cleaner.end();
  }
}

describe('backup', () => {
  it('reads all tables inside one repeatable-read read-only transaction', async () => {
    const { pool } = createDb(TEST_DATABASE_URL);
    const queries: string[] = [];
    const realConnect = pool.connect.bind(pool);
    pool.connect = async () => {
      const client = await realConnect();
      const realQuery = client.query.bind(client);
      client.query = ((text: string, ...rest: unknown[]) => {
        queries.push(text);
        return (realQuery as (...args: unknown[]) => unknown)(text, ...rest);
      }) as typeof client.query;
      return client;
    };
    try {
      const storage = await createStorage(testConfig({ UPLOAD_DIR: uploadDir }));
      const outDir = await mkdtemp(join(tmpdir(), 'backup-structure-'));
      await backupDatabase({ pool, storage, outDir });
    } finally {
      await pool.end();
    }
    expect(queries[0]).toBe('begin isolation level repeatable read read only');
    expect(queries.at(-1)).toBe('commit');
    expect(queries).not.toContain('rollback');
    const reads = queries.slice(1, -1);
    expect(reads.length).toBeGreaterThan(1);
    for (const read of reads) expect(read.trimStart().toLowerCase()).toMatch(/^select/);
  });

  it('writes table rows and uploads that match the database contents', async () => {
    const cookie = await setupWorkspace(app);
    const api = client(app, cookie);
    await createProject(api, 'BKU', 'kanban');
    const issue = await api.ok('POST', '/projects/BKU/issues', { title: 'Backed up' });
    const me = await api.ok('GET', '/auth/me');
    await db.insert(attachments).values({
      issueId: issue.id,
      uploaderId: me.user.id,
      filename: 'object.bin',
      contentType: 'application/octet-stream',
      size: 16,
      storageKey: 'nested/object.bin',
    });
    await mkdir(join(uploadDir, 'nested'), { recursive: true });
    await writeFile(join(uploadDir, 'nested/object.bin'), 'attachment-bytes');
    await writeFile(join(uploadDir, 'nested/orphan.bin'), 'orphan-bytes');

    const outDir = await mkdtemp(join(tmpdir(), 'backup-contents-'));
    await backupToDirectory(testConfig({ UPLOAD_DIR: uploadDir }), outDir);

    const manifest = JSON.parse(await readFile(join(outDir, 'manifest.json'), 'utf8'));
    expect(manifest.version).toBe(1);
    expect(manifest.tables['public.users'].rows).toBe(1);
    expect(manifest.tables['public.projects'].rows).toBe(1);

    const users = (await readFile(join(outDir, 'db/public__users.jsonl'), 'utf8')).trim().split('\n');
    expect(users).toHaveLength(1);
    expect(JSON.parse(users[0]!).email).toBe('admin@example.com');

    const projects = (await readFile(join(outDir, 'db/public__projects.jsonl'), 'utf8')).trim().split('\n');
    expect(JSON.parse(projects[0]!).key).toBe('BKU');

    expect(await readFile(join(outDir, 'uploads/nested/object.bin'), 'utf8')).toBe('attachment-bytes');
    await expect(readFile(join(outDir, 'uploads/nested/orphan.bin'), 'utf8')).rejects.toThrow();
    // The drizzle migration journal is part of the dump; restore skips it on purpose.
    expect(manifest.tables['drizzle.__drizzle_migrations'].rows).toBeGreaterThan(0);
  });
});

describe('prunePreMigrationBackups', () => {
  it('keeps the newest directories and never touches other entries', async () => {
    const root = await mkdtemp(join(tmpdir(), 'backup-prune-'));
    const names = Array.from({ length: 7 }, (_, i) => preMigrationBackupName(new Date(2026, 0, i + 1)));
    for (const name of names) await mkdir(join(root, name));
    await mkdir(join(root, '2026-01-08T00-00-00Z')); // a scheduled backup, not ours
    await writeFile(join(root, 'stray-file'), 'x');

    const pruned = await prunePreMigrationBackups(root, 5);
    expect(pruned).toEqual(names.slice(0, 2));
    expect((await readdir(root)).sort()).toEqual(
      ['2026-01-08T00-00-00Z', ...names.slice(2), 'stray-file'].sort(),
    );
  });

  it('tolerates a missing backup directory', async () => {
    expect(await prunePreMigrationBackups(join(tmpdir(), 'does-not-exist-spolix'), 5)).toEqual([]);
  });
});

describe('migrations', () => {
  it('reports no pending migrations on the migrated test database', async () => {
    const { pool } = createDb(TEST_DATABASE_URL);
    try {
      expect(await hasPendingMigrations(pool)).toBe(false);
    } finally {
      await pool.end();
    }
  });

  // Creating and dropping databases is slow (checkpoints), so the scratch-database
  // lifecycle is exercised once: pending detection both ways, a clean migration run
  // on a fresh database and release of the migration advisory lock.
  it('detects pending migrations, migrates a fresh database and releases the advisory lock', async () => {
    await withScratchDb('spolix_migration_test', async (url) => {
      const { db, pool } = createDb(url);
      try {
        expect(await hasPendingMigrations(pool)).toBe(true);
        await runMigrations(db, pool);
        expect(await hasPendingMigrations(pool)).toBe(false);
        const { rows: tables } = await pool.query(
          `select count(*)::int as n from information_schema.tables where table_schema = 'public'`,
        );
        expect(tables[0]!.n).toBeGreaterThan(10);

        // pg_try_advisory_lock only succeeds when no session holds the migration lock.
        const { rows } = await pool.query('select pg_try_advisory_lock($1) as free', [
          MIGRATION_ADVISORY_LOCK_KEY,
        ]);
        expect(rows[0]!.free).toBe(true);
        await pool.query('select pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
      } finally {
        await pool.end();
      }
    });
  }, 30000); // generous timeout: CREATE/DROP DATABASE forces checkpoints, taking seconds on some systems
});
