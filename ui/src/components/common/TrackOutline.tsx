import { useCallback, useEffect, useRef } from 'react';
import type { TrackLine } from '@/backend/types';
import { onThemeChange, token } from '@/design/theme';
import { cn } from '@/lib/utils';

export interface Projection {
  to: (lat: number, lon: number) => [number, number];
  from: (x: number, y: number) => [number, number];
}

/** Fit a GPS track into w × h (CSS px), north up, equal scale both ways. */
export function project(lats: number[], lons: number[], w: number, h: number, pad = 12): Projection | null {
  if (lats.length < 2) return null;
  const k = Math.cos((lats[0] * Math.PI) / 180);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < lats.length; i++) {
    const x = lons[i] * k, y = lats[i];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const sc = Math.min((w - 2 * pad) / (maxX - minX || 1e-9), (h - 2 * pad) / (maxY - minY || 1e-9));
  const ox = (w - (maxX - minX) * sc) / 2, oy = (h - (maxY - minY) * sc) / 2;
  return {
    to: (la, lo) => [ox + (lo * k - minX) * sc, h - (oy + (la - minY) * sc)],
    from: (px, py) => [minY + (h - py - oy) / sc, (minX + (px - ox) / sc) / k],
  };
}

/**
 * A session's track as a line, with its start/finish and sector lines.
 * With *onPick*, clicking the map reports the place clicked (placing a line).
 */
export function TrackOutline({
  lats, lons, finish, sectors = [], onPick, className, strokeWidth = 2.5, labels = true,
}: {
  lats: number[];
  lons: number[];
  finish?: TrackLine | null;
  sectors?: TrackLine[];
  onPick?: (lat: number, lon: number) => void;
  className?: string;
  strokeWidth?: number;
  labels?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const proj = useRef<Projection | null>(null);

  const draw = useCallback(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const p = project(lats, lons, w, h, labels ? 18 : 8);
    proj.current = p;
    if (!p) return;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    // A soft wide stroke under the line reads as tarmac.
    ctx.strokeStyle = token('--border');
    ctx.lineWidth = strokeWidth + 5;
    ctx.beginPath();
    lats.forEach((la, i) => {
      const [x, y] = p.to(la, lons[i]);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.stroke();
    ctx.strokeStyle = token('--muted-foreground');
    ctx.lineWidth = strokeWidth;
    ctx.stroke();

    const font = getComputedStyle(document.body).fontFamily;
    const line = (d: TrackLine, colour: string, label: string) => {
      const [x, y] = p.to(d.lat, d.lon);
      const hd = (d.heading_deg * Math.PI) / 180;
      const ax = Math.cos(hd), ay = Math.sin(hd);
      ctx.strokeStyle = colour;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(x - ax * 11, y - ay * 11);
      ctx.lineTo(x + ax * 11, y + ay * 11);
      ctx.stroke();
      if (labels && label) {
        ctx.font = `600 10.5px ${font}`;
        ctx.fillStyle = colour;
        ctx.fillText(label, x + 13, y - 5);
      }
    };
    sectors.forEach((d, i) => line(d, token('--info'), `S${i + 1}`));
    if (finish) line(finish, token('--success'), labels ? 'S/F' : '');
  }, [lats, lons, finish, sectors, strokeWidth, labels]);

  useEffect(() => {
    draw();
    const canvas = ref.current;
    if (!canvas) return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(canvas);
    const off = onThemeChange(draw);
    return () => {
      ro.disconnect();
      off();
    };
  }, [draw]);

  return (
    <canvas
      ref={ref}
      className={cn('block size-full', onPick && 'cursor-crosshair', className)}
      onClick={e => {
        if (!onPick || !proj.current) return;
        const r = e.currentTarget.getBoundingClientRect();
        const [lat, lon] = proj.current.from(e.clientX - r.left, e.clientY - r.top);
        onPick(lat, lon);
      }}
    />
  );
}
