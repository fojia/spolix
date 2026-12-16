import type { DocumentContent } from '@app/shared';
import { docSchema, sanitizeLinkProtocols } from '@app/editor-core';
import { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { AppError } from './errors.ts';

export { docSchema };

/** Parses and validates document JSON against the editor schema. */
export function parseDocContent(content: DocumentContent, field = 'content') {
  if (!content.content?.length) return docSchema.topNodeType.createAndFill()!;
  try {
    // Strip script-protocol links before anything else can store them: the schema checks
    // structure, not attribute values, and the collaborative path does not re-validate attrs.
    sanitizeLinkProtocols(content as never);
    const node = ProseMirrorNode.fromJSON(docSchema, content);
    node.check();
    let invalidImage = false;
    node.descendants((child) => {
      if (
        child.type.name === 'image' &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          String(child.attrs.attachmentId ?? ''),
        )
      ) {
        invalidImage = true;
        return false;
      }
      return true;
    });
    if (invalidImage) throw new Error('invalid image attachment');
    return node;
  } catch {
    throw new AppError('VALIDATION_ERROR', { field });
  }
}
