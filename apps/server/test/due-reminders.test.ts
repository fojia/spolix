import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { dueReminders, notifications, users } from '../src/db/schema.ts';
import { sendDueReminders } from '../src/lib/due-reminders.ts';
import type { Emailer, EmailMessage } from '../src/lib/email.ts';
import { createProject, setupTeam, useTestApp, type Client } from './helpers.ts';

const sent: EmailMessage[] = [];
const emailer: Emailer = {
  send: async (message) => {
    sent.push(message);
  },
};
const { app, db } = await useTestApp({ emailer });

// Fixed reference instant: 2024-06-10 10:00 UTC (a Monday).
const NOW = new Date('2024-06-10T10:00:00Z');

async function issueDueToday(assigneeId: string | null, dueDate: string, admin: Client, extra = {}) {
  const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Due test', ...extra });
  await admin.ok('PATCH', `/issues/${issue.key}`, {
    ...(assigneeId ? { assigneeId } : {}),
    dueDate,
  });
  return issue;
}

async function dueNotifications(userId: string) {
  const rows = await db.select().from(notifications).where(eq(notifications.userId, userId));
  return rows.filter((row) => row.type.startsWith('due.'));
}

describe('due date reminders', () => {
  it('sends a soon reminder the day before at >= 9 local, not before 9', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await issueDueToday(member.id, '2024-06-11', admin);

    await sendDueReminders(app, new Date('2024-06-10T08:30:00Z'));
    expect(await dueNotifications(member.id)).toHaveLength(0);

    const result = await sendDueReminders(app, NOW);
    expect(result).toEqual({ soon: 1, overdue: 0 });
    const [n] = await dueNotifications(member.id);
    expect(n?.type).toBe('due.soon');
    const email = sent.find((m) => m.to === 'member@example.com' && m.subject.includes('истекает завтра'));
    expect(email?.subject).toMatch(/истекает завтра/);
  });

  it('sends the today fallback for issues whose due date is today', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await issueDueToday(member.id, '2024-06-10', admin);
    const result = await sendDueReminders(app, NOW);
    expect(result.soon).toBe(1);
  });

  it('sends overdue once, dedups across sweeps, allows a new reminder after a due date change, ignores ancient dates', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    const issue = await issueDueToday(member.id, '2024-06-09', admin);
    const ancient = await issueDueToday(member.id, '2024-06-01', admin);

    const first = await sendDueReminders(app, NOW);
    expect(first).toEqual({ soon: 0, overdue: 1 });
    const second = await sendDueReminders(app, NOW);
    expect(second).toEqual({ soon: 0, overdue: 0 });
    const rows = await db.select().from(dueReminders).where(eq(dueReminders.issueId, issue.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'overdue', dueDate: '2024-06-09' });
    expect((await db.select().from(dueReminders).where(eq(dueReminders.issueId, ancient.id))).length).toBe(0);

    // Changing the due date allows a new reminder.
    await admin.ok('PATCH', `/issues/${issue.key}`, { dueDate: '2024-06-12' });
    const third = await sendDueReminders(app, new Date('2024-06-11T10:00:00Z'));
    expect(third.soon).toBe(1);
  });

  it('skips done, archived, unassigned, deactivated and deleted assignees', async () => {
    const { admin, member } = await setupTeam(app);
    const project = await createProject(admin, 'WEB');
    const done = project.statuses.find((s: { category: string }) => s.category === 'done');

    const doneIssue = await issueDueToday(member.id, '2024-06-11', admin);
    await admin.ok('PATCH', `/issues/${doneIssue.key}`, { statusId: done.id });

    await issueDueToday(null, '2024-06-11', admin);

    const deactivated = await admin.ok('POST', '/projects/WEB/issues', { title: 'Deactivated' });
    await admin.ok('PATCH', `/issues/${deactivated.key}`, { assigneeId: member.id, dueDate: '2024-06-11' });
    const deleted = await admin.ok('POST', '/projects/WEB/issues', { title: 'Deleted' });
    await admin.ok('PATCH', `/issues/${deleted.key}`, { assigneeId: member.id, dueDate: '2024-06-11' });
    // one live control issue
    await issueDueToday(member.id, '2024-06-11', admin);

    await db.update(users).set({ isActive: false }).where(eq(users.email, 'member@example.com'));
    let result = await sendDueReminders(app, NOW);
    expect(result).toEqual({ soon: 0, overdue: 0 });

    await db
      .update(users)
      .set({ isActive: true, deletedAt: new Date() })
      .where(eq(users.email, 'member@example.com'));
    result = await sendDueReminders(app, NOW);
    expect(result).toEqual({ soon: 0, overdue: 0 });
    await db.update(users).set({ deletedAt: null }).where(eq(users.email, 'member@example.com'));

    result = await sendDueReminders(app, NOW);
    // now only the control issue fires (done/unassigned skipped, deactivated+deleted rows were never deduped)
    expect(result.soon).toBe(3);

    // archived project: nothing further even with fresh due dates
    await admin.ok('PATCH', '/projects/WEB', { archived: true });
    const fresh = await sendDueReminders(app, new Date('2024-06-10T11:00:00Z'));
    expect(fresh).toEqual({ soon: 0, overdue: 0 });
  });

  it('respects the due email preference while still creating the in-app notification', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await member.ok('PATCH', '/auth/me', { emailNotifications: { due: false } });
    sent.length = 0;
    await issueDueToday(member.id, '2024-06-11', admin);
    await sendDueReminders(app, NOW);
    expect(await dueNotifications(member.id)).toHaveLength(1);
    expect(sent.filter((m) => /истекает|просрочена|due tomorrow|overdue/.test(m.subject))).toHaveLength(0);
  });

  it('uses the workspace time zone for today/tomorrow and the 9am gate', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await admin.ok('PATCH', '/workspace', { timeZone: 'Pacific/Auckland' });
    await issueDueToday(member.id, '2024-06-12', admin);

    // 2024-06-10 21:00 UTC = 2024-06-11 09:00 in Auckland: tomorrow is 06-12 there, and it is 9am.
    const result = await sendDueReminders(app, new Date('2024-06-10T21:00:00Z'));
    expect(result.soon).toBe(1);
  });

  it('does not fire for the same instant when the workspace zone is UTC', async () => {
    const { admin, member } = await setupTeam(app);
    await createProject(admin, 'WEB');
    await issueDueToday(member.id, '2024-06-12', admin);
    // UTC today is 06-10, so 06-12 is the day after tomorrow.
    const result = await sendDueReminders(app, new Date('2024-06-10T21:00:00Z'));
    expect(result.soon).toBe(0);
  });
});
