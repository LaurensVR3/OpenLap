"""Backend of the Analysis page's player: the recording's clips laid end to
end (get_video_timeline), and the reference lap remembered between laps."""
import shutil

import pytest

from openlap.api import common
from openlap.api import backend
from openlap.export.video_renderer import VideoInfo


@pytest.fixture
def api(tmp_config_dir, monkeypatch):
    from openlap import app_config
    monkeypatch.setattr(app_config, 'FILE_META_CACHE_FILE', tmp_config_dir / 'meta.json')
    monkeypatch.setattr(app_config, 'SCAN_CACHE_FILE', tmp_config_dir / 'scan.json')
    return backend.BackendAPI()


@pytest.fixture
def clips(tmp_path, monkeypatch):
    """Three chapter files and a fake ffprobe: 409.1 s, 409.2 s, 157 s."""
    durations = {'c1.mp4': 409.1, 'c2.mp4': 409.2, 'c3.mp4': 157.0}
    calls = []

    def fake_probe(path):
        calls.append(path)
        name = path.replace('\\', '/').rsplit('/', 1)[-1]
        return VideoInfo(width=2720, height=2040, fps=30, duration=durations[name], has_audio=True)

    from openlap.export import video_renderer
    monkeypatch.setattr(video_renderer, 'probe_video', fake_probe)
    paths = []
    for name in durations:
        p = tmp_path / name
        p.write_bytes(b'\0')
        paths.append(str(p))
    return paths, calls


def test_clips_are_laid_end_to_end(api, clips):
    paths, _ = clips
    for p in paths:
        common._register_known_video_path(p)
    tl = api.get_video_timeline(paths)
    assert [c['start'] for c in tl['clips']] == pytest.approx([0.0, 409.1, 818.3])
    assert tl['duration'] == pytest.approx(975.3)
    assert tl['clips'][0]['fps'] == 30 and tl['clips'][0]['width'] == 2720


def test_each_clip_is_probed_once(api, clips):
    paths, calls = clips
    for p in paths:
        common._register_known_video_path(p)
    api.get_video_timeline(paths)
    api.get_video_timeline(paths)
    assert len(calls) == 3


def test_a_video_the_app_does_not_know_is_not_read_and_ends_the_timeline(api, clips):
    """Page script must not get any file it names probed or served; and every
    clip after a missing one would start at the wrong time, so none follow."""
    paths, calls = clips
    common._register_known_video_path(paths[0])
    common._register_known_video_path(paths[2])
    tl = api.get_video_timeline(paths)
    assert [c['path'] for c in tl['clips']] == [paths[0]]
    assert paths[1] not in calls


def test_the_reference_lap_is_resolved_once_per_session(api, tmp_path, racebox_car_csv_path, monkeypatch):
    from openlap.library import reference_resolver
    csv = tmp_path / 's.csv'
    shutil.copy(racebox_car_csv_path, csv)
    real = reference_resolver.resolve_reference_lap
    calls = []

    def counting(**kw):
        calls.append(kw['ref_mode'])
        return real(**kw)

    monkeypatch.setattr(reference_resolver, 'resolve_reference_lap', counting)
    laps = api.get_laps(str(csv))
    timed = [l['lap_idx'] for l in laps if not l['is_outlap'] and not l['is_inlap']]
    results = [api.get_reference_preview(str(csv), k, 'session_best') for k in timed]
    assert all(r['ok'] for r in results)
    assert calls == ['session_best']
    # "Best so far" differs per lap, so it is resolved for each.
    for k in timed:
        api.get_reference_preview(str(csv), k, 'session_best_so_far')
    assert calls.count('session_best_so_far') == len(timed)
