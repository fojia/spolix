import type { ClientMessage } from '@app/shared';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { projects } from '../db/schema.ts';
import { loadProjectAccess } from '../lib/project-access.ts';
import { originMatchesHost } from '../lib/ws-origin.ts';

const PING_INTERVAL = 30_000;

/**
 * WebSocket endpoint. Clients subscribe to projects and receive change notifications
 * (they refetch the affected data). Access is checked on subscribe.
 */
export const realtimeRoutes: FastifyPluginAsync = async (app) => {
  app.get('/ws', { websocket: true }, (socket, request) => {
    const user = request.auth?.user;
    if (!user) {
      socket.close(4401, 'UNAUTHORIZED');
      return;
    }
    if (!originMatchesHost(request)) {
      socket.close(4403, 'FORBIDDEN');
      return;
    }
    const subscriptions = new Set<string>();
    app.metrics.websocketConnections.inc({ endpoint: 'realtime' });

    const unsubscribe = app.events.subscribe((event) => {
      if (event.type === 'notifications.changed') {
        if (event.userId === user.id) socket.send(JSON.stringify(event));
        return;
      }
      if (event.type === 'comments.changed' && event.internal && user.workspaceRole === 'guest') return;
      if (subscriptions.has(event.projectKey)) socket.send(JSON.stringify(event));
    });
    const ping = setInterval(() => socket.ping(), PING_INTERVAL);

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
        await loadProjectAccess(app.db, user, eq(projects.key, key));
        subscriptions.add(key);
        socket.send(JSON.stringify({ type: 'subscribed', projectKey: key }));
      } catch {
        socket.send(JSON.stringify({ type: 'error', code: 'NOT_FOUND', projectKey: key }));
      }
    });

    socket.on('close', () => {
      unsubscribe();
      clearInterval(ping);
      app.metrics.websocketConnections.dec({ endpoint: 'realtime' });
    });
  });
};
