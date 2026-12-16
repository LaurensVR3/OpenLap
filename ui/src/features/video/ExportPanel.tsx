/**
 * Exporting: what of the session on screen to add to the queue (a lap, a
 * range, the fastest, every lap, the whole session; padding; overlay only),
 * the queue itself (from every view), where files go, and the running
 * export's progress and log. Ported from the 0.x editor's export bar and
 * the Export page.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  CircleCheck, CircleX, Clapperboard, FolderOpen, ListPlus, Loader2, Play, Settings2, Square, Trash2, X,
} from 'lucide-react';
import { api } from '@/backend/api';
import { keys, queryClient, useConfig, useLibrary } from '@/backend/queries';
import type { AppConfig, LapInfo, LibrarySession } from '@/backend/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { fmtDateTime } from '@/lib/dates';
import { fmtLapTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useActivity } from '@/stores/activity';
import { makeItem, queueKey, useExportQueue, type ExportScope, type QueueItem } from '@/stores/exportQueue';
import { useViewPref } from '@/stores/prefs';
import { timedLap } from '@/features/telemetry/controller';
import { cancelExport, startExport } from './exporting';

const SCOPES: ExportScope[] = ['selected_lap', 'lap_range', 'fastest', 'all_laps', 'full'];

function describe(t: ReturnType<typeof useTranslation>['t'], i: QueueItem): string {
  if (i.scope === 'selected_lap') {
    return `${t('queue.scope.selected_lap', { lap: i.lap_num ?? (i.lap_idx != null ? i.lap_idx + 1 : '?') })}${i.duration ? ` · ${fmtLapTime(i.duration)}` : ''}`;
  }
  if (i.scope === 'lap_range') return t('queue.scope.lap_range', { from: i.lap_range_start, to: i.lap_range_end });
  return t(`queue.scope.${i.scope}`);
}

/** What to add from the session on screen. */
function AddFromSession({ session, laps, lapIdx }: { session: LibrarySession; laps: LapInfo[]; lapIdx: number }) {
  const { t } = useTranslation();
  const add = useExportQueue(q => q.add);
  const running = useActivity(s => s.items.export.running);
  const [scope, setScope] = useViewPref<ExportScope>('export.scope', 'selected_lap');
  const [padding, setPadding] = useViewPref<number>('export.padding', 5);
  const [overlayOnlyPref, setOverlayOnly] = useViewPref<boolean>('export.overlayOnly', false);
  const timed = useMemo(() => laps.filter(timedLap), [laps]);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [padText, setPadText] = useState(String(padding));
  useEffect(() => { setPadText(String(padding)); }, [padding]);
  // A new session: the range starts as all its laps.
  useEffect(() => {
    setRange(timed.length ? [timed[0].lap_num, timed[timed.length - 1].lap_num] : null);
  }, [session.csv_path, timed.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const noVideo = !session.video_paths.length;
  const overlayOnly = overlayOnlyPref || noVideo;
  const lap = laps[lapIdx];
  const lapOk = !!lap && timedLap(lap);

  const item = (): QueueItem | null => {
    if (scope === 'selected_lap' && !lapOk) return null;
    if (scope === 'lap_range' && !range) return null;
    return makeItem(session, scope, {
      lap: scope === 'selected_lap' ? lap : undefined,
      range: scope === 'lap_range' && range ? [Math.min(...range), Math.max(...range)] : undefined,
      padding,
      overlayOnly,
    });
  };
  const onAdd = () => {
    const it = item();
    if (!it) return;
    if (add([it])) toast.success(t('queue.added', { what: describe(t, it) }));
    else toast.info(t('queue.already'));
  };
  const onExportNow = async () => {
    const it = item();
    if (!it) return;
    // Only this one: anything already queued waits for "Export the queue".
    add([it]);
    await startExport([it]);
  };

  return (
    <section className="flex flex-col gap-3 px-3 py-3">
      <h4 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">{t('export.fromSession')}</h4>
      <div className="flex min-h-8 items-center gap-3">
        <Label htmlFor="ex-scope" className="w-20 shrink-0 text-xs font-normal text-muted-foreground">{t('export.what')}</Label>
        <Select value={scope} onValueChange={v => setScope(v as ExportScope)}>
          <SelectTrigger id="ex-scope" size="sm" className="min-w-0 flex-1"><SelectValue /></SelectTrigger>
          <SelectContent>
            {SCOPES.map(s => (
              <SelectItem key={s} value={s}>
                {s === 'selected_lap'
                  ? (lapOk ? `${t('export.thisLap')} (${t('laps.lapN', { n: lap.lap_num })} · ${fmtLapTime(lap.duration)})` : t('export.thisLap'))
                  : s === 'lap_range' ? t('export.lapRange') : t(`queue.scope.${s}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {scope === 'selected_lap' && !lapOk && (
        <p className="-mt-1 text-xs text-warning">{t('export.notALap')}</p>
      )}
      {scope === 'lap_range' && range && (
        <div className="flex min-h-8 items-center gap-3">
          <span className="w-20 shrink-0 text-xs text-muted-foreground">{t('export.laps')}</span>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {[0, 1].map(k => (
              <Select key={k} value={String(range[k])} onValueChange={v => setRange(r => (r ? (k ? [r[0], +v] : [+v, r[1]]) : r))}>
                <SelectTrigger size="sm" className="min-w-0 flex-1" aria-label={k ? t('export.to') : t('export.from')}><SelectValue /></SelectTrigger>
                <SelectContent className="max-h-[50vh]">
                  {timed.map(l => (
                    <SelectItem key={l.lap_num} value={String(l.lap_num)}>
                      {t('laps.lapN', { n: l.lap_num })} <span className="text-muted-foreground tabular">{fmtLapTime(l.duration)}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ))}
          </div>
        </div>
      )}
      {scope === 'lap_range' && !range && <p className="-mt-1 text-xs text-warning">{t('export.noLaps')}</p>}
      <div className="flex min-h-8 items-center gap-3">
        <Label htmlFor="ex-pad" className="w-20 shrink-0 text-xs font-normal text-muted-foreground">{t('export.padding')}</Label>
        <div className="flex items-center gap-2">
          <Input
            id="ex-pad"
            className="h-8 w-20 text-right tabular"
            inputMode="decimal"
            value={padText}
            disabled={scope === 'full'}
            onChange={e => setPadText(e.target.value)}
            onBlur={() => {
              const v = parseFloat(padText.replace(',', '.'));
              if (Number.isFinite(v)) setPadding(Math.min(60, Math.max(0, v)));
              else setPadText(String(padding));
            }}
            onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
          />
          <span className="text-xs text-muted-foreground">{t('export.paddingHint')}</span>
        </div>
      </div>
      <div className="flex items-start gap-3">
        <span className="w-20 shrink-0 pt-0.5 text-xs text-muted-foreground">{t('export.output')}</span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center gap-2">
            <Switch id="ex-ovl" size="sm" checked={overlayOnly} disabled={noVideo} onCheckedChange={setOverlayOnly} />
            <Label htmlFor="ex-ovl" className="text-xs font-normal">{t('export.overlayOnly')}</Label>
          </div>
          <p className="text-xs text-muted-foreground">
            {noVideo ? t('export.overlayOnlyNoVideo') : overlayOnly ? t('export.overlayOnlyHint') : t('export.withVideoHint')}
          </p>
        </div>
      </div>
      <div className="flex gap-2 pt-1">
        <Button size="sm" variant="outline" className="flex-1" onClick={onAdd}><ListPlus /> {t('export.addToQueue')}</Button>
        <Button size="sm" className="flex-1" disabled={running} onClick={onExportNow}><Play /> {t('export.exportNow')}</Button>
      </div>
    </section>
  );
}

function QueueList() {
  const { t } = useTranslation();
  const items = useExportQueue(q => q.items);
  const remove = useExportQueue(q => q.remove);
  const clear = useExportQueue(q => q.clear);
  const add = useExportQueue(q => q.add);
  const pending = useExportQueue(q => q.pending);
  const running = useActivity(s => s.items.export.running);
  const lib = useLibrary().data;
  const groups = useMemo(() => {
    const m = new Map<string, QueueItem[]>();
    for (const i of items) m.set(i.csv_path, [...(m.get(i.csv_path) || []), i]);
    return [...m.entries()];
  }, [items]);
  const busy = new Set(running ? pending || [] : []);

  return (
    <section className="flex flex-col gap-2 border-t px-3 py-3">
      <div className="flex items-center gap-2">
        <h4 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">{t('export.queue', { count: items.length })}</h4>
        {items.length > 0 && !running && (
          <Button
            variant="ghost"
            size="xs"
            className="ml-auto text-muted-foreground"
            onClick={() => {
              const was = items;
              clear();
              toast(t('export.cleared', { count: was.length }), { action: { label: t('common.undo'), onClick: () => add(was) } });
            }}
          >
            <Trash2 /> {t('export.clearQueue')}
          </Button>
        )}
      </div>
      {!items.length && <p className="py-2 text-xs text-muted-foreground">{t('export.queueEmpty')}</p>}
      <ul className="flex flex-col gap-2">
        {groups.map(([csv, list]) => {
          const s = lib?.sessions.find(x => x.csv_path === csv);
          return (
            <li key={csv} className="rounded-md border">
              <div className="flex items-baseline gap-2 border-b px-2.5 py-1.5 text-xs">
                <span className="truncate font-medium">{s?.track || list[0].track || csv.split(/[\\/]/).pop()}</span>
                <span className="ml-auto shrink-0 text-muted-foreground">{fmtDateTime(s?.csv_start || list[0].csv_start)}</span>
              </div>
              <ul>
                {list.map(i => {
                  const k = queueKey(i);
                  return (
                    <li key={k} className="flex h-8 items-center gap-2 px-2.5 text-sm">
                      {busy.has(k) ? <Loader2 className="size-3.5 shrink-0 animate-spin text-brand-text" /> : <Clapperboard className="size-3.5 shrink-0 text-muted-foreground" />}
                      <span className="min-w-0 flex-1 truncate">{describe(t, i)}</span>
                      {i.overlay_only && <span className="rounded-sm bg-muted px-1 text-2xs text-muted-foreground" title={t('export.overlayOnly')}>{t('export.overlayTag')}</span>}
                      {i.scope !== 'full' && <span className="text-2xs text-muted-foreground tabular" title={t('export.padding')}>±{i.padding ?? 5}s</span>}
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        disabled={busy.has(k)}
                        aria-label={t('export.removeItem', { what: describe(t, i) })}
                        onClick={() => remove(k)}
                      >
                        <X />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function OutputSettings({ config }: { config: AppConfig | undefined }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const encoder = config?.encoder || 'libx264';
  const res = config?.output_height ? `${config.output_height}p` : t('export.sourceRes');
  const fps = config?.output_fps ? `${config.output_fps} fps` : t('export.sourceFps');
  const quality = config?.bitrate_kbps ? `${(config.bitrate_kbps / 1000).toFixed(1)} Mb/s` : `CRF ${config?.crf ?? 18}`;
  return (
    <section className="flex flex-col gap-2 border-t px-3 py-3">
      <h4 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">{t('export.where')}</h4>
      <div className="flex items-center gap-2">
        <span className={cn('min-w-0 flex-1 truncate font-mono text-xs', !config?.export_path && 'text-muted-foreground')} title={config?.export_path}>
          {config?.export_path || t('export.noFolder')}
        </span>
        <Button
          size="xs"
          variant="outline"
          onClick={async () => {
            const dir = await api.openFolderDialog(config?.export_path || '').catch(() => null);
            if (!dir) return;
            await api.saveConfig({ export_path: dir });
            queryClient.setQueryData<AppConfig>(keys.config, c => (c ? { ...c, export_path: dir } : c));
          }}
        >
          {t('export.change')}
        </Button>
        {config?.export_path && (
          <Button size="icon-xs" variant="ghost" title={t('export.openFolder')} aria-label={t('export.openFolder')} onClick={() => api.openFolder(config.export_path)}>
            <FolderOpen />
          </Button>
        )}
      </div>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{[encoder, quality, res, fps].join(' · ')}</span>
        <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => navigate('/settings')}>
          <Settings2 /> {t('export.settings')}
        </Button>
      </div>
    </section>
  );
}

function Progressing({ config }: { config: AppConfig | undefined }) {
  const { t } = useTranslation();
  const a = useActivity(s => s.items.export);
  const items = useExportQueue(q => q.items);
  const logRef = useRef<HTMLPreElement>(null);
  const [showLog, setShowLog] = useViewPref<boolean>('export.showLog', false);
  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [a.log.length, showLog]);
  const result = !a.running ? a.result : null;

  return (
    <section className="flex flex-col gap-2.5 border-t px-3 py-3">
      {a.running ? (
        <>
          <div className="flex items-center gap-2 text-sm">
            <Loader2 className="size-4 animate-spin text-brand-text" />
            <span className="font-medium">{t('export.exporting')}</span>
            <span className="ml-auto text-xs tabular">{a.progress != null ? `${Math.round(a.progress * 100)}%` : ''}</span>
          </div>
          <Progress value={(a.progress ?? 0) * 100} />
          <p className="truncate text-xs text-muted-foreground" title={a.message}>{a.message}</p>
          <Button size="sm" variant="outline" onClick={cancelExport}><Square /> {t('export.cancel')}</Button>
        </>
      ) : (
        <>
          {result && (
            <div className={cn('flex items-start gap-2 rounded-md px-2.5 py-2 text-xs', result.ok ? 'bg-success-soft text-success' : 'bg-destructive/10 text-destructive')}>
              {result.ok ? <CircleCheck className="mt-px size-4 shrink-0" /> : <CircleX className="mt-px size-4 shrink-0" />}
              <span className="min-w-0 flex-1">{result.message}</span>
              {config?.export_path && (
                <Button size="xs" variant="ghost" className="-my-1 shrink-0" onClick={() => api.openFolder(config.export_path)}>
                  <FolderOpen /> {t('export.show')}
                </Button>
              )}
            </div>
          )}
          <Button disabled={!items.length} onClick={() => startExport()}>
            <Play /> {items.length ? t('export.start', { count: items.length }) : t('export.startEmpty')}
          </Button>
        </>
      )}
      {a.log.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <Button variant="ghost" size="xs" className="self-start text-muted-foreground" onClick={() => setShowLog(!showLog)}>
            {showLog ? t('export.hideLog') : t('export.showLog', { count: a.log.length })}
          </Button>
          {showLog && (
            <pre ref={logRef} className="max-h-56 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
              {a.log.join('\n')}
            </pre>
          )}
        </div>
      )}
    </section>
  );
}

export function ExportPanel({ session, laps, lapIdx }: { session: LibrarySession | undefined; laps: LapInfo[]; lapIdx: number }) {
  const config = useConfig().data;
  return (
    <div className="flex flex-col">
      {session && <AddFromSession session={session} laps={laps} lapIdx={lapIdx} />}
      <QueueList />
      <OutputSettings config={config} />
      <Progressing config={config} />
    </div>
  );
}

