import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { onThemeChange, token } from '@/design/theme';
import { LiveData } from '@/engine/live_data.js';
import { useViewPref } from '@/stores/prefs';
import { cn } from '@/lib/utils';
import type { LapData, Point, TelemetryController } from './controller';

type MapMode = 'auto' | 'speed' | 'delta';

function speedColours(lap: LapData) {
  const v = lap.points.map(p => p.speed || 0);
  const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
  return v.map(x => `hsl(${Math.round(230 - (230 * (x - lo)) / span)},80%,52%)`);
}

/** Where time is gained (green) or lost (red) against the reference: the
 *  slope of the delta over the surrounding stretch of track. */
function gainColours(lap: LapData, neutral: string) {
  const pts = lap.points, n = pts.length, dist = lap.dist!;
  const out = new Array<string>(n).fill(neutral);
  const w = Math.max(2, Math.round(n / 150));
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - w), b = Math.min(n - 1, i + w);
    const dd = dist[b] - dist[a];
    if (dd <= 0.5) continue;
    const slope = (pts[b].delta_time - pts[a].delta_time) / dd; // s per m
    const t = Math.max(-1, Math.min(1, slope / 0.004));
    out[i] = t >= 0
      ? `rgb(${Math.round(140 + 99 * t)},${Math.round(140 - 72 * t)},${Math.round(160 - 92 * t)})`
      : `rgb(${Math.round(140 - 106 * -t)},${Math.round(140 + 57 * -t)},${Math.round(160 - 66 * -t)})`;
  }
  return out;
}

interface MapGeom { lap: LapData; X: (lon: number) => number; Y: (lat: number) => number }

/** The lap on the track, coloured by speed or by time gained and lost;
 *  dots for where the car is and where the reference lap was. */
export function TrackMapView({ c, className }: { c: TelemetryController; className?: string }) {
  const { t } = useTranslation();
  const lapVersion = useStore(c.store, s => s.lapVersion);
  const lapIdx = useStore(c.store, s => s.lapIdx);
  const analysis = useStore(c.store, s => s.analysis);
  const [mode, setMode] = useViewPref<MapMode>('telemetry.mapMode', 'auto');
  const box = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  const dot = useRef<HTMLDivElement>(null);
  const refDot = useRef<HTMLDivElement>(null);
  const legend = useRef<HTMLSpanElement>(null);
  const geom = useRef<MapGeom | null>(null);

  const moveDots = useCallback(() => {
    const m = geom.current, f = c.frame, d = dot.current, rd = refDot.current;
    if (!d || !rd) return;
    if (!m || m.lap !== c.curLap() || !f || f.lapIdx !== c.state.lapIdx) {
      d.style.display = 'none'; rd.style.display = 'none';
      return;
    }
    const p = LiveData.pointAt(m.lap.points, f.idx) as Point;
    if (p.lat && p.lon) {
      d.style.transform = `translate(${m.X(p.lon)}px, ${m.Y(p.lat)}px)`;
      d.style.display = '';
    }
    const ref = m.lap.ref;
    const n = ref?.ref_lats?.length || 0;
    if (ref && n > 1 && ref.ref_duration > 0) {
      const ff = Math.max(0, Math.min(1, f.lapT / ref.ref_duration)) * (n - 1);
      const j = Math.floor(ff), a = ff - j, j2 = Math.min(n - 1, j + 1);
      const la = ref.ref_lats[j] + (ref.ref_lats[j2] - ref.ref_lats[j]) * a;
      const lo = ref.ref_lons[j] + (ref.ref_lons[j2] - ref.ref_lons[j]) * a;
      const fix = ref.ref_lats[j] && ref.ref_lats[j2] && ref.ref_lons[j] && ref.ref_lons[j2];
      rd.style.transform = `translate(${m.X(lo)}px, ${m.Y(la)}px)`;
      rd.style.display = fix ? '' : 'none';
    } else {
      rd.style.display = 'none';
    }
  }, [c]);

  const draw = useCallback(() => {
    const el = box.current, canvas = cv.current;
    if (!el || !canvas) return;
    const W = el.clientWidth, H = el.clientHeight;
    if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    geom.current = null;
    const lap = c.curLap();
    const pts = (lap?.points || []).filter(p => p.lat && p.lon);
    if (!lap || pts.length < 10) { if (legend.current) legend.current.textContent = ''; moveDots(); return; }
    const ref = lap.ref;
    const refIdx = (ref?.ref_lats || []).map((_, i) => i)
      .filter(i => ref!.ref_lats[i] && ref!.ref_lons[i] && Number.isFinite(ref!.ref_lats[i]) && Number.isFinite(ref!.ref_lons[i]));
    const rLat = refIdx.map(i => ref!.ref_lats[i]), rLon = refIdx.map(i => ref!.ref_lons[i]);
    const allLat = pts.map(p => p.lat).concat(rLat), allLon = pts.map(p => p.lon).concat(rLon);
    const la0 = Math.min(...allLat), la1 = Math.max(...allLat);
    const lo0 = Math.min(...allLon), lo1 = Math.max(...allLon);
    const k = Math.cos((((la0 + la1) / 2) * Math.PI) / 180);
    const spanX = (lo1 - lo0) * k || 1e-6, spanY = la1 - la0 || 1e-6;
    const pad = 28;
    const s = Math.min((W - 2 * pad) / spanX, (H - 2 * pad) / spanY);
    const ox = (W - spanX * s) / 2, oy = (H - spanY * s) / 2;
    const X = (lon: number) => ox + (lon - lo0) * k * s;
    const Y = (lat: number) => oy + (la1 - lat) * s;
    geom.current = { lap, X, Y };

    if (rLat.length) {
      ctx.beginPath();
      rLat.forEach((la, i) => { const x = X(rLon[i]), y = Y(la); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
      ctx.strokeStyle = token('--chart-ref'); ctx.globalAlpha = 0.35; ctx.lineWidth = 8; ctx.lineJoin = 'round';
      ctx.stroke(); ctx.globalAlpha = 1;
    }
    const eff = mode === 'auto' ? (ref ? 'delta' : 'speed') : mode;
    const byGain = eff === 'delta' && !!ref && !!lap.dist;
    const colours = byGain ? gainColours(lap, token('--muted-foreground')) : speedColours(lap);
    ctx.lineWidth = 3.5; ctx.lineCap = 'round';
    for (let i = 1; i < lap.points.length; i++) {
      const a = lap.points[i - 1], b = lap.points[i];
      if (!a.lat || !a.lon || !b.lat || !b.lon) continue;
      ctx.beginPath();
      ctx.moveTo(X(a.lon), Y(a.lat)); ctx.lineTo(X(b.lon), Y(b.lat));
      ctx.strokeStyle = colours[i];
      ctx.stroke();
    }
    // Corner numbers, outside the line (away from the map's centre).
    const font = getComputedStyle(document.body).fontFamily;
    ctx.font = `600 10px ${font}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const cx = W / 2, cy = H / 2;
    for (const cn of analysis?.corners || []) {
      const x = X(cn.lon), y = Y(cn.lat);
      const dx = x - cx, dy = y - cy, nn = Math.hypot(dx, dy) || 1;
      const lx = x + (dx / nn) * 14, ly = y + (dy / nn) * 14;
      ctx.fillStyle = token('--card'); ctx.globalAlpha = 0.85;
      ctx.beginPath(); ctx.roundRect(lx - 11, ly - 7.5, 22, 15, 4); ctx.fill(); ctx.globalAlpha = 1;
      ctx.fillStyle = token('--foreground');
      ctx.fillText(`T${cn.num}`, lx, ly);
    }
    if (legend.current) legend.current.textContent = byGain ? t('telemetry.legendGain') : t('telemetry.legendSpeed');
    moveDots();
  }, [c, mode, analysis, moveDots, t]);

  useEffect(() => { draw(); }, [draw, lapVersion, lapIdx]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(el);
    const off = onThemeChange(draw);
    return () => { ro.disconnect(); off(); };
  }, [draw]);
  useEffect(() => c.onFrame(() => moveDots()), [c, moveDots]);

  return (
    <div className={cn('relative', className)}>
      <div
        ref={box}
        className="absolute inset-0 cursor-pointer"
        onClick={e => {
          const m = geom.current;
          if (!m || c.state.lapIdx < 0) return;
          const r = e.currentTarget.getBoundingClientRect();
          const mx = e.clientX - r.left, my = e.clientY - r.top;
          let best = -1, bd = 400; // within 20 px
          m.lap.points.forEach((p, i) => {
            if (!p.lat || !p.lon) return;
            const dx = m.X(p.lon) - mx, dy = m.Y(p.lat) - my, d = dx * dx + dy * dy;
            if (d < bd) { bd = d; best = i; }
          });
          if (best >= 0) c.seekLapTime(m.lap.points[best].t);
        }}
      >
        <canvas ref={cv} className="absolute inset-0 size-full" />
        <div ref={refDot} className="pointer-events-none absolute top-0 left-0 -mt-1.5 -ml-1.5 size-3 rounded-full border-2 border-background bg-chart-ref will-change-transform" style={{ display: 'none' }} />
        <div ref={dot} className="pointer-events-none absolute top-0 left-0 -mt-2 -ml-2 size-4 rounded-full border-2 border-background bg-primary shadow will-change-transform" style={{ display: 'none' }} />
      </div>
      <div className="absolute top-2 left-2 flex items-center gap-2">
        <div className="flex rounded-md border bg-card/90 p-0.5 text-2xs font-medium backdrop-blur" role="radiogroup" aria-label={t('telemetry.mapColour')}>
          {(['auto', 'speed', 'delta'] as const).map(m => (
            <button key={m} role="radio" aria-checked={mode === m}
              className={cn('rounded px-1.5 py-0.5', mode === m ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}
              onClick={e => { e.stopPropagation(); setMode(m); }}>
              {t(`telemetry.map.${m}`)}
            </button>
          ))}
        </div>
      </div>
      <span ref={legend} className="pointer-events-none absolute right-2 bottom-1.5 text-2xs text-muted-foreground" />
    </div>
  );
}
