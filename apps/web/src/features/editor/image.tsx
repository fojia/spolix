import { Node } from '@tiptap/core';
import type { EditorView } from '@tiptap/pm/view';
import { markdownContext } from './markdown-context.ts';

export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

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
    return `![${alt}](${markdownContext.origin}/api/v1/attachments/${id})`;
  },

  parseMarkdown(token: { href?: string; text?: string }) {
    // Remote images are kept as plain links: the image node only supports attachments.
    const href = typeof token.href === 'string' ? token.href : '';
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

export async function uploadAndInsertImage(
  view: EditorView,
  file: File,
  uploadImage: (file: File) => Promise<string>,
  pos?: number,
) {
  const attachmentId = await uploadImage(file);
  const type = view.state.schema.nodes.image;
  if (!type) throw new Error('image node unavailable');
  const image = type.create({ attachmentId, alt: file.name });
  const tr = view.state.tr;
  if (pos === undefined) {
    tr.replaceSelectionWith(image);
  } else {
    const at = Math.max(0, Math.min(pos, view.state.doc.content.size));
    tr.replaceRangeWith(at, at, image);
  }
  view.dispatch(tr);
  view.focus();
}
