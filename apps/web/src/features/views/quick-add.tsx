import type { CreateIssueInput, Issue } from '@app/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input.tsx';
import { api } from '@/lib/api.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';

/** Inline "add issue" input at the end of a group; new issues get the group's field values. */
export function QuickAdd({
  projectKey,
  defaults,
}: {
  projectKey: string;
  defaults: Partial<CreateIssueInput>;
}) {
  const { t } = useTranslation('issues');
  const errorMessage = useErrorMessage();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const create = useMutation({
    mutationFn: (input: CreateIssueInput) =>
      api<Issue>(`/projects/${projectKey}/issues`, { method: 'POST', body: input }),
    onSuccess: () => {
      setTitle('');
      void queryClient.invalidateQueries({ queryKey: ['view-run', projectKey] });
    },
  });

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-muted-foreground hover:bg-accent/50 hover:text-foreground"
      >
        <Plus className="size-4" />
        {t('quickAdd')}
      </button>
    );
  }
  return (
    <form
      className="grid gap-1 p-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (title.trim()) create.mutate({ ...defaults, title: title.trim() });
      }}
    >
      <Input
        autoFocus
        placeholder={t('titlePlaceholder')}
        value={title}
        maxLength={500}
        disabled={create.isPending}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => !title && setOpen(false)}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
      />
      {create.error && <p className="text-xs text-destructive">{errorMessage(create.error)}</p>}
    </form>
  );
}
