import { emailSchema } from '@app/shared';
import { Client } from 'ldapts';
import type { Config } from '../config.ts';

export class LdapUnavailableError extends Error {
  constructor(cause: unknown) {
    super('LDAP unavailable', { cause });
    this.name = 'LdapUnavailableError';
  }
}

export type LdapClientLike = {
  startTLS(options?: object): Promise<void>;
  bind(dn: string, password?: string): Promise<void>;
  search(
    base: string,
    options: { scope: 'sub'; filter: string; sizeLimit: number; attributes: string[] },
  ): Promise<{ searchEntries: Record<string, unknown>[] }>;
  unbind(): Promise<void>;
};
export type LdapClientFactory = (options: {
  url: string;
  timeout: number;
  connectTimeout: number;
  tlsOptions?: { rejectUnauthorized: boolean };
}) => LdapClientLike;
export type LdapLogger = { warn: (message: string) => void };

function isSizeLimitExceeded(error: unknown) {
  const ldapError = error as { name?: string; code?: number };
  return ldapError.name === 'SizeLimitExceededError' || ldapError.code === 4;
}

export function ldapEnabled(config: Config) {
  return Boolean(config.LDAP_URL);
}

export function escapeLdapFilterValue(value: string) {
  return [...value]
    .map((char) => {
      if (char === '*') return '\\2a';
      if (char === '(') return '\\28';
      if (char === ')') return '\\29';
      if (char === '\\') return '\\5c';
      if (char === '\0') return '\\00';
      return char;
    })
    .join('');
}

function clientOptions(config: Config) {
  return {
    url: config.LDAP_URL,
    timeout: config.LDAP_TIMEOUT_MS,
    connectTimeout: config.LDAP_TIMEOUT_MS,
    ...(config.LDAP_URL.startsWith('ldaps://')
      ? { tlsOptions: { rejectUnauthorized: config.LDAP_TLS_REJECT_UNAUTHORIZED } }
      : {}),
  };
}

async function close(client: LdapClientLike) {
  await client.unbind().catch(() => {});
}

function attribute(value: unknown): string {
  const first = Array.isArray(value) ? value[0] : value;
  if (first == null) return '';
  return String(first).trim();
}

const defaultFactory: LdapClientFactory = (options) => new Client(options) as unknown as LdapClientLike;

/** Authenticates a login/password pair through LDAP and returns the directory identity. */
export async function ldapAuthenticate(
  config: Config,
  login: string,
  password: string,
  clientFactory: LdapClientFactory = defaultFactory,
  logger?: LdapLogger,
): Promise<{ email: string; name: string } | null> {
  if (!password.trim()) return null;
  const filter = config.LDAP_SEARCH_FILTER.replaceAll('{{login}}', escapeLdapFilterValue(login));
  const service = clientFactory(clientOptions(config));
  let entry: Record<string, unknown>;
  try {
    try {
      if (config.LDAP_START_TLS)
        await service.startTLS({ rejectUnauthorized: config.LDAP_TLS_REJECT_UNAUTHORIZED });
      await service.bind(config.LDAP_BIND_DN, config.LDAP_BIND_PASSWORD || undefined);
      const result = await service.search(config.LDAP_SEARCH_BASE, {
        scope: 'sub',
        filter,
        sizeLimit: 2,
        attributes: [config.LDAP_EMAIL_ATTRIBUTE, config.LDAP_NAME_ATTRIBUTE],
      });
      if (result.searchEntries.length !== 1) return null;
      entry = result.searchEntries[0]!;
    } catch (error) {
      if (isSizeLimitExceeded(error)) return null;
      throw new LdapUnavailableError(error);
    }
  } finally {
    await close(service);
  }

  const dn = String(entry.dn ?? '');
  if (!dn) return null;
  const userClient = clientFactory(clientOptions(config));
  try {
    try {
      if (config.LDAP_START_TLS)
        await userClient.startTLS({ rejectUnauthorized: config.LDAP_TLS_REJECT_UNAUTHORIZED });
    } catch (error) {
      throw new LdapUnavailableError(error);
    }
    try {
      await userClient.bind(dn, password);
    } catch (error) {
      const ldapError = error as { name?: string; code?: number };
      if (ldapError.name === 'InvalidCredentialsError' || ldapError.code === 49) return null;
      throw new LdapUnavailableError(error);
    }
  } finally {
    await close(userClient);
  }

  const rawEmail = attribute(entry[config.LDAP_EMAIL_ATTRIBUTE]).toLowerCase();
  const parsedEmail = emailSchema.safeParse(rawEmail);
  if (!parsedEmail.success) {
    logger?.warn(`LDAP entry ${dn} has no valid ${config.LDAP_EMAIL_ATTRIBUTE} email attribute`);
    return null;
  }
  const email = parsedEmail.data;
  const name = (attribute(entry[config.LDAP_NAME_ATTRIBUTE]) || email.split('@')[0]!).slice(0, 100);
  return { email, name };
}
