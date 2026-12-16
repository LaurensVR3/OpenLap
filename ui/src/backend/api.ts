/**
 * Typed wrappers for every backend method the UI calls (the public methods
 * of webview_api.WebviewAPI). One line per method; names follow the
 * backend's, in camelCase.
 */
import { getTransport } from './transport';
import type {
  AboutInfo, AppConfig, ChannelInfo, ConfigPatch, Encoder, ExportItem, LapInfo, Library,
  OverlayLayout, SecondCamera, Session, SessionMeta, SessionSummary, TrackLines, UpdateInfo,
  VideoTimeline,
} from './types';

export function call<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
  return getTransport().call<T>(method, args);
}

export const api = {
  // Config and overlay layouts
  getConfig: () => call<AppConfig>('get_config'),
  saveConfig: (patch: ConfigPatch) => call<null>('save_config', patch),
  getOverlay: () => call<OverlayLayout>('get_overlay'),
  saveOverlay: (layout: OverlayLayout, activePreset?: string) =>
    call<null>('save_overlay', layout, ...(activePreset != null ? [activePreset] : [])),
  saveOverlayAs: (name: string, layout: OverlayLayout) => call<null>('save_overlay_as', name, layout),
  listPresets: () => call<string[]>('list_presets'),
  renamePreset: (oldName: string, newName: string) => call<null>('rename_preset', oldName, newName),
  deletePreset: (name: string) => call<null>('delete_preset', name),

  // Dialogs (the backend opens them, and registers what was picked)
  openFolderDialog: (startDir = '') => call<string | null>('open_folder_dialog', startDir),
  openFileDialog: (filters: string[], startDir = '') =>
    call<string | null>('open_file_dialog', filters, startDir),

  // The session library (2.0)
  getLibrary: () => call<Library>('get_library'),
  scanLibrary: () => call<Library>('scan_library'),
  getSessionSummary: (csv: string) => call<SessionSummary>('get_session_summary', csv),
  setSyncOffset: (csv: string, offset: number) => call<null>('set_sync_offset', csv, offset),
  setSessionBike: (csv: string, isBike: boolean) => call<null>('set_session_bike', csv, isBike),
  renameTrack: (csvPaths: string[], name: string) => call<{ updated: number }>('rename_track', csvPaths, name),
  setSecondaryFile: (csv: string, path: string) => call<null>('set_secondary_file', csv, path),
  setSecondaryOffset: (csv: string, offset: number) => call<null>('set_secondary_offset', csv, offset),
  linkVideo: (csv: string, video: string) => call<{ auto_sync: number }>('link_video', csv, video),
  unlinkVideo: (csv: string) => call<null>('unlink_video', csv),
  retryAutoSync: (csv: string) => call<{ queued: number }>('retry_auto_sync', csv),

  // Sessions
  scanSessions: (folder: string) => call<Session[]>('scan_sessions', folder),
  scanAllSessions: (paths: string[]) => call<Session[]>('scan_all_sessions', paths),
  saveSessionsCache: (sessions: Session[]) => call<null>('save_sessions_cache', sessions),
  getSessionMeta: (csv: string) => call<SessionMeta>('get_session_meta', csv),
  editSessionInfo: (csv: string, overrides: Record<string, string>) =>
    call<null>('edit_session_info', csv, overrides),
  setSessionNotes: (csv: string, text: string) => call<null>('set_session_notes', csv, text),
  bulkRenameTrack: (csvPaths: string[], newName: string) =>
    call<{ updated: number }>('bulk_rename_track', csvPaths, newName),
  getSessionsAtTrack: (csv: string) => call<unknown[]>('get_sessions_at_track', csv),
  getLapsForRefPicker: (csv: string) => call<unknown[]>('get_laps_for_ref_picker', csv),
  convertXrkSession: (csv: string) => call<{ ok: boolean; error?: string; csv_path?: string }>('convert_xrk_session', csv),

  // Video matching and sync
  assignVideo: (csv: string, video: string) => call<null>('assign_video', csv, video),
  unassignVideo: (csv: string) => call<null>('unassign_video', csv),
  clearOffset: (csv: string) => call<null>('clear_offset', csv),
  linkCameraFolder: (day: string, folder: string, daySessions: { csv_path: string; csv_start: string | null }[]) =>
    call<{ offset_seconds: number; matched_count: number; total_groups: number; total_sessions: number }>(
      'link_camera_folder', day, folder, daySessions),
  unlinkCameraFolder: (day: string, folder: string) => call<null>('unlink_camera_folder', day, folder),
  startAutoSync: (sessions: Pick<Session, 'csv_path'>[] | Session[]) => call<{ queued: number }>('start_auto_sync', sessions),
  cancelAutoSync: () => call<null>('cancel_auto_sync'),
  startChannelSync: (sessions: { csv_path: string }[]) => call<{ queued: number }>('start_channel_sync', sessions),
  cancelChannelSync: () => call<null>('cancel_channel_sync'),
  setSecondCamera: (csv: string, paths: string[]) => call<SecondCamera | Record<string, never>>('set_second_camera', csv, paths),
  setSecondCameraOffset: (csv: string, offset: number) => call<null>('set_second_camera_offset', csv, offset),

  // Laps and analysis
  getLaps: (csv: string) => call<LapInfo[]>('get_laps', csv),
  getSessionAnalysis: (csv: string) => call<Record<string, unknown>>('get_session_analysis', csv),
  loadLapHistory: (csv: string, lapIdx: number) => call<Record<string, unknown>[]>('load_lap_history', csv, lapIdx),
  getReferencePreview: (csv: string, lapIdx: number, mode: string, refCsv = '', refNum = 0) =>
    call<Record<string, unknown>>('get_reference_preview', csv, lapIdx, mode, refCsv, refNum),
  getVideoLayers: (csv: string, lapIdx: number, layout: OverlayLayout) =>
    call<unknown[]>('get_video_layers', csv, lapIdx, layout),
  listSessionChannels: (csv: string) => call<ChannelInfo[]>('list_session_channels', csv),
  getAvailableChannels: (csv: string) => call<ChannelInfo[]>('get_available_channels', csv),

  // Tracks
  getTrackLines: (csv: string) => call<TrackLines>('get_track_lines', csv),
  setTrackLine: (csv: string, kind: 'finish' | 'sector' | 'clear_sectors' | 'reset', lat = 0, lon = 0) =>
    call<TrackLines>('set_track_line', csv, kind, lat, lon),
  getTrackMapCandidates: (csv: string) => call<Record<string, unknown>>('get_track_map_candidates', csv),
  setTrackMapSelection: (trackKey: string, osmId: string) => call<null>('set_track_map_selection', trackKey, osmId),
  getTrackMapGeometry: (csv: string, lat?: number, lon?: number) =>
    call<Record<string, unknown>>('get_track_map_geometry', csv, lat, lon),
  getWeather: (lat: number, lon: number, isoDate: string) =>
    call<{ weather: string; wind: string }>('get_weather', lat, lon, isoDate),

  // Video files
  getVideoServerPort: () => call<number>('get_video_server_port'),
  getVideoFps: (path: string) => call<number>('get_video_fps', path),
  getVideoTimeline: (paths: string[]) => call<VideoTimeline>('get_video_timeline', paths),

  // Export
  startExport: (params: Record<string, unknown>) => call<null>('start_export', params),
  cancelExport: () => call<null>('cancel_export'),
  loadExportQueue: () => call<ExportItem[]>('load_export_queue'),
  saveExportQueue: (items: ExportItem[]) => call<null>('save_export_queue', items),
  checkEncoders: () => call<{ version: string; encoders: Encoder[] }>('check_encoders'),

  // RaceBox cloud and AIM
  raceboxLogin: () => call<{ ok: boolean; error?: string }>('racebox_login'),
  downloadRaceboxSessions: () => call<null>('download_racebox_sessions'),
  cancelRaceboxDownload: () => call<null>('cancel_racebox_download'),
  aimDllStatus: () => call<{ found: boolean; path: string; is_windows?: boolean }>('aim_dll_status'),
  downloadAimDll: () => call<null>('download_aim_dll'),

  // App
  getAboutInfo: () => call<AboutInfo>('get_about_info'),
  checkForUpdate: () => call<UpdateInfo>('check_for_update'),
  openUrl: (url: string) => call<null>('open_url', url),
  openFolder: (path: string) => call<boolean>('open_folder', path),
};

export type Api = typeof api;
