import { join } from 'node:path';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createDb, runMigrations } from './db/client.ts';
import { backupToDirectory, preMigrationBackupName, prunePreMigrationBackups } from './lib/backup.ts';
import { startEmailQueue } from './lib/queue.ts';

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);

const logger =
  config.NODE_ENV === 'development'
    ? { level: config.LOG_LEVEL, transport: { target: 'pino-pretty' } }
    : { level: config.LOG_LEVEL };

const app = await buildApp({
  config,
  db,
  logger,
  authRateLimit: config.AUTH_RATE_LIMIT,
  emailer: null,
});
process.on('unhandledRejection', (reason) => app.log.error({ err: reason }, 'Unhandled promise rejection'));

const emailQueue = await startEmailQueue(config, app.log);
if (emailQueue) app.emailer = emailQueue.emailer;

app.log.info('Running database migrations');
// The hook runs inside the migration advisory lock, so several instances starting at
// once cannot each write a backup, and no instance can migrate without one.
await runMigrations(db, pool, async (pending) => {
  if (!pending || !config.BACKUP_BEFORE_MIGRATION) return;
  const dir = join(config.BACKUP_DIR, preMigrationBackupName());
  app.log.info({ dir }, 'Pending migrations detected, writing pre-migration backup');
  try {
    await backupToDirectory(config, dir, (message) => app.log.info(message));
  } catch (error) {
    throw new Error(`Pre-migration backup to ${dir} failed, aborting before applying migrations`, {
      cause: error,
    });
  }
  try {
    const pruned = await prunePreMigrationBackups(config.BACKUP_DIR, 5);
    if (pruned.length) app.log.info({ pruned }, 'Pruned old pre-migration backups');
  } catch (error) {
    app.log.warn({ err: error }, 'Failed to prune old pre-migration backups');
  }
  app.log.info({ dir }, 'Pre-migration backup complete');
});

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'Shutting down');
  await app.close();
  await emailQueue?.stop();
  await pool.end();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: config.HOST, port: config.PORT });

// Non-blocking release update check: once now, then every 24h. Failures are silent.
if (config.UPDATE_CHECK) app.updateChecker.start();
