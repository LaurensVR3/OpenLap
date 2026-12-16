import { memo, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { FileWarning, Layers, Trophy } from 'lucide-react';
import type { LibrarySession } from '@/backend/types';
import { SyncBadge, syncState } from '@/components/common/SyncBadge';
import { baseName, fmtLapTime } from '@/lib/format';
import { fmtDay, fmtTimeOfDay } from '@/lib/dates';
import { cn } from '@/lib/utils';
import { CameraLinkButton } from './CameraLinkButton';
import type { DayGroup } from './grouping';

export const ROW_GRID = 'grid grid-cols-[3.25rem_minmax(0,1fr)_5.5rem_2.75rem_5.25rem_6.5rem] items-center gap-x-3';

/** The sessions, grouped by day, newest first. */
export function SessionList({
  groups, selected, onSelect, onOpen, duplicates,
}: {
  groups: DayGroup[];
  duplicates: Map<string, string>;
  selected: string | null;
  onSelect: (csv: string) => void;
  onOpen: (csv: string) => void;
}) {
  const { t } = useTranslation();
  const scroller = useRef<HTMLDivElement>(null);
  const flat = useMemo(() => groups.flatMap(g => g.sessions.map(s => s.csv_path)), [groups]);

  // Keep the selected row in view when it changes from outside (palette, keys).
  useEffect(() => {
    if (!selected) return;
    const el = scroller.current?.querySelector<HTMLElement>(`[data-csv="${CSS.escape(selected)}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!flat.length) return;
    const i = selected ? flat.indexOf(selected) : -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? Math.min(flat.length - 1, i + 1) : Math.max(0, i - 1);
      onSelect(flat[next < 0 ? 0 : next]);
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      onSelect(flat[e.key === 'Home' ? 0 : flat.length - 1]);
    } else if (e.key === 'Enter' && selected) {
      e.preventDefault();
      onOpen(selected);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={cn(ROW_GRID, 'h-8 shrink-0 border-b px-4 text-2xs font-medium tracking-wide text-muted-foreground uppercase')}>
        <span>{t('data.col.time')}</span>
        <span>{t('data.col.track')}</span>
        <span>{t('data.col.source')}</span>
        <span className="text-right">{t('data.col.laps')}</span>
        <span className="text-right">{t('data.col.best')}</span>
        <span>{t('data.col.sync')}</span>
      </div>
      <div
        ref={scroller}
        role="listbox"
        aria-label={t('data.sessions')}
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="min-h-0 flex-1 overflow-y-auto pb-4 outline-none"
      >
        {groups.map(g => (
          <section key={g.day || 'unknown'} aria-label={g.day ? fmtDay(g.day) : t('data.unknownDate')}>
            <div className="sticky top-0 z-10 flex h-9 items-center gap-2 border-b bg-background/95 px-4 backdrop-blur">
              <span className="text-[12.5px] font-semibold">{g.day ? fmtDay(g.day) : t('data.unknownDate')}</span>
              {g.tracks.length > 0 && (
                <span className="truncate text-xs text-muted-foreground">· {g.tracks.join(', ')}</span>
              )}
              <span className="ml-auto text-2xs text-muted-foreground tabular">
                {t('data.sessionCount', { count: g.sessions.length })}
              </span>
              {g.day && <CameraLinkButton day={g.day} sessions={g.sessions} />}
            </div>
            {g.sessions.map(s => (
              <SessionRow
                key={s.csv_path}
                s={s}
                selected={s.csv_path === selected}
                dayBest={s.csv_path === g.bestCsv}
                duplicateOf={duplicates.get(s.csv_path)}
                onSelect={onSelect}
                onOpen={onOpen}
              />
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}

const SessionRow = memo(function SessionRow({
  s, selected, dayBest, duplicateOf, onSelect, onOpen,
}: {
  s: LibrarySession;
  selected: boolean;
  dayBest: boolean;
  duplicateOf?: string;
  onSelect: (csv: string) => void;
  onOpen: (csv: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="option"
      aria-selected={selected}
      data-csv={s.csv_path}
      onClick={() => onSelect(s.csv_path)}
      onDoubleClick={() => onOpen(s.csv_path)}
      className={cn(
        ROW_GRID,
        'relative h-10 cursor-default border-b border-border/50 px-4 text-[13px] transition-colors',
        selected ? 'bg-brand-soft' : 'hover:bg-accent/60',
        duplicateOf && !selected && 'text-muted-foreground [&_*]:text-muted-foreground',
      )}
    >
      {selected && <span className="absolute inset-y-1.5 left-0 w-[3px] rounded-r-full bg-primary" />}
      <span className="tabular text-muted-foreground">{fmtTimeOfDay(s.csv_start)}</span>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={cn('truncate font-medium', !s.track && 'text-muted-foreground italic')} title={s.csv_path}>
          {s.track || t('data.noTrackName')}
        </span>
        {duplicateOf && (
          <span
            title={t('data.duplicateOf', { file: baseName(duplicateOf) })}
            className="shrink-0 rounded border px-1 text-2xs leading-4 font-medium"
          >
            {t('data.duplicate')}
          </span>
        )}
        {s.secondary && (
          <span title={t('data.hasSecondary')} className="shrink-0 text-muted-foreground">
            <Layers className="size-3.5" />
          </span>
        )}
      </span>
      <span className="truncate text-xs text-muted-foreground">{s.source}</span>
      <span className="text-right tabular text-muted-foreground">{s.lap_count ?? '—'}</span>
      <span className={cn('flex items-center justify-end gap-1 tabular', dayBest && 'font-semibold text-brand-text')}>
        {dayBest && <Trophy className="size-3.5" aria-label={t('data.dayBest')} />}
        {s.best != null ? fmtLapTime(s.best) : '—'}
      </span>
      <span>
        {s.needs_conversion ? (
          <span className="inline-flex h-5 items-center gap-1 rounded-full bg-warning-soft px-1.5 text-2xs font-medium text-warning">
            <FileWarning className="size-3" />
            {t('data.needsConversion')}
          </span>
        ) : (
          <SyncBadge state={syncState(s)} />
        )}
      </span>
    </div>
  );
});
