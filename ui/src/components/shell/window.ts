/** The app window's own controls (frameless window: our title bar draws them). */
import { isTauri } from '@/backend/transport';

export const platform: 'mac' | 'windows' | 'linux' = /Mac/.test(navigator.userAgent)
  ? 'mac'
  : /Windows/.test(navigator.userAgent)
    ? 'windows'
    : 'linux';

/** Window buttons are ours on Windows and Linux; macOS keeps its traffic lights. */
export const drawsWindowControls = () => isTauri() && platform !== 'mac';

async function win() {
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  return getCurrentWindow();
}

export const windowControls = {
  minimize: async () => (await win()).minimize(),
  toggleMaximize: async () => (await win()).toggleMaximize(),
  close: async () => (await win()).close(),
  setFullscreen: async (on: boolean) => {
    if (isTauri()) return (await win()).setFullscreen(on);
    if (on) return document.documentElement.requestFullscreen?.();
    return document.exitFullscreen?.();
  },
};
