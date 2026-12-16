/**
 * Applies the theme preference to <html> and follows the system theme when
 * the preference is "system". Canvas drawing reads colours with token().
 */
import { useEffect, useSyncExternalStore } from 'react';
import { usePrefs, type ThemePref } from '@/stores/prefs';

const media = () => window.matchMedia('(prefers-color-scheme: dark)');

export function resolveTheme(pref: ThemePref): 'light' | 'dark' {
  if (pref === 'system') return media().matches ? 'dark' : 'light';
  return pref;
}

function subscribeSystem(cb: () => void) {
  const m = media();
  m.addEventListener('change', cb);
  return () => m.removeEventListener('change', cb);
}

/** The theme in effect ('light' | 'dark'), re-rendering when it changes. */
export function useResolvedTheme(): 'light' | 'dark' {
  const pref = usePrefs(s => s.theme);
  const systemDark = useSyncExternalStore(subscribeSystem, () => media().matches, () => true);
  return pref === 'system' ? (systemDark ? 'dark' : 'light') : pref;
}

/** Keeps <html class="dark"> in step with the preference. */
export function useApplyTheme() {
  const theme = useResolvedTheme();
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    root.style.colorScheme = theme;
    window.dispatchEvent(new CustomEvent('openlap-theme', { detail: theme }));
  }, [theme]);
  return theme;
}

/** A design token's current value, e.g. token('--chart-1'), for canvas drawing. */
export function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Run cb whenever the theme changes (canvas views redraw with new colours). */
export function onThemeChange(cb: () => void): () => void {
  const h = () => cb();
  window.addEventListener('openlap-theme', h);
  return () => window.removeEventListener('openlap-theme', h);
}
