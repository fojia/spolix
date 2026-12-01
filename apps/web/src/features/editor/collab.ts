import { HocuspocusProvider } from '@hocuspocus/provider';
import { useEffect, useState } from 'react';
import { Doc as YDoc } from 'yjs';

export const DOC_NAME_PREFIX = 'doc:';

const CARET_COLORS = ['#e11d48', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777'];

/** Stable caret color derived from the user id. */
export function caretColor(userId: string) {
  let hash = 0;
  for (const ch of userId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return CARET_COLORS[hash % CARET_COLORS.length]!;
}

function collabUrl() {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}/api/v1/collab`;
}

export type CollabSession = { document: YDoc; provider: HocuspocusProvider };

/**
 * Creates a Y.Doc + Hocuspocus provider for `doc:<documentId>`.
 * Destroyed on unmount; safe to call conditionally via a wrapper component.
 */
export function useCollabSession(documentId: string | undefined): CollabSession | null {
  const [session, setSession] = useState<CollabSession | null>(null);
  useEffect(() => {
    if (!documentId) return;
    const document = new YDoc();
    const provider = new HocuspocusProvider({
      url: collabUrl(),
      name: `${DOC_NAME_PREFIX}${documentId}`,
      document,
    });
    // Bootstrapping an external connection legitimately requires one state update.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSession({ document, provider });
    return () => {
      provider.destroy();
      document.destroy();
      setSession(null);
    };
  }, [documentId]);
  return session;
}
