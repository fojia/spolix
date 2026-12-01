import { resources } from '@app/i18n';
import type {
  Locale,
  ProjectFeatures,
  ProjectTemplate,
  ViewDisplay,
  ViewLayout,
  ViewQuery,
} from '@app/shared';
import type { Tx } from '../db/client.ts';
import { issueTypes, statuses, views } from '../db/schema.ts';

export const TEMPLATE_FEATURES: Record<ProjectTemplate, ProjectFeatures> = {
  kanban: { sprints: false, estimates: false, epics: false },
  scrum: { sprints: true, estimates: true, epics: true },
};

type SystemView = {
  systemKey: string;
  name: keyof (typeof resources)['en']['templates']['views'];
  layout: ViewLayout;
  query: ViewQuery | ((features: ProjectFeatures) => ViewQuery);
  display: ViewDisplay | ((features: ProjectFeatures) => ViewDisplay);
  requires?: keyof ProjectFeatures;
};

const notSubtask = { field: 'level', op: 'neq', value: 'subtask' } as const;
const rankAsc = [{ field: 'rank', dir: 'asc' as const }];

// The single board adapts to the project mode: scrum projects see the active
// sprint, kanban projects see all unfinished work.
export const KANBAN_BOARD: { query: ViewQuery; display: ViewDisplay } = {
  query: {
    filter: {
      and: [
        notSubtask,
        {
          or: [
            { field: 'statusCategory', op: 'neq', value: 'done' },
            { field: 'completedAt', op: 'gt', value: '-14d' },
          ],
        },
      ],
    },
    groupBy: 'status',
    sort: rankAsc,
  },
  display: { properties: ['type', 'priority', 'assignee', 'labels'], showEmptyGroups: true },
};

export const SCRUM_BOARD: { query: ViewQuery; display: ViewDisplay } = {
  query: {
    filter: { and: [notSubtask, { field: 'sprint', op: 'eq', value: '@active' }] },
    groupBy: 'status',
    sort: rankAsc,
  },
  display: { properties: ['type', 'priority', 'assignee', 'estimate'], showEmptyGroups: true },
};

export const boardDefault = (features: ProjectFeatures) => (features.sprints ? SCRUM_BOARD : KANBAN_BOARD);

export const SYSTEM_VIEWS: SystemView[] = [
  {
    systemKey: 'backlog',
    name: 'backlog',
    layout: 'backlog',
    requires: 'sprints',
    query: {
      filter: {
        and: [
          notSubtask,
          {
            or: [
              { field: 'sprint', op: 'isEmpty' },
              { field: 'sprintState', op: 'in', value: ['planned', 'active'] },
            ],
          },
        ],
      },
      groupBy: 'sprint',
      sort: rankAsc,
    },
    display: { properties: ['type', 'status', 'priority', 'assignee', 'estimate', 'labels'] },
  },
  {
    systemKey: 'board',
    name: 'board',
    layout: 'board',
    query: (features) => boardDefault(features).query,
    display: (features) => boardDefault(features).display,
  },
  {
    systemKey: 'all',
    name: 'all',
    layout: 'table',
    query: { sort: [{ field: 'createdAt', dir: 'desc' }] },
    display: {
      properties: ['type', 'status', 'priority', 'assignee', 'sprint', 'estimate', 'dueDate', 'labels'],
    },
  },
];

export async function createSystemViews(
  tx: Tx,
  projectId: string,
  locale: Locale,
  features: ProjectFeatures,
  existing: string[] = [],
) {
  const t = resources[locale].templates;
  const missing = SYSTEM_VIEWS.filter(
    (v) => (!v.requires || features[v.requires]) && !existing.includes(v.systemKey),
  );
  if (missing.length === 0) return;
  await tx.insert(views).values(
    missing.map((v) => ({
      projectId,
      systemKey: v.systemKey,
      name: t.views[v.name],
      layout: v.layout,
      query: typeof v.query === 'function' ? v.query(features) : v.query,
      display: typeof v.display === 'function' ? v.display(features) : v.display,
      position: SYSTEM_VIEWS.indexOf(v),
    })),
  );
}

/** Type icons render monochrome; the stored color is kept neutral. */
const TYPE_COLOR = '#78716c';

export async function applyTemplate(tx: Tx, projectId: string, template: ProjectTemplate, locale: Locale) {
  const t = resources[locale].templates;
  const statusList =
    template === 'scrum'
      ? [
          { name: t.statuses.todo, color: '#78716c', category: 'todo' as const },
          { name: t.statuses.inProgress, color: '#d97706', category: 'in_progress' as const },
          { name: t.statuses.inReview, color: '#8b5cf6', category: 'in_progress' as const },
          { name: t.statuses.done, color: '#16a34a', category: 'done' as const },
        ]
      : [
          { name: t.statuses.todo, color: '#78716c', category: 'todo' as const },
          { name: t.statuses.inProgress, color: '#d97706', category: 'in_progress' as const },
          { name: t.statuses.done, color: '#16a34a', category: 'done' as const },
        ];
  await tx.insert(statuses).values(statusList.map((s, position) => ({ ...s, projectId, position })));
  await tx.insert(issueTypes).values(
    [
      { name: t.types.task, icon: 'square', color: TYPE_COLOR, level: 'standard' as const },
      { name: t.types.story, icon: 'bookmark', color: TYPE_COLOR, level: 'standard' as const },
      { name: t.types.bug, icon: 'bug', color: TYPE_COLOR, level: 'standard' as const },
      { name: t.types.epic, icon: 'layers', color: TYPE_COLOR, level: 'epic' as const },
      { name: t.types.subtask, icon: 'corner-down-right', color: TYPE_COLOR, level: 'subtask' as const },
    ].map((type, position) => ({ ...type, projectId, position })),
  );
  await createSystemViews(tx, projectId, locale, TEMPLATE_FEATURES[template]);
}
