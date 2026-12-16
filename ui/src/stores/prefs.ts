/**
 * UI preferences that belong to this computer's app, not to the data:
 * theme, language, panel sizes. Persisted in the webview's storage; the
 * theme is also read by an inline script in index.html before first paint.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type ThemePref = 'system' | 'light' | 'dark';

export const PREFS_KEY = 'openlap.prefs';

interface PrefsState {
  theme: ThemePref;
  language: string;
  /** Free-form per-view preferences (panel sizes, chosen tabs, ...). */
  view: Record<string, unknown>;
  setTheme: (t: ThemePref) => void;
  setLanguage: (l: string) => void;
  setView: (key: string, value: unknown) => void;
}

export const usePrefs = create<PrefsState>()(
  persist(
    set => ({
      theme: 'system',
      language: 'en',
      view: {},
      setTheme: theme => set({ theme }),
      setLanguage: language => set({ language }),
      setView: (key, value) => set(s => ({ view: { ...s.view, [key]: value } })),
    }),
    { name: PREFS_KEY, version: 1 },
  ),
);

/** A per-view preference with a default, e.g. useViewPref('telemetry.tab', 'laps'). */
export function useViewPref<T>(key: string, fallback: T): [T, (v: T) => void] {
  const value = usePrefs(s => (key in s.view ? (s.view[key] as T) : fallback));
  const setView = usePrefs(s => s.setView);
  return [value, (v: T) => setView(key, v)];
}
