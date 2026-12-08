import type { FastifyRequest } from 'fastify';
import type { Config } from '../config.ts';

/**
 * CSRF / Cross-Site WebSocket Hijacking guard. Browsers always send Origin on
 * cross-site form/fetch requests and WebSocket upgrades; non-browser clients
 * (API tokens, tests) usually don't — absence is fine. When present, the Origin
 * host must match the Host the request arrived at, or the complete Origin must
 * be the configured public APP_URL (reverse proxies may rewrite Host). A
 * cross-site page calling this instance is rejected even if the browser would
 * attach the SameSite=Lax session cookie.
 */
export function originAllowed(request: FastifyRequest, config: Config): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const url = new URL(origin);
    const host = request.headers.host;
    if (host && url.host.toLowerCase() === host.toLowerCase()) return true;
    return url.origin === new URL(config.APP_URL).origin;
  } catch {
    return false;
  }
}
