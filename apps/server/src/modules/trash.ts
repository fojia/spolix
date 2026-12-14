import { trashListSchema, trashRestoreResultSchema } from '@app/shared';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { trashItems, users } from '../db/schema.ts';
import { AppError } from '../lib/errors.ts';
import { lockProject, requireProject } from '../lib/project-access.ts';
import { deleteStoredObjects } from '../lib/storage.ts';
import { restoreTrashItem } from '../lib/trash.ts';

const trashParams = z.object({ key: z.string().min(1).max(10), id: z.uuid() });
const keyParams = z.object({ key: z.string().min(1).max(10) });

export const trashRoutes: FastifyPluginAsyncZod = async (app) => {
  const purgeAt = (deletedAt: Date) =>
    new Date(deletedAt.getTime() + app.config.TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

  app.get(
    '/projects/:key/trash',
    { schema: { params: keyParams, response: { 200: trashListSchema } } },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'issues.write', {
        allowArchived: true,
      });
      const rows = await app.db
        .select({
          id: trashItems.id,
          kind: trashItems.kind,
          title: trashItems.title,
          label: trashItems.label,
          deletedAt: trashItems.deletedAt,
          deletedById: users.id,
          deletedByName: users.name,
          deletedByDeleted: users.deletedAt,
        })
        .from(trashItems)
        .leftJoin(users, eq(users.id, trashItems.deletedBy))
        .where(eq(trashItems.projectId, project.id))
        .orderBy(desc(trashItems.deletedAt));
      return {
        items: rows.map((row) => ({
          id: row.id,
          kind: row.kind,
          title: row.title,
          label: row.label,
          deletedBy: row.deletedById
            ? { id: row.deletedById, name: row.deletedByName!, deleted: row.deletedByDeleted !== null }
            : null,
          deletedAt: row.deletedAt.toISOString(),
          purgeAt: purgeAt(row.deletedAt),
        })),
      };
    },
  );

  app.post(
    '/projects/:key/trash/:id/restore',
    { schema: { params: trashParams, response: { 200: trashRestoreResultSchema } } },
    async (request) => {
      const { project, user } = await requireProject(request, request.params, 'issues.write');
      const result = await app.db.transaction(async (tx) => {
        await lockProject(tx, project.id);
        const [item] = await tx
          .select()
          .from(trashItems)
          .where(and(eq(trashItems.id, request.params.id), eq(trashItems.projectId, project.id)))
          .limit(1);
        if (!item) throw new AppError('NOT_FOUND');
        return restoreTrashItem(tx, project, user.id, item);
      });
      if (result.kind === 'issue' && result.issueId) {
        app.events.publish({
          type: 'issue.changed',
          projectKey: project.key,
          issueId: result.issueId,
          created: true,
        });
      } else {
        app.events.publish({ type: 'project.changed', projectKey: project.key });
      }
      return result;
    },
  );

  app.delete('/projects/:key/trash/:id', { schema: { params: trashParams } }, async (request, reply) => {
    const { project } = await requireProject(request, request.params, 'project.manage', {
      allowArchived: true,
    });
    const storageKeys = await app.db.transaction(async (tx) => {
      const [item] = await tx
        .delete(trashItems)
        .where(and(eq(trashItems.id, request.params.id), eq(trashItems.projectId, project.id)))
        .returning({ storageKeys: trashItems.storageKeys });
      if (!item) throw new AppError('NOT_FOUND');
      return item.storageKeys;
    });
    await deleteStoredObjects(app.storage, storageKeys, (key, error) =>
      request.log.warn({ err: error, key }, 'failed to delete purged trash object'),
    );
    return reply.status(204).send();
  });
};
