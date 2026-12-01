import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { FileText, FolderKanban, Search as SearchIcon } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { Input } from '@/components/ui/input.tsx';
import { searchQuery } from '@/lib/queries.ts';

export function SearchPage({ q }: { q: string }) {
  const { t } = useTranslation('common');
  useDocumentTitle(t('search.title'));
  const navigate = useNavigate();
  const [input, setInput] = useState(q);
  const deferred = useDeferredValue(input.trim());
  const { data: results, isFetching } = useQuery(searchQuery(deferred));

  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <h1 className="text-xl font-semibold">{t('search.title')}</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void navigate({ to: '/search', search: { q: input.trim() || undefined } });
        }}
      >
        <Input
          autoFocus
          value={input}
          maxLength={200}
          placeholder={t('search.placeholder')}
          onChange={(e) => setInput(e.target.value)}
          className="h-11"
        />
      </form>
      {!deferred ? (
        <p className="text-sm text-muted-foreground">{t('search.prompt')}</p>
      ) : isFetching && !results ? (
        <p className="text-sm text-muted-foreground">…</p>
      ) : results &&
        (results.issues.length > 0 || results.projects.length > 0 || results.pages.length > 0) ? (
        <div className="grid gap-4">
          {results.issues.length > 0 && (
            <section className="grid gap-1">
              <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {t('search.issues')}
              </h2>
              <ul className="overflow-hidden rounded-md border">
                {results.issues.map((issue) => (
                  <li key={issue.id}>
                    <Link
                      to="/issues/$issueKey"
                      params={{ issueKey: issue.key }}
                      className="flex items-center gap-3 border-b px-3 py-2 text-sm last:border-b-0 hover:bg-accent/50"
                    >
                      <span className="w-20 shrink-0 font-mono text-xs text-muted-foreground">
                        {issue.key}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{issue.title}</span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">
                        {issue.projectKey}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {results.pages.length > 0 && (
            <section className="grid gap-1">
              <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {t('search.pages')}
              </h2>
              <ul className="overflow-hidden rounded-md border">
                {results.pages.map((page) => (
                  <li key={page.id}>
                    <Link
                      to="/p/$key/pages/$pageId"
                      params={{ key: page.projectKey, pageId: page.id }}
                      className="flex items-center gap-3 border-b px-3 py-2 text-sm last:border-b-0 hover:bg-accent/50"
                    >
                      <FileText className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{page.title}</span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">
                        {page.projectKey}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {results.projects.length > 0 && (
            <section className="grid gap-1">
              <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {t('search.projects')}
              </h2>
              <ul className="overflow-hidden rounded-md border">
                {results.projects.map((project) => (
                  <li key={project.id}>
                    <Link
                      to="/p/$key"
                      params={{ key: project.key }}
                      className="flex items-center gap-3 border-b px-3 py-2 text-sm last:border-b-0 hover:bg-accent/50"
                    >
                      <FolderKanban className="size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate">{project.name}</span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">{project.key}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <SearchIcon className="size-4" />
          {t('search.empty')}
        </p>
      )}
    </div>
  );
}
