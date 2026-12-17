"""openlap/server/host.py: the backend's requests to the app that hosts it (windows,
dialogs), against a fake app on the other end of the channel."""
import threading

import pytest

from openlap.server import host
from openlap.server.host import HostError, StdioHost, parse_filters


class FakeApp:
    """Answers host requests the way the Tauri app does."""

    def __init__(self, answers=None, silent=()):
        self.sent = []
        self.answers = answers or {}
        self.silent = set(silent)
        self.host = StdioHost(self.send)

    def send(self, msg):
        self.sent.append(msg)
        if msg.get('kind') != 'host' or msg['op'] in self.silent:
            return
        op, args = msg['op'], msg['args']
        ans = self.answers.get(op, {'ok': True, 'result': None})
        if callable(ans):
            ans = ans(args)
        # The app answers from another thread.
        threading.Thread(target=self.host.on_message,
                         args=({'kind': 'reply', 'id': msg['id'], **ans},)).start()

    def ops(self):
        return [m['op'] for m in self.sent if m.get('kind') == 'host']


def test_open_window_and_eval():
    app = FakeApp({'open_window': {'ok': True, 'result': {'window': 'w1'}},
                   'eval': lambda a: {'ok': True, 'result': {'echo': a['script']}}})
    w = app.host.open_window('https://example.org', title='T', hidden=True, width=10, height=20)
    assert w.id == 'w1'
    assert app.sent[0]['args'] == {'url': 'https://example.org', 'title': 'T', 'hidden': True,
                                   'width': 10, 'height': 20}
    assert w.evaluate_js('1 + 1') == {'echo': '1 + 1'}
    w.show()
    w.hide()
    assert app.ops() == ['open_window', 'eval', 'show', 'hide']


def test_failed_request_raises():
    app = FakeApp({'eval': {'ok': False, 'error': 'page gone'},
                   'open_window': {'ok': True, 'result': {'window': 'w1'}}})
    w = app.host.open_window('x')
    with pytest.raises(HostError, match='page gone'):
        w.evaluate_js('1')


def test_unanswered_request_times_out():
    app = FakeApp({'open_window': {'ok': True, 'result': {'window': 'w1'}}}, silent={'eval'})
    w = app.host.open_window('x')
    with pytest.raises(HostError, match='did not answer'):
        w.evaluate_js('1', timeout=0.2)


def test_window_closed_by_the_app_fires_closed_once():
    app = FakeApp({'open_window': {'ok': True, 'result': {'window': 'w1'}}})
    w = app.host.open_window('x')
    seen = []
    w.events.closed += lambda: seen.append(1)
    app.host.on_message({'kind': 'window_closed', 'window': 'w1'})
    app.host.on_message({'kind': 'window_closed', 'window': 'w1'})
    assert seen == [1] and w.closed
    with pytest.raises(HostError):
        w.evaluate_js('1')


def test_destroy_closes_and_fires_closed():
    app = FakeApp({'open_window': {'ok': True, 'result': {'window': 'w1'}}})
    w = app.host.open_window('x')
    seen = []
    w.events.closed += lambda: seen.append(1)
    w.destroy()
    assert app.ops()[-1] == 'close' and seen == [1]


def test_shutdown_fails_waits_and_closes_windows():
    app = FakeApp({'open_window': {'ok': True, 'result': {'window': 'w1'}}}, silent={'eval'})
    w = app.host.open_window('x')
    errors = []

    def wait():
        try:
            w.evaluate_js('1', timeout=10)
        except HostError as e:
            errors.append(str(e))
    t = threading.Thread(target=wait)
    t.start()
    while not any(m.get('op') == 'eval' for m in app.sent):
        pass
    app.host.shutdown()
    t.join(5)
    assert errors and w.closed


def test_dialogs():
    app = FakeApp({'pick_folder': {'ok': True, 'result': 'C:/Videos'},
                   'pick_file': lambda a: {'ok': True, 'result': a},
                   'confirm': {'ok': True, 'result': True}})
    assert app.host.pick_folder('C:/') == 'C:/Videos'
    got = app.host.pick_file(['Video Files (*.mp4;*.mov)'], 'C:/x')
    assert got == {'filters': [{'name': 'Video Files', 'extensions': ['mp4', 'mov']}],
                   'start_dir': 'C:/x'}
    assert app.host.confirm('Clear queue', 'Sure?') is True


def test_emit_sends_an_event():
    app = FakeApp()
    app.host.emit({'type': 'export_progress', 'value': 5})
    assert app.sent == [{'kind': 'event', 'payload': {'type': 'export_progress', 'value': 5}}]


@pytest.mark.parametrize('spec, expected', [
    ('Image Files (*.png *.jpg *.jpeg)', [{'name': 'Image Files', 'extensions': ['png', 'jpg', 'jpeg']}]),
    ('Telemetry Files (*.ld;*.csv)', [{'name': 'Telemetry Files', 'extensions': ['ld', 'csv']}]),
    ('All files (*.*)', []),
    ({'name': 'X', 'extensions': ['.mp4']}, [{'name': 'X', 'extensions': ['mp4']}]),
])
def test_parse_filters(spec, expected):
    assert parse_filters([spec]) == expected


def test_without_a_host():
    h = host.Host()
    with pytest.raises(HostError):
        h.open_window('x')
    assert h.pick_folder() is None and h.pick_file() is None and h.confirm('a', 'b') is False
    h.emit({'type': 'x'})       # dropped, no error


def test_api_push_and_dialogs_go_through_the_host(monkeypatch, tmp_path):
    from openlap.api import backend
    app = FakeApp({'pick_file': {'ok': True, 'result': str(tmp_path / 'clip.mp4')}})
    monkeypatch.setattr(host, '_host', app.host)
    api = backend.BackendAPI.__new__(backend.BackendAPI)
    api._push('scan_status', message='hi')
    assert app.sent[-1] == {'kind': 'event', 'payload': {'type': 'scan_status', 'message': 'hi'}}
    picked = api.open_file_dialog(['Video Files (*.mp4)'], '')
    assert picked.endswith('clip.mp4')
    from openlap.api.common import _is_known_video_path
    assert _is_known_video_path(picked)       # the server may now serve it
