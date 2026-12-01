import type { CumulativeFlow, VelocityReport } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Select } from '@/components/ui/input.tsx';
import { flowQuery, velocityQuery } from '@/lib/queries.ts';
import { useFormatters } from '@/lib/format.ts';
import { useProject } from '../projects/use-project.ts';
import { useDocumentTitle } from '@/lib/use-document-title.ts';

const W = 720;
const H = 240;
const PAD = { top: 16, right: 16, bottom: 28, left: 40 };

export function ReportsPage({ projectKey }: { projectKey: string }) {
  const { t } = useTranslation('sprints');
  const project = useProject(projectKey);
  useDocumentTitle(t('reports.title'), project.project.name);
  const velocity = useQuery(velocityQuery(projectKey));
  const [days, setDays] = useState(30);
  const flow = useQuery(flowQuery(projectKey, days));

  return (
    <div className="grid gap-6">
      <h2 className="text-lg font-semibold">{t('reports.title')}</h2>
      <section className="grid gap-2 rounded-md border p-4">
        <h3 className="text-sm font-medium">{t('reports.velocity')}</h3>
        {velocity.data ? (
          velocity.data.sprints.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('reports.velocityEmpty')}</p>
          ) : (
            <>
              <VelocityChart data={velocity.data} />
              <p className="text-xs text-muted-foreground">
                {t('reports.avgPoints')}: <strong>{velocity.data.averagePoints}</strong> ·{' '}
                {t('reports.avgCount')}: <strong>{velocity.data.averageCount}</strong>
              </p>
            </>
          )
        ) : (
          <p className="text-sm text-muted-foreground">…</p>
        )}
      </section>
      <section className="grid gap-2 rounded-md border p-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">{t('reports.cfd')}</h3>
          <Select
            aria-label={t('reports.days', { count: days })}
            className="h-8 w-auto"
            value={String(days)}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            {[14, 30, 90, 180].map((d) => (
              <option key={d} value={d}>
                {t('reports.days', { count: d })}
              </option>
            ))}
          </Select>
        </div>
        {flow.data ? (
          <CumulativeFlowChart data={flow.data} />
        ) : (
          <p className="text-sm text-muted-foreground">…</p>
        )}
      </section>
    </div>
  );
}

function VelocityChart({ data }: { data: VelocityReport }) {
  const { t } = useTranslation('sprints');
  const fmt = useFormatters();
  const sprints = data.sprints;
  const max = Math.max(1, ...sprints.map((s) => s.points), data.averagePoints);
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const slot = plotW / sprints.length;
  const barW = Math.min(48, slot * 0.6);
  const x = (i: number) => PAD.left + slot * i + (slot - barW) / 2;
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH;
  const avgY = y(data.averagePoints);

  return (
    <figure className="grid gap-1">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full max-w-3xl"
        role="img"
        aria-label={t('reports.velocity')}
      >
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(max * f)}
              y2={y(max * f)}
              className="stroke-border"
            />
            <text
              x={PAD.left - 6}
              y={y(max * f) + 4}
              textAnchor="end"
              className="fill-muted-foreground text-[10px]"
            >
              {Math.round(max * f)}
            </text>
          </g>
        ))}
        {data.averagePoints > 0 && (
          <line
            x1={PAD.left}
            x2={W - PAD.right}
            y1={avgY}
            y2={avgY}
            strokeDasharray="4 4"
            className="stroke-muted-foreground"
          />
        )}
        {sprints.map((s, i) => (
          <g key={s.id}>
            <rect
              x={x(i)}
              y={y(s.points)}
              width={barW}
              height={Math.max(1, PAD.top + plotH - y(s.points))}
              rx={3}
              className="fill-primary/70"
            >
              <title>{`${s.name}: ${s.points} pt · ${s.count}`}</title>
            </rect>
            <text
              x={x(i) + barW / 2}
              y={y(s.points) - 4}
              textAnchor="middle"
              className="fill-foreground text-[10px]"
            >
              {s.points}
            </text>
            <text
              x={x(i) + barW / 2}
              y={H - 10}
              textAnchor="middle"
              className="fill-muted-foreground text-[10px]"
            >
              {s.completedAt ? fmt.shortDate(s.completedAt) : s.name.slice(0, 12)}
            </text>
          </g>
        ))}
      </svg>
      <figcaption className="flex gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1">
          <span className="h-2 w-3 rounded-sm bg-primary/70" /> {t('reports.points')}
        </span>
        <span className="flex items-center gap-1">
          <span className="h-0 w-4 border-t border-dashed border-muted-foreground" /> {t('reports.avgPoints')}
        </span>
      </figcaption>
    </figure>
  );
}

const FLOW_COLORS = {
  todo: {
    fill: 'fill-muted-foreground/30',
    stroke: 'stroke-muted-foreground',
    chip: 'border-muted-foreground bg-muted-foreground/30',
  },
  inProgress: {
    fill: 'fill-primary/30',
    stroke: 'stroke-primary',
    chip: 'border-primary bg-primary/30',
  },
  done: {
    fill: 'fill-emerald-500/30',
    stroke: 'stroke-emerald-500',
    chip: 'border-emerald-500 bg-emerald-500/30',
  },
} as const;

function CumulativeFlowChart({ data }: { data: CumulativeFlow }) {
  const { t } = useTranslation('sprints');
  const fmt = useFormatters();
  const days = data.days;
  const totals = days.map((d) => d.todo + d.inProgress + d.done);
  const max = Math.max(1, ...totals);
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (days.length <= 1 ? 0 : (i / (days.length - 1)) * plotW);
  const y = (v: number) => PAD.top + plotH - (v / max) * plotH;

  // Stacked bands: todo at the bottom, then in-progress, then done on top.
  const band = (lower: (d: (typeof days)[number]) => number, upper: (d: (typeof days)[number]) => number) => {
    const top = days.map((d, i) => `${i ? 'L' : 'M'}${x(i)},${y(upper(d))}`);
    const bottom = [...days].reverse().map((d, i) => `L${x(days.length - 1 - i)},${y(lower(d))}`);
    return `${top.join(' ')} ${bottom.join(' ')} Z`;
  };
  const todoOnly = (d: (typeof days)[number]) => d.todo;
  const ipPlusTodo = (d: (typeof days)[number]) => d.todo + d.inProgress;
  const total = (d: (typeof days)[number]) => d.todo + d.inProgress + d.done;
  const labelEvery = Math.ceil(days.length / 10);

  return (
    <figure className="grid gap-1">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-3xl" role="img" aria-label={t('reports.cfd')}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(max * f)}
              y2={y(max * f)}
              className="stroke-border"
            />
            <text
              x={PAD.left - 6}
              y={y(max * f) + 4}
              textAnchor="end"
              className="fill-muted-foreground text-[10px]"
            >
              {Math.round(max * f)}
            </text>
          </g>
        ))}
        {days.map((d, i) =>
          i % labelEvery === 0 ? (
            <text
              key={d.date}
              x={x(i)}
              y={H - 8}
              textAnchor="middle"
              className="fill-muted-foreground text-[10px]"
            >
              {fmt.shortDate(d.date)}
            </text>
          ) : null,
        )}
        <path d={band(() => 0, todoOnly)} className={FLOW_COLORS.todo.fill} />
        <path d={band(todoOnly, ipPlusTodo)} className={FLOW_COLORS.inProgress.fill} />
        <path d={band(ipPlusTodo, total)} className={FLOW_COLORS.done.fill} />
        <path d={band(() => 0, todoOnly)} fill="none" className={FLOW_COLORS.todo.stroke} strokeWidth={1} />
        <path
          d={band(todoOnly, ipPlusTodo)}
          fill="none"
          className={FLOW_COLORS.inProgress.stroke}
          strokeWidth={1}
        />
        <path d={band(ipPlusTodo, total)} fill="none" className={FLOW_COLORS.done.stroke} strokeWidth={1} />
      </svg>
      <figcaption className="flex gap-4 text-xs text-muted-foreground">
        {(Object.keys(FLOW_COLORS) as (keyof typeof FLOW_COLORS)[]).map((key) => (
          <span key={key} className="flex items-center gap-1">
            <span className={`h-2.5 w-3 rounded-sm border ${FLOW_COLORS[key].chip}`} />
            {t(`reports.${key}`)}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}
