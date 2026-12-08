import type { SearchResult } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Command } from 'cmdk';
import {
  BarChart3,
  Bell,
  Clock,
  FileText,
  Flag,
  FolderKanban,
  Keyboard,
  ListTodo,
  Moon,
  Plus,
  Search,
} from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/ui/dialog.tsx';
import { api } from '@/lib/api.ts';
import { useHotkey } from '@/lib/hotkeys.ts';
import { meQuery, projectQuery, projectsQuery, viewsQuery } from '@/lib/queries.ts';
import { readRecent } from '@/lib/recent-issues.ts';
import { setTheme, useTheme } from '@/lib/theme.ts';
import { useCreateIssueDialog } from '../issues/create-issue.tsx';
import { useCreatePage } from '../pages/use-create-page.ts';

const itemClass =
  'flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm aria-selected:bg-accent data-[selected=true]:bg-accent';

export function CommandPalette({ projectKey }: { projectKey?: string }) {
  const { t } = useTranslation();
  const { t: ti } = useTranslation('issues');
  const { t: tp } = useTranslation('projects');
  const { t: tpg } = useTranslation('pages');
  const navigate = useNavigate();
  const openCreate = useCreateIssueDialog();
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const deferred = useDeferredValue(search.trim());
  useHotkey('mod+k', () => setOpen((o) => !o));
  useHotkey('/', () => setOpen(true));
  useHotkey('c', () => openCreate(projectKey));

  const { data: projects } = useQuery({ ...projectsQuery, enabled: open });
  const projectKeyForNav = projectKey ?? '';
  const { data: views } = useQuery({
    ...viewsQuery(projectKeyForNav),
    enabled: open && Boolean(projectKey),
  });
  const { data: projectDetails } = useQuery({
    ...projectQuery(projectKeyForNav),
    enabled: open && Boolean(projectKey),
  });
  const canWritePages = projectDetails
    ? projectDetails.project.myRole !== 'viewer' && !projectDetails.project.archivedAt
    : false;
  const createPage = useCreatePage(projectKeyForNav);
  const { data: me } = useQuery(meQuery);
  const recents = open && me ? readRecent(me.user.id) : [];
  const { data: results } = useQuery({
    queryKey: ['search', deferred],
    queryFn: () => api<SearchResult>(`/search?q=${encodeURIComponent(deferred)}`),
    enabled: open && deferred.length > 0,
  });

  const run = (action: () => void) => {
    setOpen(false);
    setSearch('');
    action();
  };

  return (
    <Dialog open={open} onClose={() => setOpen(false)} title={t('palette.title')} className="max-w-xl">
      <Command shouldFilter={false} label={t('palette.title')} className="grid gap-2">
        <div className="flex items-center gap-2 rounded-md border px-3">
          <Search className="size-4 text-muted-foreground" />
          <Command.Input
            autoFocus
            value={search}
            onValueChange={setSearch}
            placeholder={t('palette.placeholder')}
            className="h-10 flex-1 bg-transparent text-sm outline-none"
          />
        </div>
        <Command.List className="max-h-80 overflow-y-auto">
          <Command.Empty className="p-3 text-sm text-muted-foreground">{t('palette.empty')}</Command.Empty>
          {results && results.issues.length > 0 && (
            <Command.Group
              heading={t('palette.issues')}
              className="text-xs text-muted-foreground [&_[cmdk-group-items]]:mt-1"
            >
              {results.issues.map((issue) => (
                <Command.Item
                  key={issue.id}
                  value={`issue-${issue.key}`}
                  className={itemClass}
                  onSelect={() =>
                    run(() => void navigate({ to: '/issues/$issueKey', params: { issueKey: issue.key } }))
                  }
                >
                  <span className="w-16 font-mono text-xs text-muted-foreground">{issue.key}</span>
                  <span className="truncate text-foreground">{issue.title}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          {results && results.pages.length > 0 && (
            <Command.Group
              heading={t('search.pages')}
              className="text-xs text-muted-foreground [&_[cmdk-group-items]]:mt-1"
            >
              {results.pages.map((page) => (
                <Command.Item
                  key={page.id}
                  value={`page-${page.id}`}
                  className={itemClass}
                  onSelect={() =>
                    run(
                      () =>
                        void navigate({
                          to: '/p/$key/pages/$pageId',
                          params: { key: page.projectKey, pageId: page.id },
                        }),
                    )
                  }
                >
                  <FileText className="size-4" />
                  <span className="truncate text-foreground">{page.title}</span>
                  <span className="font-mono text-xs">{page.projectKey}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          <Command.Group heading={tp('title')} className="text-xs text-muted-foreground">
            {(
              results?.projects ??
              (deferred ? [] : projects?.projects.filter((p) => !p.archivedAt)) ??
              []
            ).map((project) => (
              <Command.Item
                key={project.id}
                value={`project-${project.key}`}
                className={itemClass}
                onSelect={() => run(() => void navigate({ to: '/p/$key', params: { key: project.key } }))}
              >
                <FolderKanban className="size-4" />
                <span className="text-foreground">{project.name}</span>
                <span className="font-mono text-xs">{project.key}</span>
              </Command.Item>
            ))}
          </Command.Group>
          {!deferred && recents.length > 0 && (
            <Command.Group heading={t('palette.recent')} className="text-xs text-muted-foreground">
              {recents.map((issue) => (
                <Command.Item
                  key={issue.key}
                  value={`recent-${issue.key}`}
                  className={itemClass}
                  onSelect={() =>
                    run(() => void navigate({ to: '/issues/$issueKey', params: { issueKey: issue.key } }))
                  }
                >
                  <Clock className="size-4" />
                  <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">{issue.key}</span>
                  <span className="truncate text-foreground">{issue.title}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          {!deferred && projectKey && views && (
            <Command.Group
              heading={t('palette.navigate')}
              className="text-xs text-muted-foreground [&_[cmdk-group-items]]:mt-1"
            >
              {views.views.map((view) => (
                <Command.Item
                  key={view.id}
                  value={`nav-view-${view.id}`}
                  className={itemClass}
                  onSelect={() =>
                    run(
                      () =>
                        void navigate({
                          to: '/p/$key/v/$viewId',
                          params: { key: projectKey, viewId: view.id },
                        }),
                    )
                  }
                >
                  <FolderKanban className="size-4" />
                  <span className="truncate text-foreground">{view.name}</span>
                </Command.Item>
              ))}
              <Command.Item
                value="nav-pages"
                className={itemClass}
                onSelect={() =>
                  run(() => void navigate({ to: '/p/$key/pages', params: { key: projectKey } }))
                }
              >
                <FileText className="size-4" />
                <span className="text-foreground">{t('palette.pages')}</span>
              </Command.Item>
              <Command.Item
                value="nav-reports"
                className={itemClass}
                onSelect={() =>
                  run(() => void navigate({ to: '/p/$key/reports', params: { key: projectKey } }))
                }
              >
                <BarChart3 className="size-4" />
                <span className="text-foreground">{t('palette.reports')}</span>
              </Command.Item>
              <Command.Item
                value="nav-sprints"
                className={itemClass}
                onSelect={() =>
                  run(() => void navigate({ to: '/p/$key/sprints', params: { key: projectKey } }))
                }
              >
                <Flag className="size-4" />
                <span className="text-foreground">{t('palette.sprints')}</span>
              </Command.Item>
            </Command.Group>
          )}
          {deferred && (
            <Command.Group heading={t('search.title')} className="text-xs text-muted-foreground">
              <Command.Item
                value="open-search-page"
                className={itemClass}
                onSelect={() => run(() => void navigate({ to: '/search', search: { q: deferred } }))}
              >
                <Search className="size-4" />
                <span className="truncate text-foreground">
                  {t('search.title')}: {deferred}
                </span>
              </Command.Item>
            </Command.Group>
          )}
          {!deferred && (
            <Command.Group heading={t('palette.actions')} className="text-xs text-muted-foreground">
              <Command.Item
                value="create-issue"
                className={itemClass}
                onSelect={() => run(() => openCreate(projectKey))}
              >
                <Plus className="size-4" />
                <span className="text-foreground">{ti('new')}</span>
                <kbd className="ml-auto text-xs">C</kbd>
              </Command.Item>
              {projectKey && canWritePages && (
                <Command.Item
                  value="create-page"
                  className={itemClass}
                  onSelect={() => run(() => createPage.mutate({}))}
                >
                  <FileText className="size-4" />
                  <span className="text-foreground">{tpg('new')}</span>
                </Command.Item>
              )}
              <Command.Item
                value="my-tasks"
                className={itemClass}
                onSelect={() => run(() => void navigate({ to: '/' }))}
              >
                <ListTodo className="size-4" />
                <span className="text-foreground">{t('nav.myTasks')}</span>
              </Command.Item>
              <Command.Item
                value="notifications"
                className={itemClass}
                onSelect={() => run(() => void navigate({ to: '/notifications' }))}
              >
                <Bell className="size-4" />
                <span className="text-foreground">{t('notifications.title')}</span>
              </Command.Item>
              <Command.Item
                value="keyboard-shortcuts"
                className={itemClass}
                onSelect={() => run(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: '?' })))}
              >
                <Keyboard className="size-4" />
                <span className="text-foreground">{t('shortcuts.title')}</span>
                <kbd className="ml-auto text-xs">?</kbd>
              </Command.Item>
              <Command.Item
                value="toggle-theme"
                className={itemClass}
                onSelect={() => run(() => setTheme(theme === 'dark' ? 'light' : 'dark'))}
              >
                <Moon className="size-4" />
                <span className="text-foreground">{t('palette.toggleTheme')}</span>
              </Command.Item>
            </Command.Group>
          )}
        </Command.List>
      </Command>
    </Dialog>
  );
}
