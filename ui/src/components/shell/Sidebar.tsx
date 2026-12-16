import { NavLink } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ArrowUpCircle } from 'lucide-react';
import { useBackendStatus } from '@/backend/events';
import { api } from '@/backend/api';
import { useAbout, useConfig, useUpdateInfo } from '@/backend/queries';
import { cn } from '@/lib/utils';
import { Logo } from './Logo';
import { NAV } from './nav';
import { platform } from './window';
import { isTauri } from '@/backend/transport';

export function Sidebar() {
  const { t } = useTranslation();
  return (
    <aside className="flex w-56 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
      {/* On macOS the traffic lights sit over this row. */}
      <div
        data-tauri-drag-region
        className={cn('flex h-12 items-center px-4', isTauri() && platform === 'mac' && 'pl-20')}
      >
        <Logo className="pointer-events-none" />
      </div>
      <nav className="flex flex-col gap-0.5 px-2 pt-3" aria-label={t('app.name')}>
        {NAV.map(item => (
          <NavLink
            key={item.to}
            to={item.to}
            className={({ isActive }) =>
              cn(
                'group relative flex h-9 items-center gap-3 rounded-md px-3 text-[13px] font-medium transition-colors',
                'outline-none focus-visible:ring-2 focus-visible:ring-ring/60',
                isActive
                  ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                  : 'text-sidebar-foreground/80 hover:bg-accent hover:text-foreground',
              )
            }
          >
            {({ isActive }) => (
              <>
                <span
                  className={cn(
                    'absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-primary transition-opacity',
                    isActive ? 'opacity-100' : 'opacity-0',
                  )}
                />
                <item.icon
                  className={cn('size-[18px]', isActive ? 'text-brand-text' : 'text-muted-foreground group-hover:text-foreground')}
                  strokeWidth={isActive ? 2.25 : 2}
                />
                {t(item.labelKey)}
              </>
            )}
          </NavLink>
        ))}
      </nav>
      <div className="mt-auto flex flex-col gap-2 p-3">
        <BackendStatusCard />
        <VersionLine />
      </div>
    </aside>
  );
}

function BackendStatusCard() {
  const { t } = useTranslation();
  const status = useBackendStatus();
  const state = status.connected
    ? 'ok'
    : /stopped|reachable|did not start/i.test(status.message || '')
      ? 'down'
      : 'starting';
  return (
    <div
      className="flex items-center gap-2.5 rounded-md border border-sidebar-border bg-card/60 px-3 py-2"
      title={status.message || undefined}
    >
      <span className="relative flex size-2">
        {state === 'ok' && <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-40 [animation-duration:2.5s]" />}
        <span
          className={cn(
            'relative inline-flex size-2 rounded-full',
            state === 'ok' ? 'bg-success' : state === 'down' ? 'bg-destructive' : 'bg-warning',
          )}
        />
      </span>
      <div className="leading-tight">
        <div className="text-2xs text-muted-foreground">{t('app.backend')}</div>
        <div className={cn('text-xs font-medium', state === 'ok' ? 'text-success' : state === 'down' ? 'text-destructive' : 'text-warning')}>
          {state === 'ok' ? t('app.backendConnected') : state === 'down' ? t('app.backendDisconnected') : t('app.backendStarting')}
        </div>
      </div>
    </div>
  );
}

function VersionLine() {
  const { t } = useTranslation();
  const about = useAbout();
  const config = useConfig();
  const update = useUpdateInfo(!!config.data?.check_updates);
  const u = update.data;
  return (
    <div className="flex flex-col gap-1 px-1 text-2xs text-muted-foreground">
      {u?.newer && u.url && (
        <button
          type="button"
          onClick={() => api.openUrl(u.url!)}
          className="flex items-center gap-1 text-left font-medium text-brand-text hover:underline"
        >
          <ArrowUpCircle className="size-3.5" />
          {t('app.updateAvailable', { version: u.latest })}
        </button>
      )}
      <span className="tabular">v{about.data?.version ?? '…'}</span>
    </div>
  );
}
