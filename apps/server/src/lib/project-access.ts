import { canProject, type ProjectAction, type ProjectRole } from '@app/shared';
import { and, eq, inArray, isNotNull, or, type SQL, sql } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { Db, Tx } from '../db/client.ts';
import {
  activity,
  comments,
  issues,
  pages,
  projectMembers,
  projects,
  type ProjectRow,
  type UserRow,
  users,
} from '../db/schema.ts';
import { requireAuth } from './auth.ts';
import { AppError } from './errors.ts';

/**
 * Effective project role:
 * - workspace admins are project admins everywhere;
 * - explicit members get their role (guests are capped at `member`);
 * - non-guest users get `member` in projects visible to the whole workspace;
 * - everyone else has no access.
 */
export function effectiveRole(
  user: UserRow,
  project: Pick<ProjectRow, 'visibility'>,
  memberRole: ProjectRole | null,
): ProjectRole | null {
  if (user.workspaceRole === 'admin') return 'admin';
  if (memberRole) return user.workspaceRole === 'guest' && memberRole === 'admin' ? 'member' : memberRole;
  if (user.workspaceRole !== 'guest' && project.visibility === 'workspace') return 'member';
  return null;
}

/** SQL condition selecting projects the user can access. */
export function accessibleProjectsCondition(user: UserRow): SQL | undefined {
  if (user.workspaceRole === 'admin') return undefined;
  const memberOf = inArray(
    projects.id,
    sql`(select ${projectMembers.projectId} from ${projectMembers} where ${projectMembers.userId} = ${user.id})`,
  );
  return user.workspaceRole === 'guest' ? memberOf : or(eq(projects.visibility, 'workspace'), memberOf);
}

export type ProjectAccess = { project: ProjectRow; role: ProjectRole; user: UserRow };

export async function loadProjectAccess(db: Db | Tx, user: UserRow, where: SQL): Promise<ProjectAccess> {
  const [row] = await db
    .select({ project: projects, memberRole: projectMembers.role })
    .from(projects)
    .leftJoin(
      projectMembers,
      and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, user.id)),
    )
    .where(where)
    .limit(1);
  const role = row ? effectiveRole(user, row.project, row.memberRole) : null;
  // Projects without access look the same as missing ones, so their existence isn't revealed.
  if (!row || !role) throw new AppError('NOT_FOUND');
  return { project: row.project, role, user };
}

export function assertProjectWritable(project: Pick<ProjectRow, 'archivedAt'>) {
  if (project.archivedAt) throw new AppError('PROJECT_ARCHIVED');
}

export async function requireProject(
  request: FastifyRequest,
  where: { key: string } | { id: string },
  action: ProjectAction,
  options: { allowArchived?: boolean } = {},
): Promise<ProjectAccess> {
  const { user } = requireAuth(request);
  const condition = 'key' in where ? eq(projects.key, where.key.toUpperCase()) : eq(projects.id, where.id);
  const access = await loadProjectAccess(request.server.db, user, condition);
  if (!canProject(access.role, action)) throw new AppError('FORBIDDEN');
  if (!options.allowArchived && action !== 'project.view') assertProjectWritable(access.project);
  return access;
}

/** Users who can access the project (assignable, mentionable). Inactive explicit members are included for display. */
export async function projectPeople(db: Db | Tx, project: Pick<ProjectRow, 'id' | 'visibility'>) {
  const isMember = sql`exists (select 1 from ${projectMembers} where ${projectMembers.projectId} = ${project.id} and ${projectMembers.userId} = ${users.id})`;
  const hasAccess =
    project.visibility === 'workspace'
      ? or(sql`${users.workspaceRole} <> 'guest'`, isMember)
      : or(eq(users.workspaceRole, 'admin'), isMember);
  const issueHistory = sql`exists (
    select 1 from ${issues}
    where ${issues.projectId} = ${project.id}
      and (${issues.assigneeId} = ${users.id} or ${issues.reporterId} = ${users.id})
  )`;
  const commentHistory = sql`exists (
    select 1 from ${comments}
    inner join ${issues} on ${issues.id} = ${comments.issueId}
    where ${issues.projectId} = ${project.id} and ${comments.authorId} = ${users.id}
  )`;
  const activityHistory = sql`exists (
    select 1 from ${activity}
    where ${activity.projectId} = ${project.id} and ${activity.actorId} = ${users.id}
  )`;
  const pageHistory = sql`exists (
    select 1 from ${pages}
    where ${pages.projectId} = ${project.id} and ${pages.createdBy} = ${users.id}
  )`;
  const deletedWithHistory = and(
    isNotNull(users.deletedAt),
    or(issueHistory, commentHistory, activityHistory, pageHistory),
  );
  return db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      isActive: users.isActive,
      deleted: sql<boolean>`${users.deletedAt} is not null`,
    })
    .from(users)
    .where(or(and(eq(users.isActive, true), hasAccess), isMember, deletedWithHistory))
    .orderBy(users.name);
}

export async function assertAssignable(db: Db | Tx, project: ProjectRow, userId: string) {
  const people = await projectPeople(db, project);
  if (!people.some((p) => p.id === userId && p.isActive))
    throw new AppError('INVALID_REFERENCE', { field: 'assignee' });
}

/** Serializes writes that depend on project-wide state (issue numbers, ranks). */
export async function lockProject(tx: Tx, projectId: string) {
  await tx.execute(sql`select 1 from ${projects} where ${projects.id} = ${projectId} for update`);
}
