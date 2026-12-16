import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import {
  Bike, Car, ChartSpline, ChevronDown, Clapperboard, Clock, FileWarning, Flag, Gauge, ListPlus, Loader2,
  MapPin, Pencil, Route, Timer, Video,
} from 'lucide-react';
import { api } from '@/backend/api';
import { scanLibrary } from '@/backend/library';
import {
  keys, patchLibrarySession, queryClient, useConfig, useLaps, useLibrary, useSessionSummary, useTrackLines,
} from '@/backend/queries';
import type { LapInfo, LibrarySession } from '@/backend/types';
import { StatTile } from '@/components/common/StatTile';
import { SyncBadge, syncState } from '@/components/common/SyncBadge';
import { TrackOutline } from '@/components/common/TrackOutline';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useSelection } from '@/stores/selection';
import { makeItem, useExportQueue, type ExportScope } from '@/stores/exportQueue';
import { useViewPref } from '@/stores/prefs';
import { fmtDateTime } from '@/lib/dates';
import { baseName, fmtDuration, fmtLapTime } from '@/lib/format';
import { fmtSpeed, speedUnitFor } from '@/lib/units';
import { cn } from '@/lib/utils';
import { ExtraDataPanel } from './ExtraDataPanel';
import { sameTrack } from './grouping';
import { LapList } from './LapList';
import { TrackLinesPanel } from './TrackLinesPanel';
import { ChangeVideoButton, VideoSyncPanel } from './VideoSyncPanel';

export type DetailTab = 'overview' | 'sync' | 'lines' | 'extra' | 'notes';

export function SessionDetail({ s }: { s: LibrarySession }) {
  const { t } = useTranslation();
  const [tab, setTab] = useViewPref<DetailTab>('data.detailTab', 'overview');
  if (s.needs_conversion) return <ConvertCard s={s} />;
  const hasVideo = s.matched && s.video_paths.length > 0;
  const current = tab === 'sync' && !hasVideo ? 'overview' : tab;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DetailHeader s={s} />
      <Tabs value={current} onValueChange={v => setTab(v as DetailTab)} className="flex min-h-0 flex-1 flex-col gap-0">
        <div className="shrink-0 border-b px-5">
          <TabsList variant="line" className="h-10">
            <TabsTrigger value="overview">{t('detail.overview')}</TabsTrigger>
            <TabsTrigger value="sync" disabled={!hasVideo}>
              {t('detail.sync')}
              {hasVideo && <SyncBadge state={syncState(s)} compact className="ml-0.5" />}
            </TabsTrigger>
            <TabsTrigger value="lines">{t('detail.lines')}</TabsTrigger>
            <TabsTrigger value="extra">{t('detail.extra')}</TabsTrigger>
            <TabsTrigger value="notes">
              {t('detail.notes')}
              {s.has_notes && <span className="size-1.5 rounded-full bg-primary" />}
            </TabsTrigger>
          </TabsList>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <TabsContent value="overview" className="p-5"><Overview s={s} /></TabsContent>
          <TabsContent value="sync" className="p-5">{hasVideo && <VideoSyncPanel s={s} />}</TabsContent>
          <TabsContent value="lines" className="p-5"><TrackLinesPanel csv={s.csv_path} /></TabsContent>
          <TabsContent value="extra" className="p-5"><ExtraDataPanel s={s} /></TabsContent>
          <TabsContent value="notes" className="p-5"><Notes csv={s.csv_path} /></TabsContent>
        </div>
      </Tabs>
    </div>
  );
}

function DetailHeader({ s }: { s: LibrarySession }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const select = useSelection(st => st.select);
  const summary = useSessionSummary(s.csv_path);
  const config = useConfig().data;
  const sum = summary.data?.ok ? summary.data : null;
  const unit = speedUnitFor(config?.speed_unit, sum?.speed_unit || s.speed_unit);
  const best = sum?.best ?? s.best;
  // The list showed the file header's figure until this full read.
  useEffect(() => {
    if (sum && sum.best !== undefined && sum.best !== s.best) patchLibrarySession(s.csv_path, { best: sum.best });
  }, [sum, s.best, s.csv_path]);

  const open = (to: string) => {
    select(s.csv_path, null);
    navigate(to);
  };

  return (
    <div className="shrink-0 border-b px-5 pt-4 pb-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <TrackName s={s} />
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <span>{fmtDateTime(s.csv_start)}</span>
            <span>·</span>
            <span>{s.source}</span>
            <span>·</span>
            <span className="truncate" title={s.csv_path}>{baseName(s.csv_path)}</span>
          </div>
        </div>
        <BikeToggle s={s} />
      </div>

      <div className="mt-4 grid grid-cols-5 gap-3">
        <StatTile icon={Flag} label={t('detail.laps')} value={
          sum ? (sum.timed_laps !== sum.lap_count ? `${sum.timed_laps} / ${sum.lap_count}` : sum.lap_count) : s.lap_count ?? '—'
        } />
        <StatTile icon={Timer} label={t('detail.best')} value={fmtLapTime(best)} tone="brand" />
        <StatTile icon={Gauge} label={t('detail.topSpeed')} value={summary.isLoading ? '…' : fmtSpeed(sum?.top_speed, unit)} />
        <StatTile icon={Clock} label={t('detail.duration')} value={summary.isLoading ? '…' : fmtDuration(sum?.duration)} />
        <StatTile icon={Route} label={t('detail.distance')} value={
          summary.isLoading ? '…' : sum?.distance != null ? `${(unit === 'mph' ? sum.distance * 0.621371 : sum.distance).toFixed(1)} ${unit === 'mph' ? 'mi' : 'km'}` : '—'
        } />
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" onClick={() => open('/telemetry')}><ChartSpline /> {t('detail.analyse')}</Button>
        <Button size="sm" variant="outline" onClick={() => open('/video')}><Clapperboard /> {t('detail.overlay')}</Button>
        <QueueMenu s={s} />
      </div>
    </div>
  );
}

function TrackName({ s }: { s: LibrarySession }) {
  const { t } = useTranslation();
  const lib = useLibrary().data;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(s.track);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!editing) setValue(s.track); }, [s.track, editing]);
  useEffect(() => { if (editing) input.current?.select(); }, [editing]);

  const commit = async () => {
    setEditing(false);
    const name = value.trim();
    if (name === s.track) return;
    const others = lib ? sameTrack(lib.sessions, s.track, s.csv_path) : [];
    await api.renameTrack([s.csv_path], name);
    patchLibrarySession(s.csv_path, { track: name || s.track_raw });
    queryClient.invalidateQueries({ queryKey: keys.summary(s.csv_path) });
    if (others.length && name) {
      toast(t('detail.renamedOne', { name }), {
        description: t('detail.renameOthers', { count: others.length, old: s.track }),
        duration: 12000,
        action: {
          label: t('detail.renameAll', { count: others.length }),
          onClick: async () => {
            await api.renameTrack(others.map(o => o.csv_path), name);
            queryClient.invalidateQueries({ queryKey: keys.library });
            toast.success(t('detail.renamedAll', { count: others.length + 1, name }));
          },
        },
      });
    }
  };

  if (editing) {
    return (
      <Input
        ref={input}
        value={value}
        placeholder={s.track_raw || t('data.noTrackName')}
        onChange={e => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={e => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') { setValue(s.track); setEditing(false); }
        }}
        className="h-8 max-w-sm text-lg font-semibold"
        aria-label={t('detail.trackName')}
      />
    );
  }
  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      className="group flex max-w-full items-center gap-2 text-left"
      title={s.track_raw && s.track !== s.track_raw ? t('detail.renamedFrom', { name: s.track_raw }) : t('detail.rename')}
    >
      <MapPin className="size-4 shrink-0 text-brand-text" />
      <h2 className={cn('truncate text-lg leading-tight font-semibold', !s.track && 'text-muted-foreground italic')}>
        {s.track || t('data.noTrackName')}
      </h2>
      <Pencil className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
    </button>
  );
}

function BikeToggle({ s }: { s: LibrarySession }) {
  const { t } = useTranslation();
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={s.is_bike ? 'bike' : 'car'}
      onValueChange={async v => {
        if (!v) return;
        const bike = v === 'bike';
        await api.setSessionBike(s.csv_path, bike);
        patchLibrarySession(s.csv_path, { is_bike: bike });
        queryClient.invalidateQueries({ queryKey: keys.summary(s.csv_path) });
        queryClient.invalidateQueries({ queryKey: keys.config });
      }}
      aria-label={t('detail.vehicle')}
    >
      <ToggleGroupItem value="car" title={t('detail.car')} aria-label={t('detail.car')}><Car /></ToggleGroupItem>
      <ToggleGroupItem value="bike" title={t('detail.bike')} aria-label={t('detail.bike')}><Bike /></ToggleGroupItem>
    </ToggleGroup>
  );
}

export function useQueueSession() {
  const { t } = useTranslation();
  const add = useExportQueue(q => q.add);
  return (s: LibrarySession, scope: ExportScope, lap?: LapInfo) => {
    // No video: the gauges alone, on a transparent background.
    const overlayOnly = !s.video_paths.length;
    const n = add([makeItem(s, scope, { lap, overlayOnly })]);
    const what = t(`queue.scope.${scope}`, { lap: lap?.lap_num });
    if (n) toast.success(t(overlayOnly ? 'queue.addedOverlay' : 'queue.added', { what }));
    else toast.info(t('queue.already'));
  };
}

function QueueMenu({ s }: { s: LibrarySession }) {
  const { t } = useTranslation();
  const queue = useQueueSession();
  const noVideo = !s.video_paths.length;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" title={noVideo ? t('queue.noVideoHint') : undefined}>
          <ListPlus /> {t('detail.queue')} <ChevronDown className="opacity-60" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel>{t('detail.queueWhat')}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => queue(s, 'fastest')}>{t('queue.scope.fastest')}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => queue(s, 'all_laps')}>{t('queue.scope.all_laps')}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => queue(s, 'full')}>{t('queue.scope.full')}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Overview({ s }: { s: LibrarySession }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const select = useSelection(st => st.select);
  const selectedLap = useSelection(st => (st.csv === s.csv_path ? st.lapIdx : null));
  const laps = useLaps(s.csv_path);
  const lines = useTrackLines(s.csv_path);
  const summary = useSessionSummary(s.csv_path).data;
  const queue = useQueueSession();
  const hasVideo = s.matched && s.video_paths.length > 0;

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)]">
      <section>
        <h3 className="mb-2 text-2xs font-medium tracking-wide text-muted-foreground uppercase">{t('detail.lapTimes')}</h3>
        <LapList
          laps={laps.data}
          loading={laps.isLoading}
          selectedIdx={selectedLap}
          onSelect={l => select(s.csv_path, l.lap_idx)}
          onOpen={l => { select(s.csv_path, l.lap_idx); navigate('/telemetry'); }}
          onQueue={l => queue(s, 'selected_lap', l)}
        />
      </section>
      <section className="flex flex-col gap-4">
        <div>
          <h3 className="mb-2 text-2xs font-medium tracking-wide text-muted-foreground uppercase">{t('detail.track')}</h3>
          <div className="aspect-[4/3] rounded-lg border bg-card">
            {lines.data && lines.data.outline.lats.length > 1 ? (
              <TrackOutline lats={lines.data.outline.lats} lons={lines.data.outline.lons} finish={lines.data.finish} sectors={lines.data.sectors} />
            ) : (
              <div className="flex size-full items-center justify-center text-xs text-muted-foreground">
                {lines.isLoading ? <Loader2 className="size-4 animate-spin" /> : t('lines.noGps')}
              </div>
            )}
          </div>
        </div>
        <div>
          <h3 className="mb-2 text-2xs font-medium tracking-wide text-muted-foreground uppercase">{t('detail.files')}</h3>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
            <dt className="text-muted-foreground">{t('detail.telemetry')}</dt>
            <dd className="truncate" title={s.csv_path}>{baseName(s.csv_path)}</dd>
            {summary?.sample_rate ? (
              <>
                <dt className="text-muted-foreground">{t('detail.sampleRate')}</dt>
                <dd className="tabular">{t('detail.hz', { hz: Math.round(summary.sample_rate) })} · {t('detail.channelCount', { count: summary.channels })}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">{t('detail.video')}</dt>
            <dd className="min-w-0">
              {hasVideo ? (
                <span className="flex items-center gap-1.5">
                  <Video className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate" title={s.video_paths.join('\n')}>
                    {baseName(s.video_paths[0])}
                    {s.video_paths.length > 1 && ` ${t('detail.moreClips', { count: s.video_paths.length - 1 })}`}
                  </span>
                </span>
              ) : (
                <span className="text-muted-foreground">{t('detail.noVideo')}</span>
              )}
            </dd>
          </dl>
          {!hasVideo && <div className="mt-3"><ChangeVideoButton s={s} label={t('detail.pickVideo')} /></div>}
        </div>
      </section>
    </div>
  );
}

export function Notes({ csv }: { csv: string }) {
  const { t } = useTranslation();
  const config = useConfig().data;
  const saved = config?.session_notes?.[csv] ?? '';
  const [text, setText] = useState(saved);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  useEffect(() => setText(saved), [saved, csv]);

  const save = async () => {
    if (text.trim() === saved.trim()) return;
    setState('saving');
    await api.setSessionNotes(csv, text);
    patchLibrarySession(csv, { has_notes: !!text.trim() });
    await queryClient.invalidateQueries({ queryKey: keys.config });
    setState('saved');
    setTimeout(() => setState('idle'), 1500);
  };
  return (
    <div className="flex flex-col gap-2">
      <Textarea
        value={text}
        onChange={e => setText(e.target.value)}
        onBlur={save}
        placeholder={t('detail.notesPlaceholder')}
        className="min-h-64 text-[13px] leading-relaxed"
        maxLength={20000}
      />
      <p className="text-2xs text-muted-foreground">
        {state === 'saving' ? t('common.saving') : state === 'saved' ? t('common.saved') : t('detail.notesHint')}
      </p>
    </div>
  );
}

function ConvertCard({ s }: { s: LibrarySession }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const convert = async () => {
    setBusy(true);
    try {
      const r = await api.convertXrkSession(s.csv_path);
      if (!r.ok) throw new Error(r.error || 'failed');
      toast.success(t('convert.done'));
      await scanLibrary();
    } catch (e) {
      toast.error(t('convert.failed', { error: String((e as Error).message || e) }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <div className="flex size-12 items-center justify-center rounded-xl bg-warning-soft text-warning">
        <FileWarning className="size-6" />
      </div>
      <div className="max-w-sm">
        <div className="font-semibold">{t('convert.title')}</div>
        <p className="mt-1 text-[13px] text-muted-foreground">{t('convert.body', { file: baseName(s.xrk_path || s.csv_path) })}</p>
      </div>
      <Button onClick={convert} disabled={busy}>
        {busy && <Loader2 className="animate-spin" />} {t('convert.action')}
      </Button>
    </div>
  );
}
