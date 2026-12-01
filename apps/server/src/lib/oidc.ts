import { createHmac, timingSafeEqual } from 'node:crypto';
import * as oidc from 'openid-client';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../config.ts';

export const OIDC_COOKIE = 'oidc_tx';
const COOKIE_PATH = '/api/v1/auth/oidc';
const TX_TTL_SECONDS = 10 * 60;

export const oidcEnabled = (config: Config) => Boolean(config.OIDC_ISSUER && config.OIDC_CLIENT_ID);

export const oidcRedirectUri = (config: Config) =>
  config.OIDC_REDIRECT_URI ?? `${config.APP_URL.replace(/\/+$/, '')}/api/v1/auth/oidc/callback`;

const discoveryCache = new Map<string, Promise<oidc.Configuration>>();

export function oidcConfig(config: Config): Promise<oidc.Configuration> {
  const key = `${config.OIDC_ISSUER}|${config.OIDC_CLIENT_ID}`;
  let pending = discoveryCache.get(key);
  if (!pending) {
    pending = oidc
      .discovery(
        new URL(config.OIDC_ISSUER!),
        config.OIDC_CLIENT_ID,
        config.OIDC_CLIENT_SECRET || undefined,
        config.OIDC_CLIENT_SECRET ? undefined : oidc.None(),
        // Tests use a loopback HTTP mock provider; production remains HTTPS-only.
        config.NODE_ENV === 'test' ? { execute: [oidc.allowInsecureRequests] } : undefined,
      )
      .catch((error) => {
        discoveryCache.delete(key);
        throw error;
      });
    discoveryCache.set(key, pending);
  }
  return pending;
}

export type OidcTransaction = { state: string; nonce: string; verifier: string };

const sign = (config: Config, payload: string) =>
  createHmac('sha256', config.OIDC_CLIENT_SECRET || config.OIDC_CLIENT_ID)
    .update(payload)
    .digest('base64url');

export function setOidcTxCookie(reply: FastifyReply, config: Config, tx: OidcTransaction) {
  const payload = Buffer.from(JSON.stringify(tx)).toString('base64url');
  reply.setCookie(OIDC_COOKIE, `${payload}.${sign(config, payload)}`, {
    path: COOKIE_PATH,
    httpOnly: true,
    sameSite: 'lax',
    secure: config.COOKIE_SECURE,
    maxAge: TX_TTL_SECONDS,
  });
}

export function readOidcTxCookie(request: FastifyRequest, config: Config): OidcTransaction | null {
  const raw = request.cookies[OIDC_COOKIE];
  const [payload, signature] = raw?.split('.') ?? [];
  if (!payload || !signature) return null;
  const expected = sign(config, payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Partial<OidcTransaction>;
    if (
      typeof parsed.state !== 'string' ||
      typeof parsed.nonce !== 'string' ||
      typeof parsed.verifier !== 'string'
    )
      return null;
    return { state: parsed.state, nonce: parsed.nonce, verifier: parsed.verifier };
  } catch {
    return null;
  }
}

export function clearOidcTxCookie(reply: FastifyReply) {
  reply.clearCookie(OIDC_COOKIE, { path: COOKIE_PATH });
}
