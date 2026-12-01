import type { Burndown, SprintReport } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { Card } from '@/components/ui/card.tsx';
import { useFormatters } from '@/lib/format.ts';
import { burndownQuery, sprintsQuery, viewResultQuery } from '@/lib/queries.ts';
import { useProject } from '../projects/use-project.ts';
import { IssueRow } from '../views/issue-items.tsx';
import { SprintHeader } from './sprint-actions.tsx';

const ISSUE_PROPERTIES = ['type', 'status', 'priority', 'assignee', 'dueDate', 'labels', 'estimate'];

export function SprintPage({ projectKey, sprintId }: { projectKey: string; sprintId: string }) {
  const { t } = useTranslation('sprints');
  const project = useProject(projectKey);
  const navigate = useNavigate();
  const { data: all } = useQuery(sprintsQuery(projectKey));
  const sprint = all?.sprints.find((s) => s.id === sprintId);
  useDocumentTitle(sprint?.name, project.project.name);
  const burndown = useQuery({
    ...burndownQuery(projectKey, sprintId),
    enabled: Boolean(sprint && sprint.state !== 'planned'),
  });
  const { data: result } = useQuery(
    viewResultQuery(projectKey, {
      filter: { field: 'sprint', op: 'eq', value: sprintId },
      sort: [{ field: 'rank', dir: 'asc' }],
    }),
  );
  const issues = result?.issues ?? [];
  if (!sprint) return null;
  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="text-lg font-semibold">{sprint.name}</h2>
        <SprintHeader
          project={project}
          sprint={sprint}
          issues={issues}
          hideBurndownLink
          onDeleted={() => void navigate({ to: '/p/$key', params: { key: projectKey } })}
        />
        {sprint.goal && <p className="w-full text-sm text-muted-foreground">{sprint.goal}</p>}
      </div>
      <Card className="overflow-hidden p-0">
        <h3 className="border-b px-4 py-2.5 text-sm font-medium">
          {t('issues')}
          <span className="ml-2 text-xs font-normal text-muted-foreground">{issues.length}</span>
        </h3>
        {issues.length === 0 && <p className="px-4 py-6 text-sm text-muted-foreground">{t('noIssues')}</p>}
        {issues.map((issue) => (
          <IssueRow
            key={issue.id}
            issue={issue}
            project={project}
            properties={ISSUE_PROPERTIES}
            onOpen={(key) =>
              void navigate({
                to: '/p/$key',
                params: { key: projectKey },
                search: { issue: key },
              })
            }
          />
        ))}
      </Card>
      {burndown.data && (
        <Card className="p-4">
          <h3 className="mb-3 text-sm font-medium">
            {t('burndown')} ({burndown.data.unit === 'points' ? t('report.points') : t('report.issues')})
          </h3>
          <BurndownChart data={burndown.data} />
        </Card>
      )}
      {sprint.report ? (
        <Report report={sprint.report as SprintReport} estimates={project.project.features.estimates} />
      ) : null}
    </div>
  );
}

function Report({ report, estimates }: { report: SprintReport; estimates: boolean }) {
  const { t } = useTranslation('sprints');
  return (
    <Card className="p-4">
      <h3 className="mb-3 text-sm font-medium">{t('report.title')}</h3>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {(['committed', 'completed', 'added', 'removed', 'moved'] as const).map((key) => (
          <div key={key} className="grid gap-1 rounded-md bg-muted/40 p-3">
            <dt className="text-xs text-muted-foreground">{t(`report.${key}`)}</dt>
            <dd className="text-lg font-semibold">
              {report[key].count}{' '}
              <span className="text-xs font-normal text-muted-foreground">{t('report.issues')}</span>
            </dd>
            {estimates && (
              <dd className="text-sm">
                {report[key].points}{' '}
                <span className="text-xs text-muted-foreground">{t('report.points')}</span>
              </dd>
            )}
          </div>
        ))}
      </dl>
    </Card>
  );
}

const W = 640;
const H = 240;
const PAD = 32;

export function BurndownChart({ data }: { data: Burndown }) {
  const { t } = useTranslation('sprints');
  const fmt = useFormatters();
  const days = data.ideal.length;
  const max = Math.max(1, ...data.ideal.map((p) => p.remaining), ...data.actual.map((p) => p.remaining));
  const x = (i: number) => PAD + (days <= 1 ? 0 : (i / (days - 1)) * (W - 2 * PAD));
  const y = (v: number) => H - PAD - (v / max) * (H - 2 * PAD);
  const line = (points: { remaining: number }[]) =>
    points.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.remaining)}`).join(' ');
  const labelEvery = Math.ceil(days / 8);

  return (
    <figure className="grid gap-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full max-w-3xl" role="img" aria-label={t('burndown')}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={PAD} x2={W - PAD} y1={y(max * f)} y2={y(max * f)} className="stroke-border" />
            <text
              x={PAD - 6}
              y={y(max * f) + 4}
              textAnchor="end"
              className="fill-muted-foreground text-[10px]"
            >
              {Math.round(max * f)}
            </text>
          </g>
        ))}
        {data.ideal.map((p, i) =>
          i % labelEvery === 0 ? (
            <text
              key={p.date}
              x={x(i)}
              y={H - 10}
              textAnchor="middle"
              className="fill-muted-foreground text-[10px]"
            >
              {fmt.shortDate(p.date)}
            </text>
          ) : null,
        )}
        <path
          d={line(data.ideal)}
          fill="none"
          strokeDasharray="4 4"
          className="stroke-muted-foreground"
          strokeWidth={1.5}
        />
        <path d={line(data.actual)} fill="none" className="stroke-primary" strokeWidth={2.5} />
        {data.actual.map((p, i) => (
          <circle key={p.date} cx={x(i)} cy={y(p.remaining)} r={3} className="fill-primary">
            <title>{`${fmt.date(p.date)}: ${p.remaining}`}</title>
          </circle>
        ))}
      </svg>
      <figcaption className="flex gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1">
          <span className="h-0.5 w-4 bg-primary" /> {t('remaining')}
        </span>
        <span className="flex items-center gap-1">
          <span className="h-0 w-4 border-t border-dashed border-muted-foreground" /> {t('ideal')}
        </span>
      </figcaption>
    </figure>
  );
}

export function ClosedSprintsPage({ projectKey }: { projectKey: string }) {
  const { t } = useTranslation('sprints');
  const fmt = useFormatters();
  const project = useProject(projectKey);
  useDocumentTitle(t('closedSprints'), project.project.name);
  const { data } = useQuery(sprintsQuery(projectKey, 'closed'));
  const sprints = [...(data?.sprints ?? [])].reverse();
  return (
    <div className="grid gap-4">
      <h2 className="text-lg font-semibold">{t('closedSprints')}</h2>
      {data && sprints.length === 0 && <p className="text-sm text-muted-foreground">{t('none')}</p>}
      {sprints.map((sprint) => {
        const report = sprint.report as SprintReport | null;
        return (
          <Link
            key={sprint.id}
            to="/p/$key/sprints/$sprintId"
            params={{ key: projectKey, sprintId: sprint.id }}
          >
            <Card className="flex items-center gap-4 p-4 text-sm hover:bg-accent">
              <span className="font-medium">{sprint.name}</span>
              {sprint.completedAt && (
                <span className="text-muted-foreground">{fmt.date(sprint.completedAt)}</span>
              )}
              {report && (
                <span className="ml-auto text-muted-foreground">
                  {t('report.completed')}: {report.completed.count}/{report.committed.count}
                </span>
              )}
            </Card>
          </Link>
        );
      })}
    </div>
  );
}
