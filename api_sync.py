"""
api_sync.py — Automatic sync: video to telemetry, and a second telemetry file
to the first.

Part of the API exposed to JavaScript (webview_api.WebviewAPI mixes it in):
its public methods are callable as window.pywebview.api.<method>.
"""
from __future__ import annotations

import logging
import concurrent.futures
import os
import threading

from api_common import (AUTO_SYNC_WORKERS, _positive_float, _positive_int)

logger = logging.getLogger(__name__)


class SyncMixin:
    # ── Auto sync ─────────────────────────────────────────────────────────────
    def start_auto_sync(self, sessions: list) -> dict:
        """Start background auto-sync for sessions that need it.

        Only runs if auto_sync_enabled is True. Skips sessions that already
        have any offset or are in the auto_sync_failed list. Does not start
        during an active export.

        Returns {'queued': N}.
        """
        if not self._config.auto_sync_enabled:
            return {'queued': 0}

        with self._thread_lock:
            if self._export_thread and self._export_thread.is_alive():
                return {'queued': 0}
            if self._auto_sync_thread and self._auto_sync_thread.is_alive():
                return {'queued': 0}

        failed_set = set(self._config.auto_sync_failed)
        eligible = [
            s for s in sessions
            if s.get('matched')
            and s.get('video_paths')
            and self._config.offsets.get(s['csv_path']) is None
            and s['csv_path'] not in failed_set
        ]
        if not eligible:
            return {'queued': 0}

        self._auto_sync_cancel.clear()
        self._auto_sync_thread = threading.Thread(
            target=self._run_auto_sync_bg,
            args=(eligible,),
            daemon=True,
        )
        self._auto_sync_thread.start()
        return {'queued': len(eligible)}

    def cancel_auto_sync(self) -> None:
        self._auto_sync_cancel.set()

    def _run_auto_sync_bg(self, sessions: list) -> None:
        # Always tell the UI the run is over. If this thread dies without
        # sending auto_sync_done (e.g. scipy missing from a release build made
        # the import below fail) the Data page shows "auto-syncing…" forever.
        error = ''
        try:
            self._auto_sync_sessions(sessions)
        except Exception as e:
            logger.exception('Auto-sync failed')
            error = f'Auto-sync failed: {e}'
        self._push('auto_sync_done', error=error)

    def _auto_sync_sessions(self, sessions: list) -> None:
        from auto_sync import (run_auto_sync, CONFIDENCE_THRESHOLD,
                               MIN_CONFIDENCE)

        total = len(sessions)
        progress_lock = threading.Lock()
        started = 0

        def _process(s: dict) -> None:
            nonlocal started
            if self._auto_sync_cancel.is_set():
                return
            if self._export_thread and self._export_thread.is_alive():
                return

            csv_path = s['csv_path']
            with progress_lock:
                started += 1
                idx = started
            self._push('auto_sync_progress',
                       status='processing', csv_path=csv_path,
                       current=idx, total=total)

            # Every event carries the session it belongs to and the
            # thresholds it is judged against. The UI used to latch those from
            # the first 'processing' event into page-local state, which reset
            # whenever the Data page was reopened (showing "session 0 of 0")
            # and was shared between the two sessions syncing concurrently, so
            # the count did not identify whose confidence was being reported.
            # The thresholds travel too rather than being repeated as a
            # literal in the JS, where the displayed one had already drifted
            # away from the real acceptance floor.
            def _progress(vid_t, offset, conf, _csv=csv_path, _idx=idx):
                self._push('auto_sync_progress',
                           status='checking', csv_path=_csv,
                           current=_idx, total=total,
                           vid_t=vid_t, offset=offset, confidence=conf,
                           early_exit_confidence=CONFIDENCE_THRESHOLD,
                           min_confidence=MIN_CONFIDENCE)

            offset, confidence = run_auto_sync(
                csv_path    = csv_path,
                video_paths = s.get('video_paths', []),
                source      = s.get('source', 'RaceBox'),
                cancel_event = self._auto_sync_cancel,
                progress_cb  = _progress,
            )

            if self._auto_sync_cancel.is_set():
                return

            # Config saves are serialized — two workers finishing at the same
            # moment must not interleave writes to the same JSON file.
            with self._config_lock:
                if offset is not None:
                    # Don't overwrite a user-confirmed offset set while we were processing
                    if self._config.offset_sources.get(csv_path) != 'user':
                        self._config.offsets[csv_path]        = offset
                        self._config.offset_sources[csv_path] = 'auto'
                        self._config.save()
                        self._push('auto_sync_progress',
                                   status='done', csv_path=csv_path,
                                   current=idx, total=total,
                                   offset=offset, confidence=confidence)
                else:
                    if csv_path not in self._config.auto_sync_failed:
                        self._config.auto_sync_failed.append(csv_path)
                    self._config.save()
                    self._push('auto_sync_progress',
                               status='failed', csv_path=csv_path,
                               current=idx, total=total,
                               confidence=confidence)

        with concurrent.futures.ThreadPoolExecutor(max_workers=AUTO_SYNC_WORKERS) as ex:
            list(ex.map(_process, sessions))

    # ── Secondary telemetry sync (multi-channel cross-correlation) ──────────────
    def start_channel_sync(self, sessions: list) -> dict:
        """Start background cross-correlation sync for sessions that have a
        secondary telemetry source assigned but no offset yet — tries every
        channel both files have usable data for (RPM, G-force, Speed,
        Altitude) and keeps whichever gives the best match (see
        auto_sync.correlate_channels).

        Returns {'queued': N}.
        """
        with self._thread_lock:
            if self._export_thread and self._export_thread.is_alive():
                return {'queued': 0}
            if self._channel_sync_thread and self._channel_sync_thread.is_alive():
                return {'queued': 0}

        # secondary_sync_failed is intentionally NOT checked here — unlike
        # start_auto_sync() (which runs automatically across every session
        # after a scan, where re-trying known-bad ones every time would be
        # wasteful), this is only ever invoked as an explicit single-session
        # "Auto-sync" button click. A prior failure must never silently
        # block a user-initiated retry.
        eligible = [
            s for s in sessions
            if self._config.secondary_source.get(s.get('csv_path', ''))
            and self._config.secondary_offsets.get(s['csv_path']) is None
        ]
        if not eligible:
            return {'queued': 0}

        self._channel_sync_cancel.clear()
        self._channel_sync_thread = threading.Thread(
            target=self._run_channel_sync_bg,
            args=(eligible,),
            daemon=True,
        )
        self._channel_sync_thread.start()
        return {'queued': len(eligible)}

    def cancel_channel_sync(self) -> None:
        self._channel_sync_cancel.set()

    def _run_channel_sync_bg(self, sessions: list) -> None:
        # Same guarantee as _run_auto_sync_bg: the UI must always get a done event.
        error = ''
        try:
            self._channel_sync_sessions(sessions)
        except Exception as e:
            logger.exception('Channel sync failed')
            error = f'Sync failed: {e}'
        self._push('channel_sync_done', error=error)

    def _channel_sync_sessions(self, sessions: list) -> None:
        from auto_sync import correlate_channels, MIN_CONFIDENCE
        from session_scanner import _csv_source

        total = len(sessions)
        progress_lock = threading.Lock()
        started = 0

        def _process(s: dict) -> None:
            nonlocal started
            if self._channel_sync_cancel.is_set():
                return
            if self._export_thread and self._export_thread.is_alive():
                return

            csv_path = s['csv_path']
            secondary_path = self._config.secondary_source.get(csv_path)
            if not secondary_path or not os.path.isfile(secondary_path):
                return

            with progress_lock:
                started += 1
                idx = started
            self._push('channel_sync_progress',
                       status='processing', csv_path=csv_path,
                       current=idx, total=total)

            try:
                offset, confidence, channel = correlate_channels(
                    primary_csv       = csv_path,
                    secondary_csv     = secondary_path,
                    primary_source    = s.get('source', 'RaceBox'),
                    secondary_source  = _csv_source(secondary_path),
                )
            except Exception:
                logger.exception('Channel sync failed for %s / %s', csv_path, secondary_path)
                offset, confidence, channel = 0.0, 0.0, ''

            if self._channel_sync_cancel.is_set():
                return

            with self._config_lock:
                if confidence >= MIN_CONFIDENCE:
                    if self._config.secondary_offset_sources.get(csv_path) != 'user':
                        self._config.secondary_offsets[csv_path]        = offset
                        self._config.secondary_offset_sources[csv_path] = 'auto'
                        if csv_path in self._config.secondary_sync_failed:
                            self._config.secondary_sync_failed.remove(csv_path)
                        self._config.save()
                        self._push('channel_sync_progress',
                                   status='done', csv_path=csv_path,
                                   offset=offset, confidence=confidence, channel=channel)
                else:
                    if csv_path not in self._config.secondary_sync_failed:
                        self._config.secondary_sync_failed.append(csv_path)
                    self._config.save()
                    self._push('channel_sync_progress',
                               status='failed', csv_path=csv_path,
                               confidence=confidence)

        with concurrent.futures.ThreadPoolExecutor(max_workers=AUTO_SYNC_WORKERS) as ex:
            list(ex.map(_process, sessions))

    def _run_export_bg(self, params: dict) -> None:
        from export_runner import run_export

        def log_cb(msg):
            self._push('export_log', message=msg)

        def progress_cb(pct, msg=''):
            self._push('export_progress', value=pct, message=msg)

        def done_cb(ok, msg=''):
            self._push('export_done', ok=ok, message=msg)

        _crf     = max(0, min(int(params.get('crf', 18)), 51))
        try:
            run_export(
                items             = params.get('items', []),
                scope             = params.get('scope', 'fastest'),
                export_path       = params.get('export_path', ''),
                encoder           = params.get('encoder', 'libx264'),
                crf               = _crf,
                padding           = params.get('padding', 5.0),
                is_bike           = params.get('is_bike', False),
                show_map          = params.get('show_map', True),
                show_tel          = params.get('show_tel', True),
                layout            = params.get('layout', {}),
                clip_start_s      = params.get('clip_start_s', 0.0),
                clip_end_s        = params.get('clip_end_s', 0.0),
                ref_mode          = params.get('ref_mode', 'none'),
                ref_lap_obj       = None,
                ref_lap_csv_path  = params.get('ref_lap_csv_path', ''),
                ref_lap_num       = int(params.get('ref_lap_num', 0) or 0),
                # Shallow copies: these are flat dicts of primitives, so a copy
                # is cheap and means edit_session_info()/bulk_rename_track()
                # mutating the live config on the main thread while this
                # background export thread iterates cannot raise
                # "RuntimeError: dictionary changed size during iteration".
                bike_overrides    = dict(self._config.bike_overrides),
                session_info      = dict(self._config.session_info),
                log_cb            = log_cb,
                progress_cb       = progress_cb,
                done_cb           = done_cb,
                overlay_only          = params.get('overlay_only', False),
                track_map_selections  = getattr(self._config, 'track_map_selections', {}) or {},
                speed_unit_pref       = params.get('speed_unit', 'auto'),
                is_cancelled          = self._export_cancel.is_set,
                # Merged into each session exactly as the editor preview does,
                # so gauges bound to a secondary file's channels export too.
                track_lines           = [dict(t) for t in self._config.track_lines],
                second_camera         = {k: dict(v) for k, v in self._config.second_camera.items()},
                offsets               = dict(self._config.offsets),
                secondary_source      = dict(self._config.secondary_source),
                secondary_offsets     = dict(self._config.secondary_offsets),
                output_height         = _positive_int(params.get('output_height')),
                output_fps            = _positive_float(params.get('output_fps')),
                bitrate_kbps          = _positive_int(params.get('bitrate_kbps')) or 0,
            )
        except Exception as e:
            done_cb(False, str(e))
