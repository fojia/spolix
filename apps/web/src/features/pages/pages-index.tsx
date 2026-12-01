import { useSuspenseQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button.tsx';
import { pagesQuery } from '@/lib/queries.ts';
import { useProject } from '../projects/use-project.ts';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { useCreatePage } from './use-create-page.ts';

/** Shown at /p/$key/pages when the project has no pages (otherwise redirects to the first one). */
export function PagesIndex({ projectKey }: { projectKey: string }) {
  const { t } = useTranslation('pages');
  const project = useProject(projectKey);
  useSuspenseQuery(pagesQuery(projectKey));
  useDocumentTitle(t('title'), project.project.name);
  const createPage = useCreatePage(projectKey);
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed py-16 text-center">
      <p className="text-sm text-muted-foreground">{t('empty')}</p>
      {project.canWrite && (
        <Button size="sm" onClick={() => createPage.mutate({})} disabled={createPage.isPending}>
          {t('new')}
        </Button>
      )}
    </div>
  );
}
