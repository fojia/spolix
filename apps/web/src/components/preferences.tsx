import { SUPPORTED_LOCALES, type Locale } from '@app/shared';
import { useTranslation } from 'react-i18next';
import { setLocale } from '@/lib/i18n.ts';
import { setTheme, THEMES, type Theme, useTheme } from '@/lib/theme.ts';
import { Select } from './ui/input.tsx';

export function LocaleSelect({
  value,
  onChange = setLocale,
  className,
}: {
  value?: Locale;
  onChange?: (locale: Locale) => void;
  className?: string;
}) {
  const { t, i18n } = useTranslation();
  return (
    <Select
      aria-label={t('language.label')}
      className={className}
      value={value ?? i18n.language}
      onChange={(e) => onChange(e.target.value as Locale)}
    >
      {SUPPORTED_LOCALES.map((l) => (
        <option key={l} value={l}>
          {t(`language.${l}`)}
        </option>
      ))}
    </Select>
  );
}

export function ThemeSelect({ className }: { className?: string }) {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <Select
      aria-label={t('theme.label')}
      className={className}
      value={theme}
      onChange={(e) => setTheme(e.target.value as Theme)}
    >
      {THEMES.map((th) => (
        <option key={th} value={th}>
          {t(`theme.${th}`)}
        </option>
      ))}
    </Select>
  );
}
