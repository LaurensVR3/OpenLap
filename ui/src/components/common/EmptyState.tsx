import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/** What to show where there is nothing yet, and what to do about it. */
export function EmptyState({
  icon: Icon, title, description, action, className,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex h-full flex-col items-center justify-center gap-3 p-8 text-center', className)}>
      <div className="flex size-12 items-center justify-center rounded-xl border bg-card text-muted-foreground">
        <Icon className="size-6" />
      </div>
      <div className="max-w-sm">
        <div className="font-semibold">{title}</div>
        {description && <p className="mt-1 text-[13px] text-muted-foreground">{description}</p>}
      </div>
      {action}
    </div>
  );
}
