const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;

/** Minimal structural subset of the global fetch, injectable for tests. */
export type FetchLike = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal },
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

type SemverParts = { major: number; minor: number; patch: number; prerelease: (number | string)[] };

// x.y.z with an optional leading `v`, optional prerelease and ignored build metadata.
const SEMVER_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export function parseSemver(version: string): SemverParts | null {
  const match = SEMVER_RE.exec(version.trim());
  if (!match) return null;
  const [, major, minor, patch, prerelease] = match;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prerelease ? prerelease.split('.').map((id) => (/^\d+$/.test(id) ? Number(id) : id)) : [],
  };
}

/**
 * Semver 2.0 precedence: returns -1/0/1 like a comparator, or null when either
 * side is not a parseable x.y.z version (for example `dev`).
 */
export function compareSemver(a: string, b: string): number | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  // A release sorts after any of its prereleases.
  if (!pa.prerelease.length && !pb.prerelease.length) return 0;
  if (!pa.prerelease.length) return 1;
  if (!pb.prerelease.length) return -1;
  for (let i = 0; i < Math.max(pa.prerelease.length, pb.prerelease.length); i++) {
    const xa = pa.prerelease[i];
    const xb = pb.prerelease[i];
    if (xa === undefined) return -1; // fewer identifiers is lower precedence
    if (xb === undefined) return 1;
    if (xa === xb) continue;
    if (typeof xa === 'number' && typeof xb === 'number') return xa < xb ? -1 : 1;
    if (typeof xa === 'number') return -1; // numeric identifiers sort before alphanumeric ones
    if (typeof xb === 'number') return 1;
    return xa < xb ? -1 : 1;
  }
  return 0;
}

export type UpdateCheckerOptions = {
  /** GitHub `<owner>/<repo>` to query for the latest release. */
  repo: string;
  currentVersion: string;
  fetchFn?: FetchLike;
  intervalMs?: number;
  logger?: { warn: (obj: object, msg: string) => void };
};

/**
 * Polls the GitHub latest-release endpoint and caches the result in memory.
 * All network/parse failures are silent (instances may be air-gapped) and simply retried
 * on the next cycle. `start()` is called once after listen in production; tests drive
 * `checkNow()` manually with an injected fetch.
 */
export function createUpdateChecker({
  repo,
  currentVersion,
  fetchFn,
  intervalMs = CHECK_INTERVAL_MS,
  logger,
}: UpdateCheckerOptions) {
  const fetchImpl = fetchFn ?? (fetch as unknown as FetchLike);
  let latest: { latestVersion: string; url: string; checkedAt: Date } | null = null;
  let timer: NodeJS.Timeout | null = null;

  async function checkNow(): Promise<void> {
    try {
      const response = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: {
          accept: 'application/vnd.github+json',
          'user-agent': `spolix-update-check/${currentVersion}`,
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) return;
      const release = parseRelease(await response.json());
      if (release) latest = { ...release, checkedAt: new Date() };
    } catch (error) {
      logger?.warn({ err: error }, 'update check failed');
    }
  }

  function start(): void {
    if (timer) return;
    void checkNow();
    timer = setInterval(() => void checkNow(), intervalMs);
    timer.unref();
  }

  function stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
  }

  /** The cached release, exposed as an update only when it is newer than the running version. */
  function status(): { update: { version: string; url: string } | null; checkedAt: string | null } {
    if (!latest) return { update: null, checkedAt: null };
    const newer = compareSemver(latest.latestVersion, currentVersion);
    return {
      update: newer !== null && newer > 0 ? { version: latest.latestVersion, url: latest.url } : null,
      checkedAt: latest.checkedAt.toISOString(),
    };
  }

  return { checkNow, start, stop, status };
}

export type UpdateChecker = ReturnType<typeof createUpdateChecker>;

function parseRelease(body: unknown): { latestVersion: string; url: string } | null {
  if (typeof body !== 'object' || body === null) return null;
  const { tag_name, html_url } = body as Record<string, unknown>;
  if (typeof tag_name !== 'string' || typeof html_url !== 'string') return null;
  const version = tag_name.replace(/^v/, '');
  if (!parseSemver(version)) return null;
  return { latestVersion: version, url: html_url };
}
