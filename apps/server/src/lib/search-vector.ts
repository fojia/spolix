import { eq, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.ts';
import { documents, issues } from '../db/schema.ts';

/**
 * Recomputes issues.search_vector: title (weight A) + document plain text (weight B).
 * Called on issue create/update (title) and on every document save.
 */
export async function refreshIssueSearchVector(db: Db | Tx, issueId: string) {
  await db
    .update(issues)
    .set({
      searchVector: sql`setweight(to_tsvector('simple', ${issues.title}), 'A') || setweight(to_tsvector('simple', coalesce((select ${documents.contentText} from ${documents} where ${documents.id} = ${issues.documentId}), '')), 'B')`,
    })
    .where(eq(issues.id, issueId));
}
