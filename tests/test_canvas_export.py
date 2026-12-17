"""canvas_export (prototype): the export page protocol, without a webview.

A thread stands in for the page: it fetches batches from /next exactly as
the export page (ui/src/engine/export/page.js) does, "draws" each gauge as a
solid colour derived from its data, encodes the pixels as runs the way its
worker.js does, and
posts them back. That exercises the real HTTP server, the static/diff
bookkeeping, the decoding and the ordering of frames."""
import json
import threading
import urllib.request

import numpy as np
import pytest

from openlap.export import canvas_export


def _encode_runs(px: np.ndarray) -> np.ndarray:
    """Python twin of encodeRuns() in ui/src/engine/export/worker.js."""
    change = np.flatnonzero(np.diff(px)) + 1
    starts = np.concatenate(([0], change))
    counts = np.diff(np.concatenate((starts, [px.size])))
    return np.stack([counts, px[starts]], axis=1).astype('<u4').ravel()


class FakePage:
    """Plays the export page: fetch a batch, draw, post every frame back."""

    def __init__(self, url):
        self.base, q = url.split('/export.html?')
        self.token = q.split('t=')[1].split('&')[0]
        self.tiles, self.statics, self.drawn = {}, {}, []
        self.stop = False
        threading.Thread(target=self.run, daemon=True).start()

    def colour(self, idx, d):
        # a pixel value that depends on what the gauge shows
        return (hash(json.dumps(d, sort_keys=True)) ^ idx) & 0xFFFFFFFF

    def run(self):
        try:
            self._run()
        except OSError:
            if not self.stop:      # the server going away at teardown is expected
                raise

    def _run(self):
        while not self.stop:
            with urllib.request.urlopen(f'{self.base}/next?t={self.token}', timeout=30) as r:
                msg = json.loads(r.read())
            if self.stop:              # stopped while waiting: draw nothing
                return
            if msg.get('idle'):
                continue
            if msg.get('job'):
                self.tiles = {t['idx']: t for t in msg['job']['tiles']}
                self.statics = {}
            for idx, s in (msg.get('static') or {}).items():
                self.statics[int(idx)] = s
            for k, gauges in enumerate(msg['frames']):
                head, body = [len(gauges)], []
                for g in gauges:
                    t, s = self.tiles[g['idx']], self.statics[g['idx']]
                    d = {**s['d'], **g['d']}
                    self.drawn.append((g['idx'], d))
                    px = np.full(t['w'] * t['h'], self.colour(g['idx'], d), dtype=np.uint32)
                    runs = _encode_runs(px)
                    head += [g['idx'], runs.size]
                    body.append(runs)
                data = np.concatenate([np.array(head, '<u4')] + body).tobytes()
                req = urllib.request.Request(
                    f"{self.base}/frame?t={self.token}&seq={msg['seq']}&k={k}", data=data, method='POST')
                urllib.request.urlopen(req, timeout=30).read()


@pytest.fixture(autouse=True)
def export_page(tmp_path, monkeypatch):
    """A stand-in for the built export page (export_page/, a Vite build)."""
    page = tmp_path / 'export_page'
    (page / 'assets').mkdir(parents=True)
    (page / 'export.html').write_text('<!DOCTYPE html><script type="module" src="./assets/export-x.js"></script>')
    (page / 'assets' / 'export-x.js').write_text('/* page */')
    (page / 'assets' / 'worker-x.js').write_text('const GaugeRenderers = {};')
    (tmp_path / 'secret.py').write_text('SECRET')
    monkeypatch.setattr(canvas_export, 'EXPORT_PAGE', str(page))
    return page


@pytest.fixture
def renderer():
    pages = []
    r = canvas_export.CanvasRenderer(lambda url: pages.append(FakePage(url)) or pages[-1])
    r.pages = pages
    yield r
    for p in pages:
        p.stop = True
    r.close()


def _ctx():
    from openlap.export.overlay_worker import atlas_layout
    layout = {'theme': 'Dark', 'gauges': [
        {'type': 'Numeric', 'channel': 'speed', 'x': 0.0, 'y': 0.0, 'w': 0.2, 'h': 0.2},
        {'type': 'Info', 'x': 0.5, 'y': 0.5, 'w': 0.2, 'h': 0.2},
    ]}
    tiles, atlas = atlas_layout(layout, 320, 240)
    return {'tiles': tiles, 'atlas': atlas}, tiles


def _frame(speed):
    return [(0, 'gauge', 'Numeric', {'value': speed, 'label': 'Speed', 'history_vals': [speed],
                                     '_theme': 'Dark'}, 64, 48),
            (1, 'gauge', 'Info', {'info_track': 'Spa', '_theme': 'Dark'}, 64, 48)]


def test_frames_come_back_in_order_with_every_gauge_drawn(renderer):
    ctx, tiles = _ctx()
    renderer.start_job(ctx)
    speeds = [10.0, 20.0, 20.0, 30.0]
    batch = renderer.submit([_frame(s) for s in speeds])
    frames = [bytes(f) for f in batch.get(timeout=30)]
    assert len(frames) == 4
    page = renderer.pages[0]
    t0 = next(t for t in tiles if t['idx'] == 0)
    aw, ah = ctx['atlas']
    for speed, raw in zip(speeds, frames):
        atlas = np.frombuffer(raw, np.uint8).reshape(ah, aw, 4)
        tile = atlas[t0['ay']:t0['ay'] + t0['h'], t0['ax']:t0['ax'] + t0['w']]
        want = page.colour(0, {'value': speed, 'label': 'Speed', 'history_vals': [speed],
                               'theme': 'Dark'})
        assert (tile.reshape(-1, 4).view('<u4') == want).all()


def test_unchanged_gauges_are_not_redrawn_and_static_data_is_sent_once(renderer):
    ctx, _ = _ctx()
    renderer.start_job(ctx)
    b1 = renderer.submit([_frame(10.0), _frame(10.0), _frame(11.0)])
    list(b1.get(timeout=30))
    drawn = renderer.pages[0].drawn
    # frame 1: both gauges; frame 2: nothing changed; frame 3: only the speed
    assert [i for i, _ in drawn] == [0, 1, 0]
    # The Info gauge's text went over once, as static data, never per frame.
    assert renderer._static[1][1]['info_track'] == 'Spa'


def test_a_frame_with_the_wrong_number_of_pixels_fails_the_export(renderer):
    ctx, _ = _ctx()
    renderer.start_job(ctx)
    bad = np.array([1, 0, 2, 5, 0xFF], '<u4').tobytes()     # 5 pixels for a whole tile
    with pytest.raises(canvas_export.CanvasRenderError):
        renderer._decode(bad)
    # As received from the page: the error is kept and raised in frame order.
    b = renderer.submit([_frame(1.0)])
    b.done.wait(30)
    renderer._pending[b.seq] = b
    b.results[0] = None
    b.left, _ = 1, b.done.clear()
    renderer._frame_result(b.seq, 0, bad)
    with pytest.raises(canvas_export.CanvasRenderError):
        list(b.get(timeout=5))


def test_the_page_needs_the_token(renderer):
    ctx, _ = _ctx()
    renderer.start_job(ctx)
    host, port = renderer._server.server_address[:2]
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(f'http://{host}:{port}/export.html?t=wrong', timeout=5)
    assert e.value.code == 404
    req = urllib.request.Request(f'http://{host}:{port}/frame?t=wrong&seq=1&k=0',
                                 data=b'\0\0\0\0', method='POST')
    with pytest.raises(urllib.error.HTTPError) as e:
        urllib.request.urlopen(req, timeout=5)
    assert e.value.code == 403


def test_only_the_export_page_is_served(renderer):
    ctx, _ = _ctx()
    renderer.start_job(ctx)
    host, port = renderer._server.server_address[:2]
    with urllib.request.urlopen(f'http://{host}:{port}/assets/worker-x.js', timeout=5) as r:
        assert b'GaugeRenderers' in r.read()
        assert r.headers['Content-Type'].startswith('text/javascript')
    with urllib.request.urlopen(f'http://{host}:{port}/export.html?t={renderer._token}', timeout=5) as r:
        assert b'export-x.js' in r.read()
    for path in ('/assets/../../secret.py', '/assets/..%2F..%2Fsecret.py', '/secret.py',
                 '/assets/nothing.js', '/export.html'):
        with pytest.raises(urllib.error.HTTPError):
            urllib.request.urlopen(f'http://{host}:{port}{path}', timeout=5)


def test_an_unbuilt_export_page_fails_with_a_hint(tmp_path, monkeypatch):
    monkeypatch.setattr(canvas_export, 'EXPORT_PAGE', str(tmp_path / 'nowhere'))
    r = canvas_export.CanvasRenderer(lambda url: None)
    try:
        with pytest.raises(canvas_export.CanvasRenderError, match='build:export'):
            r.start_job(_ctx()[0])
    finally:
        r.close()


def test_a_crashed_page_fails_the_export_at_once(renderer):
    """A worker or the page crashing reports itself; the export fails with
    that message instead of waiting two minutes for frames."""
    import time
    ctx, _ = _ctx()
    renderer.start_job(ctx)
    renderer.pages and setattr(renderer.pages[0], 'stop', True)   # nobody draws
    b = renderer.submit([_frame(1.0)])
    host, port = renderer._server.server_address[:2]
    req = urllib.request.Request(f'http://{host}:{port}/log?t={renderer._token}&fatal=1',
                                 data=b'worker error: out of memory', method='POST')
    urllib.request.urlopen(req, timeout=5).read()
    t0 = time.monotonic()
    with pytest.raises(canvas_export.CanvasRenderError, match='out of memory'):
        list(b.get(timeout=60))
    assert time.monotonic() - t0 < 5
