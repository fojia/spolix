import type { Page } from '@app/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { api } from '@/lib/api.ts';
import type { PageTemplate } from './templates.ts';

/** Fast page creation: POSTs and navigates to the new page in rename mode. */
export function useCreatePage(projectKey: string) {
  const { t } = useTranslation('pages');
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (input: { parentId?: string | null; template?: PageTemplate } = {}) =>
      api<Page>(`/projects/${projectKey}/pages`, {
        method: 'POST',
        body: {
          title: input.template?.name ?? t('page.untitled'),
          parentId: input.parentId ?? null,
          icon: input.template?.icon ?? null,
          ...(input.template ? { content: input.template.content } : {}),
        },
      }),
    onSuccess: async (page) => {
      await queryClient.invalidateQueries({ queryKey: ['pages', projectKey] });
      void navigate({
        to: '/p/$key/pages/$pageId',
        params: { key: projectKey, pageId: page.id },
        search: { new: true },
      });
    },
  });
}
