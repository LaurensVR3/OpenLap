import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { Crosshair, Trophy } from 'lucide-react';
import { fmtLapTime } from '@/lib/format';
import { convertSpeed, speedLabel, type SpeedUnit } from '@/lib/units';
import { cn } from '@/lib/utils';
import { nearestSample, timedLap, type TelemetryController } from './controller';

/** Every lap with its gap to the best and its sector times (the best of
 *  each sector highlighted); the theoretical best underneath. */
export function LapTable({ c }: { c: TelemetryController }) {
  const { t } = useTranslation();
  const laps = useStore(c.store, s => s.laps);
  const analysis = useStore(c.store, s => s.analysis);
  const lapIdx = useStore(c.store, s => s.lapIdx);
  const refMode = useStore(c.store, s => s.refMode);
  const manual = useStore(c.store, s => s.manualRef);
  const csv = useStore(c.store, s => s.csv);
  const cur = useRef<HTMLDivElement>(null);
  useEffect(() => { cur.current?.scrollIntoView({ block: 'nearest' }); }, [lapIdx]);

  if (!laps.length) return <p className="p-4 text-[13px] text-muted-foreground">{t('laps.none')}</p>;
  const best = Math.min(...laps.filter(l => timedLap(l) && l.duration).map(l => l.duration!), Infinity);
  const bestS = analysis?.best_sectors || [];
  const rows = analysis?.laps || [];
  const cols = `minmax(1.75rem,1fr) 4.2rem 3.4rem ${bestS.map(() => '2.7rem').join(' ')} 1.25rem`;
  const theo = analysis?.theoretical_best;

  return (
    <div className="text-[12.5px]">
      <div className="sticky top-0 z-10 grid h-7 items-center gap-x-1 border-b bg-card px-3 text-2xs font-medium tracking-wide text-muted-foreground uppercase" style={{ gridTemplateColumns: cols }}>
        <span>{t('laps.lap')}</span><span className="text-right">{t('laps.time')}</span><span className="text-right">{t('laps.gap')}</span>
        {bestS.map((_, j) => <span key={j} className="text-right">S{j + 1}</span>)}<span />
      </div>
      {laps.map((l, k) => {
        const gap = timedLap(l) && l.duration && Number.isFinite(best) ? l.duration - best : null;
        const secs = rows[k]?.sectors;
        const isRef = refMode === 'manual' && manual?.csv === csv && manual?.lapNum === l.lap_num;
        const on = k === lapIdx;
        return (
          <div
            key={k}
            ref={on ? cur : undefined}
            onClick={() => c.gotoLap(k)}
            className={cn(
              'group grid h-8 cursor-default items-center gap-x-1 px-2.5 tabular',
              on ? 'bg-brand-soft' : 'hover:bg-accent/60',
              !timedLap(l) && 'text-muted-foreground',
            )}
            style={{ gridTemplateColumns: cols }}
          >
            <span className="flex items-center gap-1.5">
              {on && <span className="size-1.5 rounded-full bg-primary" />}
              {l.is_outlap ? t('laps.out') : l.is_inlap ? t('laps.in') : l.lap_num}
            </span>
            <span className={cn('flex items-center justify-end gap-1 text-right', l.is_best && 'font-semibold text-brand-text')}>
              {l.is_best && <Trophy className="size-3" />}{fmtLapTime(l.duration)}
            </span>
            <span className={cn('text-right text-xs', gap != null && gap < 0.0005 ? 'font-medium text-brand-text' : 'text-muted-foreground')}>
              {gap == null ? '' : gap < 0.0005 ? t('laps.best') : `+${gap.toFixed(3)}`}
            </span>
            {bestS.map((b, j) => {
              const v = secs?.[j];
              const sb = v != null && b != null && Math.abs(v - b) < 0.0005;
              return (
                <span key={j} className={cn('text-right text-xs', sb ? 'font-semibold text-sector-best' : 'text-muted-foreground')}>
                  {v != null ? v.toFixed(2) : ''}
                </span>
              );
            })}
            {timedLap(l) ? (
              <button
                title={t('telemetry.compareWithLap')}
                aria-label={t('telemetry.compareWithLap')}
                onClick={e => { e.stopPropagation(); c.useLapAsRef(k); }}
                className={cn('flex justify-center rounded p-0.5', isRef ? 'text-chart-ref opacity-100' : 'text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground')}
              >
                <Crosshair className="size-3.5" />
              </button>
            ) : <span />}
          </div>
        );
      })}
      {theo != null && (
        <div
          className="grid h-8 items-center gap-x-1 border-t px-2.5 font-medium tabular"
          style={{ gridTemplateColumns: cols }}
          title={analysis?.sector_source === 'auto' ? t('telemetry.theoreticalAuto') : t('telemetry.theoreticalHint')}
        >
          <span className="truncate" >{t('telemetry.theoreticalShort')}</span>
          <span className="text-right">{fmtLapTime(theo)}</span>
          <span className="text-right text-xs text-success">{Number.isFinite(best) ? `−${(best - theo).toFixed(3)}` : ''}</span>
          {bestS.map((b, j) => <span key={j} className="text-right text-xs text-sector-best">{b != null ? b.toFixed(2) : ''}</span>)}
          <span />
        </div>
      )}
    </div>
  );
}

/** Minimum speed in every corner on this lap, against the session's best. */
export function CornerTable({ c, unit }: { c: TelemetryController; unit: SpeedUnit }) {
  const { t } = useTranslation();
  const analysis = useStore(c.store, s => s.analysis);
  const lapIdx = useStore(c.store, s => s.lapIdx);
  useStore(c.store, s => s.lapVersion);
  const corners = analysis?.corners || [];
  if (!corners.length) {
    return <p className="p-4 text-[13px] text-muted-foreground">{analysis ? t('telemetry.noCorners') : t('common.loading')}</p>;
  }
  const rows = analysis!.laps || [];
  const mine = rows[lapIdx]?.corners;
  const bestOf = (j: number) => Math.max(...rows.map(r => r.corners?.[j]).filter((v): v is number => v != null), -Infinity);
  const seekTo = (j: number) => {
    const lap = c.curLap(), cr = corners[j];
    if (!lap || lapIdx < 0) return;
    const i = nearestSample(lap, cr.lat, cr.lon);
    if (i >= 0) c.seekLapTime(Math.max(0, lap.points[i].t - 3));
  };
  const cols = 'minmax(3rem,1fr) 5rem 5rem 4rem';
  return (
    <div className="text-[12.5px]">
      <div className="sticky top-0 z-10 grid h-7 items-center gap-x-1 border-b bg-card px-3 text-2xs font-medium tracking-wide text-muted-foreground uppercase" style={{ gridTemplateColumns: cols }}>
        <span>{t('telemetry.corner')}</span>
        <span className="text-right">{t('telemetry.thisLap')}</span>
        <span className="text-right">{t('telemetry.bestMin')}</span>
        <span className="text-right">Δ</span>
      </div>
      {corners.map((cr, j) => {
        const v = mine?.[j], b = bestOf(j);
        const d = v != null && Number.isFinite(b) ? convertSpeed(v - b, unit) : null;
        return (
          <div key={j} onClick={() => seekTo(j)} title={t('telemetry.cornerHint', { unit: speedLabel(unit) })}
            className="grid h-8 cursor-default items-center gap-x-1 px-3 tabular hover:bg-accent/60" style={{ gridTemplateColumns: cols }}>
            <span className="font-medium">T{cr.num}</span>
            <span className="text-right">{v != null ? convertSpeed(v, unit).toFixed(1) : '—'}</span>
            <span className="text-right text-muted-foreground">{Number.isFinite(b) ? convertSpeed(b, unit).toFixed(1) : '—'}</span>
            <span className={cn('text-right text-xs', d == null ? '' : d > -0.5 ? 'text-success' : d < -3 ? 'text-destructive' : 'text-warning')}>
              {d == null ? '' : `${d >= 0 ? '+' : ''}${d.toFixed(1)}`}
            </span>
          </div>
        );
      })}
    </div>
  );
}
