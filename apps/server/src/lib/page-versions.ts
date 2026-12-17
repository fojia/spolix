import { createHash } from 'node:crypto';
import { and, desc, eq, notInArray } from 'drizzle-orm';
import type { DocumentContent } from '@app/shared';
import type { Db, Tx } from '../db/client.ts';
import { pageVersions } from '../db/schema.ts';

const COALESCE_WINDOW_MS = 10 * 60 * 1000;
const MAX_VERSIONS_PER_PAGE = 200;

export function pageContentHash(content: unknown) {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

/**
 * Records one entry in a page's version history. Saves within 10 minutes by the same
 * author coalesce into the latest entry so autosaves do not create hundreds of rows;
 * `force` always inserts (used for restores, which must stay visible in history).
 * At most 200 versions are kept per page.
 */
export async function recordPageVersion(
  db: Db | Tx,
  input: {
    pageId: string;
    title: string;
    content: DocumentContent | unknown;
    authorId: string | null;
    via?: string | null;
    force?: boolean;
  },
) {
  const hash = pageContentHash(input.content);
  const [latest] = await db
    .select()
    .from(pageVersions)
    .where(eq(pageVersions.pageId, input.pageId))
    .orderBy(desc(pageVersions.createdAt))
    .limit(1);
  if (!input.force && latest) {
    if (latest.contentHash === hash && latest.title === input.title) return null;
    const sameAuthor = (latest.authorId ?? null) === (input.authorId ?? null);
    const sameVia = (latest.via ?? null) === (input.via ?? null);
    if (sameAuthor && sameVia && Date.now() - latest.createdAt.getTime() < COALESCE_WINDOW_MS) {
      const [updated] = await db
        .update(pageVersions)
        .set({
          title: input.title,
          content: input.content as never,
          contentHash: hash,
          createdAt: new Date(),
        })
        .where(eq(pageVersions.id, latest.id))
        .returning({ id: pageVersions.id });
      return updated ?? null;
    }
  }
  const [inserted] = await db
    .insert(pageVersions)
    .values({
      pageId: input.pageId,
      title: input.title,
      content: input.content as never,
      contentHash: hash,
      authorId: input.authorId,
      via: input.via ?? null,
    })
    .returning({ id: pageVersions.id });
  const keep = await db
    .select({ id: pageVersions.id })
    .from(pageVersions)
    .where(eq(pageVersions.pageId, input.pageId))
    .orderBy(desc(pageVersions.createdAt))
    .limit(MAX_VERSIONS_PER_PAGE);
  await db.delete(pageVersions).where(
    and(
      eq(pageVersions.pageId, input.pageId),
      notInArray(
        pageVersions.id,
        keep.map((row) => row.id),
      ),
    ),
  );
  return inserted ?? null;
}

// re-export for the 10-minute constant used in tests
export { COALESCE_WINDOW_MS, MAX_VERSIONS_PER_PAGE };
