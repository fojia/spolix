import type { ClientMessage } from '@app/shared';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { projects } from '../db/schema.ts';
import { loadProjectAccess } from '../lib/project-access.ts';
import { refreshAuth } from '../lib/sessions.ts';
import { originAllowed } from '../lib/origin.ts';

const PING_INTERVAL = 30_000;
const REVALIDATE_INTERVAL = 5 * 60_000;

/**
 * WebSocket endpoint. Clients subscribe to projects and receive change notifications
 * (they refetch the affected data). Access is checked on subscribe and revalidated
 * after access revocation while the socket stays open.
 */
export const realtimeRoutes: FastifyPluginAsync = async (app) => {
  app.get('/ws', { websocket: true }, (socket, request) => {
    const auth = request.auth;
    if (!auth) {
      socket.close(4401, 'UNAUTHORIZED');
      return;
    }
    if (!originAllowed(request, app.config)) {
      socket.close(4403, 'FORBIDDEN');
      return;
    }
    let user = auth.user;
    const subscriptions = new Map<string, string>();
    let revalidating = false;
    let rerun = false;
    app.metrics.websocketConnections.inc({ endpoint: 'realtime' });

    const revalidate = async () => {
      if (revalidating) {
        rerun = true;
        return;
      }
      revalidating = true;
      try {
        const freshUser = await refreshAuth(app.db, { ...auth, user });
        if (!freshUser) {
          socket.close(4401, 'UNAUTHORIZED');
          return;
        }
        user = freshUser;
        for (const [projectKey, projectId] of [...subscriptions]) {
          try {
            await loadProjectAccess(app.db, user, eq(projects.id, projectId));
          } catch {
            subscriptions.delete(projectKey);
            socket.send(JSON.stringify({ type: 'error', code: 'NOT_FOUND', projectKey }));
          }
        }
      } catch (error) {
        request.log.warn({ err: error }, 'realtime access revalidation failed');
      } finally {
        revalidating = false;
        if (rerun) {
          rerun = false;
          void revalidate();
        }
      }
    };

    const unsubscribeEvents = app.events.subscribe((event) => {
      if (event.type === 'notifications.changed') {
        if (event.userId === user.id) socket.send(JSON.stringify(event));
        return;
      }
      if (event.type === 'comments.changed' && event.internal && user.workspaceRole === 'guest') return;
      if (subscriptions.has(event.projectKey)) socket.send(JSON.stringify(event));
    });
    const unsubscribeRevoke = app.events.onRevoke((scope) => {
      if (
        ('userId' in scope && scope.userId === user.id) ||
        ('sessionId' in scope && scope.sessionId === auth.sessionId) ||
        ('projectId' in scope && [...subscriptions.values()].includes(scope.projectId))
      ) {
        void revalidate();
      }
    });
    const ping = setInterval(() => socket.ping(), PING_INTERVAL);
    const revalidateTimer = setInterval(() => void revalidate(), REVALIDATE_INTERVAL);

    socket.on('message', async (raw) => {
      let message: ClientMessage;
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (typeof message?.projectKey !== 'string') return;
      const key = message.projectKey.toUpperCase();
      if (message.type === 'unsubscribe') {
        subscriptions.delete(key);
        return;
      }
      if (message.type !== 'subscribe') return;
      try {
        const access = await loadProjectAccess(app.db, user, eq(projects.key, key));
        subscriptions.set(key, access.project.id);
        socket.send(JSON.stringify({ type: 'subscribed', projectKey: key }));
      } catch {
        socket.send(JSON.stringify({ type: 'error', code: 'NOT_FOUND', projectKey: key }));
      }
    });

    socket.on('close', () => {
      unsubscribeEvents();
      unsubscribeRevoke();
      clearInterval(ping);
      clearInterval(revalidateTimer);
      app.metrics.websocketConnections.dec({ endpoint: 'realtime' });
    });
  });
};
