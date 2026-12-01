import { defaultNS, NAMESPACES, resources } from '@app/i18n';
import { DEFAULT_LOCALE, isLocale, type Locale } from '@app/shared';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

const STORAGE_KEY = 'spolix-locale';
const LEGACY_KEY = 'locale';

function detectLocale(): Locale {
  let stored = localStorage.getItem(STORAGE_KEY);
  const legacy = localStorage.getItem(LEGACY_KEY);
  if (stored === null && legacy !== null) {
    stored = legacy;
    localStorage.setItem(STORAGE_KEY, legacy);
    localStorage.removeItem(LEGACY_KEY);
  }
  if (isLocale(stored)) return stored;
  const browser = navigator.languages.map((l) => l.split('-')[0]).find(isLocale);
  return browser ?? DEFAULT_LOCALE;
}

export function setLocale(locale: Locale) {
  localStorage.setItem(STORAGE_KEY, locale);
  document.documentElement.lang = locale;
  if (i18n.language !== locale) void i18n.changeLanguage(locale);
}

const initial = detectLocale();
document.documentElement.lang = initial;

void i18n.use(initReactI18next).init({
  resources,
  lng: initial,
  fallbackLng: DEFAULT_LOCALE,
  ns: NAMESPACES,
  defaultNS,
  interpolation: { escapeValue: false },
});

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: typeof defaultNS;
    resources: (typeof resources)['en'];
  }
}

export default i18n;
