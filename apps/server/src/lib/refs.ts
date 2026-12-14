import { parseIssueKey } from '@app/shared';

export type MentionCandidate = { id: string; name: string; email: string; deleted?: boolean };

export type ExtractedRefs = {
  /** User ids from `mention` nodes and `@name`/`@email` text patterns. */
  userIds: Set<string>;
  /** Issue keys like `PRJ-12` found in text (unresolved). */
  issueKeys: Set<string>;
  /** Page ids found in `/wiki/<id>` links. */
  pageIds: Set<string>;
};

const ISSUE_KEY = /\b([A-Z][A-Z0-9]{1,9}-\d{1,9})\b/g;
const WIKI_LINK = /\/wiki\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const AT_SIGN = /(^|[\s([{"'“‘])@/g;
const isWordChar = (ch: string | undefined) => ch !== undefined && /[\w@]/.test(ch);

function walk(node: unknown, visit: (node: Record<string, unknown>) => void) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
    return;
  }
  const record = node as Record<string, unknown>;
  visit(record);
  if (Array.isArray(record.content)) walk(record.content, visit);
}

/**
 * At each `@` that starts a word, the longest matching person name or email wins,
 * so "@John Doe" mentions only "John Doe", not also "John". `bob@corp.com` is
 * ignored because the `@` there doesn't start a word.
 */
function findTextMentions(text: string, people: MentionCandidate[]): Set<string> {
  const found = new Set<string>();
  const candidates = [...people].sort(
    (a, b) => Math.max(b.name.length, b.email.length) - Math.max(a.name.length, a.email.length),
  );
  for (const match of text.matchAll(AT_SIGN)) {
    const start = match.index + match[0].length;
    const rest = text.slice(start);
    const lower = rest.toLowerCase();
    for (const person of candidates) {
      let hit = false;
      for (const needle of [person.name, person.email]) {
        if (needle.length < 2 || !lower.startsWith(needle.toLowerCase())) continue;
        if (isWordChar(rest[needle.length])) continue;
        hit = true;
        break;
      }
      if (hit) {
        found.add(person.id);
        break;
      }
    }
  }
  return found;
}

/**
 * Extracts user mentions and issue-key references from a ProseMirror JSON document.
 * User mentions come from `mention` nodes (editor autocomplete) and `@Name`/`@email`
 * text patterns resolved against `people`.
 */
export function extractRefs(doc: unknown, candidates: MentionCandidate[]): ExtractedRefs {
  const people = candidates.filter((person) => !person.deleted);
  const userIds = new Set<string>();
  const texts: string[] = [];
  const hrefs: string[] = [];
  const mentionNodeIds = new Set<string>();
  const refPageIds = new Set<string>();

  walk(doc, (node) => {
    if (node.type === 'pageRef') {
      const pageId = (node.attrs as { pageId?: unknown } | undefined)?.pageId;
      if (typeof pageId === 'string' && WIKI_LINK.test(`/wiki/${pageId}`))
        refPageIds.add(pageId.toLowerCase());
      return;
    }
    if (node.type === 'mention') {
      const id = (node.attrs as { id?: unknown } | undefined)?.id;
      if (typeof id === 'string' && id) mentionNodeIds.add(id);
      return;
    }
    if (typeof node.text === 'string') texts.push(node.text);
    const marks = node.marks;
    if (Array.isArray(marks)) {
      for (const mark of marks) {
        const href = (mark as { attrs?: { href?: unknown } })?.attrs?.href;
        if (typeof href === 'string') hrefs.push(href);
      }
    }
  });

  const validIds = new Set(people.map((p) => p.id));
  for (const id of mentionNodeIds) if (validIds.has(id)) userIds.add(id);
  for (const id of findTextMentions(texts.join(' '), people)) userIds.add(id);

  const issueKeys = new Set<string>();
  const haystack = `${texts.join(' ')} ${hrefs.join(' ')}`;
  for (const match of haystack.matchAll(ISSUE_KEY)) {
    const key = match[1]!.toUpperCase();
    if (parseIssueKey(key)) issueKeys.add(key);
  }

  const pageIds = new Set<string>(refPageIds);
  for (const href of hrefs) {
    const match = WIKI_LINK.exec(href);
    if (match) pageIds.add(match[1]!.toLowerCase());
  }
  return { userIds, issueKeys, pageIds };
}
