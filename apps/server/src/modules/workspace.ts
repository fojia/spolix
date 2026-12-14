import { meSchema, type Me, SUPPORTED_LOCALES } from '@app/shared';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db, Tx } from '../db/client.ts';
import { type UserRow, workspace } from '../db/schema.ts';
import { requireWorkspacePermission } from '../lib/auth.ts';
import { toUserDto } from '../lib/dto.ts';
import { AppError } from '../lib/errors.ts';

export async function getWorkspace(db: Db | Tx) {
  const [row] = await db.select().from(workspace).limit(1);
  return row ?? null;
}

export async function buildMe(db: Db | Tx, user: UserRow): Promise<Me> {
  const ws = await getWorkspace(db);
  if (!ws) throw new AppError('SETUP_REQUIRED');
  return {
    user: { ...toUserDto(user), emailNotifications: user.emailNotifications },
    workspace: { name: ws.name, defaultLocale: ws.defaultLocale, timeZone: ws.timeZone },
  };
}

export const workspaceRoutes: FastifyPluginAsyncZod = async (app) => {
  app.patch(
    '/workspace',
    {
      schema: {
        body: z.object({
          name: z.string().trim().min(1).max(100).optional(),
          defaultLocale: z.enum(SUPPORTED_LOCALES).optional(),
          timeZone: z.string().trim().min(1).max(100).optional(),
        }),
        response: { 200: meSchema.shape.workspace },
      },
    },
    async (request) => {
      requireWorkspacePermission(request, 'workspace.manage');
      const ws = await getWorkspace(app.db);
      if (!ws) throw new AppError('SETUP_REQUIRED');
      const dto = (row: NonNullable<typeof ws>) => ({
        name: row.name,
        defaultLocale: row.defaultLocale,
        timeZone: row.timeZone,
      });
      if (Object.keys(request.body).length === 0) return dto(ws);
      if (
        request.body.timeZone !== undefined &&
        request.body.timeZone !== 'UTC' &&
        !Intl.supportedValuesOf('timeZone').includes(request.body.timeZone)
      )
        throw new AppError('VALIDATION_ERROR', { field: 'timeZone' });
      const [updated] = await app.db
        .update(workspace)
        .set(request.body)
        .where(eq(workspace.id, ws.id))
        .returning();
      return dto(updated!);
    },
  );
};
