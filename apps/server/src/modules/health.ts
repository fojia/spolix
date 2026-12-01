import { sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

export const healthRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/health',
    {
      logLevel: 'warn',
      schema: { response: { 200: z.object({ status: z.literal('ok'), version: z.string() }) } },
    },
    async () => {
      await app.db.execute(sql`select 1`);
      return { status: 'ok' as const, version: app.config.APP_VERSION };
    },
  );
};
