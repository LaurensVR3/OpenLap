"""
ipc_server.py — The backend as a sidecar: the UI's calls in, results and
events out, one JSON message per line on stdin/stdout.

    app → backend   {"kind": "call", "id": 7, "method": "get_laps", "args": ["C:/x.csv"]}
    backend → app   {"kind": "result", "id": 7, "ok": true, "result": [...]}
                    {"kind": "result", "id": 7, "ok": false,
                     "error": {"name": "ValueError", "message": "..."}}
    backend → app   {"kind": "event", "payload": {"type": "export_progress", ...}}
    backend → app   {"kind": "ready", "version": "2.0.0"}
    app → backend   {"kind": "shutdown"}

Host requests and replies (windows, dialogs) share the channel: see host.py.

Calls behave as they did under pywebview: any public method of WebviewAPI
(no leading underscore), positional arguments, each call on its own thread
so a slow one (a scan) never holds up the others.

stdout carries only this protocol. protect_stdout() keeps the real stdout
for it and points file descriptor 1 and sys.stdout at stderr, so a stray
print() or a child process that inherits stdout (FFmpeg) cannot write into
the middle of a message.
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


# ── stdout ───────────────────────────────────────────────────────────────────
def protect_stdout() -> IO[bytes]:
    """The protocol's own stream; fd 1 and sys.stdout now go to stderr."""
    sys.stdout.flush()
    proto_fd = os.dup(1)
    os.dup2(2, 1)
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
        from _version import __version__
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
    """`main.py --serve`: run the API for the app over stdin/stdout."""
    import host as host_mod
    out = protect_stdout()
    inp = sys.stdin.buffer
    from webview_api import WebviewAPI
    api = WebviewAPI()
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
    for mod in ('canvas_export', 'racebox_downloader'):
        try:
            __import__(mod).shutdown()
        except Exception:
            logger.debug('%s.shutdown failed', mod, exc_info=True)


def self_test_stdio(argv: list) -> int:
    """`--self-test` started by the app (OPENLAP_HOST=stdio): the build
    check runs here while the app hosts the windows it opens (the export
    page). The app exits with the returned code."""
    import host as host_mod
    import self_test
    out = protect_stdout()
    server = IpcServer(None, sys.stdin.buffer, out)
    stdio_host = host_mod.StdioHost(server.send)
    server.on_host_message = stdio_host.on_message
    host_mod.set_host(stdio_host)
    threading.Thread(target=server.serve, daemon=True, name='ipc-self-test').start()
    try:
        return self_test.run(argv)
    finally:
        stdio_host.shutdown()
