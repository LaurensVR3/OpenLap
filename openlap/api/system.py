"""
openlap/api/system.py — Everything around the data: file dialogs, weather, OSM track
maps, encoder detection, updates, about, the AIM DLL and XRK conversion.

Part of the API the UI calls (backend.BackendAPI mixes it in).
"""
from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Optional

from openlap.api.common import (
    _VALID_OSM_ID_RE, _dialog_start_dir, _register_known_video_path, _version_key,
)

logger = logging.getLogger(__name__)


class SystemMixin:
    # ── File dialogs ──────────────────────────────────────────────────────────
    def open_folder_dialog(self, start_dir: str = '') -> Optional[str]:
        from openlap.server.host import get_host
        result = get_host().pick_folder(_dialog_start_dir(start_dir))
        if result:
            return str(Path(result).resolve())
        return None

    def open_file_dialog(self, filters: list = None, start_dir: str = '') -> Optional[str]:
        from openlap.server.host import get_host
        result = get_host().pick_file(filters or [], _dialog_start_dir(start_dir))
        if result:
            picked = str(Path(result).resolve())
            # The user chose it: fine to preview (the server still checks the
            # extension, so this only ever admits a video or an image).
            _register_known_video_path(picked)
            return picked
        return None

    # ── Weather ───────────────────────────────────────────────────────────────
    def get_weather(self, lat: float, lon: float, date_iso: str) -> dict:
        try:
            from openlap.online.weather import fetch_weather
            weather_str, wind_str = fetch_weather(lat, lon, date_iso)
            return {'weather': weather_str, 'wind': wind_str}
        except Exception:
            return {'weather': '—', 'wind': '—'}

    # ── Track map (OSM) ──────────────────────────────────────────────────────
    def get_track_map_candidates(self, csv_path: str) -> dict:
        """Return {candidates, selected_osm_id, auto_osm_id, track_key} for a session.

        Queries Overpass API (cached on disk). May be slow on first call.
        Returns {candidates: [], selected_osm_id: '', auto_osm_id: '', track_key: ''} on error.
        """
        from openlap.online.track_map_cache import fetch_candidates, auto_select
        empty = {'candidates': [], 'selected_osm_id': '', 'auto_osm_id': '', 'track_key': ''}
        try:
            session = self._load_session(csv_path)
            if not session:
                return empty
            pts  = session.all_points
            lats = [p.lat for p in pts if p.lat]
            lons = [p.lon for p in pts if p.lon]
            if not lats:
                return empty

            clat = sum(lats) / len(lats)
            clon = sum(lons) / len(lons)
            candidates = fetch_candidates(clat, clon)
            auto_id    = auto_select(candidates, lats, lons) or ''

            abs_csv    = os.path.abspath(csv_path)
            track_name = (self._config.session_info.get(abs_csv, {}).get('info_track')
                          or getattr(session, 'track', '') or '').lower().strip()
            selections = getattr(self._config, 'track_map_selections', {}) or {}
            selected_id = selections.get(track_name, '')

            # Slim down — strip full geometry to keep response size small
            slim = [
                {
                    'osm_id':          c['osm_id'],
                    'name':            c['name'],
                    'centroid_dist_m': round(c.get('centroid_dist_m', 0)),
                }
                for c in candidates
            ]
            return {
                'candidates':      slim,
                'selected_osm_id': selected_id,
                'auto_osm_id':     auto_id,
                'track_key':       track_name,
            }
        except Exception:
            logger.exception('get_track_map_candidates failed for %s', csv_path)
            return empty

    def set_track_map_selection(self, track_key: str, osm_id: str) -> None:
        """Save (or clear) the user-chosen OSM way for a track name."""
        key = track_key.lower().strip()
        if osm_id and not _VALID_OSM_ID_RE.match(str(osm_id)):
            # osm_id ends up in a cache filename (track_map_cache._cache_path via
            # load_geometry) — reject anything that isn't a plain integer id
            # instead of silently persisting it into config.
            logger.warning('set_track_map_selection: rejecting invalid osm_id %r', osm_id)
            return
        with self._config_lock:
            if not isinstance(getattr(self._config, 'track_map_selections', None), dict):
                self._config.track_map_selections = {}
            if osm_id:
                self._config.track_map_selections[key] = str(osm_id)
            else:
                self._config.track_map_selections.pop(key, None)
            self._config.save()

    def get_track_map_geometry(self, csv_path: str,
                               centroid_lat: float = None,
                               centroid_lon: float = None) -> dict:
        """Return {lats, lons, areas} for the selected/auto OSM track map of a session.

        centroid_lat/lon should be supplied by the caller (already computed JS-side
        from loaded telemetry) so this method never needs to reload the session file.
        Overpass queries happen only via get_track_map_candidates (user-triggered).
        """
        from openlap.online.track_map_cache import load_geometry, load_areas, auto_select, _cache_path
        import json as _json
        try:
            abs_csv    = os.path.abspath(csv_path)
            track_name = (self._config.session_info.get(abs_csv, {}).get('info_track', '')
                          or self._fast_track_name(csv_path)).lower().strip()
            selections = getattr(self._config, 'track_map_selections', {}) or {}
            osm_id     = selections.get(track_name, '')

            # Auto-select from disk cache using caller-supplied centroid — no session load
            if not osm_id and centroid_lat is not None and centroid_lon is not None:
                grid_lat = round(centroid_lat, 1)
                grid_lon = round(centroid_lon, 1)
                cp = _cache_path(f'candidates_{grid_lat:.1f}_{grid_lon:.1f}')
                if cp.exists():
                    try:
                        with open(cp, 'r', encoding='utf-8') as f:
                            cached = _json.load(f)
                        osm_id = auto_select(cached, [centroid_lat], [centroid_lon]) or ''
                    except Exception:
                        pass

            areas = []
            if centroid_lat is not None and centroid_lon is not None:
                areas = load_areas(centroid_lat, centroid_lon)

            if not osm_id:
                return {'lats': [], 'lons': [], 'areas': areas}

            # Defense in depth: osm_id ends up in a cache filename inside
            # load_geometry(). Values written via set_track_map_selection() are
            # already validated, but a hand-edited config.json or a value from
            # before this check existed should not silently reach that path build.
            if not _VALID_OSM_ID_RE.match(str(osm_id)):
                logger.warning('get_track_map_geometry: rejecting invalid osm_id %r', osm_id)
                return {'lats': [], 'lons': [], 'areas': areas}

            geometry = load_geometry(osm_id)
            if not geometry:
                return {'lats': [], 'lons': [], 'areas': areas}

            return {
                'lats':  [g['lat'] for g in geometry],
                'lons':  [g['lon'] for g in geometry],
                'areas': areas,
            }
        except Exception:
            logger.exception('get_track_map_geometry failed for %s', csv_path)
            return {'lats': [], 'lons': [], 'areas': []}

    @staticmethod
    def _fast_track_name(csv_path: str) -> str:
        """Read track name from CSV header only — no full session parse."""
        try:
            suffix = os.path.splitext(csv_path)[1].lower()
            if suffix == '.csv':
                with open(csv_path, encoding='utf-8-sig', errors='ignore') as fh:
                    for line in fh:
                        if line.startswith('Track,'):
                            return line.strip().split(',', 1)[1]
                        if line.startswith('Record,') or line.startswith('Time (s),'):
                            break
        except Exception:
            pass
        return ''

    # ── Encoder detection ──────────────────────────────────────────────────────
    def check_encoders(self) -> dict:
        """
        Probe FFmpeg and report which video encoders are available.
        Returns {version, ffmpeg_path, encoders: [{name, label, available,
        detail}]} or {error} when FFmpeg itself could not be run.

        Reports the *reason* for a failure rather than a cheerful "unknown".
        A broken-but-present FFmpeg used to render as version "unknown" with
        every encoder unavailable, which reads like "this machine has no
        encoders" instead of "FFmpeg is not working" (issue #20).
        """
        from openlap.utils import _run, ffmpeg_path
        from openlap.exceptions import FFmpegNotFoundError

        ffmpeg_bin = ffmpeg_path()

        def _ff(args, timeout):
            """Run FFmpeg, returning (returncode, stdout, stderr)."""
            r = _run([ffmpeg_bin] + args, text=True, timeout=timeout)
            return r.returncode, (r.stdout or ''), (r.stderr or '')

        try:
            rc, out, err = _ff(['-hide_banner', '-version'], 10)
        except FFmpegNotFoundError as e:
            return {'error': str(e)}
        except Exception as e:
            return {'error': f'Could not run FFmpeg at {ffmpeg_bin}: {e}'}

        if rc != 0:
            detail = (err or out).strip().splitlines()
            return {'error': f'FFmpeg at {ffmpeg_bin} exited with code {rc}: '
                             f'{detail[0] if detail else "no output"}'}

        first = out.splitlines()[0] if out else ''
        if 'version' not in first:
            return {'error': f'{ffmpeg_bin} ran but did not report a version, so it is '
                             f'probably not FFmpeg. First line of output: '
                             f'{first.strip()[:120] or "(nothing)"}'}
        version = first.split('version')[-1].strip().split(' ')[0]

        candidates = [
            ('libx264',           'H.264 software'),
            ('libx265',           'H.265 software'),
            ('h264_nvenc',        'H.264 NVIDIA NVENC'),
            ('hevc_nvenc',        'H.265 NVIDIA NVENC'),
            ('h264_videotoolbox', 'H.264 Apple VideoToolbox'),
            ('h264_amf',          'H.264 AMD AMF'),
            ('h264_qsv',          'H.264 Intel QSV'),
        ]

        # What this build was compiled with. Definitive for "absent", but not
        # for "works": nvenc is compiled into most builds and still fails
        # without the matching hardware.
        built_in: set = set()
        try:
            rc_e, out_e, _ = _ff(['-hide_banner', '-encoders'], 15)
            if rc_e == 0:
                for line in out_e.splitlines():
                    parts = line.split()
                    # " V....D name   Description"
                    if len(parts) >= 2 and len(parts[0]) == 6 and parts[0][0] in 'VAS':
                        built_in.add(parts[1])
        except Exception:
            logger.debug('check_encoders: -encoders listing failed', exc_info=True)

        # The functional probe needs the lavfi input to synthesise a source.
        # Builds without it would otherwise fail every probe and report the
        # whole machine as having no encoders at all, software ones included.
        try:
            probe_usable = _ff(
                ['-hide_banner', '-f', 'lavfi', '-i', 'nullsrc=s=64x64:d=0.1',
                 '-f', 'null', '-'], 8)[0] == 0
        except Exception:
            probe_usable = False

        def _probe(enc):
            try:
                return _ff(['-hide_banner', '-f', 'lavfi', '-i', 'nullsrc=s=64x64:d=0.1',
                            '-vcodec', enc, '-f', 'null', '-'], 8)[0] == 0
            except Exception:
                return False

        encoders = []
        for name, label in candidates:
            if built_in and name not in built_in:
                encoders.append({'name': name, 'label': label, 'available': False,
                                 'detail': 'not in this FFmpeg build'})
            elif probe_usable:
                ok = _probe(name)
                encoders.append({'name': name, 'label': label, 'available': ok,
                                 'detail': '' if ok else 'present but failed to encode'})
            else:
                # Cannot test for real; report what the build claims.
                listed = name in built_in
                encoders.append({'name': name, 'label': label, 'available': listed,
                                 'detail': 'in this build (not verified)' if listed
                                           else 'not in this FFmpeg build'})

        return {'version': version, 'ffmpeg_path': ffmpeg_bin, 'encoders': encoders}

    # ── Updates ────────────────────────────────────────────────────────────────
    RELEASES_API = 'https://api.github.com/repos/LaurensVR3/OpenLap/releases'

    def check_for_update(self) -> dict:
        """{newer, latest, url} from GitHub's releases, or {} when the check
        is switched off, offline, or fails. A pre-release (1.0.0-dev) also
        hears of newer pre-releases; a normal release only of normal ones.
        One unauthenticated GET of public release information; nothing about
        the user is sent."""
        if not self._config.check_updates:
            return {}
        import json
        import urllib.request
        from openlap._version import __version__
        pre = '-' in __version__
        url = self.RELEASES_API + ('?per_page=20' if pre else '/latest')
        try:
            req = urllib.request.Request(url, headers={
                'Accept': 'application/vnd.github+json', 'User-Agent': f'OpenLap/{__version__}'})
            with urllib.request.urlopen(req, timeout=5) as r:
                rel = json.load(r)
            if pre:
                rel = max(rel, key=lambda x: _version_key(x.get('tag_name') or ''), default={})
        except Exception:
            logger.debug('Update check failed', exc_info=True)
            return {}
        tag = str(rel.get('tag_name') or '')
        return {'newer': _version_key(tag) > _version_key(__version__),
                'latest': tag.lstrip('v'), 'url': rel.get('html_url') or ''}

    def open_url(self, url: str) -> None:
        """Open a web page in the system browser (release notes)."""
        if not str(url).startswith('https://'):
            return
        import webbrowser
        webbrowser.open(url)

    def open_folder(self, path: str) -> bool:
        """Show a folder (the export folder) in the system's file manager.
        Only an existing directory: never a file, so nothing is run."""
        import os
        import subprocess
        import sys
        path = os.path.abspath(str(path or ''))
        if not path or not os.path.isdir(path):
            return False
        try:
            if sys.platform == 'win32':
                os.startfile(path)  # noqa: S606 - a directory opens in Explorer
            elif sys.platform == 'darwin':
                subprocess.Popen(['open', path])
            else:
                subprocess.Popen(['xdg-open', path])
            return True
        except OSError:
            logger.debug('open_folder failed', exc_info=True)
            return False

    # ── About ──────────────────────────────────────────────────────────────────
    def get_about_info(self) -> dict:
        """Return diagnostic strings for the About section."""
        import sys
        from openlap.app_config import CONFIG_FILE
        from openlap._version import __version__
        return {
            'version': __version__,
            'python': f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}',
            'config': str(CONFIG_FILE),
        }

    # ── AIM DLL status ────────────────────────────────────────────────────────
    @staticmethod
    def _find_matlab_xrk_dll() -> str:
        """Search known install locations for the MatLabXRK*.dll reader.

        Shared by aim_dll_status() and convert_xrk_session() — both used to
        duplicate this search-path-construction + glob logic verbatim.
        Returns the first match found, or '' if none.
        """
        import glob as _glob, os
        from pathlib import Path
        from openlap.utils import _bundled_dirs
        # Persistent user directory is checked first so the DLL survives app rebuilds.
        search_dirs = [str(Path.home() / '.openlap')] + _bundled_dirs()
        for base in search_dirs:
            dlls = _glob.glob(os.path.join(base, 'MatLabXRK*.dll'))
            if dlls:
                return dlls[0]
        return ''

    def aim_dll_status(self) -> dict:
        """Return AIM XRK reader availability.

        Two readers exist:
          - Windows-only MatLabXRK DLL (downloaded from aim-sportline.com)
          - Cross-platform libxrk (PyPI; ships native wheels for win/mac/linux)
        Either one is sufficient for XRK conversion. Frontend uses
        `xrk_supported` to decide whether to show AIM-related UI.
        """
        import sys
        dll_path = self._find_matlab_xrk_dll()

        try:
            import libxrk  # noqa: F401
            libxrk_available = True
        except ImportError:
            libxrk_available = False

        return {
            'found': bool(dll_path),
            'path': dll_path,
            'libxrk_available': libxrk_available,
            'xrk_supported': bool(dll_path) or libxrk_available,
            'is_windows': sys.platform == 'win32',
        }

    def download_aim_dll(self) -> dict:
        """Download the AIM MatLabXRK DLL from aim-sportline.com in a background thread.
        Progress is pushed as openlap events: aim_dll_progress {value, message}, aim_dll_done {ok, message}."""
        import threading

        def _run():
            try:
                import sys, os
                from openlap.loaders.xrk_to_csv import _download_dll_urllib, _install_dll_from_zip, DLL_ZIP_URL
                self._push('aim_dll_progress', value=10, message='Connecting to aim-sportline.com…')
                data = _download_dll_urllib()
                if not data:
                    self._push('aim_dll_done', ok=False, message='Download failed — could not reach aim-sportline.com.')
                    return
                self._push('aim_dll_progress', value=70, message='Extracting DLL…')
                from pathlib import Path as _Path
                install_dir = str(_Path.home() / '.openlap')
                os.makedirs(install_dir, exist_ok=True)
                import io, zipfile, glob as _glob
                with zipfile.ZipFile(io.BytesIO(data)) as zf:
                    for entry in zf.namelist():
                        if not entry.lower().endswith('.dll'):
                            continue
                        local_name = os.path.basename(entry)
                        if not local_name:
                            continue
                        local_path = os.path.join(install_dir, local_name)
                        if os.path.isfile(local_path):
                            continue
                        with zf.open(entry) as src, open(local_path, 'wb') as dst:
                            dst.write(src.read())
                dlls = _glob.glob(os.path.join(install_dir, 'MatLabXRK*.dll'))
                if dlls:
                    self._push('aim_dll_progress', value=100, message='DLL installed.')
                    self._push('aim_dll_done', ok=True, message='MatLabXRK DLL installed — restart OpenLap to use AIM XRK conversion.')
                else:
                    self._push('aim_dll_done', ok=False, message='Zip downloaded but MatLabXRK DLL not found inside.')
            except Exception as e:
                self._push('aim_dll_done', ok=False, message=f'Error: {e}')

        threading.Thread(target=_run, daemon=True).start()

    # ── AIM XRK conversion ────────────────────────────────────────────────────
    def convert_xrk_session(self, csv_path: str) -> dict:
        """Convert a single AIM XRK file to CSV. csv_path is the expected CSV output path."""
        import os
        xrk_path = os.path.splitext(csv_path)[0]
        # Try common XRK extensions
        actual_xrk = None
        for ext in ('.xrk', '.xrz', '.drk', '.XRK', '.XRZ', '.DRK'):
            candidate = xrk_path + ext
            if os.path.isfile(candidate):
                actual_xrk = candidate
                break
        if not actual_xrk:
            return {'ok': False, 'error': 'XRK source file not found'}
        try:
            dll_path = self._find_matlab_xrk_dll()
            if dll_path:
                from openlap.loaders import xrk_to_csv as _xrk
                _xrk.xrk_to_csv(actual_xrk, csv_path, dll_path)
            else:
                from openlap.loaders.xrk_to_csv_libxrk import xrk_to_csv_libxrk
                xrk_to_csv_libxrk(actual_xrk, csv_path)
            return {'ok': True}
        except Exception as e:
            return {'ok': False, 'error': str(e)}
