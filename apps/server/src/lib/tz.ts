/** Calendar-day arithmetic in a named IANA time zone, correct across DST transitions. */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string) {
  let fmt = formatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(tz, fmt);
  }
  return fmt;
}

function partsOf(date: Date, tz: string) {
  const parts = formatter(tz).formatToParts(date);
  const values: Record<string, number> = {};
  for (const part of parts) if (part.type !== 'literal') values[part.type] = Number(part.value);
  return values as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Calendar day ('YYYY-MM-DD') of an instant in the given time zone. */
export function localHour(date: Date, tz: string): number {
  return partsOf(date, tz).hour;
}

export function dayKey(date: Date, tz: string): string {
  const p = partsOf(date, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Difference between the local wall clock and UTC at an instant, in ms. */
function tzOffsetMs(ms: number, tz: string): number {
  const p = partsOf(new Date(ms), tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - ms;
}

/** The instant of local midnight (00:00) starting the given calendar day in the time zone. */
export function startOfDay(key: string, tz: string): Date {
  const [year, month, day] = key.split('-').map(Number);
  const target = Date.UTC(year!, month! - 1, day!, 0, 0, 0);
  let instant = target;
  // Converges in 2–3 iterations; offsets only change when a transition lies between guesses.
  for (let i = 0; i < 4; i++) instant = target - tzOffsetMs(instant, tz);
  return new Date(instant);
}

/** Calendar-day arithmetic: the day key `n` days after `key` (negative values go back). */
export function addDays(key: string, n: number): string {
  const [year, month, day] = key.split('-').map(Number);
  const shifted = new Date(Date.UTC(year!, month! - 1, day! + n));
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`;
}

/** All calendar day keys from `start` to `end` inclusive (both 'YYYY-MM-DD'). */
export function dayKeysBetween(start: string, end: string): string[] {
  const keys: string[] = [];
  for (let key = start; key <= end; key = addDays(key, 1)) keys.push(key);
  return keys;
}
