import { and, eq, gte, isNotNull, isNull, lte, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { dueReminders, issues, projects, statuses, users, workspace } from '../db/schema.ts';
import { notifyUsers } from './notify.ts';
import { addDays, dayKey, localHour } from './tz.ts';

/**
 * Sends due.soon / due.overdue notifications to assignees, once per (issue, kind, dueDate).
 * Runs only from 9:00 in the workspace time zone so reminders arrive in the morning.
 */
export async function sendDueReminders(app: FastifyInstance, now = new Date()) {
  const [ws] = await app.db.select().from(workspace).limit(1);
  const tz = ws?.timeZone ?? 'UTC';
  if (localHour(now, tz) < 9) return { soon: 0, overdue: 0 };

  const today = dayKey(now, tz);
  const tomorrow = addDays(today, 1);
  const weekAgo = addDays(today, -7);

  const rows = await app.db
    .select({
      id: issues.id,
      assigneeId: issues.assigneeId,
      dueDate: issues.dueDate,
    })
    .from(issues)
    .innerJoin(projects, eq(projects.id, issues.projectId))
    .innerJoin(statuses, eq(statuses.id, issues.statusId))
    .innerJoin(users, eq(users.id, issues.assigneeId))
    .where(
      and(
        isNull(projects.archivedAt),
        isNotNull(issues.assigneeId),
        eq(users.isActive, true),
        isNull(users.deletedAt),
        ne(statuses.category, 'done'),
        isNotNull(issues.dueDate),
        lte(issues.dueDate, tomorrow),
        gte(issues.dueDate, weekAgo),
      ),
    );

  let soon = 0;
  let overdue = 0;
  for (const row of rows) {
    const assigneeId = row.assigneeId;
    const dueDate = row.dueDate;
    if (!assigneeId || !dueDate) continue;
    const kind = dueDate < today ? 'overdue' : 'soon';
    const inserted = await app.db.transaction(async (tx) => {
      const dedup = await tx
        .insert(dueReminders)
        .values({ issueId: row.id, kind, dueDate })
        .onConflictDoNothing()
        .returning({ issueId: dueReminders.issueId });
      if (!dedup.length) return false;
      await notifyUsers(
        app,
        {
          userIds: [assigneeId],
          type: kind === 'soon' ? 'due.soon' : 'due.overdue',
          issueId: row.id,
          data: { dueDate },
        },
        tx,
      );
      return true;
    });
    if (inserted) {
      if (kind === 'soon') soon += 1;
      else overdue += 1;
    }
  }
  return { soon, overdue };
}

export function registerDueReminderSweep(app: FastifyInstance) {
  const sweep = setInterval(
    () => {
      void sendDueReminders(app).catch((error) => app.log.warn({ err: error }, 'due reminder sweep failed'));
    },
    60 * 60 * 1000,
  );
  sweep.unref();
  app.addHook('onClose', async () => clearInterval(sweep));
}
