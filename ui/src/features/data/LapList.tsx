import { useTranslation } from 'react-i18next';
import { ListPlus, Trophy } from 'lucide-react';
import type { LapInfo } from '@/backend/types';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { fmtDelta, fmtLapTime } from '@/lib/format';
import { cn } from '@/lib/utils';

/** A session's laps with their gap to the best one, as bars. */
export function LapList({
  laps, loading, selectedIdx, onSelect, onOpen, onQueue, className,
}: {
  laps: LapInfo[] | undefined;
  loading?: boolean;
  selectedIdx?: number | null;
  onSelect?: (lap: LapInfo) => void;
  onOpen?: (lap: LapInfo) => void;
  onQueue?: (lap: LapInfo) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  if (loading) {
    return (
      <div className={cn('flex flex-col gap-1.5', className)}>
        {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-7 w-full" />)}
      </div>
    );
  }
  if (!laps?.length) return <p className="text-[13px] text-muted-foreground">{t('laps.none')}</p>;
  const timed = laps.filter(l => !l.is_outlap && !l.is_inlap && l.duration != null);
  const best = Math.min(...timed.map(l => l.duration!));
  // Bars show the gap to the best lap: full width at 3 % of it or more.
  const span = Number.isFinite(best) ? best * 0.03 : 1;

  return (
    <div className={cn('flex flex-col', className)} role="list">
      {laps.map(l => {
        const kind = l.is_outlap ? 'out' : l.is_inlap ? 'in' : null;
        const gap = !kind && l.duration != null && Number.isFinite(best) ? l.duration - best : null;
        const sel = selectedIdx === l.lap_idx;
        return (
          <div
            key={l.lap_idx}
            role="listitem"
            onClick={() => onSelect?.(l)}
            onDoubleClick={() => onOpen?.(l)}
            className={cn(
              'group grid h-8 grid-cols-[2.25rem_5.5rem_1fr_4.5rem_1.75rem] items-center gap-2 rounded-md px-2 text-[13px]',
              onSelect && 'cursor-default hover:bg-accent/60',
              sel && 'bg-brand-soft hover:bg-brand-soft',
            )}
          >
            <span className="text-muted-foreground tabular">{kind ? t(`laps.${kind}`) : l.lap_num}</span>
            <span className={cn('flex items-center gap-1 tabular', l.is_best && 'font-semibold text-brand-text', kind && 'text-muted-foreground')}>
              {l.is_best && <Trophy className="size-3.5" />}
              {fmtLapTime(l.duration)}
            </span>
            <span className="h-1.5 overflow-hidden rounded-full bg-muted">
              {gap != null && (
                <span
                  className={cn(
                    'block h-full rounded-full',
                    gap === 0 ? 'w-1.5 bg-sector-best' : gap < span / 6 ? 'bg-sector-pb' : gap < span / 2 ? 'bg-sector-slow' : 'bg-destructive/70',
                  )}
                  style={gap === 0 ? undefined : { width: `${Math.max(3, Math.min(1, gap / span) * 100)}%` }}
                />
              )}
            </span>
            <span className={cn('text-right text-xs tabular', gap === 0 ? 'text-brand-text' : 'text-muted-foreground')}>
              {gap == null ? '' : gap === 0 ? t('laps.best') : fmtDelta(gap)}
            </span>
            {onQueue && !kind ? (
              <Button
                variant="ghost"
                size="icon-xs"
                className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                title={t('laps.queue')}
                onClick={e => { e.stopPropagation(); onQueue(l); }}
              >
                <ListPlus />
              </Button>
            ) : <span />}
          </div>
        );
      })}
    </div>
  );
}
