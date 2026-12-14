import type { DocumentContent } from '@app/shared';
import type { JSONContent } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { docBlockExtensions } from './doc-blocks.tsx';
import { imageNode } from './image.tsx';
import { markdownContext } from './markdown-context.ts';
import { mentionNode } from './mention.tsx';
import { pageRefNode } from './page-ref.tsx';

function createManager() {
  return new MarkdownManager({
    extensions: [
      StarterKit.configure({
        link: { openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto'] },
      }),
      mentionNode.extend({
        renderMarkdown(node) {
          return `@${node.attrs?.label ?? node.attrs?.id ?? 'mention'}`;
        },
      }),
      pageRefNode,
      imageNode,
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit.configure({ table: { resizable: false } }),
      ...docBlockExtensions,
    ],
  });
}

/** Serializes a page document to Markdown; links to issues/pages/attachments use `origin`. */
export function serializeMarkdown(
  doc: JSONContent,
  options: { origin: string; resolvePageTitle?: (pageId: string) => string | undefined },
): string {
  markdownContext.origin = options.origin.replace(/\/$/, '');
  markdownContext.resolvePageTitle = options.resolvePageTitle ?? (() => undefined);
  try {
    return createManager().serialize(doc);
  } finally {
    markdownContext.origin = '';
    markdownContext.resolvePageTitle = () => undefined;
  }
}

/** Parses Markdown into editor JSON. Remote images become plain links; unknown HTML is never raw HTML. */
export function parseMarkdown(markdown: string): JSONContent {
  return createManager().parse(markdown);
}

/** Splits off the first top-level H1 as the page title; returns the remaining document. */
export function extractTitle(doc: JSONContent): { title: string | null; content: DocumentContent } {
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
  // Trim leading/trailing empty paragraphs left behind by the heading removal.
  const isEmptyParagraph = (node: JSONContent) =>
    node.type === 'paragraph' &&
    (!node.content || node.content.every((child) => child.type === 'text' && !(child.text ?? '').trim()));
  while (nodes.length && isEmptyParagraph(nodes[0]!)) nodes.shift();
  return {
    title,
    content: { type: 'doc', content: nodes.length ? nodes : [{ type: 'paragraph' }] } as DocumentContent,
  };
}

/** Downloads `text` as a file in the browser. */
export function downloadTextFile(filename: string, text: string) {
  const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function slugify(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'page';
}
