import { z } from 'zod';
import { PROJECT_ROLES } from './permissions.ts';

export const PROJECT_VISIBILITIES = ['workspace', 'private'] as const;
export const PROJECT_TEMPLATES = ['kanban', 'scrum'] as const;
export const STATUS_CATEGORIES = ['todo', 'in_progress', 'done'] as const;
export const ISSUE_LEVELS = ['epic', 'standard', 'subtask'] as const;
export const PRIORITIES = ['none', 'low', 'medium', 'high', 'urgent'] as const;
export const LINK_TYPES = ['blocks', 'relates', 'duplicates'] as const;
export const SPRINT_STATES = ['planned', 'active', 'closed'] as const;
export const VIEW_LAYOUTS = ['list', 'board', 'table', 'backlog', 'calendar', 'timeline'] as const;
export const NOTIFICATION_TYPES = [
  'mention',
  'comment',
  'assigned',
  'issue.updated',
  'due.soon',
  'due.overdue',
] as const;

export type ProjectVisibility = (typeof PROJECT_VISIBILITIES)[number];
export type ProjectTemplate = (typeof PROJECT_TEMPLATES)[number];
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];
export type IssueLevel = (typeof ISSUE_LEVELS)[number];
export type Priority = (typeof PRIORITIES)[number];
export type LinkType = (typeof LINK_TYPES)[number];
export type SprintState = (typeof SPRINT_STATES)[number];
export type ViewLayout = (typeof VIEW_LAYOUTS)[number];
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

const id = z.uuid();
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const shortName = z.string().trim().min(1).max(60);
const isoDate = z.iso.date();

// ---------- Projects ----------

export const projectKeySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9]{1,9}$/);

export const projectFeaturesSchema = z.object({
  sprints: z.boolean(),
  estimates: z.boolean(),
  epics: z.boolean(),
});

export const projectSchema = z.object({
  id,
  key: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  visibility: z.enum(PROJECT_VISIBILITIES),
  features: projectFeaturesSchema,
  leadId: id.nullable(),
  archivedAt: z.string().nullable(),
  createdAt: z.string(),
  myRole: z.enum(PROJECT_ROLES),
});

export const createProjectInputSchema = z.object({
  key: projectKeySchema,
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2000).optional(),
  visibility: z.enum(PROJECT_VISIBILITIES).default('workspace'),
  template: z.enum(PROJECT_TEMPLATES),
});

export const updateProjectInputSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  visibility: z.enum(PROJECT_VISIBILITIES).optional(),
  features: projectFeaturesSchema.partial().optional(),
  leadId: id.nullable().optional(),
  archived: z.boolean().optional(),
});

export const statusSchema = z.object({
  id,
  name: z.string(),
  color: z.string(),
  category: z.enum(STATUS_CATEGORIES),
  position: z.number(),
});
export const statusInputSchema = z.object({
  name: shortName,
  color,
  category: z.enum(STATUS_CATEGORIES),
});

export const issueTypeSchema = z.object({
  id,
  name: z.string(),
  icon: z.string(),
  color: z.string(),
  level: z.enum(ISSUE_LEVELS),
  position: z.number(),
});
export const issueTypeInputSchema = z.object({
  name: shortName,
  icon: z.string().trim().min(1).max(40),
  color,
  level: z.enum(ISSUE_LEVELS),
});

export const labelSchema = z.object({ id, name: z.string(), color: z.string() });
export const labelInputSchema = z.object({ name: shortName, color });

export const reorderInputSchema = z.object({ ids: z.array(id).min(1) });
export const deleteWithMoveQuerySchema = z.object({ moveTo: id.optional() });

// ---------- Custom fields ----------

export const CUSTOM_FIELD_TYPES = ['text', 'number', 'select', 'multi_select', 'date', 'checkbox'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export const customFieldOptionSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().max(100),
  color: z.string().optional(),
});
export type CustomFieldOption = z.infer<typeof customFieldOptionSchema>;

export const customFieldSchema = z.object({
  id,
  name: z.string(),
  type: z.enum(CUSTOM_FIELD_TYPES),
  options: z.array(customFieldOptionSchema).nullable(),
  position: z.number(),
});
export type CustomField = z.infer<typeof customFieldSchema>;

export const customFieldInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  type: z.enum(CUSTOM_FIELD_TYPES),
  options: z
    .array(z.object({ name: z.string().trim().min(1).max(100), color: z.string().optional() }))
    .max(100)
    .optional(),
});
export const updateCustomFieldInputSchema = customFieldInputSchema.partial();
export type CreateCustomFieldInput = z.input<typeof customFieldInputSchema>;

/** View-query reference to a custom field: `cf:<fieldId>`. */
export const CF_FIELD_RE = /^cf:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isCustomFieldRef = (field: string) => CF_FIELD_RE.test(field);
export const customFieldIdOf = (field: string) => field.slice(3);

export const projectPersonSchema = z.object({
  id,
  name: z.string(),
  email: z.string(),
  isActive: z.boolean(),
  deleted: z.boolean(),
});

export const projectMemberSchema = z.object({
  userId: id,
  role: z.enum(PROJECT_ROLES),
});
export const addMemberInputSchema = projectMemberSchema;
export const updateMemberInputSchema = z.object({ role: z.enum(PROJECT_ROLES) });

export const sprintSchema = z.object({
  id,
  name: z.string(),
  goal: z.string().nullable(),
  state: z.enum(SPRINT_STATES),
  startDate: z.string().nullable(),
  endDate: z.string().nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  report: z.unknown().nullable(),
});

/** Everything the client needs to render a project: config, people, open sprints. */
export const projectDetailsSchema = z.object({
  project: projectSchema,
  statuses: z.array(statusSchema),
  issueTypes: z.array(issueTypeSchema),
  labels: z.array(labelSchema),
  members: z.array(projectMemberSchema),
  people: z.array(projectPersonSchema),
  sprints: z.array(sprintSchema),
  fields: z.array(customFieldSchema),
});

export const trashItemSchema = z.object({
  id,
  kind: z.enum(['issue', 'page']),
  title: z.string(),
  label: z.string(),
  deletedBy: z.object({ id, name: z.string(), deleted: z.boolean() }).nullable(),
  deletedAt: z.string(),
  purgeAt: z.string(),
});
export type TrashItem = z.infer<typeof trashItemSchema>;
export const trashListSchema = z.object({ items: z.array(trashItemSchema) });
export const trashRestoreResultSchema = z.object({
  kind: z.enum(['issue', 'page']),
  issueKey: z.string().nullable(),
  pageId: id.nullable(),
});
export type TrashRestoreResult = z.infer<typeof trashRestoreResultSchema>;

// ---------- Documents ----------

export const documentContentSchema = z
  .object({ type: z.literal('doc'), content: z.array(z.unknown()).optional() })
  .loose();

export const documentSchema = z.object({
  documentId: id,
  content: documentContentSchema,
  version: z.number(),
  updatedAt: z.string(),
});

export const saveDocumentInputSchema = z
  .object({
    content: documentContentSchema.optional(),
    /** Markdown source of the document, alternative to `content`; converted server-side. */
    markdown: z.string().max(1_000_000).optional(),
    version: z.number().int(),
  })
  .check((ctx) => {
    const { content, markdown } = ctx.value;
    if ((content == null) === (markdown == null)) {
      ctx.issues.push({ code: 'custom', message: 'exactly one of content or markdown', input: ctx.value });
    }
  });

// ---------- Wiki pages ----------

export const pageSchema = z.object({
  id,
  projectId: id,
  parentId: id.nullable(),
  title: z.string(),
  icon: z.string().nullable(),
  position: z.number(),
  documentId: id,
  createdBy: id.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Page = z.infer<typeof pageSchema>;

export const pageInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  parentId: id.nullable().optional(),
  icon: z.string().max(16).nullable().optional(),
  content: documentContentSchema.optional(),
});
export const updatePageInputSchema = pageInputSchema
  .omit({ content: true })
  .partial()
  .extend({ position: z.number().int().min(0).optional() });
export type CreatePageInput = z.input<typeof pageInputSchema>;
export type UpdatePageInput = z.infer<typeof updatePageInputSchema>;

export const pageBacklinkSchema = z.object({
  id,
  kind: z.enum(['issue_document', 'comment', 'page_document']),
  issueKey: z.string().nullable(),
  issueTitle: z.string().nullable(),
  pageId: id.nullable(),
  pageTitle: z.string().nullable(),
  commentId: id.nullable(),
});
export type PageBacklink = z.infer<typeof pageBacklinkSchema>;

export const pageDetailsSchema = z.object({
  page: pageSchema,
  document: documentSchema,
  backlinks: z.array(pageBacklinkSchema),
  linkedIssues: z.array(z.object({ key: z.string(), title: z.string() })),
  projectKey: z.string(),
});
export type PageDetails = z.infer<typeof pageDetailsSchema>;
export const pageListSchema = z.object({ pages: z.array(pageSchema) });
export type PageList = z.infer<typeof pageListSchema>;

export const pageSummarySchema = z.object({
  id,
  title: z.string(),
  icon: z.string().nullable(),
  projectKey: z.string(),
});
export type PageSummary = z.infer<typeof pageSummarySchema>;

export const pageVersionAuthorSchema = z.object({ id, name: z.string(), deleted: z.boolean() });
export const pageVersionSummarySchema = z.object({
  id,
  title: z.string(),
  createdAt: z.string(),
  author: pageVersionAuthorSchema.nullable(),
  via: z.string().nullable(),
});
export type PageVersionSummary = z.infer<typeof pageVersionSummarySchema>;
export const pageVersionListSchema = z.object({ versions: z.array(pageVersionSummarySchema) });
export const pageVersionDetailsSchema = pageVersionSummarySchema.extend({
  content: documentContentSchema,
});
export type PageVersionDetails = z.infer<typeof pageVersionDetailsSchema>;

export const linkPageInputSchema = z.object({ pageId: id });
export const issuePageRefSchema = z.object({
  pageId: id,
  title: z.string(),
  icon: z.string().nullable(),
  projectKey: z.string(),
  sources: z.array(z.enum(['linked', 'mentioned', 'mentions'])),
});
export type IssuePageRef = z.infer<typeof issuePageRefSchema>;

// ---------- Issues ----------

export const issueSchema = z.object({
  id,
  key: z.string(),
  number: z.number(),
  projectId: id,
  title: z.string(),
  typeId: id,
  statusId: id,
  priority: z.enum(PRIORITIES),
  assigneeId: id.nullable(),
  reporterId: id.nullable(),
  sprintId: id.nullable(),
  parentId: id.nullable(),
  estimate: z.number().nullable(),
  dueDate: z.string().nullable(),
  rank: z.string(),
  labelIds: z.array(id),
  /** Custom field values keyed by field id; populated for project views/details. */
  customValues: z.record(z.string(), z.unknown()).optional(),
  /** Checklist (task list) progress of the description; null when it has no checklist items. */
  checklist: z.object({ done: z.number(), total: z.number() }).nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  completedAt: z.string().nullable(),
});

const issueFieldsInput = {
  /** Custom field values keyed by field id (validated against project fields). */
  customValues: z.record(z.string(), z.unknown()).optional(),
  title: z.string().trim().min(1).max(500),
  typeId: id,
  statusId: id,
  priority: z.enum(PRIORITIES),
  assigneeId: id.nullable(),
  sprintId: id.nullable(),
  parentId: id.nullable(),
  estimate: z.number().int().min(0).max(1000).nullable(),
  dueDate: isoDate.nullable(),
  labelIds: z.array(id).max(50),
};

export const createIssueInputSchema = z.object({
  ...z.object(issueFieldsInput).partial().shape,
  title: issueFieldsInput.title,
  content: documentContentSchema.optional(),
});

export const updateIssueInputSchema = z.object(issueFieldsInput).partial();

export const moveIssueInputSchema = z.object({
  /** Issue that ends up directly above the moved one in the visible list. */
  prevId: id.nullable().optional(),
  /** Issue that ends up directly below the moved one in the visible list. */
  nextId: id.nullable().optional(),
  patch: updateIssueInputSchema.optional(),
});

export const bulkUpdateInputSchema = z.object({
  ids: z.array(id).min(1).max(200),
  patch: updateIssueInputSchema.omit({ title: true, parentId: true }),
});
export const bulkDeleteInputSchema = z.object({
  ids: z.array(id).min(1).max(200),
});

export const issueLinkSchema = z.object({
  id,
  type: z.enum(LINK_TYPES),
  direction: z.enum(['outward', 'inward']),
  issue: z.object({ id, key: z.string(), title: z.string(), statusId: id }),
});
export const createLinkInputSchema = z.object({ type: z.enum(LINK_TYPES), targetKey: z.string().min(1) });

export const backlinkSchema = z.object({
  id,
  kind: z.enum(['issue_document', 'comment', 'page_document']),
  issueKey: z.string().nullable(),
  issueTitle: z.string().nullable(),
  pageId: id.nullable(),
  pageTitle: z.string().nullable(),
  commentId: id.nullable(),
});
export type Backlink = z.infer<typeof backlinkSchema>;

export const issueDetailsSchema = z.object({
  issue: issueSchema,
  document: documentSchema,
  parent: z.object({ id, key: z.string(), title: z.string() }).nullable(),
  children: z.array(issueSchema),
  links: z.array(issueLinkSchema),
  watchers: z.array(id),
  watchedByMe: z.boolean(),
  backlinks: z.array(backlinkSchema),
  pages: z.array(issuePageRefSchema),
});

export const commentSchema = z.object({
  id,
  authorId: id.nullable(),
  body: documentContentSchema,
  internal: z.boolean(),
  createdAt: z.string(),
  editedAt: z.string().nullable(),
});
export const commentInputSchema = z.object({ body: documentContentSchema, internal: z.boolean().optional() });
/** Comment visibility is immutable after creation; PATCH accepts body only. */
export const updateCommentInputSchema = z.object({ body: documentContentSchema });

export const activitySchema = z.object({
  id,
  actorId: id.nullable(),
  action: z.string(),
  via: z.string().nullable(),
  payload: z.unknown(),
  createdAt: z.string(),
});

// ---------- Sprints ----------

export const createSprintInputSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  goal: z.string().trim().max(1000).optional(),
});
export const updateSprintInputSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  goal: z.string().trim().max(1000).nullable().optional(),
  startDate: isoDate.nullable().optional(),
  endDate: isoDate.nullable().optional(),
});
export const startSprintInputSchema = z
  .object({ startDate: isoDate, endDate: isoDate, goal: z.string().trim().max(1000).optional() })
  .refine((v) => v.endDate >= v.startDate, { path: ['endDate'] });
export const completeSprintInputSchema = z.object({
  moveOpenIssuesTo: z.union([z.literal('backlog'), id]),
});

export const sprintReportSchema = z.object({
  committed: z.object({ count: z.number(), points: z.number() }),
  completed: z.object({ count: z.number(), points: z.number() }),
  added: z.object({ count: z.number(), points: z.number() }),
  removed: z.object({ count: z.number(), points: z.number() }),
  moved: z.object({ count: z.number(), points: z.number() }),
});

export const burndownSchema = z.object({
  unit: z.enum(['points', 'issues']),
  startDate: z.string(),
  endDate: z.string(),
  ideal: z.array(z.object({ date: z.string(), remaining: z.number() })),
  actual: z.array(z.object({ date: z.string(), remaining: z.number() })),
});

// ---------- Views ----------

export const FILTER_FIELDS = [
  'status',
  'statusCategory',
  'assignee',
  'reporter',
  'priority',
  'type',
  'level',
  'label',
  'sprint',
  'sprintState',
  'parent',
  'dueDate',
  'createdAt',
  'completedAt',
  'estimate',
  'text',
] as const;
export const FILTER_OPS = [
  'eq',
  'neq',
  'in',
  'nin',
  'isEmpty',
  'isNotEmpty',
  'lt',
  'gt',
  'contains',
] as const;
export const GROUP_FIELDS = ['status', 'assignee', 'priority', 'type', 'parent', 'sprint'] as const;
export const SORT_FIELDS = [
  'rank',
  'createdAt',
  'updatedAt',
  'priority',
  'dueDate',
  'number',
  'title',
] as const;

export type FilterField = (typeof FILTER_FIELDS)[number];
export type FilterOp = (typeof FILTER_OPS)[number];
export type GroupField = (typeof GROUP_FIELDS)[number];
export type SortField = (typeof SORT_FIELDS)[number];

/** Special values: '@me' (current user), '@active' (active sprint), '-14d' (relative date). */
const filterValue = z.union([z.string().max(200), z.array(z.string().max(200)).max(100), z.null()]);

const cfField = z.string().regex(CF_FIELD_RE);
const filterField = z.union([z.enum(FILTER_FIELDS), cfField]);
const groupField = z.union([z.enum(GROUP_FIELDS), cfField]);
const sortField = z.union([z.enum(SORT_FIELDS), cfField]);

export const filterConditionSchema = z.object({
  field: filterField,
  op: z.enum(FILTER_OPS),
  value: filterValue.optional(),
});
export type FilterCondition = z.infer<typeof filterConditionSchema>;

export type FilterGroup = { and: FilterNode[] } | { or: FilterNode[] };
export type FilterNode = FilterCondition | FilterGroup;

export const filterNodeSchema: z.ZodType<FilterNode> = z.lazy(() =>
  z.union([
    filterConditionSchema,
    z.object({ and: z.array(filterNodeSchema).max(50) }),
    z.object({ or: z.array(filterNodeSchema).max(50) }),
  ]),
);

export const viewQuerySchema = z.object({
  filter: filterNodeSchema.optional(),
  groupBy: groupField.nullable().optional(),
  sort: z
    .array(z.object({ field: sortField, dir: z.enum(['asc', 'desc']) }))
    .max(3)
    .optional(),
});
export type ViewQuery = z.infer<typeof viewQuerySchema>;

export const viewDisplaySchema = z.object({
  properties: z.array(z.string()).max(20).default([]),
  showEmptyGroups: z.boolean().optional(),
  showSubtasks: z.boolean().optional(),
  /** Compact board cards. */
  dense: z.boolean().optional(),
});

/** Property keys a view can display on issue cards/rows/columns (plus `cf:<id>` custom fields). */
export const VIEW_PROPERTIES = [
  'type',
  'status',
  'priority',
  'assignee',
  'reporter',
  'labels',
  'estimate',
  'sprint',
  'dueDate',
  'createdAt',
  'updatedAt',
  'checklist',
] as const;
export type ViewProperty = (typeof VIEW_PROPERTIES)[number];

export const viewSchema = z.object({
  id,
  name: z.string(),
  layout: z.enum(VIEW_LAYOUTS),
  query: viewQuerySchema,
  display: viewDisplaySchema,
  isSystem: z.boolean(),
  isPersonal: z.boolean(),
  position: z.number(),
});

export const viewInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  layout: z.enum(VIEW_LAYOUTS),
  query: viewQuerySchema,
  display: viewDisplaySchema,
  personal: z.boolean().default(false),
});
export const updateViewInputSchema = viewInputSchema
  .omit({ personal: true })
  .partial()
  .extend({ position: z.number().int().min(0).optional() });

export const viewGroupSchema = z.object({
  key: z.string(),
  value: z.string().nullable(),
  issueIds: z.array(id),
});

export const viewResultSchema = z.object({
  issues: z.array(issueSchema),
  groups: z.array(viewGroupSchema).nullable(),
  truncated: z.boolean(),
});

export const runViewInputSchema = z.object({ query: viewQuerySchema });

// ---------- Notifications, attachments, reports ----------

export const notificationSchema = z.object({
  id,
  type: z.enum(NOTIFICATION_TYPES),
  actorId: id.nullable(),
  actorName: z.string().nullable(),
  actorDeleted: z.boolean(),
  issueId: id.nullable(),
  issueKey: z.string().nullable(),
  issueTitle: z.string().nullable(),
  projectKey: z.string().nullable(),
  commentId: id.nullable(),
  data: z.unknown(),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Notification = z.infer<typeof notificationSchema>;

export const notificationListSchema = z.object({
  notifications: z.array(notificationSchema),
  unread: z.number(),
  /** Cursor for the next page ('<createdAt ISO>~<id>'), null when no more. */
  nextBefore: z.string().nullable(),
});
export const unreadCountSchema = z.object({ count: z.number() });
export const markNotificationsReadInputSchema = z.object({
  /** Omit to mark all notifications as read. */
  ids: z.array(id).max(500).optional(),
});

export const attachmentSchema = z.object({
  id,
  issueId: id.nullable(),
  pageId: id.nullable(),
  inline: z.boolean(),
  uploaderId: id.nullable(),
  filename: z.string(),
  contentType: z.string(),
  size: z.number(),
  url: z.string(),
  createdAt: z.string(),
});
export const attachmentListSchema = z.object({ attachments: z.array(attachmentSchema) });
export type Attachment = z.infer<typeof attachmentSchema>;
export type AttachmentList = z.infer<typeof attachmentListSchema>;

export const velocityReportSchema = z.object({
  sprints: z.array(
    z.object({
      id,
      name: z.string(),
      completedAt: z.string().nullable(),
      points: z.number(),
      count: z.number(),
    }),
  ),
  averagePoints: z.number(),
  averageCount: z.number(),
});

export const cumulativeFlowSchema = z.object({
  days: z.array(
    z.object({
      date: z.string(),
      todo: z.number(),
      inProgress: z.number(),
      done: z.number(),
    }),
  ),
});

export const setWatchInputSchema = z.object({ watched: z.boolean() });

// ---------- Search & misc ----------

export const searchResultSchema = z.object({
  issues: z.array(
    z.object({
      id,
      key: z.string(),
      title: z.string(),
      projectKey: z.string(),
      statusId: id,
      typeId: id,
      assigneeId: id.nullable(),
      priority: z.enum(PRIORITIES),
    }),
  ),
  projects: z.array(z.object({ id, key: z.string(), name: z.string() })),
  pages: z
    .array(
      z.object({ id, title: z.string(), icon: z.string().nullable(), projectKey: z.string(), projectId: id }),
    )
    .default([]),
});

export const myIssueSchema = issueSchema.extend({ projectKey: z.string(), projectName: z.string() });
export const MY_ISSUE_SCOPES = ['assigned', 'reported', 'watching'] as const;
export type MyIssueScope = (typeof MY_ISSUE_SCOPES)[number];

// ---------- Realtime ----------

export type RealtimeEvent =
  | { type: 'issue.changed'; projectKey: string; issueId: string; created?: true; source?: 'document' }
  | { type: 'issue.deleted'; projectKey: string; issueId: string; issueKey?: string }
  | { type: 'project.changed'; projectKey: string }
  | {
      type: 'comments.changed';
      projectKey: string;
      issueId: string;
      commentId: string;
      action: 'created' | 'updated' | 'deleted';
      internal: boolean;
    }
  | { type: 'notifications.changed'; userId: string };

export type ClientMessage = { type: 'subscribe' | 'unsubscribe'; projectKey: string };

// ---------- Types ----------

export type Project = z.infer<typeof projectSchema>;
export type ProjectFeatures = z.infer<typeof projectFeaturesSchema>;
export type CreateProjectInput = z.input<typeof createProjectInputSchema>;
export type UpdateProjectInput = z.infer<typeof updateProjectInputSchema>;
export type Status = z.infer<typeof statusSchema>;
export type StatusInput = z.infer<typeof statusInputSchema>;
export type IssueType = z.infer<typeof issueTypeSchema>;
export type IssueTypeInput = z.infer<typeof issueTypeInputSchema>;
export type Label = z.infer<typeof labelSchema>;
export type LabelInput = z.infer<typeof labelInputSchema>;
export type ProjectPerson = z.infer<typeof projectPersonSchema>;
export type ProjectMember = z.infer<typeof projectMemberSchema>;
export type Sprint = z.infer<typeof sprintSchema>;
export type ProjectDetails = z.infer<typeof projectDetailsSchema>;
export type DocumentContent = z.infer<typeof documentContentSchema>;
export type IssueDocument = z.infer<typeof documentSchema>;
export type Issue = z.infer<typeof issueSchema>;
export type CreateIssueInput = z.infer<typeof createIssueInputSchema>;
export type UpdateIssueInput = z.infer<typeof updateIssueInputSchema>;
export type MoveIssueInput = z.infer<typeof moveIssueInputSchema>;
export type BulkUpdateInput = z.infer<typeof bulkUpdateInputSchema>;
export type IssueLink = z.infer<typeof issueLinkSchema>;
export type IssueDetails = z.infer<typeof issueDetailsSchema>;
export type Comment = z.infer<typeof commentSchema>;
export type Activity = z.infer<typeof activitySchema>;
export type StartSprintInput = z.infer<typeof startSprintInputSchema>;
export type CompleteSprintInput = z.infer<typeof completeSprintInputSchema>;
export type UpdateSprintInput = z.infer<typeof updateSprintInputSchema>;
export type SprintReport = z.infer<typeof sprintReportSchema>;
export type Burndown = z.infer<typeof burndownSchema>;
export type ViewDisplay = z.infer<typeof viewDisplaySchema>;
export type View = z.infer<typeof viewSchema>;
export type ViewInput = z.input<typeof viewInputSchema>;
export type ViewGroup = z.infer<typeof viewGroupSchema>;
export type ViewResult = z.infer<typeof viewResultSchema>;
export type SearchResult = z.infer<typeof searchResultSchema>;
export type MyIssue = z.infer<typeof myIssueSchema>;
export type NotificationList = z.infer<typeof notificationListSchema>;
export type VelocityReport = z.infer<typeof velocityReportSchema>;
export type CumulativeFlow = z.infer<typeof cumulativeFlowSchema>;

export const LEVEL_ORDER: Record<IssueLevel, number> = { epic: 0, standard: 1, subtask: 2 };
export const PRIORITY_ORDER: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };

/** "PRJ-12" → { projectKey: "PRJ", number: 12 } */
export function parseIssueKey(key: string): { projectKey: string; number: number } | null {
  const match = /^([A-Za-z][A-Za-z0-9]{1,9})-(\d{1,9})$/.exec(key.trim());
  return match ? { projectKey: match[1]!.toUpperCase(), number: Number(match[2]) } : null;
}

// ---------- Automation rules ----------

export const AUTOMATION_TRIGGERS = ['issue.created', 'issue.updated'] as const;
export const AUTOMATION_SET_FIELDS = [
  'statusId',
  'assigneeId',
  'priority',
  'typeId',
  'sprintId',
  'parentId',
  'estimate',
  'dueDate',
] as const;
export type AutomationSetField = (typeof AUTOMATION_SET_FIELDS)[number];

export const automationActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('set'),
    field: z.enum(AUTOMATION_SET_FIELDS),
    /** Raw string; coerced per field server-side ('' clears nullable fields). */
    value: z.string().max(500),
  }),
  z.object({ type: z.literal('set_custom'), fieldId: id, value: z.unknown() }),
  z.object({ type: z.literal('add_label'), labelId: id }),
]);
export type AutomationAction = z.infer<typeof automationActionSchema>;

export const automationRuleSchema = z.object({
  id,
  name: z.string(),
  enabled: z.boolean(),
  triggerEvent: z.enum(AUTOMATION_TRIGGERS),
  /** Change key that must appear in the update (e.g. `statusId`, `cf:<fieldId>`); null = any update. */
  triggerField: z.string().nullable(),
  actions: z.array(automationActionSchema).min(1).max(10),
  lastError: z.string().nullable(),
  lastErrorAt: z.string().nullable(),
});
export type AutomationRule = z.infer<typeof automationRuleSchema>;

export const automationRuleInputSchema = automationRuleSchema.omit({
  id: true,
  lastError: true,
  lastErrorAt: true,
});
export const updateAutomationRuleInputSchema = automationRuleInputSchema.partial();
export type CreateAutomationRuleInput = z.input<typeof automationRuleInputSchema>;

// ---------- API tokens & webhooks ----------

export const apiTokenSchema = z.object({
  id,
  name: z.string(),
  prefix: z.string(),
  scope: z.enum(['read', 'write']),
  agent: z.boolean(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
});
export type ApiToken = z.infer<typeof apiTokenSchema>;
export const createApiTokenInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scope: z.enum(['read', 'write']).default('write'),
  agent: z.boolean().default(false),
  expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365), z.null()]).default(null),
});
export const apiTokenCreatedSchema = apiTokenSchema.extend({ token: z.string() });

export const WEBHOOK_EVENTS = [
  'issue.created',
  'issue.updated',
  'issue.deleted',
  'project.updated',
  'comment.created',
  'comment.updated',
  'comment.deleted',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const webhookSchema = z.object({
  id,
  url: z.string(),
  events: z.array(z.enum(WEBHOOK_EVENTS)),
  enabled: z.boolean(),
  lastDeliveryAt: z.string().nullable(),
  lastStatus: z.number().nullable(),
  lastError: z.string().nullable(),
});
export type Webhook = z.infer<typeof webhookSchema>;

export const webhookDeliverySchema = z.object({
  id,
  event: z.string(),
  status: z.enum(['pending', 'success', 'failed']),
  attempts: z.number(),
  responseStatus: z.number().nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  lastAttemptAt: z.string().nullable(),
  nextAttemptAt: z.string().nullable(),
});
export type WebhookDelivery = z.infer<typeof webhookDeliverySchema>;

export const webhookInputSchema = z.object({
  url: z.string().url().max(2000),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(10),
});
export const updateWebhookInputSchema = webhookInputSchema.partial().extend({
  enabled: z.boolean().optional(),
});
export type CreateWebhookInput = z.input<typeof webhookInputSchema>;
