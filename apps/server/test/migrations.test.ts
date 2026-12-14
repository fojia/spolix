import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createDb } from '../src/db/client.ts';
import { MIGRATIONS_DIR } from '../src/paths.ts';
import { TEST_DATABASE_URL } from './env.ts';

const SCRATCH = 'app_migration_check';

async function adminQuery(query: string) {
  const admin = new pg.Client({
    connectionString: Object.assign(new URL(TEST_DATABASE_URL), { pathname: '/postgres' }).toString(),
  });
  await admin.connect();
  try {
    await admin.query(query);
  } finally {
    await admin.end();
  }
}

/** Copy of the migrations folder that stops right before `tag`. */
async function migrationsBefore(tag: string) {
  const dir = await mkdtemp(join(tmpdir(), 'migrations-'));
  await cp(MIGRATIONS_DIR, dir, { recursive: true });
  const journalPath = join(dir, 'meta/_journal.json');
  const journal = JSON.parse(await readFile(journalPath, 'utf8')) as { entries: { tag: string }[] };
  const index = journal.entries.findIndex((e) => e.tag === tag);
  expect(index).toBeGreaterThan(0);
  journal.entries = journal.entries.slice(0, index);
  await writeFile(journalPath, JSON.stringify(journal));
  return dir;
}

const nestedChecklist = {
  type: 'doc',
  content: [
    {
      type: 'taskList',
      content: [
        {
          type: 'taskItem',
          attrs: { checked: true },
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'outer' }] },
            {
              type: 'taskList',
              content: [
                { type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph' }] },
                { type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph' }] },
              ],
            },
          ],
        },
        { type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph' }] },
      ],
    },
    { type: 'paragraph', content: [{ type: 'text', text: 'taskItem is just text here' }] },
  ],
};

describe('migrations 0011_checklist_counts + 0012_spolix_defaults', () => {
  it('backfills checklist counters and only updates untouched template defaults', async () => {
    await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    await adminQuery(`CREATE DATABASE "${SCRATCH}"`);
    const url = Object.assign(new URL(TEST_DATABASE_URL), { pathname: `/${SCRATCH}` }).toString();
    const { db, pool } = createDb(url);
    const before = await migrationsBefore('0011_checklist_counts');
    try {
      await migrate(db, { migrationsFolder: before });

      const project = async (key: string) =>
        (
          await pool.query<{ id: string }>(
            `insert into projects (key, name, visibility, features) values ($1, $1, 'public', '{}') returning id`,
            [key],
          )
        ).rows[0]!.id;
      const old = await project('OLD');
      const custom = await project('CUSTOM');
      const insertStatuses = (projectId: string, rows: [string, string, string][]) =>
        Promise.all(
          rows.map(([name, color, category], position) =>
            pool.query(
              'insert into statuses (project_id, name, color, category, position) values ($1, $2, $3, $4, $5)',
              [projectId, name, color, category, position],
            ),
          ),
        );
      const insertTypes = (projectId: string, rows: [string, string, string, string][]) =>
        Promise.all(
          rows.map(([name, icon, color, level], position) =>
            pool.query(
              'insert into issue_types (project_id, name, icon, color, level, position) values ($1, $2, $3, $4, $5, $6)',
              [projectId, name, icon, color, level, position],
            ),
          ),
        );
      // Old template defaults (one color in upper case to check case-insensitive matching).
      await insertStatuses(old, [
        ['To Do', '#64748B', 'todo'],
        ['In Progress', '#3b82f6', 'in_progress'],
        ['In Review', '#a855f7', 'in_progress'],
        ['Done', '#22c55e', 'done'],
      ]);
      await insertTypes(old, [
        ['Task', 'circle-check', '#0f766e', 'standard'],
        ['Bug', 'bug', '#dc2626', 'standard'],
        ['Epic', 'layers', '#b45309', 'epic'],
        ['Subtask', 'corner-down-right', '#64748b', 'subtask'],
      ]);
      // Customized: changed colors, a default color on a different category, and bug types
      // sharing the default icon and color.
      await insertStatuses(custom, [
        ['Backlog', '#64748b', 'in_progress'],
        ['Doing', '#ff0000', 'in_progress'],
        ['Shipped', '#22c55e', 'todo'],
      ]);
      await insertTypes(custom, [
        ['Story', 'circle-check', '#123456', 'standard'],
        ['Incident', 'bug', '#dc2626', 'standard'],
        ['Ошибка', 'bug', '#dc2626', 'standard'],
        ['Bug', 'bug', '#ff0000', 'standard'],
        ['Epic', 'layers', '#000000', 'epic'],
      ]);
      const docs = await pool.query<{ id: string }>(
        `insert into documents (content) values ($1), ($2), ($3) returning id`,
        [
          JSON.stringify(nestedChecklist),
          JSON.stringify({ type: 'doc', content: [] }),
          JSON.stringify({
            type: 'doc',
            content: [
              {
                type: 'taskList',
                content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph' }] }],
              },
            ],
          }),
        ],
      );

      await migrate(db, { migrationsFolder: MIGRATIONS_DIR });

      const statuses = await pool.query<{ key: string; name: string; color: string }>(
        `select p.key, s.name, s.color from statuses s join projects p on p.id = s.project_id order by p.key, s.position`,
      );
      expect(statuses.rows).toEqual([
        { key: 'CUSTOM', name: 'Backlog', color: '#64748b' },
        { key: 'CUSTOM', name: 'Doing', color: '#ff0000' },
        { key: 'CUSTOM', name: 'Shipped', color: '#22c55e' },
        { key: 'OLD', name: 'To Do', color: '#78716c' },
        { key: 'OLD', name: 'In Progress', color: '#d97706' },
        { key: 'OLD', name: 'In Review', color: '#8b5cf6' },
        { key: 'OLD', name: 'Done', color: '#16a34a' },
      ]);
      const types = await pool.query(
        `select p.key, t.name, t.icon, t.color from issue_types t join projects p on p.id = t.project_id order by p.key, t.position`,
      );
      expect(types.rows).toEqual([
        { key: 'CUSTOM', name: 'Story', icon: 'circle-check', color: '#123456' },
        { key: 'CUSTOM', name: 'Incident', icon: 'bug', color: '#78716c' },
        { key: 'CUSTOM', name: 'Ошибка', icon: 'bug', color: '#78716c' },
        { key: 'CUSTOM', name: 'Bug', icon: 'bug', color: '#ff0000' },
        { key: 'CUSTOM', name: 'Epic', icon: 'layers', color: '#000000' },
        { key: 'OLD', name: 'Task', icon: 'square', color: '#78716c' },
        { key: 'OLD', name: 'Bug', icon: 'bug', color: '#78716c' },
        { key: 'OLD', name: 'Epic', icon: 'layers', color: '#78716c' },
        { key: 'OLD', name: 'Subtask', icon: 'corner-down-right', color: '#78716c' },
      ]);
      const counts = await pool.query<{ id: string; task_total: number; task_done: number }>(
        'select id, task_total, task_done from documents',
      );
      const byId = new Map(counts.rows.map((r) => [r.id, [r.task_total, r.task_done]]));
      expect(docs.rows.map((d) => byId.get(d.id))).toEqual([
        [4, 2],
        [0, 0],
        [1, 1],
      ]);
    } finally {
      await pool.end();
      await rm(before, { recursive: true, force: true });
      await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    }
    // Two full migration runs on a fresh database.
  }, 600_000);
});

describe('migration 0014_integer_estimates', () => {
  it('rounds fractional estimates up while converting the column to integer', async () => {
    await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    await adminQuery(`CREATE DATABASE "${SCRATCH}"`);
    const url = Object.assign(new URL(TEST_DATABASE_URL), { pathname: `/${SCRATCH}` }).toString();
    const { db, pool } = createDb(url);
    const before = await migrationsBefore('0014_integer_estimates');
    try {
      await migrate(db, { migrationsFolder: before });
      const projectId = (
        await pool.query<{ id: string }>(
          `insert into projects (key, name, visibility, features) values ('EST', 'EST', 'public', '{}') returning id`,
        )
      ).rows[0]!.id;
      const statusId = (
        await pool.query<{ id: string }>(
          `insert into statuses (project_id, name, color, category, position) values ($1, 'To Do', '#64748b', 'todo', 0) returning id`,
          [projectId],
        )
      ).rows[0]!.id;
      const typeId = (
        await pool.query<{ id: string }>(
          `insert into issue_types (project_id, name, icon, color, level, position) values ($1, 'Task', 'square', '#78716c', 'standard', 0) returning id`,
          [projectId],
        )
      ).rows[0]!.id;
      const documentIds = await pool.query<{ id: string }>(
        `insert into documents (content) values ($1), ($1) returning id`,
        [JSON.stringify({ type: 'doc', content: [] })],
      );
      await pool.query(
        `insert into issues (project_id, number, type_id, status_id, rank, title, document_id, estimate)
         values ($1, 1, $2, $3, 'a', 'half', $4, 0.5), ($1, 2, $2, $3, 'b', 'two half', $5, 2.5)`,
        [projectId, typeId, statusId, documentIds.rows[0]!.id, documentIds.rows[1]!.id],
      );

      await migrate(db, { migrationsFolder: MIGRATIONS_DIR });

      const rows = await pool.query<{ title: string; estimate: number }>(
        'select title, estimate from issues order by number',
      );
      expect(rows.rows).toEqual([
        { title: 'half', estimate: 1 },
        { title: 'two half', estimate: 3 },
      ]);
      const column = await pool.query<{ data_type: string }>(
        `select data_type from information_schema.columns where table_name = 'issues' and column_name = 'estimate'`,
      );
      expect(column.rows[0]?.data_type).toBe('integer');
    } finally {
      await pool.end();
      await rm(before, { recursive: true, force: true });
      await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    }
  }, 600_000);
});

describe('migration 0015_inline_images', () => {
  it('requires exactly one issue or page owner for attachments', async () => {
    await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    await adminQuery(`CREATE DATABASE "${SCRATCH}"`);
    const url = Object.assign(new URL(TEST_DATABASE_URL), { pathname: `/${SCRATCH}` }).toString();
    const { db, pool } = createDb(url);
    const before = await migrationsBefore('0015_inline_images');
    try {
      await migrate(db, { migrationsFolder: before });
      const projectId = (
        await pool.query<{ id: string }>(
          `insert into projects (key, name, visibility, features) values ('IMG', 'IMG', 'public', '{}') returning id`,
        )
      ).rows[0]!.id;
      const statusId = (
        await pool.query<{ id: string }>(
          `insert into statuses (project_id, name, color, category, position) values ($1, 'To Do', '#64748b', 'todo', 0) returning id`,
          [projectId],
        )
      ).rows[0]!.id;
      const typeId = (
        await pool.query<{ id: string }>(
          `insert into issue_types (project_id, name, icon, color, level, position) values ($1, 'Task', 'square', '#78716c', 'standard', 0) returning id`,
          [projectId],
        )
      ).rows[0]!.id;
      const docs = await pool.query<{ id: string }>(
        `insert into documents (content) values ($1), ($1) returning id`,
        [JSON.stringify({ type: 'doc', content: [] })],
      );
      const issueId = (
        await pool.query<{ id: string }>(
          `insert into issues (project_id, number, type_id, status_id, rank, title, document_id)
           values ($1, 1, $2, $3, 'a', 'issue', $4) returning id`,
          [projectId, typeId, statusId, docs.rows[0]!.id],
        )
      ).rows[0]!.id;
      const pageId = (
        await pool.query<{ id: string }>(
          `insert into pages (project_id, title, position, document_id) values ($1, 'page', 0, $2) returning id`,
          [projectId, docs.rows[1]!.id],
        )
      ).rows[0]!.id;

      await migrate(db, { migrationsFolder: MIGRATIONS_DIR });

      const insert = (issue: string | null, page: string | null) =>
        pool.query(
          `insert into attachments (issue_id, page_id, filename, content_type, size, storage_key)
           values ($1, $2, 'image.png', 'image/png', 1, $3)`,
          [issue, page, crypto.randomUUID()],
        );
      await expect(insert(issueId, null)).resolves.toBeDefined();
      await expect(insert(null, pageId)).resolves.toBeDefined();
      await expect(insert(issueId, pageId)).rejects.toThrow(/attachments_one_owner/);
      await expect(insert(null, null)).rejects.toThrow(/attachments_one_owner/);
    } finally {
      await pool.end();
      await rm(before, { recursive: true, force: true });
      await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    }
  }, 600_000);
});

describe('migration 0018_webhook_deliveries', () => {
  it('subscribes existing issue.updated webhooks to issue.created', async () => {
    await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    await adminQuery(`CREATE DATABASE "${SCRATCH}"`);
    const url = Object.assign(new URL(TEST_DATABASE_URL), { pathname: `/${SCRATCH}` }).toString();
    const { db, pool } = createDb(url);
    const before = await migrationsBefore('0018_webhook_deliveries');
    try {
      await migrate(db, { migrationsFolder: before });
      const projectId = (
        await pool.query<{ id: string }>(
          `insert into projects (key, name, visibility, features) values ('WHM', 'WHM', 'public', '{}') returning id`,
        )
      ).rows[0]!.id;
      const insertHook = (url: string, events: string[]) =>
        pool.query('insert into webhooks (project_id, url, secret, events) values ($1, $2, $3, $4)', [
          projectId,
          url,
          'secret',
          JSON.stringify(events),
        ]);
      await insertHook('https://example.com/updated', ['issue.updated']);
      await insertHook('https://example.com/both', ['issue.updated', 'issue.created']);
      await insertHook('https://example.com/comments', ['comment.created']);

      await migrate(db, { migrationsFolder: MIGRATIONS_DIR });

      const rows = await pool.query<{ url: string; events: string[] }>(
        'select url, events from webhooks order by url',
      );
      expect(rows.rows).toEqual([
        { url: 'https://example.com/both', events: ['issue.updated', 'issue.created'] },
        { url: 'https://example.com/comments', events: ['comment.created'] },
        { url: 'https://example.com/updated', events: ['issue.updated', 'issue.created'] },
      ]);
      const columns = await pool.query(
        `select column_name from information_schema.columns where table_name = 'webhook_deliveries'`,
      );
      for (const column of ['payload', 'status', 'attempts', 'next_attempt_at', 'response_status'])
        expect(columns.rows.map((row) => row.column_name)).toContain(column);
    } finally {
      await pool.end();
      await rm(before, { recursive: true, force: true });
      await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    }
  }, 600_000);
});

describe('migration 0019_api_token_scopes', () => {
  it('keeps existing API tokens writable and non-expiring', async () => {
    await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    await adminQuery(`CREATE DATABASE "${SCRATCH}"`);
    const url = Object.assign(new URL(TEST_DATABASE_URL), { pathname: `/${SCRATCH}` }).toString();
    const { db, pool } = createDb(url);
    const before = await migrationsBefore('0019_api_token_scopes');
    try {
      await migrate(db, { migrationsFolder: before });
      const userId = (
        await pool.query<{ id: string }>(
          `insert into users (email, name, locale, workspace_role) values ('token-owner@example.com', 'Token Owner', 'en', 'admin') returning id`,
        )
      ).rows[0]!.id;
      await pool.query(
        `insert into api_tokens (user_id, name, token_hash, prefix) values ($1, 'legacy', 'hash', 'spx_legacy')`,
        [userId],
      );

      await migrate(db, { migrationsFolder: MIGRATIONS_DIR });

      const rows = await pool.query<{ scope: string; expires_at: Date | null }>(
        `select scope, expires_at from api_tokens`,
      );
      expect(rows.rows).toEqual([{ scope: 'write', expires_at: null }]);
      const check = await pool.query(
        `select conname from pg_constraint where conname = 'api_tokens_scope_check'`,
      );
      expect(check.rows).toHaveLength(1);
    } finally {
      await pool.end();
      await rm(before, { recursive: true, force: true });
      await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    }
  }, 600_000);
});

describe('migration 0020_user_deletion', () => {
  it('adds nullable deleted_at while leaving existing users active and undeleted', async () => {
    await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    await adminQuery(`CREATE DATABASE "${SCRATCH}"`);
    const url = Object.assign(new URL(TEST_DATABASE_URL), { pathname: `/${SCRATCH}` }).toString();
    const { db, pool } = createDb(url);
    const before = await migrationsBefore('0020_user_deletion');
    try {
      await migrate(db, { migrationsFolder: before });
      await pool.query(
        `insert into users (email, name, locale, workspace_role) values ('existing@example.com', 'Existing', 'en', 'member')`,
      );

      await migrate(db, { migrationsFolder: MIGRATIONS_DIR });

      const rows = await pool.query<{ is_active: boolean; deleted_at: Date | null }>(
        `select is_active, deleted_at from users`,
      );
      expect(rows.rows).toEqual([{ is_active: true, deleted_at: null }]);
      const column = await pool.query<{ is_nullable: string }>(
        `select is_nullable from information_schema.columns where table_name = 'users' and column_name = 'deleted_at'`,
      );
      expect(column.rows).toEqual([{ is_nullable: 'YES' }]);
    } finally {
      await pool.end();
      await rm(before, { recursive: true, force: true });
      await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    }
  }, 600_000);
});

describe('migration 0025_due_reminders', () => {
  it('adds the due preference to existing users without touching other keys', async () => {
    await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    await adminQuery(`CREATE DATABASE "${SCRATCH}"`);
    const url = Object.assign(new URL(TEST_DATABASE_URL), { pathname: `/${SCRATCH}` }).toString();
    const { db, pool } = createDb(url);
    const before = await migrationsBefore('0025_due_reminders');
    try {
      await migrate(db, { migrationsFolder: before });
      await pool.query(
        `insert into users (email, name, locale, workspace_role) values ('prefs@example.com', 'Prefs', 'en', 'member')`,
      );
      await pool.query(
        `insert into users (email, name, locale, workspace_role, email_notifications) values ('custom@example.com', 'Custom', 'en', 'member', '{"mention":false,"comment":false,"assigned":true,"issueUpdated":true}')`,
      );

      await migrate(db, { migrationsFolder: MIGRATIONS_DIR });

      const rows = await pool.query<{ email: string; email_notifications: Record<string, boolean> }>(
        `select email, email_notifications from users order by email`,
      );
      expect(rows.rows).toEqual([
        {
          email: 'custom@example.com',
          email_notifications: {
            mention: false,
            comment: false,
            assigned: true,
            issueUpdated: true,
            due: true,
          },
        },
        {
          email: 'prefs@example.com',
          email_notifications: {
            mention: true,
            comment: true,
            assigned: true,
            issueUpdated: false,
            due: true,
          },
        },
      ]);
    } finally {
      await pool.end();
      await rm(before, { recursive: true, force: true });
      await adminQuery(`DROP DATABASE IF EXISTS "${SCRATCH}" WITH (FORCE)`);
    }
  }, 600_000);
});
