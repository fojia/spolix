import { IMPORT_MAX_CHARS } from '@app/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError } from '../lib/errors.ts';
import { importJiraCsv, importTrello, type ImportResult } from '../lib/import.ts';
import { requireProject } from '../lib/project-access.ts';

const keyParams = z.object({ key: z.string().min(1).max(10) });
/** JSON escaping and multi-byte UTF-8 can roughly double the encoded import size. */
const IMPORT_BODY_LIMIT = 128 * 1024 * 1024;
const importInputSchema = z.object({
  source: z.enum(['jira-csv', 'trello']),
  /** Raw file content: CSV text for jira-csv, board JSON for trello. */
  data: z.string().min(1).max(IMPORT_MAX_CHARS),
});
const importResultSchema = z.object({
  created: z.number(),
  skipped: z.number(),
  errors: z.array(z.object({ row: z.number(), message: z.string() })),
});

export const importRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post(
    '/projects/:key/import',
    {
      bodyLimit: IMPORT_BODY_LIMIT,
      schema: {
        params: keyParams,
        body: importInputSchema,
        response: { 200: importResultSchema },
      },
    },
    async (request): Promise<ImportResult> => {
      const { project, user } = await requireProject(request, request.params, 'project.manage');
      if (request.body.source === 'jira-csv') {
        return importJiraCsv(app, project, user.id, request.body.data);
      }
      let board: Parameters<typeof importTrello>[3];
      try {
        board = JSON.parse(request.body.data);
      } catch {
        throw new AppError('VALIDATION_ERROR', { reason: 'invalid JSON' });
      }
      return importTrello(app, project, user.id, board);
    },
  );
};
