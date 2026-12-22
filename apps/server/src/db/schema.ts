import {
  AUTOMATION_TRIGGERS,
  type AutomationAction,
  defaultEmailNotifications,
  type EmailNotifications,
  CUSTOM_FIELD_TYPES,
  ISSUE_LEVELS,
  LINK_TYPES,
  PRIORITIES,
  PROJECT_ROLES,
  PROJECT_VISIBILITIES,
  type ProjectFeatures,
  SPRINT_STATES,
  STATUS_CATEGORIES,
  SUPPORTED_LOCALES,
  VIEW_LAYOUTS,
  type ViewDisplay,
  type ViewQuery,
  WORKSPACE_ROLES,
} from '@app/shared';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  type AnyPgColumn,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();

/** Fractional-index rank; byte-wise ("C") collation so ordering matches the generated keys. */
const rankText = customType<{ data: string }>({ dataType: () => 'text COLLATE "C"' });

/** Full-text search vector maintained by the application (title weight A, body weight B). */
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });

/** Binary column for the persisted Yjs document state. */
const bytea = customType<{ data: Uint8Array }>({ dataType: () => 'bytea' });

export const workspace = pgTable('workspace', {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  defaultLocale: text({ enum: SUPPORTED_LOCALES }).notNull(),
  timeZone: text().notNull().default('UTC'),
  settings: jsonb().notNull().default({}),
  createdAt: createdAt(),
});

export const users = pgTable(
  'users',
  {
    id: uuid().primaryKey().defaultRandom(),
    email: text().notNull().unique(),
    name: text().notNull(),
    passwordHash: text(),
    locale: text({ enum: SUPPORTED_LOCALES }).notNull(),
    workspaceRole: text({ enum: WORKSPACE_ROLES }).notNull(),
    isActive: boolean().notNull().default(true),
    deletedAt: timestamp({ withTimezone: true }),
    emailNotifications: jsonb().$type<EmailNotifications>().notNull().default(defaultEmailNotifications),
    createdAt: createdAt(),
    updatedAt: createdAt(),
  },
  (t) => [
    check('users_workspace_role_check', sql`${t.workspaceRole} in ('admin', 'member', 'guest')`),
    check('users_email_lowercase_check', sql`${t.email} = lower(${t.email})`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: text().primaryKey(),
    publicId: uuid().notNull().defaultRandom().unique(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    userAgent: text(),
    ip: text(),
    createdAt: createdAt(),
    lastSeenAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.userId)],
);

export const invitations = pgTable(
  'invitations',
  {
    id: uuid().primaryKey().defaultRandom(),
    email: text().notNull(),
    workspaceRole: text({ enum: WORKSPACE_ROLES }).notNull(),
    tokenHash: text().notNull().unique(),
    invitedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    acceptedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.email),
    check('invitations_workspace_role_check', sql`${t.workspaceRole} in ('admin', 'member', 'guest')`),
  ],
);

export const passwordResets = pgTable(
  'password_resets',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text().notNull().unique(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.userId)],
);

export const projects = pgTable(
  'projects',
  {
    id: uuid().primaryKey().defaultRandom(),
    key: text().notNull().unique(),
    name: text().notNull(),
    description: text(),
    visibility: text({ enum: PROJECT_VISIBILITIES }).notNull(),
    features: jsonb().$type<ProjectFeatures>().notNull(),
    leadId: uuid().references(() => users.id, { onDelete: 'set null' }),
    issueCounter: integer().notNull().default(0),
    sprintCounter: integer().notNull().default(0),
    archivedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: createdAt(),
  },
  (t) => [check('projects_key_check', sql`${t.key} ~ '^[A-Z][A-Z0-9]{1,9}$'`)],
);

export const projectMembers = pgTable(
  'project_members',
  {
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text({ enum: PROJECT_ROLES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] }), index().on(t.userId)],
);

export const statuses = pgTable(
  'statuses',
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    color: text().notNull(),
    category: text({ enum: STATUS_CATEGORIES }).notNull(),
    position: integer().notNull(),
  },
  (t) => [index().on(t.projectId)],
);

export const issueTypes = pgTable(
  'issue_types',
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    icon: text().notNull(),
    color: text().notNull(),
    level: text({ enum: ISSUE_LEVELS }).notNull(),
    position: integer().notNull(),
  },
  (t) => [index().on(t.projectId)],
);

export const labels = pgTable(
  'labels',
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    color: text().notNull(),
  },
  (t) => [uniqueIndex('labels_project_name_unique').on(t.projectId, sql`lower(${t.name})`)],
);

export const customFields = pgTable(
  'custom_fields',
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    type: text({ enum: CUSTOM_FIELD_TYPES }).notNull(),
    options: jsonb().$type<{ id: string; name: string; color?: string }[]>(),
    position: integer().notNull(),
  },
  (t) => [index().on(t.projectId)],
);

export const documents = pgTable('documents', {
  id: uuid().primaryKey().defaultRandom(),
  content: jsonb().$type<{ type: 'doc'; content?: unknown[] }>().notNull(),
  contentText: text().notNull().default(''),
  /** Cached checklist counters (taskItem nodes) for issue cards. */
  taskTotal: integer().notNull().default(0),
  taskDone: integer().notNull().default(0),
  ydoc: bytea(),
  version: integer().notNull().default(1),
  updatedAt: createdAt(),
  updatedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
});

export const pages = pgTable(
  'pages',
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    parentId: uuid().references((): AnyPgColumn => pages.id, { onDelete: 'set null' }),
    title: text().notNull(),
    icon: text(),
    position: integer().notNull().default(0),
    documentId: uuid()
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: createdAt(),
  },
  (t) => [index().on(t.projectId), index().on(t.parentId)],
);

export const sprints = pgTable(
  'sprints',
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    goal: text(),
    state: text({ enum: SPRINT_STATES }).notNull().default('planned'),
    startDate: date(),
    endDate: date(),
    startedAt: timestamp({ withTimezone: true }),
    completedAt: timestamp({ withTimezone: true }),
    startSnapshot: jsonb().$type<SprintSnapshot>(),
    report: jsonb(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.projectId),
    uniqueIndex('sprints_one_active_per_project')
      .on(t.projectId)
      .where(sql`${t.state} = 'active'`),
  ],
);

export const issues = pgTable(
  'issues',
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    number: integer().notNull(),
    typeId: uuid()
      .notNull()
      .references(() => issueTypes.id),
    statusId: uuid()
      .notNull()
      .references(() => statuses.id),
    parentId: uuid().references((): AnyPgColumn => issues.id, { onDelete: 'set null' }),
    sprintId: uuid().references(() => sprints.id, { onDelete: 'set null' }),
    assigneeId: uuid().references(() => users.id, { onDelete: 'set null' }),
    reporterId: uuid().references(() => users.id, { onDelete: 'set null' }),
    priority: text({ enum: PRIORITIES }).notNull().default('none'),
    estimate: integer(),
    rank: rankText().notNull(),
    title: text().notNull(),
    searchVector: tsvector(),
    documentId: uuid()
      .notNull()
      .references(() => documents.id),
    dueDate: date(),
    createdAt: createdAt(),
    updatedAt: createdAt(),
    completedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    uniqueIndex().on(t.projectId, t.number),
    uniqueIndex().on(t.projectId, t.rank),
    index().on(t.sprintId),
    index().on(t.assigneeId),
    index().on(t.parentId),
    index().on(t.statusId),
    index('issues_search_vector_idx').using('gin', t.searchVector),
  ],
);

export const issueLabels = pgTable(
  'issue_labels',
  {
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    labelId: uuid()
      .notNull()
      .references(() => labels.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.labelId] }), index().on(t.labelId)],
);

/** Typed storage for custom field values; exactly one of the value columns is set per row. */
export const issueFieldValues = pgTable(
  'issue_field_values',
  {
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    fieldId: uuid()
      .notNull()
      .references(() => customFields.id, { onDelete: 'cascade' }),
    textVal: text(),
    numVal: doublePrecision(),
    flagVal: boolean(),
    dayVal: date(),
    listVal: jsonb().$type<string[]>(),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.fieldId] }), index().on(t.fieldId)],
);

export const automationRules = pgTable(
  'automation_rules',
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    enabled: boolean().notNull().default(true),
    triggerEvent: text({ enum: AUTOMATION_TRIGGERS }).notNull(),
    triggerField: text(),
    actions: jsonb().$type<AutomationAction[]>().notNull(),
    lastError: text(),
    lastErrorAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.projectId)],
);

export const issueLinks = pgTable(
  'issue_links',
  {
    id: uuid().primaryKey().defaultRandom(),
    sourceId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    targetId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    type: text({ enum: LINK_TYPES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.sourceId, t.targetId, t.type), index().on(t.targetId)],
);

/** Explicit links between issues and wiki pages (complements derived document refs). */
export const issuePages = pgTable(
  'issue_pages',
  {
    id: uuid().primaryKey().defaultRandom(),
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    pageId: uuid()
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.issueId, t.pageId), index().on(t.pageId)],
);

export const comments = pgTable(
  'comments',
  {
    id: uuid().primaryKey().defaultRandom(),
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    authorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    body: jsonb().$type<{ type: 'doc'; content?: unknown[] }>().notNull(),
    internal: boolean().notNull().default(false),
    createdAt: createdAt(),
    editedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.issueId)],
);

export const activity = pgTable(
  'activity',
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    issueId: uuid().references(() => issues.id, { onDelete: 'cascade' }),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    action: text().notNull(),
    via: text(),
    payload: jsonb().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.issueId, t.createdAt), index().on(t.projectId, t.createdAt)],
);

export const issueWatchers = pgTable(
  'issue_watchers',
  {
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.userId] }), index().on(t.userId)],
);

export const attachments = pgTable(
  'attachments',
  {
    id: uuid().primaryKey().defaultRandom(),
    issueId: uuid().references(() => issues.id, { onDelete: 'cascade' }),
    pageId: uuid().references(() => pages.id, { onDelete: 'cascade' }),
    inline: boolean().notNull().default(false),
    commentId: uuid().references(() => comments.id, { onDelete: 'cascade' }),
    uploaderId: uuid().references(() => users.id, { onDelete: 'set null' }),
    filename: text().notNull(),
    contentType: text().notNull(),
    size: integer().notNull(),
    storageKey: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.issueId),
    index().on(t.pageId),
    check('attachments_one_owner', sql`num_nonnulls(${t.issueId}, ${t.pageId}) = 1`),
  ],
);

/** Entities referenced from a document or comment body (issue keys, @user mentions, page links). */
export const documentRefs = pgTable(
  'document_refs',
  {
    id: uuid().primaryKey().defaultRandom(),
    documentId: uuid().references(() => documents.id, { onDelete: 'cascade' }),
    commentId: uuid().references(() => comments.id, { onDelete: 'cascade' }),
    refType: text({ enum: ['issue', 'document', 'user'] }).notNull(),
    refId: uuid().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.refType, t.refId),
    index().on(t.documentId),
    index().on(t.commentId),
    check('document_refs_one_container', sql`(${t.documentId} is not null) <> (${t.commentId} is not null)`),
  ],
);

export const trashItems = pgTable(
  'trash_items',
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: text({ enum: ['issue', 'page'] }).notNull(),
    title: text().notNull(),
    label: text().notNull(),
    deletedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    deletedAt: createdAt(),
    snapshot: jsonb().notNull(),
    storageKeys: jsonb().$type<string[]>().notNull().default([]),
  },
  (t) => [
    index('trash_items_project_deleted_at_idx').on(t.projectId, sql`${t.deletedAt} desc`),
    check('trash_items_kind_check', sql`${t.kind} in ('issue', 'page')`),
  ],
);

export const pageVersions = pgTable(
  'page_versions',
  {
    id: uuid().primaryKey().defaultRandom(),
    pageId: uuid()
      .notNull()
      .references(() => pages.id, { onDelete: 'cascade' }),
    title: text().notNull(),
    content: jsonb().notNull(),
    contentHash: text().notNull(),
    authorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    via: text(),
    createdAt: createdAt(),
  },
  (t) => [index('page_versions_page_created_at_idx').on(t.pageId, sql`${t.createdAt} desc`)],
);

export const dueReminders = pgTable(
  'due_reminders',
  {
    issueId: uuid()
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    kind: text({ enum: ['soon', 'overdue'] }).notNull(),
    dueDate: date().notNull(),
    sentAt: createdAt(),
  },
  (t) => [uniqueIndex('due_reminders_unique').on(t.issueId, t.kind, t.dueDate)],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    actorId: uuid().references(() => users.id, { onDelete: 'set null' }),
    type: text({
      enum: ['mention', 'comment', 'assigned', 'issue.updated', 'due.soon', 'due.overdue'],
    }).notNull(),
    issueId: uuid().references(() => issues.id, { onDelete: 'cascade' }),
    commentId: uuid().references(() => comments.id, { onDelete: 'cascade' }),
    data: jsonb().notNull().default({}),
    readAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.userId, t.readAt, t.createdAt)],
);

export const views = pgTable(
  'views',
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    ownerId: uuid().references(() => users.id, { onDelete: 'cascade' }),
    /** Identifies views created by project templates ('board', 'backlog', 'all', ...). */
    systemKey: text(),
    name: text().notNull(),
    layout: text({ enum: VIEW_LAYOUTS }).notNull(),
    query: jsonb().$type<ViewQuery>().notNull(),
    display: jsonb().$type<ViewDisplay>().notNull(),
    position: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.projectId)],
);

export const apiTokens = pgTable(
  'api_tokens',
  {
    id: uuid().primaryKey().defaultRandom(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    tokenHash: text().notNull().unique(),
    prefix: text().notNull(),
    scope: text({ enum: ['read', 'write'] })
      .notNull()
      .default('write'),
    agent: boolean().notNull().default(false),
    expiresAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    lastUsedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.userId), check('api_tokens_scope_check', sql`${t.scope} in ('read', 'write')`)],
);

export const webhooks = pgTable(
  'webhooks',
  {
    id: uuid().primaryKey().defaultRandom(),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    url: text().notNull(),
    secret: text().notNull(),
    events: jsonb().$type<string[]>().notNull(),
    enabled: boolean().notNull().default(true),
    createdBy: uuid().references(() => users.id, { onDelete: 'set null' }),
    lastDeliveryAt: timestamp({ withTimezone: true }),
    lastStatus: integer(),
    lastError: text(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.projectId)],
);

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: uuid().primaryKey().defaultRandom(),
    webhookId: uuid()
      .notNull()
      .references(() => webhooks.id, { onDelete: 'cascade' }),
    event: text().notNull(),
    payload: jsonb().notNull(),
    status: text({ enum: ['pending', 'success', 'failed'] }).notNull(),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp({ withTimezone: true }),
    lastAttemptAt: timestamp({ withTimezone: true }),
    responseStatus: integer(),
    error: text(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.webhookId, t.createdAt), index().on(t.nextAttemptAt)],
);

export type SprintSnapshot = {
  issues: { id: string; estimate: number | null; done: boolean }[];
};

export type UserRow = typeof users.$inferSelect;
export type InvitationRow = typeof invitations.$inferSelect;
export type ProjectRow = typeof projects.$inferSelect;
export type StatusRow = typeof statuses.$inferSelect;
export type IssueTypeRow = typeof issueTypes.$inferSelect;
export type LabelRow = typeof labels.$inferSelect;
export type SprintRow = typeof sprints.$inferSelect;
export type PageRow = typeof pages.$inferSelect;
export type IssueRow = typeof issues.$inferSelect;
export type ViewRow = typeof views.$inferSelect;
export type CommentRow = typeof comments.$inferSelect;
export type NotificationRow = typeof notifications.$inferSelect;
export type AttachmentRow = typeof attachments.$inferSelect;
export type DocumentRefRow = typeof documentRefs.$inferSelect;
export type TrashItemRow = typeof trashItems.$inferSelect;
