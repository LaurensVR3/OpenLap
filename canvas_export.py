"""
canvas_export.py — Draw export overlays with the app's Canvas renderers.
=========================================================================
The gauges in an exported video are drawn by the same Canvas renderers as
the Overlay editor and the Telemetry player (ui/src/engine/gauges/), so the
export looks exactly like what was watched in the app. They draw a 2.7K
frame's gauges in 1–3 ms (the matplotlib plugins this replaced took
130–215 ms per frame per process). They run in a hidden window of the app:

    Python (this module)                     webview (export page + workers)
    ─────────────────────                    ────────────────────────────────────
    frame_gauges(): what each gauge   ──►    GET /next: a batch of frames
    shows, computed once, as before          each frame drawn by one of several
                                             Web Workers, in parallel
    rebuild the atlas, pipe it to     ◄──    POST /frame: the changed gauges'
    FFmpeg in order                          pixels, run-length encoded

What is sent:
  * Each gauge's data is sent in full once per export ("static"), then per
    frame only the keys that differ from that (history, value, position...).
    The track outlines a map draws are sent once, not with every frame.
  * A gauge whose data is the same as in the previous frame is not sent,
    drawn or returned at all: its pixels stay in Python's atlas.
  * Pixels come back as runs of identical pixels. A webview hands binary
    data to a local server at only 50–100 MB/s (measured on WebView2), and
    a raw 2.7K atlas is 12 MB a frame; gauge pixels are mostly long runs of
    one colour (transparent, a flat panel), about 250 KB a frame as runs.
  * Image (logo) gauges never change: Python draws them into the atlas once.

The page is served by this module's own HTTP server on 127.0.0.1 with a
per-session token, so the canvas is never tainted and nothing but the page,
its scripts and the export's own frames are served. The page and its
workers are a Vite build of ui/export.html (`npm run build:export`) in
export_page/, which the packaged backend bundles.
"""
from __future__ import annotations

import http.server
import json
import logging
import math
import os
import secrets
import socketserver
import threading
import urllib.parse
from typing import Callable, List, Optional

logger = logging.getLogger(__name__)

import sys

EXPORT_PAGE = os.path.join(getattr(sys, '_MEIPASS', None)     # a PyInstaller build
                           or os.path.dirname(os.path.abspath(__file__)), 'export_page')
# How long the page may take to open and ask for its first frames; after
# that an export fails with a message instead of waiting for frames.
STARTUP_TIMEOUT_S = 45.0

_TYPES = {'.js': 'text/javascript; charset=utf-8', '.html': 'text/html; charset=utf-8',
          '.css': 'text/css; charset=utf-8', '.map': 'application/json'}


def export_page_files() -> set:
    """The export page's served files ('export.html', 'assets/…'), or an
    empty set when export_page/ has not been built."""
    out = set()
    if os.path.isfile(os.path.join(EXPORT_PAGE, 'export.html')):
        out.add('export.html')
    assets = os.path.join(EXPORT_PAGE, 'assets')
    if os.path.isdir(assets):
        out |= {f'assets/{n}' for n in os.listdir(assets)
                if os.path.splitext(n)[1] in _TYPES}
    return out


_MISSING = object()


class CanvasRenderError(RuntimeError):
    pass


def _clean(obj):
    """JSON-safe copy: NaN/inf become None (JSON has neither), tuples lists."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {str(k): _clean(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_clean(v) for v in obj]
    if hasattr(obj, 'item'):            # numpy scalar
        return _clean(obj.item())
    return obj


class _Batch:
    def __init__(self, seq: int, msg: dict, n: int, renderer: 'CanvasRenderer'):
        self.seq = seq
        self.msg = msg                              # what the page is sent
        self.results: List[Optional[bytes]] = [None] * n
        self.left = n
        self.done = threading.Event()
        self.renderer = renderer
        self.error: Optional[str] = None            # the page failed: no frames will come
        import time
        self.t = {'submit': time.monotonic()}       # when it was submitted, fetched, ...

    def get(self, timeout: float = 120.0):
        """Each frame's atlas as raw RGBA, in order, as a generator: write
        each frame before taking the next (they share one buffer). Batches
        must be taken in submission order: a frame carries only the gauges
        that changed since the one before."""
        import time
        deadline = time.monotonic() + timeout
        while not self.done.wait(0.5):
            r = self.renderer
            if (r._page_seen is None and r._opened_at is not None
                    and time.monotonic() - r._opened_at > STARTUP_TIMEOUT_S):
                raise CanvasRenderError(
                    'The export window did not start, so the gauges could not be drawn. '
                    'Restart OpenLap and try again; see the log for details.')
            if time.monotonic() > deadline:
                break
        if not self.done.is_set():
            raise CanvasRenderError('The export page stopped drawing frames '
                                    f'({self.left} of batch {self.seq} never arrived).')
        if self.error:
            raise CanvasRenderError(f'The export page failed: {self.error}')
        return (self.renderer._apply(body) for body in self.results)


class CanvasRenderer:
    """A webview page that draws overlay atlases on request.

    open_window(url) is called once, on first use, to load the page in a
    webview (a hidden pywebview window in the app). Use:

        r.start_job(ctx)                         # per export (layout, atlas)
        b = r.submit([list(frame_gauges(ctx, f)) for f in frames])
        for rgba in b.get(): ffmpeg.stdin.write(rgba)
    """

    def __init__(self, open_window: Callable[[str], object]):
        self._open_window = open_window
        self._token = secrets.token_urlsafe(16)
        self._lock = threading.Condition()
        self._queue: List[_Batch] = []             # submitted, not yet fetched
        self._pending: dict = {}                   # seq → batch not yet complete
        self._seq = 0
        self._job = None                           # sent with the next batch
        self._job_id = 0
        self._static: dict = {}                    # gauge idx → (type, data) sent in full
        self._prev: dict = {}                      # gauge idx → (type, data) last frame
        self._atlas = None                         # numpy (h, w, 4): the current frame
        self._tiles = {}                           # gauge idx → tile dict
        self._window = None
        self._server = None
        self._files: set = set()                   # export page files served
        self._stats: list = []                     # finished batches' timestamps (pipeline_report)
        self._opened_at = None                     # monotonic time the page was opened
        self._page_seen = None                     # ... and it first asked for frames
        self.closed = False

    # ── lifecycle ─────────────────────────────────────────────────────────
    def _ensure_started(self):
        if self._server is None:
            self._files = export_page_files()
            if 'export.html' not in self._files:
                raise CanvasRenderError(
                    f'The export page is missing from {EXPORT_PAGE}: run `npm run build:export`.')
            handler = type('_H', (_Handler,), {'renderer': self})
            self._server = _Server(('127.0.0.1', 0), handler)
            threading.Thread(target=self._server.serve_forever, daemon=True,
                             name='canvas-export-http').start()
        if self._window is None:
            port = self._server.server_address[1]
            url = f'http://127.0.0.1:{port}/export.html?t={self._token}'
            if os.environ.get('CANVAS_DEBUG'):
                url += '&debug=1'
            if os.environ.get('CANVAS_WORKERS'):
                url += f"&workers={int(os.environ['CANVAS_WORKERS'])}"
            logger.info('canvas export: opening the export page')
            import time
            self._opened_at = time.monotonic()
            self._window = self._open_window(url) or True

    def close(self):
        """Stop serving and close the page's window (the app is closing)."""
        self.closed = True
        w, self._window = self._window, None
        if w is not None and hasattr(w, 'destroy'):
            try:
                w.destroy()
            except Exception:
                logger.debug('canvas export: closing the window failed', exc_info=True)
        with self._lock:
            self._lock.notify_all()
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None

    # ── per export ────────────────────────────────────────────────────────
    def pipeline_report(self) -> str:
        """Where the batches since the last call spent their time: waiting
        for the page to fetch them, and the page drawing them."""
        with self._lock:
            st, self._stats = self._stats, []
        if not st:
            return 'no batches'
        n = len(st)
        avg = lambda a, b: sum(t[b] - t[a] for t in st) / n * 1000
        return (f'{n} batches: waited for the page {avg("submit", "fetched"):.0f} ms, '
                f'first frame back {avg("fetched", "first"):.0f} ms, all back {avg("fetched", "done"):.0f} ms')

    def start_job(self, ctx: dict):
        """A new export: its atlas size and tiles. Forget what was sent."""
        import numpy as np
        self._ensure_started()
        with self._lock:
            self._job_id += 1
            self._static, self._prev = {}, {}
            aw, ah = ctx['atlas']
            self._atlas = np.zeros((ah, aw, 4), dtype=np.uint8)
            self._tiles = {t['idx']: t for t in ctx['tiles']}
            self._job = {'id': self._job_id,
                         'tiles': [{k: t[k] for k in ('idx', 'w', 'h')} for t in ctx['tiles']]}

    def submit(self, frames: list) -> _Batch:
        """frames: per frame, the list overlay_worker.frame_gauges() yielded.
        Returns a batch; its get() gives each frame's atlas."""
        static, out = {}, []
        for gauges in frames:
            items = []
            for idx, element, gtype, gd, gw, gh in gauges:
                if element == 'image':
                    self._draw_image_once(idx, gd, gw, gh)
                    continue
                gd = dict(gd)
                gd['theme'] = gd.pop('_theme', None) or gd.get('theme') or 'Dark'
                prev = self._prev.get(idx)
                self._prev[idx] = (gtype, gd)
                if prev is not None and prev[0] == gtype and prev[1] == gd:
                    continue                       # unchanged: keep its pixels
                base = self._static.get(idx)
                if base is None or base[0] != gtype:
                    self._static[idx] = (gtype, gd)
                    static[idx] = {'type': gtype, 'd': _clean(gd)}
                    diff = {}
                else:
                    diff = {k: v for k, v in gd.items() if base[1].get(k, _MISSING) != v}
                    for k in base[1].keys() - gd.keys():
                        diff[k] = None
                items.append({'idx': idx, 'd': _clean(diff)})
            out.append(items)
        with self._lock:
            self._seq += 1
            msg = {'seq': self._seq, 'frames': out}
            if static:
                msg['static'] = static
            b = _Batch(self._seq, msg, len(frames), self)
            self._queue.append(b)
            self._pending[b.seq] = b
            self._lock.notify_all()
        return b

    def _draw_image_once(self, idx, g, gw, gh):
        t = self._tiles.get(idx)
        if t is None or self._prev.get(idx) == ('Image', g):
            return
        self._prev[idx] = ('Image', g)
        from overlay_worker import _image_gauge
        img = _image_gauge(g, gw, gh)
        if img is not None:
            h, w = min(img.shape[0], t['h']), min(img.shape[1], t['w'])
            self._atlas[t['ay']:t['ay'] + h, t['ax']:t['ax'] + w] = img[:h, :w]

    def _decode(self, body: bytes) -> list:
        """One frame's tiles as [(tile, (h, w, 4) RGBA array)]. Runs on the
        HTTP thread that received the frame, so it overlaps with the export
        thread writing earlier frames to FFmpeg.

        body: uint32 header [n, idx0, words0, idx1, words1, ...] then each
        tile's runs, [count, rgba, count, rgba, ...] (see encodeRuns)."""
        import numpy as np
        words = np.frombuffer(body, dtype='<u4')
        n = int(words[0]) if words.size else 0
        pos, out = 1 + 2 * n, []
        for i in range(n):
            idx, count = int(words[1 + 2 * i]), int(words[2 + 2 * i])
            runs = words[pos:pos + count].reshape(-1, 2)
            pos += count
            t = self._tiles.get(idx)
            if t is None:
                continue
            px = np.repeat(runs[:, 1], runs[:, 0])
            if px.size != t['w'] * t['h']:
                raise CanvasRenderError(f'Gauge {idx}: {px.size} pixels for a '
                                        f"{t['w']}x{t['h']} tile")
            out.append((t, px.view(np.uint8).reshape(t['h'], t['w'], 4)))
        return out

    def _apply(self, tiles: list):
        """Write one frame's changed tiles into the atlas; return the atlas
        as a buffer (valid until the next call)."""
        if isinstance(tiles, CanvasRenderError):
            raise tiles
        for t, px in tiles:
            self._atlas[t['ay']:t['ay'] + t['h'], t['ax']:t['ax'] + t['w']] = px
        return memoryview(self._atlas).cast('B')

    # ── called by the HTTP handler ────────────────────────────────────────
    def _next_batch(self, wait: float) -> Optional[dict]:
        import time
        if self._page_seen is None:
            self._page_seen = time.monotonic()
            logger.info('canvas export: page ready after %.1f s', self._page_seen - (self._opened_at or self._page_seen))
        deadline = time.monotonic() + wait
        with self._lock:
            while not self._queue and not self.closed:
                left = deadline - time.monotonic()
                if left <= 0:
                    return None
                self._lock.wait(left)
            if self.closed:
                return None
            b = self._queue.pop(0)
            b.t['fetched'] = time.monotonic()
            msg = dict(b.msg)
            if self._job is not None:
                msg['job'] = self._job
                self._job = None
            return msg

    def _fail(self, message: str):
        """The page reported a failure it cannot recover from (a worker or
        the page itself crashed): fail every waiting batch now, instead of
        after get()'s timeout."""
        logger.error('canvas export page failed: %s', message)
        with self._lock:
            for b in list(self._pending.values()):
                b.error = message
                b.done.set()
            self._pending.clear()
            self._queue.clear()

    def _frame_result(self, seq: int, k: int, data: bytes):
        import time
        try:
            data = self._decode(data)
        except CanvasRenderError as e:
            data = e                               # raised in order, by _apply
        with self._lock:
            b = self._pending.get(seq)
            if b is None or not (0 <= k < len(b.results)) or b.results[k] is not None:
                return
            b.results[k] = data
            b.left -= 1
            b.t.setdefault('first', time.monotonic())
            if b.left == 0:
                self._pending.pop(seq, None)
                b.t['done'] = time.monotonic()
                self._stats.append(b.t)
                b.done.set()


class _Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


class _Handler(http.server.BaseHTTPRequestHandler):
    renderer: CanvasRenderer = None
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def _send(self, code: int, body: bytes, ctype: str = 'application/json'):
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def _authorised(self, q) -> bool:
        # The page carries the token in its own URL and sends it back; a
        # page from anywhere else cannot fetch frames or post pixels.
        return secrets.compare_digest(q.get('t', [''])[0], self.renderer._token)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        name = u.path.lstrip('/')
        if (name.startswith('assets/') or (name == 'export.html' and self._authorised(q))) \
                and name in self.renderer._files:
            with open(os.path.join(EXPORT_PAGE, *name.split('/')), 'rb') as f:
                return self._send(200, f.read(), _TYPES[os.path.splitext(name)[1]])
        if u.path == '/next' and self._authorised(q):
            msg = self.renderer._next_batch(wait=20.0)
            return self._send(200, json.dumps(msg or {'idle': True}).encode())
        self._send(404, b'{}')

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        n = int(self.headers.get('Content-Length', '0'))
        body = self.rfile.read(n) if n else b''
        if not self._authorised(q):
            return self._send(403, b'{}')
        if u.path == '/frame':
            self.renderer._frame_result(int(q['seq'][0]), int(q['k'][0]), body)
            return self._send(200, b'{}')
        if u.path == '/log':
            text = body.decode(errors='replace')[:2000]
            if q.get('fatal', ['0'])[0] == '1':
                self.renderer._fail(text)
            else:
                logger.warning('canvas export page: %s', text)
            return self._send(200, b'{}')
        self._send(404, b'{}')


# ── The app's renderer: a hidden window of the app (host.py), opened on first use

_APP_RENDERER: Optional[CanvasRenderer] = None
_APP_LOCK = threading.Lock()


def app_renderer() -> CanvasRenderer:
    """The app-wide renderer, in a hidden window of the running app."""
    global _APP_RENDERER
    with _APP_LOCK:
        if _APP_RENDERER is None:
            def open_window(url):
                from host import get_host
                return get_host().open_window(url, title='OpenLap export', hidden=True,
                                              width=400, height=300)
            _APP_RENDERER = CanvasRenderer(open_window)
        return _APP_RENDERER


def shutdown():
    """Close the app's export window, if one was opened: called when the
    main window closes, so a hidden window does not keep the app running."""
    global _APP_RENDERER
    with _APP_LOCK:
        r, _APP_RENDERER = _APP_RENDERER, None
    if r is not None:
        r.close()
