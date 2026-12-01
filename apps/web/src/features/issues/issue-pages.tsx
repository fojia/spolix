import type { IssueDetails, Page } from '@app/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { FileText, Plus, X } from 'lucide-react';
import { useDeferredValue, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormError } from '@/components/form.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { api } from '@/lib/api.ts';
import { searchQuery } from '@/lib/queries.ts';
import { cn } from '@/lib/utils.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import type { ProjectContext } from '../projects/use-project.ts';
import { useInvalidateIssue } from './use-issue-actions.ts';

const SOURCE_LABEL = {
  linked: 'pages.linked',
  mentioned: 'pages.mentionedHere',
  mentions: 'pages.mentionsThis',
} as const;

/** Pages linked to or mentioning this issue. */
export function IssuePages({ details, project }: { details: IssueDetails; project: ProjectContext }) {
  const { t } = useTranslation('issues');
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const invalidate = useInvalidateIssue();
  const { issue, pages } = details;
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(-1);
  const deferred = useDeferredValue(query);
  const listboxId = useId();
  const search = useQuery(searchQuery(deferred));
  const refresh = () => invalidate(project.project.key, issue.key);

  const link = useMutation({
    mutationFn: (pageId: string) => api(`/issues/${issue.key}/pages`, { method: 'POST', body: { pageId } }),
    onSuccess: () => {
      setAdding(false);
      setQuery('');
      refresh();
    },
  });
  const unlink = useMutation({
    mutationFn: (pageId: string) => api(`/issues/${issue.key}/pages/${pageId}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  const createPage = useMutation({
    mutationFn: async () => {
      const page = await api<Page>(`/projects/${project.project.key}/pages`, {
        method: 'POST',
        body: {
          title: issue.title,
          content: {
            type: 'doc',
            content: [{ type: 'taskRef', attrs: { issueKey: issue.key } }],
          },
        },
      });
      await api(`/issues/${issue.key}/pages`, { method: 'POST', body: { pageId: page.id } });
      return page;
    },
    onSuccess: (page) => {
      refresh();
      void navigate({ to: '/wiki/$pageId', params: { pageId: page.id } });
    },
  });

  const linkedIds = new Set(pages.filter((p) => p.sources.includes('linked')).map((p) => p.pageId));
  const candidates = (search.data?.pages ?? []).filter((p) => !linkedIds.has(p.id));
  const open = adding && query.trim().length > 0;

  if (pages.length === 0 && !project.canWrite) return null;
  return (
    <section className="grid gap-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">{t('pages.title')}</h3>
        {project.canWrite && (
          <div className="flex items-center gap-1">
            {!adding && (
              <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>
                <Plus className="size-4" />
                {t('pages.link')}
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              disabled={createPage.isPending}
              onClick={() => createPage.mutate()}
            >
              <FileText className="size-4" />
              {t('pages.newPage')}
            </Button>
          </div>
        )}
      </div>
      {pages.length === 0 && <p className="text-sm text-muted-foreground">{t('pages.empty')}</p>}
      {pages.map((page) => (
        <div key={page.pageId} className="flex items-center gap-2 text-sm">
          <Link
            to="/wiki/$pageId"
            params={{ pageId: page.pageId }}
            className="flex min-w-0 flex-1 items-center gap-2 hover:underline"
          >
            {page.icon ? (
              <span aria-hidden>{page.icon}</span>
            ) : (
              <FileText className="size-4 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 truncate">{page.title}</span>
            {page.projectKey !== project.project.key && (
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{page.projectKey}</span>
            )}
            {page.sources.map((source) => (
              <span key={source} className="shrink-0 text-xs text-muted-foreground">
                {t(SOURCE_LABEL[source])}
              </span>
            ))}
          </Link>
          {project.canWrite && page.sources.includes('linked') && (
            <button
              type="button"
              title={t('pages.unlink')}
              aria-label={t('pages.unlink')}
              className="text-muted-foreground hover:text-foreground"
              onClick={() => unlink.mutate(page.pageId)}
            >
              <X className="size-4" />
            </button>
          )}
        </div>
      ))}
      {adding && (
        <div className="relative">
          <Input
            autoFocus
            className="h-8"
            role="combobox"
            aria-expanded={open}
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-activedescendant={highlight >= 0 ? `${listboxId}-${highlight}` : undefined}
            placeholder={t('pages.searchPlaceholder')}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlight(-1);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setAdding(false);
                setQuery('');
                return;
              }
              if (!open || !candidates.length) return;
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                const delta = e.key === 'ArrowDown' ? 1 : -1;
                setHighlight((h) => (h + delta + candidates.length) % candidates.length);
              } else if (e.key === 'Enter' && highlight >= 0) {
                e.preventDefault();
                link.mutate(candidates[highlight]!.id);
              }
            }}
            onBlur={() => setAdding(false)}
          />
          {open && (
            <div
              id={listboxId}
              role="listbox"
              className="absolute left-0 top-full z-20 mt-1 grid w-full gap-0.5 rounded-md border bg-card p-1 shadow-pop"
            >
              {candidates.length === 0 ? (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">{t('pages.noResults')}</p>
              ) : (
                candidates.map((page, index) => (
                  <button
                    key={page.id}
                    id={`${listboxId}-${index}`}
                    type="button"
                    role="option"
                    aria-selected={index === highlight}
                    className={cn(
                      'flex items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent',
                      index === highlight && 'bg-accent',
                    )}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => link.mutate(page.id)}
                  >
                    {page.icon ? (
                      <span aria-hidden>{page.icon}</span>
                    ) : (
                      <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{page.title}</span>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {page.projectKey}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}
      <FormError>{errorMessage(link.error ?? unlink.error ?? createPage.error)}</FormError>
    </section>
  );
}
