"""api_library: the session library the 2.0 Data page shows, and the
per-session settings it edits."""
import json
import shutil
import sys
from unittest.mock import MagicMock

import pytest

if 'webview' not in sys.modules:
    sys.modules['webview'] = MagicMock()

from webview_api import WebviewAPI


@pytest.fixture
def api(tmp_config_dir, monkeypatch):
    import app_config
    monkeypatch.setattr(app_config, 'SCAN_CACHE_FILE', tmp_config_dir / 'scan_cache.json')
    monkeypatch.setattr(app_config, 'FILE_META_CACHE_FILE', tmp_config_dir / 'file_meta_cache.json')
    a = WebviewAPI()
    a.events = []
    a._push = lambda t, **kw: a.events.append({'type': t, **kw})
    return a


@pytest.fixture
def library_dir(tmp_path, racebox_car_csv_path):
    d = tmp_path / 'RaceBox'
    d.mkdir()
    shutil.copy(racebox_car_csv_path, d / 'spa.csv')
    return d


def _cache(tmp_config_dir, sessions):
    (tmp_config_dir / 'scan_cache.json').write_text(json.dumps({'sessions': sessions}))


def _entry(path, **kw):
    return {'csv_path': str(path), 'source': 'RaceBox', 'csv_start': '2024-06-15T10:00:00+00:00',
            'matched': False, 'video_paths': [], 'track': '', **kw}


def test_library_reads_the_track_and_best_lap_from_each_file(api, tmp_config_dir, library_dir):
    csv = library_dir / 'spa.csv'
    _cache(tmp_config_dir, [_entry(csv)])
    lib = api.get_library()
    (s,) = lib['sessions']
    assert s['track'] == s['track_raw'] == 'Spa-Francorchamps'
    assert s['best'] == pytest.approx(120.5)
    assert s['secondary'] is None and s['second_camera'] is None
    assert s['is_bike'] is False and s['has_notes'] is False
    assert lib['scanning'] is False


def test_renamed_track_is_shown_and_can_be_undone(api, tmp_config_dir, library_dir):
    csv = str(library_dir / 'spa.csv')
    _cache(tmp_config_dir, [_entry(csv)])
    assert api.rename_track([csv], ' Spa ') == {'updated': 1}
    (s,) = api.get_library()['sessions']
    assert s['track'] == 'Spa' and s['track_raw'] == 'Spa-Francorchamps'
    api.rename_track([csv], '')
    (s,) = api.get_library()['sessions']
    assert s['track'] == 'Spa-Francorchamps'
    assert csv not in api._config.session_info


def test_user_offset_replaces_auto_and_settles_review(api):
    csv = 'C:/x.csv'
    api._config.offsets[csv] = 1.0
    api._config.offset_sources[csv] = 'auto'
    api._config.offset_review.append(csv)
    api._config.auto_sync_failed.append(csv)
    api.set_sync_offset(csv, -3.25)
    assert api._config.offsets[csv] == -3.25
    assert api._config.offset_sources[csv] == 'user'
    assert csv not in api._config.offset_review and csv not in api._config.auto_sync_failed


def test_secondary_file_attach_and_detach(api, tmp_config_dir, library_dir, aim_csv_path):
    csv = str(library_dir / 'spa.csv')
    _cache(tmp_config_dir, [_entry(csv)])
    api.set_secondary_file(csv, aim_csv_path)
    api.set_secondary_offset(csv, 2.5)
    (s,) = api.get_library()['sessions']
    assert s['secondary']['offset'] == 2.5 and s['secondary']['source'] == 'user'
    api.set_secondary_file(csv, '')
    (s,) = api.get_library()['sessions']
    assert s['secondary'] is None
    assert csv not in api._config.secondary_offsets


def test_bike_choice_shows_in_the_library(api, tmp_config_dir, library_dir):
    csv = str(library_dir / 'spa.csv')
    _cache(tmp_config_dir, [_entry(csv)])
    api.set_session_bike(csv, True)
    (s,) = api.get_library()['sessions']
    assert s['is_bike'] is True


def test_summary_from_a_full_read(api, library_dir):
    r = api.get_session_summary(str(library_dir / 'spa.csv'))
    assert r['ok'] and r['track'] == 'Spa-Francorchamps'
    assert r['top_speed'] == pytest.approx(120.0)
    assert r['lap_count'] >= 1 and r['duration'] > 0 and r['distance'] > 0
    assert r['has_gps'] is True


def test_summary_of_a_missing_file(api, tmp_path):
    assert api.get_session_summary(str(tmp_path / 'gone.csv')) == {'ok': False}


def test_scan_without_folders_says_so(api):
    r = api.scan_library()
    assert r['error'] == 'no_folders' and r['sessions'] == []


def test_scan_finds_sessions_and_keeps_the_files_own_track_in_the_cache(api, tmp_config_dir, library_dir):
    import app_config
    api.save_config({'racebox_path': str(library_dir)})
    api.rename_track([str(library_dir / 'spa.csv')], 'Spa')
    lib = api.scan_library()
    (s,) = lib['sessions']
    assert s['track'] == 'Spa' and s['track_raw'] == 'Spa-Francorchamps'
    cached = json.loads(app_config.SCAN_CACHE_FILE.read_text())['sessions']
    assert cached[0]['track'] == 'Spa-Francorchamps'
    assert any(e['type'] == 'library_changed' for e in api.events)


def test_link_and_unlink_video_keep_the_saved_scan_in_step(api, tmp_config_dir, library_dir, tmp_path):
    csv = str(library_dir / 'spa.csv')
    video = tmp_path / 'onboard.mp4'
    video.write_bytes(b'')
    _cache(tmp_config_dir, [_entry(csv)])
    api._config.offsets[csv] = 3.0
    assert api.link_video(csv, str(video)) == {'auto_sync': 0}
    (s,) = api.get_library()['sessions']
    assert s['matched'] and s['video_paths'] == [str(video)] and s['video_override']
    assert s['sync_offset'] is None
    api.unlink_video(csv)
    (s,) = api.get_library()['sessions']
    assert not s['matched'] and s['video_paths'] == [] and not s['video_override']


def test_an_unnamed_overlay_stops_following_its_preset(api, tmp_path):
    layout = {'theme': 'Dark', 'gauges': [{'type': 'Dial', 'channel': 'speed', 'x': 0, 'y': 0, 'w': .2, 'h': .2}]}
    api.save_overlay_as('Karting', layout)
    assert api._config.active_preset == 'Karting'
    api.save_overlay(layout)                      # the 0.x editor: still tied to it
    assert api._config.active_preset == 'Karting'
    api.save_overlay(layout, 'Nope')              # an unknown name changes nothing
    assert api._config.active_preset == 'Karting'
    api.save_overlay(layout, '')
    assert api._config.active_preset == ''


def test_open_folder_opens_only_directories(api, tmp_path, monkeypatch):
    opened = []
    import os
    import subprocess
    monkeypatch.setattr(os, 'startfile', lambda p: opened.append(p), raising=False)
    monkeypatch.setattr(subprocess, 'Popen', lambda args: opened.append(args[-1]))
    f = tmp_path / 'x.txt'
    f.write_text('x')
    assert api.open_folder(str(f)) is False
    assert api.open_folder(str(tmp_path / 'missing')) is False
    assert api.open_folder(str(tmp_path)) is True
    assert opened == [str(tmp_path)]
