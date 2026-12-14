import type { SearchResult } from '@app/shared';
import { Extension, Node } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { NodeViewWrapper, ReactNodeViewRenderer, ReactRenderer, type NodeViewProps } from '@tiptap/react';
import { Suggestion, type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion';
import { useQuery } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '@/lib/api.ts';
import { markdownContext } from './markdown-context.ts';
import { pageSummaryQuery } from '@/lib/queries.ts';
import { cn } from '@/lib/utils.ts';

export interface PageSuggestionItem {
  id: string;
  title: string;
  icon: string | null;
  projectKey: string;
}

const WIKI_PATH = /^\/wiki\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/** Live chip rendering a wiki page reference; resolves title/icon through the summary endpoint. */
function PageRefView({ node, selected }: NodeViewProps) {
  const { t } = useTranslation('common');
  const pageId = node.attrs.pageId as string;
  const { data, isLoading, isError } = useQuery({ ...pageSummaryQuery(pageId), retry: false });

  if (!isLoading && (isError || !data)) {
    return (
      <NodeViewWrapper
        as="span"
        className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-sm text-muted-foreground line-through"
      >
        <FileText className="size-3.5" />
        {t('pageRef.unavailable')}
      </NodeViewWrapper>
    );
  }
  return (
    <NodeViewWrapper
      as="a"
      href={`/wiki/${pageId}`}
      data-page-ref={pageId}
      className={cn(
        'inline-flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-sm font-medium text-primary no-underline hover:bg-primary/20',
        selected && 'ring-2 ring-primary/50',
      )}
    >
      {data?.icon ? <span aria-hidden>{data.icon}</span> : <FileText className="size-3.5" aria-hidden />}
      {data?.title ?? '…'}
    </NodeViewWrapper>
  );
}

export const pageRefNode = Node.create({
  name: 'pageRef',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return { pageId: { default: null } };
  },
  parseHTML() {
    return [
      {
        tag: 'a[data-page-ref]',
        getAttrs: (el) => ({ pageId: el.getAttribute('data-page-ref') }),
      },
    ];
  },
  renderMarkdown(node: { attrs?: { pageId?: string } }) {
    const pageId = node.attrs?.pageId;
    if (!pageId) return '';
    const title = markdownContext.resolvePageTitle(pageId) ?? 'page';
    return `[${title}](${markdownContext.origin}/wiki/${pageId})`;
  },

  renderHTML({ node }) {
    return [
      'a',
      { href: `/wiki/${node.attrs.pageId}`, 'data-page-ref': node.attrs.pageId, class: 'page-ref' },
      String(node.attrs.pageId),
    ];
  },
  addNodeView() {
    return ReactNodeViewRenderer(PageRefView);
  },
});

type SuggestionListHandle = { onKeyDown: (props: SuggestionKeyDownProps) => boolean };

const PageSuggestionList = forwardRef<SuggestionListHandle, SuggestionProps<PageSuggestionItem>>(
  function PageSuggestionList(props, ref) {
    const { t } = useTranslation('common');
    const [selected, setSelected] = useState(0);
    const [lastQuery, setLastQuery] = useState(props.query);
    const listRef = useRef<HTMLDivElement>(null);
    const items = props.items;

    if (lastQuery !== props.query) {
      setLastQuery(props.query);
      setSelected(0);
    }
    useEffect(() => {
      listRef.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    }, [selected]);

    const select = (index: number) => {
      const item = items[index];
      if (item) props.command(item);
    };

    useImperativeHandle(ref, () => ({
      onKeyDown: ({ event }) => {
        if (!items.length) return false;
        if (event.key === 'ArrowUp') {
          setSelected((s) => (s - 1 + items.length) % items.length);
          return true;
        }
        if (event.key === 'ArrowDown') {
          setSelected((s) => (s + 1) % items.length);
          return true;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          select(selected);
          return true;
        }
        return false;
      },
    }));

    if (!props.query.trim()) {
      return (
        <div className="mention-popup px-2 py-1.5 text-xs text-muted-foreground">
          {t('pageRef.searchHint')}
        </div>
      );
    }
    if (!items.length) {
      return (
        <div className="mention-popup px-2 py-1.5 text-xs text-muted-foreground">
          {t('pageRef.noResults')}
        </div>
      );
    }
    return (
      <div ref={listRef} className="mention-popup">
        {items.map((item, index) => (
          <button
            key={item.id}
            type="button"
            data-selected={index === selected}
            className={cn('mention-item', index === selected && 'mention-item-selected')}
            onMouseDown={(e) => {
              e.preventDefault();
              select(index);
            }}
            onMouseEnter={() => setSelected(index)}
          >
            <span className="inline-flex min-w-0 items-center gap-1.5">
              {item.icon ? (
                <span aria-hidden>{item.icon}</span>
              ) : (
                <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span className="truncate">{item.title}</span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{item.projectKey}</span>
            </span>
          </button>
        ))}
      </div>
    );
  },
);

async function searchPages(query: string): Promise<PageSuggestionItem[]> {
  const q = query.trim();
  if (!q) return [];
  try {
    const result = await api<SearchResult>(`/search?q=${encodeURIComponent(q)}`);
    return result.pages.map((p) => ({ id: p.id, title: p.title, icon: p.icon, projectKey: p.projectKey }));
  } catch {
    return [];
  }
}

/**
 * `[[` page suggestion + `/wiki/<id>` paste conversion. `findSuggestionMatch` escapes the
 * trigger string, so a two-character `char` works; the default allowed prefixes apply.
 */
export function pageRefEditing() {
  return Extension.create({
    name: 'pageRefEditing',
    addProseMirrorPlugins() {
      return [
        Suggestion<PageSuggestionItem>({
          editor: this.editor,
          pluginKey: new PluginKey('pageRefSuggestion'),
          char: '[[',
          items: ({ query }) => searchPages(query),
          command: ({ editor, range, props }) => {
            editor
              .chain()
              .focus()
              .insertContentAt(range, [
                { type: 'pageRef', attrs: { pageId: props.id } },
                { type: 'text', text: ' ' },
              ])
              .run();
          },
          render: () => {
            let renderer: ReactRenderer<SuggestionListHandle> | null = null;
            let container: HTMLDivElement | null = null;
            const destroy = () => {
              container?.remove();
              renderer?.destroy();
              container = null;
              renderer = null;
            };
            const position = (clientRect?: (() => DOMRect | null) | null) => {
              const rect = clientRect?.();
              if (!container || !rect) return;
              container.style.left = `${rect.left + window.scrollX}px`;
              container.style.top = `${rect.bottom + window.scrollY + 4}px`;
            };
            return {
              onStart: (props) => {
                container = document.createElement('div');
                document.body.appendChild(container);
                renderer = new ReactRenderer(PageSuggestionList, { props, editor: props.editor });
                container.appendChild(renderer.element);
                position(props.clientRect);
              },
              onUpdate: (props) => {
                renderer?.updateProps(props);
                position(props.clientRect);
              },
              onKeyDown: (props) => {
                if (props.event.key === 'Escape') {
                  destroy();
                  return true;
                }
                return renderer?.ref?.onKeyDown(props) ?? false;
              },
              onExit: destroy,
            };
          },
        }),
        new Plugin({
          key: new PluginKey('pageRefPaste'),
          props: {
            handlePaste(view, event) {
              const text = event.clipboardData?.getData('text/plain').trim();
              if (!text) return false;
              const local = text.startsWith(window.location.origin)
                ? text.slice(window.location.origin.length)
                : text;
              const match = WIKI_PATH.exec(local);
              if (!match) return false;
              const { state } = view;
              view.dispatch(
                state.tr.replaceSelectionWith(
                  state.schema.nodes.pageRef!.create({ pageId: match[1]!.toLowerCase() }),
                ),
              );
              return true;
            },
          },
        }),
      ];
    },
  });
}
