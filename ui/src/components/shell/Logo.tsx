import { cn } from '@/lib/utils';

/** The chequered-flag mark (same drawing as ui/public/logo-mark.svg). */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 48" className={cn('h-5 w-auto', className)} aria-hidden="true">
      <g transform="skewX(-18) translate(12 0)" fill="var(--primary)">
        <rect x="0" y="0" width="12" height="12" rx="1.5" />
        <rect x="24" y="0" width="12" height="12" rx="1.5" />
        <rect x="12" y="12" width="12" height="12" rx="1.5" />
        <rect x="36" y="12" width="12" height="12" rx="1.5" />
        <rect x="0" y="24" width="12" height="12" rx="1.5" />
        <rect x="24" y="24" width="12" height="12" rx="1.5" />
        <rect x="12" y="36" width="12" height="12" rx="1.5" opacity=".55" />
        <rect x="36" y="36" width="12" height="12" rx="1.5" opacity=".55" />
      </g>
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <LogoMark />
      <span className="text-[15px] font-bold italic tracking-tight">OpenLap</span>
    </div>
  );
}
