import type { FastifyRequest } from 'fastify';

/**
 * Cross-Site WebSocket Hijacking guard. Browsers always send Origin on WebSocket
 * upgrades; non-browser clients (API tokens, tests) usually don't — absence is fine.
 * When present, the Origin host must match the Host the request arrived at: a
 * cross-site page opening a socket to this instance is rejected even if the browser
 * would attach the SameSite=Lax session cookie.
 */
export function originMatchesHost(request: FastifyRequest): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  const host = request.headers.host;
  if (!host) return false;
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}
