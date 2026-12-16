import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { Plus, X } from 'lucide-react';
import { onThemeChange, token } from '@/design/theme';
import { LiveData } from '@/engine/live_data.js';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { useViewPref } from '@/stores/prefs';
import { nearestSample, type LapData, type Point, type TelemetryController } from './controller';

export interface ChartChannel { label: string; unit: string; key: string; factor: number }

export const LANE_TOKENS = ['--chart-1', '--chart-2', '--chart-3', '--chart-4'];
const MAX_LANES = 4;

/** Channels a trace can plot: key → label, unit, the field on a sample, factor. */
export function chartChannels(unit: string, extra: { key: string; label?: string; unit?: string; noisy?: boolean }[]) {
  const F = LiveData.fields(unit) as Record<string, { key: string; label: string; unit: string }>;
  const out: Record<string, ChartChannel> = {};
  // Not traces: the lap clock, the delta (its own lane), the G-meter.
  const SKIP = new Set(['lap_time', 'delta_time', 'g_meter']);
  for (const [ch, m] of Object.entries(F)) {
    if (SKIP.has(ch)) continue;
    out[ch] = { label: m.label, unit: m.unit, key: m.key, factor: ch === 'speed' ? (LiveData.KMH_PER_UNIT as Record<string, number>)[unit] ?? 1 : 1 };
  }
  for (const c of extra) {
    if (!out[c.key] && !c.noisy && !SKIP.has(c.key)) out[c.key] = { label: c.label || c.key, unit: c.unit || '', key: c.key, factor: 1 };
  }
  return out;
}

interface Geom {
  lap: LapData; W: number; H: number; padL: number; padR: number; padT: number; axisH: number;
  laneH: number; deltaH: number; xs: ArrayLike<number>; xMax: number; byDist: boolean;
  lanes: { key: string; ch: ChartChannel }[];
  x: (v: number) => number;
}

function niceStep(raw: number) {
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  const n = raw / p;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * p;
}

/** x value (distance or time) at fractional sample index f. */
function xAt(g: Geom, f: number) {
  const i = Math.max(0, Math.min(g.xs.length - 1, Math.floor(f))), a = f - i;
  return i + 1 < g.xs.length ? g.xs[i] + (g.xs[i + 1] - g.xs[i]) * a : g.xs[i];
}

/**
 * Channels over the lap's distance, stacked in lanes, against the reference
 * lap, with the time gained or lost (delta) underneath. The cursor follows
 * the video; clicking or dragging seeks.
 */
export function TraceChart({ c }: { c: TelemetryController }) {
  const { t } = useTranslation();
  const lapVersion = useStore(c.store, s => s.lapVersion);
  const lapIdx = useStore(c.store, s => s.lapIdx);
  const analysis = useStore(c.store, s => s.analysis);
  const extra = useStore(c.store, s => s.channels);
  const refMode = useStore(c.store, s => s.refMode);
  const meta = useStore(c.store, s => s.meta);
  const [keys, setKeys] = useViewPref<string[]>('telemetry.channels', ['speed']);
  const box = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLCanvasElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const hover = useRef<HTMLDivElement>(null);
  const readout = useRef<HTMLSpanElement>(null);
  const geom = useRef<Geom | null>(null);
  const readoutAt = useRef(0);

  const unit = c.speedUnit();
  const chans = useMemo(() => chartChannels(unit, extra), [unit, extra, meta]); // eslint-disable-line react-hooks/exhaustive-deps
  const lap = c.curLap();
  const shownKeys = useMemo(() => {
    const k = keys.filter(x => chans[x]);
    return k.length ? k : ['speed'];
  }, [keys, chans]);
  // Offer only channels this session recorded (not all zero).
  const free = Object.entries(chans).filter(([k, ch]) =>
    !shownKeys.includes(k) && (!lap || lap.points.some(p => (p as Record<string, number>)[ch.key])));

  const moveCursor = useCallback(() => {
    const g = geom.current, f = c.frame;
    const cur = cursor.current, ro = readout.current;
    if (!cur) return;
    if (!g || g.lap !== c.curLap() || !f || f.lapIdx !== c.state.lapIdx) {
      cur.style.display = 'none';
      if (ro) ro.textContent = '';
      return;
    }
    cur.style.display = '';
    cur.style.transform = `translateX(${g.x(xAt(g, f.idx))}px)`;
    cur.style.top = `${g.padT}px`;
    cur.style.height = `${g.H - g.axisH - g.padT}px`;
    const now = performance.now();
    if (!ro || (now - readoutAt.current < 100 && c.state.playing)) return;
    readoutAt.current = now;
    const p = LiveData.pointAt(g.lap.points, f.idx) as Point;
    const i = Math.floor(f.idx), a = f.idx - i;
    const parts: string[] = [];
    if (g.byDist) parts.push(`${Math.round(xAt(g, f.idx))} m`);
    for (const ln of g.lanes) {
      const v = (p[ln.ch.key] ?? 0) * ln.ch.factor;
      const arr = g.lap.ref?.ref?.[ln.ch.key];
      const rv = arr ? ((arr[i] ?? 0) + ((arr[i + 1] ?? arr[i] ?? 0) - (arr[i] ?? 0)) * a) * ln.ch.factor : null;
      const dec = Math.abs(v) < 10 ? 2 : 1;
      let s = `${ln.ch.label} ${v.toFixed(dec)}${ln.ch.unit ? ' ' + ln.ch.unit : ''}`;
      if (rv != null) s += ` (${t('telemetry.refShort')} ${rv.toFixed(dec)})`;
      parts.push(s);
    }
    if (g.lap.ref) {
      const dt = p.delta_time ?? 0;
      parts.push(`Δ ${dt >= 0 ? '+' : ''}${dt.toFixed(3)} s`);
    } else if (c.state.refMode !== 'none' && g.lap.refDesc) {
      parts.push(t('telemetry.noRefFor', { why: g.lap.refDesc }));
    }
    ro.textContent = parts.join('  ·  ');
  }, [c, t]);

  const draw = useCallback(() => {
    const el = box.current, cv = base.current;
    if (!el || !cv) return;
    const W = el.clientWidth, H = el.clientHeight;
    if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const font = getComputedStyle(document.body).fontFamily;
    const muted = token('--muted-foreground'), grid = token('--border');
    const lap = c.curLap();
    geom.current = null;
    if (!lap || lap.points.length < 2) {
      ctx.fillStyle = muted;
      ctx.font = `12px ${font}`;
      ctx.fillText(c.state.lapIdx < 0 ? t('telemetry.outsideLaps') : t('telemetry.loadingLap'), 12, 22);
      moveCursor();
      return;
    }
    const hasDelta = !!lap.ref;
    const padL = 44, padR = 10, padT = 6, axisH = 18, gap = 8;
    const n = shownKeys.length;
    const deltaH = hasDelta ? Math.max(40, Math.round(H * (n > 1 ? 0.22 : 0.3))) : 0;
    const laneH = (H - padT - axisH - deltaH - (hasDelta ? gap : 0) - gap * (n - 1)) / n;
    const xs = lap.dist || lap.points.map(p => p.t);
    const xMax = xs[xs.length - 1] || 1;
    const g: Geom = {
      lap, W, H, padL, padR, padT, axisH, laneH, deltaH, xs, xMax, byDist: !!lap.dist, lanes: [],
      x: v => padL + (v / xMax) * (W - padL - padR),
    };
    ctx.font = `10px ${font}`;
    const line = (vals: number[], y: (v: number) => number, colour: string, width: number) => {
      ctx.beginPath();
      vals.forEach((v, i) => { const xx = g.x(xs[i]), yy = y(v); if (i) ctx.lineTo(xx, yy); else ctx.moveTo(xx, yy); });
      ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.stroke();
    };
    const refColour = token('--chart-ref');
    shownKeys.forEach((key, li) => {
      const ch = chans[key] || chans.speed;
      const top = padT + li * (laneH + gap);
      const cur = lap.points.map(p => ((p as Record<string, number>)[ch.key] ?? 0) * ch.factor);
      const refArr = lap.ref?.ref?.[ch.key];
      const ref = refArr ? refArr.map(v => (v ?? 0) * ch.factor) : null;
      let lo = Math.min(...cur, ...(ref || [])), hi = Math.max(...cur, ...(ref || []));
      if (!(hi > lo)) hi = lo + 1;
      const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
      const y = (v: number) => top + laneH - ((v - lo) / (hi - lo)) * laneH;
      g.lanes.push({ key, ch });
      ctx.strokeStyle = grid; ctx.lineWidth = 1;
      ctx.fillStyle = muted; ctx.textAlign = 'right';
      const ticks = laneH > 80 ? 4 : 2;
      for (let i = 0; i <= ticks; i++) {
        const v = lo + ((hi - lo) * i) / ticks, yy = Math.round(y(v)) + 0.5;
        ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(W - padR, yy); ctx.stroke();
        ctx.textBaseline = i === ticks ? 'top' : i === 0 ? 'bottom' : 'middle';
        ctx.fillText(Math.abs(hi - lo) < 10 ? v.toFixed(1) : String(Math.round(v)), padL - 6, yy);
      }
      if (ref) line(ref, y, refColour, 1.3);
      line(cur, y, token(LANE_TOKENS[li % LANE_TOKENS.length]), 1.8);
      if (n > 1) {
        ctx.textAlign = 'right'; ctx.textBaseline = 'top';
        ctx.fillStyle = token(LANE_TOKENS[li % LANE_TOKENS.length]);
        ctx.font = `600 10.5px ${font}`;
        ctx.fillText(`${ch.label}${ch.unit ? ' (' + ch.unit + ')' : ''}`, W - padR - 4, top + 2);
        ctx.font = `10px ${font}`;
      }
    });
    // Distance axis.
    const plotBottom = H - axisH;
    ctx.strokeStyle = grid; ctx.fillStyle = muted; ctx.lineWidth = 1;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const step = niceStep(xMax / 8);
    for (let v = 0; v <= xMax; v += step) {
      const xx = Math.round(g.x(v)) + 0.5;
      ctx.globalAlpha = 0.6;
      ctx.beginPath(); ctx.moveTo(xx, padT); ctx.lineTo(xx, plotBottom); ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillText(g.byDist ? `${Math.round(v)} m` : `${v.toFixed(0)} s`, xx, plotBottom + 4);
    }
    // Corner numbers along the top.
    if (g.byDist && analysis?.corners?.length) {
      ctx.fillStyle = muted; ctx.textBaseline = 'top'; ctx.font = `600 10px ${font}`;
      for (const cn of analysis.corners) {
        const i = nearestSample(lap, cn.lat, cn.lon);
        if (i >= 0) ctx.fillText(`T${cn.num}`, g.x(xs[i]), padT);
      }
    }
    // Delta lane: time lost plots up (red), gained down (green).
    if (deltaH) {
      const d = lap.points.map(p => p.delta_time ?? 0);
      const m = Math.max(0.1, ...d.map(Math.abs)) * 1.1;
      const top = plotBottom - deltaH;
      const yd = (v: number) => top + deltaH / 2 - (v / m) * (deltaH / 2);
      ctx.strokeStyle = grid;
      ctx.beginPath(); ctx.moveTo(padL, Math.round(yd(0)) + 0.5); ctx.lineTo(W - padR, Math.round(yd(0)) + 0.5); ctx.stroke();
      for (const [sign, colour] of [[1, token('--destructive')], [-1, token('--success')]] as const) {
        ctx.beginPath();
        ctx.moveTo(g.x(xs[0]), yd(0));
        d.forEach((v, i) => ctx.lineTo(g.x(xs[i]), yd(sign * v > 0 ? v : 0)));
        ctx.lineTo(g.x(xs[d.length - 1]), yd(0));
        ctx.closePath();
        ctx.globalAlpha = 0.3; ctx.fillStyle = colour; ctx.fill(); ctx.globalAlpha = 1;
      }
      line(d, yd, token('--foreground'), 1);
      ctx.fillStyle = muted; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.font = `10px ${font}`;
      ctx.fillText(`+${m.toFixed(2)}`, padL - 6, top + 6);
      ctx.fillText(`-${m.toFixed(2)}`, padL - 6, top + deltaH - 6);
      ctx.fillText('Δ s', padL - 6, yd(0));
    }
    geom.current = g;
    moveCursor();
  }, [c, shownKeys, chans, analysis, t, moveCursor]);

  useEffect(() => { draw(); }, [draw, lapVersion, lapIdx, refMode]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(el);
    const off = onThemeChange(draw);
    return () => { ro.disconnect(); off(); };
  }, [draw]);
  useEffect(() => c.onFrame(() => moveCursor()), [c, moveCursor]);

  // Seek by clicking or dragging; a faint line follows the pointer.
  const sampleAt = (e: React.PointerEvent) => {
    const g = geom.current;
    if (!g || g.lap !== c.curLap()) return null;
    const r = box.current!.getBoundingClientRect();
    const v = ((e.clientX - r.left - g.padL) / (g.W - g.padL - g.padR)) * g.xMax;
    let lo = 0, hi = g.xs.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (g.xs[mid] <= v) lo = mid; else hi = mid; }
    return { x: e.clientX - r.left, i: lo };
  };
  const dragging = useRef(false);
  const seekTo = (e: React.PointerEvent) => {
    const s = sampleAt(e);
    const lap = c.curLap();
    if (s && lap) c.seekLapTime(lap.points[s.i].t);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1.5 px-3">
        {shownKeys.map((k, i) => (
          <span key={k} className="inline-flex h-6 items-center gap-1.5 rounded-full border bg-card pr-1 pl-2 text-xs font-medium">
            <span className="size-2 rounded-full" style={{ background: `var(${LANE_TOKENS[i % LANE_TOKENS.length]})` }} />
            {chans[k]?.label}
            {shownKeys.length > 1 ? (
              <button className="rounded-full p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={() => setKeys(shownKeys.filter(x => x !== k))} aria-label={t('common.remove')}>
                <X className="size-3" />
              </button>
            ) : <span className="w-1" />}
          </span>
        ))}
        {shownKeys.length < MAX_LANES && free.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="xs" className="text-muted-foreground"><Plus /> {t('telemetry.addChannel')}</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-80 overflow-y-auto">
              {free.map(([k, ch]) => (
                <DropdownMenuItem key={k} onSelect={() => setKeys([...shownKeys, k])}>
                  {ch.label}{ch.unit && <span className="ml-auto pl-4 text-xs text-muted-foreground">{ch.unit}</span>}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <span ref={readout} className="ml-auto truncate pl-3 font-mono text-[11px] text-muted-foreground tabular" />
      </div>
      <div
        ref={box}
        className="relative min-h-0 flex-1 cursor-crosshair touch-none"
        onPointerDown={e => { dragging.current = true; e.currentTarget.setPointerCapture(e.pointerId); seekTo(e); }}
        onPointerMove={e => {
          if (dragging.current) { seekTo(e); return; }
          const s = sampleAt(e), h = hover.current;
          if (h) { h.style.display = s ? '' : 'none'; if (s) h.style.transform = `translateX(${s.x}px)`; }
        }}
        onPointerUp={() => { dragging.current = false; }}
        onPointerLeave={() => { if (hover.current) hover.current.style.display = 'none'; }}
      >
        <canvas ref={base} className="absolute inset-0 size-full" />
        <div ref={hover} className="pointer-events-none absolute top-1.5 bottom-[18px] left-0 w-px bg-foreground/25" style={{ display: 'none' }} />
        <div ref={cursor} className="pointer-events-none absolute left-0 w-px bg-foreground will-change-transform" style={{ display: 'none' }} />
      </div>
    </div>
  );
}
