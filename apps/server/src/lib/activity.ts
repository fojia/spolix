import type { Tx } from '../db/client.ts';
import { activity } from '../db/schema.ts';

export async function recordActivity(
  tx: Tx,
  entry: {
    projectId: string;
    issueId?: string | null;
    actorId: string | null;
    action: string;
    via?: string | null;
    payload?: unknown;
  },
) {
  await tx.insert(activity).values({ ...entry, payload: entry.payload ?? {} });
}
