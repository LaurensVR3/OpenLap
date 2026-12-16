import { useTranslation } from 'react-i18next';
import { Minus, Search, Square, X } from 'lucide-react';
import { Kbd } from '@/components/ui/kbd';
import { useUi } from '@/stores/ui';
import { cn } from '@/lib/utils';
import { drawsWindowControls, platform, windowControls } from './window';
import { ActivityIndicator } from './ActivityIndicator';

/** The top bar: global search (Ctrl+K) and, on Windows/Linux, the window buttons.
 *  Empty space drags the window. */
export function TitleBar() {
  const { t } = useTranslation();
  const open = useUi(s => s.setCommandOpen);
  const controls = drawsWindowControls();
  return (
    <header
      data-tauri-drag-region
      className={cn('flex h-12 shrink-0 items-center gap-3 bg-titlebar pl-4', !controls && 'pr-4')}
      onDoubleClick={e => {
        if (controls && e.target === e.currentTarget) windowControls.toggleMaximize();
      }}
    >
      <button
        type="button"
        onClick={() => open(true)}
        className={cn(
          'flex h-8 w-full max-w-md items-center gap-2 rounded-md border bg-card px-2.5 text-left text-[13px] text-muted-foreground',
          'transition-colors hover:border-input hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none',
        )}
      >
        <Search className="size-4 shrink-0" />
        <span className="flex-1 truncate">{t('app.search')}</span>
        <Kbd>{platform === 'mac' ? '⌘K' : 'Ctrl K'}</Kbd>
      </button>
      <div data-tauri-drag-region className="h-full flex-1" />
      <ActivityIndicator />
      {controls && (
        <div className="flex h-full">
          <WindowButton label={t('app.minimize')} onClick={windowControls.minimize}>
            <Minus className="size-4" />
          </WindowButton>
          <WindowButton label={t('app.maximize')} onClick={windowControls.toggleMaximize}>
            <Square className="size-3.5" />
          </WindowButton>
          <WindowButton label={t('app.close')} onClick={windowControls.close} danger>
            <X className="size-4" />
          </WindowButton>
        </div>
      )}
    </header>
  );
}

function WindowButton({
  label, onClick, danger, children,
}: { label: string; onClick: () => void; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'flex h-full w-12 items-center justify-center text-muted-foreground transition-colors',
        danger ? 'hover:bg-[#e81123] hover:text-white' : 'hover:bg-accent hover:text-foreground',
      )}
    >
      {children}
    </button>
  );
}
