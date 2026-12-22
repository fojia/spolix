import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { compileFilter } from '../src/lib/view-query.ts';
import type { CustomFieldRow } from '../src/lib/custom-fields.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const dialect = new PgDialect();

function render(filter: object, ctx: { now: Date; timeZone?: string; fields?: Map<string, CustomFieldRow> }) {
  const compiled = compileFilter(filter as never, { userId: 'u', ...ctx });
  return dialect.sqlToQuery(compiled!);
}

// 2025-06-10T20:30Z is already 2025-06-11 08:30 in Pacific/Auckland (UTC+12, no DST in June).
const NOW = new Date('2025-06-10T20:30:00Z');

describe('view query date resolution', () => {
  it('resolves today for date-only columns to the workspace calendar day', () => {
    const auckland = render(
      { field: 'dueDate', op: 'lt', value: 'today' },
      { now: NOW, timeZone: 'Pacific/Auckland' },
    );
    expect(auckland.params).toEqual(['2025-06-11']);
    const utc = render({ field: 'dueDate', op: 'lt', value: 'today' }, { now: NOW });
    expect(utc.params).toEqual(['2025-06-10']);
  });

  it('resolves relative days for date-only columns in the workspace zone', () => {
    const query = render(
      { field: 'dueDate', op: 'gt', value: '-14d' },
      { now: NOW, timeZone: 'Pacific/Auckland' },
    );
    expect(query.params).toEqual(['2025-05-28']);
  });

  it('resolves today for timestamp columns to local midnight', () => {
    const query = render(
      { field: 'createdAt', op: 'gt', value: 'today' },
      { now: NOW, timeZone: 'Pacific/Auckland' },
    );
    expect(query.params).toEqual(['2025-06-10T12:00:00.000Z']);
    const utc = render({ field: 'createdAt', op: 'gt', value: 'today' }, { now: NOW });
    expect(utc.params).toEqual(['2025-06-10T00:00:00.000Z']);
  });

  it('keeps rolling-window relative timestamps unchanged', () => {
    const query = render(
      { field: 'completedAt', op: 'gt', value: '-14d' },
      { now: NOW, timeZone: 'Pacific/Auckland' },
    );
    expect(query.params).toEqual([new Date(NOW.getTime() - 14 * 864e5).toISOString()]);
  });

  it('resolves bare dates for timestamp columns to local midnight', () => {
    const query = render(
      { field: 'createdAt', op: 'gt', value: '2025-06-01' },
      { now: NOW, timeZone: 'Pacific/Auckland' },
    );
    expect(query.params).toEqual(['2025-05-31T12:00:00.000Z']);
  });

  it('rejects garbage dates instead of hitting the database', () => {
    try {
      render({ field: 'dueDate', op: 'lt', value: 'garbage' }, { now: NOW });
      expect.unreachable();
    } catch (error) {
      expect((error as { code: string }).code).toBe('VALIDATION_ERROR');
    }
  });

  it('resolves custom-field date values through the date-only resolver', () => {
    const field = { id: '11111111-1111-4111-8111-111111111111', type: 'date' } as CustomFieldRow;
    const fields = new Map([[field.id, field]]);
    const query = render(
      { field: 'cf:11111111-1111-4111-8111-111111111111', op: 'eq', value: 'today' },
      { now: NOW, timeZone: 'Pacific/Auckland', fields },
    );
    expect(query.params).toContain('2025-06-11');
    try {
      render(
        { field: 'cf:11111111-1111-4111-8111-111111111111', op: 'eq', value: 'garbage' },
        { now: NOW, fields },
      );
      expect.unreachable();
    } catch (error) {
      expect((error as { code: string }).code).toBe('VALIDATION_ERROR');
    }
  });
});

const { app } = await useTestApp();

describe('custom-field date filters over the API', () => {
  it('returns VALIDATION_ERROR for garbage instead of a 500', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const field = await admin.ok('POST', '/projects/WEB/fields', { name: 'Due', type: 'date' });
    const response = await admin.call('POST', '/projects/WEB/views/run', {
      query: { filter: { field: `cf:${field.id}`, op: 'eq', value: 'garbage' } },
    });
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');

    const ok = await admin.call('POST', '/projects/WEB/views/run', {
      query: { filter: { field: `cf:${field.id}`, op: 'eq', value: 'today' } },
    });
    expect(ok.status).toBe(200);
  });
});
