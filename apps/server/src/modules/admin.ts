import { updateStatusSchema } from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { requireWorkspacePermission } from '../lib/auth.ts';

export const adminRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/admin/update-status', { schema: { response: { 200: updateStatusSchema } } }, async (request) => {
    // Same guard as the /admin web page and the user/invitation management routes.
    requireWorkspacePermission(request, 'users.manage');
    const { update, checkedAt } = app.updateChecker.status();
    return {
      currentVersion: app.config.APP_VERSION,
      disabled: !app.config.UPDATE_CHECK,
      checkedAt,
      update,
    };
  });
};
