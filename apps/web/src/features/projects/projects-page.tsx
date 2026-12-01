import { canWorkspace } from '@app/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { Button } from '@/components/ui/button.tsx';
import { Card } from '@/components/ui/card.tsx';
import { meQuery, projectsQuery } from '@/lib/queries.ts';
import { CreateProjectDialog } from './create-project-dialog.tsx';

export function ProjectsPage() {
  const { t } = useTranslation('projects');
  useDocumentTitle(t('title'));
  const { data } = useQuery(projectsQuery);
  const { data: me } = useQuery(meQuery);
  const [creating, setCreating] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const projects = (data?.projects ?? []).filter((p) => showArchived || !p.archivedAt);

  return (
    <div className="grid gap-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            {t('showArchived')}
          </label>
          {me && canWorkspace(me.user.workspaceRole, 'projects.create') && (
            <Button onClick={() => setCreating(true)}>
              <Plus className="size-4" />
              {t('new')}
            </Button>
          )}
        </div>
      </div>
      {data && projects.length === 0 && <p className="text-muted-foreground">{t('empty')}</p>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {projects.map((project) => (
          <Link key={project.id} to="/p/$key" params={{ key: project.key }}>
            <Card className="grid gap-1 p-4 transition-colors hover:bg-accent">
              <div className="flex items-center gap-2">
                <span className="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-xs font-semibold text-primary">
                  {project.key}
                </span>
                <span className="font-medium">{project.name}</span>
                {project.archivedAt && (
                  <span className="text-xs text-muted-foreground">· {t('archived')}</span>
                )}
              </div>
              {project.description && (
                <p className="line-clamp-2 text-sm text-muted-foreground">{project.description}</p>
              )}
            </Card>
          </Link>
        ))}
      </div>
      <CreateProjectDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}
