import { mkdtemp, readFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { collectOrphanedObjects } from '../src/lib/storage-gc.ts';
import { createStorage } from '../src/lib/storage.ts';
import { TEST_DATABASE_URL } from './env.ts';

const baseEnv = { DATABASE_URL: TEST_DATABASE_URL, NODE_ENV: 'test' };

describe('storage configuration', () => {
  it('requires S3_BUCKET when the s3 driver is selected', () => {
    expect(() => loadConfig({ ...baseEnv, STORAGE_DRIVER: 's3' })).toThrow('S3_BUCKET');
  });

  it('defaults S3_FORCE_PATH_STYLE from whether an endpoint is set', () => {
    expect(loadConfig(baseEnv).S3_FORCE_PATH_STYLE).toBe(false);
    expect(loadConfig({ ...baseEnv, S3_FORCE_PATH_STYLE: '' }).S3_FORCE_PATH_STYLE).toBe(false);
    expect(loadConfig({ ...baseEnv, S3_ENDPOINT: 'http://localhost:8333' }).S3_FORCE_PATH_STYLE).toBe(true);
    expect(
      loadConfig({ ...baseEnv, S3_ENDPOINT: 'http://localhost:8333', S3_FORCE_PATH_STYLE: 'false' })
        .S3_FORCE_PATH_STYLE,
    ).toBe(false);
  });

  it('requires both static S3 credentials when either is set', () => {
    expect(() => loadConfig({ ...baseEnv, S3_ACCESS_KEY_ID: 'key' })).toThrow('S3_SECRET_ACCESS_KEY');
  });
});

describe('local storage', () => {
  it('puts, reads, lists and deletes objects', async () => {
    const root = await mkdtemp(join(tmpdir(), 'local-storage-'));
    const storage = await createStorage(loadConfig({ ...baseEnv, UPLOAD_DIR: root }));
    try {
      await storage.put('nested/object.txt', Readable.from(['hello storage']), 13);
      expect(await readFile(join(root, 'nested', 'object.txt'), 'utf8')).toBe('hello storage');
      expect(await storage.exists('nested/object.txt')).toBe(true);
      expect(await storage.list()).toEqual(['nested/object.txt']);
      expect(await storage.list('nested')).toEqual(['nested/object.txt']);
      const objects = await storage.listObjects();
      expect(objects).toHaveLength(1);
      expect(objects[0]).toMatchObject({ key: 'nested/object.txt' });
      expect(objects[0]!.modifiedAt).toBeInstanceOf(Date);
      expect(await text(await storage.get('nested/object.txt'))).toBe('hello storage');
      await storage.delete('nested/object.txt');
      expect(await storage.exists('nested/object.txt')).toBe(false);
    } finally {
      await storage.close?.();
    }
  });

  it('reports and collects only old unreferenced objects', async () => {
    const root = await mkdtemp(join(tmpdir(), 'local-storage-gc-'));
    const storage = await createStorage(loadConfig({ ...baseEnv, UPLOAD_DIR: root }));
    try {
      for (const key of ['referenced', 'fresh-orphan', 'old-orphan'])
        await storage.put(key, Readable.from([key]));
      const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      await utimes(join(root, 'old-orphan'), old, old);

      const dry = await collectOrphanedObjects(storage, ['referenced'], false);
      expect(dry.map((object) => object.key)).toEqual(['old-orphan']);
      for (const key of ['referenced', 'fresh-orphan', 'old-orphan'])
        expect(await storage.exists(key)).toBe(true);

      const applied = await collectOrphanedObjects(storage, ['referenced'], true);
      expect(applied.map((object) => object.key)).toEqual(['old-orphan']);
      expect(await storage.exists('referenced')).toBe(true);
      expect(await storage.exists('fresh-orphan')).toBe(true);
      expect(await storage.exists('old-orphan')).toBe(false);
    } finally {
      await storage.close?.();
    }
  });

  it('rejects keys outside the storage root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'local-storage-'));
    const storage = await createStorage(loadConfig({ ...baseEnv, UPLOAD_DIR: root }));
    await expect(storage.put('../escape', Readable.from(['x']))).rejects.toThrow('escapes');
  });
});

describe.skipIf(!process.env.TEST_S3_ENDPOINT)('s3 storage', () => {
  it('puts, reads, lists and deletes objects', async () => {
    const storage = await createStorage(
      loadConfig({
        ...baseEnv,
        STORAGE_DRIVER: 's3',
        S3_ENDPOINT: process.env.TEST_S3_ENDPOINT,
        S3_BUCKET: 'spolix-storage-test',
        S3_ACCESS_KEY_ID: 'test-access-key',
        S3_SECRET_ACCESS_KEY: 'test-secret-key',
      }),
    );
    const key = `test/${crypto.randomUUID()}`;
    try {
      await storage.put(key, Readable.from(['hello s3']));
      expect(await storage.exists(key)).toBe(true);
      expect(await storage.list(`${key.slice(0, 20)}`)).toEqual([key]);
      const objects = await storage.listObjects(key);
      expect(objects.map((object) => object.key)).toEqual([key]);
      expect(objects[0]!.modifiedAt).toBeInstanceOf(Date);
      expect(await text(await storage.get(key))).toBe('hello s3');
      await storage.delete(key);
      expect(await storage.exists(key)).toBe(false);
    } finally {
      await storage.delete(key).catch(() => {});
      await storage.close?.();
    }
  });
});
