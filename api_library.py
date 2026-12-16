"""
api_library.py — The session library as OpenLap 2.0's Data page shows it,
and the per-session settings it edits.

The 0.x Data page assembled this itself: the scan result, then one
get_session_meta call per session, then the config's offsets, overrides and
secondary files mixed in by hand. get_library() returns it in one piece, so
every view (the session list, the detail panel, the Telemetry and Video
pages' session pickers, the command palette) reads the same thing.

Part of the API the UI calls (webview_api.WebviewAPI mixes it in).
"""
from __future__ import annotations

import concurrent.futures
import logging
import os
import threading
from typing import Optional

logger = logging.getLogger(__name__)

_META_WORKERS = 6


class LibraryMixin:
    # ── Reading ───────────────────────────────────────────────────────────────
    def get_library(self) -> dict:
        """Every session of the last scan, with what the views show of it:
        {sessions: [...], folders, video_folder, scanning}. Each session is
        scan_sessions()'s entry plus:

          track_raw   the track name the file gives ('' if none)
          track       the name shown: the user's rename, else track_raw
          lap_count   laps as the file header (or a full read) reports them
          best        fastest lap in seconds, or None
          speed_unit  the unit the file was recorded in
          is_bike     the user's car/bike choice for it
          secondary   {path, offset, source, failed} of an attached second
                      telemetry file, or None
          second_camera {paths, offset, source} or None
          has_notes   whether the driver wrote notes for it
        """
        sessions = self._cached_sessions()
        self._enrich_sessions(sessions)
        return {
            'sessions': sessions,
            'folders': self._config.all_telemetry_paths(),
            'video_folder': self._config.video_path,
            'scanning': self._scan_running(),
        }

    def scan_library(self) -> dict:
        """Scan every configured folder (telemetry and video), save the
        result for the next start, start auto-sync if it is on, and return
        get_library(). A scan already under way is waited for instead of
        started twice. Progress goes out as scan_status events; the end as
        library_changed."""
        lock = self.__dict__.setdefault('_scan_lock', threading.Lock())
        if not lock.acquire(blocking=False):
            with lock:                         # someone else is scanning: wait for it
                pass
            return self.get_library()
        try:
            self._scan_flag = True
            paths = self._config.all_telemetry_paths()
            if not paths:
                result = self.get_library()
                result['error'] = 'no_folders'
                return result
            self._push('scan_status', message='Scanning…', phase='scan')
            sessions = self.scan_all_sessions(paths)
            self._push('scan_status', message='Reading sessions…', phase='meta')
            self._enrich_sessions(sessions)
            # The cache keeps the file's own track name: renames live in the
            # config and are applied when it is read.
            for s in sessions:
                s['track'] = s.get('track_raw') or ''
            self.save_sessions_cache(sessions)
        finally:
            self._scan_flag = False
            lock.release()
        if self._config.auto_sync_enabled:
            self.start_auto_sync([s for s in sessions if s.get('matched') and s.get('video_paths')])
        self._push('library_changed', reason='scan')
        return self.get_library()

    def _scan_running(self) -> bool:
        return bool(getattr(self, '_scan_flag', False))

    def get_session_summary(self, csv_path: str) -> dict:
        """What the session's detail panel shows, from a full read of the
        file: {track, track_raw, start, source, lap_count, timed_laps, best,
        best_lap_idx, top_speed (km/h), duration (s), distance (km),
        sample_rate (Hz), channels, is_bike, speed_unit, has_gps}."""
        try:
            s = self._load_session(csv_path)
        except Exception:
            logger.exception('get_session_summary failed for %s', csv_path)
            s = None
        if not s:
            return {'ok': False}
        pts = s.all_points
        timed = s.timed_laps
        fastest = s.fastest_lap
        duration = (pts[-1].elapsed - pts[0].elapsed) if len(pts) > 1 else 0.0
        distance = 0.0
        if len(pts) > 1:
            from delta_time import _haversine_m as haversine_m
            prev = None
            for p in pts:
                if p.lat and p.lon:
                    if prev is not None:
                        d = haversine_m(prev.lat, prev.lon, p.lat, p.lon)
                        if d < 500:                     # a GPS jump, not driving
                            distance += d
                    prev = p
        rate = 0.0
        if len(pts) > 10 and duration > 0:
            rate = (len(pts) - 1) / duration
        import channel_discovery
        try:
            channels = channel_discovery.list_channels(s)
        except Exception:
            channels = []
        override = self._track_override(csv_path)
        try:   # the list's best lap is this one from now on (get_library)
            self._best_laps.put(csv_path, self._session_sig(csv_path),
                                float(fastest.duration) if fastest else None,
                                fastest.lap_num if fastest else None)
            self._best_laps.save()
        except Exception:
            logger.debug('best-lap index update failed', exc_info=True)
        return {
            'ok': True,
            'track': override or s.track or '',
            'track_raw': s.track or '',
            'start': s.start_time.isoformat() if s.start_time else None,
            'source': s.source,
            'lap_count': len(s.laps),
            'timed_laps': len(timed),
            'best': fastest.duration if fastest else None,
            'best_lap_idx': s.laps.index(fastest) if fastest else None,
            'top_speed': max((p.speed for p in pts), default=0.0),
            'duration': duration,
            'distance': distance / 1000.0,
            'sample_rate': round(rate, 1),
            'channels': len(channels),
            'is_bike': self._is_bike(csv_path, s),
            'speed_unit': getattr(s, 'source_speed_unit', 'kmh'),
            'has_gps': any(p.lat for p in pts[:: max(1, len(pts) // 50)]),
        }

    # ── Editing ───────────────────────────────────────────────────────────────
    def set_sync_offset(self, csv_path: str, offset: float) -> None:
        """The user's video sync offset for a session (video time at the
        session's start): replaces an automatic one and settles a review."""
        offset = float(offset)
        with self._config_lock:
            self._config.offsets[csv_path] = offset
            self._config.offset_sources[csv_path] = 'user'
            while csv_path in self._config.offset_review:
                self._config.offset_review.remove(csv_path)
            while csv_path in self._config.auto_sync_failed:
                self._config.auto_sync_failed.remove(csv_path)
            self._config.save()

    def set_session_bike(self, csv_path: str, is_bike: bool) -> None:
        with self._config_lock:
            self._config.bike_overrides[csv_path] = bool(is_bike)
            self._config.save()

    def rename_track(self, csv_paths: list, name: str) -> dict:
        """Show *name* as the track of every session in *csv_paths*; an
        empty name goes back to the name the file gives."""
        name = (name or '').strip()
        n = 0
        with self._config_lock:
            for p in csv_paths or []:
                if not p:
                    continue
                for key in {p, os.path.abspath(p)}:
                    info = dict(self._config.session_info.get(key) or {})
                    if name:
                        info['info_track'] = name
                    else:
                        info.pop('info_track', None)
                    if info:
                        self._config.session_info[key] = info
                    else:
                        self._config.session_info.pop(key, None)
                n += 1
            if n:
                self._config.save()
        return {'updated': n}

    def set_secondary_file(self, csv_path: str, path: str = '') -> None:
        """Attach a second telemetry file to a session (merged into it for
        every view and the export), or detach it with an empty *path*."""
        with self._config_lock:
            for d in (self._config.secondary_offsets, self._config.secondary_offset_sources):
                d.pop(csv_path, None)
            while csv_path in self._config.secondary_sync_failed:
                self._config.secondary_sync_failed.remove(csv_path)
            if path:
                self._config.secondary_source[csv_path] = os.path.abspath(path)
            else:
                self._config.secondary_source.pop(csv_path, None)
            self._config.save()
        self._session_cache.clear()

    def set_secondary_offset(self, csv_path: str, offset: float) -> None:
        with self._config_lock:
            self._config.secondary_offsets[csv_path] = float(offset)
            self._config.secondary_offset_sources[csv_path] = 'user'
            while csv_path in self._config.secondary_sync_failed:
                self._config.secondary_sync_failed.remove(csv_path)
            self._config.save()

    def link_video(self, csv_path: str, video_path: str) -> dict:
        """Use *video_path* as the session's video (for sessions the scan
        found none for, or the wrong one). Any offset belonged to the old
        video, so it goes; auto-sync is started for the new one when it is on.
        Returns {auto_sync: queued count}."""
        self.assign_video(csv_path, video_path)
        self.clear_offset(csv_path)
        self._update_cache_entry(csv_path, video_paths=[os.path.abspath(video_path)], matched=True)
        queued = 0
        if self._config.auto_sync_enabled:
            entry = {'csv_path': csv_path, 'matched': True, 'video_paths': [os.path.abspath(video_path)],
                     'source': self._source_of(csv_path)}
            queued = self.start_auto_sync([entry]).get('queued', 0)
        return {'auto_sync': queued}

    def unlink_video(self, csv_path: str) -> None:
        """Undo link_video: the session has no video (until a scan matches
        one) and no offset, which was made against that video."""
        self.unassign_video(csv_path)
        self.clear_offset(csv_path)
        self._update_cache_entry(csv_path, video_paths=[], matched=False)

    def retry_auto_sync(self, csv_path: str) -> dict:
        """Try auto-sync again for one session, whether it failed before or
        the user cleared its offset. Returns {queued}."""
        with self._config_lock:
            while csv_path in self._config.auto_sync_failed:
                self._config.auto_sync_failed.remove(csv_path)
            self._config.save()
        entry = next((s for s in self._cached_sessions() if s['csv_path'] == csv_path), None)
        if not entry:
            return {'queued': 0}
        was = self._config.auto_sync_enabled
        try:
            # The user asked for it: run even with automatic syncing off.
            self._config.auto_sync_enabled = True
            return self.start_auto_sync([entry])
        finally:
            self._config.auto_sync_enabled = was

    # ── Helpers ───────────────────────────────────────────────────────────────
    def _source_of(self, csv_path: str) -> str:
        entry = next((s for s in self._cached_sessions() if s['csv_path'] == csv_path), None)
        return (entry or {}).get('source') or 'RaceBox'

    def _update_cache_entry(self, csv_path: str, **fields) -> None:
        """Change one session in the saved scan (the next scan redoes it)."""
        from app_config import SCAN_CACHE_FILE, load_scan_cache
        from utils import write_json_atomic
        cache = load_scan_cache()
        changed = False
        for s in cache.get('sessions', []):
            if s.get('csv_path') == csv_path:
                s.update(fields)
                changed = True
        if changed:
            try:
                write_json_atomic(SCAN_CACHE_FILE, cache, indent=2)
            except Exception:
                logger.exception('Could not update the scan cache')

    def _track_override(self, csv_path: str) -> str:
        info = self._config.session_info
        for key in (csv_path, os.path.abspath(csv_path)):
            name = ((info.get(key) or {}).get('info_track') or '').strip()
            if name:
                return name
        return ''

    def _is_bike(self, csv_path: str, session=None) -> bool:
        if csv_path in self._config.bike_overrides:
            return bool(self._config.bike_overrides[csv_path])
        return bool(getattr(session, 'is_bike', False))

    def _quick_meta(self, csv_path: str) -> dict:
        """get_session_meta, remembered while the file is unchanged (it
        reads the file's header on every call)."""
        memo = self.__dict__.setdefault('_quick_meta_memo', {})
        try:
            st = os.stat(csv_path)
            key = (csv_path, st.st_size, st.st_mtime)
        except OSError:
            key = None
        if key is not None and key in memo:
            return memo[key]
        meta = self.get_session_meta(csv_path) if key is not None else {}
        if key is not None:
            if len(memo) > 5000:
                memo.clear()
            memo[key] = meta
        return meta

    def _enrich_sessions(self, sessions: list) -> None:
        def meta_of(s):
            try:
                return self._quick_meta(s['csv_path']) if not s.get('needs_conversion') else {}
            except Exception:
                logger.debug('meta failed for %s', s.get('csv_path'), exc_info=True)
                return {}

        with concurrent.futures.ThreadPoolExecutor(max_workers=_META_WORKERS) as ex:
            metas = list(ex.map(meta_of, sessions))
        cfg = self._config
        failed2 = set(cfg.secondary_sync_failed)
        for s, m in zip(sessions, metas):
            csv = s['csv_path']
            raw = (m.get('track') or s.get('track') or '').strip()
            s['track_raw'] = raw
            s['track'] = self._track_override(csv) or raw
            try:
                s['lap_count'] = int(m.get('laps')) if m.get('laps') not in (None, '') else None
            except (TypeError, ValueError):
                s['lap_count'] = None
            s['best'] = m.get('best_secs')
            # The laps as OpenLap cuts them (what Telemetry shows), where a
            # full read already found them; the file header's figure otherwise.
            try:
                rec = self._best_laps.get(csv, self._session_sig(csv))
            except Exception:
                rec = None
            if rec is not None and not s.get('needs_conversion'):
                s['best'] = rec.get('best')
            s['speed_unit'] = m.get('speed_unit') or 'kmh'
            s['is_bike'] = bool(cfg.bike_overrides.get(csv, s.get('is_bike', False)))
            sec = cfg.secondary_source.get(csv)
            s['secondary'] = None if not sec else {
                'path': sec,
                'offset': cfg.secondary_offsets.get(csv),
                'source': cfg.secondary_offset_sources.get(csv),
                'failed': csv in failed2,
            }
            cam = cfg.second_camera.get(csv)
            s['second_camera'] = dict(cam) if cam else None
            s['has_notes'] = bool(cfg.session_notes.get(csv))
            s.setdefault('other_videos', [])
            s.setdefault('sync_review', csv in cfg.offset_review)


def session_by_path(sessions: list, csv_path: str) -> Optional[dict]:
    return next((s for s in sessions if s.get('csv_path') == csv_path), None)
