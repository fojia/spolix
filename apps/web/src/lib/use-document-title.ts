import { APP_NAME } from '@app/shared';
import { useEffect } from 'react';

/** Sets `document.title` to `<parts…> · Spolix` and restores the bare product name on unmount. */
export function useDocumentTitle(...parts: (string | undefined | null)[]) {
  const title = [...parts.filter(Boolean), APP_NAME].join(' · ');
  useEffect(() => {
    document.title = title;
    return () => {
      document.title = APP_NAME;
    };
  }, [title]);
}
