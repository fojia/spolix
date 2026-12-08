import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
  type BucketLocationConstraint,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, stat, unlink } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Config } from '../config.ts';

export type StorageObject = { key: string; modifiedAt: Date };

export interface Storage {
  put(key: string, stream: Readable, sizeHint?: number): Promise<void>;
  get(key: string): Promise<Readable>;
  delete(key: string): Promise<void>;
  list(prefix?: string): Promise<string[]>;
  listObjects(prefix?: string): Promise<StorageObject[]>;
  exists(key: string): Promise<boolean>;
  close?(): void | Promise<void>;
}

/** Resolves a storage key inside a local root, rejecting paths outside it. */
export function resolveKeyPath(root: string, key: string) {
  if (!key || key.endsWith('/')) throw new Error(`Invalid storage key: ${key}`);
  const rootPath = resolve(root);
  const path = resolve(rootPath, key);
  if (!path.startsWith(rootPath + sep)) throw new Error(`Storage key escapes the storage root: ${key}`);
  return path;
}

class LocalStorage implements Storage {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  async put(key: string, stream: Readable) {
    const path = resolveKeyPath(this.root, key);
    await mkdir(dirname(path), { recursive: true });
    await pipeline(stream, createWriteStream(path));
  }

  async get(key: string) {
    return createReadStream(resolveKeyPath(this.root, key));
  }

  async delete(key: string) {
    await unlink(resolveKeyPath(this.root, key));
  }

  async list(prefix = '') {
    return (await this.listObjects(prefix)).map((object) => object.key);
  }

  async listObjects(prefix = '') {
    const objects = await this.walk(this.root, '');
    return objects
      .filter((object) => object.key.startsWith(prefix))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  async exists(key: string) {
    try {
      return (await stat(resolveKeyPath(this.root, key))).isFile();
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
      throw error;
    }
  }

  private async walk(dir: string, prefix: string): Promise<StorageObject[]> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const objects: StorageObject[] = [];
    for (const entry of entries) {
      const key = prefix ? `${prefix}/${entry.name}` : entry.name;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        objects.push(...(await this.walk(path, key)));
      } else if (entry.isFile()) {
        objects.push({ key, modifiedAt: (await stat(path)).mtime });
      }
    }
    return objects;
  }
}

function errorName(error: unknown) {
  return error instanceof Error ? error.name : '';
}

function errorStatus(error: unknown) {
  return (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
}

function isMissingBucket(error: unknown) {
  return errorStatus(error) === 404 || ['NotFound', 'NoSuchBucket'].includes(errorName(error));
}

function isMissingObject(error: unknown) {
  return errorStatus(error) === 404 || ['NotFound', 'NoSuchKey'].includes(errorName(error));
}

/** Whether an error means the requested object is absent from storage. */
export function isMissingStorageObjectError(error: unknown) {
  const code = (error as NodeJS.ErrnoException)?.code;
  return ['ENOENT', 'ENOTDIR'].includes(code ?? '') || isMissingObject(error);
}

class S3Storage implements Storage {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly region: string;

  constructor(config: Config) {
    if (!config.S3_BUCKET) throw new Error('S3_BUCKET is required when STORAGE_DRIVER=s3');
    this.bucket = config.S3_BUCKET;
    this.region = config.S3_REGION;
    this.client = new S3Client({
      region: this.region,
      endpoint: config.S3_ENDPOINT || undefined,
      forcePathStyle: config.S3_FORCE_PATH_STYLE,
      credentials:
        config.S3_ACCESS_KEY_ID && config.S3_SECRET_ACCESS_KEY
          ? { accessKeyId: config.S3_ACCESS_KEY_ID, secretAccessKey: config.S3_SECRET_ACCESS_KEY }
          : undefined,
    });
  }

  async init() {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return;
    } catch (error) {
      if (!isMissingBucket(error)) throw error;
    }
    try {
      await this.client.send(
        new CreateBucketCommand({
          Bucket: this.bucket,
          ...(this.region === 'us-east-1'
            ? {}
            : {
                CreateBucketConfiguration: {
                  LocationConstraint: this.region as BucketLocationConstraint,
                },
              }),
        }),
      );
    } catch (error) {
      if (errorName(error) !== 'BucketAlreadyOwnedByYou') throw error;
    }
  }

  async put(key: string, stream: Readable, sizeHint?: number) {
    const upload = new Upload({
      client: this.client,
      params: {
        Bucket: this.bucket,
        Key: key,
        Body: stream,
        ...(sizeHint === undefined ? {} : { ContentLength: sizeHint }),
      },
    });
    await upload.done();
  }

  async get(key: string) {
    const response = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!response.Body) throw new Error(`S3 object has no body: ${key}`);
    return response.Body as Readable;
  }

  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async list(prefix = '') {
    return (await this.listObjects(prefix)).map((object) => object.key);
  }

  async listObjects(prefix = '') {
    const objects: StorageObject[] = [];
    let continuationToken: string | undefined;
    do {
      const response = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );
      objects.push(
        ...(response.Contents ?? []).flatMap((object) =>
          object.Key ? [{ key: object.Key, modifiedAt: object.LastModified ?? new Date(0) }] : [],
        ),
      );
      continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
    } while (continuationToken);
    return objects.sort((a, b) => a.key.localeCompare(b.key));
  }

  async exists(key: string) {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return true;
    } catch (error) {
      if (isMissingObject(error)) return false;
      throw error;
    }
  }

  close() {
    this.client.destroy();
  }
}

/** Deletes stored objects best-effort and reports individual failures. */
export async function deleteStoredObjects(
  storage: Storage,
  keys: string[],
  onFailure: (key: string, error: unknown) => void,
) {
  const results = await Promise.allSettled(keys.map((key) => storage.delete(key)));
  for (const [index, result] of results.entries()) {
    if (result.status === 'rejected') onFailure(keys[index]!, result.reason);
  }
}

export async function createStorage(config: Config): Promise<Storage> {
  if (config.STORAGE_DRIVER === 'local') return new LocalStorage(config.UPLOAD_DIR);
  const storage = new S3Storage(config);
  await storage.init();
  return storage;
}
