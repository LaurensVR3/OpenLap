"""
openlap/api/common.py — Helpers shared by backend.py and its mixins: the local
video/image file server and its allow-list of paths, and small parsers.
"""
from __future__ import annotations

import http.server
import logging
import mimetypes
import os
import re
import socketserver
import threading
import urllib.parse
from typing import Optional


logger = logging.getLogger(__name__)

from openlap.library.session_scanner import VIDEO_EXTENSIONS as _VIDEO_EXTS, IMAGE_EXTENSIONS as _IMAGE_EXTS
# The local file server serves videos (Data/Overlay preview) and images
# (Image/Logo gauge preview) — nothing else, and only paths the app itself
# resolved or the user picked (see _register_known_video_path).
_ALLOWED_MEDIA_EXTENSIONS = frozenset(_VIDEO_EXTS | _IMAGE_EXTS)


def _dialog_start_dir(path: str) -> str:
    """Resolve a best-effort starting directory for a file/folder picker from
    a caller-supplied path (a folder, a file, or empty/missing). Falls back
    to '' (the dialog's own default) rather than guessing when nothing
    usable is found."""
    if not path:
        return ''
    if os.path.isdir(path):
        return path
    parent = os.path.dirname(path)
    return parent if os.path.isdir(parent) else ''

# OSM way ids surfaced by track_map_cache.fetch_candidates() are always plain
# (positive) integers — the Overpass query in that module only ever queries
# `way(...)`, never `relation(...)`, for the candidate list. A leading '-' is
# allowed anyway purely as defense in depth (some OSM tooling mints negative
# synthetic ids for relations) even though this codebase never produces one.
_VALID_OSM_ID_RE = re.compile(r'^-?\d+$')

AUTO_SYNC_WORKERS = 2   # concurrent ffmpeg decodes — kept modest, CPU-heavy work

# Version of what get_session_meta() derives from a file (lap count, best
# lap). Cached entries are keyed on the file's size and date, which do not
# change when OpenLap's lap logic does: bump this whenever it changes, or an
# update keeps listing the old numbers for every unchanged file.
_META_VERSION = 3


def _version_key(v: str) -> tuple:
    """A version as something to compare: 'v0.3.10' -> (0, 3, 10, 2, 0).
    Pre-releases sort before their release, in the order they are made:
    1.0.0-dev < 1.0.0-rc1 (or -rc) < 1.0.0. () when it is not a version."""
    m = re.match(r'v?(\d+(?:\.\d+)*)(?:-?([a-z]+)\.?(\d*))?', str(v).strip().lower())
    if not m:
        return ()
    nums = tuple(int(x) for x in m.group(1).split('.'))
    stage = 2 if not m.group(2) else 1 if m.group(2) == 'rc' else 0
    return (nums + (0, 0, 0))[:max(3, len(nums))] + (stage, int(m.group(3) or 0))


def _positive_int(v) -> Optional[int]:
    try:
        n = int(v)
    except (TypeError, ValueError):
        return None
    return n if n > 0 else None


def _positive_float(v) -> Optional[float]:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f > 0 else None

# Paths this running app instance has itself resolved via session-scanning,
# manual video assignment, or camera-folder linking. The video server only
# ever serves a path that both (a) matches the extension whitelist and
# (b) appears in this set — so an arbitrary cross-origin fetch() from some
# unrelated site open in the user's regular browser can't use the local
# video-server port as a generic "read any file the attacker can name" oracle;
# it can only read files OpenLap itself already discovered/linked.
_known_video_paths: set = set()
_known_video_paths_lock = threading.Lock()


def _norm_video_path(path: str) -> str:
    return os.path.normcase(os.path.abspath(path))


def _register_known_video_path(path: str) -> None:
    if not path:
        return
    try:
        norm = _norm_video_path(path)
    except Exception:
        return
    with _known_video_paths_lock:
        _known_video_paths.add(norm)


def _is_known_video_path(path: str) -> bool:
    try:
        norm = _norm_video_path(path)
    except Exception:
        return False
    with _known_video_paths_lock:
        return norm in _known_video_paths


class _ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    """HTTPServer that handles each connection on its own thread.

    Browsers routinely open several overlapping range requests while
    buffering/seeking; the plain single-threaded HTTPServer serializes them,
    which can stall playback. daemon_threads=True so these never block
    process exit.
    """
    daemon_threads = True


class _VideoFileHandler(http.server.BaseHTTPRequestHandler):
    """Minimal HTTP handler that serves arbitrary local files with range support.

    The URL path is the absolute file path with forward slashes, e.g.
    /C:/Videos/race.mp4  → opens C:/Videos/race.mp4 on Windows.
    """

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        params = urllib.parse.parse_qs(parsed.query)
        if 'f' in params:
            # Path delivered as ?f=<url-encoded Windows path> — no slash mangling
            raw = params['f'][0]
        else:
            # Legacy fallback: path embedded in URL path (only works for local C:/ paths)
            raw = urllib.parse.unquote(parsed.path)
            if raw.startswith('/') and len(raw) > 2 and raw[2] == ':':
                raw = raw[1:]

        # Security: only serve recognised video extensions to prevent path traversal
        ext = os.path.splitext(raw)[1].lower()
        if ext not in _ALLOWED_MEDIA_EXTENSIONS:
            logger.warning('VideoServer 403: disallowed extension %s for %s', ext, raw)
            self.send_error(403, 'Forbidden')
            return

        # Security: only serve paths the app itself has resolved (matched session
        # videos, manually-assigned videos, linked camera-folder clips) — not any
        # arbitrary path a caller can name. See _register_known_video_path().
        if not _is_known_video_path(raw):
            logger.warning('VideoServer 403: unrecognised path %s', raw)
            self.send_error(403, 'Forbidden')
            return

        logger.debug('VideoServer GET %s → %s (exists=%s)', self.path, raw, os.path.isfile(raw))
        if not os.path.isfile(raw):
            logger.warning('VideoServer 404: %s', raw)
            self.send_error(404, 'File not found')
            return
        size  = os.path.getsize(raw)
        mime  = mimetypes.guess_type(raw)[0] or 'application/octet-stream'
        rng   = self.headers.get('Range', '')
        if rng:
            try:
                spec = rng.replace('bytes=', '')
                if spec.startswith('-'):
                    # Suffix form per RFC 7233, e.g. "bytes=-500" → last 500
                    # bytes of the file (start is NOT byte offset 0 here).
                    suffix_len = int(spec[1:])
                    if suffix_len <= 0:
                        raise ValueError('non-positive suffix length')
                    start = max(0, size - suffix_len)
                    end   = size - 1
                else:
                    parts = spec.split('-')
                    start = int(parts[0]) if parts[0] else 0
                    end   = int(parts[1]) if len(parts) > 1 and parts[1] else size - 1
            except (ValueError, IndexError):
                self.send_error(400, 'Invalid Range header')
                return
            end = min(end, size - 1)
            if start < 0 or start > end or start >= size:
                self.send_error(416, 'Range Not Satisfiable')
                return
            length = end - start + 1
            self.send_response(206)
            self.send_header('Content-Range', f'bytes {start}-{end}/{size}')
        else:
            start, end, length = 0, size - 1, size
            self.send_response(200)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(length))
        self.send_header('Accept-Ranges', 'bytes')
        # No Access-Control-Allow-Origin header: a same-origin <video src="...">
        # request to this exact 127.0.0.1:PORT origin does not need CORS headers
        # at all, and omitting it means a cross-origin fetch() from some other
        # site open in the user's browser gets an opaque response it cannot read.
        self.end_headers()
        try:
            with open(raw, 'rb') as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(65536, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *args):
        pass  # suppress server logs
