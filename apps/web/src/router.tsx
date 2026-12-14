import { canWorkspace, filterConditionSchema, viewQuerySchema } from '@app/shared';
import type { QueryClient } from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  useNavigate,
} from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { IssueDetailsView } from './features/issues/issue-details.tsx';
import { MyTasksPage } from './features/issues/my-tasks.tsx';
import { NotificationsPage } from './features/notifications/notifications-page.tsx';
import { PageView } from './features/pages/page-view.tsx';
import { PagesIndex } from './features/pages/pages-index.tsx';
import { PagesLayout } from './features/pages/pages-layout.tsx';
import { ProjectLayout } from './features/projects/project-layout.tsx';
import { ProjectSettingsPage } from './features/projects/project-settings.tsx';
import { ProjectsPage } from './features/projects/projects-page.tsx';
import { ReportsPage } from './features/reports/reports-page.tsx';
import { SearchPage } from './features/search/search-page.tsx';
import { ClosedSprintsPage, SprintPage } from './features/sprints/sprint-pages.tsx';
import { ViewPage, type ViewSearch } from './features/views/view-page.tsx';
import { ApiError } from './lib/api.ts';
import { meQuery, pageQuery, pagesQuery, projectQuery, setupStatusQuery, viewsQuery } from './lib/queries.ts';
import { useErrorMessage } from './lib/use-error-message.ts';
import { AdminPage } from './routes/admin.tsx';
import { AppLayout } from './routes/app-layout.tsx';
import { InvitePage } from './routes/invite.tsx';
import { LoginPage } from './routes/login.tsx';
import { ForgotPasswordPage, ResetPasswordPage } from './routes/password-reset.tsx';
import { ProfilePage } from './routes/profile.tsx';
import { SetupPage } from './routes/setup.tsx';

type RouterContext = { queryClient: QueryClient };

function RouteError({ error }: { error: unknown }) {
  const errorMessage = useErrorMessage();
  return (
    <p className="p-6 text-sm text-muted-foreground">
      {errorMessage(error instanceof ApiError ? error : new ApiError('NOT_FOUND', 404))}
    </p>
  );
}

function NotFound() {
  const { t } = useTranslation('errors');
  return <p className="p-6 text-sm text-muted-foreground">{t('NOT_FOUND')}</p>;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: NotFound,
});

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.ensureQueryData(setupStatusQuery);
    if (!status.needsSetup) throw redirect({ to: '/' });
  },
  component: SetupPage,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: (search: Record<string, unknown>): { reset?: number } =>
    search.reset === 1 || search.reset === '1' ? { reset: 1 } : {},
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.ensureQueryData(setupStatusQuery);
    if (status.needsSetup) throw redirect({ to: '/setup' });
    if (await context.queryClient.ensureQueryData(meQuery)) throw redirect({ to: '/' });
  },
  component: LoginPage,
});

const forgotPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/forgot-password',
  component: ForgotPasswordPage,
});

const resetPasswordRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reset-password/$token',
  component: function ResetPassword() {
    const { token } = resetPasswordRoute.useParams();
    return <ResetPasswordPage token={token} />;
  },
});

const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite/$token',
  component: function Invite() {
    const { token } = inviteRoute.useParams();
    return <InvitePage token={token} />;
  },
});

const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: async ({ context }) => {
    const status = await context.queryClient.ensureQueryData(setupStatusQuery);
    if (status.needsSetup) throw redirect({ to: '/setup' });
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me) throw redirect({ to: '/login' });
    return { me };
  },
  component: AppLayout,
  errorComponent: RouteError,
});

const homeRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/',
  validateSearch: (search: Record<string, unknown>): { issue?: string } =>
    typeof search.issue === 'string' ? { issue: search.issue } : {},
  component: function Home() {
    const { issue } = homeRoute.useSearch();
    return <MyTasksPage issueKey={issue} />;
  },
});
const projectsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/projects',
  component: ProjectsPage,
});

const adminRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/admin',
  beforeLoad: ({ context }) => {
    if (!canWorkspace(context.me.user.workspaceRole, 'users.manage')) throw redirect({ to: '/' });
  },
  component: AdminPage,
});

const profileRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/profile',
  component: ProfilePage,
});

const notificationsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/notifications',
  component: NotificationsPage,
});

const searchRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/search',
  validateSearch: (search: Record<string, unknown>): { q?: string } =>
    typeof search.q === 'string' && search.q ? { q: search.q } : {},
  component: function Search() {
    const { q = '' } = searchRoute.useSearch();
    return <SearchPage key={q} q={q} />;
  },
});

const issueRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/issues/$issueKey',
  component: function IssuePage() {
    const { issueKey } = issueRoute.useParams();
    const navigate = useNavigate();
    return (
      <IssueDetailsView
        key={issueKey}
        issueKey={issueKey.toUpperCase()}
        onOpen={(key) => void navigate({ to: '/issues/$issueKey', params: { issueKey: key } })}
      />
    );
  },
  errorComponent: RouteError,
});

const projectRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/p/$key',
  validateSearch: (search: Record<string, unknown>): { issue?: string } =>
    typeof search.issue === 'string' ? { issue: search.issue } : {},
  loader: async ({ context, params }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(projectQuery(params.key)),
      context.queryClient.ensureQueryData(viewsQuery(params.key)),
    ]);
  },
  component: function Project() {
    const { key } = projectRoute.useParams();
    const { issue } = projectRoute.useSearch();
    return <ProjectLayout projectKey={key} issueKey={issue} />;
  },
  errorComponent: RouteError,
});

const projectIndexRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/',
  beforeLoad: async ({ context, params, search }) => {
    const { views } = await context.queryClient.ensureQueryData(viewsQuery(params.key));
    if (views[0])
      throw redirect({ to: '/p/$key/v/$viewId', params: { key: params.key, viewId: views[0].id }, search });
  },
});

// URL-carryable view overrides; invalid parts are dropped rather than throwing.
const viewRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/v/$viewId',
  validateSearch: (search: Record<string, unknown>): ViewSearch => {
    const out: ViewSearch = {};
    if (typeof search.q === 'string') out.q = search.q;
    if (typeof search.mine === 'boolean') out.mine = search.mine;
    if (Array.isArray(search.c)) {
      out.c = search.c.flatMap((c) => {
        const parsed = filterConditionSchema.safeParse(c);
        return parsed.success ? [parsed.data] : [];
      });
    }
    const g = viewQuerySchema.shape.groupBy.safeParse(search.g);
    if (g.success && g.data !== undefined) out.g = g.data;
    const s = viewQuerySchema.shape.sort.safeParse(search.s);
    if (s.success && s.data !== undefined) out.s = s.data;
    return out;
  },
  component: function View() {
    const { key, viewId } = viewRoute.useParams();
    const search = viewRoute.useSearch();
    return <ViewPage projectKey={key} viewId={viewId} search={search} />;
  },
});

const settingsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/settings',
  component: function Settings() {
    const { key } = settingsRoute.useParams();
    return <ProjectSettingsPage projectKey={key} />;
  },
});

const reportsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/reports',
  component: function Reports() {
    const { key } = reportsRoute.useParams();
    return <ReportsPage projectKey={key} />;
  },
});

const closedSprintsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/sprints',
  component: function ClosedSprints() {
    const { key } = closedSprintsRoute.useParams();
    return <ClosedSprintsPage projectKey={key} />;
  },
});

const sprintRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/sprints/$sprintId',
  component: function Sprint() {
    const { key, sprintId } = sprintRoute.useParams();
    return <SprintPage projectKey={key} sprintId={sprintId} />;
  },
});

const pagesRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/pages',
  component: function Pages() {
    const { key } = pagesRoute.useParams();
    return <PagesLayout projectKey={key} />;
  },
});

const pagesIndexRoute = createRoute({
  getParentRoute: () => pagesRoute,
  path: '/',
  beforeLoad: async ({ context, params }) => {
    const { pages } = await context.queryClient.ensureQueryData(pagesQuery(params.key));
    const first = pages.find((p) => !p.parentId) ?? pages[0];
    if (first)
      throw redirect({
        to: '/p/$key/pages/$pageId',
        params: { key: params.key, pageId: first.id },
      });
  },
  component: function PagesEmpty() {
    const { key } = pagesIndexRoute.useParams();
    return <PagesIndex projectKey={key} />;
  },
});

const pageRoute = createRoute({
  getParentRoute: () => pagesRoute,
  path: '/$pageId',
  validateSearch: (search: Record<string, unknown>): { new?: boolean } =>
    search.new === true || search.new === 'true' ? { new: true } : {},
  component: function Page() {
    const { key, pageId } = pageRoute.useParams();
    return <PageView key={pageId} projectKey={key} pageId={pageId} />;
  },
  errorComponent: RouteError,
});

/** Short link used inside documents (`/wiki/<pageId>`) — resolves and redirects to the page. */
const wikiRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/wiki/$pageId',
  loader: async ({ context, params }) => {
    const details = await context.queryClient.ensureQueryData(pageQuery(params.pageId));
    throw redirect({
      to: '/p/$key/pages/$pageId',
      params: { key: details.projectKey, pageId: params.pageId },
    });
  },
  component: () => null,
});

const routeTree = rootRoute.addChildren([
  setupRoute,
  loginRoute,
  forgotPasswordRoute,
  resetPasswordRoute,
  inviteRoute,
  appRoute.addChildren([
    homeRoute,
    projectsRoute,
    adminRoute,
    profileRoute,
    notificationsRoute,
    searchRoute,
    issueRoute,
    wikiRoute,
    projectRoute.addChildren([
      projectIndexRoute,
      viewRoute,
      settingsRoute,
      reportsRoute,
      closedSprintsRoute,
      sprintRoute,
      pagesRoute.addChildren([pagesIndexRoute, pageRoute]),
    ]),
  ]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: 'intent',
    defaultPreloadStaleTime: 0,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
