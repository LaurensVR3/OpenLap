import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { AlertTriangle, ChartSpline, Database, Info } from 'lucide-react';
import { useConfig, useLibrary, useVideoPort } from '@/backend/queries';
import { EmptyState } from '@/components/common/EmptyState';
import { Page, PageHeader } from '@/components/shell/PageHeader';
import { Button } from '@/components/ui/button';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Notes } from '@/features/data/SessionDetail';
import { findDuplicates, sortNewestFirst } from '@/features/data/grouping';
import { useViewPref } from '@/stores/prefs';
import { useSelection } from '@/stores/selection';
import { fmtDay, dayKey } from '@/lib/dates';
import { fmtLapTime } from '@/lib/format';
import { speedUnitFor } from '@/lib/units';
import { REF_MODES, TelemetryController, layoutFor, type RefMode } from './controller';
import { PlayerView } from './PlayerView';
import { RefLapDialog, SessionPicker, refLabel } from './Pickers';
import { CornerTable, LapTable } from './SideTables';
import { TraceChart } from './TraceChart';
import { TrackMapView } from './TrackMapView';

export function TelemetryPage() {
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
  const [overlayName, setOverlayName] = useViewPref<string>('telemetry.overlay', '');
  const [refPref, setRefPref] = useViewPref<RefMode>('telemetry.refMode', 'session_best');
  const [sideTab, setSideTab] = useViewPref<string>('telemetry.sideTab', 'laps');
  const [pickRef, setPickRef] = useState(false);
  const refMode = useStore(c.store, s => s.refMode);
  const manualRef = useStore(c.store, s => s.manualRef);
  const laps = useStore(c.store, s => s.laps);
  const lapIdx = useStore(c.store, s => s.lapIdx);
  const hasVideo = useStore(c.store, s => s.hasVideo);
  const loading = useStore(c.store, s => s.loading);
  const meta = useStore(c.store, s => s.meta);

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

  // Context and overlay first, then the session.
  useEffect(() => { c.setContext(config, sessions, port); }, [c, config, sessions, port]);
  useEffect(() => {
    if (!config) return;
    c.setLayout(layoutFor(config, overlayName));
  }, [c, config, overlayName]);
  useEffect(() => {
    if (c.state.refMode !== refPref && refPref !== 'manual') c.setRefMode(refPref);
  }, [c, refPref]);

  // Open the selected session (or the newest one).
  useEffect(() => {
    if (!lib.data || !config) return;
    const s = session || sortNewestFirst(sessions).find(x => !duplicates.has(x.csv_path));
    if (!s) return;
    if (!session) { select(s.csv_path); return; }
    if (c.state.csv === s.csv_path && !c.state.loading) return;
    c.open(s, wantLap);
    // Only a change of session reopens; the lap is followed below.
  }, [lib.data, config, session?.csv_path, port]); // eslint-disable-line react-hooks/exhaustive-deps

  // The lap playing becomes the selected lap (Video Workspace opens it).
  useEffect(() => {
    if (lapIdx >= 0 && csv === c.state.csv && lapIdx !== wantLap) setLap(lapIdx);
  }, [lapIdx]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target as HTMLElement)?.isContentEditable) return;
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('[role=dialog]')) return;
      const k = e.key;
      if (k === ' ') c.toggle();
      else if (k === 'ArrowLeft') { if (e.shiftKey) c.step(-1); else c.jump(-2); }
      else if (k === 'ArrowRight') { if (e.shiftKey) c.step(1); else c.jump(2); }
      else if (k === '[') c.prevLap();
      else if (k === ']') c.nextLap();
      else if (k === 'o' || k === 'O') c.setOverlay(!c.state.overlayOn);
      else if (k === 'r' || k === 'R') c.showRefVideo(!c.state.refVideoOn);
      else if (k === 'f' || k === 'F') window.dispatchEvent(new Event('openlap:fullscreen'));
      else if (k === 'm' || k === 'M') c.toggleMute();
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [c]);

  const presets = Object.keys(config?.presets || {}).sort((a, b) => a.localeCompare(b));
  const status = !session ? '' : loading ? t('common.loading')
    : !hasVideo ? t('telemetry.noVideo')
      : session.sync_offset == null ? t('telemetry.notSynced') : '';

  const header = (
    <PageHeader
      icon={ChartSpline}
      title={t('pages.telemetry.title')}
      subtitle={session ? `${session.track || t('data.noTrackName')} · ${fmtDay(dayKey(session.csv_start))}` : t('pages.telemetry.subtitle')}
      actions={session && (
        <>
          <SessionPicker sessions={sessions} value={session} duplicates={duplicates} onChange={x => select(x)} />
          <Select
            value={refMode}
            onValueChange={v => {
              if (v === 'manual') { setPickRef(true); return; }
              setRefPref(v as RefMode);
              c.setRefMode(v as RefMode);
            }}
          >
            <SelectTrigger className="h-9 w-60" aria-label={t('telemetry.reference')}>
              <span className="text-muted-foreground">{t('telemetry.vs')}</span>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {REF_MODES.map(m => (
                <SelectItem key={m} value={m}>
                  {m === 'manual' && refMode === 'manual' ? refLabel(t, manualRef) : t(`telemetry.ref.${m}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={overlayName || '__current'} onValueChange={v => setOverlayName(v === '__current' ? '' : v)}>
            <SelectTrigger className="h-9 w-52" aria-label={t('telemetry.overlay')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__current">
                {t('telemetry.currentOverlay')}{config?.active_preset ? ` (${config.active_preset})` : ''}
              </SelectItem>
              {presets.length > 0 && <SelectSeparator />}
              {presets.map(n => <SelectItem key={n} value={n}>{n}</SelectItem>)}
            </SelectContent>
          </Select>
        </>
      )}
    />
  );

  if (lib.data && !sessions.length) {
    return (
      <Page header={header}>
        <EmptyState icon={Database} title={t('telemetry.noSessions')} description={t('telemetry.noSessionsHint')}
          action={<Button onClick={() => navigate('/data')}>{t('telemetry.goData')}</Button>} />
      </Page>
    );
  }

  return (
    <Page header={header} className="p-4 pt-3">
      <ResizablePanelGroup orientation="horizontal" id="telemetry-main">
        <ResizablePanel id="left" defaultSize="70%" minSize="45%">
          <ResizablePanelGroup orientation="vertical" id="telemetry-left">
            <ResizablePanel id="player" defaultSize="62%" minSize="30%">
              <div className="flex h-full flex-col gap-2 pr-2 pb-2">
                {status && (
                  <div className="flex shrink-0 items-center gap-2 rounded-md bg-warning-soft px-3 py-1.5 text-xs text-warning">
                    {hasVideo ? <AlertTriangle className="size-3.5" /> : <Info className="size-3.5" />}
                    <span>{status}</span>
                    {hasVideo && session?.sync_offset == null && (
                      <Button variant="ghost" size="xs" className="ml-auto text-warning" onClick={() => navigate('/data')}>
                        {t('telemetry.syncIt')}
                      </Button>
                    )}
                  </div>
                )}
                <div className="min-h-0 flex-1"><PlayerView c={c} /></div>
              </div>
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel id="chart" defaultSize="38%" minSize="18%">
              <div className="h-full pt-1 pr-2"><div className="h-full rounded-lg border bg-card"><TraceChart c={c} /></div></div>
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>
        <ResizableHandle />
        <ResizablePanel id="right" defaultSize="30%" minSize="22%">
          <ResizablePanelGroup orientation="vertical" id="telemetry-right">
            <ResizablePanel id="tables" defaultSize="58%" minSize="25%">
              <div className="h-full pb-2 pl-2">
                <Tabs value={sideTab} onValueChange={setSideTab} className="flex h-full flex-col gap-0 rounded-lg border bg-card">
                  <div className="shrink-0 border-b px-2">
                    <TabsList variant="line" className="h-9">
                      <TabsTrigger value="laps">{t('telemetry.tabLaps', { count: laps.length })}</TabsTrigger>
                      <TabsTrigger value="corners">{t('telemetry.tabCorners')}</TabsTrigger>
                      <TabsTrigger value="notes">{t('detail.notes')}</TabsTrigger>
                    </TabsList>
                  </div>
                  <TabsContent value="laps" className="min-h-0 flex-1 overflow-y-auto"><LapTable c={c} /></TabsContent>
                  <TabsContent value="corners" className="min-h-0 flex-1 overflow-y-auto"><CornerTable c={c} unit={unit} /></TabsContent>
                  <TabsContent value="notes" className="min-h-0 flex-1 overflow-y-auto p-3">{csv && <Notes csv={csv} />}</TabsContent>
                </Tabs>
              </div>
            </ResizablePanel>
            <ResizableHandle />
            <ResizablePanel id="map" defaultSize="42%" minSize="20%">
              <div className="h-full pt-1 pl-2"><TrackMapView c={c} className="h-full rounded-lg border bg-card" /></div>
            </ResizablePanel>
          </ResizablePanelGroup>
        </ResizablePanel>
      </ResizablePanelGroup>
      <RefLapDialog
        open={pickRef}
        onOpenChange={setPickRef}
        csv={csv}
        laps={laps}
        onPick={m => { setRefPref('manual'); c.setRefMode('manual', m); }}
      />
    </Page>
  );
}
