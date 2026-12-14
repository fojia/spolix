import type { FastifyPluginAsync } from 'fastify';
import { originAllowed } from '../lib/origin.ts';

/**
 * WebSocket endpoint for Hocuspocus collaborative editing.
 * Auth happens in the `onAuthenticate` hook (session cookie forwarded as request headers).
 */
export const collabRoutes: FastifyPluginAsync = async (app) => {
  app.get('/collab', { websocket: true }, (socket, request) => {
    if (!request.auth?.user || request.auth.via === 'token') {
      socket.close(4401, 'UNAUTHORIZED');
      return;
    }
    if (!originAllowed(request, app.config)) {
      socket.close(4403, 'FORBIDDEN');
      return;
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) {
      if (Array.isArray(value)) for (const v of value) headers.append(name, v);
      else if (value) headers.set(name, value);
    }
    const req = new Request(`http://localhost${request.raw.url}`, { headers });
    const connection = app.collab.handleConnection(socket, req);
    app.metrics.websocketConnections.inc({ endpoint: 'collab' });
    const ping = setInterval(() => socket.ping(), 20_000);
    socket.on('message', (data: Buffer) => connection.handleMessage(new Uint8Array(data)));
    socket.on('pong', () => connection.touch());
    socket.on('close', (code: number, reason: Buffer) => {
      clearInterval(ping);
      app.metrics.websocketConnections.dec({ endpoint: 'collab' });
      connection.handleClose({ code, reason: reason.toString() });
    });
  });
};
