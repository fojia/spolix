import type { DocumentContent } from '@app/shared';
import type { TFunction } from 'i18next';

export type PageTemplate = {
  id: 'meeting' | 'spec' | 'runbook' | 'decision';
  name: string;
  icon: string;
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

/** Starter page templates offered by the "+" menu and the empty state. */
export function pageTemplates(t: TFunction): PageTemplate[] {
  return [
    {
      id: 'meeting',
      icon: '📝',
      name: t('templates.meeting.name'),
      content: doc(
        heading(t('templates.meeting.date')),
        paragraph(),
        heading(t('templates.meeting.attendees')),
        bulletList(),
        heading(t('templates.meeting.agenda')),
        bulletList(),
        heading(t('templates.meeting.notes')),
        paragraph(),
        heading(t('templates.meeting.actionItems')),
        taskList(),
      ),
    },
    {
      id: 'spec',
      icon: '🧪',
      name: t('templates.spec.name'),
      content: doc(
        heading(t('templates.spec.context')),
        paragraph(),
        heading(t('templates.spec.goals')),
        bulletList(),
        heading(t('templates.spec.nonGoals')),
        bulletList(),
        heading(t('templates.spec.design')),
        paragraph(),
        heading(t('templates.spec.alternatives')),
        bulletList(),
        heading(t('templates.spec.openQuestions')),
        bulletList(),
      ),
    },
    {
      id: 'runbook',
      icon: '🛠️',
      name: t('templates.runbook.name'),
      content: doc(
        heading(t('templates.runbook.purpose')),
        paragraph(),
        heading(t('templates.runbook.prerequisites')),
        bulletList(),
        heading(t('templates.runbook.steps')),
        orderedList(),
        heading(t('templates.runbook.rollback')),
        paragraph(),
        heading(t('templates.runbook.contacts')),
        bulletList(),
      ),
    },
    {
      id: 'decision',
      icon: '🧭',
      name: t('templates.decision.name'),
      content: doc(
        heading(t('templates.decision.status')),
        paragraph(),
        heading(t('templates.decision.context')),
        paragraph(),
        heading(t('templates.decision.decision')),
        paragraph(),
        heading(t('templates.decision.consequences')),
        bulletList(),
      ),
    },
  ];
}
