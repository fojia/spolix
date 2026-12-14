import { describe, expect, it } from 'vitest';
import { computeBurndown } from './burndown.ts';

const base = {
  sprintId: 'S',
  startDate: '2026-01-05',
  endDate: '2026-01-09',
  unit: 'points' as const,
  snapshot: {
    issues: [
      { id: 'a', estimate: 5, done: false },
      { id: 'b', estimate: 3, done: false },
      { id: 'c', estimate: 2, done: true },
    ],
  },
};
const at = (date: string) => new Date(`${date}T12:00:00Z`);

describe('computeBurndown', () => {
  it('builds a linear ideal line from the initial open work', () => {
    const { ideal } = computeBurndown({
      timeZone: 'UTC',
      ...base,
      events: [],
      until: at('2026-01-20'),
    });
    expect(ideal.map((p) => p.remaining)).toEqual([8, 6, 4, 2, 0]);
    expect(ideal[0]!.date).toBe('2026-01-05');
  });

  it('replays completion, scope changes and estimate changes per day', () => {
    const { actual } = computeBurndown({
      timeZone: 'UTC',
      ...base,
      until: at('2026-01-20'),
      events: [
        { issueId: 'a', at: at('2026-01-06'), done: { from: false, to: true } },
        {
          issueId: 'd',
          at: at('2026-01-07'),
          sprintId: { from: null, to: 'S' },
          snapshot: { estimate: 4, done: false },
        },
        { issueId: 'b', at: at('2026-01-07'), estimate: { from: 3, to: 1 } },
        { issueId: 'e', at: at('2026-01-08'), created: { sprintId: 'S', estimate: 2, done: false } },
        { issueId: 'b', at: at('2026-01-09'), sprintId: { from: 'S', to: null } },
        { issueId: 'd', at: at('2026-01-09'), deleted: true },
      ],
    });
    expect(actual).toEqual([
      { date: '2026-01-05', remaining: 8 },
      { date: '2026-01-06', remaining: 3 },
      { date: '2026-01-07', remaining: 5 },
      { date: '2026-01-08', remaining: 7 },
      { date: '2026-01-09', remaining: 2 },
    ]);
  });

  it('stops at "until" and supports counting issues', () => {
    const { actual } = computeBurndown({
      timeZone: 'UTC',
      ...base,
      unit: 'issues',
      until: at('2026-01-06'),
      events: [{ issueId: 'b', at: at('2026-01-06'), done: { from: false, to: true } }],
    });
    expect(actual).toEqual([
      { date: '2026-01-05', remaining: 2 },
      { date: '2026-01-06', remaining: 1 },
    ]);
  });

  it('ignores subtasks', () => {
    const { actual } = computeBurndown({
      timeZone: 'UTC',
      ...base,
      until: at('2026-01-05'),
      ignored: new Set(['x']),
      events: [{ issueId: 'x', at: at('2026-01-05'), created: { sprintId: 'S', estimate: 10, done: false } }],
    });
    expect(actual).toEqual([{ date: '2026-01-05', remaining: 8 }]);
  });
});
