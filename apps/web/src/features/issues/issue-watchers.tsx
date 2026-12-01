import type { IssueDetails } from '@app/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/components/avatar.tsx';
import { Button } from '@/components/ui/button.tsx';
import { api } from '@/lib/api.ts';
import { issueQuery } from '@/lib/queries.ts';
import type { ProjectContext } from '../projects/use-project.ts';

const MAX_AVATARS = 6;

function useWatchToggle(issueKey: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (watched: boolean) => api(`/issues/${issueKey}/watch`, { method: 'PUT', body: { watched } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: issueQuery(issueKey).queryKey }),
  });
}

/** Toolbar watch toggle with the watcher count. */
export function WatchButton({ details }: { details: IssueDetails }) {
  const { t } = useTranslation('issues');
  const { issue, watchers, watchedByMe } = details;
  const toggle = useWatchToggle(issue.key);
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-8 gap-1 px-2 text-muted-foreground"
      aria-pressed={watchedByMe}
      title={watchedByMe ? t('watchers.unwatch') : t('watchers.watch')}
      disabled={toggle.isPending}
      onClick={() => toggle.mutate(!watchedByMe)}
    >
      {watchedByMe ? <Eye className="size-4 text-foreground" /> : <EyeOff className="size-4" />}
      <span className="text-xs tabular-nums">{watchers.length}</span>
    </Button>
  );
}

export function IssueWatchers({ details, project }: { details: IssueDetails; project: ProjectContext }) {
  const { t } = useTranslation('issues');
  const { issue, watchers, watchedByMe } = details;
  const people = watchers
    .map((id) => project.personById.get(id))
    .filter((p): p is NonNullable<typeof p> => Boolean(p));
  const toggle = useWatchToggle(issue.key);

  return (
    <div className="grid grid-cols-[7rem_1fr] items-center gap-2 text-sm">
      <span className="text-muted-foreground">{t('watchers.title')}</span>
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex -space-x-1.5">
          {people.slice(0, MAX_AVATARS).map((p) => (
            <Avatar key={p.id} id={p.id} name={p.name} className="ring-2 ring-card" />
          ))}
          {people.length > MAX_AVATARS && (
            <span className="flex size-6 items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground ring-2 ring-card">
              +{people.length - MAX_AVATARS}
            </span>
          )}
        </div>
        <button
          type="button"
          className="ml-auto flex items-center gap-1 rounded-md border px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          title={watchedByMe ? t('watchers.unwatch') : t('watchers.watch')}
          onClick={() => toggle.mutate(!watchedByMe)}
        >
          {watchedByMe ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
          {watchedByMe ? t('watchers.watching') : t('watchers.watch')}
        </button>
      </div>
    </div>
  );
}
