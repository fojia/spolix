import type {
  Activity,
  ApiToken,
  AttachmentList,
  AuthProviders,
  Burndown,
  Comment,
  CumulativeFlow,
  IssueDetails,
  Me,
  MyIssue,
  MyIssueScope,
  NotificationList,
  PageDetails,
  PageList,
  PageSummary,
  Project,
  ProjectDetails,
  SearchResult,
  SetupStatus,
  Sprint,
  SprintState,
  User,
  VelocityReport,
  View,
  ViewQuery,
  ViewResult,
  Webhook,
} from '@app/shared';
import { queryOptions } from '@tanstack/react-query';
import { api, ApiError } from './api.ts';

export const setupStatusQuery = queryOptions({
  queryKey: ['setup-status'],
  queryFn: () => api<SetupStatus>('/setup/status'),
  staleTime: Infinity,
});

export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: async (): Promise<Me | null> => {
    try {
      return await api<Me>('/auth/me');
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },
  staleTime: 5 * 60 * 1000,
});

export const usersQuery = queryOptions({
  queryKey: ['users'],
  queryFn: () => api<{ users: User[] }>('/users'),
});

export const projectsQuery = queryOptions({
  queryKey: ['projects'],
  queryFn: () => api<{ projects: Project[] }>('/projects'),
});

export const projectQuery = (key: string) =>
  queryOptions({
    queryKey: ['project', key],
    queryFn: () => api<ProjectDetails>(`/projects/${key}`),
  });

export const viewsQuery = (key: string) =>
  queryOptions({
    queryKey: ['views', key],
    queryFn: () => api<{ views: View[] }>(`/projects/${key}/views`),
  });

export function keepViewResultForSameGroupBy(query: ViewQuery) {
  return (
    previousData: ViewResult | undefined,
    previousQuery: { queryKey: readonly unknown[] } | undefined,
  ) => {
    const previousViewQuery = previousQuery?.queryKey[2] as ViewQuery | undefined;
    const sameGroupBy =
      JSON.stringify(previousViewQuery?.groupBy ?? null) === JSON.stringify(query.groupBy ?? null);
    return previousData && sameGroupBy ? previousData : undefined;
  };
}

export const viewResultQuery = (key: string, query: ViewQuery) =>
  queryOptions({
    queryKey: ['view-run', key, query],
    queryFn: () => api<ViewResult>(`/projects/${key}/views/run`, { method: 'POST', body: { query } }),
    placeholderData: keepViewResultForSameGroupBy(query),
  });

export const issueQuery = (issueKey: string) =>
  queryOptions({
    queryKey: ['issue', issueKey],
    queryFn: () => api<IssueDetails>(`/issues/${issueKey}`),
  });

export const commentsQuery = (issueKey: string) =>
  queryOptions({
    queryKey: ['comments', issueKey],
    queryFn: () => api<{ comments: Comment[] }>(`/issues/${issueKey}/comments`),
  });

export const activityQuery = (issueKey: string) =>
  queryOptions({
    queryKey: ['activity', issueKey],
    queryFn: () => api<{ activity: Activity[] }>(`/issues/${issueKey}/activity`),
  });

export const myIssuesQuery = (scope: MyIssueScope = 'assigned') =>
  queryOptions({
    queryKey: ['me-issues', scope],
    queryFn: () => api<{ issues: MyIssue[] }>(`/me/issues?scope=${scope}`),
  });

export const sprintsQuery = (key: string, state?: SprintState) =>
  queryOptions({
    queryKey: ['sprints', key, state ?? 'all'],
    queryFn: () => api<{ sprints: Sprint[] }>(`/projects/${key}/sprints${state ? `?state=${state}` : ''}`),
  });

export const burndownQuery = (key: string, sprintId: string) =>
  queryOptions({
    queryKey: ['burndown', key, sprintId],
    queryFn: () => api<Burndown>(`/projects/${key}/sprints/${sprintId}/burndown`),
  });

export const notificationsQuery = queryOptions({
  queryKey: ['notifications'],
  queryFn: () => api<NotificationList>('/notifications'),
  staleTime: 30_000,
});

export const attachmentsQuery = (issueKey: string) =>
  queryOptions({
    queryKey: ['attachments', issueKey],
    queryFn: () => api<AttachmentList>(`/issues/${issueKey}/attachments`),
  });

export const pagesQuery = (key: string) =>
  queryOptions({
    queryKey: ['pages', key],
    queryFn: () => api<PageList>(`/projects/${key}/pages`),
  });

export const pageSummaryQuery = (pageId: string) =>
  queryOptions({
    queryKey: ['page-summary', pageId],
    queryFn: () => api<PageSummary>(`/pages/${pageId}/summary`),
  });

export const pageQuery = (pageId: string) =>
  queryOptions({
    queryKey: ['page', pageId],
    queryFn: () => api<PageDetails>(`/pages/${pageId}`),
  });

export const searchQuery = (q: string) =>
  queryOptions({
    queryKey: ['search-page', q],
    queryFn: () => api<SearchResult>(`/search?q=${encodeURIComponent(q)}`),
    enabled: q.trim().length > 0,
  });

export const velocityQuery = (key: string) =>
  queryOptions({
    queryKey: ['velocity', key],
    queryFn: () => api<VelocityReport>(`/projects/${key}/reports/velocity`),
  });

export const flowQuery = (key: string, days = 30) =>
  queryOptions({
    queryKey: ['cumulative-flow', key, days],
    queryFn: () => api<CumulativeFlow>(`/projects/${key}/reports/cumulative-flow?days=${days}`),
  });

export const tokensQuery = queryOptions({
  queryKey: ['api-tokens'],
  queryFn: () => api<{ tokens: ApiToken[] }>('/auth/tokens'),
});

export const webhooksQuery = (key: string) =>
  queryOptions({
    queryKey: ['webhooks', key],
    queryFn: () => api<{ webhooks: Webhook[] }>(`/projects/${key}/webhooks`),
  });

export const authProvidersQuery = queryOptions({
  queryKey: ['auth-providers'],
  queryFn: () => api<AuthProviders>('/auth/providers'),
  staleTime: Infinity,
});
