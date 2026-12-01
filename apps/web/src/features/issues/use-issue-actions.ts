import type { CreateIssueInput, Issue, UpdateIssueInput } from '@app/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api.ts';

export function useInvalidateIssue() {
  const queryClient = useQueryClient();
  return (projectKey: string, issueKey?: string) => {
    void queryClient.invalidateQueries({ queryKey: ['view-run', projectKey] });
    void queryClient.invalidateQueries({ queryKey: ['me-issues'] });
    void queryClient.invalidateQueries({ queryKey: ['burndown', projectKey] });
    if (issueKey) {
      void queryClient.invalidateQueries({ queryKey: ['issue', issueKey] });
      void queryClient.invalidateQueries({ queryKey: ['activity', issueKey] });
    }
  };
}

export function useUpdateIssue(projectKey: string, issueKey: string) {
  const invalidate = useInvalidateIssue();
  return useMutation({
    mutationFn: (patch: UpdateIssueInput) =>
      api<Issue>(`/issues/${issueKey}`, { method: 'PATCH', body: patch }),
    onSettled: () => invalidate(projectKey, issueKey),
  });
}

export function useCreateIssue(projectKey: string, parentKey?: string) {
  const invalidate = useInvalidateIssue();
  return useMutation({
    mutationFn: (input: CreateIssueInput) =>
      api<Issue>(`/projects/${projectKey}/issues`, { method: 'POST', body: input }),
    onSuccess: () => invalidate(projectKey, parentKey),
  });
}
