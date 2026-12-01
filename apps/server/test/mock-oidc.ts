import { createHash, createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

type Claims = Record<string, unknown>;

type Authorization = {
  clientId: string;
  redirectUri: string;
  nonce: string;
  codeChallenge: string | null;
};

const base64url = (value: string) => Buffer.from(value).toString('base64url');

/**
 * Minimal OIDC provider for integration tests. It strictly checks the redirect
 * URI and PKCE verifier at the token endpoint so client regressions fail here.
 */
export async function startMockOidcProvider() {
  const keyId = `test-key-${randomUUID()}`;
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = {
    ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
    kid: keyId,
    use: 'sig',
    alg: 'RS256',
  };

  let issuer = '';
  const authorizations = new Map<string, Authorization>();
  const authorizeRequests: URLSearchParams[] = [];
  const tokenRequests: URLSearchParams[] = [];
  let claims: Claims = {};

  const endpoint = (path: string) => new URL(path, issuer).href;
  const sendJson = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  };
  const signIdToken = (authorization: Authorization) => {
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iss: issuer,
      aud: authorization.clientId,
      sub: 'mock-subject',
      exp: now + 300,
      iat: now,
      nonce: authorization.nonce,
      email: 'sso@example.com',
      email_verified: true,
      name: 'SSO User',
      ...claims,
    };
    const header = base64url(JSON.stringify({ alg: 'RS256', kid: keyId, typ: 'JWT' }));
    const body = base64url(JSON.stringify(payload));
    const unsigned = `${header}.${body}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(privateKey).toString('base64url');
    return `${unsigned}.${signature}`;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://mock.oidc');
    if (req.method === 'GET' && url.pathname === '/.well-known/openid-configuration') {
      return sendJson(res, 200, {
        issuer,
        authorization_endpoint: endpoint('/authorize'),
        token_endpoint: endpoint('/token'),
        jwks_uri: endpoint('/jwks'),
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        scopes_supported: ['openid', 'profile', 'email'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
        claims_supported: ['sub', 'email', 'email_verified', 'name', 'preferred_username'],
      });
    }
    if (req.method === 'GET' && url.pathname === '/jwks') {
      return sendJson(res, 200, { keys: [jwk] });
    }
    if (req.method === 'GET' && url.pathname === '/authorize') {
      authorizeRequests.push(new URLSearchParams(url.searchParams));
      const clientId = url.searchParams.get('client_id');
      const redirectUri = url.searchParams.get('redirect_uri');
      const state = url.searchParams.get('state');
      const nonce = url.searchParams.get('nonce');
      if (!clientId || !redirectUri || !state || !nonce) {
        return sendJson(res, 400, { error: 'invalid_request' });
      }
      const code = `code-${randomUUID()}`;
      authorizations.set(code, {
        clientId,
        redirectUri,
        nonce,
        codeChallenge: url.searchParams.get('code_challenge'),
      });
      const target = new URL(redirectUri);
      target.searchParams.set('code', code);
      target.searchParams.set('state', state);
      res.writeHead(302, { location: target.href }).end();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const params = new URLSearchParams(body);
      tokenRequests.push(new URLSearchParams(params));
      const fail = (error: string) => sendJson(res, 400, { error });
      if (params.get('grant_type') !== 'authorization_code') return fail('unsupported_grant_type');
      const authorization = authorizations.get(params.get('code') ?? '');
      if (!authorization) return fail('invalid_grant');
      authorizations.delete(params.get('code')!);
      if (
        params.get('client_id') !== authorization.clientId ||
        params.get('redirect_uri') !== authorization.redirectUri
      ) {
        return fail('invalid_grant');
      }
      if (authorization.codeChallenge) {
        const verifier = params.get('code_verifier');
        const challenge = verifier ? createHash('sha256').update(verifier).digest('base64url') : null;
        if (challenge !== authorization.codeChallenge) return fail('invalid_grant');
      }
      return sendJson(res, 200, {
        access_token: `access-${randomUUID()}`,
        token_type: 'Bearer',
        expires_in: 300,
        id_token: signIdToken(authorization),
      });
    }
    sendJson(res, 404, { error: 'not_found' });
  };

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch((error) => {
      res.writeHead(500).end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  return {
    issuer,
    authorizeRequests,
    tokenRequests,
    get claims() {
      return claims;
    },
    set claims(value: Claims) {
      claims = value;
    },
    reset() {
      authorizeRequests.length = 0;
      tokenRequests.length = 0;
      authorizations.clear();
      claims = {};
    },
    async close() {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

export type MockOidcProvider = Awaited<ReturnType<typeof startMockOidcProvider>>;
