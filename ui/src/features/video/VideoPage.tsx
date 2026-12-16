/**
 * Video Workspace: the overlay editor on the session's own video (gauges
 * drawn live from its telemetry, as they will be exported), and exporting.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { toast } from 'sonner';
import {
  AlertTriangle, Check, Clapperboard, Database, Ellipsis, Info, Loader2, Pencil, Plus, Redo2, Trash2, Undo2,
} from 'lucide-react';
import { useConfig, useLibrary, useVideoPort } from '@/backend/queries';
import type { OverlayLayout } from '@/backend/types';
import { EmptyState } from '@/components/common/EmptyState';
import { Page, PageHeader } from '@/components/shell/PageHeader';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { findDuplicates, sortNewestFirst } from '@/features/data/grouping';
import { REF_MODES, TelemetryController, type ManualRef, type RefMode } from '@/features/telemetry/controller';
import { PlayerView } from '@/features/telemetry/PlayerView';
import { RefLapDialog, SessionPicker, refLabel } from '@/features/telemetry/Pickers';
import { fmtDay, dayKey } from '@/lib/dates';
import { fmtLapTime } from '@/lib/format';
import { speedUnitFor } from '@/lib/units';
import { useExportQueue } from '@/stores/exportQueue';
import { useActivity } from '@/stores/activity';
import { useViewPref } from '@/stores/prefs';
import { useSelection } from '@/stores/selection';
import { useGlobalKeys } from '@/lib/keys';
import { playerKey } from '@/features/telemetry/PlayerView';
import { EditLayer } from './EditLayer';
import { ExportPanel } from './ExportPanel';
import { AddGaugeMenu, GaugeList, GaugeProps } from './GaugePanel';
import { THEMES, clampBox, useEditor } from './editor';

/** What of the overlay decides which recordings the Video gauges show. */
const videoSig = (l: OverlayLayout) => JSON.stringify(
  (l.gauges || []).map((g, i) => (g.type === 'Video' ? [i, g.video_source, g.visible] : null)).filter(Boolean),
);

function NameDialog({ open, onOpenChange, title, description, initial, taken, onSubmit }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  initial: string;
  taken: string[];
  onSubmit: (name: string) => Promise<void> | void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setName(initial); }, [open, initial]);
  const clean = name.trim();
  const clash = clean !== initial && taken.includes(clean);
  const ok = !!clean && !clash && !busy;
  const submit = async () => {
    if (!ok) return;
    setBusy(true);
    try { await onSubmit(clean); onOpenChange(false); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <Input autoFocus value={name} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') submit(); }} aria-invalid={clash} />
        {clash && <p className="-mt-2 text-xs text-destructive">{t('editor.nameTaken')}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button disabled={!ok} onClick={submit}>{t('common.save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The overlay's name, theme and reference lap, and undo/redo. */
function Toolbar({ c, csv }: { c: TelemetryController; csv: string | null }) {
  const { t } = useTranslation();
  const config = useConfig().data;
  const preset = useEditor(s => s.preset);
  const theme = useEditor(s => s.layout.theme || 'Dark');
  const refMode = useEditor(s => (s.layout.ref_mode || 'none') as RefMode);
  const refCsv = useEditor(s => s.layout.ref_lap_csv_path);
  const refNum = useEditor(s => s.layout.ref_lap_num);
  const canUndo = useEditor(s => s.undo.length > 0);
  const canRedo = useEditor(s => s.redo.length > 0);
  const saving = useEditor(s => s.saving);
  const ed = useEditor.getState;
  const laps = useStore(c.store, s => s.laps);
  const [dialog, setDialog] = useState<'' | 'saveAs' | 'rename' | 'delete'>('');
  const [pickRef, setPickRef] = useState(false);
  const names = Object.keys(config?.presets || {}).sort((a, b) => a.localeCompare(b));
  const manual: ManualRef | null = refMode === 'manual' && refCsv
    ? { csv: refCsv, lapNum: refNum || 0, duration: null, when: null } : null;

  return (
    <div className="flex shrink-0 items-center gap-2 overflow-x-auto pb-2">
      <Select
        value={preset || '__unnamed'}
        onValueChange={v => {
          if (v === '__new') { setDialog('saveAs'); return; }
          if (v === '__unnamed') return;
          const before = ed().layout.gauges.length;
          ed().openPreset(v, config);
          if (!preset && before) toast(t('editor.switched', { name: v }), { action: { label: t('common.undo'), onClick: () => ed().doUndo() } });
        }}
      >
        <SelectTrigger className="labelled-select h-8 w-60 shrink-0" aria-label={t('editor.overlay')}>
          <span className="text-muted-foreground">{t('editor.overlay')}</span>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {!preset && <SelectItem value="__unnamed">{t('editor.unnamed')}</SelectItem>}
          {names.map(n => <SelectItem key={n} value={n}>{n}</SelectItem>)}
          <SelectSeparator />
          <SelectItem value="__new"><Plus /> {t('editor.saveAsNew')}</SelectItem>
        </SelectContent>
      </Select>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="icon-sm" aria-label={t('editor.overlayMenu')}><Ellipsis /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem onSelect={() => setDialog('saveAs')}><Plus /> {t('editor.saveAsNew')}</DropdownMenuItem>
          <DropdownMenuItem disabled={!preset} onSelect={() => setDialog('rename')}><Pencil /> {t('editor.rename')}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" disabled={!preset} onSelect={() => setDialog('delete')}><Trash2 /> {t('editor.delete')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Select value={theme} onValueChange={v => ed().change(l => { l.theme = v; })}>
        <SelectTrigger className="labelled-select h-8 w-40 shrink-0" aria-label={t('editor.theme')}>
          <span className="text-muted-foreground">{t('editor.theme')}</span>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {THEMES.map(x => <SelectItem key={x} value={x}>{t(`editor.themes.${x}`)}</SelectItem>)}
        </SelectContent>
      </Select>
      <Select
        value={refMode}
        onValueChange={v => {
          if (v === 'manual') { setPickRef(true); return; }
          ed().change(l => { l.ref_mode = v; });
        }}
      >
        <SelectTrigger className="labelled-select h-8 w-60 min-w-40 shrink" aria-label={t('editor.reference')} title={t('editor.referenceHint')}>
          <span className="text-muted-foreground">{t('telemetry.vs')}</span>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {REF_MODES.map(m => (
            <SelectItem key={m} value={m}>
              {m === 'manual' && refMode === 'manual' ? refLabel(t, manual) : t(`telemetry.ref.${m}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className="ml-auto flex items-center gap-1">
        <span
          className="mr-1 flex size-6 items-center justify-center text-muted-foreground"
          title={saving ? t('common.saving') : t('editor.allSaved')}
          aria-live="polite"
        >
          {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
          <span className="sr-only">{saving ? t('common.saving') : t('editor.allSaved')}</span>
        </span>
        <Button variant="ghost" size="icon-sm" disabled={!canUndo} onClick={() => ed().doUndo()} title={`${t('common.undo')} (Ctrl+Z)`} aria-label={t('common.undo')}><Undo2 /></Button>
        <Button variant="ghost" size="icon-sm" disabled={!canRedo} onClick={() => ed().doRedo()} title={`${t('common.redo')} (Ctrl+Y)`} aria-label={t('common.redo')}><Redo2 /></Button>
      </div>

      <NameDialog
        open={dialog === 'saveAs'}
        onOpenChange={o => !o && setDialog('')}
        title={t('editor.saveAsTitle')}
        description={t('editor.saveAsHint')}
        initial={preset ? t('editor.copyOf', { name: preset }) : ''}
        taken={names}
        onSubmit={async n => { await ed().saveAs(n); toast.success(t('editor.savedAs', { name: n })); }}
      />
      <NameDialog
        open={dialog === 'rename'}
        onOpenChange={o => !o && setDialog('')}
        title={t('editor.renameTitle')}
        description={t('editor.renameHint')}
        initial={preset}
        taken={names}
        onSubmit={n => ed().rename(n)}
      />
      <AlertDialog open={dialog === 'delete'} onOpenChange={o => !o && setDialog('')}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('editor.deleteTitle', { name: preset })}</AlertDialogTitle>
            <AlertDialogDescription>{t('editor.deleteHint')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => ed().deletePreset()}>{t('common.delete')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <RefLapDialog
        open={pickRef}
        onOpenChange={setPickRef}
        csv={csv}
        laps={laps}
        onPick={m => ed().change(l => { l.ref_mode = 'manual'; l.ref_lap_csv_path = m.csv; l.ref_lap_num = m.lapNum; })}
      />
    </div>
  );
}

export function VideoPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const lib = useLibrary();
  const config = useConfig().data;
  const port = useVideoPort().data ?? 0;
  const csv = useSelection(s => s.csv);
  const wantLap = useSelection(s => s.lapIdx);
  const select = useSelection(s => s.select);
  const setLap = useSelection(s => s.setLap);
  const [c] = useState(() => new TelemetryController());
  const [tab, setTab] = useViewPref<string>('video.tab', 'gauges');
  const ready = useEditor(s => s.ready);
  const layout = useEditor(s => s.layout);
  const nGauges = layout.gauges.length;
  const laps = useStore(c.store, s => s.laps);
  const lapIdx = useStore(c.store, s => s.lapIdx);
  const hasVideo = useStore(c.store, s => s.hasVideo);
  const loading = useStore(c.store, s => s.loading);
  const meta = useStore(c.store, s => s.meta);
  const channels = useStore(c.store, s => s.channels);
  const queued = useExportQueue(q => q.items.length);
  const exporting = useActivity(s => s.items.export.running);

  const sessions = lib.data?.sessions ?? [];
  const duplicates = useMemo(() => findDuplicates(sessions), [sessions]);
  const session = sessions.find(s => s.csv_path === csv);
  const unit = speedUnitFor(config?.speed_unit, meta.speed_unit);

  c.setLabels({
    refLabel: (ref, same, when) => t('telemetry.refVideoLabel', {
      lap: ref.ref_lap_num ?? '?', time: fmtLapTime(ref.ref_duration), when: same ? '' : ` · ${fmtDay(dayKey(when))}`,
    }),
    msgs: {
      chooseRef: t('telemetry.refMsg.choose'), noRefLap: t('telemetry.refMsg.noLap'),
      refNoVideo: t('telemetry.refMsg.noVideo'), refAt1x: t('telemetry.refMsg.at1x'),
    },
  });

  // The overlay being edited, from the config (once).
  useEffect(() => { if (config) useEditor.getState().init(config); }, [config]);
  useEffect(() => { c.setContext(config, sessions, port); }, [c, config, sessions, port]);

  // Every change shows at once; the laps reload only when the Video
  // gauges or the reference change.
  const sig = useRef<{ video: string; ref: string } | null>(null);
  useEffect(() => {
    if (!ready) return;
    const video = videoSig(layout);
    const ref = JSON.stringify([layout.ref_mode || 'none', layout.ref_lap_csv_path || '', layout.ref_lap_num || 0]);
    const prev = sig.current;
    sig.current = { video, ref };
    if (!prev || prev.ref !== ref) {
      const mode = (layout.ref_mode || 'none') as RefMode;
      c.setRefMode(mode, mode === 'manual' && layout.ref_lap_csv_path
        ? { csv: layout.ref_lap_csv_path, lapNum: layout.ref_lap_num || 0, duration: null, when: null } : null);
    }
    c.setLayout(layout, !!prev && prev.video !== video);
  }, [c, ready, layout]);

  // Open the selected session (or the newest one).
  useEffect(() => {
    if (!lib.data || !config || !ready) return;
    const s = session || sortNewestFirst(sessions).find(x => !duplicates.has(x.csv_path));
    if (!s) return;
    if (!session) { select(s.csv_path); return; }
    if (c.state.csv === s.csv_path && !c.state.loading) return;
    c.open(s, wantLap);
  }, [lib.data, config, ready, session?.csv_path, port]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (lapIdx >= 0 && csv === c.state.csv && lapIdx !== wantLap) setLap(lapIdx);
  }, [lapIdx]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keyboard: the editor's keys, then the player's.
  useGlobalKeys(e => {
    const ed = useEditor.getState();
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    const sel = ed.selected;
    if (mod && (k === 'z' || k === 'Z') && !e.shiftKey) ed.doUndo();
    else if (mod && (k === 'y' || k === 'Y' || ((k === 'z' || k === 'Z') && e.shiftKey))) ed.doRedo();
    else if (mod && (k === 'd' || k === 'D')) { if (sel == null) return false; ed.duplicate(sel); }
    else if (mod || e.altKey) return false;
    else if (sel != null && (k === 'Delete' || k === 'Backspace')) ed.remove(sel);
    else if (sel != null && k === 'Escape') ed.select(null);
    else if (sel != null && k.startsWith('Arrow')) {
      const step = e.shiftKey ? 0.01 : 0.001;
      const d = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, number[]>)[k];
      if (!d) return false;
      ed.changeGauge(sel, g => { g.x += d[0]; g.y += d[1]; clampBox(g); }, 'nudge');
    }
    else return playerKey(c, e);
    return true;
  });

  const status = !session ? t('editor.noSession') : loading ? t('common.loading')
    : !hasVideo ? t('editor.noVideo')
      : session.sync_offset == null ? t('telemetry.notSynced') : '';

  const header = (
    <PageHeader
      icon={Clapperboard}
      title={t('pages.video.title')}
      subtitle={session ? `${session.track || t('data.noTrackName')} · ${fmtDay(dayKey(session.csv_start))}` : t('pages.video.subtitle')}
      actions={session && <SessionPicker sessions={sessions} value={session} duplicates={duplicates} onChange={x => select(x)} />}
    />
  );

  if (lib.data && !sessions.length && !nGauges) {
    return (
      <Page header={header}>
        <EmptyState icon={Database} title={t('telemetry.noSessions')} description={t('editor.noSessionsHint')}
          action={<Button onClick={() => navigate('/data')}>{t('telemetry.goData')}</Button>} />
      </Page>
    );
  }

  return (
    <Page header={header} className="p-4 pt-3">
      <ResizablePanelGroup orientation="horizontal" id="video-main">
        <ResizablePanel id="preview" defaultSize="70%" minSize="45%">
          <div className="flex h-full flex-col pr-2">
            <Toolbar c={c} csv={csv} />
            {status && (
              <div className="mb-2 flex shrink-0 items-center gap-2 rounded-md bg-warning-soft px-3 py-1.5 text-xs text-warning">
                {hasVideo ? <AlertTriangle className="size-3.5" /> : <Info className="size-3.5" />}
                <span>{status}</span>
                {session && hasVideo && session.sync_offset == null && (
                  <Button variant="ghost" size="xs" className="ml-auto text-warning" onClick={() => navigate('/data')}>
                    {t('telemetry.syncIt')}
                  </Button>
                )}
              </div>
            )}
            <div className="min-h-0 flex-1">
              <PlayerView
                c={c}
                showRefButton={false}
                stageOverlay={stage => <EditLayer c={c} stage={stage} unit={unit} channels={channels} />}
              />
            </div>
          </div>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="side" defaultSize="30%" minSize="22%">
          <div className="h-full pl-2">
            <Tabs value={tab} onValueChange={setTab} className="flex h-full flex-col gap-0 rounded-lg border bg-card">
              <div className="flex shrink-0 items-center gap-2 border-b px-2">
                <TabsList variant="line" className="h-10">
                  <TabsTrigger value="gauges">{t('editor.tabGauges', { count: nGauges })}</TabsTrigger>
                  <TabsTrigger value="export">
                    {t('editor.tabExport')}
                    {exporting ? <Loader2 className="size-3 animate-spin text-brand-text" /> : queued > 0 && (
                      <span className="rounded-full bg-primary px-1.5 text-2xs leading-4 text-primary-foreground tabular">{queued}</span>
                    )}
                  </TabsTrigger>
                </TabsList>
                {tab === 'gauges' && nGauges > 0 && <AddGaugeMenu className="ml-auto h-7" />}
              </div>
              <TabsContent value="gauges" className="min-h-0 flex-1">
                <ResizablePanelGroup orientation="vertical" id="video-gauges">
                  <ResizablePanel id="list" defaultSize="40%" minSize="15%">
                    <div className="h-full overflow-y-auto"><GaugeList channels={channels} /></div>
                  </ResizablePanel>
                  <ResizableHandle />
                  <ResizablePanel id="props" defaultSize="60%" minSize="25%">
                    <div className="h-full overflow-y-auto">
                      <GaugeProps channels={channels} csv={csv} onTrackMapChanged={() => c.refreshTrackMap()} />
                    </div>
                  </ResizablePanel>
                </ResizablePanelGroup>
              </TabsContent>
              <TabsContent value="export" className="min-h-0 flex-1 overflow-y-auto">
                <ExportPanel session={session} laps={laps} lapIdx={lapIdx} />
              </TabsContent>
            </Tabs>
          </div>
        </ResizablePanel>
      </ResizablePanelGroup>
    </Page>
  );
}
