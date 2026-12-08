import { APP_NAME } from '@app/shared';
import { cn } from '@/lib/utils.ts';

/** The product mark — same geometry as public/favicon.svg, themed via fill classes. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect width="32" height="32" rx="7" className="fill-primary" />
      <g className="fill-primary-foreground">
        <path d="M9 8h14a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H12v2h11a1 1 0 0 1 1 1v5h-4v-2H9a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
        <path d="M9 20h11v4H9a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1z" />
        <rect x="21" y="22" width="5" height="2" rx=".5" />
      </g>
    </svg>
  );
}

/** Logo mark plus the product wordmark. */
export function Brand({ className, markClassName }: { className?: string; markClassName?: string }) {
  return (
    <span className={cn('flex items-center gap-2', className)}>
      <LogoMark className={markClassName} />
      <span className="font-semibold tracking-tight">{APP_NAME}</span>
    </span>
  );
}
