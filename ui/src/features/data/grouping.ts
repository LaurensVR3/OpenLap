/** How the library is listed: by day (newest first) and by track. */
import type { LibrarySession } from '@/backend/types';
import { baseName } from '@/lib/format';
import { dayKey, fmtDay } from '@/lib/dates';

export interface DayGroup {
  day: string;
  sessions: LibrarySession[];
  tracks: string[];
  /** The session with the day's fastest lap. */
  bestCsv: string | null;
}

export interface TrackGroup {
  /** Lower-case name: sessions with the same name in any case are one track. */
  key: string;
  name: string;
  sessions: LibrarySession[];
  best: number | null;
  bestCsv: string | null;
  last: string | null;
  days: number;
}

function startMs(s: LibrarySession): number {
  const t = s.csv_start ? new Date(s.csv_start).getTime() : NaN;
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Files that hold the same session twice (a cloud download next to a manual
 * export, a copied folder): same source, start, laps and best lap. Maps each
 * copy to the file kept as the original: the one with a video and offset,
 * else the first by name.
 */
export function findDuplicates(sessions: LibrarySession[]): Map<string, string> {
  const byKey = new Map<string, LibrarySession[]>();
  for (const s of sessions) {
    if (!s.csv_start) continue;
    const k = [s.source, s.csv_start, s.lap_count ?? '', s.best?.toFixed(3) ?? ''].join('|');
    const list = byKey.get(k);
    if (list) list.push(s);
    else byKey.set(k, [s]);
  }
  const out = new Map<string, string>();
  const rank = (s: LibrarySession) =>
    (s.sync_offset == null ? 4 : s.sync_source === 'user' ? 0 : 2) + (s.video_paths.length ? 0 : 1);
  for (const list of byKey.values()) {
    if (list.length < 2) continue;
    const [keep, ...copies] = [...list].sort((a, b) => rank(a) - rank(b) || a.csv_path.localeCompare(b.csv_path));
    for (const c of copies) out.set(c.csv_path, keep.csv_path);
  }
  return out;
}

export function sortNewestFirst(sessions: LibrarySession[]): LibrarySession[] {
  return [...sessions].sort((a, b) => startMs(b) - startMs(a));
}

/** Free-text search: track, source, file name, date ("2026-11", "nov"), weekday. */
export function matchesQuery(s: LibrarySession, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const day = dayKey(s.csv_start);
  const hay = [s.track, s.track_raw, s.source, baseName(s.csv_path), day, fmtDay(day)]
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).every(word => hay.includes(word));
}

export function groupByDay(sessions: LibrarySession[], duplicates?: Map<string, string>): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const s of sortNewestFirst(sessions)) {
    const day = dayKey(s.csv_start);
    let g = groups[groups.length - 1];
    if (!g || g.day !== day) {
      g = { day, sessions: [], tracks: [], bestCsv: null };
      groups.push(g);
    }
    g.sessions.push(s);
    if (s.track && !g.tracks.includes(s.track)) g.tracks.push(s.track);
  }
  for (const g of groups) {
    let best = Infinity;
    for (const s of g.sessions) {
      if (duplicates?.has(s.csv_path)) continue;
      if (s.best != null && s.best > 0 && s.best < best) {
        best = s.best;
        g.bestCsv = s.csv_path;
      }
    }
    // Only worth marking when there is something to compare with.
    if (g.sessions.filter(s => s.best != null && !duplicates?.has(s.csv_path)).length < 2) g.bestCsv = null;
  }
  return groups;
}

export function groupByTrack(sessions: LibrarySession[], duplicates?: Map<string, string>): TrackGroup[] {
  const map = new Map<string, TrackGroup>();
  for (const s of sortNewestFirst(sessions)) {
    if (duplicates?.has(s.csv_path)) continue;
    const name = s.track || '';
    const key = name.trim().toLowerCase();
    let g = map.get(key);
    if (!g) {
      g = { key, name, sessions: [], best: null, bestCsv: null, last: s.csv_start, days: 0 };
      map.set(key, g);
    }
    g.sessions.push(s);
    if (s.best != null && s.best > 0 && (g.best == null || s.best < g.best)) {
      g.best = s.best;
      g.bestCsv = s.csv_path;
    }
  }
  for (const g of map.values()) g.days = new Set(g.sessions.map(s => dayKey(s.csv_start))).size;
  // Most recently driven first; sessions without a track name last.
  return [...map.values()].sort((a, b) => {
    if (!a.key !== !b.key) return a.key ? -1 : 1;
    return startMs(b.sessions[0]) - startMs(a.sessions[0]);
  });
}

/** Sessions (other than *csv*) whose shown track name is *name*, any case. */
export function sameTrack(sessions: LibrarySession[], name: string, exceptCsv?: string): LibrarySession[] {
  const k = name.trim().toLowerCase();
  if (!k) return [];
  return sessions.filter(s => s.csv_path !== exceptCsv && s.track.trim().toLowerCase() === k);
}
