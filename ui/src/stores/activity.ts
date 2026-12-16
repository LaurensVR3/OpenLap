/**
 * What the backend is busy with in the background (scanning, auto-sync,
 * a second file's sync, a RaceBox download, an export), from its events,
 * so any view can show it and the title bar can summarise it.
 */
import { create } from 'zustand';

export type ActivityKind = 'scan' | 'autoSync' | 'channelSync' | 'racebox' | 'export' | 'aimDll';

export interface Activity {
  running: boolean;
  /** Short status line (backend wording for logs, ours for states). */
  message: string;
  /** 0–1 when known. */
  progress: number | null;
  /** The session it is working on, where there is one. */
  csv?: string | null;
  /** How the last run ended. */
  result?: { ok: boolean; message: string } | null;
  /** Recent log lines (export, RaceBox). */
  log: string[];
}

const idle = (): Activity => ({ running: false, message: '', progress: null, csv: null, result: null, log: [] });

interface ActivityState {
  items: Record<ActivityKind, Activity>;
  set: (kind: ActivityKind, patch: Partial<Activity>) => void;
  start: (kind: ActivityKind, message?: string) => void;
  finish: (kind: ActivityKind, ok: boolean, message: string) => void;
  log: (kind: ActivityKind, line: string) => void;
}

const LOG_LINES = 200;

export const useActivity = create<ActivityState>()(set => ({
  items: {
    scan: idle(), autoSync: idle(), channelSync: idle(), racebox: idle(), export: idle(), aimDll: idle(),
  },
  set: (kind, patch) => set(s => ({ items: { ...s.items, [kind]: { ...s.items[kind], ...patch } } })),
  start: (kind, message = '') =>
    set(s => ({ items: { ...s.items, [kind]: { ...idle(), running: true, message } } })),
  finish: (kind, ok, message) =>
    set(s => ({
      items: {
        ...s.items,
        [kind]: { ...s.items[kind], running: false, progress: null, csv: null, result: { ok, message }, message },
      },
    })),
  log: (kind, line) =>
    set(s => {
      const a = s.items[kind];
      const log = [...a.log, line];
      return { items: { ...s.items, [kind]: { ...a, log: log.slice(-LOG_LINES) } } };
    }),
}));

export const activity = () => useActivity.getState();
