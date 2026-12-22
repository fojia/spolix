import {
  addMemberInputSchema,
  canWorkspace,
  createProjectInputSchema,
  type ProjectDetails,
  projectDetailsSchema,
  projectSchema,
  updateMemberInputSchema,
  updateProjectInputSchema,
} from '@app/shared';
import { and, asc, eq, inArray, ne, or } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db/client.ts';
import {
  attachments,
  documentRefs,
  documents,
  issues,
  issueTypes,
  labels,
  pages,
  projectMembers,
  type ProjectRow,
  projects,
  sprints,
  statuses,
  trashItems,
  users,
  views,
} from '../db/schema.ts';
import { requireAuth, requireSession } from '../lib/auth.ts';
import { projectFields, toFieldDto } from '../lib/custom-fields.ts';
import { toProjectDto, toSprintDto } from '../lib/dto.ts';
import { AppError } from '../lib/errors.ts';
import { deleteStoredObjects } from '../lib/storage.ts';
import {
  accessibleProjectsCondition,
  effectiveRole,
  lockProject,
  projectPeople,
  requireProject,
} from '../lib/project-access.ts';
import {
  applyTemplate,
  boardDefault,
  createSystemViews,
  KANBAN_BOARD,
  SCRUM_BOARD,
  TEMPLATE_FEATURES,
} from '../lib/templates.ts';
import { getWorkspace } from './workspace.ts';

const keyParams = z.object({ key: z.string().min(1).max(10) });
const memberParams = keyParams.extend({ userId: z.uuid() });

export async function loadProjectDetails(
  db: Db,
  project: ProjectRow,
  myRole: ProjectDetails['project']['myRole'],
) {
  const [statusRows, typeRows, labelRows, memberRows, people, sprintRows, fieldRows] = await Promise.all([
    db.select().from(statuses).where(eq(statuses.projectId, project.id)).orderBy(asc(statuses.position)),
    db
      .select()
      .from(issueTypes)
      .where(eq(issueTypes.projectId, project.id))
      .orderBy(asc(issueTypes.position)),
    db.select().from(labels).where(eq(labels.projectId, project.id)).orderBy(asc(labels.name)),
    db
      .select({ userId: projectMembers.userId, role: projectMembers.role })
      .from(projectMembers)
      .where(eq(projectMembers.projectId, project.id)),
    projectPeople(db, project),
    db
      .select()
      .from(sprints)
      .where(and(eq(sprints.projectId, project.id), ne(sprints.state, 'closed')))
      .orderBy(asc(sprints.createdAt)),
    projectFields(db, project.id),
  ]);
  return {
    project: toProjectDto(project, myRole),
    statuses: statusRows,
    issueTypes: typeRows,
    labels: labelRows,
    members: memberRows,
    people,
    sprints: sprintRows.map(toSprintDto),
    fields: fieldRows.map(toFieldDto),
  };
}

export const projectsRoutes: FastifyPluginAsyncZod = async (app) => {
  const changed = (projectKey: string) => app.events.publish({ type: 'project.changed', projectKey });

  app.get(
    '/projects',
    { schema: { response: { 200: z.object({ projects: z.array(projectSchema) }) } } },
    async (request) => {
      const { user } = requireAuth(request);
      const rows = await app.db
        .select({ project: projects, memberRole: projectMembers.role })
        .from(projects)
        .leftJoin(
          projectMembers,
          and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, user.id)),
        )
        .where(accessibleProjectsCondition(user))
        .orderBy(asc(projects.name));
      return {
        projects: rows.map((r) => toProjectDto(r.project, effectiveRole(user, r.project, r.memberRole)!)),
      };
    },
  );

  app.post(
    '/projects',
    { schema: { body: createProjectInputSchema, response: { 200: projectSchema } } },
    async (request) => {
      const { user } = requireAuth(request);
      if (!canWorkspace(user.workspaceRole, 'projects.create')) throw new AppError('FORBIDDEN');
      const { template, ...input } = request.body;
      const ws = await getWorkspace(app.db);
      const project = await app.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(projects)
          .values({ ...input, features: TEMPLATE_FEATURES[template], leadId: user.id })
          .onConflictDoNothing({ target: projects.key })
          .returning();
        if (!row) throw new AppError('PROJECT_KEY_TAKEN');
        await tx.insert(projectMembers).values({ projectId: row.id, userId: user.id, role: 'admin' });
        await applyTemplate(tx, row.id, template, ws?.defaultLocale ?? 'en');
        return row;
      });
      return toProjectDto(project, 'admin');
    },
  );

  app.get(
    '/projects/:key',
    { schema: { params: keyParams, response: { 200: projectDetailsSchema } } },
    async (request) => {
      const { project, role } = await requireProject(request, request.params, 'project.view');
      return loadProjectDetails(app.db, project, role);
    },
  );

  app.patch(
    '/projects/:key',
    { schema: { params: keyParams, body: updateProjectInputSchema, response: { 200: projectSchema } } },
    async (request) => {
      const { project, role } = await requireProject(request, request.params, 'project.manage', {
        allowArchived: request.body.archived === false,
      });
      const { archived, features, ...rest } = request.body;
      const nextFeatures = { ...project.features, ...features };
      const updated = await app.db.transaction(async (tx) => {
        if (rest.leadId) {
          const people = await projectPeople(tx, project);
          if (!people.some((p) => p.id === rest.leadId && p.isActive))
            throw new AppError('INVALID_REFERENCE', { field: 'lead' });
        }
        const [row] = await tx
          .update(projects)
          .set({
            ...rest,
            features: nextFeatures,
            ...(archived !== undefined && {
              archivedAt: archived ? (project.archivedAt ?? new Date()) : null,
            }),
            updatedAt: new Date(),
          })
          .where(eq(projects.id, project.id))
          .returning();
        if (nextFeatures.sprints && !project.features.sprints) {
          const existing = await tx
            .select({ key: views.systemKey })
            .from(views)
            .where(eq(views.projectId, project.id));
          const ws = await getWorkspace(tx);
          await createSystemViews(
            tx,
            project.id,
            ws?.defaultLocale ?? 'en',
            nextFeatures,
            existing.flatMap((v) => (v.key ? [v.key] : [])),
          );
        }
        if (nextFeatures.sprints !== project.features.sprints) {
          // Re-scope the default board to the new mode, but only while it is
          // still untouched (admins may have customized its query/display).
          const [board] = await tx
            .select()
            .from(views)
            .where(and(eq(views.projectId, project.id), eq(views.systemKey, 'board')));
          if (board) {
            const from = project.features.sprints ? SCRUM_BOARD : KANBAN_BOARD;
            const to = boardDefault(nextFeatures);
            if (
              isDeepStrictEqual(board.query, from.query) &&
              isDeepStrictEqual(board.display, from.display)
            ) {
              await tx
                .update(views)
                .set({ query: to.query, display: to.display })
                .where(eq(views.id, board.id));
            }
          }
        }
        return row!;
      });
      changed(project.key);
      if (
        updated.visibility !== project.visibility ||
        (archived !== undefined && archived !== Boolean(project.archivedAt))
      )
        app.events.revoke({ projectId: project.id });
      return toProjectDto(updated, role);
    },
  );

  app.delete(
    '/projects/:key',
    {
      schema: {
        params: keyParams,
        body: z.object({ confirmKey: z.string() }),
      },
    },
    async (request, reply) => {
      const { user } = requireSession(request);
      if (!canWorkspace(user.workspaceRole, 'workspace.manage')) throw new AppError('FORBIDDEN');
      const { project } = await requireProject(request, request.params, 'project.view', {
        allowArchived: true,
      });
      if (!project.archivedAt) throw new AppError('PROJECT_NOT_ARCHIVED');
      if (request.body.confirmKey !== project.key)
        throw new AppError('VALIDATION_ERROR', { field: 'confirmKey' });

      const deleted = await app.db.transaction(async (tx) => {
        await lockProject(tx, project.id);
        const issueRows = await tx
          .select({ id: issues.id, documentId: issues.documentId })
          .from(issues)
          .where(eq(issues.projectId, project.id));
        const pageRows = await tx
          .select({ id: pages.id, documentId: pages.documentId })
          .from(pages)
          .where(eq(pages.projectId, project.id));
        const issueIds = issueRows.map((row) => row.id);
        const pageIds = pageRows.map((row) => row.id);
        const documentIds = [...new Set([...issueRows, ...pageRows].map((row) => row.documentId))];
        const attachmentRows =
          issueIds.length || pageIds.length
            ? await tx
                .select({ storageKey: attachments.storageKey })
                .from(attachments)
                .where(
                  or(
                    issueIds.length ? inArray(attachments.issueId, issueIds) : undefined,
                    pageIds.length ? inArray(attachments.pageId, pageIds) : undefined,
                  ),
                )
            : [];

        const trashRows = await tx
          .select({ storageKeys: trashItems.storageKeys })
          .from(trashItems)
          .where(eq(trashItems.projectId, project.id));

        // document_refs.refId is polymorphic and has no database FK. Rows belonging to
        // other projects' documents/comments must not keep pointing at deleted targets.
        if (issueIds.length)
          await tx
            .delete(documentRefs)
            .where(and(eq(documentRefs.refType, 'issue'), inArray(documentRefs.refId, issueIds)));
        if (documentIds.length)
          await tx
            .delete(documentRefs)
            .where(and(eq(documentRefs.refType, 'document'), inArray(documentRefs.refId, documentIds)));

        await tx.delete(projects).where(eq(projects.id, project.id));
        if (documentIds.length) await tx.delete(documents).where(inArray(documents.id, documentIds));
        return {
          storageKeys: [
            ...attachmentRows.map((row) => row.storageKey),
            ...trashRows.flatMap((row) => row.storageKeys),
          ],
        };
      });

      await deleteStoredObjects(app.storage, deleted.storageKeys, (key, error) =>
        request.log.warn({ err: error, key }, 'failed to delete attachment object'),
      );
      changed(project.key);
      app.events.revoke({ projectId: project.id });
      return reply.status(204).send();
    },
  );

  app.post(
    '/projects/:key/members',
    { schema: { params: keyParams, body: addMemberInputSchema } },
    async (request, reply) => {
      const { project } = await requireProject(request, request.params, 'project.manage', {
        allowArchived: true,
      });
      const { userId, role } = request.body;
      const [user] = await app.db.select().from(users).where(eq(users.id, userId));
      if (!user || !user.isActive) throw new AppError('INVALID_REFERENCE', { field: 'user' });
      if (user.workspaceRole === 'guest' && role === 'admin') throw new AppError('GUEST_ROLE_LIMIT');
      await app.db
        .insert(projectMembers)
        .values({ projectId: project.id, userId, role })
        .onConflictDoUpdate({ target: [projectMembers.projectId, projectMembers.userId], set: { role } });
      changed(project.key);
      app.events.revoke({ projectId: project.id });
      return reply.status(204).send();
    },
  );

  app.patch(
    '/projects/:key/members/:userId',
    { schema: { params: memberParams, body: updateMemberInputSchema } },
    async (request, reply) => {
      const { project } = await requireProject(request, request.params, 'project.manage', {
        allowArchived: true,
      });
      const [user] = await app.db.select().from(users).where(eq(users.id, request.params.userId));
      if (user?.workspaceRole === 'guest' && request.body.role === 'admin')
        throw new AppError('GUEST_ROLE_LIMIT');
      const updated = await app.db
        .update(projectMembers)
        .set({ role: request.body.role })
        .where(
          and(eq(projectMembers.projectId, project.id), eq(projectMembers.userId, request.params.userId)),
        )
        .returning();
      if (!updated.length) throw new AppError('NOT_FOUND');
      changed(project.key);
      app.events.revoke({ projectId: project.id });
      return reply.status(204).send();
    },
  );

  app.delete(
    '/projects/:key/members/:userId',
    { schema: { params: memberParams } },
    async (request, reply) => {
      const { project } = await requireProject(request, request.params, 'project.manage', {
        allowArchived: true,
      });
      await app.db
        .delete(projectMembers)
        .where(
          and(eq(projectMembers.projectId, project.id), eq(projectMembers.userId, request.params.userId)),
        );
      changed(project.key);
      app.events.revoke({ projectId: project.id });
      return reply.status(204).send();
    },
  );
};
