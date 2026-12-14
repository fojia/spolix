import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type pg from 'pg';
import type { Config } from '../config.ts';
import { createDb } from '../db/client.ts';
import { createStorage, isMissingStorageObjectError, resolveKeyPath, type Storage } from './storage.ts';

export const PRE_MIGRATION_BACKUP_PREFIX = 'pre-migration-';

/** Directory name for a pre-migration backup; the ISO timestamp keeps names chronologically sortable. */
export function preMigrationBackupName(date = new Date()) {
  return PRE_MIGRATION_BACKUP_PREFIX + date.toISOString().replace(/[:.]/g, '-');
}

async function listTables(client: pg.PoolClient) {
  const { rows } = await client.query(
    `select table_schema as s, table_name as t from information_schema.tables
     where table_schema in ('public', 'drizzle') and table_type = 'BASE TABLE'
     order by table_schema, table_name`,
  );
  return rows.map((r) => `${r.s}.${r.t}`);
}

async function downloadObjects(
  storage: Storage,
  uploadsDir: string,
  keys: string[],
  log: (message: string) => void,
) {
  let copied = 0;
  for (const key of keys) {
    try {
      const path = resolveKeyPath(uploadsDir, key);
      await mkdir(dirname(path), { recursive: true });
      await pipeline(await storage.get(key), createWriteStream(path));
      copied++;
    } catch (error) {
      if (!isMissingStorageObjectError(error)) throw error;
      log(`  uploads: warning: referenced object missing: ${key}`);
    }
  }
  return copied;
}

/**
 * Writes a full backup to `outDir` (db/*.jsonl + uploads/ + manifest.json).
 * All table reads run in a single REPEATABLE READ READ ONLY transaction, so every
 * table comes from the same database snapshot even while the application keeps writing.
 */
export async function backupDatabase(options: {
  pool: pg.Pool;
  storage: Storage;
  outDir: string;
  log?: (message: string) => void;
}) {
  const { pool, storage } = options;
  const log = options.log ?? (() => {});
  const outDir = resolve(options.outDir);
  const dbDir = join(outDir, 'db');
  await mkdir(dbDir, { recursive: true });

  const client = await pool.connect();
  try {
    const manifest: {
      version: number;
      createdAt: string;
      tables: Record<string, { file: string; rows: number }>;
    } = { version: 1, createdAt: new Date().toISOString(), tables: {} };
    let objectKeys: string[] = [];
    await client.query('begin isolation level repeatable read read only');
    try {
      const tables = await listTables(client);
      for (const qualified of tables) {
        const file = `${qualified.replace('.', '__')}.jsonl`;
        const [schema, table] = qualified.split('.');
        const { rows } = await client.query(`select row_to_json(t) as j from "${schema}"."${table}" t`);
        const content = rows.map((r) => JSON.stringify(r.j)).join('\n') + (rows.length ? '\n' : '');
        await writeFile(join(dbDir, file), content);
        manifest.tables[qualified] = { file: `db/${file}`, rows: rows.length };
        log(`  ${qualified}: ${rows.length} rows`);
      }
      const { rows: referencedObjects } = await client.query(
        `select storage_key as key from attachments
         union
         select jsonb_array_elements_text(storage_keys) as key from trash_items`,
      );
      objectKeys = referencedObjects.map((row) => row.key as string);
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
    const copied = await downloadObjects(storage, join(outDir, 'uploads'), objectKeys, log);
    log(copied ? `  uploads: ${copied} object(s) copied` : '  uploads: no objects');
    await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    log(`Backup written to ${outDir}`);
  } finally {
    client.release();
  }
}

/** Self-contained backup: opens its own pool and storage from the config. */
export async function backupToDirectory(
  config: Config,
  outDir: string,
  log: (message: string) => void = () => {},
) {
  const storage = await createStorage(config);
  const { pool } = createDb(config.DATABASE_URL);
  try {
    await backupDatabase({ pool, storage, outDir, log });
  } finally {
    await pool.end();
    await storage.close?.();
  }
}

/** Deletes all but the newest `keep` pre-migration backup directories inside `backupDir`. */
export async function prunePreMigrationBackups(backupDir: string, keep: number) {
  let entries;
  try {
    entries = await readdir(backupDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const dirs = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(PRE_MIGRATION_BACKUP_PREFIX))
    .map((entry) => entry.name)
    .sort();
  const pruned = dirs.slice(0, Math.max(0, dirs.length - keep));
  for (const name of pruned) {
    await rm(join(backupDir, name), { recursive: true, force: true });
  }
  return pruned;
}
