import { useTranslation } from 'react-i18next';
import { Dialog } from '@/components/ui/dialog.tsx';

const ROWS = [
  { keys: 'Ctrl/⌘ K', i18n: 'palette' },
  { keys: '/', i18n: 'search' },
  { keys: 'C', i18n: 'create' },
  { keys: 'J / K', i18n: 'nextPrev' },
  { keys: 'Esc', i18n: 'close' },
  { keys: '?', i18n: 'help' },
] as const;

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation('common');
  return (
    <Dialog open={open} onClose={onClose} title={t('shortcuts.title')} className="max-w-sm">
      <dl className="grid gap-2 p-4">
        {ROWS.map((row) => (
          <div key={row.keys} className="flex items-center justify-between gap-4 text-sm">
            <dt className="text-muted-foreground">{t(`shortcuts.${row.i18n}`)}</dt>
            <dd>
              <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-xs">{row.keys}</kbd>
            </dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
