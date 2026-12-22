import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeFieldValue, type CustomFieldRow } from '../src/lib/custom-fields.ts';
import { parseCsv } from '../src/lib/import.ts';
import { createStorage, resolveKeyPath } from '../src/lib/storage.ts';
import { loadConfig } from '../src/config.ts';
import { TEST_DATABASE_URL } from './env.ts';

function field(type: string, options: { id: string; name: string }[] | null = null): CustomFieldRow {
  return {
    id: crypto.randomUUID(),
    projectId: crypto.randomUUID(),
    name: 'Field',
    type,
    options,
    position: 0,
    createdAt: new Date(),
  } as CustomFieldRow;
}

describe('custom field normalization', () => {
  it('normalizes empty, numeric, boolean, date and select values', () => {
    expect(normalizeFieldValue(field('text'), '  padded  ')).toBe('padded');
    expect(normalizeFieldValue(field('text'), '   ')).toBeNull();
    expect(normalizeFieldValue(field('number'), '12.5')).toBe(12.5);
    expect(normalizeFieldValue(field('number'), 0)).toBe(0);
    expect(normalizeFieldValue(field('checkbox'), false)).toBe(false);
    expect(normalizeFieldValue(field('date'), '2026-02-28')).toBe('2026-02-28');
    const select = field('select', [{ id: 'low', name: 'Low' }]);
    expect(normalizeFieldValue(select, 'low')).toBe('low');
    expect(normalizeFieldValue(select, null)).toBeNull();
  });

  it('deduplicates multi-select values and rejects invalid values', () => {
    const multi = field('multi_select', [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
    ]);
    expect(normalizeFieldValue(multi, ['a', 'b', 'a'])).toEqual(['a', 'b']);
    expect(normalizeFieldValue(multi, [])).toBeNull();
    for (const [type, value] of [
      ['text', 4],
      ['text', 'x'.repeat(2001)],
      ['number', 'not-a-number'],
      ['number', Infinity],
      ['checkbox', 'true'],
      ['date', '2026-02-30'],
      ['date', '02/01/2026'],
      ['select', 'unknown'],
      ['multi_select', ['a', 'unknown']],
      ['multi_select', 'a'],
    ] as [string, unknown][]) {
      const subject =
        type === 'select'
          ? field('select', [{ id: 'low', name: 'Low' }])
          : type === 'multi_select'
            ? multi
            : field(type);
      expect(() => normalizeFieldValue(subject, value), `${type}/${String(value)}`).toThrow();
    }
  });
});

describe('CSV parser', () => {
  it('handles quoted cells, escaped quotes, CRLF and empty rows', () => {
    expect(parseCsv('a,b\r\n"one, two","say ""hi"""\r\n\r\nlast,"line\nbreak"')).toEqual([
      ['a', 'b'],
      ['one, two', 'say "hi"'],
      ['last', 'line\nbreak'],
    ]);
  });
});

describe('storage edge behavior', () => {
  it('rejects empty, directory and absolute/outside keys', () => {
    const root = join(tmpdir(), 'storage-root');
    for (const key of ['', 'dir/', '../escape', '/tmp/escape']) {
      expect(() => resolveKeyPath(root, key), key || '<empty>').toThrow();
    }
  });

  it('returns an empty list for a missing local root and false for missing files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'storage-edge-'));
    const missingRoot = join(root, 'missing');
    const storage = await createStorage(
      loadConfig({ DATABASE_URL: TEST_DATABASE_URL, NODE_ENV: 'test', UPLOAD_DIR: missingRoot }),
    );
    expect(await storage.list()).toEqual([]);
    expect(await storage.exists('nothing.txt')).toBe(false);
    await expect(storage.delete('nothing.txt')).rejects.toThrow();
  });
});

describe('COOKIE_SECURE config', () => {
  it('treats an empty string as unset and derives from APP_URL', () => {
    const base = { DATABASE_URL: TEST_DATABASE_URL, NODE_ENV: 'test' } as NodeJS.ProcessEnv;
    expect(loadConfig({ ...base, COOKIE_SECURE: '' }).COOKIE_SECURE).toBe(false);
    expect(loadConfig({ ...base, COOKIE_SECURE: '', APP_URL: 'https://x.example.com' }).COOKIE_SECURE).toBe(
      true,
    );
    expect(loadConfig({ ...base, COOKIE_SECURE: 'true' }).COOKIE_SECURE).toBe(true);
    expect(
      loadConfig({ ...base, COOKIE_SECURE: 'false', APP_URL: 'https://x.example.com' }).COOKIE_SECURE,
    ).toBe(false);
  });
});
