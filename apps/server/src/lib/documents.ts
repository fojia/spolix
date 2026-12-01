import type { DocumentContent } from '@app/shared';

export const EMPTY_DOC: DocumentContent = { type: 'doc', content: [] };

/** Plain text of a ProseMirror JSON document, used for search. */
export function documentText(doc: unknown): string {
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const { text, content } = node as { text?: unknown; content?: unknown };
    if (typeof text === 'string') parts.push(text);
    if (Array.isArray(content)) {
      content.forEach(walk);
      parts.push(' ');
    }
  };
  walk(doc);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

/** Checklist counters of a ProseMirror JSON document: all `taskItem` nodes (nested included). */
export function documentTaskCounts(doc: unknown): { total: number; done: number } {
  let total = 0;
  let done = 0;
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const { type, attrs, content } = node as {
      type?: unknown;
      attrs?: { checked?: unknown };
      content?: unknown;
    };
    if (type === 'taskItem') {
      total++;
      if (attrs?.checked === true) done++;
    }
    if (Array.isArray(content)) content.forEach(walk);
  };
  walk(doc);
  return { total, done };
}

/** Derived document columns (search text and checklist counters) to store with the content. */
export function documentDerived(doc: unknown) {
  const { total, done } = documentTaskCounts(doc);
  return { contentText: documentText(doc), taskTotal: total, taskDone: done };
}
