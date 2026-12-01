import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { activity, issues, issueTypes, sprints, statuses } from '../db/schema.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
type Category = 'todo' | 'in_progress' | 'done';

export type FlowDay = { date: string; todo: number; inProgress: number; done: number };

/**
 * Cumulative flow: per-day issue counts by status category, reconstructed from
 * `activity` (issue.created + statusId changes). Statuses are mapped through the
 * current category assignment; issues deleted later are absent from the result.
 */
export async function cumulativeFlow(db: Db, projectId: string, days = 90): Promise<FlowDay[]> {
  days = Math.min(Math.max(days, 7), 180);

  const [statusRows, issueRows, eventRows] = await Promise.all([
    db
      .select({ id: statuses.id, category: statuses.category })
      .from(statuses)
      .where(eq(statuses.projectId, projectId)),
    db
      .select({ id: issues.id, createdAt: issues.createdAt, statusId: issues.statusId })
      .from(issues)
      .innerJoin(issueTypes, eq(issueTypes.id, issues.typeId))
      .where(and(eq(issues.projectId, projectId), sql`${issueTypes.level} <> 'subtask'`)),
    db
      .select({
        issueId: activity.issueId,
        action: activity.action,
        payload: activity.payload,
        createdAt: activity.createdAt,
      })
      .from(activity)
      .where(
        and(eq(activity.projectId, projectId), inArray(activity.action, ['issue.created', 'issue.updated'])),
      )
      .orderBy(asc(activity.createdAt)),
  ]);

  const categoryOf = new Map(statusRows.map((s) => [s.id, s.category as Category]));
  const asCategory = (v: unknown): Category | null =>
    v === 'todo' || v === 'in_progress' || v === 'done' ? v : null;

  type Change = { at: number; from: Category | null; to: Category };
  const createdCategory = new Map<string, Category>();
  const changes = new Map<string, Change[]>();

  for (const row of eventRows) {
    if (!row.issueId) continue;
    const payload = row.payload as {
      done?: boolean;
      statusCategory?: unknown;
      changes?: Record<string, { from?: unknown; to?: unknown }>;
    };
    if (row.action === 'issue.created') {
      createdCategory.set(
        row.issueId,
        asCategory(payload.statusCategory) ?? (payload.done ? 'done' : 'todo'),
      );
      continue;
    }
    const statusChange = payload.changes?.statusId;
    const toId = typeof statusChange?.to === 'string' ? statusChange.to : null;
    const fromId = typeof statusChange?.from === 'string' ? statusChange.from : null;
    const to = toId ? categoryOf.get(toId) : undefined;
    if (!to) continue;
    const list = changes.get(row.issueId) ?? [];
    list.push({
      at: row.createdAt.getTime(),
      from: fromId ? (categoryOf.get(fromId) ?? null) : null,
      to,
    });
    changes.set(row.issueId, list);
  }

  const today = new Date();
  const todayStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const buckets: FlowDay[] = [];
  for (let i = days - 1; i >= 0; i--) {
    buckets.push({
      date: new Date(todayStart - i * DAY_MS).toISOString().slice(0, 10),
      todo: 0,
      inProgress: 0,
      done: 0,
    });
  }
  const dayEnd = (i: number) => todayStart - (days - 1 - i) * DAY_MS + DAY_MS - 1;

  for (const issue of issueRows) {
    const issueChanges = (changes.get(issue.id) ?? []).sort((a, b) => a.at - b.at);
    const born = issue.createdAt.getTime();
    const initial =
      createdCategory.get(issue.id) ??
      issueChanges.find((c) => c.from)?.from ??
      categoryOf.get(issue.statusId) ??
      'todo';
    let pointer = -1;
    for (let i = 0; i < days; i++) {
      const end = dayEnd(i);
      if (born > end) continue;
      while (pointer + 1 < issueChanges.length && issueChanges[pointer + 1]!.at <= end) pointer++;
      const category = pointer >= 0 ? issueChanges[pointer]!.to : initial;
      buckets[i]![category === 'in_progress' ? 'inProgress' : category]++;
    }
  }

  return buckets;
}

/** Completed story points per closed sprint, oldest first, plus averages. */
export async function velocity(db: Db, projectId: string) {
  const rows = await db
    .select({ id: sprints.id, name: sprints.name, completedAt: sprints.completedAt, report: sprints.report })
    .from(sprints)
    .where(and(eq(sprints.projectId, projectId), eq(sprints.state, 'closed')))
    .orderBy(asc(sprints.completedAt));

  const list = rows.map((s) => {
    const report = s.report as { completed?: { count?: number; points?: number } } | null;
    return {
      id: s.id,
      name: s.name,
      completedAt: s.completedAt?.toISOString() ?? null,
      points: report?.completed?.points ?? 0,
      count: report?.completed?.count ?? 0,
    };
  });
  const avg = (pick: (s: (typeof list)[number]) => number) =>
    list.length ? Math.round((list.reduce((sum, s) => sum + pick(s), 0) / list.length) * 10) / 10 : 0;
  return {
    sprints: list,
    averagePoints: avg((s) => s.points),
    averageCount: avg((s) => s.count),
  };
}
