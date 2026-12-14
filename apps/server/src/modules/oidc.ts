import { authProvidersSchema, emailSchema } from '@app/shared';
import * as oidc from 'openid-client';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  clearOidcTxCookie,
  oidcConfig,
  oidcEnabled,
  oidcRedirectUri,
  readOidcTxCookie,
  setOidcTxCookie,
} from '../lib/oidc.ts';
import { eq } from 'drizzle-orm';
import { users } from '../db/schema.ts';
import { findOrProvisionExternalUser } from '../lib/provisioning.ts';
import { createSession, setSessionCookie } from '../lib/sessions.ts';

const callbackQuerySchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  error: z.string().optional(),
});

export const oidcRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/auth/providers', { schema: { response: { 200: authProvidersSchema } } }, async () => ({
    oidc: oidcEnabled(app.config),
    ldap: Boolean(app.config.LDAP_URL),
    passwordReset: Boolean(app.emailer),
  }));

  app.get('/auth/oidc/login', { config: { rateLimit: {} } }, async (request, reply) => {
    if (!oidcEnabled(app.config)) return reply.callNotFound();
    const config = await oidcConfig(app.config);
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const verifier = oidc.randomPKCECodeVerifier();
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: oidcRedirectUri(app.config),
      scope: app.config.OIDC_SCOPES,
      state,
      nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
    });
    setOidcTxCookie(reply, app.config, { state, nonce, verifier });
    return reply.redirect(url.href);
  });

  app.get(
    '/auth/oidc/callback',
    { config: { rateLimit: {} }, schema: { querystring: callbackQuerySchema } },
    async (request, reply) => {
      if (!oidcEnabled(app.config)) return reply.callNotFound();
      const fail = async (reason: 'oidc' | 'oidc_not_allowed' = 'oidc') => {
        clearOidcTxCookie(reply);
        return reply.redirect(`/login?error=${reason}`);
      };

      const { code, state, error } = request.query;
      const tx = readOidcTxCookie(request, app.config);
      clearOidcTxCookie(reply);
      if (error || !code || !state || !tx || tx.state !== state) return fail();

      let claims: Record<string, unknown> | undefined;
      try {
        const config = await oidcConfig(app.config);
        // authorizationCodeGrant derives the token-endpoint redirect_uri from currentUrl.
        // Use the configured external redirect URI, not the inbound Host/scheme: behind a
        // TLS-terminating proxy the latter is not necessarily what was sent to the provider.
        const currentUrl = new URL(oidcRedirectUri(app.config));
        currentUrl.search = new URL(request.raw.url ?? '/', currentUrl).search;
        const tokens = await oidc.authorizationCodeGrant(config, currentUrl, {
          pkceCodeVerifier: tx.verifier,
          expectedState: tx.state,
          expectedNonce: tx.nonce,
          idTokenExpected: true,
        });
        claims = tokens.claims() as Record<string, unknown> | undefined;
      } catch {
        return fail();
      }
      if (!claims) return fail();

      const emailParsed = emailSchema.safeParse(claims.email);
      const emailVerified = claims.email_verified;
      if (!emailParsed.success || emailVerified !== true) return fail();
      const email = emailParsed.data;
      const rawName = claims.name ?? claims.preferred_username;
      const name = (typeof rawName === 'string' && rawName.trim() ? rawName : email.split('@')[0]!).slice(
        0,
        100,
      );

      const domain = email.split('@').at(-1)!.toLowerCase();
      const provision =
        app.config.OIDC_AUTO_PROVISION &&
        (app.config.OIDC_ALLOWED_DOMAINS.length === 0 || app.config.OIDC_ALLOWED_DOMAINS.includes(domain));
      const user = await findOrProvisionExternalUser(app.db, { email, name }, { provision });
      if (!user) {
        const [existing] = await app.db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email))
          .limit(1);
        return fail(existing || provision ? 'oidc' : 'oidc_not_allowed');
      }

      const session = await createSession(app.db, user.id, request);
      setSessionCookie(reply, app.config, session.token, session.expiresAt);
      return reply.redirect('/');
    },
  );
};
