import { Mention } from '@tiptap/extension-mention';
import { ReactRenderer } from '@tiptap/react';
import { type SuggestionKeyDownProps, type SuggestionProps } from '@tiptap/suggestion';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils.ts';

export interface MentionUser {
  id: string;
  name: string;
}

interface MentionItem {
  id: string;
  label: string;
}

type SuggestionListHandle = { onKeyDown: (props: SuggestionKeyDownProps) => boolean };

/** Mention node without the @-picker: parses/renders mention nodes in read-only editors. */
export const mentionNode = Mention.configure({ HTMLAttributes: { class: 'mention' } });

const SuggestionList = forwardRef<SuggestionListHandle, SuggestionProps<MentionItem>>(
  function SuggestionList(props, ref) {
    const { t } = useTranslation('issues');
    const [selected, setSelected] = useState(0);
    const listRef = useRef<HTMLDivElement>(null);
    const items = props.items;

    useEffect(() => setSelected(0), [props.query]);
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

    if (!items.length) {
      return (
        <div className="mention-popup px-2 py-1.5 text-xs text-muted-foreground">
          {t('mention.noResults')}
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
            {item.label}
          </button>
        ))}
      </div>
    );
  },
);

export function mentionExtension(users: MentionUser[]) {
  return Mention.configure({
    HTMLAttributes: { class: 'mention' },
    suggestion: {
      char: '@',
      items: ({ query }) => {
        const q = query.toLowerCase();
        return users
          .filter((u) => u.name.toLowerCase().includes(q))
          .slice(0, 8)
          .map((u) => ({ id: u.id, label: u.name }));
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
            renderer = new ReactRenderer(SuggestionList, { props, editor: props.editor });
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
    },
  });
}
