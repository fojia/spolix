import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config.ts';
import {
  escapeLdapFilterValue,
  ldapAuthenticate,
  LdapUnavailableError,
  type LdapClientLike,
} from './ldap.ts';
import { TEST_DATABASE_URL } from '../../test/env.ts';

const config = loadConfig({
  DATABASE_URL: TEST_DATABASE_URL,
  NODE_ENV: 'test',
  LDAP_URL: 'ldap://ldap.example.test',
  LDAP_SEARCH_BASE: 'dc=example,dc=test',
});

function fake(entries: Record<string, unknown>[] = [], behavior: Partial<LdapClientLike> = {}) {
  const client: LdapClientLike = {
    startTLS: vi.fn(async () => {}),
    bind: vi.fn(async () => {}),
    search: vi.fn(async () => ({ searchEntries: entries })),
    unbind: vi.fn(async () => {}),
    ...behavior,
  };
  const factory = vi.fn(() => client);
  return { client, factory };
}

const entry = { dn: 'uid=alice,dc=example,dc=test', mail: 'Alice@Example.com', cn: 'Alice A' };

describe('ldapAuthenticate', () => {
  it('escapes RFC 4515 filter characters', () => {
    expect(escapeLdapFilterValue('*)(uid=*\\\0')).toBe('\\2a\\29\\28uid=\\2a\\5c\\00');
  });

  it('does not touch the network for an empty password', async () => {
    const { factory } = fake();
    expect(await ldapAuthenticate(config, 'alice', '  ', factory)).toBeNull();
    expect(factory).not.toHaveBeenCalled();
  });

  it('authenticates, lowercases email, derives identity and closes clients', async () => {
    const { client, factory } = fake([entry]);
    expect(await ldapAuthenticate(config, 'alice', 'secret', factory)).toEqual({
      email: 'alice@example.com',
      name: 'Alice A',
    });
    expect(client.search).toHaveBeenCalledWith(
      'dc=example,dc=test',
      expect.objectContaining({ filter: '(|(uid=alice)(mail=alice))', sizeLimit: 2, scope: 'sub' }),
    );
    expect(client.bind).toHaveBeenCalledWith('', undefined);
    expect(client.bind).toHaveBeenCalledWith(entry.dn, 'secret');
    expect(client.unbind).toHaveBeenCalledTimes(2);
  });

  it('escapes login in every filter substitution', async () => {
    const custom = loadConfig({
      DATABASE_URL: TEST_DATABASE_URL,
      NODE_ENV: 'test',
      LDAP_URL: 'ldap://ldap.example.test',
      LDAP_SEARCH_BASE: 'dc=example,dc=test',
      LDAP_SEARCH_FILTER: '(|(uid={{login}})(mail={{login}})(cn={{login}}))',
    });
    const { client, factory } = fake([entry]);
    await ldapAuthenticate(custom, 'a*)(x', 'secret', factory);
    const filter = (client.search as ReturnType<typeof vi.fn>).mock.calls[0]![1].filter;
    expect(filter).toBe('(|(uid=a\\2a\\29\\28x)(mail=a\\2a\\29\\28x)(cn=a\\2a\\29\\28x))');
  });

  it('rejects zero and multiple entries', async () => {
    for (const entries of [[], [entry, entry]]) {
      const { client, factory } = fake(entries);
      expect(await ldapAuthenticate(config, 'alice', 'secret', factory)).toBeNull();
      expect(client.unbind).toHaveBeenCalledTimes(1);
    }
  });

  it('returns null when the user bind fails and closes both clients', async () => {
    const { client, factory } = fake([entry], {
      bind: vi.fn(async (dn: string) => {
        if (dn === entry.dn)
          throw Object.assign(new Error('invalid credentials'), {
            name: 'InvalidCredentialsError',
            code: 49,
          });
      }) as LdapClientLike['bind'],
    });
    expect(await ldapAuthenticate(config, 'alice', 'wrong', factory)).toBeNull();
    expect(client.unbind).toHaveBeenCalledTimes(2);
  });

  it('returns null for missing or invalid email attributes and warns through the injected logger', async () => {
    for (const value of [undefined, 'not-an-email']) {
      const { factory } = fake([{ ...entry, mail: value }]);
      const logger = { warn: vi.fn() };
      expect(await ldapAuthenticate(config, 'alice', 'secret', factory, logger)).toBeNull();
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('has no valid mail email attribute'));
    }
  });

  it('treats a search size-limit error as ambiguous instead of unavailable', async () => {
    const { client, factory } = fake([], {
      search: vi.fn(async () => {
        throw Object.assign(new Error('size limit exceeded'), { name: 'SizeLimitExceededError', code: 4 });
      }) as LdapClientLike['search'],
    });
    expect(await ldapAuthenticate(config, 'alice', 'secret', factory)).toBeNull();
    expect(client.unbind).toHaveBeenCalledTimes(1);
  });

  it('throws LdapUnavailableError when the user-bind connection fails', async () => {
    const { factory } = fake([entry], {
      bind: vi.fn(async (dn: string) => {
        if (dn === entry.dn) throw new Error('socket reset');
      }) as LdapClientLike['bind'],
    });
    await expect(ldapAuthenticate(config, 'alice', 'secret', factory)).rejects.toBeInstanceOf(
      LdapUnavailableError,
    );
  });

  it('throws LdapUnavailableError for service connection/search failures', async () => {
    const { factory } = fake([], {
      bind: vi.fn(async () => {
        throw new Error('connect failed');
      }) as LdapClientLike['bind'],
    });
    await expect(ldapAuthenticate(config, 'alice', 'secret', factory)).rejects.toBeInstanceOf(
      LdapUnavailableError,
    );
  });
});

describe('LDAP configuration', () => {
  const baseEnv = {
    DATABASE_URL: TEST_DATABASE_URL,
    NODE_ENV: 'production',
    LDAP_URL: 'ldaps://ldap.example.test',
    LDAP_SEARCH_BASE: 'dc=example,dc=test',
  };

  it('requires a search base and a {{login}} placeholder when enabled', () => {
    expect(() => loadConfig({ ...baseEnv, LDAP_SEARCH_BASE: '' })).toThrow('LDAP_SEARCH_BASE');
    expect(() => loadConfig({ ...baseEnv, LDAP_SEARCH_FILTER: '(uid=alice)' })).toThrow('LDAP_SEARCH_FILTER');
  });

  it('requires bind DN and password together', () => {
    expect(() => loadConfig({ ...baseEnv, LDAP_BIND_DN: 'cn=service' })).toThrow('LDAP_BIND_DN');
    expect(() => loadConfig({ ...baseEnv, LDAP_BIND_PASSWORD: 'secret' })).toThrow('LDAP_BIND_DN');
  });

  it('requires ldaps or StartTLS in production', () => {
    expect(() => loadConfig({ ...baseEnv, LDAP_URL: 'ldap://ldap.example.test' })).toThrow('production LDAP');
    expect(
      loadConfig({ ...baseEnv, LDAP_URL: 'ldap://ldap.example.test', LDAP_START_TLS: 'true' }).LDAP_URL,
    ).toBe('ldap://ldap.example.test');
  });

  it('treats compose-style empty OIDC URLs as unset', () => {
    const loaded = loadConfig({
      DATABASE_URL: TEST_DATABASE_URL,
      NODE_ENV: 'test',
      OIDC_ISSUER: '',
      OIDC_REDIRECT_URI: '',
    });
    expect(loaded.OIDC_ISSUER).toBeUndefined();
    expect(loaded.OIDC_REDIRECT_URI).toBeUndefined();
  });
});
