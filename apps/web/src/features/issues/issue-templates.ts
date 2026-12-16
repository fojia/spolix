import type { DocumentContent } from '@app/shared';
import type { TFunction } from 'i18next';

export type IssueTemplate = {
  id: 'bug' | 'feature';
  name: string;
  content: DocumentContent;
};

type Node = NonNullable<DocumentContent['content']>[number];

const heading = (text: string): Node => ({
  type: 'heading',
  attrs: { level: 2 },
  content: [{ type: 'text', text }],
});
const paragraph = (text = ''): Node =>
  text ? { type: 'paragraph', content: [{ type: 'text', text }] } : { type: 'paragraph' };
const bulletList = (...items: string[]): Node => ({
  type: 'bulletList',
  content: (items.length ? items : ['']).map((item) => ({
    type: 'listItem',
    content: [paragraph(item)],
  })),
});
const orderedList = (...items: string[]): Node => ({
  type: 'orderedList',
  content: (items.length ? items : ['']).map((item) => ({
    type: 'listItem',
    content: [paragraph(item)],
  })),
});
const taskList = (...items: string[]): Node => ({
  type: 'taskList',
  content: (items.length ? items : ['']).map((item) => ({
    type: 'taskItem',
    attrs: { checked: false },
    content: [paragraph(item)],
  })),
});
const doc = (...content: Node[]): DocumentContent => ({ type: 'doc', content });

/**
 * Starter issue description templates. Structured sections (steps, expected/actual,
 * acceptance criteria) help both reporters and AI agents, which do noticeably
 * better with predictable structure.
 */
export function issueTemplates(t: TFunction): IssueTemplate[] {
  return [
    {
      id: 'bug',
      name: t('templates.bug.name'),
      content: doc(
        heading(t('templates.bug.steps')),
        orderedList(),
        heading(t('templates.bug.expected')),
        paragraph(),
        heading(t('templates.bug.actual')),
        paragraph(),
        heading(t('templates.bug.environment')),
        bulletList(),
      ),
    },
    {
      id: 'feature',
      name: t('templates.feature.name'),
      content: doc(
        heading(t('templates.feature.context')),
        paragraph(),
        heading(t('templates.feature.acceptance')),
        taskList(),
        heading(t('templates.feature.outOfScope')),
        bulletList(),
      ),
    },
  ];
}
