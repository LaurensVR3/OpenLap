/**
 * The overlay being edited in the Video Workspace: its gauges, which one is
 * selected, undo/redo, and saving. Every change is saved at once (debounced)
 * to the backend: to the live overlay, and to its named overlay (preset)
 * when it has one, so a named overlay is simply edited in place.
 *
 * Ported from the 0.x Overlay editor (frontend/js/pages/editor.js).
 */
import { create } from 'zustand';
import { api } from '@/backend/api';
import { keys, queryClient } from '@/backend/queries';
import type { AppConfig, GaugeConfig, OverlayLayout } from '@/backend/types';
import { gaugeTypeBucket } from '@/engine/gauge_types';
import { layoutFor } from '@/features/telemetry/controller';

export const THEMES = ['Dark', 'Light', 'Colorful', 'Monochrome', 'Minimal'] as const;

/** Smallest gauge, as a fraction of the frame. */
export const MIN_SIZE = 0.03;
const HISTORY_MAX = 100;
const SAVE_DELAY_MS = 250;

/** Settings a gauge type starts with. */
export function typeDefaults(type: string): Partial<GaugeConfig> {
  switch (type) {
    case 'Video': return { video_source: 'camera' };
    case 'Info': return { selected_fields: ['track', 'datetime', 'vehicle', 'weather', 'wind'], info_overrides: {} };
    case 'Scoreboard': return { selected_fields: ['lap', 'best', 'current', 'delta'] };
    case 'Multi-Line': return { multi_channels: ['speed', 'gforce_lat'] };
    case 'Image': return { image_path: '', opacity: 1, fit: 'contain' };
    case 'Circuit': return { show_ref: true };
    case 'Zoomed': return { zoom_radius_m: 150, show_ref: true };
    default: return {};
  }
}

/** Where a new gauge of *type* goes and how big it is (fractions of the frame). */
function newBox(type: string, gauges: GaugeConfig[]): Pick<GaugeConfig, 'x' | 'y' | 'w' | 'h'> {
  const size: Record<string, [number, number]> = {
    Dial: [0.13, 0.23], 'G-Meter': [0.13, 0.23], Lean: [0.16, 0.16], Numeric: [0.12, 0.1],
    Bar: [0.2, 0.08], Line: [0.25, 0.14], 'Multi-Line': [0.28, 0.16], Compare: [0.25, 0.14],
    Delta: [0.14, 0.1], Splits: [0.2, 0.18], 'Sector Bar': [0.3, 0.07], Info: [0.22, 0.14],
    Scoreboard: [0.18, 0.16], Image: [0.12, 0.1], Circuit: [0.16, 0.26], Zoomed: [0.16, 0.26],
    Progress: [0.3, 0.05], Video: [0.3, 0.3],
  };
  const [w, h] = size[type] || [0.15, 0.15];
  // Cascade new gauges so they do not land exactly on top of each other.
  const n = gauges.length % 8;
  return { x: Math.min(1 - w, 0.04 + n * 0.02), y: Math.min(1 - h, 0.06 + n * 0.03), w, h };
}

export function clampBox(g: GaugeConfig) {
  g.w = Math.max(MIN_SIZE, Math.min(1, g.w));
  g.h = Math.max(MIN_SIZE, Math.min(1, g.h));
  g.x = Math.max(0, Math.min(1 - g.w, g.x));
  g.y = Math.max(0, Math.min(1 - g.h, g.y));
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

interface EditorState {
  ready: boolean;
  layout: OverlayLayout;
  /** The named overlay being edited, '' for the unnamed one. */
  preset: string;
  selected: number | null;
  undo: string[];
  redo: string[];
  saving: boolean;
  /** Load the live overlay from the config (once). */
  init: (config: AppConfig) => void;
  /** Change the overlay. *coalesce*: changes with the same key in quick
   *  succession (a drag, arrow-key nudges) are one undo step. */
  change: (fn: (l: OverlayLayout) => void, coalesce?: string) => void;
  changeGauge: (idx: number, fn: (g: GaugeConfig) => void, coalesce?: string) => void;
  select: (idx: number | null) => void;
  addGauge: (type: string) => void;
  duplicate: (idx: number) => void;
  remove: (idx: number) => void;
  /** Draw order: later gauges are drawn over earlier ones. */
  reorder: (idx: number, to: number) => void;
  doUndo: () => void;
  doRedo: () => void;
  /** Edit another named overlay ('' : keep the current gauges, unnamed). */
  openPreset: (name: string, config: AppConfig | undefined) => void;
  saveAs: (name: string) => Promise<void>;
  rename: (name: string) => Promise<void>;
  deletePreset: () => Promise<void>;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let lastKey: { key: string | null; at: number } = { key: null, at: 0 };

/** Mirror a saved overlay into the cached config, so other views see it at once. */
function patchConfig(layout: OverlayLayout, preset: string, renamedFrom?: string) {
  queryClient.setQueryData<AppConfig>(keys.config, c => {
    if (!c) return c;
    const presets = { ...(c.presets || {}) };
    if (renamedFrom) {
      const entries = Object.entries(presets).map(([k, v]) => [k === renamedFrom ? preset : k, v] as const);
      return { ...c, presets: Object.fromEntries(entries), active_preset: preset, overlay: clone(layout) };
    }
    if (preset) presets[preset] = clone(layout);
    return { ...c, overlay: clone(layout), presets, active_preset: preset };
  });
}

export const useEditor = create<EditorState>()((set, get) => {
  const save = () => {
    if (saveTimer) clearTimeout(saveTimer);
    set({ saving: true });
    saveTimer = setTimeout(async () => {
      saveTimer = null;
      const { layout, preset } = get();
      const data = clone(layout);
      try {
        if (preset) await api.saveOverlayAs(preset, data);
        else await api.saveOverlay(data, '');
        patchConfig(data, preset);
      } catch (e) {
        console.error('Saving the overlay failed', e);
      } finally {
        if (!saveTimer) set({ saving: false });
      }
    }, SAVE_DELAY_MS);
  };

  /** Record the overlay as it was before a change, for undo. */
  const record = (before: string, coalesce?: string) => {
    const now = Date.now();
    const merge = !!coalesce && lastKey.key === coalesce && now - lastKey.at < 900;
    lastKey = { key: coalesce || null, at: now };
    if (merge) return { redo: [] as string[] };
    const undo = [...get().undo, before].slice(-HISTORY_MAX);
    return { undo, redo: [] as string[] };
  };

  // A history entry is the overlay and which named overlay it was.
  const snap = () => JSON.stringify({ l: get().layout, p: get().preset });
  const restore = (entry: string) => JSON.parse(entry) as { l: OverlayLayout; p: string };

  const apply = (next: OverlayLayout, coalesce?: string, extra: Partial<EditorState> = {}) => {
    if (JSON.stringify(next) === JSON.stringify(get().layout) && !Object.keys(extra).length) return;
    set({ layout: next, ...record(snap(), coalesce), ...extra });
    save();
  };

  return {
    ready: false,
    layout: { gauges: [] } as unknown as OverlayLayout,
    preset: '',
    selected: null,
    undo: [],
    redo: [],
    saving: false,

    init: config => {
      if (get().ready) return;
      const preset = config.active_preset && config.presets?.[config.active_preset] ? config.active_preset : '';
      const layout = layoutFor(config, '');
      layout.gauges = layout.gauges || [];
      layout.theme = layout.theme || 'Dark';
      set({ ready: true, layout, preset, selected: null, undo: [], redo: [] });
    },

    change: (fn, coalesce) => {
      const next = clone(get().layout);
      fn(next);
      apply(next, coalesce);
    },

    changeGauge: (idx, fn, coalesce) => {
      const next = clone(get().layout);
      const g = next.gauges[idx];
      if (!g) return;
      fn(g);
      apply(next, coalesce);
    },

    select: idx => set({ selected: idx }),

    addGauge: type => {
      const next = clone(get().layout);
      const g: GaugeConfig = {
        type, visible: true, ...newBox(type, next.gauges), ...typeDefaults(type),
        ...(gaugeTypeBucket(type) === 'single' && type !== 'G-Meter' ? { channel: type === 'Delta' ? 'delta_time' : 'speed' } : {}),
      };
      next.gauges.push(g);
      apply(next, undefined, { selected: next.gauges.length - 1 });
    },

    duplicate: idx => {
      const next = clone(get().layout);
      const src = next.gauges[idx];
      if (!src) return;
      const copy = clone(src);
      copy.x += 0.02;
      copy.y += 0.02;
      clampBox(copy);
      next.gauges.push(copy);
      apply(next, undefined, { selected: next.gauges.length - 1 });
    },

    remove: idx => {
      const next = clone(get().layout);
      if (!next.gauges[idx]) return;
      next.gauges.splice(idx, 1);
      const sel = get().selected;
      apply(next, undefined, { selected: sel === idx ? null : sel != null && sel > idx ? sel - 1 : sel });
    },

    reorder: (idx, to) => {
      const next = clone(get().layout);
      if (to < 0 || to >= next.gauges.length || idx === to) return;
      const [g] = next.gauges.splice(idx, 1);
      next.gauges.splice(to, 0, g);
      apply(next, undefined, { selected: to });
    },

    doUndo: () => {
      const { undo, redo, selected } = get();
      if (!undo.length) return;
      const prev = restore(undo[undo.length - 1]);
      lastKey = { key: null, at: 0 };
      set({
        layout: prev.l, preset: prev.p, undo: undo.slice(0, -1), redo: [...redo, snap()],
        selected: selected != null && selected < prev.l.gauges.length ? selected : null,
      });
      save();
    },

    doRedo: () => {
      const { undo, redo, selected } = get();
      if (!redo.length) return;
      const next = restore(redo[redo.length - 1]);
      lastKey = { key: null, at: 0 };
      set({
        layout: next.l, preset: next.p, redo: redo.slice(0, -1), undo: [...undo, snap()],
        selected: selected != null && selected < next.l.gauges.length ? selected : null,
      });
      save();
    },

    openPreset: (name, config) => {
      if (name === get().preset) return;
      if (!name) {
        // Keep the gauges; they stop being tied to the named overlay.
        set({ preset: '' });
        save();
        return;
      }
      const next = layoutFor(config, name);
      next.gauges = next.gauges || [];
      next.theme = next.theme || 'Dark';
      apply(next, undefined, { preset: name, selected: null });
    },

    saveAs: async name => {
      const data = clone(get().layout);
      await api.saveOverlayAs(name, data);
      set({ preset: name });
      patchConfig(data, name);
    },

    rename: async name => {
      const old = get().preset;
      if (!old || !name || name === old) return;
      await api.renamePreset(old, name);
      set({ preset: name });
      patchConfig(get().layout, name, old);
    },

    deletePreset: async () => {
      const name = get().preset;
      if (!name) return;
      await api.deletePreset(name);
      set({ preset: '' });
      queryClient.setQueryData<AppConfig>(keys.config, c => {
        if (!c) return c;
        const presets = { ...(c.presets || {}) };
        delete presets[name];
        return { ...c, presets, active_preset: '' };
      });
    },
  };
});
