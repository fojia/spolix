import {
  markNotificationsReadInputSchema,
  NOTIFICATION_TYPES,
  notificationListSchema,
  unreadCountSchema,
} from '@app/shared';
import { and, desc, eq, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { issues, notifications, projects, users, type UserRow } from '../db/schema.ts';
import { requireAuth } from '../lib/auth.ts';
import { AppError } from '../lib/errors.ts';
import { accessibleProjectsCondition } from '../lib/project-access.ts';

const actors = alias(users, 'actors');
const LIST_LIMIT = 100;

/** Hides notifications whose issue's project the user can no longer access. */
function visibilityCondition(user: UserRow): SQL | undefined {
  if (user.workspaceRole === 'admin') return undefined;
  return or(
    isNull(notifications.issueId),
    inArray(
      notifications.issueId,
      sql`(select ${issues.id} from ${issues} inner join ${projects} on ${projects.id} = ${issues.projectId} where ${accessibleProjectsCondition(user)})`,
    ),
  );
}

export const notificationsRoutes: FastifyPluginAsyncZod = async (app) => {
  const listQuery = () =>
    app.db
      .select({
        id: notifications.id,
        type: notifications.type,
        actorId: notifications.actorId,
        actorName: actors.name,
        actorDeleted: actors.deletedAt,
        issueId: notifications.issueId,
        issueKey: sql<string | null>`${projects.key} || '-' || ${issues.number}`,
        issueTitle: issues.title,
        projectKey: projects.key,
        commentId: notifications.commentId,
        data: notifications.data,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .leftJoin(actors, eq(actors.id, notifications.actorId))
      .leftJoin(issues, eq(issues.id, notifications.issueId))
      .leftJoin(projects, eq(projects.id, issues.projectId));

  app.get(
    '/notifications',
    {
      schema: {
        querystring: z.object({
          type: z.enum(NOTIFICATION_TYPES).optional(),
          unread: z.enum(['true', 'false']).optional(),
          before: z.string().optional(),
          limit: z.coerce.number().int().min(1).max(LIST_LIMIT).default(LIST_LIMIT),
        }),
        response: { 200: notificationListSchema },
      },
    },
    async (request) => {
      const { user } = requireAuth(request);
      const { type, unread, before, limit } = request.query;

      // Cursor: '<createdAt ISO>' or '<createdAt ISO>~<id>' for an exact boundary.
      let beforeDate: Date | undefined;
      let beforeId: string | undefined;
      if (before) {
        const [iso, idPart] = before.split('~');
        beforeDate = new Date(iso ?? '');
        if (Number.isNaN(beforeDate.getTime())) throw new AppError('VALIDATION_ERROR', { field: 'before' });
        if (idPart !== undefined) {
          const parsed = z.uuid().safeParse(idPart);
          if (!parsed.success) throw new AppError('VALIDATION_ERROR', { field: 'before' });
          beforeId = parsed.data;
        }
      }

      const conditions = [eq(notifications.userId, user.id), visibilityCondition(user)];
      if (type) conditions.push(eq(notifications.type, type));
      if (unread === 'true') conditions.push(isNull(notifications.readAt));
      if (unread === 'false') conditions.push(isNotNull(notifications.readAt));
      if (beforeDate)
        conditions.push(
          beforeId
            ? sql`(${notifications.createdAt}, ${notifications.id}) < (${beforeDate}, ${beforeId}::uuid)`
            : lt(notifications.createdAt, beforeDate),
        );

      const [rows, [count]] = await Promise.all([
        listQuery()
          .where(and(...conditions))
          .orderBy(desc(notifications.createdAt), desc(notifications.id))
          .limit(limit + 1),
        app.db
          .select({ count: sql<number>`count(*)::int` })
          .from(notifications)
          .where(
            and(eq(notifications.userId, user.id), isNull(notifications.readAt), visibilityCondition(user)),
          ),
      ]);
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      const nextBefore = rows.length > limit && last ? `${last.createdAt.toISOString()}~${last.id}` : null;
      return {
        notifications: page.map((row) => ({
          id: row.id,
          type: row.type,
          actorId: row.actorId,
          actorName: row.actorName ?? null,
          actorDeleted: row.actorDeleted !== null,
          issueId: row.issueId,
          issueKey: row.issueKey ?? null,
          issueTitle: row.issueTitle ?? null,
          projectKey: row.projectKey ?? null,
          commentId: row.commentId,
          data: row.data,
          readAt: row.readAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
        })),
        unread: count?.count ?? 0,
        nextBefore,
      };
    },
  );

  app.get(
    '/notifications/unread-count',
    { schema: { response: { 200: unreadCountSchema } } },
    async (request) => {
      const { user } = requireAuth(request);
      const [row] = await app.db
        .select({ count: sql<number>`count(*)::int` })
        .from(notifications)
        .where(
          and(eq(notifications.userId, user.id), isNull(notifications.readAt), visibilityCondition(user)),
        );
      return { count: row?.count ?? 0 };
    },
  );

  app.post(
    '/notifications/read',
    { schema: { body: markNotificationsReadInputSchema, response: { 200: unreadCountSchema } } },
    async (request) => {
      const { user } = requireAuth(request);
      const { ids } = request.body;
      await app.db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.userId, user.id),
            isNull(notifications.readAt),
            ids?.length ? inArray(notifications.id, ids) : undefined,
          ),
        );
      const [row] = await app.db
        .select({ count: sql<number>`count(*)::int` })
        .from(notifications)
        .where(
          and(eq(notifications.userId, user.id), isNull(notifications.readAt), visibilityCondition(user)),
        );
      return { count: row?.count ?? 0 };
    },
  );
};
