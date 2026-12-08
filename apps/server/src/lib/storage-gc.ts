import type { Storage, StorageObject } from './storage.ts';

export const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/** Finds stored objects not referenced by attachments and older than the safety window. */
export function findOrphanedObjects(
  objects: StorageObject[],
  referencedKeys: Iterable<string>,
  now = new Date(),
): StorageObject[] {
  const referenced = new Set(referencedKeys);
  const cutoff = now.getTime() - ORPHAN_MIN_AGE_MS;
  return objects.filter((object) => !referenced.has(object.key) && object.modifiedAt.getTime() < cutoff);
}

/** Deletes orphaned objects when `apply` is true; otherwise only reports them. */
export async function collectOrphanedObjects(
  storage: Storage,
  referencedKeys: Iterable<string>,
  apply: boolean,
  now = new Date(),
) {
  const orphans = findOrphanedObjects(await storage.listObjects(), referencedKeys, now);
  if (apply) {
    for (const object of orphans) await storage.delete(object.key);
  }
  return orphans;
}
