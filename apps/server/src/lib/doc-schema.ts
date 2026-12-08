import type { DocumentContent } from '@app/shared';
import { getSchema, Node } from '@tiptap/core';
import { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Mention } from '@tiptap/extension-mention';
import { TableKit } from '@tiptap/extension-table';
import StarterKit from '@tiptap/starter-kit';
import { AppError } from './errors.ts';

/**
 * ProseMirror schema matching the web editor (apps/web/src/features/editor).
 * Used for Yjs <-> JSON conversion; node/mark names and attrs must stay in sync.
 */
const viewEmbedNode = Node.create({
  name: 'viewEmbed',
  group: 'block',
  atom: true,
  addAttributes() {
    return { viewId: { default: null } };
  },
});

const taskRefNode = Node.create({
  name: 'taskRef',
  group: 'block',
  atom: true,
  addAttributes() {
    return { issueKey: { default: null } };
  },
});

const pageRefNode = Node.create({
  name: 'pageRef',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return { pageId: { default: null } };
  },
});

export const docSchema = getSchema([
  StarterKit.configure({
    link: { openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto'] },
  }),
  Mention.configure({ HTMLAttributes: { class: 'mention' } }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: false } }),
  viewEmbedNode,
  taskRefNode,
  pageRefNode,
]);

/** Parses and validates document JSON against the editor schema. */
export function parseDocContent(content: DocumentContent, field = 'content') {
  if (!content.content?.length) return docSchema.topNodeType.createAndFill()!;
  try {
    const node = ProseMirrorNode.fromJSON(docSchema, content);
    node.check();
    return node;
  } catch {
    throw new AppError('VALIDATION_ERROR', { field });
  }
}
