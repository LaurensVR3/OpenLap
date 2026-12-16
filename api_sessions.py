"""
api_sessions.py — Finding sessions: scanning telemetry and video folders,
session metadata and info overrides, manual video assignment, sync offsets.

Part of the API exposed to JavaScript (webview_api.WebviewAPI mixes it in):
its public methods are callable as window.pywebview.api.<method>.
"""
from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Optional

from app_config import load_scan_cache

from api_common import (_META_VERSION, _register_known_video_path)

logger = logging.getLogger(__name__)


class SessionsMixin:
    # ── Session scanning ──────────────────────────────────────────────────────
    def scan_sessions(self, folder: str) -> list:
        """
        Scan a folder for telemetry files and match them to videos.
        Pass folder='__cache__' to return the last cached scan result.
        Returns a list of session dicts consumable by the JS Data page.
        """
        if folder == '__cache__':
            return self._cached_sessions()
        return self.scan_all_sessions([folder])

    def scan_all_sessions(self, telemetry_paths: list) -> list:
        """
        Scan all given telemetry folders and match them against a single video
        folder scan. The video folder is only ever scanned once per call — it
        used to be rescanned once per telemetry path, which meant every video
        got ffprobed N times for N configured telemetry folders.
        Returns a list of session dicts consumable by the JS Data page.
        """
        from session_scanner import (
            scan_csvs, scan_videos, group_videos, match_sessions,
            scan_pending_xrk, convert_xrk_files, MatchedSession,
        )

        folders = [str(Path(p).resolve()) for p in telemetry_paths if p]
        video_folder = self._config.video_path or (folders[0] if folders else '')

        # Auto-convert any XRK files that don't yet have a CSV, across all paths.
        # Progress messages are pushed to JS so the status bar stays informative.
        for folder in folders:
            pending_xrk = scan_pending_xrk(folder)
            if pending_xrk:
                def _xrk_progress(msg: str) -> None:
                    self._push('scan_status', message=msg)
                convert_xrk_files(folder, progress_cb=_xrk_progress)

        file_cache = self._get_file_meta_cache()

        # Scan telemetry files across all configured paths (includes any CSVs
        # just produced above), deduplicating paths reachable from more than
        # one configured folder.
        csv_paths: list = []
        seen_csv = set()
        for folder in folders:
            for p in scan_csvs(folder, cache=file_cache['csvs']):
                if p not in seen_csv:
                    seen_csv.add(p)
                    csv_paths.append(p)

        # Scan the video folder exactly once, regardless of how many telemetry
        # folders were passed in.
        try:
            videos = scan_videos(video_folder, cache=file_cache['videos']) if video_folder else []
        except Exception:
            videos = []

        # Fold in any manually-linked camera folders (action cams with a wrong
        # clock — see link_camera_folder()). Same cached scan_videos(), just with
        # each entry's stored constant offset applied to creation_time so the
        # normal grouping/matching below treats them like any other video.
        from datetime import timedelta
        seen_video_paths = {v.path for v in videos}
        for entry in self._config.linked_camera_folders:
            lf_folder = entry.get('folder', '')
            offset    = entry.get('offset_seconds', 0.0)
            if not lf_folder:
                continue
            try:
                lf_videos = scan_videos(lf_folder, cache=file_cache['videos'])
            except Exception:
                continue
            for v in lf_videos:
                if v.path in seen_video_paths:
                    continue
                seen_video_paths.add(v.path)
                if v.creation_time:
                    v.creation_time = v.creation_time + timedelta(seconds=offset)
                videos.append(v)
        videos.sort(key=lambda v: v.sort_key)

        # Files the settings name that moved (a renamed or moved data or
        # video folder): their offsets, notes, assigned videos... follow them.
        from path_relocation import relocate_config
        with self._config_lock:
            moved = relocate_config(self._config, csv_paths, [v.path for v in videos])
            if moved:
                self._config.save()

        # Register every scanned video path with the video server's known-path
        # allowlist (see _is_known_video_path) so it's servable over HTTP.
        for v in videos:
            _register_known_video_path(v.path)

        self._save_file_meta_cache()

        groups = group_videos(videos)
        matches = match_sessions(csv_paths, groups)

        # Any XRK that still has no CSV (DLL missing / conversion failed) →
        # show as a pending session so the user can retry manually.
        existing_csv_paths = {m.csv_path for m in matches}
        for folder in folders:
            for xrk_path, csv_path in scan_pending_xrk(folder):
                if csv_path not in existing_csv_paths:
                    existing_csv_paths.add(csv_path)
                    matches.append(MatchedSession(
                        csv_path        = csv_path,
                        video_group     = None,
                        time_delta      = float('inf'),
                        csv_start       = None,
                        video_start     = None,
                        matched         = False,
                        source          = 'AIM Mychron',
                        needs_conversion= True,
                        xrk_path        = xrk_path,
                    ))

        # GoPro recordings carry their own GPS (gopro_data): one no logger
        # session was matched to becomes a session of its own, already in
        # sync with its video (offset 0, on the camera's own clock).
        claimed = {m.video_group.paths[0] for m in matches if m.matched and m.video_group}
        for g in groups:
            if g.files and g.files[0].gpmf and g.paths[0] not in claimed:
                matches.append(MatchedSession(
                    csv_path=g.paths[0], video_group=g, time_delta=0.0,
                    csv_start=g.start_time, video_start=g.start_time, matched=True,
                    source='GoPro'))

        # Load cached offsets
        offsets        = self._config.offsets
        offset_sources = self._config.offset_sources
        auto_failed    = set(self._config.auto_sync_failed)

        result = []
        for m in matches:
            csv = m.csv_path
            override = self._video_override_for(csv)
            if override:
                _register_known_video_path(override)
            result.append({
                'csv_path':         csv,
                'source':           m.source,
                'csv_start':        m.csv_start.isoformat() if m.csv_start else None,
                'matched':          True if override else m.matched,
                'needs_conversion': m.needs_conversion,
                'xrk_path':        m.xrk_path,
                'video_paths':     [override] if override
                                   else (m.video_group.paths if m.video_group else []),
                'video_override':  bool(override),
                'other_videos':    [g.paths for g in m.other_groups],
                'sync_offset':     offsets.get(csv, 0.0 if m.source == 'GoPro' else None),
                'sync_source':     offset_sources.get(csv, 'camera' if m.source == 'GoPro' else None),
                'auto_sync_failed': csv in auto_failed,
                'track':           '',
                'laps':            '',
                'best':            None,
            })

        self._migrate_offsets(result, {v.path: v.duration for v in videos}, moved)
        logger.info('scan_all_sessions: %s → %d sessions', folders, len(result))
        return result

    def _migrate_offsets(self, result: list, durations: dict, moved: dict = None) -> None:
        """Keep sync offsets valid when a rescan matches a session to
        different video than before.

        An offset is a time into the session's *first* clip, so it follows
        that clip. When matching improves (a missing chapter is added in
        front, another camera's clip is taken out, a merged neighbouring
        recording is split off) the first clip can change:
          * the old first clip is still in the list → the offset is shifted
            by the length of the clips now in front of it, and stays exact;
          * it is gone, offset auto-detected → cleared, so auto-sync redoes it;
          * it is gone, offset set by hand → kept, but marked for review
            ("check" in the Data tab) until the user confirms it again.
        """
        from app_config import load_scan_cache
        from path_relocation import match_moved
        moved = moved or {}
        previous = {moved.get(s.get('csv_path'), s.get('csv_path')): s.get('video_paths') or []
                    for s in load_scan_cache().get('sessions', [])}
        # A moved video folder is the same clips: follow them by name rather
        # than take the new paths for different video.
        before = {p for v in previous.values() for p in v}
        gone = [p for p in before if p not in durations and not os.path.exists(p)]
        if gone:
            vmap = match_moved(gone, [p for p in durations if p not in before])
            previous = {k: [vmap.get(p, p) for p in v] for k, v in previous.items()}
        changed = False
        with self._config_lock:
            for r in result:
                csv, new = r['csv_path'], r.get('video_paths') or []
                old = previous.get(csv)
                off = self._config.offsets.get(csv)
                if (off is None or r.get('video_override') or not old or not new
                        or old[0] == new[0]):
                    continue
                source = self._config.offset_sources.get(csv)
                if old[0] in new:
                    shift = sum(durations.get(p, 0.0) for p in new[:new.index(old[0])])
                    self._config.offsets[csv] = off + shift
                    r['sync_offset'] = off + shift
                    logger.info('Offset for %s moved %.2fs → %.2fs: %d clip(s) now precede %s',
                                csv, off, off + shift, new.index(old[0]), os.path.basename(old[0]))
                elif source == 'auto':
                    self._config.offsets.pop(csv, None)
                    self._config.offset_sources.pop(csv, None)
                    r['sync_offset'] = r['sync_source'] = None
                    logger.info('Cleared auto offset for %s: its video is now %s', csv,
                                os.path.basename(new[0]))
                elif csv not in self._config.offset_review:
                    self._config.offset_review.append(csv)
                    logger.info('Offset for %s kept for review: video was %s, now %s', csv,
                                os.path.basename(old[0]), os.path.basename(new[0]))
                changed = True
            review = set(self._config.offset_review)
            for r in result:
                r['sync_review'] = r['csv_path'] in review
            if changed:
                self._config.save()

    def link_camera_folder(self, day: str, folder: str, day_sessions: list) -> dict:
        """Manually link a folder of action-cam clips to a day of telemetry sessions.

        Solves for the constant clock offset (session_scanner.solve_camera_offset)
        that best aligns the folder's video timestamps with that day's session
        start times, and persists it so every future scan applies the same
        correction — for cameras whose date/time was never set correctly.

        day_sessions: [{csv_path, csv_start}, ...] for the day being linked, as
        already held by the JS Data page (avoids re-deriving "sessions on day X"
        on the backend).
        Returns {offset_seconds, matched_count, total_groups, total_sessions}.
        """
        from session_scanner import scan_videos, group_videos, solve_camera_offset
        from datetime import datetime as _dt

        folder = str(Path(folder).resolve())
        file_cache = self._get_file_meta_cache()
        try:
            videos = scan_videos(folder, cache=file_cache['videos'])
        except Exception:
            videos = []
        for v in videos:
            _register_known_video_path(v.path)
        self._save_file_meta_cache()

        groups = group_videos(videos)

        session_times = []
        for s in day_sessions:
            raw = s.get('csv_start')
            if not raw:
                continue
            try:
                session_times.append(_dt.fromisoformat(raw.replace('Z', '+00:00')))
            except Exception:
                continue

        offset, matched_count = solve_camera_offset(groups, session_times)

        with self._config_lock:
            entries = [e for e in self._config.linked_camera_folders
                       if not (e.get('day') == day and e.get('folder') == folder)]
            entries.append({'day': day, 'folder': folder, 'offset_seconds': offset, 'source': 'auto'})
            self._config.linked_camera_folders = entries
            self._config.save()

        logger.info('link_camera_folder: %s + %s → offset=%.1fs matched=%d/%d',
                   day, folder, offset, matched_count, len(groups))
        return {
            'offset_seconds': offset,
            'matched_count':  matched_count,
            'total_groups':   len(groups),
            'total_sessions': len(session_times),
        }

    def unlink_camera_folder(self, day: str, folder: str) -> None:
        """Remove a previously linked camera folder for a day."""
        folder = str(Path(folder).resolve())
        with self._config_lock:
            self._config.linked_camera_folders = [
                e for e in self._config.linked_camera_folders
                if not (e.get('day') == day and e.get('folder') == folder)
            ]
            self._config.save()

    def save_sessions_cache(self, sessions: list) -> None:
        """Persist the full merged session list (from all paths) for fast startup.

        Called by JS after collecting results from all telemetry paths so the
        cache always reflects the complete set, not just the last path scanned.

        Each entry's track name is filled in here, from the file itself, when
        it is missing. The personal-best and day-best reference laps, the
        reference-lap picker and the track rename find sessions by this field,
        and leaving it to the page was unreliable: a rescan hands the page new
        session objects, which it never filled in again, so every entry was
        saved with an empty track and no reference lap was ever found.
        """
        from app_config import SCAN_CACHE_FILE
        from utils import write_json_atomic
        for s in sessions or []:
            if isinstance(s, dict) and s.get('csv_path') and not s.get('track'):
                s['track'] = self.get_session_meta(s['csv_path']).get('track') or ''
        try:
            write_json_atomic(SCAN_CACHE_FILE, {'sessions': sessions}, indent=2)
            logger.info('Saved %d sessions to scan cache', len(sessions))
        except Exception:
            logger.exception('Failed to save sessions cache')

    def _cached_sessions(self) -> list:
        """Return cached sessions from disk without rescanning."""
        cache          = load_scan_cache()
        sessions       = cache.get('sessions', [])
        offsets        = self._config.offsets
        offset_sources = self._config.offset_sources
        auto_failed    = set(self._config.auto_sync_failed)
        result = []
        for s in sessions:
            csv = s.get('csv_path', '')
            # A hand-assigned video is authoritative over the cached path,
            # which may predate the assignment. (Clearing one is the caller's
            # job: the Data page re-saves this cache right after unassigning.)
            override = self._video_override_for(csv)
            vpaths = [override] if override else s.get('video_paths', [])
            # Re-register on every cache load (not just live scans) so playback
            # still works for a session restored from disk before any rescan
            # has run in this process.
            for vp in vpaths:
                _register_known_video_path(vp)
            result.append({
                'csv_path':         csv,
                'source':           s.get('source', 'RaceBox'),
                'csv_start':        s.get('csv_start'),
                'matched':          True if override else s.get('matched', False),
                'needs_conversion': s.get('needs_conversion', False),
                'xrk_path':        s.get('xrk_path'),
                'video_paths':     vpaths,
                'video_override':  bool(override),
                'sync_offset':     offsets.get(csv, 0.0 if s.get('source') == 'GoPro' else None),
                'sync_source':     offset_sources.get(csv, 'camera' if s.get('source') == 'GoPro' else None),
                'sync_review':     csv in self._config.offset_review,
                'auto_sync_failed': csv in auto_failed,
                'track':           s.get('track', ''),
                'laps':            s.get('laps', ''),
                'best':            s.get('best') or None,
            })
        return result

    # ── Session metadata (fast header read) ──────────────────────────────────
    def get_session_meta(self, csv_path: str) -> dict:
        """
        Quick read of track name, lap count, and best lap time.
        Reads only the CSV header block — does not parse all data points.
        """
        try:
            import os
            suffix = os.path.splitext(csv_path)[1].lower()

            # GPX / MoTeC / VBOX: need a full load but they're usually small.
            # Cache the derived result by (size, mtime) so repeat scans of an
            # unchanged file don't re-parse it every time.
            from session_scanner import VIDEO_EXTENSIONS
            if suffix in ('.gpx', '.ld', '.vbo', '.uni', '.tsv') or suffix in VIDEO_EXTENSIONS:
                stat = None
                try:
                    st = os.stat(csv_path)
                    stat = (st.st_size, st.st_mtime)
                except OSError:
                    pass

                # Fetching the cache, checking the cached entry, mutating it,
                # and triggering the save must all happen under the SAME lock
                # as one atomic per-call operation. Several threads race in
                # here concurrently (frontend fires getSessionMeta 6-at-a-time
                # via Promise.all) — without this, one thread's dict mutation
                # can land while another thread's _save_file_meta_cache() is
                # mid-`json.dump` iteration over the same dict, raising
                # "RuntimeError: dictionary changed size during iteration".
                # The actual (possibly slow) file parse below stays outside
                # the lock so concurrent metadata reads aren't serialized.
                with self._meta_cache_lock:
                    meta_cache = self._get_file_meta_cache()['meta']
                    entry = meta_cache.get(csv_path)
                    if (stat and entry and entry.get('size') == stat[0] and entry.get('mtime') == stat[1]
                            and entry.get('v') == _META_VERSION):
                        return entry['data']

                session = self._load_session(csv_path)
                if not session:
                    result = {'track': '', 'laps': '', 'best': '', 'best_secs': None, 'speed_unit': 'kmh'}
                else:
                    laps = getattr(session, 'laps', [])
                    durs = [l.duration for l in laps if l.duration]
                    best = min(durs) if durs else None
                    result = {
                        'track':      getattr(session, 'track', '') or '',
                        'laps':       str(len(laps)),
                        'best':       f'{best:.3f}s' if best else '',
                        'best_secs':  best,
                        'speed_unit': getattr(session, 'source_speed_unit', 'kmh'),
                    }
                if stat:
                    with self._meta_cache_lock:
                        meta_cache = self._get_file_meta_cache()['meta']
                        meta_cache[csv_path] = {'size': stat[0], 'mtime': stat[1], 'data': result,
                                                'v': _META_VERSION}
                        self._save_file_meta_cache()
                return result

            # AIM CSV: no metadata header; use filename
            if suffix == '.csv':
                track = laps_str = best_str = ''
                best_secs = None
                with open(csv_path, encoding='utf-8-sig', errors='ignore') as f:
                    first = f.readline()
                    if first.startswith('Time (s),'):
                        # AIM format — no header block
                        import aim_data
                        return {
                            'track': '',
                            'laps': '',
                            'best': '',
                            'best_secs': None,
                            'speed_unit': aim_data.sniff_speed_unit(first),
                        }
                    # RaceBox CSV — key:value header
                    from itertools import chain
                    for line in chain([first], f):
                        if line.startswith('Track,'):
                            track = line.strip().split(',', 1)[1]
                        elif line.startswith('Laps,'):
                            laps_str = line.strip().split(',', 1)[1]
                        elif line.startswith('Best Lap Time,'):
                            raw = line.strip().split(',', 1)[1]
                            try:
                                best_secs = float(raw)
                                best_str  = f'{best_secs:.3f}s'
                            except Exception:
                                best_str = raw
                        elif line.startswith('Record,'):
                            break
                return {'track': track, 'laps': laps_str,
                        'best': best_str, 'best_secs': best_secs, 'speed_unit': 'kmh'}

        except Exception:
            logger.exception('get_session_meta failed for %s', csv_path)
        return {'track': '', 'laps': '', 'best': '', 'best_secs': None, 'speed_unit': 'kmh'}

    # ── Session info overrides ────────────────────────────────────────────────
    def edit_session_info(self, csv_path: str, overrides: dict) -> None:
        with self._config_lock:
            self._config.session_info[csv_path] = overrides
            self._config.save()

    def set_session_notes(self, csv_path: str, text: str) -> None:
        """The driver's notes for a session (setup, tyres, conditions);
        empty removes them."""
        text = (text or '').strip()
        with self._config_lock:
            if text:
                self._config.session_notes[csv_path] = text[:20000]
            else:
                self._config.session_notes.pop(csv_path, None)
            self._config.save()

    def bulk_rename_track(self, csv_paths: list, new_name: str) -> dict:
        """Set the track override to new_name for each path in csv_paths.

        The caller (JS) is responsible for determining which paths to rename,
        since it has access to the enriched _meta that the backend does not.
        Returns {'updated': N}.
        """
        updated = 0
        with self._config_lock:
            for csv_path in csv_paths:
                if not csv_path:
                    continue
                abs_path = os.path.abspath(csv_path)
                existing = self._config.session_info.get(abs_path, {})
                self._config.session_info[abs_path] = {**existing, 'info_track': new_name}
                updated += 1

            if updated:
                self._config.save()
        return {'updated': updated}

    def get_sessions_at_track(self, csv_path: str) -> list:
        """Every scanned session at *csv_path*'s track (itself first), for
        choosing a lap to compare with: [{csv_path, csv_start, track, best,
        has_video, current}], newest first after the current session. Best
        lap times come from the best-lap index, so only sessions that changed
        since they were last indexed are read."""
        from reference_resolver import _effective_track
        try:
            info = self._config.session_info
            meta = self.get_session_meta(csv_path) or {}
            track = _effective_track(csv_path, info, meta.get('track') or '')
            out = []
            for e in load_scan_cache().get('sessions', []):
                p = e.get('csv_path') or ''
                if not p or not os.path.exists(p):
                    continue
                cur = os.path.normcase(os.path.abspath(p)) == os.path.normcase(os.path.abspath(csv_path))
                t = _effective_track(p, info, e.get('track') or '')
                if not t and not cur:
                    t = _effective_track(p, info, (self.get_session_meta(p) or {}).get('track') or '')
                if not cur and (not track or t.lower() != track.lower()):
                    continue
                out.append({'csv_path': p, 'csv_start': e.get('csv_start'), 'track': t,
                            'best': self._best_of(p), 'has_video': bool(e.get('video_paths')),
                            'current': cur})
            self._best_laps.save()
            out.sort(key=lambda r: r['csv_start'] or '', reverse=True)
            out.sort(key=lambda r: not r['current'])
            return out
        except Exception:
            logger.exception('get_sessions_at_track failed for %s', csv_path)
            return []

    def get_laps_for_ref_picker(self, csv_path: str) -> list:
        """Return timed laps from all sessions sharing the same track as csv_path.

        Groups laps by session for the manual reference lap picker UI.
        Returns [{csv_path, date, laps: [{lap_num, duration, is_best}]}].
        """
        from app_config import load_scan_cache
        session = self._load_session(csv_path)
        if not session:
            return []

        abs_path      = os.path.abspath(csv_path)
        base_track    = session.track or ''
        override      = self._config.session_info.get(abs_path, {}).get('info_track', '').strip()
        current_track = (override or base_track).strip().lower()

        cache   = load_scan_cache()
        entries = cache.get('sessions', [])
        results = []

        for entry in entries:
            ep = entry.get('csv_path', '')
            if not ep or not os.path.exists(ep):
                continue
            abs_ep    = os.path.abspath(ep)
            ov_track  = self._config.session_info.get(abs_ep, {}).get('info_track', '').strip()
            raw_track = entry.get('track', '').strip()
            try:
                sess = self._load_session(ep)
                if not sess:
                    continue
                # Fall back to actual session track when scan cache entry is stale/empty
                entry_trk = (ov_track or raw_track or sess.track or '').strip().lower()
                # When current session has a track name, filter to matching sessions only.
                # When it has no track name, show everything so the user isn't blocked.
                if current_track and entry_trk != current_track:
                    continue
                timed    = sess.timed_laps
                best_dur = min((l.duration for l in timed), default=None)
                laps     = [
                    {
                        'lap_num':  l.lap_num,
                        'duration': round(l.duration, 3),
                        'is_best':  best_dur is not None and abs(l.duration - best_dur) < 0.001,
                    }
                    for l in timed
                ]
                if laps:
                    results.append({
                        'csv_path': ep,
                        'date':     entry.get('csv_start', ''),
                        'laps':     laps,
                    })
            except Exception as e:
                logger.debug('get_laps_for_ref_picker: could not load %s: %s', ep, e)

        return results

    # ── Manual video assignment ───────────────────────────────────────────────
    def assign_video(self, csv_path: str, video_path: str) -> None:
        """Manually link a video file to a telemetry session."""
        abs_csv = str(Path(csv_path).resolve())
        abs_video = str(Path(video_path).resolve())
        _register_known_video_path(abs_video)
        with self._config_lock:
            si = self._config.session_info.setdefault(abs_csv, {})
            si['_video_override'] = abs_video
            self._config.save()

    def unassign_video(self, csv_path: str) -> None:
        """Undo assign_video() — drop the manual video link for a session.

        Leaves everything else about the session alone; a rescan is then free
        to match it to a video automatically again, exactly as if it had never
        been assigned by hand.
        """
        with self._config_lock:
            for key in self._session_info_keys(csv_path):
                si = self._config.session_info.get(key)
                if not si:
                    continue
                si.pop('_video_override', None)
                if not si:                       # nothing else was overridden
                    self._config.session_info.pop(key, None)
            self._config.save()

    def _session_info_keys(self, csv_path: str) -> list:
        """Both spellings a session may be keyed under in config.

        Offsets are written from JS with the path exactly as the scan produced
        it, while assign_video() resolves it first. They are normally the same
        string, but a session reached through a different spelling (a mapped
        drive, a UNC path, a symlinked folder) would otherwise leave a stale
        entry behind that no later lookup can find.
        """
        keys = [csv_path]
        try:
            resolved = str(Path(csv_path).resolve())
            if resolved != csv_path:
                keys.append(resolved)
        except OSError:
            pass
        return keys

    def _video_override_for(self, csv_path: str) -> Optional[str]:
        """The manually assigned video for a session, or None.

        Applied on every scan and cache load so a hand-assigned video survives
        a rescan — without this the assignment lives only in the scan cache and
        the next scan silently reverts it to whatever automatic matching finds.
        """
        for key in self._session_info_keys(csv_path):
            override = (self._config.session_info.get(key) or {}).get('_video_override')
            if override:
                return override
        return None

    # ── Sync offset ───────────────────────────────────────────────────────────
    def clear_offset(self, csv_path: str) -> None:
        """Forget a session's sync offset, whether set by hand or auto-detected.

        Needs its own method because save_config() merges dict fields, so JS
        can overwrite an offset but never remove one. Also clears the
        auto-sync failure marker, so the session goes back to being a
        candidate for auto-sync rather than staying permanently skipped.
        """
        with self._config_lock:
            for key in self._session_info_keys(csv_path):
                self._config.offsets.pop(key, None)
                self._config.offset_sources.pop(key, None)
                while key in self._config.auto_sync_failed:
                    self._config.auto_sync_failed.remove(key)
                while key in self._config.offset_review:
                    self._config.offset_review.remove(key)
            self._config.save()
