import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { createStorage } from '../src/lib/storage.ts';
import { createDb, runMigrations } from '../src/db/client.ts';
import { main } from '../src/cli.ts';
import { TEST_DATABASE_URL } from './env.ts';

const execFileAsync = promisify(execFile);
const cli = join(process.cwd(), 'src/cli.ts');

type CliResult = { code: number; stdout: string; stderr: string };

async function runCli(args: string[], env: NodeJS.ProcessEnv = {}): Promise<CliResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, ['--import', 'tsx', cli, ...args], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DATABASE_URL: TEST_DATABASE_URL,
        NODE_ENV: 'test',
        APP_URL: 'http://localhost:8080',
        ...env,
      },
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' };
  }
}

async function runMain(args: string[], env: NodeJS.ProcessEnv = {}): Promise<CliResult> {
  const config = loadConfig({
    DATABASE_URL: TEST_DATABASE_URL,
    NODE_ENV: 'test',
    APP_URL: 'http://localhost:8080',
    ...env,
  });
  const stdout: string[] = [];
  const stderr: string[] = [];
  const log = console.log;
  const error = console.error;
  console.log = (...parts: unknown[]) => stdout.push(parts.map(String).join(' '));
  console.error = (...parts: unknown[]) => stderr.push(parts.map(String).join(' '));
  try {
    return { code: await main(args, config), stdout: stdout.join('\n'), stderr: stderr.join('\n') };
  } finally {
    console.log = log;
    console.error = error;
  }
}

function scratchUrl(dbName: string) {
  const url = new URL(TEST_DATABASE_URL);
  url.pathname = `/${dbName}`;
  return url.toString();
}

async function withScratchDb<T>(name: string, fn: (url: string) => Promise<T>) {
  const url = new URL(TEST_DATABASE_URL);
  const adminUrl = Object.assign(new URL(url), { pathname: '/postgres' }).toString();
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${name}"`);
  await admin.end();
  try {
    return await fn(scratchUrl(name));
  } finally {
    const cleaner = new pg.Client({ connectionString: adminUrl });
    await cleaner.connect();
    await cleaner.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await cleaner.end();
  }
}

describe('ops CLI', () => {
  it('prints usage for no command and rejects an unknown command', async () => {
    const usage = await runCli([]);
    expect(usage.code).toBe(0);
    expect(usage.stdout).toContain('Usage: cli <command>');
    const unknown = await runCli(['does-not-exist']);
    expect(unknown.code).toBe(1);
    expect(unknown.stdout).toContain('Usage: cli <command>');
  });

  it('reports missing and invalid command arguments', async () => {
    for (const [args, message] of [
      [['backup'], 'backup requires --out'],
      [['restore', '--from', '/tmp/x'], 'restore is destructive; pass --yes'],
      [['restore'], 'restore requires --from'],
      [['reset-password'], 'reset-password requires --email'],
      [['storage-migrate'], 'storage-migrate requires --to'],
      [['storage-migrate', '--from', 'local', '--to', 'local'], '--from and --to must be different'],
      [['storage-migrate', '--to', 'other'], '--to must be local or s3'],
    ] as [string[], string][]) {
      const result = await runCli(args);
      expect(result.code, args.join(' ')).toBe(1);
      expect(result.stderr).toContain(message);
    }
  });

  it('backs up, restores destructively and resets a password through the real CLI entry', async () => {
    const dbName = `spolix_cli_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
    await withScratchDb(dbName, async (databaseUrl) => {
      const { db, pool } = createDb(databaseUrl);
      await runMigrations(db, pool);
      await pool.query(
        `insert into workspace(name, default_locale) values ('CLI workspace', 'en');
         insert into users(email, name, locale, workspace_role) values ('cli@example.com', 'CLI User', 'en', 'admin');`,
      );
      await pool.end();

      const uploads = await mkdtemp(join(tmpdir(), 'cli-uploads-'));
      await mkdir(join(uploads, 'nested'), { recursive: true });
      await writeFile(join(uploads, 'nested/file.txt'), 'cli attachment');
      const env = { DATABASE_URL: databaseUrl, UPLOAD_DIR: uploads, STORAGE_DRIVER: 'local' };
      const out = await mkdtemp(join(tmpdir(), 'cli-backup-'));

      const backup = await runMain(['backup', '--out', out], env);
      expect(backup.code).toBe(0);
      expect(backup.stdout).toContain('public.users: 1 rows');
      expect(JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8')).tables['public.users'].rows).toBe(
        1,
      );

      const { pool: mutate } = createDb(databaseUrl);
      await mutate.query(
        `update users set name = 'Changed', password_hash = null where email = 'cli@example.com'`,
      );
      await mutate.end();
      await rm(join(uploads, 'nested/file.txt'));

      const restore = await runMain(['restore', '--from', out, '--yes'], env);
      expect(restore.code).toBe(0);
      expect(restore.stderr).toBe('');
      expect(restore.stdout).toContain('Restore complete');
      // The scratch database has no attachment row for this object, so backups no longer copy it.
      await expect(readFile(join(uploads, 'nested/file.txt'), 'utf8')).rejects.toThrow();

      const { pool: verify } = createDb(databaseUrl);
      const { rows } = await verify.query(`select name from users where email = 'cli@example.com'`);
      expect(rows[0]!.name).toBe('CLI User');
      await verify.end();

      const reset = await runMain(['reset-password', '--email', 'cli@example.com'], env);
      expect(reset.code).toBe(0);
      expect(reset.stdout).toContain('New password for cli@example.com:');
      expect(reset.stdout).toContain('sessions and API tokens for this user were revoked');
      const { pool: passwords } = createDb(databaseUrl);
      const { rows: userRows } = await passwords.query(
        `select password_hash as hash from users where email = 'cli@example.com'`,
      );
      expect(userRows[0]!.hash).toBeTruthy();
      await passwords.end();

      const missingUser = await runMain(['reset-password', '--email', 'missing@example.com'], env);
      expect(missingUser.code).toBe(1);
      expect(missingUser.stderr).toContain('User not found');
    });
  }, 60000);

  it.skipIf(!process.env.TEST_S3_ENDPOINT)(
    'migrates objects from local storage to S3 through the real CLI entry',
    async () => {
      const uploads = await mkdtemp(join(tmpdir(), 'cli-migrate-local-'));
      await mkdir(join(uploads, 'a'), { recursive: true });
      await writeFile(join(uploads, 'a/object.txt'), 'migrate me');
      const env = {
        UPLOAD_DIR: uploads,
        STORAGE_DRIVER: 'local',
        S3_ENDPOINT: process.env.TEST_S3_ENDPOINT,
        S3_BUCKET: 'spolix-cli-migrate-test',
        S3_ACCESS_KEY_ID: 'test-access-key',
        S3_SECRET_ACCESS_KEY: 'test-secret-key',
      };
      const cleanup = await createStorage(
        loadConfig({
          DATABASE_URL: TEST_DATABASE_URL,
          NODE_ENV: 'test',
          APP_URL: 'http://localhost:8080',
          ...env,
          STORAGE_DRIVER: 's3',
        }),
      );
      const emptyBucket = async () => {
        for (const key of await cleanup.list()) await cleanup.delete(key);
      };
      await emptyBucket();
      try {
        const result = await runMain(['storage-migrate', '--from', 'local', '--to', 's3'], env);
        expect(result.code, result.stderr).toBe(0);
        expect(result.stdout).toContain('copied 1 object(s) from local to s3');
      } finally {
        await emptyBucket();
        await cleanup.close?.();
      }
    },
    30000,
  );
});
