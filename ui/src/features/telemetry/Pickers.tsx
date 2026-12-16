import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Check, ChevronsUpDown, Loader2, Trophy, VideoOff } from 'lucide-react';
import { api } from '@/backend/api';
import type { LapInfo, LibrarySession } from '@/backend/types';
import { Button } from '@/components/ui/button';
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from '@/components/ui/command';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { fmtDateTime, fmtDay, fmtTimeOfDay, dayKey } from '@/lib/dates';
import { fmtLapTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { groupByDay } from '@/features/data/grouping';
import { timedLap, type ManualRef } from './controller';

/** Pick the session to watch: searchable, grouped by day. */
export function SessionPicker({ sessions, value, onChange, duplicates }: {
  sessions: LibrarySession[];
  value: LibrarySession | undefined;
  onChange: (csv: string) => void;
  duplicates: Map<string, string>;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const days = useMemo(() => groupByDay(sessions.filter(s => !duplicates.has(s.csv_path))), [sessions, duplicates]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" className="h-9 w-80 justify-between font-normal" aria-label={t('telemetry.session')}>
          {value ? (
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="truncate font-semibold">{value.track || t('data.noTrackName')}</span>
              <span className="truncate text-xs text-muted-foreground">{fmtDateTime(value.csv_start)}</span>
            </span>
          ) : <span className="text-muted-foreground">{t('telemetry.pickSession')}</span>}
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[26rem] p-0">
        <Command>
          <CommandInput placeholder={t('data.search')} />
          <CommandList className="max-h-[60vh]">
            <CommandEmpty>{t('data.noMatch')}</CommandEmpty>
            {days.map(g => (
              <CommandGroup key={g.day} heading={fmtDay(g.day)}>
                {g.sessions.map(s => (
                  <CommandItem
                    key={s.csv_path}
                    value={`${s.track} ${g.day} ${fmtDay(g.day)} ${fmtTimeOfDay(s.csv_start)} ${s.csv_path}`}
                    onSelect={() => { onChange(s.csv_path); setOpen(false); }}
                  >
                    <Check className={cn('size-4', s.csv_path === value?.csv_path ? 'opacity-100' : 'opacity-0')} />
                    <span className="w-11 text-muted-foreground tabular">{fmtTimeOfDay(s.csv_start)}</span>
                    <span className="truncate">{s.track || t('data.noTrackName')}</span>
                    {!s.video_paths.length && <VideoOff className="size-3.5 text-muted-foreground" />}
                    <span className="ml-auto text-xs text-muted-foreground tabular">{fmtLapTime(s.best)}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

interface AtTrack { csv_path: string; csv_start: string | null; track: string; best: number | null; has_video: boolean; current: boolean }

/** Compare with any lap of any session at this track. */
export function RefLapDialog({ open, onOpenChange, csv, laps, onPick }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  csv: string | null;
  laps: LapInfo[];
  onPick: (ref: ManualRef) => void;
}) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<AtTrack[] | null>(null);
  const [sel, setSel] = useState(0);
  const [lapList, setLapList] = useState<LapInfo[] | null>(null);

  useEffect(() => {
    if (!open || !csv) return;
    setRows(null); setSel(0);
    let live = true;
    api.getSessionsAtTrack(csv).then(r => { if (live) setRows((r || []) as AtTrack[]); }).catch(() => live && setRows([]));
    return () => { live = false; };
  }, [open, csv]);

  useEffect(() => {
    const r = rows?.[sel];
    if (!r) { setLapList(null); return; }
    if (r.current) { setLapList(laps); return; }
    setLapList(null);
    let live = true;
    api.getLaps(r.csv_path).then(l => live && setLapList(l || [])).catch(() => live && setLapList([]));
    return () => { live = false; };
  }, [rows, sel, laps]);

  const r = rows?.[sel];
  const timed = (lapList || []).filter(timedLap);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('telemetry.pickRefTitle')}</DialogTitle>
          <DialogDescription>{t('telemetry.pickRefHint')}</DialogDescription>
        </DialogHeader>
        <div className="grid h-[50vh] grid-cols-2 gap-3">
          <div className="overflow-y-auto rounded-md border">
            {rows == null ? (
              <div className="flex items-center gap-2 p-4 text-[13px] text-muted-foreground"><Loader2 className="size-4 animate-spin" />{t('telemetry.findingSessions')}</div>
            ) : !rows.length ? (
              <p className="p-4 text-[13px] text-muted-foreground">{t('telemetry.noSessionsAtTrack')}</p>
            ) : rows.map((x, i) => (
              <button key={x.csv_path} onClick={() => setSel(i)}
                className={cn('flex h-9 w-full items-center gap-2 px-3 text-left text-[13px]', i === sel ? 'bg-brand-soft' : 'hover:bg-accent/60')}>
                <span className="truncate">{x.current ? t('telemetry.thisSession') : fmtDateTime(x.csv_start)}</span>
                {!x.has_video && <VideoOff className="size-3.5 shrink-0 text-muted-foreground" />}
                <span className="ml-auto text-xs text-muted-foreground tabular">{fmtLapTime(x.best)}</span>
              </button>
            ))}
          </div>
          <div className="overflow-y-auto rounded-md border">
            {r && lapList == null ? (
              <div className="flex items-center gap-2 p-4 text-[13px] text-muted-foreground"><Loader2 className="size-4 animate-spin" />{t('common.loading')}</div>
            ) : r && !timed.length ? (
              <p className="p-4 text-[13px] text-muted-foreground">{t('telemetry.noTimedLaps')}</p>
            ) : timed.map(l => (
              <button key={l.lap_idx}
                onClick={() => { onPick({ csv: r!.csv_path, lapNum: l.lap_num, duration: l.duration, when: r!.current ? null : r!.csv_start }); onOpenChange(false); }}
                className="flex h-9 w-full items-center gap-2 px-3 text-left text-[13px] hover:bg-accent/60">
                <span>{t('laps.lapN', { n: l.lap_num })}</span>
                <span className={cn('ml-auto flex items-center gap-1 tabular', l.is_best && 'font-semibold text-brand-text')}>
                  {l.is_best && <Trophy className="size-3" />}{fmtLapTime(l.duration)}
                </span>
              </button>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function refLabel(t: TFunction, m: ManualRef | null): string {
  if (!m) return t('telemetry.ref.manual');
  return t('telemetry.refManualLabel', {
    lap: m.lapNum, time: fmtLapTime(m.duration), when: m.when ? ` · ${fmtDay(dayKey(m.when))}` : '',
  });
}
