/** Number and time formatting shared by every view (tabular, consistent). */

/** 61.234 → "1:01.234"; 59.9 → "59.900". */
export function fmtLapTime(secs: number | null | undefined, digits = 3): string {
  if (secs == null || !Number.isFinite(secs)) return '—';
  const neg = secs < 0;
  const s = Math.abs(secs);
  const m = Math.floor(s / 60);
  const rest = (s - m * 60).toFixed(digits);
  const body = m > 0 ? `${m}:${rest.padStart(digits + 3, '0')}` : rest;
  return neg ? `-${body}` : body;
}

/** A difference in seconds, always signed: "+0.231", "-1.050". */
export function fmtDelta(secs: number | null | undefined, digits = 3): string {
  if (secs == null || !Number.isFinite(secs)) return '—';
  return `${secs > 0 ? '+' : secs < 0 ? '-' : '±'}${Math.abs(secs).toFixed(digits)}`;
}

/** Seconds as "1:02:03" or "2:03" (durations, video positions). */
export function fmtClock(secs: number | null | undefined): string {
  if (secs == null || !Number.isFinite(secs)) return '—';
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Session duration in words-ish units: "42 min", "1 h 05 min". */
export function fmtDuration(secs: number | null | undefined): string {
  if (secs == null || !Number.isFinite(secs)) return '—';
  const m = Math.round(secs / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

export function fmtBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}

/** Last part of a path, either separator. */
export function baseName(p: string | null | undefined): string {
  if (!p) return '';
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}
