import { useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';
import { parseDocLink } from '@/lib/doc-links.ts';

/**
 * Click handler for links inside document editors: wiki links open the page,
 * issue links open the issue (in a drawer when `onOpenIssue` is provided),
 * external links open in a new tab.
 */
export function useOpenDocLink(onOpenIssue?: (key: string) => void) {
  const navigate = useNavigate();
  return useCallback(
    (href: string) => {
      const target = parseDocLink(href);
      if (!target) return;
      if (target.type === 'wiki') {
        void navigate({ to: '/wiki/$pageId', params: { pageId: target.pageId } });
      } else if (target.type === 'issue') {
        if (onOpenIssue) onOpenIssue(target.key);
        else void navigate({ to: '/issues/$issueKey', params: { issueKey: target.key } });
      } else {
        window.open(target.url, '_blank', 'noopener,noreferrer');
      }
    },
    [navigate, onOpenIssue],
  );
}
