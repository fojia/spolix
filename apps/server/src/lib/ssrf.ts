import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * SSRF guard for outbound webhook delivery.
 *
 * Webhook targets must be public http(s) URLs. The check is two-layered:
 * a synchronous static check (scheme + literal IP) used at registration time,
 * and a DNS-resolution check enforced on every delivery attempt and every
 * redirect hop. DNS rebinding between resolution and connect remains a
 * theoretical residual risk: closing it would require connecting to the
 * validated IP with a manual SNI/Host, which undici does not support simply.
 */

function parseIpv4(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const octets = parts.map((p) => {
    if (!/^\d{1,3}$/.test(p)) return -1;
    return Number(p);
  });
  return octets.every((o) => o >= 0 && o <= 255) ? octets : null;
}

/** Parses an IPv6 address (compressed or full, embedded IPv4 allowed) into 8 hextets. */
function parseIpv6(ip: string): number[] | null {
  let input = ip.toLowerCase();
  if (input.includes('.')) {
    // Embedded IPv4 tail (e.g. ::ffff:1.2.3.4): substitute the two hex hextets it
    // stands for, keeping the colon structure intact, then parse as pure hex.
    const at = input.lastIndexOf(':');
    if (at === -1) return null;
    const tailV4 = parseIpv4(input.slice(at + 1));
    if (!tailV4) return null;
    const hi = (((tailV4[0]! << 8) | tailV4[1]!) >>> 0).toString(16);
    const lo = (((tailV4[2]! << 8) | tailV4[3]!) >>> 0).toString(16);
    input = `${input.slice(0, at + 1)}${hi}:${lo}`;
  }
  if ((input.match(/::/g) ?? []).length > 1) return null;
  const [leftRaw, rightRaw, ...rest] = input.split('::');
  if (rest.length) return null;
  const left = leftRaw ? leftRaw.split(':') : [];
  const right = rightRaw ? rightRaw.split(':') : [];
  const groups = rightRaw === undefined ? left : [...left, ...right];
  if (rightRaw === undefined && groups.length !== 8) return null;
  if (rightRaw !== undefined && groups.length > 8) return null;
  const missing = 8 - groups.length;
  const hextets = rightRaw === undefined ? groups : [...left, ...Array(missing).fill('0'), ...right];
  const parsed = hextets.map((h) => {
    if (!/^[0-9a-f]{1,4}$/.test(h)) return -1;
    return parseInt(h, 16);
  });
  if (parsed.some((h) => h < 0)) return null;
  return parsed.length === 8 ? parsed : null;
}

function isPrivateIpv4(octets: number[]): boolean {
  const [a, b] = octets as [number, number, number, number];
  return (
    a === 0 || // "this network"
    a === 10 || // RFC 1918
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // CGNAT RFC 6598
    (a === 169 && b === 254) || // link-local (incl. cloud metadata 169.254.169.254)
    (a === 172 && b >= 16 && b <= 31) || // RFC 1918
    (a === 192 && b === 0) || // IETF protocol assignments
    (a === 192 && b === 168) || // RFC 1918
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51) || // documentation
    (a === 203 && b === 0) || // documentation
    a >= 224 // multicast + reserved
  );
}

function isPrivateIpv6(hextets: number[]): boolean {
  const [h0, h1, h2, , , h5, h6, h7] = hextets as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const zeroThrough = (n: number) => hextets.slice(0, n).every((h) => h === 0);
  // :: unspecified and ::1 loopback
  if (zeroThrough(7) && h7! <= 1) return true;
  // ::ffff:0:0/96 — IPv4-mapped: classify the embedded address.
  if (zeroThrough(5) && h5 === 0xffff) {
    return isPrivateIpv4([h6! >> 8, h6! & 0xff, h7! >> 8, h7! & 0xff]);
  }
  // 64:ff9b::/96 — well-known NAT64: the embedded IPv4 in the last 32 bits gets
  // translated, so classify it the same way.
  if (h0 === 0x64 && h1 === 0xff9b && hextets.slice(2, 6).every((h) => h === 0)) {
    return isPrivateIpv4([h6! >> 8, h6! & 0xff, h7! >> 8, h7! & 0xff]);
  }
  if ((h0! & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if ((h0! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((h0! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if (h0 === 0x2001 && h1 === 0x0db8) return true; // 2001:db8::/32 documentation
  // 64:ff9b:1::/48 local-use NAT64
  if (h0 === 0x64 && h1 === 0xff9b && h2 === 1) return true;
  return false;
}

/** True when the IP literal belongs to a loopback/private/reserved range. */
export function isPrivateIp(ip: string): boolean {
  const bare = ip.startsWith('[') && ip.endsWith(']') ? ip.slice(1, -1) : ip;
  const kind = isIP(bare);
  if (kind === 4) return isPrivateIpv4(parseIpv4(bare)!);
  if (kind === 6) {
    const hextets = parseIpv6(bare);
    return hextets ? isPrivateIpv6(hextets) : true;
  }
  return false;
}

/**
 * Synchronous webhook URL check: http(s) scheme and no private IP literal.
 * Hostnames pass here and are validated after DNS resolution at delivery time.
 * Returns an error reason or null when the URL passes.
 */
export function checkWebhookUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'not a valid URL';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return `scheme must be http or https`;
  if (url.username || url.password) return 'credentials in the URL are not allowed';
  const host = url.hostname;
  if (!host) return 'missing host';
  if (isIP(host) || (host.startsWith('[') && host.endsWith(']'))) {
    if (isPrivateIp(host)) return 'host is a private or reserved IP address';
  }
  return null;
}

/**
 * Full delivery-time check: static rules plus DNS resolution.
 * Any private resolved address rejects the target — one public A record does
 * not clear a hostname that also resolves to a private one.
 */
export async function assertPublicWebhookTarget(raw: string): Promise<void> {
  const staticError = checkWebhookUrl(raw);
  if (staticError) throw new Error(staticError);
  const host = new URL(raw).hostname;
  if (isIP(host) || (host.startsWith('[') && host.endsWith(']'))) return;
  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error('host does not resolve');
  }
  if (!addresses.length) throw new Error('host does not resolve');
  if (addresses.some((a) => isPrivateIp(a.address))) {
    throw new Error('host resolves to a private or reserved IP address');
  }
}

export type GuardedFetchOptions = {
  /** Skip all private-network checks (explicit operator opt-out for internal webhooks). */
  allowPrivate: boolean;
  /** Injectable for tests. */
  fetchFn?: typeof fetch;
  maxRedirects?: number;
};

/**
 * fetch() with per-hop SSRF validation. Redirects are followed manually so each
 * target is validated before connecting — undici's automatic redirect following
 * would connect to arbitrary hosts after the first validated one.
 */
export async function guardedFetch(
  url: string,
  init: RequestInit,
  options: GuardedFetchOptions,
): Promise<Response> {
  const fetchFn = options.fetchFn ?? fetch;
  const maxRedirects = options.maxRedirects ?? 3;
  let current = url;
  for (let hop = 0; ; hop++) {
    if (!options.allowPrivate) await assertPublicWebhookTarget(current);
    const response = await fetchFn(current, { ...init, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    if (!location) return response;
    if (hop >= maxRedirects) throw new Error('too many redirects');
    current = new URL(location, current).toString();
  }
}
