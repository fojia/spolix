import { APP_NAME, canWorkspace } from '@app/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams } from '@tanstack/react-router';
import { LogOut, Menu as MenuIcon, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Brand } from '@/components/brand.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Menu, MenuItem } from '@/components/ui/menu.tsx';
import { CreateIssueProvider } from '@/features/issues/create-issue.tsx';
import { NotificationsBell } from '@/features/notifications/notifications-bell.tsx';
import { CommandPalette } from '@/features/palette/command-palette.tsx';
import { ShortcutsDialog } from '@/features/palette/shortcuts-dialog.tsx';
import { api } from '@/lib/api.ts';
import { useHotkey } from '@/lib/hotkeys.ts';
import { setLocale } from '@/lib/i18n.ts';
import { meQuery } from '@/lib/queries.ts';
import { clearRecent } from '@/lib/recent-issues.ts';
import { realtime } from '@/lib/realtime.ts';

const navLinkClass =
  'relative rounded-md px-3 py-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground data-[status=active]:font-medium data-[status=active]:text-foreground after:absolute after:inset-x-3 after:-bottom-[13px] after:h-0.5 after:rounded-full after:bg-transparent after:transition-colors data-[status=active]:after:bg-primary';

export function AppLayout() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: me } = useQuery(meQuery);
  const { key: projectKey } = useParams({ strict: false }) as { key?: string };
  const locale = me?.user.locale;
  const [shortcuts, setShortcuts] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  useHotkey('?', () => setShortcuts(true));

  useEffect(() => {
    if (locale) setLocale(locale);
  }, [locale]);
  useEffect(() => realtime.connect(), []);

  if (!me) return null;

  const logout = async () => {
    await api('/auth/logout', { method: 'POST' });
    realtime.disconnect();
    clearRecent(me.user.id);
    queryClient.clear();
    queryClient.setQueryData(meQuery.queryKey, null);
    void navigate({ to: '/login' });
  };

  return (
    <CreateIssueProvider>
      <div className="flex min-h-svh flex-col overflow-x-hidden">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-4 border-b bg-background/85 px-4 backdrop-blur">
          <Link to="/" aria-label={APP_NAME} className="flex items-center gap-2">
            <Brand markClassName="size-6" />
          </Link>
          <span className="hidden items-center gap-2 sm:flex">
            <span className="text-muted-foreground/60" aria-hidden="true">
              /
            </span>
            <span className="max-w-40 truncate text-muted-foreground" title={me.workspace.name}>
              {me.workspace.name}
            </span>
          </span>
          <nav className="hidden gap-1 md:flex">
            <Link to="/" className={navLinkClass} activeOptions={{ exact: true }}>
              {t('nav.myTasks')}
            </Link>
            <Link to="/projects" className={navLinkClass}>
              {t('nav.projects')}
            </Link>
            {canWorkspace(me.user.workspaceRole, 'users.manage') && (
              <Link to="/admin" className={navLinkClass}>
                {t('nav.admin')}
              </Link>
            )}
          </nav>
          <div className="ml-auto flex items-center gap-2">
            <NotificationsBell />
            <Button
              variant="outline"
              size="sm"
              className="hidden text-muted-foreground md:inline-flex"
              onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))}
            >
              <Search className="size-4" />
              {t('palette.hint')}
              <kbd className="rounded border px-1 text-[10px]">Ctrl K</kbd>
            </Button>
            <Button
              variant="outline"
              size="icon"
              className="size-9 md:hidden"
              aria-label={t('palette.title')}
              onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))}
            >
              <Search className="size-4" />
            </Button>
            <Link to="/profile" className={`${navLinkClass} hidden md:inline`}>
              {me.user.name}
            </Link>
            <Button
              variant="ghost"
              size="icon"
              className="hidden md:inline-flex"
              onClick={logout}
              title={t('actions.logout')}
            >
              <LogOut className="size-4" />
            </Button>
            <Menu
              open={menuOpen}
              onOpenChange={setMenuOpen}
              label={t('nav.menu')}
              align="end"
              display={<MenuIcon className="size-5" />}
              triggerClassName="inline-flex size-9 items-center justify-center rounded-md hover:bg-accent md:hidden"
              panelClassName="grid w-56 gap-1 rounded-md border bg-popover p-2 text-popover-foreground shadow-lg"
            >
              <MenuItem
                className="rounded px-3 py-2 text-left text-sm hover:bg-accent"
                onClick={() => void navigate({ to: '/' })}
              >
                {t('nav.myTasks')}
              </MenuItem>
              <MenuItem
                className="rounded px-3 py-2 text-left text-sm hover:bg-accent"
                onClick={() => void navigate({ to: '/projects' })}
              >
                {t('nav.projects')}
              </MenuItem>
              {canWorkspace(me.user.workspaceRole, 'users.manage') && (
                <MenuItem
                  className="rounded px-3 py-2 text-left text-sm hover:bg-accent"
                  onClick={() => void navigate({ to: '/admin' })}
                >
                  {t('nav.admin')}
                </MenuItem>
              )}
              <MenuItem
                className="rounded px-3 py-2 text-left text-sm hover:bg-accent"
                onClick={() => void navigate({ to: '/profile' })}
              >
                {t('nav.profile')}
              </MenuItem>
              <MenuItem
                className="rounded px-3 py-2 text-left text-sm hover:bg-accent"
                onClick={() => void logout()}
              >
                {t('actions.logout')}
              </MenuItem>
            </Menu>
          </div>
        </header>
        <main className="mx-auto w-full min-w-0 max-w-7xl flex-1 p-3 sm:p-4 lg:p-6">
          <Outlet />
        </main>
        <CommandPalette projectKey={projectKey} />
        <ShortcutsDialog open={shortcuts} onClose={() => setShortcuts(false)} />
      </div>
    </CreateIssueProvider>
  );
}
