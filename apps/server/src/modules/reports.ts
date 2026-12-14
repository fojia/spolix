import { cumulativeFlowSchema, velocityReportSchema } from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { cumulativeFlow, velocity } from '../lib/reports.ts';
import { requireProject } from '../lib/project-access.ts';
import { getWorkspace } from './workspace.ts';

const keyParams = z.object({ key: z.string().min(1).max(10) });

export const reportsRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/projects/:key/reports/velocity',
    { schema: { params: keyParams, response: { 200: velocityReportSchema } } },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.view');
      return velocity(app.db, project.id);
    },
  );

  app.get(
    '/projects/:key/reports/cumulative-flow',
    {
      schema: {
        params: keyParams,
        querystring: z.object({ days: z.coerce.number().int().min(7).max(180).default(90) }),
        response: { 200: cumulativeFlowSchema },
      },
    },
    async (request) => {
      const { project } = await requireProject(request, request.params, 'project.view');
      const ws = await getWorkspace(app.db);
      return { days: await cumulativeFlow(app.db, project.id, request.query.days, ws?.timeZone ?? 'UTC') };
    },
  );
};
