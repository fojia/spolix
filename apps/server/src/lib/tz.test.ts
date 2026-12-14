import { describe, expect, it } from 'vitest';
import { addDays, dayKey, dayKeysBetween, startOfDay } from './tz.ts';

describe('time zone calendar helpers', () => {
  it('keys days by the local calendar, not UTC', () => {
    const instant = new Date('2026-01-15T21:30:00Z');
    expect(dayKey(instant, 'UTC')).toBe('2026-01-15');
    // 21:30 UTC is 00:30 the next day in Moscow (UTC+3).
    expect(dayKey(instant, 'Europe/Moscow')).toBe('2026-01-16');
    // …and 13:30 the same day in Los Angeles (UTC-8).
    expect(dayKey(instant, 'America/Los_Angeles')).toBe('2026-01-15');
  });

  it('handles the date line in Pacific/Auckland', () => {
    const instant = new Date('2026-01-15T11:30:00Z');
    // UTC+13 in January (summer): already the next day.
    expect(dayKey(instant, 'Pacific/Auckland')).toBe('2026-01-16');
    expect(dayKey(startOfDay('2026-01-16', 'Pacific/Auckland'), 'Pacific/Auckland')).toBe('2026-01-16');
  });

  it('finds correct midnight instants in winter and summer', () => {
    expect(startOfDay('2026-01-15', 'Europe/Berlin').toISOString()).toBe('2026-01-14T23:00:00.000Z');
    expect(startOfDay('2026-07-15', 'Europe/Berlin').toISOString()).toBe('2026-07-14T22:00:00.000Z');
    expect(startOfDay('2026-01-15', 'UTC').toISOString()).toBe('2026-01-15T00:00:00.000Z');
  });

  it('is DST correct: spring-forward days have 23 hours', () => {
    // Europe/Berlin springs forward on 2026-03-29.
    const length =
      startOfDay('2026-03-30', 'Europe/Berlin').getTime() -
      startOfDay('2026-03-29', 'Europe/Berlin').getTime();
    expect(length).toBe(23 * 60 * 60 * 1000);
  });

  it('is DST correct: fall-back days have 25 hours', () => {
    // America/Los_Angeles falls back on 2026-11-01.
    const length =
      startOfDay('2026-11-02', 'America/Los_Angeles').getTime() -
      startOfDay('2026-11-01', 'America/Los_Angeles').getTime();
    expect(length).toBe(25 * 60 * 60 * 1000);
    // Europe/Berlin falls back on 2026-10-25.
    const berlin =
      startOfDay('2026-10-26', 'Europe/Berlin').getTime() -
      startOfDay('2026-10-25', 'Europe/Berlin').getTime();
    expect(berlin).toBe(25 * 60 * 60 * 1000);
  });

  it('startOfDay round-trips through dayKey even on transition days', () => {
    for (const [key, tz] of [
      ['2026-03-29', 'Europe/Berlin'],
      ['2026-10-25', 'Europe/Berlin'],
      ['2026-11-01', 'America/Los_Angeles'],
      ['2026-01-16', 'Pacific/Auckland'],
    ] as const) {
      expect(dayKey(startOfDay(key, tz), tz)).toBe(key);
    }
  });

  it('adds calendar days across DST and month boundaries', () => {
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30');
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
  });

  it('enumerates inclusive day ranges', () => {
    expect(dayKeysBetween('2026-03-28', '2026-03-31')).toEqual([
      '2026-03-28',
      '2026-03-29',
      '2026-03-30',
      '2026-03-31',
    ]);
    expect(dayKeysBetween('2026-03-28', '2026-03-28')).toEqual(['2026-03-28']);
  });
});
