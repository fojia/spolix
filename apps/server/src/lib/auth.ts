import { canWorkspace, type WorkspaceAction } from '@app/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { UserRow } from '../db/schema.ts';
import { AppError } from './errors.ts';
import { resolveSession, SESSION_COOKIE, setSessionCookie } from './sessions.ts';
import { resolveApiToken } from './tokens.ts';

export type AuthContext = {
  sessionId: string;
  user: UserRow;
  via: 'session' | 'token';
  tokenScope?: 'read' | 'write';
  tokenAgent?: boolean;
};

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
  interface FastifyContextConfig {
    /** Marks a non-GET route as a pure query, callable with read-scoped API tokens. */
    readScope?: boolean;
  }
}

export const authPlugin = fp(async (app: FastifyInstance) => {
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (token) {
      const resolved = await resolveSession(app.db, token);
      if (resolved) {
        request.auth = { sessionId: resolved.sessionId, user: resolved.user, via: 'session' };
        if (resolved.renewedExpiresAt) setSessionCookie(reply, app.config, token, resolved.renewedExpiresAt);
        return;
      }
    }
    const bearer = request.headers.authorization;
    if (bearer?.startsWith('Bearer ')) {
      const resolved = await resolveApiToken(app.db, bearer.slice(7));
      if (resolved) {
        request.auth = {
          sessionId: `token:${resolved.tokenId}`,
          user: resolved.user,
          via: 'token',
          tokenScope: resolved.scope,
          tokenAgent: resolved.agent,
        };
        const readSafe = request.routeOptions?.config?.readScope === true;
        if (!readSafe && resolved.scope === 'read' && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
          throw new AppError('TOKEN_READ_ONLY');
        }
      }
    }
  });
});

/**
 * Provenance for audit records: 'mcp' (optionally 'mcp:<client>') when the call came through
 * the MCP server, 'agent' for tokens flagged as automation credentials, null for humans in the UI.
 * Informational only — the MCP header is advisory and not a security boundary.
 */
function decodeMcpClient(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function provenanceOf(request: FastifyRequest): string | null {
  if (!request.auth) return null;
  const mcp = request.headers['x-spolix-mcp'];
  if (typeof mcp === 'string' && mcp.length)
    return mcp === '1' ? 'mcp' : `mcp:${decodeMcpClient(mcp).slice(0, 60)}`;
  if (request.auth.via === 'token' && request.auth.tokenAgent) return 'agent';
  return null;
}

export function requireAuth(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new AppError('UNAUTHORIZED');
  return request.auth;
}

export function requireSession(request: FastifyRequest): AuthContext {
  const auth = requireAuth(request);
  if (auth.via === 'token') throw new AppError('SESSION_REQUIRED');
  return auth;
}

export function requireWorkspacePermission(request: FastifyRequest, action: WorkspaceAction): AuthContext {
  const auth = requireAuth(request);
  if (!canWorkspace(auth.user.workspaceRole, action)) throw new AppError('FORBIDDEN');
  return auth;
}
