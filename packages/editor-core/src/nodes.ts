import { Node } from '@tiptap/core';
import { markdownInlineText } from './escape.ts';
import { markdownContext } from './markdown-context.ts';

/**
 * Headless document node definitions shared by the web editor, the server-side
 * schema and Markdown conversion. Web editor nodes extend these with React node
 * views; node/mark names and attrs must never diverge across the three usages.
 */

export const imageNode = Node.create({
  name: 'image',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      attachmentId: { default: null },
      alt: { default: null },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'img[data-attachment-id]',
        getAttrs: (element) => ({
          attachmentId: element.getAttribute('data-attachment-id'),
          alt: element.getAttribute('alt'),
        }),
      },
    ];
  },

  renderMarkdown(node: { attrs?: { attachmentId?: string; alt?: string } }) {
    const id = node.attrs?.attachmentId;
    if (!id) return '';
    const alt = node.attrs?.alt ?? 'image';
    return `![${markdownInlineText(alt)}](${markdownContext.origin}/api/v1/attachments/${id})`;
  },

  parseMarkdown(token: { href?: string; text?: string }) {
    const href = typeof token.href === 'string' ? token.href : '';
    // Attachment URLs round-trip back into image nodes — with any origin or relative,
    // so exports imported on another instance or written back through the API keep
    // their images. Remote images stay plain links: the node only supports attachments.
    const attachment =
      /(?:^|\/)api\/v1\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[?#]|$)/i.exec(
        href,
      );
    if (attachment) {
      return { type: 'image', attrs: { attachmentId: attachment[1], alt: token.text || null } };
    }
    const text = token.text || href || 'image';
    return { type: 'text', text, marks: [{ type: 'link', attrs: { href } }] };
  },

  renderHTML({ node }) {
    const attachmentId = typeof node.attrs.attachmentId === 'string' ? node.attrs.attachmentId : null;
    return [
      'img',
      {
        src: attachmentId ? `/api/v1/attachments/${attachmentId}` : '',
        alt: typeof node.attrs.alt === 'string' ? node.attrs.alt : '',
        'data-attachment-id': attachmentId,
        class: 'editor-image',
      },
    ];
  },
});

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
    return `[${markdownInlineText(title)}](${markdownContext.origin}/wiki/${pageId})`;
  },

  renderHTML({ node }) {
    return [
      'a',
      { href: `/wiki/${node.attrs.pageId}`, 'data-page-ref': node.attrs.pageId, class: 'page-ref' },
      String(node.attrs.pageId),
    ];
  },
});

export const viewEmbedNode = Node.create({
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
});

export const taskRefNode = Node.create({
  name: 'taskRef',
  group: 'block',
  atom: true,
  addAttributes() {
    return { issueKey: { default: null } };
  },
  renderMarkdown(node: { attrs?: { issueKey?: string } }) {
    const key = node.attrs?.issueKey;
    if (!key) return '';
    return `[${markdownInlineText(key)}](${markdownContext.origin}/issues/${key})`;
  },
  parseHTML() {
    return [{ tag: 'div[data-task-ref]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', { ...HTMLAttributes, 'data-task-ref': '' }];
  },
});

export const customNodes = [imageNode, pageRefNode, viewEmbedNode, taskRefNode];
