import { useEffect, useRef } from 'react';

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/** Registers a keyboard shortcut. `key` is e.g. 'c', '/', 'mod+k'. Plain keys are ignored while typing. */
export function useHotkey(key: string, handler: (event: KeyboardEvent) => void, enabled = true) {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    if (!enabled) return;
    const withMod = key.startsWith('mod+');
    const base = withMod ? key.slice(4) : key;
    const listener = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (event.key.toLowerCase() !== base || mod !== withMod || event.altKey) return;
      if (!withMod && isTyping(event.target)) return;
      event.preventDefault();
      ref.current(event);
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [key, enabled]);
}
