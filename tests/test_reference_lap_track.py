"""Personal-best and day-best reference laps find other sessions by the track
name saved in the scan cache. The page used to be the only thing that filled
it in, and after a rescan it never did, so every entry was saved with an empty
track and no reference lap was ever found (Delta stuck at +0.000)."""
import shutil

import pytest


@pytest.fixture
def api(tmp_config_dir, monkeypatch):
    import app_config
    monkeypatch.setattr(app_config, 'FILE_META_CACHE_FILE', tmp_config_dir / 'meta.json')
    monkeypatch.setattr(app_config, 'SCAN_CACHE_FILE', tmp_config_dir / 'scan.json')
    from webview_api import WebviewAPI
    return WebviewAPI()


def _sessions(tmp_path, racebox_car_csv_path, n=2):
    paths = []
    for i in range(n):
        p = tmp_path / f'session_{i}.csv'
        shutil.copy(racebox_car_csv_path, p)
        paths.append(str(p))
    # As a fresh scan hands them to the page: no track yet.
    return [{'csv_path': p, 'source': 'RaceBox', 'track': '', 'laps': '', 'best': None}
            for p in paths]


def test_saving_the_scan_cache_fills_in_missing_track_names(api, tmp_path, racebox_car_csv_path):
    from app_config import load_scan_cache
    api.save_sessions_cache(_sessions(tmp_path, racebox_car_csv_path))
    assert [s['track'] for s in load_scan_cache()['sessions']] == ['Spa-Francorchamps'] * 2


def test_a_track_name_already_set_is_kept(api, tmp_path, racebox_car_csv_path):
    from app_config import load_scan_cache
    sessions = _sessions(tmp_path, racebox_car_csv_path, n=1)
    sessions[0]['track'] = 'Spa (renamed)'
    api.save_sessions_cache(sessions)
    assert load_scan_cache()['sessions'][0]['track'] == 'Spa (renamed)'


def test_personal_best_reference_is_found_after_a_rescan(api, tmp_path, racebox_car_csv_path):
    from app_config import load_scan_cache
    from reference_resolver import resolve_reference_lap
    sessions = _sessions(tmp_path, racebox_car_csv_path)
    api.save_sessions_cache(sessions)

    current = api._load_session(sessions[0]['csv_path'])
    lap, desc = resolve_reference_lap('personal_best', current, {}, load_scan_cache(),
                                      load_session_fn=api._load_session)
    assert lap is not None, desc
    assert lap.duration == pytest.approx(61.0)
