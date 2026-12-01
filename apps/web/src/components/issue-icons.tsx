import type { Priority, StatusCategory } from '@app/shared';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bookmark,
  Bug,
  Circle,
  CircleAlert,
  CircleCheck,
  CornerDownRight,
  Equal,
  Layers,
  type LucideIcon,
  ListChecks,
  Minus,
  Square,
  SquareCheck,
  Zap,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils.ts';

export const TYPE_ICONS: Record<string, LucideIcon> = {
  square: Square,
  'circle-alert': CircleAlert,
  'square-check': SquareCheck,
  bug: Bug,
  zap: Zap,
  'list-checks': ListChecks,
  'circle-check': CircleCheck,
  layers: Layers,
  'corner-down-right': CornerDownRight,
  bookmark: Bookmark,
  circle: Circle,
};

/** Issue type icons are monochrome; the stored type color is intentionally ignored. */
export function TypeIcon({ icon, className }: { icon: string; className?: string }) {
  const Icon = TYPE_ICONS[icon] ?? Circle;
  return <Icon className={cn('size-4 shrink-0 text-muted-foreground', className)} />;
}

const PRIORITY_ICONS: Record<Priority, { icon: LucideIcon; className: string }> = {
  urgent: { icon: AlertTriangle, className: 'text-red-500' },
  high: { icon: ArrowUp, className: 'text-orange-500' },
  medium: { icon: Equal, className: 'text-yellow-500' },
  low: { icon: ArrowDown, className: 'text-sky-500' },
  none: { icon: Minus, className: 'text-muted-foreground' },
};

export function PriorityIcon({ priority, className }: { priority: Priority; className?: string }) {
  const { t } = useTranslation('issues');
  const { icon: Icon, className: color } = PRIORITY_ICONS[priority];
  return (
    <span title={t(`priority.${priority}`)} className="inline-flex">
      <Icon className={cn('size-4 shrink-0', color, className)} />
    </span>
  );
}

/** Outline status indicator: dashed ring (todo), half-filled pie (in progress), filled check (done). */
export function StatusProgress({
  category,
  color,
  className,
}: {
  category: StatusCategory | undefined;
  color: string;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 14 14"
      width={14}
      height={14}
      aria-hidden
      data-status-category={category}
      className={cn('size-3.5 shrink-0', className)}
    >
      {category === 'done' ? (
        <>
          <circle cx="7" cy="7" r="6.25" fill={color} stroke={color} strokeWidth="1.5" />
          <path
            d="M4.4 7.2 6.2 9l3.4-3.6"
            fill="none"
            stroke="white"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : category === 'in_progress' ? (
        <>
          <circle cx="7" cy="7" r="6.25" fill="none" stroke={color} strokeWidth="1.5" />
          <path d="M7 3.5a3.5 3.5 0 0 1 0 7Z" fill={color} />
        </>
      ) : (
        <circle
          cx="7"
          cy="7"
          r="6.25"
          fill="none"
          stroke={color}
          strokeWidth="1.5"
          pathLength={24}
          strokeDasharray={category === 'todo' ? '1.6 0.8' : undefined}
        />
      )}
    </svg>
  );
}

export function LabelChip({ name, color }: { name: string; color: string }) {
  return (
    <span
      className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium"
      style={{ backgroundColor: `${color}26`, color }}
    >
      {name}
    </span>
  );
}
