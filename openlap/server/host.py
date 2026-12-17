"""
openlap/server/host.py — What the backend asks of the app that hosts it: windows, dialogs,
and pushing events to the UI.

OpenLap runs this Python code as a sidecar of a Tauri (Rust) app. The
backend cannot open windows itself, so it asks the host over the same
stdio channel that carries the UI's calls (see openlap/server/ipc.py):

    Python → host   {"kind": "host", "id": "h3", "op": "open_window", "args": {...}}
    host → Python   {"kind": "reply", "id": "h3", "ok": true, "result": {...}}
    host → Python   {"kind": "window_closed", "window": "w1"}

Ops: open_window {url, title, hidden, width, height} → {"window": id};
eval {window, script} → the script's value (a promise is awaited);
show / hide / close {window}; pick_folder {start_dir} → path or null;
pick_file {filters: [{name, extensions}], start_dir} → path or null;
confirm {title, message} → bool.

A HostWindow is the backend's handle on a window it opened: evaluate_js,
show, hide, destroy, events.closed (canvas_export and racebox_downloader
use them).

Without a host (tests, a backend run on its own) NullHost answers: no
windows, no dialogs, events dropped.
"""
from __future__ import annotations

import itertools
import logging
import re
import threading
from typing import Any, Callable, Dict, List, Optional

logger = logging.getLogger(__name__)

# How long the host may take to answer. Dialogs wait for the user.
REQUEST_TIMEOUT_S = 30.0
EVAL_TIMEOUT_S = 10.0
DIALOG_TIMEOUT_S = None          # no limit: the user may take their time


class HostError(RuntimeError):
    """The host refused or failed a request, or there is no host."""


class _Signal:
    """An event: `sig += handler`, handlers run on set()."""

    def __init__(self):
        self._handlers: List[Callable[[], Any]] = []

    def __iadd__(self, handler):
        self._handlers.append(handler)
        return self

    def __isub__(self, handler):
        if handler in self._handlers:
            self._handlers.remove(handler)
        return self

    def set(self):
        for h in list(self._handlers):
            try:
                h()
            except Exception:
                logger.exception('window closed handler failed')


class _WindowEvents:
    def __init__(self):
        self.closed = _Signal()


def parse_filters(filters) -> List[dict]:
    """File type strings ('Video Files (*.mp4;*.mov)') as
    [{name, extensions}] for the host's dialog."""
    out = []
    for f in filters or []:
        if isinstance(f, dict):
            out.append({'name': str(f.get('name', '')),
                        'extensions': [str(e).lstrip('.') for e in f.get('extensions', [])]})
            continue
        s = str(f)
        exts = re.findall(r'\*\.([A-Za-z0-9_]+)', s)
        name = s.split('(')[0].strip() or 'Files'
        if exts:
            out.append({'name': name, 'extensions': exts})
    return out


class Host:
    """No host: no windows or dialogs; events are dropped."""

    def open_window(self, url: str, title: str = 'OpenLap', hidden: bool = True,
                    width: Optional[int] = None, height: Optional[int] = None) -> 'HostWindow':
        raise HostError('No window host: run OpenLap through its app, not the backend alone.')

    def pick_folder(self, start_dir: str = '') -> Optional[str]:
        return None

    def pick_file(self, filters=None, start_dir: str = '') -> Optional[str]:
        return None

    def confirm(self, title: str, message: str) -> bool:
        return False

    def emit(self, payload: dict) -> None:
        pass


NullHost = Host


class HostWindow:
    """A window the host opened for the backend."""

    def __init__(self, host: 'StdioHost', window_id: str):
        self._host = host
        self.id = window_id
        self.events = _WindowEvents()
        self.closed = False

    def evaluate_js(self, script: str, timeout: float = EVAL_TIMEOUT_S):
        if self.closed:
            raise HostError('The window was closed.')
        return self._host.request('eval', {'window': self.id, 'script': script}, timeout)

    def show(self):
        self._host.request('show', {'window': self.id})

    def hide(self):
        self._host.request('hide', {'window': self.id})

    def destroy(self):
        if self.closed:
            return
        try:
            self._host.request('close', {'window': self.id}, timeout=5.0)
        except HostError:
            logger.debug('closing window %s failed', self.id, exc_info=True)
        self._host._closed(self.id)


class StdioHost(Host):
    """The Tauri app, over the sidecar's stdio. *send* writes one message
    (a dict) to the host; the IPC server hands every host message to
    on_message()."""

    def __init__(self, send: Callable[[dict], None]):
        self._send = send
        self._ids = itertools.count(1)
        self._lock = threading.Lock()
        self._pending: Dict[str, list] = {}       # id → [Event, reply]
        self._windows: Dict[str, HostWindow] = {}
        self.closed = False

    # ── requests ──────────────────────────────────────────────────────────
    def request(self, op: str, args: dict, timeout: Optional[float] = REQUEST_TIMEOUT_S):
        if self.closed:
            raise HostError('The app is closing.')
        rid = f'h{next(self._ids)}'
        slot = [threading.Event(), None]
        with self._lock:
            self._pending[rid] = slot
        try:
            self._send({'kind': 'host', 'id': rid, 'op': op, 'args': args})
            if not slot[0].wait(timeout):
                raise HostError(f'The app did not answer "{op}" in time.')
        finally:
            with self._lock:
                self._pending.pop(rid, None)
        reply = slot[1] or {}
        if not reply.get('ok'):
            raise HostError(str(reply.get('error') or f'"{op}" failed'))
        return reply.get('result')

    def on_message(self, msg: dict) -> None:
        kind = msg.get('kind')
        if kind == 'reply':
            with self._lock:
                slot = self._pending.get(str(msg.get('id')))
            if slot is None:
                logger.debug('host reply for unknown request %s', msg.get('id'))
                return
            slot[1] = msg
            slot[0].set()
        elif kind == 'window_closed':
            self._closed(str(msg.get('window')))

    def shutdown(self) -> None:
        """The app is going away: fail every wait, close every window."""
        self.closed = True
        with self._lock:
            pending = list(self._pending.values())
            windows = list(self._windows)
        for slot in pending:
            slot[1] = {'ok': False, 'error': 'The app is closing.'}
            slot[0].set()
        for wid in windows:
            self._closed(wid)

    def _closed(self, window_id: str) -> None:
        with self._lock:
            w = self._windows.pop(window_id, None)
        if w is not None and not w.closed:
            w.closed = True
            w.events.closed.set()

    # ── Host ──────────────────────────────────────────────────────────────
    def open_window(self, url, title='OpenLap', hidden=True, width=None, height=None):
        res = self.request('open_window', {'url': url, 'title': title, 'hidden': bool(hidden),
                                           'width': width, 'height': height})
        wid = str((res or {}).get('window') or '')
        if not wid:
            raise HostError('The app did not open the window.')
        w = HostWindow(self, wid)
        with self._lock:
            self._windows[wid] = w
        return w

    def pick_folder(self, start_dir=''):
        return self.request('pick_folder', {'start_dir': start_dir or ''}, DIALOG_TIMEOUT_S)

    def pick_file(self, filters=None, start_dir=''):
        return self.request('pick_file', {'filters': parse_filters(filters),
                                          'start_dir': start_dir or ''}, DIALOG_TIMEOUT_S)

    def confirm(self, title, message):
        return bool(self.request('confirm', {'title': title, 'message': message},
                                 DIALOG_TIMEOUT_S))

    def emit(self, payload):
        try:
            self._send({'kind': 'event', 'payload': payload})
        except Exception:
            logger.debug('event not sent', exc_info=True)


_host: Host = Host()


def get_host() -> Host:
    return _host


def set_host(host: Host) -> None:
    global _host
    _host = host
