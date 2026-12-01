export type RecentIssue = { key: string; title: string };

const KEY = 'spolix-recent-issues';
const MAX_RECENT = 10;

export function readRecent(userId: string): RecentIssue[] {
  try {
    const list = JSON.parse(localStorage.getItem(`${KEY}:${userId}`) ?? '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function pushRecent(userId: string, item: RecentIssue) {
  try {
    const list = [item, ...readRecent(userId).filter((i) => i.key !== item.key)];
    localStorage.setItem(`${KEY}:${userId}`, JSON.stringify(list.slice(0, MAX_RECENT)));
  } catch {
    // storage unavailable
  }
}

export function clearRecent(userId: string) {
  try {
    localStorage.removeItem(`${KEY}:${userId}`);
  } catch {
    // storage unavailable
  }
}
