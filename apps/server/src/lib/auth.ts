import { canWorkspace, type WorkspaceAction } from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { UserRow } from '../db/schema.ts';
import { AppError } from './errors.ts';
import { resolveSession, SESSION_COOKIE, setSessionCookie } from './sessions.ts';
import { resolveApiToken } from './tokens.ts';

export type AuthContext = { sessionId: string; user: UserRow };

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
}

export const authPlugin = fp(async (app: FastifyInstance) => {
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (token) {
      const resolved = await resolveSession(app.db, token);
      if (resolved) {
        request.auth = { sessionId: resolved.sessionId, user: resolved.user };
        if (resolved.renewedExpiresAt) setSessionCookie(reply, app.config, token, resolved.renewedExpiresAt);
        return;
      }
    }
    const bearer = request.headers.authorization;
    if (bearer?.startsWith('Bearer ')) {
      const resolved = await resolveApiToken(app.db, bearer.slice(7));
      if (resolved) {
        request.auth = { sessionId: `token:${resolved.tokenId}`, user: resolved.user };
      }
    }
  });
});

export function requireAuth(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new AppError('UNAUTHORIZED');
  return request.auth;
}

export function requireWorkspacePermission(request: FastifyRequest, action: WorkspaceAction): AuthContext {
  const auth = requireAuth(request);
  if (!canWorkspace(auth.user.workspaceRole, action)) throw new AppError('FORBIDDEN');
  return auth;
}
