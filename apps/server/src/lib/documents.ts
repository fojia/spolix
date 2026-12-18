import type { DocumentContent } from '@app/shared';

export const EMPTY_DOC: DocumentContent = { type: 'doc', content: [] };

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => deepEqual(value, b[index]))
    );
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  return (
    aKeys.length === bKeys.length &&
    aKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  );
}

function isEmptyParagraph(node: unknown) {
  if (!node || typeof node !== 'object') return false;
  const { type, content } = node as { type?: unknown; content?: unknown };
  return type === 'paragraph' && (!Array.isArray(content) || content.length === 0);
}

function withoutTrailingEmptyParagraphs(doc: unknown): unknown {
  if (!doc || typeof doc !== 'object') return doc;
  const content = (doc as { content?: unknown }).content;
  if (!Array.isArray(content)) return doc;
  const copy = [...content];
  while (copy.length && isEmptyParagraph(copy[copy.length - 1])) copy.pop();
  return { ...(doc as Record<string, unknown>), content: copy };
}

export function documentContentEquivalent(a: unknown, b: unknown) {
  return deepEqual(withoutTrailingEmptyParagraphs(a), withoutTrailingEmptyParagraphs(b));
}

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
