import { describe, expect, it } from 'vitest';
import { compareSemver, createUpdateChecker, parseSemver, type FetchLike } from './update-check.ts';

describe('parseSemver', () => {
  it('parses x.y.z with an optional v prefix', () => {
    expect(parseSemver('1.2.3')).toMatchObject({ major: 1, minor: 2, patch: 3, prerelease: [] });
    expect(parseSemver('v1.2.3')).toMatchObject({ major: 1, minor: 2, patch: 3 });
    expect(parseSemver('0.1.0')).toMatchObject({ major: 0, minor: 1, patch: 0 });
  });

  it('parses prerelease identifiers, numeric ones as numbers', () => {
    expect(parseSemver('1.0.0-rc.1')?.prerelease).toEqual(['rc', 1]);
    expect(parseSemver('1.0.0-alpha')?.prerelease).toEqual(['alpha']);
  });

  it('ignores build metadata', () => {
    expect(parseSemver('1.2.3+build.5')).toMatchObject({ major: 1, minor: 2, patch: 3, prerelease: [] });
    expect(parseSemver('1.2.3-rc.1+build')).toMatchObject({ prerelease: ['rc', 1] });
  });

  it('rejects non-semver input', () => {
    for (const input of ['dev', '', '1.2', '1.2.3.4', 'v', '1.0.0-', 'latest', '1.2.x']) {
      expect(parseSemver(input), input).toBeNull();
    }
  });
});

describe('compareSemver', () => {
  it('returns 0 for equal versions, ignoring the v prefix and build metadata', () => {
    expect(compareSemver('1.2.3', '1.2.3')).toBe(0);
    expect(compareSemver('v1.2.3', '1.2.3')).toBe(0);
    expect(compareSemver('1.2.3+build', '1.2.3')).toBe(0);
    expect(compareSemver('0.1.0', '0.1.0')).toBe(0);
  });

  it('orders by major, then minor, then patch', () => {
    expect(compareSemver('2.0.0', '1.9.9')).toBe(1);
    expect(compareSemver('1.9.9', '2.0.0')).toBe(-1);
    expect(compareSemver('1.3.0', '1.2.9')).toBe(1);
    expect(compareSemver('1.2.9', '1.3.0')).toBe(-1);
    expect(compareSemver('1.2.4', '1.2.3')).toBe(1);
    expect(compareSemver('1.2.3', '1.2.4')).toBe(-1);
    // numeric, not lexicographic comparison
    expect(compareSemver('1.10.0', '1.9.0')).toBe(1);
  });

  it('sorts a prerelease before its release', () => {
    expect(compareSemver('1.0.0-rc.1', '1.0.0')).toBe(-1);
    expect(compareSemver('1.0.0', '1.0.0-rc.1')).toBe(1);
    // but a prerelease of a newer version still sorts after an older release
    expect(compareSemver('0.2.0-rc.1', '0.1.0')).toBe(1);
  });

  it('orders prereleases by identifier', () => {
    expect(compareSemver('1.0.0-alpha', '1.0.0-alpha')).toBe(0);
    expect(compareSemver('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1); // fewer identifiers is lower
    expect(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.2')).toBe(-1); // numeric identifiers numerically
    expect(compareSemver('1.0.0-alpha.2', '1.0.0-alpha.10')).toBe(-1);
    expect(compareSemver('1.0.0-1', '1.0.0-rc')).toBe(-1); // numeric before alphanumeric
    expect(compareSemver('1.0.0-alpha', '1.0.0-beta')).toBe(-1); // alphanumeric lexically
  });

  it('returns null when either side is unparseable', () => {
    expect(compareSemver('dev', '1.0.0')).toBeNull();
    expect(compareSemver('1.0.0', 'dev')).toBeNull();
    expect(compareSemver('dev', 'dev')).toBeNull();
    expect(compareSemver('', '1.0.0')).toBeNull();
  });
});

describe('createUpdateChecker', () => {
  const release =
    (tag: string): FetchLike =>
    async () => ({
      ok: true,
      json: async () => ({ tag_name: tag, html_url: `https://github.com/fojia/spolix/releases/tag/${tag}` }),
    });
  const checker = (currentVersion: string, fetchFn: FetchLike) =>
    createUpdateChecker({ repo: 'fojia/spolix', currentVersion, fetchFn });

  it('reports a newer release as an update, without the leading v', async () => {
    const c = checker('0.1.0', release('v0.2.0'));
    expect(c.status()).toEqual({ update: null, checkedAt: null });
    await c.checkNow();
    expect(c.status().update).toEqual({
      version: '0.2.0',
      url: 'https://github.com/fojia/spolix/releases/tag/v0.2.0',
    });
    expect(typeof c.status().checkedAt).toBe('string');
  });

  it('does not report the same or an older release as an update', async () => {
    const same = checker('0.2.0', release('v0.2.0'));
    await same.checkNow();
    expect(same.status().update).toBeNull();
    expect(typeof same.status().checkedAt).toBe('string');

    const ahead = checker('0.3.0', release('v0.2.0'));
    await ahead.checkNow();
    expect(ahead.status().update).toBeNull();
  });

  it('reports a newer prerelease but never for a dev build', async () => {
    const pre = checker('0.1.0', release('v0.2.0-rc.1'));
    await pre.checkNow();
    expect(pre.status().update?.version).toBe('0.2.0-rc.1');

    const dev = checker('dev', release('v99.0.0'));
    await dev.checkNow();
    expect(dev.status().update).toBeNull();
    expect(typeof dev.status().checkedAt).toBe('string');
  });

  it('stays silent on network errors, non-ok responses and malformed bodies', async () => {
    const failing = checker('0.1.0', async () => {
      throw new Error('network down');
    });
    await failing.checkNow();
    expect(failing.status()).toEqual({ update: null, checkedAt: null });

    const notOk = checker('0.1.0', async () => ({ ok: false, json: async () => null }));
    await notOk.checkNow();
    expect(notOk.status()).toEqual({ update: null, checkedAt: null });

    const malformed = checker('0.1.0', async () => ({ ok: true, json: async () => ({ unexpected: true }) }));
    await malformed.checkNow();
    expect(malformed.status()).toEqual({ update: null, checkedAt: null });

    const badTag = checker('0.1.0', release('not-a-version'));
    await badTag.checkNow();
    expect(badTag.status()).toEqual({ update: null, checkedAt: null });
  });

  it('queries the configured repo with a user-agent header', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const c = createUpdateChecker({
      repo: 'example/fork',
      currentVersion: '0.1.0',
      fetchFn: async (url, init) => {
        calls.push({ url, headers: init.headers });
        return { ok: false, json: async () => null };
      },
    });
    await c.checkNow();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.github.com/repos/example/fork/releases/latest');
    expect(calls[0]!.headers['user-agent']).toContain('spolix');
  });
});
