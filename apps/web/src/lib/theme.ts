import { useSyncExternalStore } from 'react';

export const THEMES = ['light', 'dark', 'system'] as const;
export type Theme = (typeof THEMES)[number];

const STORAGE_KEY = 'spolix-theme';
const LEGACY_KEY = 'theme';
const media = matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();

const read = (): Theme => {
  let value = localStorage.getItem(STORAGE_KEY);
  const legacy = localStorage.getItem(LEGACY_KEY);
  if (value === null && legacy !== null) {
    value = legacy;
    localStorage.setItem(STORAGE_KEY, legacy);
    localStorage.removeItem(LEGACY_KEY);
  }
  return (THEMES as readonly string[]).includes(value ?? '') ? (value as Theme) : 'system';
};

function apply() {
  const theme = read();
  document.documentElement.classList.toggle(
    'dark',
    theme === 'dark' || (theme === 'system' && media.matches),
  );
}

media.addEventListener('change', apply);

export function setTheme(theme: Theme) {
  localStorage.setItem(STORAGE_KEY, theme);
  apply();
  listeners.forEach((l) => l());
}

export function useTheme() {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, read);
}
