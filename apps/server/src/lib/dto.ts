import type { Comment, Invitation, Issue, Project, ProjectRole, Sprint, User, View } from '@app/shared';
import type { CommentRow, InvitationRow, ProjectRow, SprintRow, UserRow, ViewRow } from '../db/schema.ts';

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function toUserDto(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    locale: row.locale,
    workspaceRole: row.workspaceRole,
    isActive: row.isActive,
    deleted: row.deletedAt !== null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toInvitationDto(row: InvitationRow): Invitation {
  return {
    id: row.id,
    email: row.email,
    workspaceRole: row.workspaceRole,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export function toProjectDto(row: ProjectRow, myRole: ProjectRole): Project {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description,
    visibility: row.visibility,
    features: row.features,
    leadId: row.leadId,
    archivedAt: iso(row.archivedAt),
    createdAt: row.createdAt.toISOString(),
    myRole,
  };
}

export function toSprintDto(row: SprintRow): Sprint {
  return {
    id: row.id,
    name: row.name,
    goal: row.goal,
    state: row.state,
    startDate: row.startDate,
    endDate: row.endDate,
    startedAt: iso(row.startedAt),
    completedAt: iso(row.completedAt),
    report: row.report ?? null,
  };
}

export function toViewDto(row: ViewRow): View {
  return {
    id: row.id,
    name: row.name,
    layout: row.layout,
    query: row.query,
    display: row.display,
    isSystem: row.systemKey !== null,
    isPersonal: row.ownerId !== null,
    position: row.position,
  };
}

export function toCommentDto(row: CommentRow): Comment {
  return {
    id: row.id,
    authorId: row.authorId,
    body: row.body,
    internal: row.internal,
    createdAt: row.createdAt.toISOString(),
    editedAt: iso(row.editedAt),
  };
}

export type IssueRecord = Omit<Issue, 'createdAt' | 'updatedAt' | 'completedAt'> & {
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
};

export function toIssueDto(row: IssueRecord): Issue {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    completedAt: iso(row.completedAt),
  };
}
