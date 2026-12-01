import { MY_ISSUE_SCOPES, type MyIssue, type MyIssueScope } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { ListTodo } from 'lucide-react';
import { EmptyState } from '@/components/empty-state.tsx';
import { Skeleton } from '@/components/ui/skeleton.tsx';
import { cn } from '@/lib/utils.ts';
import { myIssuesQuery } from '@/lib/queries.ts';
import { useProject } from '../projects/use-project.ts';
import { IssueRow } from '../views/issue-items.tsx';
import { IssueDrawer } from './issue-drawer.tsx';
import { setIssueNavKeys } from './issue-nav.ts';

const PROPERTIES: Record<MyIssueScope, string[]> = {
  assigned: ['status', 'priority', 'dueDate', 'labels'],
  reported: ['status', 'priority', 'assignee', 'dueDate', 'labels'],
  watching: ['status', 'priority', 'assignee', 'dueDate', 'labels'],
};

export function MyTasksPage({ issueKey }: { issueKey?: string }) {
  const { t } = useTranslation('issues');
  useDocumentTitle(t('myTasks.title'));
  const navigate = useNavigate();
  const [scope, setScope] = useState<MyIssueScope>('assigned');
  const { data } = useQuery(myIssuesQuery(scope));
  const byProject = new Map<string, { name: string; issues: MyIssue[] }>();
  for (const issue of data?.issues ?? []) {
    const group = byProject.get(issue.projectKey) ?? { name: issue.projectName, issues: [] };
    group.issues.push(issue);
    byProject.set(issue.projectKey, group);
  }

  const navKeys = useMemo(
    () => [...byProject.values()].flatMap((group) => group.issues.map((issue) => issue.key)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data?.issues],
  );
  useEffect(() => {
    setIssueNavKeys(navKeys);
    return () => setIssueNavKeys([]);
  }, [navKeys]);

  const setIssue = (key: string | undefined) =>
    void navigate({ to: '.', search: (prev: Record<string, unknown>) => ({ ...prev, issue: key }) });

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{t('myTasks.title')}</h1>
        <div className="flex gap-1 rounded-lg bg-muted/60 p-0.5">
          {MY_ISSUE_SCOPES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setScope(s)}
              className={cn(
                'rounded-md px-3 py-1 text-sm transition-colors',
                scope === s ? 'bg-card font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {t(`myTasks.${s}`)}
            </button>
          ))}
        </div>
      </div>
      {!data && (
        <div className="grid gap-2" aria-hidden>
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
          <Skeleton className="h-9 w-2/3" />
        </div>
      )}
      {data && data.issues.length === 0 && <EmptyState icon={ListTodo} title={t(`myTasks.empty.${scope}`)} />}
      {[...byProject.entries()].map(([projectKey, group]) => (
        <Suspense key={projectKey} fallback={<Skeleton className="h-9" />}>
          <ProjectGroup
            projectKey={projectKey}
            name={group.name}
            issues={group.issues}
            scope={scope}
            onOpen={setIssue}
          />
        </Suspense>
      ))}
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

function ProjectGroup({
  projectKey,
  name,
  issues,
  scope,
  onOpen,
}: {
  projectKey: string;
  name: string;
  issues: MyIssue[];
  scope: MyIssueScope;
  onOpen: (issueKey: string) => void;
}) {
  const project = useProject(projectKey);
  return (
    <section className="overflow-hidden rounded-lg border">
      <header className="flex items-center gap-2 border-b bg-muted/40 px-3 py-2 text-sm font-medium">
        <Link to="/p/$key" params={{ key: projectKey }} className="hover:underline">
          {name}
        </Link>
        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
          {projectKey}
        </span>
      </header>
      {issues.map((issue) => (
        <IssueRow
          key={issue.id}
          issue={issue}
          project={project}
          properties={PROPERTIES[scope]}
          onOpen={onOpen}
        />
      ))}
    </section>
  );
}
