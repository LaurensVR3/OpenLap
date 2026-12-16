/**
 * Library actions shared by every view: scanning (once at start, then on
 * request) and the background-activity tracking that follows the
 * backend's progress events.
 */
import { useEffect } from 'react';
import { toast } from 'sonner';
import i18n from '@/app/i18n';
import { activity } from '@/stores/activity';
import { api } from './api';
import { useBackendEvent } from './events';
import { keys, queryClient } from './queries';
import type { AppConfig, Library } from './types';
import { useExportQueue } from '@/stores/exportQueue';

let scanning: Promise<Library | null> | null = null;

/** Scan every configured folder; resolves with the new library (null on failure). */
export function scanLibrary(): Promise<Library | null> {
  if (scanning) return scanning;
  activity().start('scan', i18n.t('activity.scanning'));
  scanning = api
    .scanLibrary()
    .then(lib => {
      queryClient.setQueryData(keys.library, lib);
      queryClient.invalidateQueries({ queryKey: keys.config });
      activity().finish(
        'scan',
        !lib.error,
        lib.error === 'no_folders'
          ? i18n.t('activity.noFolders')
          : i18n.t('activity.scanDone', { count: lib.sessions.length }),
      );
      return lib;
    })
    .catch(e => {
      activity().finish('scan', false, i18n.t('activity.scanFailed', { error: String(e?.message || e) }));
      return null;
    })
    .finally(() => {
      scanning = null;
    });
  return scanning;
}

/** A session as people name it: "14:17 Karting de Fagnes". */
export function sessionLabel(csv: string): string {
  const lib = queryClient.getQueryData<Library>(keys.library);
  const s = lib?.sessions.find(x => x.csv_path === csv);
  if (!s) return csv.split(/[\\/]/).pop() || csv;
  const when = s.csv_start
    ? new Date(s.csv_start).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : '';
  return [when, s.track].filter(Boolean).join(' · ');
}

interface SyncProgress {
  status: 'processing' | 'checking' | 'done' | 'failed';
  csv_path: string;
  current?: number;
  total?: number;
  vid_t?: number;
  offset?: number;
  confidence?: number;
  channel?: string;
}

/** Mounted once (app shell): scan at start, follow background work. */
export function useLibraryLifecycle() {
  useEffect(() => {
    // Show the last scan at once, then look for anything new.
    const t = setTimeout(() => scanLibrary(), 300);
    return () => clearTimeout(t);
  }, []);

  useBackendEvent<{ message?: string }>('scan_status', e => {
    if (e.message) activity().set('scan', { message: e.message });
  });

  useBackendEvent<SyncProgress>('auto_sync_progress', e => {
    const a = activity();
    const where = e.current && e.total ? `${e.current}/${e.total}` : '';
    const label = sessionLabel(e.csv_path);
    if (e.status === 'processing') {
      if (!a.items.autoSync.running) a.start('autoSync');
      a.set('autoSync', {
        csv: e.csv_path,
        message: i18n.t('activity.autoSyncing', { where, label }),
        progress: e.current && e.total ? (e.current - 1) / e.total : null,
      });
    } else if (e.status === 'checking') {
      a.set('autoSync', {
        running: true,
        csv: e.csv_path,
        message: i18n.t('activity.autoSyncChecking', {
          where, label, secs: Math.round(e.vid_t ?? 0), conf: (e.confidence ?? 0).toFixed(1),
        }),
      });
    } else if (e.status === 'done') {
      a.log('autoSync', i18n.t('activity.autoSyncMatched', { label, conf: (e.confidence ?? 0).toFixed(1) }));
    } else if (e.status === 'failed') {
      a.log('autoSync', i18n.t('activity.autoSyncNoMatch', { label }));
    }
  });
  useBackendEvent<{ error?: string }>('auto_sync_done', e => {
    const a = activity();
    const log = a.items.autoSync.log;
    const matched = log.filter(l => l.startsWith('✓')).length;
    a.finish('autoSync', !e.error, e.error || i18n.t('activity.autoSyncDone', { matched, total: log.length }));
  });

  useBackendEvent<SyncProgress>('channel_sync_progress', e => {
    const a = activity();
    if (e.status === 'processing') {
      a.start('channelSync', i18n.t('activity.channelSyncing', { label: sessionLabel(e.csv_path) }));
      a.set('channelSync', { csv: e.csv_path });
    } else if (e.status === 'done') {
      a.log('channelSync', i18n.t('activity.channelSyncMatched', {
        channel: e.channel || '', offset: (e.offset ?? 0).toFixed(3), conf: (e.confidence ?? 0).toFixed(1),
      }));
    } else if (e.status === 'failed') {
      a.log('channelSync', i18n.t('activity.channelSyncNoMatch'));
    }
  });
  useBackendEvent<{ error?: string }>('channel_sync_done', e => {
    const a = activity();
    const last = a.items.channelSync.log.at(-1) || '';
    a.finish('channelSync', !e.error && last.startsWith('✓'), e.error || last || i18n.t('activity.channelSyncDone'));
  });

  useBackendEvent<{ message?: string }>('racebox_log', e => {
    const a = activity();
    if (!a.items.racebox.running) a.start('racebox');
    if (e.message) {
      a.log('racebox', e.message);
      a.set('racebox', { message: e.message });
    }
  });
  useBackendEvent<{ value?: number; message?: string }>('racebox_progress', e => {
    activity().set('racebox', {
      running: true,
      progress: e.value != null ? e.value / 100 : null,
      ...(e.message ? { message: e.message } : {}),
    });
  });
  useBackendEvent<{ ok: boolean; message?: string; n_downloaded?: number }>('racebox_done', e => {
    activity().finish('racebox', e.ok, e.message || '');
    if (e.ok) toast.success(e.message || i18n.t('activity.raceboxDone'));
    else toast.error(e.message || i18n.t('activity.raceboxFailed'));
    if (e.ok && (e.n_downloaded ?? 0) > 0) scanLibrary();
  });

  useBackendEvent<{ message?: string }>('export_log', e => {
    const a = activity();
    if (!a.items.export.running) a.set('export', { running: true });
    if (e.message) a.log('export', e.message);
  });
  useBackendEvent<{ value?: number; message?: string }>('export_progress', e => {
    activity().set('export', {
      running: true,
      progress: e.value != null ? e.value / 100 : null,
      ...(e.message ? { message: e.message } : {}),
    });
  });
  useBackendEvent<{ ok: boolean; message?: string }>('export_done', e => {
    activity().finish('export', e.ok, e.message || '');
    const dir = queryClient.getQueryData<AppConfig>(keys.config)?.export_path;
    const show = dir ? { action: { label: i18n.t('activity.showFiles'), onClick: () => { api.openFolder(dir); } } } : {};
    if (e.ok) toast.success(e.message || i18n.t('activity.exportDone'), show);
    else toast.error(e.message || i18n.t('activity.exportFailed'), show);
    // What was rendered leaves the queue; after a failure it all stays.
    const q = useExportQueue.getState();
    if (e.ok) q.dropPending(); else q.setPending(null);
    // The export stopped any auto-sync: let it carry on.
    const cfg = queryClient.getQueryData<AppConfig>(keys.config);
    const lib = queryClient.getQueryData<Library>(keys.library);
    const todo = (lib?.sessions || []).filter(s => s.matched && s.video_paths.length && s.sync_offset == null);
    // (After a moment: the export's thread is still finishing when this arrives.)
    if (cfg?.auto_sync_enabled && todo.length) setTimeout(() => { api.startAutoSync(todo as never).catch(() => {}); }, 1500);
  });

  useBackendEvent<{ value?: number; message?: string }>('aim_dll_progress', e => {
    activity().set('aimDll', { running: true, progress: (e.value ?? 0) / 100, message: e.message || '' });
  });
  useBackendEvent<{ ok: boolean; message?: string }>('aim_dll_done', e => {
    activity().finish('aimDll', e.ok, e.message || '');
    queryClient.invalidateQueries({ queryKey: keys.aimDll });
  });
}
