import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { eq } from 'drizzle-orm';
import { loadConfig, type Config } from './config.ts';
import { createDb, runMigrations } from './db/client.ts';
import { attachments, sessions, trashItems, users } from './db/schema.ts';
import { backupToDirectory } from './lib/backup.ts';
import { hashPassword } from './lib/crypto.ts';
import { revokeApiTokens } from './lib/tokens.ts';
import { collectOrphanedObjects } from './lib/storage-gc.ts';
import { createStorage, resolveKeyPath, type Storage } from './lib/storage.ts';

const USAGE = `Usage: cli <command> [options]

Commands:
  backup --out <dir>     Write a full backup to <dir> (db/*.jsonl + uploads/ + manifest.json)
  restore --from <dir> --yes
                         Restore a backup into the database in DATABASE_URL.
                         Destructive: truncates all tables. Requires a database superuser.
  reset-password --email <email>
                         Generate a new password for a user and print it once.
  storage-migrate --to local|s3 [--from local|s3]
                         Copy all objects to another storage backend and verify the result.
                         --from defaults to STORAGE_DRIVER. The source is never deleted.
  storage-gc [--yes]     Remove attachment objects not referenced in the database and older than 24 hours.
                         Defaults to a dry run; --yes deletes the orphaned objects.

Environment: DATABASE_URL (required), STORAGE_DRIVER, UPLOAD_DIR (default ./data/uploads),
             S3_ENDPOINT, S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
             S3_FORCE_PATH_STYLE, APP_URL.`;

export function parseArgs(argv: string[]) {
  const [command, ...rest] = argv;
  const flags = new Map<string, string | true>();
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument: ${arg}`);
    const key = arg.slice(2);
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(key, next);
      i++;
    } else {
      flags.set(key, true);
    }
  }
  return { command, flags };
}

const flag = (flags: Map<string, string | true>, name: string) => {
  const value = flags.get(name);
  return typeof value === 'string' ? value : undefined;
};

export async function listFiles(root: string, prefix = ''): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const keys: string[] = [];
  for (const entry of entries) {
    const key = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      keys.push(...(await listFiles(join(root, entry.name), key)));
    } else if (entry.isFile()) {
      keys.push(key);
    }
  }
  return keys.sort();
}

export async function uploadFiles(storage: Storage, uploadsDir: string) {
  const keys = await listFiles(uploadsDir);
  for (const key of keys) {
    await storage.put(key, createReadStream(resolveKeyPath(uploadsDir, key)));
  }
  return keys.length;
}

export async function backup(outArg: string | undefined, config: Config) {
  if (!outArg) throw new Error('backup requires --out <dir>');
  await backupToDirectory(config, outArg, console.log);
}

export async function restore(fromArg: string | undefined, yes: boolean, config: Config) {
  if (!fromArg) throw new Error('restore requires --from <dir>');
  if (!yes) throw new Error('restore is destructive; pass --yes to confirm');
  const fromDir = resolve(fromArg);
  const manifest = JSON.parse(await readFile(join(fromDir, 'manifest.json'), 'utf8')) as {
    tables: Record<string, { file: string; rows: number }>;
  };

  const storage = await createStorage(config);
  const { db, pool } = createDb(config.DATABASE_URL);
  await runMigrations(db, pool);
  const client = await pool.connect();
  try {
    await client.query('begin');
    try {
      // Requires a role allowed to SET session_replication_role (superuser in most installs).
      await client.query(`set local session_replication_role = 'replica'`);
      // Skip drizzle's migration journal: runMigrations above already brought the
      // schema to the code's version; restoring an older journal would re-run migrations.
      const entries = Object.entries(manifest.tables).filter(([name]) => !name.startsWith('drizzle.'));
      const qualified = entries.map(([q]) => `"${q.replace('.', '"."')}"`);
      if (qualified.length) {
        await client.query(`truncate ${qualified.join(', ')} restart identity cascade`);
      }
      for (const [qualifiedName, meta] of entries) {
        const raw = await readFile(join(fromDir, meta.file), 'utf8');
        const rows = raw
          .split('\n')
          .filter((line) => line.length > 0)
          .map((line) => JSON.parse(line));
        const [schema, table] = qualifiedName.split('.');
        for (let i = 0; i < rows.length; i += 200) {
          const chunk = rows.slice(i, i + 200);
          await client.query(
            `insert into "${schema}"."${table}" select * from jsonb_populate_recordset(null::"${schema}"."${table}", $1::jsonb)`,
            [JSON.stringify(chunk)],
          );
        }
        console.log(`  ${qualifiedName}: ${rows.length} rows restored`);
      }
      await client.query('commit');
    } catch (error) {
      await client.query('rollback');
      throw error;
    }

    const restored = await uploadFiles(storage, join(fromDir, 'uploads'));
    console.log(restored ? `  uploads: ${restored} object(s) restored` : '  uploads: none in backup');
    console.log('Restore complete');
  } finally {
    client.release();
    await pool.end();
    await storage.close?.();
  }
}

export function parseStorageDriver(value: string | undefined, option: string): Config['STORAGE_DRIVER'] {
  if (value === 'local' || value === 's3') return value;
  throw new Error(`${option} must be local or s3`);
}

export async function migrateStorage(fromArg: string | undefined, toArg: string | undefined, config: Config) {
  if (!toArg) throw new Error('storage-migrate requires --to local|s3');
  const from = parseStorageDriver(fromArg ?? config.STORAGE_DRIVER, '--from');
  const to = parseStorageDriver(toArg, '--to');
  if (from === to) throw new Error('--from and --to must be different');

  const source = await createStorage({ ...config, STORAGE_DRIVER: from });
  let target: Storage | undefined;
  try {
    target = await createStorage({ ...config, STORAGE_DRIVER: to });
    const keys = await source.list();
    console.log(`  source (${from}): ${keys.length} object(s)`);
    let copied = 0;
    for (const key of keys) {
      await target.put(key, await source.get(key));
      copied++;
    }

    const targetKeys = await target.list();
    const targetSet = new Set(targetKeys);
    const missing = keys.filter((key) => !targetSet.has(key));
    if (targetKeys.length !== keys.length || missing.length) {
      throw new Error(
        `verification failed: source has ${keys.length} object(s), target has ${targetKeys.length}; ` +
          `${missing.length} source key(s) are missing. Use an empty target for migration.`,
      );
    }
    console.log(
      `Storage migration complete: copied ${copied} object(s) from ${from} to ${to}; ` +
        `verified ${targetKeys.length} object(s) at the target. The source was not deleted.`,
    );
  } finally {
    await target?.close?.();
    await source.close?.();
  }
}

export async function storageGc(yes: boolean, config: Config) {
  const storage = await createStorage(config);
  const { db, pool } = createDb(config.DATABASE_URL);
  try {
    const rows = await db.select({ storageKey: attachments.storageKey }).from(attachments);
    const trashRows = await db.select({ storageKeys: trashItems.storageKeys }).from(trashItems);
    const orphans = await collectOrphanedObjects(
      storage,
      [...rows.map((row) => row.storageKey), ...trashRows.flatMap((row) => row.storageKeys)],
      yes,
    );
    if (!yes) {
      console.log(`Dry run: ${orphans.length} orphaned object(s) older than 24 hours.`);
      for (const object of orphans.slice(0, 20)) console.log(`  ${object.key}`);
      if (orphans.length > 20) console.log('  …');
      if (orphans.length) console.log('Run with --yes to delete them.');
    } else {
      console.log(`Deleted ${orphans.length} orphaned object(s).`);
    }
  } finally {
    await pool.end();
    await storage.close?.();
  }
}

export async function resetPassword(emailArg: string | undefined, config: Config) {
  if (!emailArg) throw new Error('reset-password requires --email <email>');
  const { db, pool } = createDb(config.DATABASE_URL);
  try {
    const [user] = await db.select().from(users).where(eq(users.email, emailArg.toLowerCase())).limit(1);
    if (!user) throw new Error(`User not found: ${emailArg}`);
    const password = randomBytes(12).toString('base64url');
    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ passwordHash: await hashPassword(password), updatedAt: new Date() })
        .where(eq(users.id, user.id));
      await tx.delete(sessions).where(eq(sessions.userId, user.id));
      await revokeApiTokens(tx, user.id);
    });
    console.log(`New password for ${user.email}: ${password}`);
    console.log('All existing sessions and API tokens for this user were revoked.');
  } finally {
    await pool.end();
  }
}

export async function main(argv = process.argv.slice(2), config?: Config) {
  const { command, flags } = parseArgs(argv);
  if (!command) {
    console.log(USAGE);
    return 0;
  }

  config ??= loadConfig();
  try {
    switch (command) {
      case 'backup':
        await backup(flag(flags, 'out'), config);
        return 0;
      case 'restore':
        await restore(flag(flags, 'from'), flags.has('yes'), config);
        return 0;
      case 'reset-password':
        await resetPassword(flag(flags, 'email'), config);
        return 0;
      case 'storage-migrate':
        await migrateStorage(flag(flags, 'from'), flag(flags, 'to'), config);
        return 0;
      case 'storage-gc':
        await storageGc(flags.has('yes'), config);
        return 0;
      default:
        console.log(USAGE);
        return 1;
    }
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : error}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
