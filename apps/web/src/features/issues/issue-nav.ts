import { useSyncExternalStore } from 'react';

let keys: string[] = [];
const listeners = new Set<() => void>();

export function setIssueNavKeys(next: string[]) {
  keys = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useIssueNeighbors(issueKey: string) {
  const all = useSyncExternalStore(subscribe, () => keys);
  const index = all.indexOf(issueKey);
  return {
    prev: index > 0 ? all[index - 1] : undefined,
    next: index >= 0 && index < all.length - 1 ? all[index + 1] : undefined,
  };
}
