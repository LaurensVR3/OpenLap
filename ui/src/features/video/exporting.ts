/**
 * Starting an export: what the queue holds, rendered with the overlay as it
 * is now and the export settings from Settings.
 */
import i18n from '@/app/i18n';
import { api } from '@/backend/api';
import { keys, queryClient } from '@/backend/queries';
import type { AppConfig, Library, OverlayLayout } from '@/backend/types';
import { buildExportParams } from '@/engine/export_params.js';
import { activity } from '@/stores/activity';
import { queueKey, useExportQueue, type QueueItem } from '@/stores/exportQueue';
import { layoutFor } from '@/features/telemetry/controller';
import { useEditor } from './editor';

/** Ask for an export folder when none is set; '' if the user cancelled. */
export async function ensureExportFolder(config: AppConfig | undefined): Promise<string> {
  if (config?.export_path) return config.export_path;
  const dir = await api.openFolderDialog(config?.video_path || '').catch(() => null);
  if (!dir) return '';
  await api.saveConfig({ export_path: dir });
  queryClient.setQueryData<AppConfig>(keys.config, c => (c ? { ...c, export_path: dir } : c));
  return dir;
}

/** Render *items* (default: the whole queue). Resolves false if nothing started. */
export async function startExport(items?: QueueItem[]): Promise<boolean> {
  const q = useExportQueue.getState();
  const todo = items || q.items;
  if (!todo.length || activity().items.export.running) return false;
  const config = queryClient.getQueryData<AppConfig>(keys.config) || (await api.getConfig());
  const exportPath = await ensureExportFolder(config);
  if (!exportPath) return false;
  // Offsets and videos as they are now, not as they were when queued.
  const lib = queryClient.getQueryData<Library>(keys.library);
  const fresh = todo.map(i => {
    const s = lib?.sessions.find(x => x.csv_path === i.csv_path);
    return s ? { ...i, video_paths: s.video_paths, sync_offset: s.sync_offset, track: s.track || i.track } : i;
  });
  const ed = useEditor.getState();
  const layout: OverlayLayout = ed.ready ? ed.layout : layoutFor(config, '');
  const params = buildExportParams({ items: fresh, cfg: { ...config, export_path: exportPath }, layout });
  q.setPending(todo.map(queueKey));
  activity().start('export', i18n.t('export.starting'));
  try {
    await api.startExport(params as unknown as Record<string, unknown>);
    return true;
  } catch (e) {
    q.setPending(null);
    activity().finish('export', false, String((e as Error)?.message || e));
    return false;
  }
}

export async function cancelExport() {
  activity().set('export', { message: i18n.t('export.cancelling') });
  await api.cancelExport().catch(() => {});
}
