import type { Issue, ViewGroup } from '@app/shared';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StatusProgress } from '@/components/issue-icons.tsx';
import { Button } from '@/components/ui/button.tsx';
import { useFormatters } from '@/lib/format.ts';
import { cn } from '@/lib/utils.ts';
import { GroupTitle } from './groups.tsx';
import { IssueRow } from './issue-items.tsx';
import type { LayoutProps } from './layouts.tsx';

const DAY_MS = 86_400_000;

function toKey(date: Date) {
  const m = `${date.getMonth() + 1}`.padStart(2, '0');
  const d = `${date.getDate()}`.padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}
function parseDay(value: string) {
  return new Date(value.length === 10 ? `${value}T00:00:00` : value);
}
function startOfDay(date: Date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

const MAX_CHIPS = 3;

/** Month grid of issues placed on their due date; issues without one listed aside. */
export function CalendarLayout({
  project,
  result,
  display,
  onOpen,
}: Pick<LayoutProps, 'project' | 'result' | 'display' | 'onOpen'>) {
  const { t } = useTranslation('views');
  const { i18n } = useTranslation();
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });

  const { byDay, unscheduled } = useMemo(() => {
    const byDay = new Map<string, Issue[]>();
    const unscheduled: Issue[] = [];
    for (const issue of result.issues) {
      if (issue.dueDate) {
        const list = byDay.get(issue.dueDate) ?? [];
        list.push(issue);
        byDay.set(issue.dueDate, list);
      } else {
        unscheduled.push(issue);
      }
    }
    return { byDay, unscheduled };
  }, [result]);

  // Six weeks starting on Monday, always covering the whole month.
  const cells = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const offset = (first.getDay() + 6) % 7;
    const start = new Date(first);
    start.setDate(first.getDate() - offset);
    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      return d;
    });
  }, [month]);

  const weekdayFmt = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { weekday: 'short' }),
    [i18n.language],
  );
  const monthFmt = useMemo(
    () => new Intl.DateTimeFormat(i18n.language, { month: 'long', year: 'numeric' }),
    [i18n.language],
  );
  const todayKey = toKey(new Date());
  const shift = (delta: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + delta, 1));

  const issueChip = (issue: Issue) => {
    const status = project.statusById.get(issue.statusId);
    return (
      <button
        key={issue.id}
        type="button"
        onClick={() => onOpen(issue.key)}
        title={`${issue.key} ${issue.title}`}
        className="flex w-full items-center gap-1 truncate rounded bg-accent/70 px-1 py-0.5 text-left text-xs hover:bg-accent"
      >
        {status && <StatusProgress category={status.category} color={status.color} />}
        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">{issue.key}</span>
        <span className="truncate">{issue.title}</span>
      </button>
    );
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
      <section className="overflow-hidden rounded-md border">
        <header className="flex items-center gap-2 border-b bg-muted/40 px-3 py-2">
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={() => shift(-1)}
            title={t('calendar.prev')}
          >
            <ChevronLeft className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            onClick={() => shift(1)}
            title={t('calendar.next')}
          >
            <ChevronRight className="size-4" />
          </Button>
          <span className="ml-1 text-sm font-medium capitalize">{monthFmt.format(month)}</span>
          <Button
            variant="outline"
            size="sm"
            className="ml-auto h-7"
            onClick={() => setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))}
          >
            {t('calendar.today')}
          </Button>
        </header>
        <div className="grid grid-cols-7 border-b text-center text-xs font-medium text-muted-foreground">
          {cells.slice(0, 7).map((d) => (
            <div key={toKey(d)} className="px-1 py-1.5">
              {weekdayFmt.format(d)}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {cells.map((day, i) => {
            const key = toKey(day);
            const issues = byDay.get(key) ?? [];
            const inMonth = day.getMonth() === month.getMonth();
            const visible = issues.slice(0, MAX_CHIPS);
            const rest = issues.length - visible.length;
            return (
              <div
                key={key}
                className={cn(
                  'flex min-h-20 flex-col gap-0.5 border-b border-r p-1 [&:nth-child(7n)]:border-r-0',
                  i >= 35 && 'border-b-0',
                  !inMonth && 'bg-muted/30 text-muted-foreground',
                )}
              >
                <span
                  className={cn(
                    'self-start rounded-full px-1.5 text-xs',
                    key === todayKey && 'bg-primary font-semibold text-primary-foreground',
                  )}
                >
                  {day.getDate()}
                </span>
                {visible.map(issueChip)}
                {rest > 0 && <span className="px-1 text-[10px] text-muted-foreground">+{rest}</span>}
              </div>
            );
          })}
        </div>
      </section>
      {unscheduled.length > 0 && (
        <aside className="grid content-start gap-2">
          <h3 className="px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {t('calendar.unscheduled')}
          </h3>
          <div className="overflow-hidden rounded-md border">
            {unscheduled.map((issue) => (
              <IssueRow
                key={issue.id}
                issue={issue}
                project={project}
                properties={display.properties}
                onOpen={onOpen}
              />
            ))}
          </div>
        </aside>
      )}
    </div>
  );
}

/** Horizontal bars: created → due (or completed / today), rows can be grouped. */
export function TimelineLayout(props: LayoutProps) {
  const { project, result, query, onOpen } = props;
  const { t } = useTranslation('issues');
  const { i18n } = useTranslation();
  const fmt = useFormatters();

  const { issuesById, groups } = useMemo(() => {
    const issuesById = new Map(result.issues.map((i) => [i.id, i]));
    const groups = result.groups ?? [{ key: '__all', value: null, issueIds: result.issues.map((i) => i.id) }];
    return { issuesById, groups };
  }, [result]);

  const endOf = (issue: Issue) => {
    const status = project.statusById.get(issue.statusId);
    if (issue.dueDate) return parseDay(issue.dueDate);
    if (issue.completedAt) return parseDay(issue.completedAt);
    if (status?.category === 'done') return parseDay(issue.updatedAt);
    return startOfDay(new Date());
  };

  const { min, max } = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    for (const issue of result.issues) {
      const start = parseDay(issue.createdAt).getTime();
      const end = endOf(issue).getTime() + DAY_MS - 1;
      if (start < min) min = start;
      if (end > max) max = end;
    }
    if (!Number.isFinite(min)) {
      const now = new Date().getTime();
      min = now - 30 * DAY_MS;
      max = now + 30 * DAY_MS;
    }
    min -= 3 * DAY_MS;
    max += 3 * DAY_MS;
    return { min, max };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, project]);

  const span = Math.max(max - min, DAY_MS);
  const pct = (time: number) => `${((time - min) / span) * 100}%`;

  const ticks = useMemo(() => {
    const count = 8;
    const out: { time: number; label: string }[] = [];
    const fmtShort = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short' });
    for (let i = 0; i <= count; i++) {
      const time = min + (span * i) / count;
      out.push({ time, label: fmtShort.format(new Date(time)) });
    }
    return out;
  }, [min, span, i18n.language]);

  const bar = (issue: Issue) => {
    const start = parseDay(issue.createdAt).getTime();
    const end = endOf(issue).getTime() + DAY_MS - 1;
    const barStart = Math.min(Math.max(Math.min(start, end), min), max);
    const barEnd = Math.min(Math.max(Math.max(start, end), min), max);
    const left = ((barStart - min) / span) * 100;
    const width = Math.max(0.6, ((barEnd - barStart) / span) * 100);
    const status = project.statusById.get(issue.statusId);
    return (
      <button
        key={issue.id}
        type="button"
        onClick={() => onOpen(issue.key)}
        title={`${issue.key} ${issue.title} · ${fmt.date(issue.createdAt)} → ${issue.dueDate ?? fmt.date(new Date(end).toISOString())}`}
        className="absolute top-1/2 h-5 -translate-y-1/2 rounded-sm hover:opacity-80"
        style={{
          left: `${left}%`,
          width: `${Math.min(width, 100 - left)}%`,
          backgroundColor: status?.color ?? 'var(--muted-foreground)',
          opacity: status?.category === 'done' ? 0.55 : 0.9,
        }}
      />
    );
  };

  const row = (issue: Issue) => {
    const status = project.statusById.get(issue.statusId);
    return (
      <div key={issue.id} className="flex items-center gap-3 border-b px-3 py-1.5 last:border-b-0">
        <button
          type="button"
          onClick={() => onOpen(issue.key)}
          className="flex w-72 shrink-0 items-center gap-2 text-left text-sm hover:underline"
        >
          <span className="shrink-0 font-mono text-xs text-muted-foreground">{issue.key}</span>
          <span className="min-w-0 flex-1 truncate">{issue.title}</span>
        </button>
        <div className="relative h-8 min-w-0 flex-1">
          <div className="absolute inset-0 flex">
            {ticks.slice(0, -1).map((tick, i) => (
              <div
                key={i}
                className="absolute top-0 h-full w-px bg-border"
                style={{ left: pct(tick.time) }}
              />
            ))}
          </div>
          {bar(issue)}
          {status && <span className="sr-only">{status.name}</span>}
        </div>
      </div>
    );
  };

  const grouped = Boolean(result.groups && query.groupBy);
  return (
    <div className="overflow-x-auto rounded-md border">
      <div className="min-w-[52rem]">
        <div className="flex border-b bg-muted/40 text-xs text-muted-foreground">
          <div className="w-72 shrink-0 px-3 py-2">{t('fields.title')}</div>
          <div className="relative flex-1">
            {ticks.map((tick, i) => (
              <span
                key={i}
                className="absolute top-2 -translate-x-1/2 whitespace-nowrap"
                style={{ left: pct(tick.time) }}
              >
                {tick.label}
              </span>
            ))}
          </div>
        </div>
        {groups.map((group: ViewGroup) => {
          const list = group.issueIds.map((id) => issuesById.get(id)!).filter(Boolean);
          if (list.length === 0) return null;
          return (
            <section key={group.key}>
              {grouped && (
                <header className="border-b bg-muted/20 px-3 py-1.5 text-xs font-medium">
                  <GroupTitle
                    groupBy={query.groupBy!}
                    group={group}
                    project={project}
                    issuesById={issuesById}
                    t={t}
                  />
                </header>
              )}
              {list.map(row)}
            </section>
          );
        })}
      </div>
    </div>
  );
}
