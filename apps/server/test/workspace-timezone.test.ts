import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { activity, issues, statuses } from '../src/db/schema.ts';
import { computeBurndown } from '../src/lib/burndown.ts';
import { cumulativeFlow } from '../src/lib/reports.ts';
import { dayKey } from '../src/lib/tz.ts';
import { createProject, setupTeam, useTestApp } from './helpers.ts';

const { app, db } = await useTestApp();

describe('workspace time zone', () => {
  it('validates and stores the time zone through PATCH /workspace', async () => {
    const { admin } = await setupTeam(app);
    const invalid = await admin.call('PATCH', '/workspace', { timeZone: 'Mars/Olympus_Mons' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'timeZone' } });

    const updated = await admin.ok('PATCH', '/workspace', { timeZone: 'Europe/Moscow' });
    expect(updated.timeZone).toBe('Europe/Moscow');
    const me = await admin.ok('GET', '/auth/me');
    expect(me.workspace.timeZone).toBe('Europe/Moscow');
    expect((await admin.ok('PATCH', '/workspace', { timeZone: 'UTC' })).timeZone).toBe('UTC');
  });

  it('buckets burndown events by the workspace zone day', () => {
    const snapshot = { issues: [{ id: 'i1', estimate: 5, done: false }] };
    // 22:30 UTC on Jan 15 is 01:30 on Jan 16 in Moscow (UTC+3).
    const events = [{ issueId: 'i1', at: new Date('2026-01-15T22:30:00Z'), done: { from: false, to: true } }];
    const base = {
      sprintId: 's1',
      startDate: '2026-01-15',
      endDate: '2026-01-17',
      unit: 'points' as const,
      until: new Date('2026-01-18T00:00:00Z'),
      events,
      snapshot,
    };
    const utc = computeBurndown({ ...base, timeZone: 'UTC' });
    // In UTC the completion belongs to Jan 15: the first day already shows zero remaining.
    expect(utc.actual).toEqual([
      { date: '2026-01-15', remaining: 0 },
      { date: '2026-01-16', remaining: 0 },
      { date: '2026-01-17', remaining: 0 },
    ]);
    const moscow = computeBurndown({ ...base, timeZone: 'Europe/Moscow' });
    // In Moscow the completion is Jan 16 work: Jan 15 still ends with 5 points open.
    expect(moscow.actual).toEqual([
      { date: '2026-01-15', remaining: 5 },
      { date: '2026-01-16', remaining: 0 },
      { date: '2026-01-17', remaining: 0 },
    ]);
  });

  it('buckets cumulative flow by the workspace zone day', async () => {
    const { admin } = await setupTeam(app);
    const project = await createProject(admin, 'WEB', 'kanban');
    const issue = await admin.ok('POST', '/projects/WEB/issues', { title: 'Flow' });
    const [status] = await db.select().from(statuses).where(eq(statuses.projectId, project.project.id));
    // The issue must exist before the transition: backdate its creation by three days.
    await db
      .update(issues)
      .set({ createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) })
      .where(eq(issues.id, issue.id));
    // Move to done at 22:30 UTC two days ago: local time is already the next day in Moscow.
    const at = new Date(
      Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() - 2, 22, 30),
    );
    const doneStatus = project.statuses.find((s: { category: string }) => s.category === 'done');
    await db.insert(activity).values({
      projectId: project.project.id,
      issueId: issue.id,
      actorId: admin.id,
      action: 'issue.updated',
      createdAt: at,
      payload: { changes: { statusId: { from: status!.id, to: doneStatus.id } } },
    });

    const utcDay = dayKey(at, 'UTC');
    const moscowDay = dayKey(at, 'Europe/Moscow');
    expect(moscowDay).not.toBe(utcDay);

    const utc = await cumulativeFlow(db, project.project.id, 7, 'UTC');
    expect(utc.find((d) => d.date === utcDay)?.done).toBe(1);

    const moscow = await cumulativeFlow(db, project.project.id, 7, 'Europe/Moscow');
    // In Moscow the issue was still open on the UTC day and turned done on the next local day.
    expect(moscow.find((d) => d.date === utcDay)?.done).toBe(0);
    expect(moscow.find((d) => d.date === moscowDay)?.done).toBe(1);
  });

  it('uses the workspace zone for report day boundaries through the API', async () => {
    const { admin } = await setupTeam(app);
    await createProject(admin, 'WEB', 'kanban');
    await admin.ok('PATCH', '/workspace', { timeZone: 'Pacific/Auckland' });
    const flow = await admin.ok('GET', '/projects/WEB/reports/cumulative-flow?days=7');
    const last = flow.days.at(-1).date;
    expect(last).toBe(dayKey(new Date(), 'Pacific/Auckland'));
    await admin.ok('PATCH', '/workspace', { timeZone: 'UTC' });
  });
});
