"""ipc_server: the backend's calls and events over stdio (the desktop app's
sidecar protocol), in-process against a fake API and end to end against
`python -m openlap --serve`."""
import io
import json
import math
import os
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import pytest

from openlap.server import ipc
from openlap.server.ipc import IpcServer, dumps

ROOT = Path(__file__).resolve().parent.parent


class _Out(io.RawIOBase):
    """Collects written lines; wait_for() blocks until a message arrives."""

    def __init__(self):
        self.lines = []
        self._cv = threading.Condition()

    def writable(self):
        return True

    def write(self, b):
        with self._cv:
            self.lines.extend(l for l in bytes(b).decode().splitlines() if l)
            self._cv.notify_all()
        return len(b)

    def messages(self):
        return [json.loads(l) for l in self.lines]

    def wait_for(self, pred, timeout=5.0):
        end = time.monotonic() + timeout
        with self._cv:
            while True:
                for m in self.messages():
                    if pred(m):
                        return m
                left = end - time.monotonic()
                if left <= 0:
                    raise AssertionError(f'no matching message in {self.lines}')
                self._cv.wait(left)


@dataclass
class _Point:
    x: float
    y: float


class FakeAPI:
    def __init__(self):
        self.gate = threading.Event()

    def echo(self, *args):
        return list(args)

    def nan(self):
        return {'a': float('nan'), 'b': [1.0, float('inf')], 'c': 'NaN'}

    def point(self):
        return _Point(1.5, 2.5)

    def boom(self):
        raise ValueError('bad input')

    def slow(self):
        self.gate.wait(5)
        return 'slow'

    def fast(self):
        return 'fast'

    def unserialisable(self):
        return object()

    def _secret(self):
        return 'secret'

    attribute = 'not callable'


def _server(api=None, **kw):
    out = _Out()
    return IpcServer(api or FakeAPI(), io.BytesIO(b''), out, **kw), out


def _call(server, out, cid, method, *args):
    server.handle({'kind': 'call', 'id': cid, 'method': method, 'args': list(args)})
    return out.wait_for(lambda m: m.get('kind') == 'result' and m.get('id') == cid)


class TestDispatch:
    def test_result(self):
        s, out = _server()
        assert _call(s, out, 1, 'echo', 'a', 2, None) == \
            {'kind': 'result', 'id': 1, 'ok': True, 'result': ['a', 2, None]}

    def test_exception_is_an_error_reply(self):
        s, out = _server()
        m = _call(s, out, 2, 'boom')
        assert m['ok'] is False
        assert m['error'] == {'name': 'ValueError', 'message': 'bad input'}

    @pytest.mark.parametrize('name', ['_secret', '__init__', 'attribute', 'missing', '', None])
    def test_only_public_methods_are_callable(self, name):
        s, out = _server()
        m = _call(s, out, 3, name)
        assert m['ok'] is False and m['error']['name'] == 'AttributeError'

    def test_unserialisable_result_is_an_error_not_a_hang(self):
        s, out = _server()
        m = _call(s, out, 4, 'unserialisable')
        assert m['ok'] is False and m['error']['name'] == 'TypeError'

    def test_a_slow_call_does_not_hold_up_others(self):
        api = FakeAPI()
        s, out = _server(api)
        s.handle({'kind': 'call', 'id': 'slow', 'method': 'slow', 'args': []})
        assert _call(s, out, 'fast', 'fast')['result'] == 'fast'
        assert not any(m.get('id') == 'slow' for m in out.messages())
        api.gate.set()
        assert out.wait_for(lambda m: m.get('id') == 'slow')['result'] == 'slow'

    def test_host_messages_go_to_the_host(self):
        got = []
        s, _ = _server(on_host_message=got.append)
        s.handle({'kind': 'reply', 'id': 'h1', 'ok': True, 'result': 1})
        s.handle({'kind': 'window_closed', 'window': 'w1'})
        assert [m['kind'] for m in got] == ['reply', 'window_closed']


class TestSerialisation:
    def test_nan_and_inf_become_null(self):
        assert json.loads(dumps(FakeAPI().nan())) == {'a': None, 'b': [1.0, None], 'c': 'NaN'}

    def test_dataclasses_tuples_and_numpy(self):
        np = pytest.importorskip('numpy')
        out = json.loads(dumps({'p': _Point(1.0, 2.0), 't': (1, 2), 'n': np.float64(1.5),
                                'arr': np.array([1, 2]), 'nan': np.float64('nan')}))
        assert out == {'p': {'x': 1.0, 'y': 2.0}, 't': [1, 2], 'n': 1.5, 'arr': [1, 2],
                       'nan': None}

    def test_one_line_per_message(self):
        assert '\n' not in dumps({'s': 'two\nlines'})

    def test_concurrent_sends_never_interleave(self):
        s, out = _server()
        big = 'x' * 20000
        ts = [threading.Thread(target=s.send, args=({'kind': 'event', 'n': i, 'big': big},))
              for i in range(20)]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        assert sorted(m['n'] for m in out.messages()) == list(range(20))


class TestServeLoop:
    def test_ready_then_calls_until_shutdown(self):
        lines = [{'kind': 'call', 'id': 1, 'method': 'echo', 'args': [1]},
                 {'kind': 'shutdown'},
                 {'kind': 'call', 'id': 2, 'method': 'echo', 'args': [2]}]
        inp = io.BytesIO(b'not json\n\n' + b''.join(json.dumps(l).encode() + b'\n' for l in lines))
        out = _Out()
        IpcServer(FakeAPI(), inp, out).serve()
        assert out.messages()[0]['kind'] == 'ready'
        assert out.wait_for(lambda m: m.get('id') == 1)['result'] == [1]
        time.sleep(0.2)
        assert not any(m.get('id') == 2 for m in out.messages())


# ── End to end: the real backend as the app starts it ────────────────────────

def _spawn(tmp_path):
    env = dict(os.environ, USERPROFILE=str(tmp_path), HOME=str(tmp_path),
               PYTHONIOENCODING='utf-8')
    return subprocess.Popen([sys.executable, '-m', 'openlap', '--serve'], cwd=str(ROOT),
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env=env)


def _read(proc, timeout=30.0):
    result = {}

    def rd():
        result['line'] = proc.stdout.readline()
    t = threading.Thread(target=rd, daemon=True)
    t.start()
    t.join(timeout)
    assert 'line' in result, 'backend did not answer'
    return json.loads(result['line'])


def _send(proc, msg):
    proc.stdin.write((json.dumps(msg) + '\n').encode())
    proc.stdin.flush()


def test_backend_serves_calls_and_quits_on_shutdown(tmp_path):
    proc = _spawn(tmp_path)
    try:
        ready = _read(proc)
        assert ready['kind'] == 'ready' and ready['version']
        _send(proc, {'kind': 'call', 'id': 1, 'method': 'get_about_info', 'args': []})
        m = _read(proc)
        assert m['id'] == 1 and m['ok'] is True and m['result']['version'] == ready['version']
        _send(proc, {'kind': 'call', 'id': 2, 'method': '_load_session', 'args': ['x']})
        m = _read(proc)
        assert m['id'] == 2 and m['ok'] is False
        # A call that needs the app (a folder dialog): the backend asks the
        # app, and answers the call once the app replies.
        _send(proc, {'kind': 'call', 'id': 3, 'method': 'open_folder_dialog', 'args': ['']})
        req = _read(proc)
        assert req['kind'] == 'host' and req['op'] == 'pick_folder'
        _send(proc, {'kind': 'reply', 'id': req['id'], 'ok': True, 'result': 'C:/data'})
        assert _read(proc) == {'kind': 'result', 'id': 3, 'ok': True,
                               'result': os.path.normpath('C:/data')}
        _send(proc, {'kind': 'shutdown'})
        assert proc.wait(15) == 0
    finally:
        if proc.poll() is None:
            proc.kill()


def test_protect_stdout_moves_prints_off_the_protocol(tmp_path):
    code = ('import os, sys, subprocess\n'
            'from openlap.server import ipc\n'
            'out = ipc.protect_stdout()\n'
            'print("stray print")\n'
            'os.write(1, b"raw fd write\\n")\n'
            'subprocess.run([sys.executable, "-c", "print(\'child\')"])\n'
            'out.write(b"PROTOCOL\\n")\n')
    r = subprocess.run([sys.executable, '-c', code], cwd=str(ROOT), capture_output=True,
                       timeout=60)
    assert r.stdout.decode().split() == ['PROTOCOL']
    err = r.stderr.decode()
    assert 'stray print' in err and 'raw fd write' in err and 'child' in err


def test_imports_do_not_wait_for_the_reader(tmp_path):
    # On Windows, loading an extension module (numpy) while a thread waits
    # on a read of the stdin pipe hung until the next line arrived.
    code = ('import sys, threading, time\n'
            'from openlap.server import ipc\n'
            'inp = ipc.protect_stdin()\n'
            'got = []\n'
            't = threading.Thread(target=lambda: got.append(inp.readline()), daemon=True)\n'
            't.start(); time.sleep(0.3)\n'
            'import numpy\n'
            'print("IMPORTED", flush=True)\n'
            't.join(30)\n'
            'print(got[0].decode().strip(), sys.stdin.read() == "", flush=True)\n')
    proc = subprocess.Popen([sys.executable, '-c', code], cwd=str(ROOT), stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    watchdog = threading.Timer(60, proc.kill)    # a hang fails, not blocks, the suite
    watchdog.start()
    try:
        # Nothing is written until the import has finished.
        assert proc.stdout.readline().strip() == b'IMPORTED'
        proc.stdin.write(b'{"kind":"shutdown"}\n')
        proc.stdin.flush()
        assert proc.stdout.readline().split() == [b'{"kind":"shutdown"}', b'True']
        assert proc.wait(30) == 0
    finally:
        watchdog.cancel()
        if proc.poll() is None:
            proc.kill()


# ── Development bridge (--serve-http) ────────────────────────────────

class _BridgeApi:
    def add(self, a, b):
        return a + b

    def fail(self):
        raise ValueError('nope')

    def _secret(self):
        return 'hidden'


@pytest.fixture
def bridge():
    from openlap.server import host as host_mod
    before = host_mod.get_host()
    httpd = ipc.make_http_server(_BridgeApi(), 0)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f'http://127.0.0.1:{httpd.server_address[1]}'
    httpd.shutdown()
    httpd.server_close()
    host_mod.set_host(before)


def _rpc(base, body, headers=None):
    import urllib.request
    req = urllib.request.Request(f'{base}/rpc', data=json.dumps(body).encode(), method='POST',
                                 headers={'Content-Type': 'application/json', **(headers or {})})
    with urllib.request.urlopen(req, timeout=5) as r:
        return r.status, json.loads(r.read()), r.headers


def test_bridge_calls_public_methods_from_the_dev_server(bridge):
    status, body, headers = _rpc(bridge, {'method': 'add', 'args': [2, 3]},
                                 {'X-OpenLap': '1', 'Origin': 'http://127.0.0.1:1420'})
    assert status == 200 and body == {'ok': True, 'result': 5}
    assert headers['Access-Control-Allow-Origin'] == 'http://127.0.0.1:1420'
    _, body, _ = _rpc(bridge, {'method': 'fail', 'args': []}, {'X-OpenLap': '1'})
    assert body['ok'] is False and body['error'] == {'name': 'ValueError', 'message': 'nope'}
    _, body, _ = _rpc(bridge, {'method': '_secret', 'args': []}, {'X-OpenLap': '1'})
    assert body['ok'] is False


def test_bridge_refuses_calls_without_its_header_or_from_other_origins(bridge):
    import urllib.error
    import urllib.request
    with pytest.raises(urllib.error.HTTPError) as e:
        _rpc(bridge, {'method': 'add', 'args': [1, 1]})
    assert e.value.code == 403
    req = urllib.request.Request(f'{bridge}/rpc', method='OPTIONS',
                                 headers={'Origin': 'https://evil.example'})
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(req, timeout=5)
    assert e.value.code == 403
    _, _, headers = _rpc(bridge, {'method': 'add', 'args': [1, 1]},
                         {'X-OpenLap': '1', 'Origin': 'https://evil.example'})
    assert 'Access-Control-Allow-Origin' not in headers


def test_bridge_streams_backend_events(bridge):
    import urllib.request
    from openlap.server import host as host_mod
    req = urllib.request.Request(f'{bridge}/events', headers={'Origin': 'http://localhost:1420'})
    with urllib.request.urlopen(req, timeout=5) as r:
        assert r.readline().startswith(b'event: ready')
        r.readline(); r.readline()
        host_mod.get_host().emit({'type': 'scan_status', 'msg': 'hi'})
        line = r.readline()
    assert json.loads(line[len(b'data: '):]) == {'type': 'scan_status', 'msg': 'hi'}
