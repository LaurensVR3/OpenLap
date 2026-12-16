"""Settings follow telemetry and video files to where they moved (a renamed
or moved data or video folder), instead of being lost with the old path."""
import shutil
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

if 'webview' not in sys.modules:
    sys.modules['webview'] = MagicMock()

from app_config import AppConfig
from path_relocation import match_moved, relocate_config


def test_a_unique_file_name_is_followed():
    assert match_moved(['D:/old/69959e4b.csv'], ['E:/new/69959e4b.csv', 'E:/new/x.csv']) == \
        {'D:/old/69959e4b.csv': 'E:/new/69959e4b.csv'}
    # Windows paths, any case
    assert match_moved(['D:\\Old\\DJI_0725.MP4'], ['E:\\New\\dji_0725.mp4']) == \
        {'D:\\Old\\DJI_0725.MP4': 'E:\\New\\dji_0725.mp4'}


def test_an_ambiguous_name_is_left_alone():
    assert match_moved(['D:/a/session.csv'], ['E:/1/session.csv', 'E:/2/session.csv']) == {}
    assert match_moved(['D:/a/session.csv', 'D:/b/session.csv'], ['E:/1/session.csv']) == {}
    assert match_moved(['D:/a/gone.csv'], ['E:/1/other.csv']) == {}


def test_every_kind_of_session_setting_is_rekeyed():
    old, new = 'D:/old/69959e4b.csv', 'E:/new/69959e4b.csv'
    sec_old, sec_new = 'D:/old/engine.ld', 'E:/new/engine.ld'
    cfg = AppConfig()
    cfg.offsets[old] = 2.5
    cfg.offset_sources[old] = 'user'
    cfg.bike_overrides[old] = True
    cfg.session_info[old] = {'info_track': 'Genk', '_video_override': 'D:/vid/DJI_0725.MP4'}
    cfg.session_notes[old] = 'rear 0.8 bar'
    cfg.secondary_source[old] = sec_old
    cfg.secondary_offsets[old] = 1.2
    cfg.second_camera[old] = {'paths': ['D:/vid/cam2.MP4'], 'offset': 0.4, 'source': 'user'}
    cfg.auto_sync_failed = [old]
    cfg.offsets['D:/still/here.csv'] = 9.0
    exists = lambda p: p == 'D:/still/here.csv'
    moved = relocate_config(cfg, [new, sec_new, 'D:/still/here.csv'],
                            ['E:/vid/DJI_0725.MP4', 'E:/vid/cam2.MP4'], exists=exists)
    assert moved[old] == new and moved[sec_old] == sec_new
    assert cfg.offsets == {new: 2.5, 'D:/still/here.csv': 9.0}
    assert cfg.offset_sources == {new: 'user'} and cfg.bike_overrides == {new: True}
    assert cfg.session_notes == {new: 'rear 0.8 bar'}
    assert cfg.session_info[new] == {'info_track': 'Genk', '_video_override': 'E:/vid/DJI_0725.MP4'}
    assert cfg.secondary_source == {new: sec_new} and cfg.secondary_offsets == {new: 1.2}
    assert cfg.second_camera[new]['paths'] == ['E:/vid/cam2.MP4']
    assert cfg.auto_sync_failed == [new]


def test_nothing_moves_while_the_old_file_is_still_there():
    cfg = AppConfig()
    cfg.offsets['D:/a/x.csv'] = 1.0
    assert relocate_config(cfg, ['E:/b/x.csv'], [], exists=lambda p: True) == {}
    assert cfg.offsets == {'D:/a/x.csv': 1.0}


def test_a_moved_data_folder_keeps_its_offsets_on_the_next_scan(tmp_config_dir, monkeypatch,
                                                                racebox_car_csv_path):
    import app_config
    monkeypatch.setattr(app_config, 'SCAN_CACHE_FILE', tmp_config_dir / 'scan_cache.json')
    monkeypatch.setattr(app_config, 'FILE_META_CACHE_FILE', tmp_config_dir / 'meta.json')
    old_dir, new_dir = tmp_config_dir / 'RaceBox Data', tmp_config_dir / 'Moved' / 'RaceBox'
    old_dir.mkdir()
    old_csv = old_dir / 'RaceBox Track Session 1.csv'
    shutil.copy(racebox_car_csv_path, old_csv)
    from webview_api import WebviewAPI
    api = WebviewAPI()
    api._config.offsets[str(old_csv)] = 3.25
    api._config.offset_sources[str(old_csv)] = 'user'
    api._config.session_notes[str(old_csv)] = 'new tyres'

    new_dir.parent.mkdir()
    shutil.move(str(old_dir), str(new_dir))
    (s,) = api.scan_all_sessions([str(new_dir)])
    new_csv = s['csv_path']
    assert new_csv.endswith('RaceBox Track Session 1.csv') and 'Moved' in new_csv
    assert s['sync_offset'] == 3.25 and s['sync_source'] == 'user'
    assert api._config.session_notes == {new_csv: 'new tyres'}
    assert AppConfig.load().offsets == {new_csv: 3.25}       # saved


def test_a_moved_video_folder_keeps_an_auto_offset(tmp_config_dir, monkeypatch):
    """The same clips at a new path are not "different video": an auto
    offset must not be cleared, nor a hand-set one flagged for review."""
    from webview_api import WebviewAPI
    api = WebviewAPI()
    csv = '/s.csv'
    api._config.offsets[csv] = 43.6
    api._config.offset_sources[csv] = 'auto'
    monkeypatch.setattr('app_config.load_scan_cache', lambda: {'sessions': [
        {'csv_path': csv, 'video_paths': ['D:/Videos/DJI_0725.MP4', 'D:/Videos/DJI_0726.MP4']}]})
    result = [{'csv_path': csv, 'video_paths': ['E:/Karting/DJI_0725.MP4', 'E:/Karting/DJI_0726.MP4'],
               'video_override': False, 'sync_offset': 43.6, 'sync_source': 'auto'}]
    api._migrate_offsets(result, {'E:/Karting/DJI_0725.MP4': 409.0, 'E:/Karting/DJI_0726.MP4': 300.0})
    assert api._config.offsets[csv] == 43.6 and not result[0]['sync_review']
