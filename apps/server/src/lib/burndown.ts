import type { SprintSnapshot } from '../db/schema.ts';
import { addDays, dayKey, dayKeysBetween, startOfDay } from './tz.ts';

type Change<T> = { from: T; to: T };

export type BurndownEvent = {
  issueId: string;
  at: Date;
  /** Issue created with these values. */
  created?: { sprintId: string | null; estimate: number | null; done: boolean };
  sprintId?: Change<string | null>;
  estimate?: Change<number | null>;
  done?: Change<boolean>;
  /** Issue values after the event (lets us start tracking issues that join the sprint later). */
  snapshot?: { estimate: number | null; done: boolean };
  deleted?: boolean;
};

type IssueState = { inSprint: boolean; estimate: number | null; done: boolean };

/**
 * Remaining work per calendar day (end of day in the workspace time zone) for a sprint,
 * replaying activity events over the start snapshot.
 * Unit 'points' sums estimates (unestimated issues count as 0); 'issues' counts open issues.
 */
export function computeBurndown(input: {
  sprintId: string;
  startDate: string;
  endDate: string;
  snapshot: SprintSnapshot;
  events: BurndownEvent[];
  unit: 'points' | 'issues';
  until: Date;
  /** IANA time zone for day boundaries (the workspace zone). */
  timeZone: string;
  /** Issues excluded from the chart (subtasks). */
  ignored?: Set<string>;
}) {
  const state = new Map<string, IssueState>(
    input.snapshot.issues.map((i) => [i.id, { inSprint: true, estimate: i.estimate, done: i.done }]),
  );
  const remaining = () => {
    let total = 0;
    for (const s of state.values()) {
      if (s.inSprint && !s.done) total += input.unit === 'points' ? (s.estimate ?? 0) : 1;
    }
    return total;
  };
  const apply = (e: BurndownEvent) => {
    if (input.ignored?.has(e.issueId)) return;
    if (e.created) {
      state.set(e.issueId, {
        inSprint: e.created.sprintId === input.sprintId,
        estimate: e.created.estimate,
        done: e.created.done,
      });
      return;
    }
    const s = state.get(e.issueId) ?? {
      inSprint: e.sprintId?.from === input.sprintId,
      estimate: e.snapshot?.estimate ?? e.estimate?.from ?? null,
      done: e.snapshot?.done ?? e.done?.from ?? false,
    };
    if (e.deleted) s.inSprint = false;
    if (e.sprintId) s.inSprint = e.sprintId.to === input.sprintId;
    if (e.estimate) s.estimate = e.estimate.to;
    if (e.done) s.done = e.done.to;
    state.set(e.issueId, s);
  };

  const tz = input.timeZone;
  const sprintDays = dayKeysBetween(input.startDate, input.endDate);
  const initial = remaining();
  const days = Math.max(0, sprintDays.length - 1);
  const ideal = sprintDays.map((date, i) => ({
    date,
    remaining: days === 0 ? 0 : Math.round(initial * (1 - i / days) * 100) / 100,
  }));

  const events = [...input.events].sort((a, b) => a.at.getTime() - b.at.getTime());
  const actual: { date: string; remaining: number }[] = [];
  let index = 0;
  const todayKey = dayKey(input.until, tz);
  for (const key of sprintDays) {
    if (key > todayKey) break;
    const dayEnd = startOfDay(addDays(key, 1), tz).getTime();
    while (index < events.length && events[index]!.at.getTime() < dayEnd) apply(events[index++]!);
    actual.push({ date: key, remaining: remaining() });
  }
  return { ideal, actual };
}
