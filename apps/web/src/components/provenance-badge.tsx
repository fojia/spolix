import { Bot } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function ProvenanceBadge({ via }: { via?: string | null }) {
  const { t } = useTranslation();
  if (!via) return null;
  const label =
    via === 'agent'
      ? t('provenance.agent')
      : via.startsWith('mcp:')
        ? t('provenance.mcpClient', { client: via.slice(4) })
        : t('provenance.mcp');
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
      <Bot className="size-3" />
      {label}
    </span>
  );
}
