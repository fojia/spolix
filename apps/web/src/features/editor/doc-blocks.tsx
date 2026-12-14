import { Node, type Extensions } from '@tiptap/core';
import { ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ExternalLink, KanbanSquare, ListTodo } from 'lucide-react';
import { createContext, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { issueQuery, viewResultQuery, viewsQuery } from '@/lib/queries.ts';
import { cn } from '@/lib/utils.ts';
import { markdownContext } from './markdown-context.ts';

/** Project key for the document being edited; enables view embeds and task refs. */
export const DocBlocksContext = createContext<string | null>(null);

const MAX_EMBEDDED_ISSUES = 6;

function ViewEmbedView({ node, selected }: NodeViewProps) {
  const { t } = useTranslation('common');
  const projectKey = useContext(DocBlocksContext);
  const viewId = node.attrs.viewId as string;
  const { data: viewsData } = useQuery({
    ...viewsQuery(projectKey ?? ''),
    enabled: Boolean(projectKey),
  });
  const view = viewsData?.views.find((v) => v.id === viewId);
  const { data: result, isLoading } = useQuery({
    ...viewResultQuery(projectKey ?? '', view?.query ?? { sort: [] }),
    enabled: Boolean(projectKey && view),
  });

  const issues = result?.issues.slice(0, MAX_EMBEDDED_ISSUES) ?? [];
  const remaining = result ? result.issues.length - issues.length : 0;

  return (
    <div
      className={cn(
        'my-2 overflow-hidden rounded-md border bg-card text-sm',
        selected && 'ring-2 ring-primary/50',
      )}
      contentEditable={false}
    >
      <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-1.5">
        <KanbanSquare className="size-3.5 text-muted-foreground" />
        {view ? (
          <Link
            to="/p/$key/v/$viewId"
            params={{ key: projectKey ?? '', viewId: view.id }}
            className="min-w-0 flex-1 truncate font-medium hover:underline"
          >
            {view.name}
          </Link>
        ) : (
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {viewsData ? t('docblocks.viewUnavailable') : '…'}
          </span>
        )}
        {view && (
          <Link
            to="/p/$key/v/$viewId"
            params={{ key: projectKey ?? '', viewId: view.id }}
            className="text-muted-foreground hover:text-foreground"
            title={t('docblocks.openView')}
          >
            <ExternalLink className="size-3.5" />
          </Link>
        )}
      </div>
      {isLoading || !view ? null : issues.length === 0 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">{t('docblocks.noIssues')}</p>
      ) : (
        <ul>
          {issues.map((issue) => (
            <li key={issue.id}>
              <Link
                to="/issues/$issueKey"
                params={{ issueKey: issue.key }}
                className="flex items-center gap-2 border-b px-3 py-1.5 last:border-b-0 hover:bg-accent/50"
              >
                <span className="shrink-0 font-mono text-xs text-muted-foreground">{issue.key}</span>
                <span className="min-w-0 flex-1 truncate">{issue.title}</span>
              </Link>
            </li>
          ))}
          {(remaining > 0 || result?.truncated) && (
            <li className="px-3 py-1.5 text-xs text-muted-foreground">
              {remaining > 0 ? t('docblocks.more', { count: remaining }) : '…'}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

function TaskRefView({ node, selected }: NodeViewProps) {
  const { t } = useTranslation('common');
  const issueKey = node.attrs.issueKey as string;
  const { data, isLoading, isError } = useQuery({
    ...issueQuery(issueKey),
    retry: false,
  });

  if (isLoading) {
    return (
      <span className="my-1 inline-flex items-center gap-2 rounded border px-2 py-1 text-sm text-muted-foreground">
        <ListTodo className="size-3.5" />
        {issueKey} …
      </span>
    );
  }
  if (isError || !data) {
    return (
      <span className="my-1 inline-flex items-center gap-2 rounded border border-dashed px-2 py-1 text-sm text-muted-foreground">
        <ListTodo className="size-3.5" />
        {issueKey} · {t('docblocks.taskUnavailable')}
      </span>
    );
  }
  const issue = data.issue;
  return (
    <Link
      to="/issues/$issueKey"
      params={{ issueKey: issue.key }}
      contentEditable={false}
      className={cn(
        'my-1 inline-flex max-w-full items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 text-sm hover:bg-accent/60',
        selected && 'ring-2 ring-primary/50',
      )}
    >
      <ListTodo className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="shrink-0 font-mono text-xs text-muted-foreground">{issue.key}</span>
      <span className="min-w-0 truncate">{issue.title}</span>
    </Link>
  );
}

/** Block nodes that can live inside documents: embedded views and task references. */
export const docBlockExtensions: Extensions = [
  Node.create({
    name: 'viewEmbed',
    group: 'block',
    atom: true,
    addAttributes() {
      return { viewId: { default: null } };
    },
    renderMarkdown() {
      return '*Embedded view*';
    },
    parseHTML() {
      return [{ tag: 'div[data-view-embed]' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['div', { ...HTMLAttributes, 'data-view-embed': '' }];
    },
    addNodeView() {
      return ReactNodeViewRenderer(ViewEmbedView);
    },
  }),
  Node.create({
    name: 'taskRef',
    group: 'block',
    atom: true,
    addAttributes() {
      return { issueKey: { default: null } };
    },
    renderMarkdown(node: { attrs?: { issueKey?: string } }) {
      const key = node.attrs?.issueKey;
      if (!key) return '';
      return `[${key}](${markdownContext.origin}/issues/${key})`;
    },
    parseHTML() {
      return [{ tag: 'div[data-task-ref]' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['div', { ...HTMLAttributes, 'data-task-ref': '' }];
    },
    addNodeView() {
      return ReactNodeViewRenderer(TaskRefView);
    },
  }),
];
