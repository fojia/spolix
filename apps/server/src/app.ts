import { APP_NAME } from '@app/shared';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import multipart from '@fastify/multipart';
import websocket from '@fastify/websocket';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import Fastify, { type FastifyServerOptions } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Config } from './config.ts';
import type { Db } from './db/client.ts';
import type { Hocuspocus } from '@hocuspocus/server';
import { authPlugin } from './lib/auth.ts';
import { createCollabServer, type CollabContext } from './lib/collab.ts';
import type { Emailer } from './lib/email.ts';
import { AppError } from './lib/errors.ts';
import { registerJsonDepthGuard } from './lib/json-depth.ts';
import { EventBus } from './lib/events.ts';
import { createMetrics, type AppMetrics } from './lib/metrics.ts';
import { originAllowed } from './lib/origin.ts';
import { createStorage, type Storage } from './lib/storage.ts';
import { createUpdateChecker, type FetchLike, type UpdateChecker } from './lib/update-check.ts';
import { registerAuthSweep } from './lib/auth-sweep.ts';
import { registerDueReminderSweep } from './lib/due-reminders.ts';
import { registerTrashSweep } from './lib/trash.ts';
import { registerWebhookDelivery } from './lib/webhooks.ts';
import { adminRoutes } from './modules/admin.ts';
import { attachmentsRoutes } from './modules/attachments.ts';
import { authRoutes } from './modules/auth.ts';
import { collabRoutes } from './modules/collab.ts';
import { healthRoutes } from './modules/health.ts';
import { importRoutes } from './modules/import.ts';
import { issuesRoutes } from './modules/issues.ts';
import { notificationsRoutes } from './modules/notifications.ts';
import { trashRoutes } from './modules/trash.ts';
import { oidcRoutes } from './modules/oidc.ts';
import { pagesRoutes } from './modules/pages.ts';
import { projectConfigRoutes } from './modules/project-config.ts';
import { projectsRoutes } from './modules/projects.ts';
import { realtimeRoutes } from './modules/realtime.ts';
import { reportsRoutes } from './modules/reports.ts';
import { setupRoutes } from './modules/setup.ts';
import { sprintsRoutes } from './modules/sprints.ts';
import { usersRoutes } from './modules/users.ts';
import { viewsRoutes } from './modules/views.ts';
import { webhooksRoutes } from './modules/webhooks.ts';
import { mcpRoutes } from './modules/mcp.ts';
import { workspaceRoutes } from './modules/workspace.ts';

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    config: Config;
    events: EventBus;
    /** Email delivery; null when SMTP is not configured. */
    emailer: Emailer | null;
    storage: Storage;
    updateChecker: UpdateChecker;
    metrics: AppMetrics;
    collab: Hocuspocus<CollabContext>;
  }
}

export type AppOptions = {
  config: Config;
  db: Db;
  logger?: FastifyServerOptions['logger'];
  /** Max auth attempts (login, setup, invitation accept, password change, OIDC) per IP per minute. */
  authRateLimit?: number;
  emailer?: Emailer | null;
  /** Fetch implementation for the release update check; tests inject a mock. */
  updateCheckFetch?: FetchLike;
};

export async function buildApp({
  config,
  db,
  logger = false,
  authRateLimit = 10,
  emailer = null,
  updateCheckFetch,
}: AppOptions) {
  const app = Fastify({ logger, trustProxy: config.TRUST_PROXY }).withTypeProvider<ZodTypeProvider>();
  const storage = await createStorage(config);

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorate('db', db);
  app.decorate('config', config);
  app.decorate('events', new EventBus());
  app.decorate('emailer', emailer);
  app.decorate('storage', storage);
  app.decorate('metrics', createMetrics(config, db));
  app.decorate('collab', createCollabServer(app));
  app.decorate(
    'updateChecker',
    createUpdateChecker({
      repo: config.UPDATE_CHECK_REPO,
      currentVersion: config.APP_VERSION,
      fetchFn: updateCheckFetch,
      logger: app.log,
    }),
  );
  app.addHook('onClose', async () => {
    app.updateChecker.stop();
    await storage.close?.();
  });
  registerWebhookDelivery(app);
  registerJsonDepthGuard(app);
  registerAuthSweep(app);
  registerTrashSweep(app);
  registerDueReminderSweep(app);

  app.addHook('onResponse', async (request, reply) => {
    if (request.url.split('?')[0] === '/metrics') return;
    const route = request.routeOptions?.url ?? 'unmatched';
    const labels = { method: request.method, route, status_code: String(reply.statusCode) };
    app.metrics.httpRequests.inc(labels);
    app.metrics.httpDuration.observe(labels, reply.elapsedTime / 1000);
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send({ error: { code: error.code, details: error.details } });
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.status(400).send({ error: { code: 'VALIDATION_ERROR', details: error.validation } });
    }
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status === 413) return reply.status(413).send({ error: { code: 'PAYLOAD_TOO_LARGE' } });
    if (status === 429) return reply.status(429).send({ error: { code: 'RATE_LIMITED' } });
    if (status >= 400 && status < 500) {
      return reply
        .status(status)
        .send({ error: { code: 'VALIDATION_ERROR', message: (error as Error).message } });
    }
    request.log.error(error);
    return reply.status(500).send({ error: { code: 'INTERNAL_ERROR' } });
  });

  // Baseline security headers for every response. The strict CSP covers the SPA
  // (scripts are all external files) and doubles as a net for attachment rendering;
  // /api/docs is exempt because swagger-ui needs inline scripts.
  const CSP = [
    `default-src 'self'`,
    `script-src 'self'`,
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data: blob:`,
    `font-src 'self'`,
    `connect-src 'self'`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
  ].join('; ');
  app.addHook('onSend', async (request, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'strict-origin-when-cross-origin');
    if (!request.url.startsWith('/api/docs')) reply.header('content-security-policy', CSP);
    if (config.APP_URL.startsWith('https://'))
      reply.header('strict-transport-security', `max-age=${config.HSTS_MAX_AGE}`);
  });

  await app.register(cookie);
  await app.register(rateLimit, { global: false, max: authRateLimit, timeWindow: '1 minute' });
  await app.register(swagger, {
    openapi: { info: { title: `${APP_NAME} API`, version: '1.0.0' } },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/api/docs' });
  await app.register(authPlugin);
  app.addHook('onRequest', async (request) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    if (!request.url.startsWith('/api/')) return;
    if (!originAllowed(request, config)) throw new AppError('FORBIDDEN');
  });
  await app.register(websocket);
  await app.register(multipart, {
    limits: { fileSize: config.ATTACHMENT_MAX_MB * 1024 * 1024, files: 1, fields: 5 },
  });

  await app.register(
    async (api) => {
      await api.register(healthRoutes);
      await api.register(setupRoutes);
      await api.register(adminRoutes);
      await api.register(authRoutes);
      await api.register(oidcRoutes);
      await api.register(usersRoutes);
      await api.register(workspaceRoutes);
      await api.register(projectsRoutes);
      await api.register(projectConfigRoutes);
      await api.register(issuesRoutes);
      await api.register(viewsRoutes);
      await api.register(sprintsRoutes);
      await api.register(realtimeRoutes);
      await api.register(notificationsRoutes);
      await api.register(attachmentsRoutes);
      await api.register(pagesRoutes);
      await api.register(trashRoutes);
      await api.register(importRoutes);
      await api.register(reportsRoutes);
      await api.register(collabRoutes);
      await api.register(webhooksRoutes);
      await api.register(mcpRoutes);
    },
    { prefix: '/api/v1' },
  );

  if (config.METRICS_TOKEN) {
    const expectedTokenHash = createHash('sha256').update(config.METRICS_TOKEN).digest();
    app.get('/metrics', async (request, reply) => {
      const presented = createHash('sha256')
        .update((request.headers.authorization ?? '').replace(/^Bearer /i, ''))
        .digest();
      if (!timingSafeEqual(expectedTokenHash, presented)) {
        return reply.status(401).send({ error: { code: 'UNAUTHORIZED' } });
      }
      return reply.type(app.metrics.register.contentType).send(await app.metrics.register.metrics());
    });
  }

  const webDist = config.WEB_DIST ? resolve(config.WEB_DIST) : null;
  if (webDist && existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, wildcard: false });
  }

  app.setNotFoundHandler((request, reply) => {
    if (webDist && request.method === 'GET' && !request.url.startsWith('/api/')) {
      return reply.sendFile('index.html');
    }
    return reply.status(404).send({ error: { code: 'NOT_FOUND' } });
  });

  return app;
}

export type App = Awaited<ReturnType<typeof buildApp>>;
