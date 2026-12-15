/**
 * api.js — Bridge between JavaScript and the Python webview_api.WebviewAPI class.
 *
 * All methods return Promises. Python push-events arrive as CustomEvents on window
 * with type 'openlap' and a detail: {type, ...} payload.
 *
 * In dev mode (no pywebview), calls fall through to _mock stubs so the page
 * can still render without crashing.
 */
const API = (() => {
  // ── Raw call ─────────────────────────────────────────────────────────────────
  async function call(method, ...args) {
    if (window.pywebview && window.pywebview.api) {
      return window.pywebview.api[method](...args);
    }
    // Dev-mode mock — returns empty/safe defaults
    console.warn(`[API mock] ${method}`, args);
    return _mock(method);
  }

  function _mock(method) {
    const mocks = {
      get_config:        () => ({ telemetry_path: '', video_path: '', export_path: '',
                                  racebox_path: '', aim_path: '', motec_path: '', gpx_path: '',
                                  offsets: {}, bike_overrides: {}, presets: {},
                                  active_preset: '', session_info: {},
                                  overlay: { is_bike: false, theme: 'Dark', gauges: [] } }),
      scan_sessions:     () => [],
      scan_all_sessions: () => [],
      get_laps:          () => [],
      load_lap_history:  () => [],
      save_config:       () => null,
      get_overlay:       () => ({ is_bike: false, theme: 'Dark', gauges: [] }),
      save_overlay:      () => null,
      save_overlay_as:   () => null,
      list_presets:      () => [],
      open_folder_dialog:() => null,
      open_file_dialog:  () => null,
      start_export:      () => null,
      cancel_export:     () => null,
      get_weather:       () => ({ weather: '—', wind: '—' }),
      edit_session_info:       () => null,
      bulk_rename_track:       () => ({ updated: 0 }),
      get_laps_for_ref_picker:    () => [],
      get_track_map_candidates:   () => ({ candidates: [], selected_osm_id: '', auto_osm_id: '', track_key: '' }),
      set_track_map_selection:    () => null,
      get_track_map_geometry:     () => ({ lats: [], lons: [], areas: [] }),
      racebox_login:     () => ({ ok: false, error: 'mock' }),
      check_encoders:    () => ({ version: 'mock', encoders: [
        { name: 'libx264', label: 'H.264 software', available: true },
      ]}),
      get_about_info:    () => ({ version: '0.0.0-mock', python: '3.x.x', config: '~/.openlap/config.json' }),
      get_session_meta:  () => ({ track: '', laps: '', best: '', best_secs: null }),
      get_video_server_port:    () => 0,
      get_video_fps:            () => 30,
      check_for_update:         () => ({}),
      open_url:                 () => null,
      set_second_camera:        () => ({}),
      set_second_camera_offset: () => null,
      get_video_layers:         () => [],
      load_export_queue:        () => [],
      save_export_queue:        () => null,
      rename_preset:            () => null,
      delete_preset:            () => null,
      get_track_lines:          () => ({ outline: { lats: [], lons: [] }, finish: null, sectors: [], user: false }),
      set_track_line:           () => ({ outline: { lats: [], lons: [] }, finish: null, sectors: [], user: false }),
      get_reference_preview:    () => ({ ok: false, desc: 'mock' }),
      save_sessions_cache:      () => null,
      convert_xrk_session:       () => ({ ok: false, error: 'mock' }),
      assign_video:              () => null,
      unassign_video:            () => null,
      clear_offset:              () => null,
      link_camera_folder:        () => ({ offset_seconds: 0, matched_count: 0, total_groups: 0, total_sessions: 0 }),
      unlink_camera_folder:      () => null,
      aim_dll_status:                () => ({ found: false, path: '' }),
      download_aim_dll:              () => null,
      download_racebox_sessions:     () => null,
      cancel_racebox_download:       () => null,
      racebox_playwright_status:     () => ({ playwright: false, chromium: false }),
      install_playwright_chromium:   () => null,
      start_auto_sync:               () => ({ queued: 0 }),
      cancel_auto_sync:              () => null,
    };
    const fn = mocks[method];
    return fn ? fn() : null;
  }

  // ── Event bus (Python → JS push events) ──────────────────────────────────────
  const _handlers = {};

  window.addEventListener('openlap', e => {
    const { type, ...payload } = e.detail || {};
    (_handlers[type] || []).forEach(cb => cb(payload));
    (_handlers['*'] || []).forEach(cb => cb({ type, ...payload }));
  });

  function on(type, cb) {
    if (!_handlers[type]) _handlers[type] = [];
    _handlers[type].push(cb);
    return () => { _handlers[type] = _handlers[type].filter(f => f !== cb); };
  }

  // ── Public API ────────────────────────────────────────────────────────────────
  return {
    on,

    getConfig:         ()              => call('get_config'),
    saveConfig:        (data)          => call('save_config', data),

    openFolderDialog:  (startDir)      => call('open_folder_dialog', startDir),
    openFileDialog:    (filters, startDir) => call('open_file_dialog', filters, startDir),

    scanSessions:      (folder)        => call('scan_sessions', folder),
    scanAllSessions:   (paths)         => call('scan_all_sessions', paths),
    getLaps:           (csvPath)       => call('get_laps', csvPath),
    getSessionAnalysis: (csvPath)      => call('get_session_analysis', csvPath),
    loadLapHistory:    (csvPath, lapIdx) => call('load_lap_history', csvPath, lapIdx),

    getOverlay:        ()              => call('get_overlay'),
    saveOverlay:       (data)          => call('save_overlay', data),
    saveOverlayAs:     (name, data)    => call('save_overlay_as', name, data),
    listPresets:       ()              => call('list_presets'),

    startExport:       (params)        => call('start_export', params),
    getVideoFps:       (path)          => call('get_video_fps', path),
    getVideoTimeline:  (paths)         => call('get_video_timeline', paths),
    checkForUpdate:    ()              => call('check_for_update'),
    openUrl:           (url)           => call('open_url', url),
    setSecondCamera:   (csv, paths)    => call('set_second_camera', csv, paths),
    setSecondCameraOffset: (csv, off)  => call('set_second_camera_offset', csv, off),
    getVideoLayers:    (csv, lapIdx, layout) => call('get_video_layers', csv, lapIdx, layout),
    loadExportQueue:   ()              => call('load_export_queue'),
    saveExportQueue:   (items)         => call('save_export_queue', items),
    renamePreset:      (oldName, newName) => call('rename_preset', oldName, newName),
    deletePreset:      (name)          => call('delete_preset', name),
    getTrackLines:     (csv)           => call('get_track_lines', csv),
    setTrackLine:      (csv, kind, lat, lon) => call('set_track_line', csv, kind, lat || 0, lon || 0),
    getReferencePreview: (csv, lapIdx, mode, refCsv, refNum) =>
                         call('get_reference_preview', csv, lapIdx, mode, refCsv || '', refNum || 0),
    cancelExport:      ()              => call('cancel_export'),

    getWeather:        (lat, lon, dt)  => call('get_weather', lat, lon, dt),
    editSessionInfo:      (path, overrides)    => call('edit_session_info', path, overrides),
    setSessionNotes:      (path, text)         => call('set_session_notes', path, text),
    bulkRenameTrack:      (oldName, newName)   => call('bulk_rename_track', oldName, newName),
    getLapsForRefPicker:  (csvPath)            => call('get_laps_for_ref_picker', csvPath),
    getSessionsAtTrack:   (csvPath)            => call('get_sessions_at_track', csvPath),
    getTrackMapCandidates: (csvPath)           => call('get_track_map_candidates', csvPath),
    setTrackMapSelection:  (trackKey, osmId)   => call('set_track_map_selection', trackKey, osmId),
    getTrackMapGeometry:   (csvPath, cLat, cLon) => call('get_track_map_geometry', csvPath, cLat, cLon),

    getSessionMeta:    (csvPath)       => call('get_session_meta', csvPath),
    getVideoServerPort:  ()             => call('get_video_server_port'),
    saveSessionsCache:   (sessions)     => call('save_sessions_cache', sessions),

    raceboxLogin:      (email, password) => call('racebox_login', email, password),
    checkEncoders:     ()              => call('check_encoders'),
    getAboutInfo:      ()              => call('get_about_info'),

    convertXrkSession:        (csvPath)            => call('convert_xrk_session', csvPath),
    assignVideo:              (csvPath, videoPath) => call('assign_video', csvPath, videoPath),
    unassignVideo:            (csvPath)            => call('unassign_video', csvPath),
    clearOffset:              (csvPath)            => call('clear_offset', csvPath),
    linkCameraFolder:   (day, folder, daySessions) => call('link_camera_folder', day, folder, daySessions),
    unlinkCameraFolder:       (day, folder)        => call('unlink_camera_folder', day, folder),
    aimDllStatus:               ()                   => call('aim_dll_status'),
    downloadAimDll:             ()                   => call('download_aim_dll'),
    downloadRaceboxSessions:    ()                   => call('download_racebox_sessions'),
    cancelRaceboxDownload:      ()                   => call('cancel_racebox_download'),
    raceboxPlaywrightStatus:    ()                   => call('racebox_playwright_status'),
    installPlaywrightChromium:  ()                   => call('install_playwright_chromium'),

    startAutoSync:              (sessions)           => call('start_auto_sync', sessions),
    cancelAutoSync:             ()                   => call('cancel_auto_sync'),

    startChannelSync:           (sessions)           => call('start_channel_sync', sessions),
    cancelChannelSync:          ()                   => call('cancel_channel_sync'),

    listSessionChannels:        (csvPath)            => call('list_session_channels', csvPath),
    getAvailableChannels:       (csvPath)            => call('get_available_channels', csvPath),

    confirmClearQueue:          ()                   => call('confirm_clear_queue'),
  };
})();
