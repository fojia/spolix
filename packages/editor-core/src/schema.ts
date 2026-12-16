import { getSchema } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Mention } from '@tiptap/extension-mention';
import { TableKit } from '@tiptap/extension-table';
import StarterKit from '@tiptap/starter-kit';
import { customNodes } from './nodes.ts';

/** Mention node without the @-picker suggestion; the web editor configures its own with one. */
export const mentionNode = Mention.configure({ HTMLAttributes: { class: 'mention' } });

export const starterKit = StarterKit.configure({
  link: { openOnClick: false, autolink: true, protocols: ['http', 'https', 'mailto'] },
});

/**
 * ProseMirror schema of documents (issue descriptions, comments, wiki pages).
 * Used for Yjs <-> JSON conversion and server-side validation; must match the
 * web editor extension set exactly.
 */
export const docSchema = getSchema([
  starterKit,
  mentionNode,
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: false } }),
  ...customNodes,
]);
