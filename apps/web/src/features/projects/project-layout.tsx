import { useSuspenseQuery } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams } from '@tanstack/react-router';
import { Plus, Settings } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button.tsx';
import { viewsQuery } from '@/lib/queries.ts';
import { useProjectRealtime } from '@/lib/realtime.ts';
import { cn } from '@/lib/utils.ts';
import { useCreateIssueDialog } from '../issues/create-issue.tsx';
import { IssueDrawer } from '../issues/issue-drawer.tsx';
import { NewViewDialog } from '../views/view-page.tsx';
import { useProject } from './use-project.ts';

const tabClass =
  'relative whitespace-nowrap px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground data-[status=active]:font-medium data-[status=active]:text-foreground after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-transparent after:transition-colors data-[status=active]:after:bg-primary';

export function ProjectLayout({ projectKey, issueKey }: { projectKey: string; issueKey?: string }) {
  const { t } = useTranslation('views');
  const { t: tp } = useTranslation('projects');
  const { t: ti } = useTranslation('issues');
  const { t: trs } = useTranslation('sprints');
  const { t: tpg } = useTranslation('pages');
  const project = useProject(projectKey);
  const { data } = useSuspenseQuery(viewsQuery(projectKey));
  const navigate = useNavigate();
  const openCreate = useCreateIssueDialog();
  const [newView, setNewView] = useState(false);
  const { viewId } = useParams({ strict: false }) as { viewId?: string };
  const tabsRef = useRef<HTMLDivElement>(null);
  useProjectRealtime(projectKey);

  useEffect(() => {
    tabsRef.current?.querySelector('[data-status="active"]')?.scrollIntoView({ inline: 'nearest' });
  }, [viewId]);

  const setIssue = (key: string | undefined) =>
    void navigate({ to: '.', search: (prev: Record<string, unknown>) => ({ ...prev, issue: key }) });

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="rounded-md bg-primary/10 px-1.5 py-0.5 font-mono text-xs font-semibold text-primary ring-1 ring-primary/20 ring-inset">
          {project.project.key}
        </span>
        <h1 className="text-xl font-semibold">{project.project.name}</h1>
        <div className="ml-auto flex items-center gap-2">
          {project.canWrite && (
            <Button size="sm" onClick={() => openCreate(projectKey)}>
              <Plus className="size-4" />
              {ti('new')}
            </Button>
          )}
          {project.canManage && (
            <Link to="/p/$key/settings" params={{ key: projectKey }} title={tp('settings.title')}>
              <Button variant="ghost" size="icon">
                <Settings className="size-4" />
              </Button>
            </Link>
          )}
        </div>
      </div>
      {project.archived && (
        <div className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
          {tp('archivedBanner')}
        </div>
      )}
      <nav className="flex min-w-0 items-center gap-1 overflow-x-auto border-b [scrollbar-width:thin]">
        <div ref={tabsRef} className="flex items-center gap-1">
          {data.views.map((view) => (
            <Link
              key={view.id}
              to="/p/$key/v/$viewId"
              params={{ key: projectKey, viewId: view.id }}
              className={cn(tabClass)}
            >
              {view.name}
            </Link>
          ))}
        </div>
        {!project.archived && (
          <Button variant="ghost" size="sm" onClick={() => setNewView(true)} title={t('new')}>
            <Plus className="size-4" />
          </Button>
        )}
        <span className="mx-1 h-5 w-px shrink-0 bg-border" />
        <Link to="/p/$key/pages" params={{ key: projectKey }} className={cn(tabClass)}>
          {tpg('title')}
        </Link>
        <Link to="/p/$key/reports" params={{ key: projectKey }} className={cn(tabClass)}>
          {trs('reports.title')}
        </Link>
      </nav>
      <Outlet />
      {newView && (
        <NewViewDialog
          projectKey={projectKey}
          base={{
            layout: 'list',
            query: { sort: [{ field: 'rank', dir: 'asc' }] },
            display: {
              properties: ['type', 'status', 'priority', 'assignee', 'labels', 'estimate'],
            },
          }}
          onClose={() => setNewView(false)}
        />
      )}
      {issueKey && (
        <IssueDrawer
          issueKey={issueKey}
          onOpen={(key) => setIssue(key)}
          onClose={() => setIssue(undefined)}
        />
      )}
    </div>
  );
}
