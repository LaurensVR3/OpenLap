"""
openlap/api/laps.py — A session's laps, their telemetry and the reference lap, for the
Data, Analysis and Overlay pages.

Part of the API the UI calls (backend.BackendAPI mixes it in).
"""
from __future__ import annotations

import logging
import math
import os
import threading
import time
from pathlib import Path


from openlap.api.common import (_register_known_video_path)

logger = logging.getLogger(__name__)


class LapsMixin:
    # ── Lap loading ───────────────────────────────────────────────────────────
    def get_laps(self, csv_path: str) -> list:
        """Return lap list for a session: [{lap_idx, duration, is_best}]."""
        try:
            session = self._load_session(csv_path)
            if not session or not session.laps:
                return []

            best_dur = min((l.duration for l in session.timed_laps if l.duration), default=None)
            result = []
            for i, lap in enumerate(session.laps):
                result.append({
                    'lap_idx':      i,
                    'lap_num':      lap.lap_num,
                    'duration':     lap.duration,
                    'is_best':      (not lap.is_outlap and not lap.is_inlap
                                     and lap.duration is not None and best_dur is not None
                                     and abs(lap.duration - best_dur) < 0.001),
                    'elapsed_start': round(lap.elapsed_start, 3) if hasattr(lap, 'elapsed_start') and lap.elapsed_start is not None else 0.0,
                    'is_outlap':    lap.is_outlap if hasattr(lap, 'is_outlap') else False,
                    'is_inlap':     lap.is_inlap  if hasattr(lap, 'is_inlap')  else False,
                })
            return result
        except Exception:
            logger.exception('get_laps failed for %s', csv_path)
            return []

    def get_session_analysis(self, csv_path: str) -> dict:
        """Sector times per lap, best sectors and theoretical best, and each
        lap's minimum speed per corner (see lap_analysis.session_analysis)."""
        try:
            session = self._load_session(csv_path)
            if not session:
                return {}
            cache = self.__dict__.setdefault('_analysis_cache', {})
            hit = cache.get(os.path.normcase(csv_path))
            if hit and hit[0] is session:
                return hit[1]
            from openlap.telemetry.lap_analysis import session_analysis
            result = session_analysis(session)
            if len(cache) > 16:
                cache.clear()
            cache[os.path.normcase(csv_path)] = (session, result)
            return result
        except Exception:
            logger.exception('get_session_analysis failed for %s', csv_path)
            return {}

    def load_lap_history(self, csv_path: str, lap_idx: int) -> list:
        """Return telemetry data points for one lap as a list of dicts."""
        try:
            session = self._load_session(csv_path)
            if not session or lap_idx >= len(session.laps):
                return []
            lap = session.laps[lap_idx]
            points = []
            for p in lap.points:
                d = {
                    't':            p.lap_elapsed,   # lap-relative elapsed (0 → lap_duration)
                    'speed':        p.speed,         # km/h
                    'gx':           p.gforce_x,      # longitudinal G
                    'gy':           p.gforce_y,      # lateral G
                    'rpm':          p.rpm or 0,
                    'exhaust_temp': p.exhaust_temp or 0,
                    'alt':          p.alt,
                    'lat':          p.lat,
                    'lon':          p.lon,
                    'lean':         p.lean_angle,
                    'gear':         p.gear or 0,
                    # Generic dynamic channels (see openlap/telemetry/channel_discovery.py)
                    **p.extra,
                }
                points.append(d)
            return points
        except Exception as e:
            logger.exception('load_lap_history failed for %s lap %d: %s', csv_path, lap_idx, e)
            return []

    def get_reference_preview(self, csv_path: str, lap_idx: int, ref_mode: str,
                              ref_lap_csv_path: str = '', ref_lap_num: int = 0) -> dict:
        """Reference-lap data for the editor preview of one lap, per
        telemetry sample of that lap: the same delta, reference traces,
        sectors and ghost track the export computes per frame (see
        video_renderer.delta_and_reference_at), so Delta, Compare, Splits,
        Sector Bar and the maps' ghost dot preview with real data.

        Returns {ok, desc, delta[], ref{channel: []}, sectors[], ref_lats[],
        ref_lons[], ref_duration} or {ok: False, desc}.
        """
        try:
            if not ref_mode or ref_mode == 'none':
                return {'ok': False, 'desc': 'none'}
            from openlap.library.reference_resolver import resolve_reference_lap
            from openlap.app_config import load_scan_cache
            from openlap.export import video_renderer as vr
            session = self._load_session(csv_path)
            if not session or not (0 <= int(lap_idx) < len(session.laps)):
                return {'ok': False, 'desc': 'no such lap'}
            lap = session.laps[int(lap_idx)]
            # The reference is the same for every lap of a session (bar "best
            # so far"), but finding a personal or day best reads every session
            # at the track: ~6 s for 38 sessions. Remember it for a few minutes,
            # so playing through a session's laps does not repeat that per lap.
            key = (ref_mode, os.path.normcase(csv_path), ref_lap_csv_path or '', int(ref_lap_num or 0),
                   lap.lap_num if ref_mode == 'session_best_so_far' else None)
            cache = self.__dict__.setdefault('_ref_lap_cache', {})
            hit = cache.get(key)
            if hit and time.monotonic() - hit[0] < 300:
                ref, desc = hit[1], hit[2]
            else:
                ref, desc = resolve_reference_lap(
                    ref_mode=ref_mode, sess=session, session_info=dict(self._config.session_info),
                    scan_cache=load_scan_cache(), ref_lap_csv_path=ref_lap_csv_path or '',
                    ref_lap_num=int(ref_lap_num or 0), current_lap_num=lap.lap_num,
                    load_session_fn=self._load_session, best_of=self._best_of)
                self._best_laps.save()
                if len(cache) > 64:
                    cache.clear()
                cache[key] = (time.monotonic(), ref, desc)
            if ref is None:
                return {'ok': False, 'desc': desc}
            dt_state = vr._setup_delta_time(ref, vr.RenderJob('', lap), session)
            keys = list(dt_state['ref_channels'])          # standard + the logger's own
            delta, channels = [], {k: [] for k in keys}
            for p in lap.points:
                d, rp = vr.delta_and_reference_at(dt_state, p.lap, p.lap_elapsed)
                delta.append(d)
                for k in keys:
                    channels[k].append(rp[k] if rp else 0.0)
            lats, lons = vr.reference_map_track(ref)
            # Which lap it is, so the Analysis page can play its video too
            # (reference time at a sample = lap time - delta).
            ref_csv = getattr(ref, 'session_csv', '') or csv_path
            ref_idx = None
            try:
                rs = session if ref_csv == csv_path else self._load_session(ref_csv)
                ref_idx = next((i for i, l in enumerate(rs.laps) if l is ref), None)
                if ref_idx is None:
                    ref_idx = next((i for i, l in enumerate(rs.laps)
                                    if l.lap_num == ref.lap_num and abs(l.duration - ref.duration) < 1e-3), None)
            except Exception:
                logger.debug('Reference lap index lookup failed', exc_info=True)
            return {'ok': True, 'desc': desc, 'delta': delta, 'ref': channels,
                    'ref_csv': ref_csv, 'ref_lap_idx': ref_idx, 'ref_lap_num': ref.lap_num,
                    'ref_elapsed_start': round(ref.elapsed_start, 3),
                    'sectors': [{**s, 'boundary_elapsed': (s['boundary_elapsed']
                                 if math.isfinite(s['boundary_elapsed']) else None)}
                                for s in dt_state['sectors']],
                    'ref_lats': lats, 'ref_lons': lons, 'ref_duration': ref.duration}
        except Exception:
            logger.exception('get_reference_preview failed for %s lap %s', csv_path, lap_idx)
            return {'ok': False, 'desc': 'error'}

    def set_second_camera(self, csv_path: str, paths: list) -> dict:
        """Use *paths* (another camera's recording of this session) for Video
        gauges; syncs them to the main video by audio in the background and
        pushes second_camera_sync {csv_path, offset, confidence}."""
        paths = [str(Path(p).resolve()) for p in paths or [] if p]
        for p in paths:
            _register_known_video_path(p)
        with self._config_lock:
            if not paths:
                self._config.second_camera.pop(csv_path, None)
                self._config.save()
                return {}
            self._config.second_camera[csv_path] = {'paths': paths, 'offset': None, 'source': 'auto'}
            self._config.save()
        main = self._main_video_paths(csv_path)

        def _sync():
            from openlap.telemetry.auto_sync import audio_offset
            try:
                offset, conf = audio_offset(main, paths) if main else (None, 0.0)
            except Exception:
                logger.exception('Second camera sync failed for %s', csv_path)
                offset, conf = None, 0.0
            with self._config_lock:
                cam = self._config.second_camera.get(csv_path)
                if cam and cam.get('source') != 'user' and cam.get('paths') == paths:
                    cam['offset'] = offset
                    self._config.save()
            self._push('second_camera_sync', csv_path=csv_path, offset=offset, confidence=conf)
        threading.Thread(target=_sync, daemon=True).start()
        return self._config.second_camera[csv_path]

    def set_second_camera_offset(self, csv_path: str, offset: float) -> None:
        """Set the second camera's offset by hand (seconds of main video at
        which the second recording starts)."""
        with self._config_lock:
            cam = self._config.second_camera.get(csv_path)
            if cam:
                cam['offset'] = float(offset)
                cam['source'] = 'user'
                self._config.save()

    def _main_video_paths(self, csv_path: str) -> list:
        from openlap.app_config import load_scan_cache
        override = self._video_override_for(csv_path)
        if override:
            return [override]
        entry = next((s for s in load_scan_cache().get('sessions', []) if s.get('csv_path') == csv_path), {})
        return entry.get('video_paths') or []

    def get_video_layers(self, csv_path: str, lap_idx: int, layout: dict) -> list:
        """The editor preview's second videos for one lap: [{gauge_idx,
        source, clips: [{path, start, duration}], offset}] with layer time =
        main video time + offset — the same numbers the export uses."""
        try:
            from openlap.app_config import load_scan_cache
            from openlap.library.reference_resolver import resolve_reference_lap
            from openlap.export.video_layers import layers_for
            from openlap.export.video_renderer import probe_video
            s = self._load_session(csv_path)
            lap = s.laps[int(lap_idx)] if 0 <= int(lap_idx) < len(s.laps) else None
            scan_cache = load_scan_cache()
            ref = None
            if (layout or {}).get('ref_mode', 'none') not in ('none', ''):
                ref, _ = resolve_reference_lap(
                    ref_mode=layout['ref_mode'], sess=s, session_info=dict(self._config.session_info),
                    scan_cache=scan_cache, ref_lap_csv_path=layout.get('ref_lap_csv_path', ''),
                    ref_lap_num=int(layout.get('ref_lap_num') or 0),
                    current_lap_num=lap.lap_num if lap else None, load_session_fn=self._load_session,
                    best_of=self._best_of)
            layers = layers_for(csv_path, lap, layout, self._config.offsets.get(csv_path, 0.0),
                                self._config.second_camera, self._config.offsets, scan_cache, ref)
            for layer in layers:
                t, clips = 0.0, []
                for p in layer['clips']:
                    _register_known_video_path(p)
                    d = probe_video(p).duration
                    clips.append({'path': p, 'start': t, 'duration': d})
                    t += d
                layer['clips'] = clips
            return layers
        except Exception:
            logger.exception('get_video_layers failed for %s', csv_path)
            return []

    def get_track_lines(self, csv_path: str) -> dict:
        """The session's GPS outline (one lap, for drawing) and the lines its
        laps are cut at: the user's set if it runs through one, else the
        automatic one. {outline: {lats, lons}, finish, sectors, user}."""
        try:
            from openlap.telemetry import lap_detection
            s = self._load_session(csv_path)
            lap = s.fastest_lap or (s.laps[0] if s.laps else None)
            pts = lap.points if lap else s.all_points
            step = max(1, len(pts) // 800)
            outline = {'lats': [p.lat for p in pts[::step] if p.lat],
                       'lons': [p.lon for p in pts[::step] if p.lat]}
            if s.finish_line:
                return {'outline': outline, 'finish': s.finish_line,
                        'sectors': s.sector_lines, 'user': True}
            line = (lap_detection.finish_line_from_laps(s.all_points)
                    or lap_detection.auto_finish_line(s.all_points))
            return {'outline': outline, 'finish': line.to_dict() if line else None,
                    'sectors': [], 'user': False}
        except Exception:
            logger.exception('get_track_lines failed for %s', csv_path)
            return {'outline': {'lats': [], 'lons': []}, 'finish': None, 'sectors': [], 'user': False}

    def set_track_line(self, csv_path: str, kind: str, lat: float = 0.0, lon: float = 0.0) -> dict:
        """Change the start/finish or sector lines of the circuit *csv_path*
        runs on. kind: 'finish' (place it at lat/lon), 'sector' (add one at
        lat/lon), 'clear_sectors', or 'reset' (drop the user lines: laps come
        from the logger, or automatic detection, again). The line is square
        to the track at the point nearest the click. Returns get_track_lines()."""
        from openlap.telemetry import lap_detection
        s = self._load_one_session(csv_path)
        with self._config_lock:
            sets = self._config.track_lines
            current = lap_detection.pick_line_set(s.all_points, sets)
            if kind == 'reset':
                if current in sets:
                    sets.remove(current)
            elif kind == 'clear_sectors':
                if current:
                    current['sectors'] = []
            elif kind in ('finish', 'sector'):
                line = lap_detection.line_at(s.all_points, float(lat), float(lon))
                if line is None:
                    return self.get_track_lines(csv_path)
                if kind == 'finish':
                    if current:
                        current['finish'] = line.to_dict()
                    else:
                        sets.append({'finish': line.to_dict(), 'sectors': []})
                else:
                    if current is None:
                        auto = (lap_detection.finish_line_from_laps(s.all_points)
                                or lap_detection.auto_finish_line(s.all_points))
                        if auto is None:
                            return self.get_track_lines(csv_path)
                        current = {'finish': auto.to_dict(), 'sectors': []}
                        sets.append(current)
                    current['sectors'].append(line.to_dict())
                    self._order_sectors(s, current)
            self._config.save()
        self._session_cache.clear()
        with self._meta_cache_lock:          # cached lap counts/best laps are stale now
            self._get_file_meta_cache()['meta'].clear()
            self._save_file_meta_cache()
        self.__dict__.get('_quick_meta_memo', {}).clear()   # the library's copy too
        self._push('library_changed', reason='track_lines')
        return self.get_track_lines(csv_path)

    @staticmethod
    def _order_sectors(session, line_set: dict) -> None:
        """Keep sector lines in driving order: by when a lap crosses each."""
        from openlap.telemetry import lap_detection
        probe = lap_detection.FinishLine.from_dict(line_set['finish'])
        cr = lap_detection.crossings(session.all_points, probe)
        if len(cr) < 2:
            return
        lap_pts = [p for p in session.all_points if cr[0] <= p.elapsed < cr[1]]

        def when(d):
            c = lap_detection.crossings(lap_pts, lap_detection.FinishLine.from_dict(d), min_lap_s=1e9)
            return c[0] if c else float('inf')
        line_set['sectors'].sort(key=when)

    def list_session_channels(self, csv_path: str) -> list:
        """Return the gauge-selectable channels available in *one*
        telemetry file (no secondary-source merge applied) — used by the
        Data-tab channel-mapping picker, which needs to know what each file
        independently offers before deciding how to combine them."""
        try:
            from openlap.telemetry import channel_discovery
            session = self._session_cache.get(csv_path, loader=lambda p: self._load_one_session(p))
            return channel_discovery.list_channels(session)
        except Exception:
            logger.exception('list_session_channels failed for %s', csv_path)
            return []

    def get_available_channels(self, csv_path: str) -> list:
        """Return the gauge-selectable channels available in the (possibly
        secondary-source-merged) session for *csv_path* — used by the
        Overlay editor's gauge-type picker."""
        try:
            from openlap.telemetry import channel_discovery
            session = self._load_session(csv_path)
            return channel_discovery.list_channels(session)
        except Exception:
            logger.exception('get_available_channels failed for %s', csv_path)
            return []
