/**
 * The export queue: what the next export will render. Kept by the backend
 * (save_export_queue / load_export_queue) so it survives restarts, mirrored
 * here so every view can add to it and show it.
 */
import { create } from 'zustand';
import { api } from '@/backend/api';
import type { ExportItem, LapInfo, LibrarySession } from '@/backend/types';

export type ExportScope = 'selected_lap' | 'fastest' | 'all_laps' | 'lap_range' | 'full';

export interface QueueItem extends ExportItem {
  csv_path: string;
  scope: ExportScope;
  lap_idx?: number;
  lap_num?: number;
  lap_range_start?: number;
  lap_range_end?: number;
  video_paths: string[];
  sync_offset: number | null;
  source: string;
  duration: number | null;
  is_best: boolean;
  track: string;
  csv_start: string | null;
  /** Seconds of video before and after the lap. */
  padding: number;
  /** Gauges on a transparent background (ProRes 4444), no video. */
  overlay_only: boolean;
}

/** One key per thing exported: the same lap twice is one item. */
export function queueKey(i: Pick<QueueItem, 'csv_path' | 'scope' | 'lap_idx' | 'lap_range_start' | 'lap_range_end'>): string {
  if (i.scope === 'lap_range') return `${i.csv_path}::lap_range::${i.lap_range_start}-${i.lap_range_end}`;
  if (i.scope === 'selected_lap' || !i.scope) return `${i.csv_path}::selected_lap::${i.lap_idx}`;
  return `${i.csv_path}::${i.scope}`;
}

export function makeItem(
  s: LibrarySession,
  scope: ExportScope,
  opts: { lap?: LapInfo; range?: [number, number]; padding?: number; overlayOnly?: boolean } = {},
): QueueItem {
  return {
    csv_path: s.csv_path,
    scope,
    lap_idx: opts.lap?.lap_idx,
    lap_num: opts.lap?.lap_num,
    lap_range_start: opts.range?.[0],
    lap_range_end: opts.range?.[1],
    video_paths: s.video_paths,
    sync_offset: s.sync_offset,
    source: s.source,
    duration: opts.lap?.duration ?? null,
    is_best: !!opts.lap?.is_best,
    track: s.track,
    csv_start: s.csv_start,
    padding: opts.padding ?? 5,
    overlay_only: !!opts.overlayOnly,
  };
}

interface QueueState {
  items: QueueItem[];
  loaded: boolean;
  /** Keys of the items the running export is rendering. */
  pending: string[] | null;
  load: () => Promise<void>;
  add: (items: QueueItem[]) => number;
  remove: (key: string) => void;
  update: (key: string, patch: Partial<QueueItem>) => void;
  clear: () => void;
  move: (from: number, to: number) => void;
  setPending: (keys: string[] | null) => void;
  /** After a successful export: drop what it rendered. */
  dropPending: () => void;
}

function persist(items: QueueItem[]) {
  api.saveExportQueue(items).catch(() => {});
}

export const useExportQueue = create<QueueState>()((set, get) => ({
  items: [],
  loaded: false,
  pending: null,
  load: async () => {
    if (get().loaded) return;
    const items = ((await api.loadExportQueue().catch(() => [])) as QueueItem[]).filter(i => i && i.csv_path);
    set({ items: items.map(i => ({ ...i, scope: (i.scope || 'selected_lap') as ExportScope })), loaded: true });
    // Items queued by OpenLap 0.x carry the lap's index, not its number
    // (index 0 is usually the out-lap): look the number up once.
    const old = get().items.filter(i => i.scope === 'selected_lap' && i.lap_num == null && i.lap_idx != null);
    if (!old.length) return;
    const found = new Map<string, Partial<QueueItem>>();
    for (const csv of new Set(old.map(i => i.csv_path))) {
      const laps = await api.getLaps(csv).catch(() => null);
      for (const i of old.filter(x => x.csv_path === csv)) {
        const lap = laps?.find(l => l.lap_idx === i.lap_idx);
        if (lap) found.set(queueKey(i), { lap_num: lap.lap_num, duration: i.duration ?? lap.duration, is_best: lap.is_best });
      }
    }
    if (!found.size) return;
    const fixed = get().items.map(i => ({ ...i, ...found.get(queueKey(i)) }));
    set({ items: fixed });
    persist(fixed);
  },
  add: newItems => {
    const have = new Set(get().items.map(queueKey));
    const fresh = newItems.filter(i => !have.has(queueKey(i)));
    if (fresh.length) {
      const items = [...get().items, ...fresh];
      set({ items });
      persist(items);
    }
    return fresh.length;
  },
  remove: key => {
    const items = get().items.filter(i => queueKey(i) !== key);
    set({ items });
    persist(items);
  },
  update: (key, patch) => {
    const items = get().items.map(i => (queueKey(i) === key ? { ...i, ...patch } : i));
    set({ items });
    persist(items);
  },
  clear: () => {
    set({ items: [] });
    persist([]);
  },
  move: (from, to) => {
    const items = [...get().items];
    const [it] = items.splice(from, 1);
    items.splice(to, 0, it);
    set({ items });
    persist(items);
  },
  setPending: pending => set({ pending }),
  dropPending: () => {
    const done = new Set(get().pending || []);
    const items = get().items.filter(i => !done.has(queueKey(i)));
    set({ items, pending: null });
    persist(items);
  },
}));
