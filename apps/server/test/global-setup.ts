import pg from 'pg';
import { createDb, runMigrations } from '../src/db/client.ts';
import { TEST_DATABASE_URL } from './env.ts';

export default async function setup() {
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);
  const admin = new pg.Client({
    connectionString: Object.assign(new URL(url), { pathname: '/postgres' }).toString(),
  });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();

  const { db, pool } = createDb(TEST_DATABASE_URL);
  await runMigrations(db, pool);
  await pool.end();
}
