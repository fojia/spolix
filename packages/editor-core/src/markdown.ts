import type { JSONContent } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { MarkdownManager } from '@tiptap/markdown';
import { markdownInlineText } from './escape.ts';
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
          return `@${markdownInlineText(String(node.attrs?.label ?? node.attrs?.id ?? 'mention'))}`;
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

/** href is safe when relative, an anchor, or uses an allowlisted protocol. */
export function isSafeHref(href: string): boolean {
  // Browsers ignore whitespace/control characters inside the protocol, so compact before checking.
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point: browsers ignore them inside the protocol
  const compact = href.replace(/[\s\x00-\x1f]+/g, '').toLowerCase();
  if (compact.startsWith('/') || compact.startsWith('#')) return true;
  const scheme = compact.match(/^([a-z][a-z0-9+.-]*):/);
  if (!scheme) return true;
  return scheme[1] === 'http' || scheme[1] === 'https' || scheme[1] === 'mailto';
}

/**
 * Removes link marks whose href uses a disallowed protocol (`javascript:`, `data:`, ...) —
 * the schema validates structure but not attribute values, so unsanitized input would be
 * stored and rendered as a clickable script URL (stored XSS). The link text is kept.
 */
export function sanitizeLinkProtocols(doc: JSONContent): JSONContent {
  const walk = (node: JSONContent) => {
    if (Array.isArray(node.marks)) {
      node.marks = node.marks.filter(
        (mark) =>
          mark.type !== 'link' ||
          typeof mark.attrs?.href !== 'string' ||
          isSafeHref(mark.attrs.href as string),
      );
    }
    if (Array.isArray(node.content)) for (const child of node.content) walk(child);
  };
  walk(doc);
  return doc;
}

// Nested lists indent ~2-4 spaces per level, so 40 spaces still allows a depth of 10-20 —
// far beyond real-world documents, while costing the parser nothing.
const MAX_INDENT_SPACES = 40;
const MAX_BLOCKQUOTE_DEPTH = 16;

/**
 * Rejects pathologically nested input before it reaches the parser: block parsing is
 * recursive with superlinear memory/time, and a few kilobytes of deeply indented lists
 * can exhaust the process heap (a few hundred levels already crash with RangeError).
 * Fenced code is deliberately NOT exempt — fence detection in a line scan can never
 * perfectly match CommonMark's rules (info strings, interrupting paragraphs), and any
 * desync is a bypass. Lines inside real code fences virtually never indent 40+ spaces;
 * when they do, the error message tells the author exactly what to change.
 */
function assertNestingDepth(markdown: string): void {
  for (const line of markdown.split('\n')) {
    const trimmed = line.trimStart();
    if (!trimmed) continue;
    // A tab indents like 4 spaces.
    const indent = line.match(/^[ \t]+/)?.[0].replace(/\t/g, '    ').length ?? 0;
    if (indent > MAX_INDENT_SPACES) {
      throw new Error(`Markdown nesting too deep: lines indented more than ${MAX_INDENT_SPACES} spaces`);
    }
    const quoteDepth = (trimmed.match(/^(\s*>\s*)+/)?.[0].match(/>/g) ?? []).length;
    if (quoteDepth > MAX_BLOCKQUOTE_DEPTH) {
      throw new Error(`Markdown nesting too deep: more than ${MAX_BLOCKQUOTE_DEPTH} nested blockquotes`);
    }
  }
}

/** Parses Markdown into editor JSON. Remote images become plain links; unknown HTML is never raw HTML. */
export function parseMarkdown(markdown: string): JSONContent {
  assertNestingDepth(markdown);
  try {
    return sanitizeLinkProtocols(normalizeInlineTopLevel(createManager().parse(markdown) as JSONContent));
  } catch (error) {
    // Parser failures (including stack overflows the depth pre-scan did not catch)
    // must surface as input errors, not crashes.
    throw new Error(`Invalid markdown: ${error instanceof Error ? error.message : 'unparseable'}`, {
      cause: error,
    });
  }
}

/** Splits off the leading top-level H1 as the page title; returns the remaining document. */
export function extractTitle(doc: JSONContent): { title: string | null; content: JSONContent } {
  const isEmptyParagraph = (node: JSONContent) =>
    node.type === 'paragraph' &&
    (!node.content || node.content.every((child) => child.type === 'text' && !(child.text ?? '').trim()));
  const nodes = [...(doc.content ?? [])];
  while (nodes.length && isEmptyParagraph(nodes[0]!)) nodes.shift();
  let title: string | null = null;
  // Only an H1 at the very start of the document is the title; a heading appearing
  // after other content is a section heading and must stay in place.
  const first = nodes[0];
  if (first?.type === 'heading' && first.attrs?.level === 1) {
    const text = (first.content ?? [])
      .map((node) => node.text ?? '')
      .join('')
      .trim();
    if (text) {
      title = text;
      nodes.shift();
    }
  }
  // Trim leading empty paragraphs left behind by the heading removal.
  while (nodes.length && isEmptyParagraph(nodes[0]!)) nodes.shift();
  return {
    title,
    content: { type: 'doc', content: nodes.length ? nodes : [{ type: 'paragraph' }] },
  };
}
