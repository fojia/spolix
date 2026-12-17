import type {
  Attachment,
  IssueDocument,
  Page,
  PageBacklink,
  PageVersionDetails,
  PageVersionSummary,
} from '@app/shared';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  FileText,
  History,
  FolderInput,
  Link2,
  ListTodo,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Smile,
  Trash2,
  FileDown,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FormError } from '@/components/form.tsx';
import { ProvenanceBadge } from '@/components/provenance-badge.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Menu, MenuItem } from '@/components/ui/menu.tsx';
import { api, uploadFile } from '@/lib/api.ts';
import { useFormatters } from '@/lib/format.ts';
import { meQuery, pageQuery, pagesQuery, pageSummaryQuery } from '@/lib/queries.ts';
import { cn } from '@/lib/utils.ts';
import { useErrorMessage } from '@/lib/use-error-message.ts';
import { Dialog } from '@/components/ui/dialog.tsx';
import { DocumentEditor } from '../editor/document-editor.tsx';
import { Editor } from '../editor/editor.tsx';
import { docBlockExtensions, DocBlocksContext } from '../editor/doc-blocks.tsx';
import { useOpenDocLink } from '../editor/use-open-doc-link.ts';
import { useProject } from '../projects/use-project.ts';
import { useDocumentTitle } from '@/lib/use-document-title.ts';
import { downloadTextFile, serializeMarkdown, slugify } from '../editor/markdown.ts';
import { deleteConfirmMessage, MovePageDialog } from './move-page-dialog.tsx';
import { useCreatePage } from './use-create-page.ts';

const PAGE_ICONS = [
  '📄',
  '📝',
  '📘',
  '📗',
  '📙',
  '📕',
  '📒',
  '📌',
  '📎',
  '🗂️',
  '🗃️',
  '🧭',
  '🗺️',
  '🧪',
  '🛠️',
  '⚙️',
  '🔧',
  '🚀',
  '🎯',
  '✅',
  '☑️',
  '❗',
  '💡',
  '🔒',
  '🔑',
  '🧩',
  '📊',
  '📈',
  '🗓️',
  '⏱️',
  '🧠',
  '💬',
  '📣',
  '🐞',
  '🔍',
  '🏷️',
  '🌐',
  '🏠',
  '⭐',
  '🔥',
];

const menuItemClass = 'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent';

export function PageView({ projectKey, pageId }: { projectKey: string; pageId: string }) {
  const { t } = useTranslation('pages');
  const project = useProject(projectKey);
  const { data: details } = useSuspenseQuery(pageQuery(pageId));
  const { data: list } = useSuspenseQuery(pagesQuery(projectKey));
  const { data: me } = useQuery(meQuery);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const errorMessage = useErrorMessage();
  const openDocLink = useOpenDocLink();
  const fmt = useFormatters();
  const page = details.page;
  useDocumentTitle(page.title, project.project.name);
  const search = useSearch({ strict: false }) as { new?: boolean };
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(page.title);
  const [titleSource, setTitleSource] = useState(page.title);
  const [moveDialog, setMoveDialog] = useState(false);

  const exportMarkdown = () => {
    const markdown = serializeMarkdown(details.document.content as never, {
      origin: location.origin,
      resolvePageTitle: (id) =>
        queryClient.getQueryData<{ title?: string }>(pageSummaryQuery(id).queryKey)?.title,
    });
    downloadTextFile(`${slugify(title)}.md`, markdown);
  };
  const [iconMenu, setIconMenu] = useState(false);
  const [moreMenu, setMoreMenu] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const createPage = useCreatePage(projectKey);
  if (titleSource !== page.title) {
    setTitleSource(page.title);
    setTitle(page.title);
  }

  // Freshly created pages (?new=1) start in rename mode: focused, title selected.
  useEffect(() => {
    if (!search.new) return;
    titleRef.current?.focus();
    titleRef.current?.select();
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, new: undefined }),
      replace: true,
    });
  }, [search.new, navigate]);

  const mentionUsers = project.people.filter((p) => p.isActive).map((p) => ({ id: p.id, name: p.name }));
  const children = list.pages.filter((p) => p.parentId === page.id);
  const byId = useMemo(() => new Map(list.pages.map((p) => [p.id, p])), [list.pages]);
  const ancestors = useMemo(() => {
    const chain: Page[] = [];
    let cursor = page.parentId;
    while (cursor) {
      const parent = byId.get(cursor);
      if (!parent) break;
      chain.unshift(parent);
      cursor = parent.parentId;
    }
    return chain;
  }, [page.parentId, byId]);
  const creator = page.createdBy ? project.personById.get(page.createdBy) : undefined;
  const updatePage = useMutation({
    mutationFn: (body: { title?: string; icon?: string | null }) =>
      api<Page>(`/pages/${page.id}`, { method: 'PATCH', body }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['pages', projectKey] }),
  });
  const remove = useMutation({
    mutationFn: () => api(`/pages/${page.id}`, { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['pages', projectKey] });
      void navigate({ to: '/p/$key/pages', params: { key: projectKey } });
    },
  });

  const saveTitle = () => {
    const next = title.trim();
    if (next && next !== page.title) updatePage.mutate({ title: next });
    else setTitle(page.title);
  };

  return (
    <article className="grid min-w-0 gap-6">
      {ancestors.length > 0 && (
        <nav className="flex items-center gap-1.5 text-sm text-muted-foreground">
          {ancestors.map((ancestor) => (
            <span key={ancestor.id} className="flex min-w-0 items-center gap-1.5">
              <Link
                to="/p/$key/pages/$pageId"
                params={{ key: projectKey, pageId: ancestor.id }}
                className="truncate hover:text-foreground hover:underline"
              >
                {ancestor.icon && <span className="mr-1">{ancestor.icon}</span>}
                {ancestor.title}
              </Link>
              <span>/</span>
            </span>
          ))}
          <span className="truncate text-foreground">{page.title}</span>
        </nav>
      )}
      <div className="group flex min-w-0 items-center gap-2">
        {project.canWrite ? (
          <Menu
            open={iconMenu}
            onOpenChange={setIconMenu}
            label={t('page.addIcon')}
            display={
              page.icon ? (
                <span className="text-2xl leading-none">{page.icon}</span>
              ) : (
                <span className="flex items-center gap-1 text-sm text-muted-foreground">
                  <Smile className="size-4" />
                  {t('page.addIcon')}
                </span>
              )
            }
            triggerClassName={cn(
              'rounded p-1 hover:bg-accent',
              !page.icon && 'opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100',
            )}
            panelClassName="grid max-w-64 gap-0.5 rounded-md border bg-popover p-2 shadow-md"
          >
            <div className="grid grid-cols-8 gap-0.5">
              {PAGE_ICONS.map((emoji) => (
                <MenuItem
                  key={emoji}
                  className="rounded p-1 text-center text-lg leading-none hover:bg-accent"
                  onClick={() => updatePage.mutate({ icon: emoji })}
                >
                  {emoji}
                </MenuItem>
              ))}
            </div>
            {page.icon && (
              <MenuItem
                className={cn(menuItemClass, 'mt-1 border-t pt-2 text-muted-foreground')}
                onClick={() => updatePage.mutate({ icon: null })}
              >
                {t('page.removeIcon')}
              </MenuItem>
            )}
          </Menu>
        ) : (
          page.icon && <span className="text-2xl leading-none">{page.icon}</span>
        )}
        <input
          ref={titleRef}
          aria-label={t('dialog.titleLabel')}
          className="min-w-0 flex-1 bg-transparent text-2xl font-semibold focus:outline-none"
          value={title}
          maxLength={200}
          readOnly={!project.canWrite}
          onChange={(e) => setTitle(e.target.value.replace(/\n/g, ' '))}
          onBlur={saveTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            title={copied ? t('dialog.copied') : t('copyLink')}
            aria-label={t('copyLink')}
            onClick={async () => {
              await navigator.clipboard.writeText(new URL(`/wiki/${page.id}`, location.origin).toString());
              setCopied(true);
            }}
          >
            <Link2 className="size-4" />
          </Button>
          <Menu
            open={moreMenu}
            onOpenChange={setMoreMenu}
            label={t('tree.actions', { title: page.title })}
            display={<MoreHorizontal className="size-4" />}
            align="end"
            triggerClassName="rounded-md p-2 text-muted-foreground hover:bg-accent hover:text-foreground"
            panelClassName="grid min-w-44 gap-0.5 rounded-md border bg-popover p-1 shadow-md"
          >
            <MenuItem className={menuItemClass} onClick={exportMarkdown}>
              <FileDown className="size-4 shrink-0 text-muted-foreground" />
              {t('exportMarkdown')}
            </MenuItem>
            <MenuItem className={menuItemClass} onClick={() => setHistoryOpen(true)}>
              <History className="size-4 shrink-0 text-muted-foreground" />
              {t('versions.title')}
            </MenuItem>
            {project.canWrite && (
              <MenuItem className={menuItemClass} onClick={() => setMoveDialog(true)}>
                <FolderInput className="size-4 shrink-0 text-muted-foreground" />
                {t('tree.moveTo')}
              </MenuItem>
            )}
            {project.canWrite && (
              <MenuItem
                className={cn(menuItemClass, 'text-destructive')}
                onClick={() => confirm(deleteConfirmMessage(t, list.pages, page)) && remove.mutate()}
              >
                <Trash2 className="size-4 shrink-0" />
                {t('tree.delete')}
              </MenuItem>
            )}
          </Menu>
        </div>
      </div>
      <p className="-mt-4 text-xs text-muted-foreground">
        {t('page.editedAgo', { ago: fmt.ago(page.updatedAt) })}
        {creator && <> · {t('page.createdBy', { name: creator.name })}</>}
      </p>

      <DocumentEditor
        document={details.document}
        editable={project.canWrite}
        placeholder={t('page.placeholder')}
        mentionUsers={mentionUsers}
        save={(content, version) =>
          api<IssueDocument>(`/pages/${page.id}/document`, {
            method: 'PUT',
            body: { content, version },
          })
        }
        reload={async () => (await queryClient.fetchQuery({ ...pageQuery(pageId), staleTime: 0 })).document}
        onSaved={(saved) =>
          queryClient.setQueryData(pageQuery(pageId).queryKey, (current) =>
            current ? { ...current, document: saved } : current,
          )
        }
        onLinkClick={openDocLink}
        projectKey={projectKey}
        uploadImage={
          project.canWrite
            ? async (file) => (await uploadFile<Attachment>(`/pages/${page.id}/attachments`, file)).id
            : undefined
        }
        collab={
          project.canWrite && me?.user
            ? { documentId: details.document.documentId, user: { id: me.user.id, name: me.user.name } }
            : undefined
        }
      />

      <PageBacklinks
        backlinks={details.backlinks}
        linkedIssues={details.linkedIssues}
        projectKey={projectKey}
      />

      <section className="grid gap-2">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium">{t('page.subpages')}</h3>
          {project.canWrite && (
            <Button variant="ghost" size="sm" onClick={() => createPage.mutate({ parentId: page.id })}>
              <Plus className="size-4" />
              {t('tree.addSubpage')}
            </Button>
          )}
        </div>
        {children.length > 0 && (
          <div className="overflow-hidden rounded-md border">
            {children.map((child) => (
              <Link
                key={child.id}
                to="/p/$key/pages/$pageId"
                params={{ key: projectKey, pageId: child.id }}
                className="flex items-center gap-2 border-b px-3 py-2 text-sm last:border-b-0 hover:bg-accent/50"
              >
                {child.icon ? (
                  <span className="shrink-0 text-sm leading-none">{child.icon}</span>
                ) : (
                  <FileText className="size-4 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate">{child.title}</span>
              </Link>
            ))}
          </div>
        )}
      </section>

      {moveDialog && (
        <MovePageDialog
          projectKey={projectKey}
          page={page}
          pages={list.pages}
          onClose={() => setMoveDialog(false)}
        />
      )}
      <FormError>{errorMessage(updatePage.error ?? remove.error)}</FormError>
      {historyOpen && (
        <PageVersionHistory
          projectKey={projectKey}
          pageId={page.id}
          canWrite={project.canWrite}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </article>
  );
}

function PageBacklinks({
  backlinks,
  linkedIssues,
  projectKey,
}: {
  backlinks: PageBacklink[];
  linkedIssues: { key: string; title: string }[];
  projectKey: string;
}) {
  const { t } = useTranslation('pages');
  const linkedKeys = new Set(linkedIssues.map((issue) => issue.key));
  const rest = backlinks.filter((link) => !link.issueKey || !linkedKeys.has(link.issueKey));
  if (linkedIssues.length === 0 && rest.length === 0) return null;
  return (
    <section className="grid gap-2">
      {linkedIssues.length > 0 && <h3 className="text-sm font-medium">{t('linkedIssues.title')}</h3>}
      {linkedIssues.map((issue) => (
        <Link
          key={issue.key}
          to="/issues/$issueKey"
          params={{ issueKey: issue.key }}
          className="flex items-center gap-2 text-sm hover:underline"
        >
          <ListTodo className="size-4 shrink-0 text-muted-foreground" />
          <span className="font-mono text-xs text-muted-foreground">{issue.key}</span>
          <span className="min-w-0 flex-1 truncate text-left">{issue.title}</span>
        </Link>
      ))}
      {rest.length > 0 && <h3 className="text-sm font-medium">{t('backlinks.title')}</h3>}
      {rest.map((link) => {
        const body = (
          <>
            {link.kind === 'comment' ? (
              <MessageSquare className="size-4 shrink-0 text-muted-foreground" />
            ) : (
              <FileText className="size-4 shrink-0 text-muted-foreground" />
            )}
            {link.issueKey && (
              <span className="font-mono text-xs text-muted-foreground">{link.issueKey}</span>
            )}
            <span className="min-w-0 flex-1 truncate text-left">{link.issueTitle ?? link.pageTitle}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {link.kind === 'comment'
                ? t('backlinks.inComment', { key: link.issueKey })
                : link.kind === 'issue_document'
                  ? t('backlinks.inIssue', { key: link.issueKey })
                  : t('backlinks.inPage', { title: link.pageTitle })}
            </span>
          </>
        );
        const className = 'flex items-center gap-2 text-sm hover:underline';
        if (link.kind === 'page_document' && link.pageId) {
          return (
            <Link
              key={link.id}
              to="/p/$key/pages/$pageId"
              params={{ key: projectKey, pageId: link.pageId }}
              className={className}
            >
              {body}
            </Link>
          );
        }
        if (!link.issueKey) return null;
        return (
          <Link
            key={link.id}
            to="/issues/$issueKey"
            params={{ issueKey: link.issueKey }}
            className={className}
          >
            {body}
          </Link>
        );
      })}
    </section>
  );
}

function PageVersionHistory({
  projectKey,
  pageId,
  canWrite,
  onClose,
}: {
  projectKey: string;
  pageId: string;
  canWrite: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation('pages');
  const { t: tc } = useTranslation();
  const fmt = useFormatters();
  const queryClient = useQueryClient();
  const errorMessage = useErrorMessage();
  const openDocLink = useOpenDocLink();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const { data } = useQuery({
    queryKey: ['page-versions', pageId],
    queryFn: () => api<{ versions: PageVersionSummary[] }>(`/pages/${pageId}/versions`),
  });
  const versions = data?.versions ?? [];
  const activeId = selectedId ?? versions[0]?.id ?? null;
  const { data: details } = useQuery({
    queryKey: ['page-version', pageId, activeId],
    queryFn: () => api<PageVersionDetails>(`/pages/${pageId}/versions/${activeId}`),
    enabled: Boolean(activeId),
  });
  const restore = useMutation({
    mutationFn: (versionId: string) =>
      api(`/pages/${pageId}/versions/${versionId}/restore`, { method: 'POST' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['page', pageId] });
      await queryClient.invalidateQueries({ queryKey: ['pages', projectKey] });
      onClose();
    },
  });
  const authorName = (author: PageVersionSummary['author']) =>
    author ? (author.deleted ? tc('deletedUser') : author.name) : null;

  return (
    <Dialog open onClose={onClose} title={t('versions.title')} className="max-w-4xl">
      <div className="grid max-h-[75vh] gap-4 overflow-hidden md:grid-cols-[16rem_1fr]">
        <div className="grid max-h-40 content-start gap-1 overflow-y-auto md:max-h-none">
          {versions.length === 0 && <p className="text-sm text-muted-foreground">{t('versions.empty')}</p>}
          {versions.map((version, index) => (
            <button
              key={version.id}
              type="button"
              onClick={() => setSelectedId(version.id)}
              className={cn(
                'rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent',
                version.id === activeId && 'bg-accent',
              )}
            >
              <span className="flex items-center gap-2">
                <span className="flex-1 truncate" title={fmt.dateTime(version.createdAt)}>
                  {fmt.ago(version.createdAt)}
                </span>
                {index === 0 && (
                  <span className="shrink-0 rounded bg-primary/10 px-1.5 text-xs text-primary">
                    {t('versions.current')}
                  </span>
                )}
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span className="truncate">{authorName(version.author) ?? '—'}</span>
                <ProvenanceBadge via={version.via} />
              </span>
            </button>
          ))}
        </div>
        <div className="grid min-w-0 content-start gap-3 overflow-y-auto">
          {details && details.id === activeId ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="min-w-0 flex-1 truncate text-base font-medium">{details.title}</h3>
                {canWrite && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={restore.isPending}
                    onClick={() => {
                      if (confirm(t('versions.restoreConfirm'))) restore.mutate(details.id);
                    }}
                  >
                    {t('versions.restore')}
                  </Button>
                )}
              </div>
              <DocBlocksContext.Provider value={projectKey}>
                <Editor
                  key={details.id}
                  content={details.content}
                  editable={false}
                  toolbar={false}
                  extraExtensions={docBlockExtensions}
                  onLinkClick={openDocLink}
                />
              </DocBlocksContext.Provider>
            </>
          ) : (
            <div className="min-h-32 animate-pulse rounded-md bg-muted/40" />
          )}
          <FormError>{errorMessage(restore.error)}</FormError>
        </div>
      </div>
    </Dialog>
  );
}
