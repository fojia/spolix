import { resolve } from 'node:path';

// Resolved relative to this file in dev (src/) and to the bundle in production (dist/).
export const MIGRATIONS_DIR = resolve(import.meta.dirname, '../drizzle');
