import { APP_NAME } from '@app/shared';
import { cn } from '@/lib/utils.ts';

/** The product mark — same geometry as public/favicon.svg, themed via fill classes. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <rect width="32" height="32" rx="7" className="fill-primary" />
      <g className="fill-primary-foreground">
        <rect x="8" y="8" width="16" height="4" rx="1" />
        <rect x="8" y="8" width="4" height="10" rx="1" />
        <rect x="8" y="14" width="16" height="4" rx="1" />
        <rect x="20" y="14" width="4" height="10" rx="1" />
        <rect x="8" y="20" width="16" height="4" rx="1" />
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
