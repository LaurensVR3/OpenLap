/**
 * Shapes of what the backend returns (openlap.api.backend.BackendAPI and its
 * mixins). Kept to what the UI reads; fields the UI does not use are
 * allowed through as unknown.
 */

export type SyncSource = 'user' | 'auto' | 'camera' | null;

/** One telemetry session from a scan (api_sessions.scan_all_sessions). */
export interface Session {
  csv_path: string;
  source: string;
  csv_start: string | null;
  matched: boolean;
  needs_conversion: boolean;
  xrk_path: string | null;
  video_paths: string[];
  video_override: boolean;
  other_videos?: string[][];
  sync_offset: number | null;
  sync_source: SyncSource;
  sync_review?: boolean;
  auto_sync_failed: boolean;
  track: string;
  laps: string;
  best: number | null;
  is_bike?: boolean;
}

export interface SecondaryInfo {
  path: string;
  offset: number | null;
  source: 'user' | 'auto' | null;
  failed: boolean;
}

export interface SecondCamera {
  paths: string[];
  offset: number | null;
  source?: 'user' | 'auto';
}

/** One session of api_library.get_library: the scan entry and what the views show of it. */
export interface LibrarySession extends Omit<Session, 'track' | 'laps' | 'best'> {
  /** The name shown: the user's rename, else the file's own. */
  track: string;
  track_raw: string;
  lap_count: number | null;
  best: number | null;
  speed_unit: string;
  is_bike: boolean;
  secondary: SecondaryInfo | null;
  second_camera: SecondCamera | null;
  has_notes: boolean;
  other_videos: string[][];
}

export interface Library {
  sessions: LibrarySession[];
  folders: string[];
  video_folder: string;
  scanning: boolean;
  error?: 'no_folders';
}

/** api_library.get_session_summary: a full read of the file. */
export interface SessionSummary {
  ok: boolean;
  track?: string;
  track_raw?: string;
  start?: string | null;
  source?: string;
  lap_count?: number;
  timed_laps?: number;
  best?: number | null;
  best_lap_idx?: number | null;
  /** km/h */
  top_speed?: number;
  /** seconds */
  duration?: number;
  /** km */
  distance?: number;
  sample_rate?: number;
  channels?: number;
  is_bike?: boolean;
  speed_unit?: string;
  has_gps?: boolean;
}

/** api_laps.get_track_lines */
export interface TrackLine {
  lat: number;
  lon: number;
  heading_deg: number;
  [k: string]: unknown;
}

export interface TrackLines {
  outline: { lats: number[]; lons: number[] };
  finish: TrackLine | null;
  sectors: TrackLine[];
  user: boolean;
}

/** api_laps.list_session_channels / get_available_channels */
export interface ChannelInfo {
  key: string;
  label: string;
  unit: string;
  noisy?: boolean;
  [k: string]: unknown;
}

/** api_sessions.get_session_meta */
export interface SessionMeta {
  track: string;
  laps: string;
  best: string;
  best_secs: number | null;
  speed_unit: string;
  top_speed?: number | null;
  duration?: number | null;
}

/** api_laps.get_laps */
export interface LapInfo {
  lap_idx: number;
  lap_num: number;
  duration: number | null;
  is_best: boolean;
  elapsed_start: number;
  is_outlap: boolean;
  is_inlap: boolean;
}

export interface GaugeConfig {
  type: string;
  channel?: string;
  visible?: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  [key: string]: unknown;
}

export interface OverlayLayout {
  is_bike: boolean;
  theme: string;
  ref_mode: string;
  ref_lap_csv_path: string;
  ref_lap_num: number;
  gauges: GaugeConfig[];
}

export interface CameraFolderLink {
  day: string;
  folder: string;
  offset_seconds?: number;
  [key: string]: unknown;
}

/** app_config.AppConfig as get_config returns it. */
export interface AppConfig {
  racebox_path: string;
  aim_path: string;
  motec_path: string;
  gpx_path: string;
  vbox_path: string;
  unipro_path: string;
  telemetry_path: string;
  video_path: string;
  export_path: string;
  overlay: OverlayLayout;
  offsets: Record<string, number>;
  offset_sources: Record<string, string>;
  bike_overrides: Record<string, boolean>;
  presets: Record<string, OverlayLayout>;
  active_preset: string;
  session_info: Record<string, Record<string, string>>;
  session_notes: Record<string, string>;
  racebox_email: string;
  encoder: string;
  crf: number;
  speed_unit: string;
  output_height: number;
  output_fps: number;
  bitrate_kbps: number;
  auto_sync_failed: string[];
  auto_sync_enabled: boolean;
  check_updates: boolean;
  track_map_selections: Record<string, string>;
  linked_camera_folders: CameraFolderLink[];
  secondary_source: Record<string, string>;
  secondary_offsets: Record<string, number>;
  secondary_offset_sources: Record<string, string>;
  secondary_sync_failed: string[];
  second_camera: Record<string, { paths?: string[]; offset?: number; [k: string]: unknown }>;
  track_lines: unknown[];
  offset_review: string[];
  /** Added by get_config: every configured telemetry folder. */
  all_telemetry_paths: string[];
}

/** The subset of settings save_config accepts. */
export type ConfigPatch = Partial<
  Pick<
    AppConfig,
    | 'racebox_path' | 'aim_path' | 'motec_path' | 'gpx_path' | 'vbox_path' | 'unipro_path'
    | 'telemetry_path' | 'video_path' | 'export_path' | 'racebox_email' | 'encoder' | 'crf'
    | 'speed_unit' | 'output_height' | 'output_fps' | 'bitrate_kbps' | 'offsets'
    | 'offset_sources' | 'bike_overrides' | 'auto_sync_enabled' | 'check_updates'
    | 'secondary_source' | 'secondary_offsets' | 'secondary_offset_sources'
  >
>;

export interface Encoder {
  name: string;
  label: string;
  available: boolean;
}

export interface AboutInfo {
  version: string;
  python: string;
  config: string;
  [key: string]: unknown;
}

export interface UpdateInfo {
  newer?: boolean;
  latest?: string;
  url?: string;
}

export interface VideoClip {
  path: string;
  start: number;
  duration: number;
  fps: number;
  width: number;
  height: number;
}

export interface VideoTimeline {
  clips: VideoClip[];
  duration: number;
}

/** An item in the export queue (start_export params.items). */
export interface ExportItem {
  csv_path: string;
  lap_idx?: number;
  video_paths?: string[];
  sync_offset?: number | null;
  scope?: string;
  [key: string]: unknown;
}

/** Push events from the backend: `type` plus a payload. */
export type BackendEventType =
  | 'library_changed'
  | 'scan_status'
  | 'auto_sync_progress'
  | 'auto_sync_done'
  | 'channel_sync_progress'
  | 'channel_sync_done'
  | 'second_camera_sync'
  | 'export_log'
  | 'export_progress'
  | 'export_done'
  | 'racebox_log'
  | 'racebox_progress'
  | 'racebox_done'
  | 'aim_dll_progress'
  | 'aim_dll_done';
