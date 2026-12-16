"""
webview_api.py — Python API exposed to JavaScript via window.pywebview.api.

All public methods are called by JS with await window.pywebview.api.method(args).
Return values must be JSON-serialisable.
Push-events (export progress, scan updates) go through the host (host.py):
the Tauri app in OpenLap 2.0, pywebview for the legacy UI.
"""
from __future__ import annotations

import json
import os
import threading
from dataclasses import asdict
from typing import Optional

from app_config import AppConfig, overlay_from_dict

from api_common import (
    _ThreadingHTTPServer, _VideoFileHandler, _is_known_video_path, _norm_video_path,
    _positive_float, _positive_int, _register_known_video_path,
)
from api_sessions import SessionsMixin
from api_laps import LapsMixin
from api_sync import SyncMixin
from api_racebox import RaceBoxMixin
from api_system import SystemMixin
from api_library import LibraryMixin

import logging
logger = logging.getLogger(__name__)


class WebviewAPI(SessionsMixin, LapsMixin, SyncMixin, RaceBoxMixin, SystemMixin, LibraryMixin):
    """
    One instance of this class is created in main.py and passed to
    webview.create_window(js_api=api).  Every public method becomes
    callable from JavaScript as: await window.pywebview.api.<method>(...)
    """

    def __init__(self):
        self._config: AppConfig = AppConfig.load()
        self._window = None            # the pywebview window (legacy UI only)
        self._export_cancel    = threading.Event()
        self._export_thread:   Optional[threading.Thread] = None
        self._rb_cancel        = threading.Event()
        self._rb_thread:       Optional[threading.Thread] = None
        self._auto_sync_cancel = threading.Event()
        self._auto_sync_thread: Optional[threading.Thread] = None
        self._channel_sync_cancel  = threading.Event()
        self._channel_sync_thread: Optional[threading.Thread] = None
        self._thread_lock      = threading.Lock()
        self._file_meta_cache: Optional[dict] = None
        # RLock (not Lock): get_session_meta wraps fetch+mutate+save of the
        # meta cache in a single `with self._meta_cache_lock:` block, and that
        # block calls _get_file_meta_cache()/_save_file_meta_cache(), which
        # each acquire this same lock again — a plain Lock would deadlock.
        self._meta_cache_lock  = threading.RLock()
        self._config_lock      = threading.Lock()
        self._video_port_lock  = threading.Lock()
        from session_loader import SessionCache
        self._session_cache    = SessionCache()
        from best_lap_index import BestLapIndex
        self._best_laps        = BestLapIndex()

    # ── Called by main.py once the pywebview window is ready (legacy UI) ──────
    def set_window(self, window) -> None:
        from host import PywebviewHost, set_host
        self._window = window
        set_host(PywebviewHost(window))

    # ── Per-file metadata cache (video ffprobe, CSV sniff, session meta) ──────
    def _get_file_meta_cache(self) -> dict:
        with self._meta_cache_lock:
            if self._file_meta_cache is None:
                from app_config import load_file_meta_cache
                self._file_meta_cache = load_file_meta_cache()
            return self._file_meta_cache

    def _save_file_meta_cache(self) -> None:
        with self._meta_cache_lock:
            if self._file_meta_cache is not None:
                from app_config import save_file_meta_cache
                save_file_meta_cache(self._file_meta_cache)

    def _push(self, event_type: str, **payload) -> None:
        """Push an event to the UI (a CustomEvent 'openlap' with detail
        {type, ...payload}), through whatever hosts this backend."""
        from host import get_host
        get_host().emit({'type': event_type, **payload})

    # ── Video file server ─────────────────────────────────────────────────────
    def get_video_server_port(self) -> int:
        """Return the localhost port of the video file server, starting it if needed."""
        # Guard the lazy-init check+create with a lock — without it two
        # near-simultaneous callers can both observe "no server yet" and each
        # spin up their own HTTPServer, leaking one forever.
        with self._video_port_lock:
            if hasattr(self, '_video_port'):
                return self._video_port
            try:
                server = _ThreadingHTTPServer(('127.0.0.1', 0), _VideoFileHandler)
                self._video_port = server.server_address[1]
                t = threading.Thread(target=server.serve_forever, daemon=True)
                t.start()
                logger.info('Video file server started on port %d', self._video_port)
            except Exception:
                logger.exception('Failed to start video file server')
                self._video_port = 0
            return self._video_port

    def get_video_fps(self, path: str) -> float:
        """Frame rate of a video file (ffprobe), for frame-accurate stepping
        in the Data tab — an HTML video element has no frame rate, and a
        30 fps guess stepped two frames at a time on 60 fps footage and never
        landed on a frame at 25/50 fps. 0.0 if it cannot be read."""
        cache = self.__dict__.setdefault('_fps_cache', {})
        if path not in cache:
            try:
                from video_renderer import probe_video
                cache[path] = float(probe_video(path).fps)
            except Exception:
                logger.debug('get_video_fps failed for %s', path, exc_info=True)
                return 0.0
        return cache[path]

    def get_video_timeline(self, paths: list) -> dict:
        """One recording's clips laid end to end, as the export reads them:
        {clips: [{path, start, duration, fps, width, height}], duration}.
        A player shows clip i from video time *start*, so a lap in a later
        chapter plays its own footage (sync offsets count from the first
        clip's start). Only videos the app already knows (scanned, assigned
        or picked) are probed. The timeline stops at a clip that is unknown
        or unreadable: every later clip's start would be wrong without it."""
        from video_renderer import probe_video
        cache = self.__dict__.setdefault('_timeline_cache', {})
        clips, t = [], 0.0
        for p in paths or []:
            if not isinstance(p, str) or not _is_known_video_path(p):
                logger.warning('get_video_timeline: not a known video: %s', p)
                break
            try:
                st = os.stat(p)
                key = (_norm_video_path(p), st.st_size, st.st_mtime)
                if key not in cache:
                    info = probe_video(p)
                    cache[key] = {'duration': float(info.duration), 'fps': float(info.fps),
                                  'width': info.width, 'height': info.height}
            except Exception:
                logger.warning('get_video_timeline: cannot read %s', p, exc_info=True)
                break
            c = cache[key]
            clips.append({'path': p, 'start': round(t, 6), **c})
            t += c['duration']
        return {'clips': clips, 'duration': round(t, 6)}

    # ── Config ────────────────────────────────────────────────────────────────
    def get_config(self) -> dict:
        cfg = asdict(self._config)
        # Inject the helper method result as a plain list
        cfg['all_telemetry_paths'] = self._config.all_telemetry_paths()
        # Presets are stored as raw JSON and only routed through
        # app_config.overlay_from_dict()'s migration when actually activated
        # (see AppConfig._from_dict) — migrate them here too so the editor's
        # live "switch preset" path (which reads straight from this dict,
        # not through overlay_from_dict()) never sees a stale gauge schema.
        from app_config import migrate_gauges
        for preset in cfg.get('presets', {}).values():
            if 'gauges' in preset:
                preset['gauges'] = migrate_gauges(preset['gauges'])
        # Image/Logo gauges preview through the local file server, which only
        # serves known paths: register every image a layout refers to.
        for layout in [cfg.get('overlay') or {}] + list(cfg.get('presets', {}).values()):
            for g in layout.get('gauges', []) or []:
                if g.get('image_path'):
                    _register_known_video_path(g['image_path'])
        return cfg

    def save_config(self, data: dict) -> None:
        with self._config_lock:
            # Update string fields
            simple_fields = [
                'racebox_path', 'aim_path', 'motec_path', 'gpx_path', 'vbox_path',
                'unipro_path', 'telemetry_path', 'video_path', 'export_path', 'racebox_email',
            ]
            for f in simple_fields:
                if f in data:
                    setattr(self._config, f, data[f])
            if 'encoder' in data:
                self._config.encoder = str(data['encoder'])
            if 'crf' in data:
                self._config.crf = int(data['crf'])
            if 'speed_unit' in data:
                self._config.speed_unit = str(data['speed_unit'])
            if 'output_height' in data:
                self._config.output_height = _positive_int(data['output_height']) or 0
            if 'output_fps' in data:
                self._config.output_fps = _positive_float(data['output_fps']) or 0.0
            if 'bitrate_kbps' in data:
                self._config.bitrate_kbps = _positive_int(data['bitrate_kbps']) or 0
            # Merge dict fields (JS may send partial updates)
            if 'offsets' in data and isinstance(data['offsets'], dict):
                self._config.offsets.update(data['offsets'])
            if 'offset_sources' in data and isinstance(data['offset_sources'], dict):
                self._config.offset_sources.update(data['offset_sources'])
                # Re-confirming a session's offset by hand settles its review.
                for csv, src in data['offset_sources'].items():
                    if src == 'user' and csv in self._config.offset_review:
                        self._config.offset_review.remove(csv)
            if 'bike_overrides' in data and isinstance(data['bike_overrides'], dict):
                self._config.bike_overrides.update(data['bike_overrides'])
            if 'auto_sync_enabled' in data:
                self._config.auto_sync_enabled = bool(data['auto_sync_enabled'])
            if 'check_updates' in data:
                self._config.check_updates = bool(data['check_updates'])
            if 'secondary_source' in data and isinstance(data['secondary_source'], dict):
                self._config.secondary_source.update(data['secondary_source'])
            if 'secondary_offsets' in data and isinstance(data['secondary_offsets'], dict):
                self._config.secondary_offsets.update(data['secondary_offsets'])
            if 'secondary_offset_sources' in data and isinstance(data['secondary_offset_sources'], dict):
                self._config.secondary_offset_sources.update(data['secondary_offset_sources'])
            self._config.save()

    # ── Overlay ───────────────────────────────────────────────────────────────
    def get_overlay(self) -> dict:
        overlay = asdict(self._config.overlay)
        for g in overlay.get('gauges', []):
            if g.get('image_path'):
                _register_known_video_path(g['image_path'])
        return overlay

    def save_overlay(self, data: dict, active_preset: Optional[str] = None) -> None:
        """Save the live overlay. *active_preset* '' unties it from its named
        overlay (the 2.0 editor's unnamed overlay); None leaves that as is."""
        with self._config_lock:
            self._config.overlay = overlay_from_dict(data)
            if active_preset is not None and (active_preset == '' or active_preset in self._config.presets):
                self._config.active_preset = active_preset
            self._config.save()

    def save_overlay_as(self, name: str, data: dict) -> None:
        with self._config_lock:
            self._config.presets[name] = data
            self._config.overlay = overlay_from_dict(data)
            self._config.active_preset = name
            self._config.save()

    def load_export_queue(self) -> list:
        """The export queue as it was when the app last closed."""
        import json
        from app_config import CONFIG_FILE
        try:
            with open(CONFIG_FILE.parent / 'export_queue.json', encoding='utf-8') as f:
                items = json.load(f)
            return items if isinstance(items, list) else []
        except Exception:
            return []

    def save_export_queue(self, items: list) -> None:
        from app_config import CONFIG_FILE
        from utils import write_json_atomic
        try:
            write_json_atomic(CONFIG_FILE.parent / 'export_queue.json', list(items or []))
        except Exception:
            logger.exception('Could not save the export queue')

    def list_presets(self) -> list:
        return list(self._config.presets.keys())

    def rename_preset(self, old: str, new: str) -> None:
        new = (new or '').strip()
        with self._config_lock:
            if not new or old not in self._config.presets or new in self._config.presets:
                return
            self._config.presets = {(new if k == old else k): v for k, v in self._config.presets.items()}
            if self._config.active_preset == old:
                self._config.active_preset = new
            self._config.save()

    def delete_preset(self, name: str) -> None:
        """Remove a preset. The live layout is kept: it just stops being tied
        to a preset, so the next launch reopens it instead of a deleted one."""
        with self._config_lock:
            if self._config.presets.pop(name, None) is None:
                return
            if self._config.active_preset == name:
                self._config.active_preset = ''
            self._config.save()

    # ── Export ────────────────────────────────────────────────────────────────
    def start_export(self, params: dict) -> None:
        # Stop any running auto-sync before beginning export
        self._auto_sync_cancel.set()
        with self._thread_lock:
            if self._export_thread and self._export_thread.is_alive():
                return
            self._export_cancel.clear()
            self._export_thread = threading.Thread(
                target=self._run_export_bg,
                args=(params,),
                daemon=True,
            )
            self._export_thread.start()

    def cancel_export(self) -> None:
        self._export_cancel.set()

    # ── Internal helpers ──────────────────────────────────────────────────────
    @staticmethod
    def _load_one_session(csv_path: str):
        """Load a single telemetry file, auto-detecting its format. Does not
        apply any secondary-source merge — use _load_session() for that."""
        from session_loader import load_file
        return load_file(csv_path)

    def _session_sig(self, csv_path: str) -> str:
        """Everything a session's laps depend on, for the best-lap index:
        the file, an attached secondary file and its offset, and the user's
        start/finish and sector lines (the SessionCache key, as a string)."""
        from session_loader import _stat_key
        sec = self._config.secondary_source.get(csv_path)
        st = _stat_key(csv_path)
        return json.dumps([st[1:] if st else None, _stat_key(sec) if sec else None,
                           float(self._config.secondary_offsets.get(csv_path, 0.0) or 0.0),
                           self._config.track_lines or []], sort_keys=True, default=str)

    def _best_of(self, csv_path: str):
        """A session's fastest lap time, from the best-lap index (loading
        the session only when it changed since it was last indexed)."""
        return self._best_laps.best_of(csv_path, self._session_sig(csv_path), self._load_session)

    def _load_session(self, csv_path: str):
        """Load a telemetry file, transparently merging in a secondary source
        if one has been assigned to it (see session_merge.merge_sessions).
        Every UI endpoint (get_session_meta, get_laps, load_lap_history,
        channels, track map) goes through this. Export loads the same way via
        session_loader.load_merged, uncached because it mutates sessions.

        Cached: the returned Session is shared, so callers must not mutate it.
        """
        return self._session_cache.get(
            csv_path,
            self._config.secondary_source.get(csv_path),
            self._config.secondary_offsets.get(csv_path, 0.0),
            loader=lambda p: self._load_one_session(p),
            track_lines=self._config.track_lines,
        )

    def confirm_clear_queue(self) -> bool:
        from host import get_host
        return get_host().confirm('Clear queue', 'Remove all laps from the export queue?')
