import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/** One figure with its label (laps, best lap, top speed…). */
export function StatTile({
  icon: Icon, label, value, tone, className,
}: {
  icon?: LucideIcon;
  label: string;
  value: React.ReactNode;
  tone?: 'brand' | 'success' | 'warning';
  className?: string;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      <div className="flex items-center gap-1.5 text-muted-foreground">
        {Icon && <Icon className="size-3.5 shrink-0" />}
        <span className="truncate text-2xs font-medium tracking-wide uppercase">{label}</span>
      </div>
      <div
        className={cn(
          'tabular truncate text-[17px] leading-tight font-semibold',
          tone === 'brand' && 'text-brand-text',
          tone === 'success' && 'text-success',
          tone === 'warning' && 'text-warning',
        )}
      >
        {value}
      </div>
    </div>
  );
}
