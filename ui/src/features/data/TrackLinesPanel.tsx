import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Eraser, Flag, Loader2, Plus, RotateCcw, SplitSquareHorizontal } from 'lucide-react';
import { api } from '@/backend/api';
import { invalidateSession, keys, queryClient, useTrackLines } from '@/backend/queries';
import { TrackOutline } from '@/components/common/TrackOutline';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

type Mode = 'none' | 'finish' | 'sector';

/**
 * Where laps are cut: the start/finish line and sector lines of the
 * circuit. Lines belong to the place, so every session at the track uses
 * them.
 */
export function TrackLinesPanel({ csv }: { csv: string }) {
  const { t } = useTranslation();
  const lines = useTrackLines(csv);
  const [mode, setMode] = useState<Mode>('none');
  const [busy, setBusy] = useState(false);
  const d = lines.data;

  const change = async (kind: 'finish' | 'sector' | 'clear_sectors' | 'reset', lat = 0, lon = 0) => {
    setBusy(true);
    try {
      const r = await api.setTrackLine(csv, kind, lat, lon);
      queryClient.setQueryData(keys.trackLines(csv), r);
      // Every session at this track may be cut differently now.
      queryClient.invalidateQueries({ queryKey: ['summary'] });
      queryClient.invalidateQueries({ queryKey: ['laps'] });
      queryClient.invalidateQueries({ queryKey: ['analysis'] });
      invalidateSession(csv);
      queryClient.invalidateQueries({ queryKey: keys.library });
      if (kind === 'finish') toast.success(t('lines.finishPlaced'));
      if (kind === 'sector') toast.success(t('lines.sectorAdded', { n: r.sectors.length }));
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
      setMode('none');
    }
  };

  if (lines.isLoading) return <Skeleton className="aspect-[4/3] w-full rounded-lg" />;
  if (!d || d.outline.lats.length < 2) {
    return <p className="rounded-lg bg-muted p-4 text-[13px] text-muted-foreground">{t('lines.noGps')}</p>;
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-2 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
        <SplitSquareHorizontal className="mt-px size-3.5 shrink-0" />
        <span>
          {d.user ? t('lines.userLines', { count: d.sectors.length }) : t('lines.autoLines')}{' '}
          {t('lines.sharedHint')}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={mode === 'finish' ? 'default' : 'outline'} onClick={() => setMode(mode === 'finish' ? 'none' : 'finish')}>
          <Flag /> {d.user ? t('lines.moveFinish') : t('lines.placeFinish')}
        </Button>
        <Button size="sm" variant={mode === 'sector' ? 'default' : 'outline'} onClick={() => setMode(mode === 'sector' ? 'none' : 'sector')}>
          <Plus /> {t('lines.addSector')}
        </Button>
        {d.sectors.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => change('clear_sectors')}>
            <Eraser /> {t('lines.clearSectors')}
          </Button>
        )}
        {d.user && (
          <Button size="sm" variant="ghost" onClick={() => change('reset')}>
            <RotateCcw /> {t('lines.reset')}
          </Button>
        )}
      </div>
      <div
        className={cn(
          'relative aspect-[4/3] w-full overflow-hidden rounded-lg border bg-card',
          mode !== 'none' && 'ring-2 ring-primary',
        )}
      >
        <TrackOutline
          lats={d.outline.lats}
          lons={d.outline.lons}
          finish={d.finish}
          sectors={d.sectors}
          onPick={mode === 'none' || busy ? undefined : (lat, lon) => change(mode as 'finish' | 'sector', lat, lon)}
        />
        {mode !== 'none' && (
          <div className="absolute inset-x-0 top-0 flex items-center justify-between gap-2 bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground">
            {mode === 'finish' ? t('lines.clickFinish') : t('lines.clickSector')}
            <button className="underline-offset-2 hover:underline" onClick={() => setMode('none')}>
              {t('common.cancel')}
            </button>
          </div>
        )}
        {busy && (
          <div className="absolute inset-0 flex items-center justify-center bg-background/50">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        )}
      </div>
    </div>
  );
}
