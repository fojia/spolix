import type { Page } from '@app/shared';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import {
  ArrowDown,
  FileUp,
  ArrowUp,
  FileText,
  FolderInput,
  Link2,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '@/components/empty-state.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Menu, MenuItem } from '@/components/ui/menu.tsx';
import { api } from '@/lib/api.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import { extractTitle, parseMarkdown } from '../editor/markdown.ts';
import { pagesQuery } from '@/lib/queries.ts';
import { cn } from '@/lib/utils.ts';
import { useProject } from '../projects/use-project.ts';
import { deleteConfirmMessage, MovePageDialog, subtreeIds } from './move-page-dialog.tsx';
import { pageTemplates } from './templates.ts';
import { useCreatePage } from './use-create-page.ts';

const storageKey = (projectKey: string) => `spolix-page-tree:${projectKey}`;

function readCollapsed(projectKey: string): Set<string> {
  try {
    const list = JSON.parse(localStorage.getItem(storageKey(projectKey)) ?? '[]');
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
}

const rowMenuItemClass =
  'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent disabled:opacity-40 disabled:hover:bg-transparent';

/** Hierarchical page tree shown next to the wiki content. */
export function PageTree({ projectKey }: { projectKey: string }) {
  const { t } = useTranslation('pages');
  const project = useProject(projectKey);
  const params = useParams({ strict: false }) as { pageId?: string };
  const currentPageId = params.pageId;
  const { data } = useSuspenseQuery(pagesQuery(projectKey));
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const createPage = useCreatePage(projectKey);
  const templates = pageTemplates(t);
  const [createMenu, setCreateMenu] = useState(false);
  const [moveDialog, setMoveDialog] = useState<Page | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(() => readCollapsed(projectKey));
  const fileInput = useRef<HTMLInputElement>(null);
  const errorMessage = useErrorMessage();
  const [importing, setImporting] = useState<{ total: number; done: number } | null>(null);
  const [importErrors, setImportErrors] = useState<string[]>([]);

  const importFiles = async (files: File[]) => {
    setImportErrors([]);
    setImporting({ total: files.length, done: 0 });
    const errors: string[] = [];
    for (const file of files) {
      try {
        if (file.size > 2 * 1024 * 1024) {
          errors.push(`${file.name}: ${t('import.tooLarge')}`);
          setImporting({ total: files.length, done: files.indexOf(file) + 1 });
          continue;
        }
        const markdown = await file.text();
        const { title, content } = extractTitle(parseMarkdown(markdown));
        await api(`/projects/${projectKey}/pages`, {
          method: 'POST',
          body: {
            title: title ?? file.name.replace(/\.(md|markdown)$/i, ''),
            parentId: null,
            content,
          },
        });
      } catch (error) {
        errors.push(`${file.name}: ${errorMessage(error)}`);
      }
      setImporting({ total: files.length, done: files.indexOf(file) + 1 });
    }
    setImporting(null);
    setImportErrors(errors);
    await queryClient.invalidateQueries({ queryKey: ['pages', projectKey] });
  };

  const childrenOf = useMemo(() => {
    const map = new Map<string | null, Page[]>();
    for (const page of data.pages) {
      const list = map.get(page.parentId) ?? [];
      list.push(page);
      map.set(page.parentId, list);
    }
    return map;
  }, [data.pages]);
  const byParent = (parentId: string | null) => childrenOf.get(parentId) ?? [];
  const byId = useMemo(() => new Map(data.pages.map((p) => [p.id, p])), [data.pages]);

  // Ancestors of the active page always stay expanded.
  const forcedOpen = useMemo(() => {
    const set = new Set<string>();
    let cursor = currentPageId ? (byId.get(currentPageId)?.parentId ?? null) : null;
    while (cursor) {
      set.add(cursor);
      cursor = byId.get(cursor)?.parentId ?? null;
    }
    return set;
  }, [currentPageId, byId]);
  const isCollapsed = (id: string) => collapsed.has(id) && !forcedOpen.has(id);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['pages', projectKey] });
  const remove = useMutation({
    mutationFn: (page: Page) => api(`/pages/${page.id}`, { method: 'DELETE' }),
    onSuccess: async (_data, page) => {
      await refresh();
      if (currentPageId && subtreeIds(data.pages, page.id).has(currentPageId)) {
        void navigate({ to: '/p/$key/pages', params: { key: projectKey } });
      }
    },
  });
  const move = useMutation({
    mutationFn: (input: { id: string; position: number }) =>
      api<Page>(`/pages/${input.id}`, { method: 'PATCH', body: { position: input.position } }),
    onSuccess: refresh,
  });

  const persistCollapsed = (next: Set<string>) => {
    setCollapsed(next);
    try {
      localStorage.setItem(storageKey(projectKey), JSON.stringify([...next]));
    } catch {
      // storage unavailable
    }
  };
  const toggle = (id: string) =>
    persistCollapsed(
      (() => {
        const next = new Set(collapsed);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      })(),
    );

  const confirmDelete = (page: Page) => {
    if (confirm(deleteConfirmMessage(t, data.pages, page))) remove.mutate(page);
  };

  // With a filter, show matching pages plus their ancestors.
  const visible = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return null;
    const set = new Set<string>();
    for (const page of data.pages)
      if (page.title.toLowerCase().includes(query)) {
        set.add(page.id);
        let cursor = page.parentId;
        while (cursor) {
          set.add(cursor);
          cursor = byId.get(cursor)?.parentId ?? null;
        }
      }
    return set;
  }, [filter, data.pages, byId]);

  const renderLevel = (parentId: string | null, depth: number): React.ReactNode[] =>
    byParent(parentId).flatMap((page, index, siblings) => {
      if (visible && !visible.has(page.id)) return [];
      const collapsedNow = !visible && isCollapsed(page.id);
      return [
        <PageRow
          key={page.id}
          projectKey={projectKey}
          page={page}
          depth={depth}
          childCount={byParent(page.id).length}
          isCollapsed={collapsedNow}
          isActive={page.id === currentPageId}
          canWrite={project.canWrite}
          isRenaming={renamingId === page.id}
          canMoveUp={index > 0}
          canMoveDown={index < siblings.length - 1}
          onToggle={() => toggle(page.id)}
          onAddSubpage={() => createPage.mutate({ parentId: page.id })}
          onRename={() => setRenamingId(page.id)}
          onRenameDone={() => setRenamingId(null)}
          onMoveUp={() => move.mutate({ id: page.id, position: index - 1 })}
          onMoveDown={() => move.mutate({ id: page.id, position: index + 1 })}
          onMoveTo={() => setMoveDialog(page)}
          onCopyLink={() =>
            void navigator.clipboard.writeText(new URL(`/wiki/${page.id}`, location.origin).toString())
          }
          onDelete={() => confirmDelete(page)}
        />,
        ...(collapsedNow ? [] : renderLevel(page.id, depth + 1)),
      ];
    });

  return (
    <div className="grid content-start gap-2">
      <div className="flex items-center justify-between px-1">
        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {t('title')}
        </span>
        {project.canWrite && (
          <Menu
            open={createMenu}
            onOpenChange={setCreateMenu}
            label={t('new')}
            display={<Plus className="size-3.5" />}
            triggerClassName="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            panelClassName="grid min-w-44 gap-0.5 rounded-md border bg-popover p-1 shadow-md"
          >
            <MenuItem className={rowMenuItemClass} onClick={() => createPage.mutate({})}>
              <FileText className="size-4 shrink-0 text-muted-foreground" />
              {t('tree.blank')}
            </MenuItem>
            <MenuItem className={rowMenuItemClass} onClick={() => fileInput.current?.click()}>
              <FileUp className="size-4 shrink-0 text-muted-foreground" />
              {t('import.menu')}
            </MenuItem>
            {templates.map((template) => (
              <MenuItem
                key={template.id}
                className={rowMenuItemClass}
                onClick={() => createPage.mutate({ template })}
              >
                <span className="w-4 shrink-0 text-sm leading-none">{template.icon}</span>
                {template.name}
              </MenuItem>
            ))}
          </Menu>
        )}
      </div>
      <input
        ref={fileInput}
        type="file"
        accept=".md,.markdown,text/markdown"
        multiple
        className="hidden"
        data-testid="markdown-import-input"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          if (files.length) void importFiles(files);
        }}
      />
      {importing && (
        <p className="px-1 text-xs text-muted-foreground" role="status">
          {t('import.progress', { done: importing.done, total: importing.total })}
        </p>
      )}
      {importErrors.length > 0 && (
        <div className="grid gap-0.5 px-1 text-xs text-destructive" role="alert">
          {importErrors.map((error) => (
            <span key={error}>{error}</span>
          ))}
        </div>
      )}
      {data.pages.length > 10 && (
        <div className="relative px-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t('tree.filter')}
            aria-label={t('tree.filter')}
            className="w-full rounded-md border bg-transparent py-1 pl-7 pr-2 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
      )}
      {data.pages.length === 0 && (
        <EmptyState
          icon={FileText}
          title={t('empty')}
          action={
            project.canWrite && (
              <Button size="sm" onClick={() => createPage.mutate({})}>
                {t('new')}
              </Button>
            )
          }
        />
      )}
      <nav className="grid gap-0.5">{renderLevel(null, 0)}</nav>
      {moveDialog && (
        <MovePageDialog
          projectKey={projectKey}
          page={moveDialog}
          pages={data.pages}
          onClose={() => setMoveDialog(null)}
        />
      )}
    </div>
  );
}

function PageRow({
  projectKey,
  page,
  depth,
  childCount,
  isCollapsed,
  isActive,
  canWrite,
  isRenaming,
  canMoveUp,
  canMoveDown,
  onToggle,
  onAddSubpage,
  onRename,
  onRenameDone,
  onMoveUp,
  onMoveDown,
  onMoveTo,
  onCopyLink,
  onDelete,
}: {
  projectKey: string;
  page: Page;
  depth: number;
  childCount: number;
  isCollapsed: boolean;
  isActive: boolean;
  canWrite: boolean;
  isRenaming: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onToggle: () => void;
  onAddSubpage: () => void;
  onRename: () => void;
  onRenameDone: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onMoveTo: () => void;
  onCopyLink: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation('pages');
  const [menuOpen, setMenuOpen] = useState(false);
  const [draft, setDraft] = useState(page.title);
  const queryClient = useQueryClient();
  const rename = useMutation({
    mutationFn: (title: string) => api<Page>(`/pages/${page.id}`, { method: 'PATCH', body: { title } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['pages', projectKey] });
      onRenameDone();
    },
  });

  const saveRename = () => {
    const next = draft.trim();
    if (next && next !== page.title) rename.mutate(next);
    else onRenameDone();
  };

  return (
    <div
      className={cn(
        'group relative flex items-center gap-1 rounded-md pr-1 text-sm',
        isActive ? 'bg-accent font-medium' : 'hover:bg-accent/60',
      )}
      style={{ paddingLeft: `${depth * 14 + 4}px` }}
    >
      {childCount > 0 ? (
        <button
          type="button"
          onClick={onToggle}
          className="shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground"
          aria-label={isCollapsed ? t('tree.expand') : t('tree.collapse')}
        >
          <svg viewBox="0 0 12 12" className={cn('size-3 transition-transform', !isCollapsed && 'rotate-90')}>
            <path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </button>
      ) : (
        <span className="w-4 shrink-0" />
      )}
      {isRenaming ? (
        <input
          autoFocus
          value={draft}
          maxLength={200}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={saveRename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              saveRename();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setDraft(page.title);
              onRenameDone();
            }
          }}
          className="min-w-0 flex-1 rounded border bg-background px-1 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
          aria-label={t('tree.rename')}
        />
      ) : (
        <Link
          to="/p/$key/pages/$pageId"
          params={{ key: projectKey, pageId: page.id }}
          className={cn('flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pr-1', isActive && 'font-medium')}
        >
          {page.icon ? (
            <span className="shrink-0 text-sm leading-none">{page.icon}</span>
          ) : (
            <FileText className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{page.title}</span>
          {isCollapsed && childCount > 0 && (
            <span className="ml-auto shrink-0 rounded bg-muted px-1 text-xs text-muted-foreground">
              {childCount}
            </span>
          )}
        </Link>
      )}
      {!isRenaming && (
        <span
          className={cn(
            'absolute right-1 hidden items-center group-hover:flex group-focus-within:flex',
            isActive && 'flex',
          )}
        >
          <Menu
            open={menuOpen}
            onOpenChange={setMenuOpen}
            label={t('tree.actions', { title: page.title })}
            display={<MoreHorizontal className="size-3.5" />}
            align="end"
            triggerClassName="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground"
            panelClassName="grid min-w-44 gap-0.5 rounded-md border bg-popover p-1 shadow-md"
          >
            {canWrite && (
              <>
                <MenuItem className={rowMenuItemClass} onClick={onAddSubpage}>
                  <Plus className="size-4 shrink-0 text-muted-foreground" />
                  {t('tree.addSubpage')}
                </MenuItem>
                <MenuItem className={rowMenuItemClass} onClick={onRename}>
                  <Pencil className="size-4 shrink-0 text-muted-foreground" />
                  {t('tree.rename')}
                </MenuItem>
                <MenuItem className={rowMenuItemClass} disabled={!canMoveUp} onClick={onMoveUp}>
                  <ArrowUp className="size-4 shrink-0 text-muted-foreground" />
                  {t('tree.moveUp')}
                </MenuItem>
                <MenuItem className={rowMenuItemClass} disabled={!canMoveDown} onClick={onMoveDown}>
                  <ArrowDown className="size-4 shrink-0 text-muted-foreground" />
                  {t('tree.moveDown')}
                </MenuItem>
                <MenuItem className={rowMenuItemClass} onClick={onMoveTo}>
                  <FolderInput className="size-4 shrink-0 text-muted-foreground" />
                  {t('tree.moveTo')}
                </MenuItem>
              </>
            )}
            <MenuItem className={rowMenuItemClass} onClick={onCopyLink}>
              <Link2 className="size-4 shrink-0 text-muted-foreground" />
              {t('copyLink')}
            </MenuItem>
            {canWrite && (
              <MenuItem className={cn(rowMenuItemClass, 'text-destructive')} onClick={onDelete}>
                <Trash2 className="size-4 shrink-0" />
                {t('tree.delete')}
              </MenuItem>
            )}
          </Menu>
        </span>
      )}
    </div>
  );
}
