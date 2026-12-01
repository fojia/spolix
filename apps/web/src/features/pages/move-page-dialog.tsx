import type { Page } from '@app/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileText, FolderInput } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/ui/dialog.tsx';
import { Input } from '@/components/ui/input.tsx';
import { api } from '@/lib/api.ts';

/** Ids of the page itself plus all of its descendants — invalid move targets. */
export function subtreeIds(pages: Page[], rootId: string): Set<string> {
  const children = new Map<string | null, Page[]>();
  for (const page of pages) {
    const list = children.get(page.parentId) ?? [];
    list.push(page);
    children.set(page.parentId, list);
  }
  const result = new Set<string>([rootId]);
  const queue = [rootId];
  while (queue.length)
    for (const child of children.get(queue.pop()!) ?? []) {
      result.add(child.id);
      queue.push(child.id);
    }
  return result;
}

export function descendantCount(pages: Page[], rootId: string): number {
  return subtreeIds(pages, rootId).size - 1;
}

/** Confirmation text for deleting a page (mentions its subpages when it has any). */
export function deleteConfirmMessage(t: TFunction, pages: Page[], page: Page): string {
  const count = descendantCount(pages, page.id);
  return count > 0
    ? t('tree.deleteSubtreeConfirm', { title: page.title, count })
    : t('tree.deleteConfirm', { title: page.title });
}

/** Searchable dialog for reparenting a page (append as the last child of the new parent). */
export function MovePageDialog({
  projectKey,
  page,
  pages,
  onClose,
}: {
  projectKey: string;
  page: Page;
  pages: Page[];
  onClose: () => void;
}) {
  const { t } = useTranslation('pages');
  const queryClient = useQueryClient();
  const [query, setQuery] = useState('');
  const excluded = useMemo(() => subtreeIds(pages, page.id), [pages, page.id]);
  const targets = pages.filter(
    (p) =>
      !excluded.has(p.id) &&
      p.id !== page.parentId &&
      p.title.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const move = useMutation({
    mutationFn: (parentId: string | null) =>
      api<Page>(`/pages/${page.id}`, { method: 'PATCH', body: { parentId } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['pages', projectKey] });
      onClose();
    },
  });

  const optionClass =
    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent disabled:opacity-50';
  return (
    <Dialog open onClose={onClose} title={t('moveDialog.title', { title: page.title })}>
      <Input
        autoFocus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('moveDialog.search')}
      />
      <div className="grid max-h-72 gap-0.5 overflow-y-auto">
        <button
          type="button"
          className={optionClass}
          disabled={move.isPending || page.parentId === null}
          onClick={() => move.mutate(null)}
        >
          <FolderInput className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate">{t('moveDialog.topLevel')}</span>
        </button>
        {targets.map((target) => (
          <button
            key={target.id}
            type="button"
            className={optionClass}
            disabled={move.isPending}
            onClick={() => move.mutate(target.id)}
          >
            {target.icon ? (
              <span className="shrink-0 text-sm leading-none">{target.icon}</span>
            ) : (
              <FileText className="size-4 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate">{target.title}</span>
          </button>
        ))}
        {targets.length === 0 && (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">{t('moveDialog.empty')}</p>
        )}
      </div>
    </Dialog>
  );
}
