import type { DocumentContent } from '@app/shared';
import { docSchema, sanitizeLinkProtocols } from '@app/editor-core';
import { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { AppError } from './errors.ts';

export { docSchema };

// Real documents nest maybe 10 levels deep (tables in blockquotes in lists); validation,
// serialization and rendering all walk documents recursively, so pathological nesting
// is a stack/memory hazard at every downstream consumer.
const MAX_DOC_DEPTH = 100;

/** Iterative depth measurement — must not itself recurse, or it becomes the overflow it prevents. */
function exceedsDepth(doc: unknown): boolean {
  const stack: { node: unknown; depth: number }[] = [{ node: doc, depth: 0 }];
  while (stack.length) {
    const { node, depth } = stack.pop()!;
    if (depth > MAX_DOC_DEPTH) return true;
    if (typeof node !== 'object' || node === null) continue;
    const children = (node as { content?: unknown }).content;
    if (Array.isArray(children)) for (const child of children) stack.push({ node: child, depth: depth + 1 });
  }
  return false;
}

/** Parses and validates document JSON against the editor schema. */
export function parseDocContent(content: DocumentContent, field = 'content') {
  if (!content.content?.length) return docSchema.topNodeType.createAndFill()!;
  try {
    if (exceedsDepth(content)) throw new Error('document nested too deeply');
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
