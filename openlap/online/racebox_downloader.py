"""
openlap/online/racebox_downloader.py — download sessions from the RaceBox cloud (racebox.pro)
==============================================================================
Everything runs inside a window of the app itself (opened by the host,
openlap/server/host.py: WebView2 on Windows), on racebox.pro. racebox.pro guards its login
form with Cloudflare Turnstile, which rejects automated browsers
(Playwright's `navigator.webdriver`, CDP); an app window is an ordinary
browser, so it passes, and its cookies persist with the app's own web
storage, so one login lasts until racebox.pro ends it.

The window stays hidden unless racebox.pro asks for a login: then it is shown
for the user to log in, and hidden again once they have. The session list is
read from the page, and each CSV is fetched by the page itself (same origin,
the browser's own cookies) and read back in chunks.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable, List, Optional

logger = logging.getLogger(__name__)

_SAFE_ID_RE = re.compile(r'[^\w-]')


def _sanitize_source_id(raw: str) -> str:
    """Restrict a scraped session id to a safe filename component.

    `sid` is parsed straight out of an <a href="/session/...?..."> scraped
    from racebox.pro's session list — it's used directly to build a local
    file path (dest_path()) and a download URL, so a compromised response
    could otherwise smuggle path-traversal characters (`../`, an absolute
    path prefix, etc.) into a filesystem write.
    """
    return _SAFE_ID_RE.sub('_', raw)[:128]


RACEBOX_BASE     = "https://www.racebox.pro"
RACEBOX_SESSIONS = f"{RACEBOX_BASE}/webapp/sessions?empty=0&type=track"
LOGIN_PATH       = "/webapp/login"

EXPORT_SETTINGS = {
    "csvFormat":                   "custom",
    "timeFormat":                  "utc",
    "speedFormat":                 "kph",
    "altitudeFormat":              "m",
    "newLineFormat":               "crlf",
    "extendedHeader":              "1",
    "addLapSectorEventsInHeader":  "1",
    "includeEntryExit":            "1",
}

PAGE_TIMEOUT_S   = 30      # a racebox.pro page to load
LOGIN_TIMEOUT_S  = 600     # the user to log in
EXPORT_TIMEOUT_S = 180     # one CSV export
CHUNK_CHARS      = 1 << 20  # CSV text read back from the page per call
POLL_S           = 0.25


class RaceBoxError(Exception):
    """A download that cannot go on: no login, page never loaded, cancelled."""


@dataclass
class RemoteSession:
    """Metadata for one session available on racebox.pro."""
    source_id:    str            # session id on racebox.pro
    date:         datetime
    track:        str
    session_type: str
    laps:         int
    best_lap:     Optional[float]  # seconds
    raw_meta:     dict = field(default_factory=dict)

    def label(self) -> str:
        d = self.date.strftime('%Y-%m-%d %H:%M')
        best = f"  best {self.best_lap:.3f}s" if self.best_lap else ''
        return f"{d}  {self.track}  ({self.laps} laps{best})"


def parse_session_row(href: str, text: str) -> Optional[RemoteSession]:
    """One row (<a class="row">) of racebox.pro's session list, or None."""
    sid = href.split("/session/")[-1].split("?")[0].strip().strip('/')
    if not sid:
        return None
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    date_str, track, laps = '', '', 0
    for line in lines:
        if re.search(r'\d{2}[/-]\d{2}[/-]\d{4}|\d{4}-\d{2}-\d{2}', line):
            date_str = line
        elif re.search(r'lap', line, re.I):
            m = re.search(r'(\d+)\s*lap', line, re.I)
            if m:
                laps = int(m.group(1))
        elif not date_str and not track:
            track = line
    dt = datetime.now(tz=timezone.utc)
    for fmt in ('%d/%m/%Y %H:%M', '%Y-%m-%d %H:%M', '%d-%m-%Y', '%d/%m/%Y', '%Y-%m-%d'):
        try:
            dt = datetime.strptime(date_str[:16].strip(), fmt).replace(tzinfo=timezone.utc)
            break
        except ValueError:
            pass
    return RemoteSession(source_id=sid, date=dt, track=track or "Unknown",
                         session_type="Track", laps=laps, best_lap=None,
                         raw_meta={"text": text})


def dest_path(session: RemoteSession, dest_dir: str) -> str:
    return os.path.join(dest_dir, f"{_sanitize_source_id(session.source_id)}.csv")


def already_downloaded(session: RemoteSession, dest_dir: str) -> bool:
    """True if a file named after this session's id exists anywhere under
    dest_dir (the user may have sorted downloads into sub-folders)."""
    target = _sanitize_source_id(session.source_id)
    if not os.path.isdir(dest_dir):
        return False
    for _root, _dirs, files in os.walk(dest_dir):
        if any(os.path.splitext(f)[0] == target for f in files):
            return True
    return False


# ── Page scripts ─────────────────────────────────────────────────────────────

_STATE_JS = ("({href: location.href, path: location.pathname, "
             "ready: document.readyState, rows: document.querySelectorAll('a.row').length})")
_ROWS_JS = ("Array.from(document.querySelectorAll('a.row')).map(function (a) {"
            " return {href: a.getAttribute('href') || '', text: a.innerText || ''}; })")
_SCROLL_JS = "window.scrollTo(0, document.body.scrollHeight); true"
_EXPORT_START_JS = """(function (sid, form) {
  window.__openlapExport = {done: false};
  fetch('/webapp/session/' + encodeURIComponent(sid) + '/export/csv', {
    method: 'POST', body: new URLSearchParams(form), credentials: 'same-origin'
  }).then(function (r) {
    return r.text().then(function (t) {
      window.__openlapExport = {done: true, status: r.status,
                                type: r.headers.get('Content-Type') || '', text: t};
    });
  }).catch(function (e) {
    window.__openlapExport = {done: true, status: 0, type: '', text: '', error: String(e)};
  });
  return true;
})(%s, %s)"""
_EXPORT_STATE_JS = ("(function () { var e = window.__openlapExport;"
                    " return e && e.done ? {status: e.status, type: e.type,"
                    " error: e.error || '', length: e.text.length} : null; })()")
_EXPORT_CHUNK_JS = "window.__openlapExport.text.slice(%d, %d)"
_EXPORT_CLEAR_JS = "window.__openlapExport = null; true"


def _app_window(url: str):
    from openlap.server.host import get_host
    return get_host().open_window(url, title='Log in to RaceBox', hidden=True,
                                  width=520, height=760)


_OPEN: set = set()          # sources with a window open, for shutdown()
_OPEN_LOCK = threading.Lock()


def shutdown() -> None:
    """Close any racebox.pro window: called when the main window closes, so
    a hidden window does not keep the app running."""
    with _OPEN_LOCK:
        sources = list(_OPEN)
    for s in sources:
        s.close()


class RaceBoxSource:
    """A racebox.pro page in a window of the app. open_window(url) makes the
    window (hidden); tests pass a fake. `cancel` (a threading.Event) stops
    any wait; `log` receives progress messages."""

    def __init__(self, open_window: Callable[[str], object] = _app_window,
                 cancel: Optional[threading.Event] = None,
                 log: Optional[Callable[[str], None]] = None):
        self._open_window = open_window
        self._cancel = cancel or threading.Event()
        self._log = log or (lambda msg: None)
        self._window = None
        self._closed = threading.Event()

    # ── window ────────────────────────────────────────────────────────────────
    def _js(self, script: str):
        """Evaluate in the page; None while it is (re)loading."""
        try:
            return self._window.evaluate_js(script)
        except Exception as e:
            logger.debug('racebox page script failed: %s', e)
            return None

    def _check(self) -> None:
        if self._cancel.is_set():
            raise RaceBoxError('Cancelled.')
        if self._closed.is_set():
            raise RaceBoxError('The RaceBox window was closed.')

    def _wait(self, cond, timeout: float, what: str):
        """Poll cond() until it returns something truthy."""
        end = time.monotonic() + timeout
        while True:
            self._check()
            v = cond()
            if v:
                return v
            if time.monotonic() > end:
                raise RaceBoxError(f'Timed out waiting for {what}.')
            time.sleep(POLL_S)

    def _state(self) -> Optional[dict]:
        s = self._js(_STATE_JS)
        return s if isinstance(s, dict) and s.get('ready') == 'complete' else None

    def close(self) -> None:
        w, self._window = self._window, None
        with _OPEN_LOCK:
            _OPEN.discard(self)
        if w is not None:
            try:
                w.destroy()
            except Exception:
                pass

    def login(self, interactive: bool = True) -> bool:
        """Open racebox.pro's session list. If it asks for a login, show the
        window for the user to log in (interactive) or return False."""
        if self._window is None:
            self._closed.clear()
            self._window = self._open_window(RACEBOX_SESSIONS)
            with _OPEN_LOCK:
                _OPEN.add(self)
            try:
                self._window.events.closed += self._closed.set
            except Exception:
                pass
        state = self._wait(self._state, PAGE_TIMEOUT_S, 'racebox.pro to load')
        if not state['path'].startswith(LOGIN_PATH):
            return True
        if not interactive:
            return False
        self._log('Log in to racebox.pro in the window that opened…')
        self._window.show()

        def logged_in():
            s = self._state()
            return s if s and not s['path'].startswith(LOGIN_PATH) else None
        self._wait(logged_in, LOGIN_TIMEOUT_S, 'the racebox.pro login')
        self._window.hide()
        self._log('✓ Logged in to racebox.pro')
        return True

    # ── sessions ──────────────────────────────────────────────────────────────
    def list_sessions(self) -> List[RemoteSession]:
        """Every session on the (lazy-loading) list page, newest first."""
        def on_list():
            s = self._state()
            return s if s and s['path'].startswith('/webapp/sessions') else None
        if not on_list():           # the login may have landed elsewhere
            self._js('location.href = %s; true' % json.dumps(RACEBOX_SESSIONS))
            self._wait(on_list, PAGE_TIMEOUT_S, 'the session list')
        # Rows render after the page loads; then scroll until no more arrive.
        try:
            self._wait(lambda: (self._state() or {}).get('rows'), 8, 'sessions')
        except RaceBoxError:
            self._check()
            return []
        count, still = -1, 0
        while still < 3:
            self._check()
            self._js(_SCROLL_JS)
            time.sleep(0.5)
            n = (self._state() or {}).get('rows', count)
            still = still + 1 if n == count else 0
            count = n
        rows = self._js(_ROWS_JS) or []
        sessions, seen = [], set()
        for r in rows:
            s = parse_session_row(r.get('href', ''), r.get('text', ''))
            if s and s.source_id not in seen:
                seen.add(s.source_id)
                sessions.append(s)
        sessions.sort(key=lambda s: s.date, reverse=True)
        return sessions

    def download(self, session: RemoteSession, dest_dir: str) -> Optional[str]:
        """Export one session as CSV into dest_dir; its path, or None."""
        dest = dest_path(session, dest_dir)
        if os.path.exists(dest):
            return dest
        os.makedirs(dest_dir, exist_ok=True)
        self._js(_EXPORT_START_JS % (json.dumps(session.source_id),
                                     json.dumps(EXPORT_SETTINGS)))
        res = self._wait(lambda: self._js(_EXPORT_STATE_JS), EXPORT_TIMEOUT_S,
                         f'the export of {session.source_id}')
        try:
            if res.get('error') or 'text/csv' not in res.get('type', ''):
                why = res.get('error') or f"unexpected response ({res.get('status')})"
                self._log(f'✗ {session.source_id} — {why}')
                return None
            n = int(res.get('length') or 0)
            parts = []
            for a in range(0, n, CHUNK_CHARS):
                self._check()
                part = self._js(_EXPORT_CHUNK_JS % (a, min(n, a + CHUNK_CHARS)))
                if not isinstance(part, str):
                    self._log(f'✗ {session.source_id} — could not read the export')
                    return None
                parts.append(part)
        finally:
            self._js(_EXPORT_CLEAR_JS)
        tmp = dest + '.part'
        with open(tmp, 'w', encoding='utf-8', newline='') as f:
            f.write(''.join(parts))
        os.replace(tmp, dest)
        self._log(f'✓ {os.path.basename(dest)}')
        return dest
