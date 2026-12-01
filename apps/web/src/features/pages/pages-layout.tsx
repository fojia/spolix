import { useSuspenseQuery } from '@tanstack/react-query';
import { Outlet, useParams } from '@tanstack/react-router';
import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { pagesQuery } from '@/lib/queries.ts';
import { cn } from '@/lib/utils.ts';
import { PageTree } from './page-tree.tsx';

/** Wiki section: page tree on the left, page content on the right. */
export function PagesLayout({ projectKey }: { projectKey: string }) {
  const { t } = useTranslation('pages');
  const { data } = useSuspenseQuery(pagesQuery(projectKey));
  const { pageId } = useParams({ strict: false }) as { pageId?: string };
  // On mobile the tree collapses behind a toggle — collapsed by default while a page is open.
  const [open, setOpen] = useState(!pageId);
  return (
    <div className="grid gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
      <aside className="lg:sticky lg:top-4 lg:self-start">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="mb-2 flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-xs font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground lg:hidden"
        >
          <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
          {t('title')} ({data.pages.length})
        </button>
        <div className={cn(!open && 'hidden', 'lg:block')}>
          <PageTree projectKey={projectKey} />
        </div>
      </aside>
      <div className="min-w-0">
        <Outlet />
      </div>
    </div>
  );
}
