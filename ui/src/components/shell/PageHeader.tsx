import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

/** A page's heading: icon, title, one-line purpose, and its main actions. */
export function PageHeader({
  icon: Icon, title, subtitle, actions, className, children,
}: {
  icon: LucideIcon;
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  className?: string;
  /** Content under the heading row, e.g. the page's tabs. */
  children?: React.ReactNode;
}) {
  return (
    <div className={cn('shrink-0 px-6 pt-5', className)}>
      <div className="flex items-center gap-3.5">
        <div className="flex size-10 items-center justify-center rounded-lg border bg-card text-brand-text">
          <Icon className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl leading-tight font-semibold tracking-tight">{title}</h1>
          {subtitle && <p className="truncate text-[13px] text-muted-foreground">{subtitle}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

/** A full page: header, then a body that fills the rest of the window. */
export function Page({ header, children, className }: {
  header: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {header}
      <div className={cn('min-h-0 flex-1', className)}>{children}</div>
    </div>
  );
}
