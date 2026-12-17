"""
openlap/server/ipc.py — The backend as a sidecar: the UI's calls in, results and
events out, one JSON message per line on stdin/stdout.

    app → backend   {"kind": "call", "id": 7, "method": "get_laps", "args": ["C:/x.csv"]}
    backend → app   {"kind": "result", "id": 7, "ok": true, "result": [...]}
                    {"kind": "result", "id": 7, "ok": false,
                     "error": {"name": "ValueError", "message": "..."}}
    backend → app   {"kind": "event", "payload": {"type": "export_progress", ...}}
    backend → app   {"kind": "ready", "version": "1.0.0"}
    app → backend   {"kind": "shutdown"}

Host requests and replies (windows, dialogs) share the channel: see openlap/server/host.py.

Any public method of BackendAPI (no leading underscore) can be called,
with positional arguments, each call on its own thread so a slow one (a
scan) never holds up the others.

stdout carries only this protocol. protect_stdout() keeps the real stdout
for it and points file descriptor 1 and sys.stdout at stderr, so a stray
print() or a child process that inherits stdout (FFmpeg) cannot write into
the middle of a message. protect_stdin() does the same for stdin (see there
for the Windows hang it prevents).
"""
from __future__ import annotations

import dataclasses
import datetime
import json
import logging
import math
import os
import sys
import threading
import traceback
from pathlib import PurePath
from typing import IO, Any, Callable, Optional

logger = logging.getLogger(__name__)


# ── Serialisation ─────────────────────────────────────────────────────────────
def _plain(obj):
    """What json.dumps cannot serialise, as JSON values."""
    if dataclasses.is_dataclass(obj) and not isinstance(obj, type):
        return dataclasses.asdict(obj)
    if isinstance(obj, (set, frozenset, tuple)):
        return list(obj)
    if isinstance(obj, PurePath):
        return str(obj)
    if isinstance(obj, (datetime.datetime, datetime.date)):
        return obj.isoformat()
    if hasattr(obj, 'tolist'):            # numpy array or scalar
        return obj.tolist()
    if hasattr(obj, 'item'):
        return obj.item()
    raise TypeError(f'{type(obj).__name__} is not JSON serialisable')


def _finite(obj):
    """A copy with NaN and ±inf as None: JSON has neither, and JSON.parse
    rejects the NaN tokens Python would write."""
    if isinstance(obj, float):
        return obj if math.isfinite(obj) else None
    if isinstance(obj, dict):
        return {k: _finite(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_finite(v) for v in obj]
    return obj


def dumps(obj) -> str:
    """One message as a line of JSON. The fast path is plain json.dumps;
    only a payload that contains NaN/inf is walked to replace them."""
    try:
        return json.dumps(obj, default=_plain, allow_nan=False, separators=(',', ':'))
    except ValueError:
        plain = json.loads(json.dumps(obj, default=_plain))
        return json.dumps(_finite(plain), allow_nan=False, separators=(',', ':'))


# ── stdin / stdout ────────────────────────────────────────────────────────────
def _set_std_handle(which: int, fd: int) -> None:
    """Point a Windows standard handle (-10 input, -11 output) at *fd*:
    os.dup2 moves the file descriptor, not always the process's handle."""
    if sys.platform != 'win32':
        return
    import ctypes
    import msvcrt
    from ctypes import wintypes
    set_std = ctypes.windll.kernel32.SetStdHandle
    set_std.argtypes = (wintypes.DWORD, wintypes.HANDLE)
    set_std.restype = wintypes.BOOL
    set_std(which & 0xFFFFFFFF, msvcrt.get_osfhandle(fd))


def protect_stdin() -> IO[bytes]:
    """The protocol's own input; fd 0 and the standard input handle now read
    the null device.

    On Windows a thread blocked reading a pipe holds the pipe: anything else
    that touches it waits until the read returns. Every DLL linked with the
    static C runtime asks the type of the standard handles as it loads, so
    importing an extension module (numpy, scipy, PIL) while the reader waits
    for the app's next message hung until that message came. The reader now
    has a handle of its own that nothing else touches; a child process
    (FFmpeg) can no longer read the protocol either."""
    proto_fd = os.dup(0)
    null_fd = os.open(os.devnull, os.O_RDONLY)
    os.dup2(null_fd, 0)
    os.close(null_fd)
    _set_std_handle(-10, 0)
    return os.fdopen(proto_fd, 'rb')


def protect_stdout() -> IO[bytes]:
    """The protocol's own stream; fd 1 and sys.stdout now go to stderr."""
    sys.stdout.flush()
    proto_fd = os.dup(1)
    os.dup2(2, 1)
    _set_std_handle(-11, 1)
    sys.stdout = sys.stderr
    return os.fdopen(proto_fd, 'wb', buffering=0)


# ── Server ───────────────────────────────────────────────────────────────────
class IpcServer:
    """Serves *api* over *inp* / *out* (binary streams)."""

    def __init__(self, api, inp: IO[bytes], out: IO[bytes],
                 on_host_message: Optional[Callable[[dict], None]] = None):
        self.api = api
        self._in = inp
        self._out = out
        self._write_lock = threading.Lock()
        self.on_host_message = on_host_message
        self._stopped = threading.Event()

    def send(self, msg: dict) -> None:
        line = (dumps(msg) + '\n').encode('utf-8')
        with self._write_lock:
            self._out.write(line)
            self._out.flush()

    # ── dispatch ──────────────────────────────────────────────────────────
    def _method(self, name):
        if not isinstance(name, str) or not name or name.startswith('_'):
            return None
        fn = getattr(self.api, name, None)
        return fn if callable(fn) else None

    def _run(self, cid, name, args) -> None:
        try:
            fn = self._method(name)
            if fn is None:
                raise AttributeError(f'No such API method: {name!r}')
            result = fn(*args)
            reply = {'kind': 'result', 'id': cid, 'ok': True, 'result': result}
            try:
                self.send(reply)
                return
            except TypeError as e:          # result not serialisable
                raise TypeError(f'{name}: {e}') from e
        except Exception as e:
            logger.error('API call %s failed:\n%s', name, traceback.format_exc())
            self.send({'kind': 'result', 'id': cid, 'ok': False,
                       'error': {'name': type(e).__name__, 'message': str(e)}})

    def handle(self, msg: dict) -> None:
        kind = msg.get('kind')
        if kind == 'call':
            args = msg.get('args') or []
            if not isinstance(args, list):
                args = [args]
            threading.Thread(target=self._run, args=(msg.get('id'), msg.get('method'), args),
                             daemon=True, name=f"api-{msg.get('method')}").start()
        elif kind == 'shutdown':
            self._stopped.set()
        elif kind in ('reply', 'window_closed'):
            if self.on_host_message:
                self.on_host_message(msg)
        else:
            logger.warning('ipc: unknown message kind %r', kind)

    def serve(self) -> None:
        """Until stdin closes or the app says shutdown."""
        from openlap._version import __version__
        self.send({'kind': 'ready', 'version': __version__, 'pid': os.getpid()})
        for raw in self._in:
            line = raw.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                logger.warning('ipc: not JSON: %.200r', line)
                continue
            if isinstance(msg, dict):
                self.handle(msg)
            if self._stopped.is_set():
                break


def serve_stdio() -> int:
    """`--serve`: run the API for the app over stdin/stdout."""
    from openlap.server import host as host_mod
    out = protect_stdout()
    inp = protect_stdin()
    from openlap.api.backend import BackendAPI
    api = BackendAPI()
    server = IpcServer(api, inp, out)
    stdio_host = host_mod.StdioHost(server.send)
    server.on_host_message = stdio_host.on_message
    host_mod.set_host(stdio_host)
    logger.info('backend serving over stdio (pid %d)', os.getpid())
    try:
        server.serve()
    finally:
        logger.info('backend shutting down')
        stdio_host.shutdown()
        _shutdown_windows()
    return 0


def _shutdown_windows() -> None:
    from openlap.export import canvas_export
    from openlap.online import racebox_downloader
    for mod in (canvas_export, racebox_downloader):
        try:
            mod.shutdown()
        except Exception:
            logger.debug('%s.shutdown failed', mod.__name__, exc_info=True)


def self_test_stdio(argv: list) -> int:
    """`--self-test` started by the app (OPENLAP_HOST=stdio): the build
    check runs here while the app hosts the windows it opens (the export
    page). The app exits with the returned code."""
    from openlap.server import host as host_mod
    from openlap import self_test
    out = protect_stdout()
    server = IpcServer(None, protect_stdin(), out)
    stdio_host = host_mod.StdioHost(server.send)
    server.on_host_message = stdio_host.on_message
    host_mod.set_host(stdio_host)
    threading.Thread(target=server.serve, daemon=True, name='ipc-self-test').start()
    try:
        return self_test.run(argv)
    finally:
        stdio_host.shutdown()


# ── Development bridge: the same API over HTTP, for the UI in a browser ──────
DEV_ORIGINS = ('http://127.0.0.1:1420', 'http://localhost:1420')


class _DevHost:
    """Host for the browser bridge: events go to every /events stream; no
    windows; dialogs through tkinter where available."""

    def __init__(self):
        import queue
        self._queues: list = []
        self._lock = threading.Lock()
        self._queue_cls = queue.Queue

    def subscribe(self):
        q = self._queue_cls()
        with self._lock:
            self._queues.append(q)
        return q

    def unsubscribe(self, q):
        with self._lock:
            if q in self._queues:
                self._queues.remove(q)

    def emit(self, payload):
        with self._lock:
            qs = list(self._queues)
        for q in qs:
            q.put(payload)

    def open_window(self, *a, **kw):
        from openlap.server.host import HostError
        raise HostError('Windows need the OpenLap app; the browser bridge cannot open them.')

    def _tk(self, fn):
        try:
            import tkinter
            from tkinter import filedialog, messagebox  # noqa: F401
            root = tkinter.Tk()
            root.withdraw()
            root.attributes('-topmost', True)
            try:
                return fn(root)
            finally:
                root.destroy()
        except Exception:
            logger.debug('dev dialog failed', exc_info=True)
            return None

    def pick_folder(self, start_dir=''):
        from tkinter import filedialog
        return self._tk(lambda r: filedialog.askdirectory(parent=r, initialdir=start_dir or None) or None)

    def pick_file(self, filters=None, start_dir=''):
        from tkinter import filedialog
        from openlap.server.host import parse_filters
        types = [(f['name'], ' '.join(f'*.{e}' for e in f['extensions'])) for f in parse_filters(filters)]
        return self._tk(lambda r: filedialog.askopenfilename(
            parent=r, initialdir=start_dir or None, filetypes=types or [('All files', '*.*')]) or None)

    def confirm(self, title, message):
        from tkinter import messagebox
        return bool(self._tk(lambda r: messagebox.askokcancel(title, message, parent=r)))


def serve_http(port: int = 8765) -> int:
    """`--serve-http [port]`: development only. The React UI in a
    browser (`npm run dev`) calls the API with POST /rpc and receives events
    from GET /events (Server-Sent Events). Bound to 127.0.0.1; answers only
    the Vite dev server's origin, and every call needs a custom header, so
    another web page cannot call it."""
    from openlap.api.backend import BackendAPI
    httpd = make_http_server(BackendAPI(), port)
    logger.info('development bridge on http://127.0.0.1:%d', port)
    print(f'OpenLap backend (development bridge) on http://127.0.0.1:{port}', file=sys.stderr)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


def make_http_server(api, port: int = 0):
    """The development bridge's server for *api* (not started); sets the
    host so backend events reach the /events streams."""
    import http.server
    import queue
    from openlap.server import host as host_mod
    from openlap._version import __version__
    from openlap.api.common import _ThreadingHTTPServer

    dev_host = _DevHost()
    host_mod.set_host(dev_host)
    server_ref = IpcServer(api, None, None)

    class Handler(http.server.BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def log_message(self, *a):
            pass

        def _cors(self):
            origin = self.headers.get('Origin', '')
            if origin in DEV_ORIGINS:
                self.send_header('Access-Control-Allow-Origin', origin)
                self.send_header('Vary', 'Origin')

        def do_OPTIONS(self):
            if self.headers.get('Origin', '') not in DEV_ORIGINS:
                self.send_response(403)
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
            self.send_response(204)
            self._cors()
            self.send_header('Access-Control-Allow-Methods', 'POST, GET, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-OpenLap')
            self.send_header('Content-Length', '0')
            self.end_headers()

        def do_POST(self):
            # Read the body even of a refused call: closing a connection with
            # unread data resets it, and the client may never see the 403.
            body_in = self.rfile.read(int(self.headers.get('Content-Length', '0')))
            if self.path != '/rpc' or self.headers.get('X-OpenLap') != '1':
                self.send_response(403)
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
            try:
                req = json.loads(body_in or b'{}')
                fn = server_ref._method(req.get('method'))
                if fn is None:
                    raise AttributeError(f"No such API method: {req.get('method')!r}")
                body = {'ok': True, 'result': fn(*(req.get('args') or []))}
                data = dumps(body).encode()
            except Exception as e:
                logger.error('dev rpc %s failed:\n%s', self.path, traceback.format_exc())
                data = dumps({'ok': False, 'error': {'name': type(e).__name__, 'message': str(e)}}).encode()
            self.send_response(200)
            self._cors()
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path != '/events' or self.headers.get('Origin', '') not in DEV_ORIGINS:
                self.send_response(404)
                self.send_header('Content-Length', '0')
                self.end_headers()
                return
            self.send_response(200)
            self._cors()
            self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Cache-Control', 'no-cache')
            self.end_headers()
            q = dev_host.subscribe()
            try:
                self.wfile.write(f'event: ready\ndata: {json.dumps({"version": __version__})}\n\n'.encode())
                self.wfile.flush()
                while True:
                    try:
                        payload = q.get(timeout=15)
                        self.wfile.write(f'data: {dumps(payload)}\n\n'.encode())
                    except queue.Empty:
                        self.wfile.write(b': ping\n\n')
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                dev_host.unsubscribe(q)

    return _ThreadingHTTPServer(('127.0.0.1', port), Handler)
