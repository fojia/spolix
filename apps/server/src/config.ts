import { z } from 'zod';

const booleanString = z.enum(['true', 'false']).transform((v) => v === 'true');
const optionalBooleanString = z
  .union([booleanString, z.literal('')])
  .optional()
  .transform((v) => (v === '' ? undefined : v));
const optionalUrlString = z
  .union([z.url(), z.literal('')])
  .optional()
  .transform((v) => (v === '' ? undefined : v));

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    /** Release version baked into the image at build time; `dev` for source builds. */
    APP_VERSION: z.string().min(1).max(100).default('dev'),
    /** Poll GitHub once a day for a newer release and surface it to admins. */
    UPDATE_CHECK: booleanString.default(true),
    /** GitHub `<owner>/<repo>` queried for the latest release. */
    UPDATE_CHECK_REPO: z
      .string()
      .regex(/^[\w.-]+\/[\w.-]+$/)
      .default('fojia/spolix'),
    DATABASE_URL: z.url(),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().positive().default(8080),
    APP_URL: z.url().default('http://localhost:8080'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    TRUST_PROXY: booleanString.default(false),
    /** HSTS max-age in seconds sent on https deployments; 0 makes browsers forget the policy. */
    HSTS_MAX_AGE: z.coerce.number().int().min(0).default(31536000),
    COOKIE_SECURE: optionalBooleanString,
    WEB_DIST: z.string().optional(),
    /** Max auth attempts (login, setup, invitation accept, password change, OIDC) per IP per minute. */
    AUTH_RATE_LIMIT: z.coerce.number().int().positive().default(10),
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    /** Local directory for uploaded attachments when STORAGE_DRIVER=local. */
    UPLOAD_DIR: z.string().default('./data/uploads'),
    /** Write a backup before applying pending schema migrations at startup. */
    BACKUP_BEFORE_MIGRATION: booleanString.default(false),
    /** Parent directory for pre-migration backups (`pre-migration-<timestamp>` inside). */
    BACKUP_DIR: z.string().default('./data/backups'),
    ATTACHMENT_MAX_MB: z.coerce.number().positive().max(500).default(25),
    /** Days deleted issues and pages restorable before the automatic purge. */
    TRASH_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
    /**
     * When true, webhooks may target loopback/private/reserved IP addresses.
     * Off by default: webhook delivery validates scheme, literals and DNS results
     * on every hop (SSRF protection). Enable for internal webhook receivers.
     */
    WEBHOOKS_ALLOW_PRIVATE_NETWORKS: booleanString.default(false),
    /** Empty means AWS S3; set for S3-compatible services. */
    S3_ENDPOINT: z.union([z.url(), z.literal('')]).default(''),
    S3_BUCKET: z.string().default(''),
    S3_REGION: z.string().min(1).default('us-east-1'),
    S3_ACCESS_KEY_ID: z.string().default(''),
    S3_SECRET_ACCESS_KEY: z.string().default(''),
    /** Defaults to true when S3_ENDPOINT is set, false for AWS S3. */
    S3_FORCE_PATH_STYLE: optionalBooleanString,
    // Optional SMTP for email notifications and invitation emails. Disabled when SMTP_HOST is empty.
    SMTP_HOST: z.string().default(''),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_SECURE: booleanString.default(false),
    SMTP_USER: z.string().default(''),
    SMTP_PASS: z.string().default(''),
    SMTP_FROM: z.string().default(''),
    /** Bearer token required for the optional root /metrics endpoint; unset disables it. */
    METRICS_TOKEN: z.union([z.string().min(16), z.literal('')]).optional(),
    // Optional LDAP authentication.
    LDAP_URL: z.union([z.url(), z.literal('')]).default(''),
    LDAP_BIND_DN: z.string().default(''),
    LDAP_BIND_PASSWORD: z.string().default(''),
    LDAP_SEARCH_BASE: z.string().default(''),
    LDAP_SEARCH_FILTER: z
      .string()
      .default('(|(uid={{login}})(mail={{login}}))')
      .transform((value) => value || '(|(uid={{login}})(mail={{login}}))'),
    LDAP_EMAIL_ATTRIBUTE: z.string().min(1).default('mail'),
    LDAP_NAME_ATTRIBUTE: z.string().min(1).default('cn'),
    LDAP_START_TLS: booleanString.default(false),
    LDAP_TLS_REJECT_UNAUTHORIZED: booleanString.default(true),
    LDAP_TIMEOUT_MS: z.coerce.number().int().positive().max(60000).default(5000),
    // Optional OIDC single sign-on. Enabled when both OIDC_ISSUER and OIDC_CLIENT_ID are set.
    OIDC_ISSUER: optionalUrlString,
    OIDC_CLIENT_ID: z.string().default(''),
    OIDC_CLIENT_SECRET: z.string().default(''),
    /** Defaults to `${APP_URL}/api/v1/auth/oidc/callback`. */
    OIDC_REDIRECT_URI: optionalUrlString,
    OIDC_SCOPES: z.string().default('openid profile email'),
    /** Comma-separated exact email domains allowed to create accounts through SSO; empty means no restriction. */
    OIDC_ALLOWED_DOMAINS: z
      .string()
      .default('')
      .superRefine((value, ctx) => {
        for (const entry of value
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean)) {
          if (!/^[^\s@]+\.[^\s@]+$/.test(entry) || entry.includes('@')) {
            ctx.addIssue({
              code: 'custom',
              message: `OIDC_ALLOWED_DOMAINS entry must be a domain name, got ${JSON.stringify(entry)}`,
              path: ['OIDC_ALLOWED_DOMAINS'],
            });
          }
        }
      })
      .transform((value) => [
        ...new Set(
          value
            .split(',')
            .map((part) => part.trim().toLowerCase())
            .filter(Boolean),
        ),
      ]),
    /** Whether verified SSO identities without an existing account may be provisioned. */
    OIDC_AUTO_PROVISION: booleanString.default(true),
  })
  .superRefine((config, ctx) => {
    if (config.STORAGE_DRIVER === 's3' && !config.S3_BUCKET) {
      ctx.addIssue({
        code: 'custom',
        message: 'S3_BUCKET is required when STORAGE_DRIVER=s3',
        path: ['S3_BUCKET'],
      });
    }
    if (Boolean(config.S3_ACCESS_KEY_ID) !== Boolean(config.S3_SECRET_ACCESS_KEY)) {
      ctx.addIssue({
        code: 'custom',
        message: 'S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must be set together',
        path: ['S3_ACCESS_KEY_ID'],
      });
    }
    if (Boolean(config.OIDC_ISSUER) !== Boolean(config.OIDC_CLIENT_ID)) {
      ctx.addIssue({
        code: 'custom',
        message: 'OIDC_ISSUER and OIDC_CLIENT_ID must be set together',
        path: ['OIDC_ISSUER'],
      });
    }
    if (config.LDAP_URL) {
      let ldapUrl: URL | null = null;
      try {
        ldapUrl = new URL(config.LDAP_URL);
      } catch {
        // z.url() already reports malformed URLs; avoid throwing out of superRefine.
      }
      if (ldapUrl && !['ldap:', 'ldaps:'].includes(ldapUrl.protocol)) {
        ctx.addIssue({
          code: 'custom',
          message: 'LDAP_URL must use ldap:// or ldaps://',
          path: ['LDAP_URL'],
        });
      }
      if (!config.LDAP_SEARCH_BASE) {
        ctx.addIssue({
          code: 'custom',
          message: 'LDAP_SEARCH_BASE is required when LDAP_URL is set',
          path: ['LDAP_SEARCH_BASE'],
        });
      }
      if (!config.LDAP_SEARCH_FILTER.includes('{{login}}')) {
        ctx.addIssue({
          code: 'custom',
          message: 'LDAP_SEARCH_FILTER must contain {{login}}',
          path: ['LDAP_SEARCH_FILTER'],
        });
      }
      if (config.NODE_ENV === 'production' && ldapUrl?.protocol !== 'ldaps:' && !config.LDAP_START_TLS) {
        ctx.addIssue({
          code: 'custom',
          message: 'production LDAP requires ldaps:// or LDAP_START_TLS=true',
          path: ['LDAP_URL'],
        });
      }
    }
    if (Boolean(config.LDAP_BIND_DN) !== Boolean(config.LDAP_BIND_PASSWORD)) {
      ctx.addIssue({
        code: 'custom',
        message: 'LDAP_BIND_DN and LDAP_BIND_PASSWORD must be set together',
        path: ['LDAP_BIND_DN'],
      });
    }
  });

export type Config = Omit<z.infer<typeof envSchema>, 'COOKIE_SECURE' | 'S3_FORCE_PATH_STYLE'> & {
  COOKIE_SECURE: boolean;
  S3_FORCE_PATH_STYLE: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid environment configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const config = parsed.data;
  return {
    ...config,
    COOKIE_SECURE: config.COOKIE_SECURE ?? config.APP_URL.startsWith('https://'),
    S3_FORCE_PATH_STYLE: config.S3_FORCE_PATH_STYLE ?? Boolean(config.S3_ENDPOINT),
  };
}
