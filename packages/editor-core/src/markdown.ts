import type { JSONContent } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { MarkdownManager } from '@tiptap/markdown';
import { markdownContext } from './markdown-context.ts';
import { customNodes } from './nodes.ts';
import { docSchema, mentionNode, starterKit } from './schema.ts';

export type SerializeOptions = {
  /** Absolute origin used for links to issues, pages and attachments. */
  origin: string;
  resolvePageTitle?: (pageId: string) => string | undefined;
};

function createManager() {
  return new MarkdownManager({
    extensions: [
      starterKit,
      mentionNode.extend({
        renderMarkdown(node) {
          return `@${node.attrs?.label ?? node.attrs?.id ?? 'mention'}`;
        },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit.configure({ table: { resizable: false } }),
      ...customNodes,
    ],
  });
}

/** Serializes a document to Markdown; links to issues/pages/attachments use `options.origin`. */
export function serializeMarkdown(doc: JSONContent, options: SerializeOptions): string {
  markdownContext.origin = options.origin.replace(/\/$/, '');
  markdownContext.resolvePageTitle = options.resolvePageTitle ?? (() => undefined);
  try {
    return createManager().serialize(doc);
  } finally {
    markdownContext.origin = '';
    markdownContext.resolvePageTitle = () => undefined;
  }
}

/**
 * Wraps top-level inline nodes into paragraphs. A paragraph consisting solely of an
 * image is hoisted to the top level by the parser, and the image becomes a text+link
 * node (remote images are never attachment nodes) — bare inline nodes are invalid doc content.
 */
function normalizeInlineTopLevel(doc: JSONContent): JSONContent {
  if (!Array.isArray(doc.content)) return doc;
  const out: JSONContent[] = [];
  let inlineRun: JSONContent[] = [];
  const flush = () => {
    if (inlineRun.length) {
      out.push({ type: 'paragraph', content: inlineRun });
      inlineRun = [];
    }
  };
  for (const node of doc.content) {
    const type = node?.type as string | undefined;
    const inline = type ? (docSchema.nodes[type]?.isInline ?? type === 'text') : false;
    if (inline) inlineRun.push(node);
    else {
      flush();
      out.push(node);
    }
  }
  flush();
  return { ...doc, content: out };
}

/** Parses Markdown into editor JSON. Remote images become plain links; unknown HTML is never raw HTML. */
export function parseMarkdown(markdown: string): JSONContent {
  return normalizeInlineTopLevel(createManager().parse(markdown) as JSONContent);
}

/** Splits off the first top-level H1 as the page title; returns the remaining document. */
export function extractTitle(doc: JSONContent): { title: string | null; content: JSONContent } {
  const nodes = [...(doc.content ?? [])];
  let title: string | null = null;
  const index = nodes.findIndex((node) => node.type === 'heading' && node.attrs?.level === 1);
  if (index >= 0) {
    const heading = nodes[index]!;
    const text = (heading.content ?? [])
      .map((node) => node.text ?? '')
      .join('')
      .trim();
    if (text) {
      title = text;
      nodes.splice(index, 1);
    }
  }
  // Trim leading empty paragraphs left behind by the heading removal.
  const isEmptyParagraph = (node: JSONContent) =>
    node.type === 'paragraph' &&
    (!node.content || node.content.every((child) => child.type === 'text' && !(child.text ?? '').trim()));
  while (nodes.length && isEmptyParagraph(nodes[0]!)) nodes.shift();
  return {
    title,
    content: { type: 'doc', content: nodes.length ? nodes : [{ type: 'paragraph' }] },
  };
}
