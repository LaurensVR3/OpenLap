"""
Tests for openlap/online/racebox_downloader.py: path safety of scraped session ids, and the
login / list / export flow against a fake racebox.pro window.

session.source_id is parsed straight out of a scraped <a href> from
racebox.pro's session list and used to build a local file path — a
compromised response could otherwise smuggle path-traversal characters into
a filesystem write via dest_path()/already_downloaded().
"""
import os
import re
import threading
from datetime import datetime, timezone

import pytest

from openlap.online import racebox_downloader as rd
from openlap.online.racebox_downloader import (RaceBoxError, RaceBoxSource, RemoteSession,
                                _sanitize_source_id, already_downloaded,
                                dest_path, parse_session_row)


@pytest.fixture(autouse=True)
def fast(monkeypatch):
    monkeypatch.setattr(rd, 'POLL_S', 0)
    monkeypatch.setattr(rd.time, 'sleep', lambda s: None)


class TestSanitizeSourceId:
    def test_normal_id_is_unchanged(self):
        assert _sanitize_source_id('abc123') == 'abc123'

    def test_hyphens_and_underscores_preserved(self):
        assert _sanitize_source_id('abc-123_def') == 'abc-123_def'

    def test_path_traversal_is_neutralized(self):
        result = _sanitize_source_id('../../etc/passwd')
        assert '/' not in result and '.' not in result

    def test_windows_path_separators_neutralized(self):
        assert '\\' not in _sanitize_source_id('..\\..\\windows\\system32')

    def test_excessively_long_id_is_truncated(self):
        assert len(_sanitize_source_id('a' * 500)) <= 128

    def test_dest_path_stays_inside_dest_dir(self, tmp_path):
        s = RemoteSession('../../evil', datetime.now(timezone.utc), 'T', 'Track', 1, None)
        assert os.path.abspath(dest_path(s, str(tmp_path))).startswith(str(tmp_path))


class TestParseRow:
    def test_reads_id_track_date_and_laps(self):
        s = parse_session_row('/webapp/session/abc123?x=1',
                              'Genk\n14/06/2026 10:32\n12 laps')
        assert s.source_id == 'abc123' and s.track == 'Genk' and s.laps == 12
        assert s.date == datetime(2026, 6, 14, 10, 32, tzinfo=timezone.utc)

    def test_row_without_id_is_skipped(self):
        assert parse_session_row('', 'Genk') is None


def test_already_downloaded_finds_file_in_subfolder(tmp_path):
    (tmp_path / 'sorted').mkdir()
    (tmp_path / 'sorted' / 'abc.csv').write_text('x')
    s = RemoteSession('abc', datetime.now(timezone.utc), 'T', 'Track', 1, None)
    assert already_downloaded(s, str(tmp_path))
    other = RemoteSession('zzz', s.date, 'T', 'Track', 1, None)
    assert not already_downloaded(other, str(tmp_path))


# ── Fake racebox.pro window ─────────────────────────────────────────────────

class _Event:
    def __init__(self):
        self.handlers = []

    def __iadd__(self, h):
        self.handlers.append(h)
        return self

    def fire(self):
        for h in self.handlers:
            h()


class _Events:
    def __init__(self):
        self.closed = _Event()


class FakeWindow:
    """Answers the downloader's page scripts like racebox.pro would.
    logged_in_after: state polls before a shown login page 'logs in'."""

    def __init__(self, logged_in=True, rows=(), csv='a,b\r\n1,2\r\n',
                 content_type='text/csv; charset=utf-8', logged_in_after=2,
                 rows_per_scroll=None):
        self.path = '/webapp/sessions' if logged_in else '/webapp/login'
        self.all_rows = list(rows)
        self.visible_rows = len(self.all_rows) if rows_per_scroll is None else rows_per_scroll
        self.rows_per_scroll = rows_per_scroll
        self.csv, self.content_type = csv, content_type
        self.logged_in_after = logged_in_after
        self.shown = self.destroyed = False
        self.hidden_again = False
        self.events = _Events()
        self.exports = []
        self.export = None

    def show(self):
        self.shown = True

    def hide(self):
        self.hidden_again = True

    def destroy(self):
        self.destroyed = True

    def evaluate_js(self, script):
        if script == rd._STATE_JS:
            if self.path == '/webapp/login' and self.shown:
                self.logged_in_after -= 1
                if self.logged_in_after <= 0:
                    self.path = '/webapp/dashboard'
            on_list = self.path.startswith('/webapp/sessions')
            return {'href': 'https://www.racebox.pro' + self.path, 'path': self.path,
                    'ready': 'complete',
                    'rows': min(self.visible_rows, len(self.all_rows)) if on_list else 0}
        if script.startswith('location.href ='):
            self.path = '/webapp/sessions'
            return True
        if script == rd._SCROLL_JS:
            if self.rows_per_scroll:
                self.visible_rows += self.rows_per_scroll
            return True
        if script == rd._ROWS_JS:
            return [{'href': h, 'text': t}
                    for h, t in self.all_rows[:self.visible_rows]]
        if script.startswith('(function (sid, form)'):
            sid = re.search(r'\}\)\("([^"]*)"', script).group(1)
            self.exports.append(sid)
            self.export = {'status': 200, 'type': self.content_type, 'text': self.csv}
            return True
        if script == rd._EXPORT_STATE_JS:
            e = self.export
            return None if e is None else {'status': e['status'], 'type': e['type'],
                                           'error': '', 'length': len(e['text'])}
        m = re.fullmatch(r'window\.__openlapExport\.text\.slice\((\d+), (\d+)\)', script)
        if m:
            return self.export['text'][int(m.group(1)):int(m.group(2))]
        if script == rd._EXPORT_CLEAR_JS:
            self.export = None
            return True
        raise AssertionError(f'unexpected script: {script[:80]}')


def _source(win, **kw):
    return RaceBoxSource(open_window=lambda url: win, **kw)


class TestLogin:
    def test_saved_login_stays_hidden(self):
        win = FakeWindow(logged_in=True)
        assert _source(win).login()
        assert not win.shown

    def test_login_page_is_shown_then_hidden_after_login(self):
        logs = []
        win = FakeWindow(logged_in=False)
        assert _source(win, log=logs.append).login()
        assert win.shown and win.hidden_again
        assert any('Log in' in m for m in logs)

    def test_non_interactive_check_never_shows_the_window(self):
        win = FakeWindow(logged_in=False)
        assert _source(win).login(interactive=False) is False
        assert not win.shown

    def test_cancel_stops_waiting_for_login(self):
        cancel = threading.Event()
        win = FakeWindow(logged_in=False, logged_in_after=10**9)
        src = _source(win, cancel=cancel)
        win.show = lambda: (setattr(win, 'shown', True), cancel.set())
        with pytest.raises(RaceBoxError, match='Cancelled'):
            src.login()

    def test_closing_the_window_stops_waiting(self):
        win = FakeWindow(logged_in=False, logged_in_after=10**9)
        src = _source(win)
        win.show = lambda: (setattr(win, 'shown', True), win.events.closed.fire())
        with pytest.raises(RaceBoxError, match='closed'):
            src.login()

    def test_close_destroys_the_window_and_shutdown_closes_open_ones(self):
        win = FakeWindow()
        src = _source(win)
        src.login()
        rd.shutdown()
        assert win.destroyed
        src.close()     # twice is harmless


class TestListAndDownload:
    ROWS = [('/webapp/session/s1', 'Genk\n01/06/2026 10:00\n5 laps'),
            ('/webapp/session/s2', 'Mariembourg\n02/06/2026 11:00\n8 laps'),
            ('/webapp/session/s2', 'Mariembourg\n02/06/2026 11:00\n8 laps'),
            ('/webapp/session/s3', 'Genk\n03/06/2026 09:00\n3 laps')]

    def test_list_scrolls_until_every_row_has_loaded(self):
        win = FakeWindow(rows=self.ROWS, rows_per_scroll=1)
        src = _source(win)
        src.login()
        sessions = src.list_sessions()
        assert [s.source_id for s in sessions] == ['s3', 's2', 's1']   # newest first, deduped

    def test_list_after_login_landing_elsewhere_goes_to_sessions(self):
        win = FakeWindow(logged_in=False, rows=self.ROWS)
        src = _source(win)
        src.login()
        assert win.path == '/webapp/dashboard'
        assert len(src.list_sessions()) == 3

    def test_no_sessions(self):
        win = FakeWindow(rows=())
        src = _source(win)
        src.login()
        assert src.list_sessions() == []

    def test_download_reads_csv_in_chunks_and_keeps_line_endings(self, tmp_path, monkeypatch):
        monkeypatch.setattr(rd, 'CHUNK_CHARS', 4)
        csv = 'Time,Speed\r\n0.00,12.5\r\n0.04,12.7\r\n'
        win = FakeWindow(csv=csv)
        src = _source(win)
        src.login()
        s = parse_session_row('/webapp/session/s1', 'Genk')
        path = src.download(s, str(tmp_path))
        assert path == str(tmp_path / 's1.csv')
        with open(path, 'rb') as f:
            assert f.read() == csv.encode()
        assert win.exports == ['s1'] and win.export is None
        assert not os.path.exists(path + '.part')

    def test_download_rejects_a_non_csv_answer(self, tmp_path):
        logs = []
        win = FakeWindow(content_type='text/html')
        src = _source(win, log=logs.append)
        src.login()
        s = parse_session_row('/webapp/session/s1', 'Genk')
        assert src.download(s, str(tmp_path)) is None
        assert os.listdir(tmp_path) == []
        assert any('unexpected response' in m for m in logs)

    def test_existing_file_is_not_downloaded_again(self, tmp_path):
        (tmp_path / 's1.csv').write_text('old')
        win = FakeWindow()
        src = _source(win)
        s = parse_session_row('/webapp/session/s1', 'Genk')
        assert src.download(s, str(tmp_path)) == str(tmp_path / 's1.csv')
        assert win.exports == []
