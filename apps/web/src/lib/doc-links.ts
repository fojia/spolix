const WIKI_RE = /\/wiki\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const ISSUE_RE = /\/issues\/([A-Za-z][A-Za-z0-9]{1,9}-\d{1,9})/;

export type DocLink =
  { type: 'wiki'; pageId: string } | { type: 'issue'; key: string } | { type: 'external'; url: string };

/**
 * Classifies a link href found inside a document. Wiki links (`/wiki/<pageId>`)
 * and issue links (`/issues/KEY-N`) navigate inside the app; everything else
 * with a web-safe protocol opens in a new tab.
 */
export function parseDocLink(href: string): DocLink | null {
  let url: URL;
  try {
    url = new URL(href, window.location.origin);
  } catch {
    return null;
  }
  if (url.origin === window.location.origin) {
    const wiki = WIKI_RE.exec(url.pathname);
    if (wiki) return { type: 'wiki', pageId: wiki[1]!.toLowerCase() };
    const issue = ISSUE_RE.exec(url.pathname);
    if (issue) return { type: 'issue', key: issue[1]!.toUpperCase() };
  }
  if (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:') {
    return { type: 'external', url: url.href };
  }
  return null;
}
