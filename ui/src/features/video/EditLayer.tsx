/**
 * The overlay editor's handles over the video: a box per gauge to select,
 * move (drag) and resize (eight handles, Shift keeps the shape), with
 * snapping to the frame, its centre and the other gauges (Alt: no
 * snapping), and guides where it snapped. The player draws the gauges
 * themselves from the lap playing; while it has nothing to draw (no
 * session, or the video is outside the laps) sample values are drawn here.
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import type { ChannelInfo, GaugeConfig } from '@/backend/types';
import { GaugeRenderers } from '@/engine/gauges/with_image.js';
import { GAUGE_TYPES } from '@/engine/gauge_types';
import { cn } from '@/lib/utils';
import type { TelemetryController } from '@/features/telemetry/controller';
import { MIN_SIZE, useEditor } from './editor';
import { sampleData } from './sample';

type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const SNAP_PX = 6;

const RENDERERS = GaugeRenderers as unknown as Record<string, (c: CanvasRenderingContext2D, d: unknown, w: number, h: number) => void>;

interface Drag {
  idx: number;
  mode: 'move' | Handle;
  x0: number;
  y0: number;
  start: GaugeConfig;
  key: string;
  moved: boolean;
}

interface Guides { x: number[]; y: number[] }

/** Snap *v* to the nearest of *targets* within *tol*; null if none is close. */
function nearest(v: number, targets: number[], tol: number): number | null {
  let best: number | null = null, bd = tol;
  for (const t of targets) {
    const d = Math.abs(v - t);
    if (d <= bd) { bd = d; best = t; }
  }
  return best;
}

export function EditLayer({ c, stage, unit, channels }: {
  c: TelemetryController;
  stage: HTMLElement;
  unit: string;
  channels: ChannelInfo[];
}) {
  const { t } = useTranslation();
  const layout = useEditor(s => s.layout);
  const selected = useEditor(s => s.selected);
  const select = useEditor(s => s.select);
  const changeGauge = useEditor(s => s.changeGauge);
  const overlayOn = useStore(c.store, s => s.overlayOn);
  const [guides, setGuides] = useState<Guides>({ x: [], y: [] });
  const [sample, setSample] = useState(true);
  const [size, setSize] = useState({ w: stage.clientWidth, h: stage.clientHeight });
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);

  // The stage's size (it follows the panel and the video's shape).
  useEffect(() => {
    const ro = new ResizeObserver(() => setSize({ w: stage.clientWidth, h: stage.clientHeight }));
    ro.observe(stage);
    return () => ro.disconnect();
  }, [stage]);

  // Sample values while the player has no lap to draw from.
  useEffect(() => {
    const check = () => {
      const f = c.frame;
      setSample(!f || f.lapIdx < 0 || !f.lap?.points?.length);
    };
    check();
    return c.onFrame(check);
  }, [c]);

  useEffect(() => {
    const cv = canvas.current;
    if (!cv) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    cv.width = Math.round(size.w * dpr);
    cv.height = Math.round(size.h * dpr);
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (!sample || !overlayOn) return;
    for (const g of layout.gauges) {
      if (g.visible === false || g.type === 'Video' || !RENDERERS[g.type]) continue;
      const x = Math.round(g.x * size.w), y = Math.round(g.y * size.h);
      const w = Math.max(16, Math.round(g.w * size.w)), h = Math.max(12, Math.round(g.h * size.h));
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, x * dpr, y * dpr);
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.clip();
      try { RENDERERS[g.type](ctx, sampleData(g, layout.theme || 'Dark', unit, channels), w, h); }
      catch (err) { console.error('[editor] sample gauge', g.type, err); }
      ctx.restore();
    }
  }, [sample, overlayOn, layout, size, unit, channels]);

  const onDown = (e: React.PointerEvent, idx: number, mode: Drag['mode']) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    select(idx);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = {
      idx, mode, x0: e.clientX, y0: e.clientY, start: { ...layout.gauges[idx] },
      key: `drag:${idx}:${Date.now()}`, moved: false,
    };
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !size.w || !size.h) return;
    const dx = (e.clientX - d.x0) / size.w, dy = (e.clientY - d.y0) / size.h;
    if (!d.moved && Math.abs(e.clientX - d.x0) + Math.abs(e.clientY - d.y0) < 3) return;
    d.moved = true;
    const s = d.start;
    let { x, y, w, h } = s;
    const snap = !e.altKey;
    const tolX = SNAP_PX / size.w, tolY = SNAP_PX / size.h;
    // Where edges can snap: the frame, its centre, the other gauges' edges and centres.
    const xs = [0, 0.5, 1], ys = [0, 0.5, 1];
    layout.gauges.forEach((o, i) => {
      if (i === d.idx || o.visible === false) return;
      xs.push(o.x, o.x + o.w, o.x + o.w / 2);
      ys.push(o.y, o.y + o.h, o.y + o.h / 2);
    });
    const gx: number[] = [], gy: number[] = [];

    if (d.mode === 'move') {
      x = Math.max(0, Math.min(1 - w, s.x + dx));
      y = Math.max(0, Math.min(1 - h, s.y + dy));
      if (snap) {
        // The left edge, the right edge or the centre: whichever is closest.
        const cands = [
          { v: x, off: 0 }, { v: x + w, off: w }, { v: x + w / 2, off: w / 2 },
        ].map(cnd => ({ ...cnd, to: nearest(cnd.v, xs, tolX) })).filter(cnd => cnd.to != null);
        if (cands.length) {
          const b = cands.reduce((a, cnd) => (Math.abs(cnd.v - cnd.to!) < Math.abs(a.v - a.to!) ? cnd : a));
          x = b.to! - b.off; gx.push(b.to!);
        }
        const candsY = [
          { v: y, off: 0 }, { v: y + h, off: h }, { v: y + h / 2, off: h / 2 },
        ].map(cnd => ({ ...cnd, to: nearest(cnd.v, ys, tolY) })).filter(cnd => cnd.to != null);
        if (candsY.length) {
          const b = candsY.reduce((a, cnd) => (Math.abs(cnd.v - cnd.to!) < Math.abs(a.v - a.to!) ? cnd : a));
          y = b.to! - b.off; gy.push(b.to!);
        }
      }
    } else {
      const m = d.mode;
      let left = s.x, top = s.y, right = s.x + s.w, bottom = s.y + s.h;
      if (m.includes('w')) left = Math.min(right - MIN_SIZE, Math.max(0, s.x + dx));
      if (m.includes('e')) right = Math.max(left + MIN_SIZE, Math.min(1, s.x + s.w + dx));
      if (m.includes('n')) top = Math.min(bottom - MIN_SIZE, Math.max(0, s.y + dy));
      if (m.includes('s')) bottom = Math.max(top + MIN_SIZE, Math.min(1, s.y + s.h + dy));
      if (snap) {
        const sx = (v: number) => { const to = nearest(v, xs, tolX); if (to != null) gx.push(to); return to ?? v; };
        const sy = (v: number) => { const to = nearest(v, ys, tolY); if (to != null) gy.push(to); return to ?? v; };
        if (m.includes('w')) left = Math.min(right - MIN_SIZE, sx(left));
        if (m.includes('e')) right = Math.max(left + MIN_SIZE, sx(right));
        if (m.includes('n')) top = Math.min(bottom - MIN_SIZE, sy(top));
        if (m.includes('s')) bottom = Math.max(top + MIN_SIZE, sy(bottom));
      }
      // Shift on a corner: keep the gauge's shape (on screen).
      if (e.shiftKey && m.length === 2 && s.w > 0 && s.h > 0) {
        const ratio = s.w / s.h;
        const nw = right - left, nh = bottom - top;
        if (nw / nh > ratio) {
          const want = nh * ratio;
          if (m.includes('w')) left = right - want; else right = left + want;
        } else {
          const want = nw / ratio;
          if (m.includes('n')) top = bottom - want; else bottom = top + want;
        }
        gx.length = 0; gy.length = 0;
      }
      x = left; y = top; w = right - left; h = bottom - top;
    }
    setGuides({ x: gx, y: gy });
    changeGauge(d.idx, g => {
      g.x = +Math.max(0, x).toFixed(4);
      g.y = +Math.max(0, y).toFixed(4);
      g.w = +Math.min(1 - g.x, w).toFixed(4);
      g.h = +Math.min(1 - g.y, h).toFixed(4);
    }, d.key);
  };

  const onUp = () => {
    drag.current = null;
    setGuides({ x: [], y: [] });
  };

  const typeLabel = (g: GaugeConfig) => {
    const known = GAUGE_TYPES.find(x => x.value === g.type);
    return known ? t(`gaugeTypes.${known.value}`, { defaultValue: known.label }) : g.type;
  };

  return (
    <div
      className="absolute inset-0 z-10 select-none"
      onPointerDown={e => { if (e.target === e.currentTarget) select(null); }}
    >
      <canvas ref={canvas} className="pointer-events-none absolute inset-0 size-full" />
      {layout.gauges.map((g, i) => {
        const sel = i === selected;
        const hidden = g.visible === false;
        if (hidden && !sel) return null;
        return (
          <div
            key={i}
            role="button"
            aria-label={typeLabel(g)}
            aria-pressed={sel}
            className={cn(
              'group absolute cursor-move touch-none outline-offset-0',
              sel ? 'outline-2 outline-primary' : 'outline-1 outline-transparent hover:outline-white/60',
              hidden && 'outline-dashed opacity-60',
              g.type === 'Video' && !sel && 'outline-dashed outline-white/40',
            )}
            style={{ left: `${g.x * 100}%`, top: `${g.y * 100}%`, width: `${g.w * 100}%`, height: `${g.h * 100}%` }}
            onPointerDown={e => onDown(e, i, 'move')}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          >
            {g.type === 'Video' && (
              <span className="pointer-events-none absolute top-1 left-1 rounded-sm bg-black/60 px-1.5 py-0.5 text-[10px] text-white/80">
                {g.video_source === 'reference' ? t('editor.video.reference') : t('editor.video.camera')}
              </span>
            )}
            {sel && (
              <>
                <span className={cn('pointer-events-none absolute left-0 rounded-sm', g.y * size.h < 22 ? 'top-full mt-1' : '-top-5',
                  ' bg-primary px-1.5 py-px text-[10px] font-medium whitespace-nowrap text-primary-foreground')}>
                  {typeLabel(g)}{hidden ? ` · ${t('editor.hidden')}` : ''}
                </span>
                {HANDLES.map(hd => (
                  <span
                    key={hd}
                    data-handle={hd}
                    className={cn(
                      'absolute size-2.5 rounded-[2px] border border-primary bg-background touch-none',
                      hd.includes('n') ? '-top-[5px]' : hd.includes('s') ? '-bottom-[5px]' : 'top-1/2 -mt-[5px]',
                      hd.includes('w') ? '-left-[5px]' : hd.includes('e') ? '-right-[5px]' : 'left-1/2 -ml-[5px]',
                      { n: 'cursor-ns-resize', s: 'cursor-ns-resize', e: 'cursor-ew-resize', w: 'cursor-ew-resize',
                        ne: 'cursor-nesw-resize', sw: 'cursor-nesw-resize', nw: 'cursor-nwse-resize', se: 'cursor-nwse-resize' }[hd],
                    )}
                    onPointerDown={e => onDown(e, i, hd)}
                    onPointerMove={e => { e.stopPropagation(); onMove(e); }}
                    onPointerUp={onUp}
                    onPointerCancel={onUp}
                  />
                ))}
              </>
            )}
          </div>
        );
      })}
      {guides.x.map((v, i) => (
        <div key={`x${i}`} className="pointer-events-none absolute inset-y-0 border-l border-dashed border-info" style={{ left: `${v * 100}%` }} />
      ))}
      {guides.y.map((v, i) => (
        <div key={`y${i}`} className="pointer-events-none absolute inset-x-0 border-t border-dashed border-info" style={{ top: `${v * 100}%` }} />
      ))}
    </div>
  );
}
