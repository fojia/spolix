import { describe, expect, it } from 'vitest';
import { documentDerived, documentTaskCounts } from './documents.ts';

const item = (checked: boolean, ...nested: unknown[]) => ({
  type: 'taskItem',
  attrs: { checked },
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }, ...nested],
});
const list = (...items: unknown[]) => ({ type: 'taskList', content: items });

describe('documentTaskCounts', () => {
  it('returns zero for documents without checklists', () => {
    expect(documentTaskCounts({ type: 'doc', content: [] })).toEqual({ total: 0, done: 0 });
    expect(
      documentTaskCounts({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'taskItem' }] }],
      }),
    ).toEqual({ total: 0, done: 0 });
    expect(documentTaskCounts(null)).toEqual({ total: 0, done: 0 });
  });

  it('counts nested task items', () => {
    const doc = {
      type: 'doc',
      content: [
        list(item(true, list(item(false), item(true, list(item(false))))), item(false)),
        { type: 'paragraph' },
        list(item(true)),
      ],
    };
    expect(documentTaskCounts(doc)).toEqual({ total: 6, done: 3 });
  });

  it('counts all checked; only `checked === true` counts as done', () => {
    expect(documentTaskCounts({ type: 'doc', content: [list(item(true), item(true))] })).toEqual({
      total: 2,
      done: 2,
    });
    const odd = { type: 'taskItem', attrs: { checked: 'true' }, content: [] };
    expect(documentTaskCounts({ type: 'doc', content: [list(odd)] })).toEqual({ total: 1, done: 0 });
  });

  it('derives search text and counters together', () => {
    expect(documentDerived({ type: 'doc', content: [list(item(true))] })).toEqual({
      contentText: 'x',
      taskTotal: 1,
      taskDone: 1,
    });
  });

  it('ignores image atoms in extracted search text', () => {
    expect(
      documentDerived({
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'before' }] },
          { type: 'image', attrs: { attachmentId: crypto.randomUUID(), alt: 'not indexed' } },
          { type: 'paragraph', content: [{ type: 'text', text: 'after' }] },
        ],
      }).contentText,
    ).toBe('before after');
  });
});
