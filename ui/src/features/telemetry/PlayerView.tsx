import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import {
  ChevronLeft, ChevronRight, Columns2, Gauge, Maximize, Minimize, Pause, Play, SkipBack, SkipForward,
  Volume2, VolumeX,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { fmtClock, fmtLapTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { TelemetryController } from './controller';

const RATES = [0.25, 0.5, 1, 2, 4];

/** The player's keys: Space, ←/→ (Shift: a frame), [ ], O, F, M. True if used. */
export function playerKey(c: TelemetryController, e: KeyboardEvent): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const k = e.key;
  if (k === ' ') c.toggle();
  else if (k === 'ArrowLeft') { if (e.shiftKey) c.step(-1); else c.jump(-2); }
  else if (k === 'ArrowRight') { if (e.shiftKey) c.step(1); else c.jump(2); }
  else if (k === '[') c.prevLap();
  else if (k === ']') c.nextLap();
  else if (k === 'o' || k === 'O') c.setOverlay(!c.state.overlayOn);
  else if (k === 'f' || k === 'F') window.dispatchEvent(new Event('openlap:fullscreen'));
  else if (k === 'm' || k === 'M') c.toggleMute();
  else return false;
  return true;
}

function CtlButton({ title, onClick, children, active }: {
  title: string; onClick: () => void; children: React.ReactNode; active?: boolean;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      className={cn('text-white/85 hover:bg-white/10 hover:text-white', active && 'bg-white/15 text-white')}
    >
      {children}
    </Button>
  );
}

/** The video with its gauges, and the controls under it. */
export function PlayerView({ c, stageOverlay, showRefButton = true }: {
  c: TelemetryController;
  /** Drawn over the video, in its frame (the overlay editor's handles). */
  stageOverlay?: (stage: HTMLElement) => ReactNode;
  showRefButton?: boolean;
}) {
  const { t } = useTranslation();
  const wrap = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const seekBox = useRef<HTMLDivElement>(null);
  const fill = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const lapName = useRef<HTMLSpanElement>(null);
  const lapTime = useRef<HTMLSpanElement>(null);
  const playing = useStore(c.store, s => s.playing);
  const rate = useStore(c.store, s => s.rate);
  const muted = useStore(c.store, s => s.muted);
  const overlayOn = useStore(c.store, s => s.overlayOn);
  const refVideoOn = useStore(c.store, s => s.refVideoOn);
  const laps = useStore(c.store, s => s.laps);
  const duration = useStore(c.store, s => s.duration);
  const [full, setFull] = useState(false);
  const [stage, setStage] = useState<HTMLElement | null>(null);

  useEffect(() => {
    if (!root.current) return;
    c.attach(root.current);
    setStage(c.player?.stage ?? null);
    return () => { setStage(null); c.detach(); };
  }, [c]);

  useEffect(() => c.onFrame(f => {
    if (!f) return;
    const end = c.end() || 1;
    const pct = `${Math.min(100, Math.max(0, (f.T / end) * 100))}%`;
    if (fill.current) fill.current.style.width = pct;
    if (head.current) head.current.style.left = pct;
    if (clock.current) clock.current.textContent = `${fmtClock(f.T)} / ${fmtClock(end)}`;
    const lap = c.state.laps[f.lapIdx];
    if (lapName.current) {
      lapName.current.textContent = !lap ? '—'
        : lap.is_outlap ? t('laps.outlap') : lap.is_inlap ? t('laps.inlap') : t('laps.lapN', { n: lap.lap_num });
    }
    if (lapTime.current) lapTime.current.textContent = lap ? fmtLapTime(f.lapT) : '';
  }), [c, t]);

  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === wrap.current);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);

  const toggleFull = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else wrap.current?.requestFullscreen?.().catch(() => {});
  };
  // Keys F and the page's own fullscreen command come here.
  useEffect(() => {
    const onReq = () => toggleFull();
    window.addEventListener('openlap:fullscreen', onReq);
    return () => window.removeEventListener('openlap:fullscreen', onReq);
  }, []);

  const dragging = useRef(false);
  const seekTo = (e: React.PointerEvent) => {
    const r = seekBox.current!.getBoundingClientRect();
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width || 1)));
    c.seek(f * c.end());
  };

  const end = duration || c.end() || 1;
  const off = c.offset();

  return (
    <div ref={wrap} className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg bg-black">
      <div ref={root} className="min-h-0 flex-1" />
      {stage && stageOverlay && createPortal(stageOverlay(stage), stage)}
      <div className="flex shrink-0 items-center gap-1 border-t border-white/10 bg-neutral-950 px-2 py-1.5 text-white">
        <CtlButton title={playing ? t('player.pauseKey') : t('player.playKey')} onClick={() => c.toggle()}>
          {playing ? <Pause /> : <Play />}
        </CtlButton>
        <CtlButton title={t('player.prevLap')} onClick={() => c.prevLap()}><SkipBack /></CtlButton>
        <CtlButton title={t('player.frameBack')} onClick={() => c.step(-1)}><ChevronLeft /></CtlButton>
        <CtlButton title={t('player.frameFwd')} onClick={() => c.step(1)}><ChevronRight /></CtlButton>
        <CtlButton title={t('player.nextLap')} onClick={() => c.nextLap()}><SkipForward /></CtlButton>
        <div className="mx-1.5 flex min-w-36 items-baseline gap-2 font-mono text-xs tabular">
          <span ref={lapName} className="text-white/60">—</span>
          <span ref={lapTime} className="font-semibold" />
        </div>
        <div
          ref={seekBox}
          className="relative h-6 min-w-24 flex-1 cursor-pointer touch-none"
          title={t('player.seek')}
          onPointerDown={e => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); seekTo(e); }}
          onPointerMove={e => { if (dragging.current) seekTo(e); }}
          onPointerUp={() => { dragging.current = false; }}
        >
          <div className="absolute inset-x-0 top-2.5 h-1.5 overflow-hidden rounded-full bg-white/15">
            {laps.map((l, k) => {
              const a = ((l.elapsed_start || 0) + off) / end;
              const b = ((l.elapsed_start || 0) + (l.duration || 0) + off) / end;
              if (b <= 0 || a >= 1) return null;
              return (
                <div
                  key={k}
                  title={l.is_outlap ? t('laps.outlap') : l.is_inlap ? t('laps.inlap') : `${t('laps.lapN', { n: l.lap_num })} · ${fmtLapTime(l.duration)}`}
                  className={cn('absolute inset-y-0 border-r border-black/50',
                    l.is_best ? 'bg-sector-best/70' : l.is_outlap || l.is_inlap ? 'bg-white/10' : k % 2 ? 'bg-white/25' : 'bg-white/35')}
                  style={{ left: `${Math.max(0, a) * 100}%`, width: `${(Math.min(1, b) - Math.max(0, a)) * 100}%` }}
                />
              );
            })}
          </div>
          <div ref={fill} className="pointer-events-none absolute top-2.5 left-0 h-1.5 rounded-full bg-primary/60" />
          <div ref={head} className="pointer-events-none absolute top-1 -ml-[3px] h-4 w-1.5 rounded-full bg-primary shadow" />
        </div>
        <span ref={clock} className="ml-1.5 min-w-20 text-right font-mono text-[11px] text-white/60 tabular" />
        <Select value={String(rate)} onValueChange={v => c.setRate(Number(v))}>
          <SelectTrigger size="sm" className="ml-1 h-8 w-[4.5rem] border-white/15 bg-transparent text-xs text-white" aria-label={t('player.rate')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {RATES.map(r => <SelectItem key={r} value={String(r)}>{r}×</SelectItem>)}
          </SelectContent>
        </Select>
        <CtlButton title={t('player.mute')} onClick={() => c.toggleMute()}>{muted ? <VolumeX /> : <Volume2 />}</CtlButton>
        <CtlButton title={t('player.gauges')} active={overlayOn} onClick={() => c.setOverlay(!overlayOn)}><Gauge /></CtlButton>
        {showRefButton && (
          <CtlButton title={t('player.refVideo')} active={refVideoOn} onClick={() => c.showRefVideo(!refVideoOn)}><Columns2 /></CtlButton>
        )}
        <CtlButton title={t('player.fullscreen')} onClick={toggleFull}>{full ? <Minimize /> : <Maximize />}</CtlButton>
      </div>
    </div>
  );
}
