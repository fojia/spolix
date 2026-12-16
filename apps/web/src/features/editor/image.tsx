import { imageNode } from '@app/editor-core';
import type { EditorView } from '@tiptap/pm/view';

export { imageNode };

export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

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
