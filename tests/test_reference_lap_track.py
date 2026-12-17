"""Personal-best and day-best reference laps find other sessions by the track
name saved in the scan cache. The page used to be the only thing that filled
it in, and after a rescan it never did, so every entry was saved with an empty
track and no reference lap was ever found (Delta stuck at +0.000)."""
import shutil

import pytest


@pytest.fixture
def api(tmp_config_dir, monkeypatch):
    from openlap import app_config
    monkeypatch.setattr(app_config, 'FILE_META_CACHE_FILE', tmp_config_dir / 'meta.json')
    monkeypatch.setattr(app_config, 'SCAN_CACHE_FILE', tmp_config_dir / 'scan.json')
    from openlap.api.backend import BackendAPI
    return BackendAPI()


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
    from openlap.app_config import load_scan_cache
    api.save_sessions_cache(_sessions(tmp_path, racebox_car_csv_path))
    assert [s['track'] for s in load_scan_cache()['sessions']] == ['Spa-Francorchamps'] * 2


def test_a_track_name_already_set_is_kept(api, tmp_path, racebox_car_csv_path):
    from openlap.app_config import load_scan_cache
    sessions = _sessions(tmp_path, racebox_car_csv_path, n=1)
    sessions[0]['track'] = 'Spa (renamed)'
    api.save_sessions_cache(sessions)
    assert load_scan_cache()['sessions'][0]['track'] == 'Spa (renamed)'


def test_personal_best_reference_is_found_after_a_rescan(api, tmp_path, racebox_car_csv_path):
    from openlap.app_config import load_scan_cache
    from openlap.library.reference_resolver import resolve_reference_lap
    sessions = _sessions(tmp_path, racebox_car_csv_path)
    api.save_sessions_cache(sessions)

    current = api._load_session(sessions[0]['csv_path'])
    lap, desc = resolve_reference_lap('personal_best', current, {}, load_scan_cache(),
                                      load_session_fn=api._load_session)
    assert lap is not None, desc
    assert lap.duration == pytest.approx(61.0)


def test_personal_best_loads_only_the_fastest_session_once_indexed(api, tmp_path, racebox_car_csv_path):
    from openlap.app_config import load_scan_cache
    from openlap.library.reference_resolver import resolve_reference_lap
    sessions = _sessions(tmp_path, racebox_car_csv_path, n=3)
    api.save_sessions_cache(sessions)
    current = api._load_session(sessions[0]['csv_path'])

    loaded = []
    def load(p):
        loaded.append(p)
        return api._load_session(p)

    best_of = lambda p: api._best_laps.best_of(p, api._session_sig(p), load)
    lap, desc = resolve_reference_lap('personal_best', current, {}, load_scan_cache(),
                                      load_session_fn=load, best_of=best_of)
    assert lap is not None, desc
    assert lap.duration == pytest.approx(61.0)
    assert len(loaded) == 4          # indexing reads every session once, then the winner

    loaded.clear()
    lap, desc = resolve_reference_lap('personal_best', current, {}, load_scan_cache(),
                                      load_session_fn=load, best_of=best_of)
    assert lap is not None and len(loaded) == 1   # from the index: the winner only


def test_best_lap_index_survives_a_restart_and_notices_changed_files(tmp_path, racebox_car_csv_path):
    import os
    from openlap.library.best_lap_index import BestLapIndex
    p = tmp_path / 's.csv'
    shutil.copy(racebox_car_csv_path, p)
    from openlap.telemetry.session_loader import load_file

    calls = []
    def load(path):
        calls.append(path)
        return load_file(path)

    def sig():
        st = os.stat(p)
        return f'{st.st_size}:{st.st_mtime_ns}'

    idx = BestLapIndex(tmp_path / 'idx.json')
    assert idx.best_of(str(p), sig(), load) == pytest.approx(61.0)
    idx.save()
    again = BestLapIndex(tmp_path / 'idx.json')
    assert again.best_of(str(p), sig(), load) == pytest.approx(61.0)
    assert len(calls) == 1           # second answer came from disk

    os.utime(p, ns=(os.stat(p).st_atime_ns, os.stat(p).st_mtime_ns + 10**9))
    assert again.best_of(str(p), sig(), load) == pytest.approx(61.0)
    assert len(calls) == 2           # changed file: read again


def test_reference_preview_says_which_lap_and_session_it_is(api, tmp_path, racebox_car_csv_path):
    sessions = _sessions(tmp_path, racebox_car_csv_path, n=2)
    api.save_sessions_cache(sessions)
    laps = api.get_laps(sessions[0]['csv_path'])
    k = next(l['lap_idx'] for l in laps if not l['is_outlap'] and not l['is_inlap'])
    r = api.get_reference_preview(sessions[0]['csv_path'], k, 'session_best')
    assert r['ok']
    assert r['ref_csv'] == sessions[0]['csv_path']
    best = next(l for l in laps if l['is_best'])
    assert r['ref_lap_idx'] == best['lap_idx']
    assert r['ref_elapsed_start'] == pytest.approx(best['elapsed_start'], abs=1e-3)


def test_sessions_at_track_lists_the_current_one_first_with_best_laps(api, tmp_path, racebox_car_csv_path):
    sessions = _sessions(tmp_path, racebox_car_csv_path, n=3)
    for i, s in enumerate(sessions):
        s['csv_start'] = f'2026-0{i + 1}-01T10:00:00'
    api.save_sessions_cache(sessions)
    rows = api.get_sessions_at_track(sessions[1]['csv_path'])
    assert [r['csv_path'] for r in rows] == [sessions[1]['csv_path'], sessions[2]['csv_path'],
                                             sessions[0]['csv_path']]
    assert rows[0]['current'] and not rows[1]['current']
    assert all(r['best'] == pytest.approx(61.0) for r in rows)


def test_session_notes_are_kept_and_cleared(tmp_path, monkeypatch):
    from openlap import app_config
    monkeypatch.setattr(app_config, 'CONFIG_FILE', tmp_path / 'config.json')
    from openlap.api.backend import BackendAPI
    api = BackendAPI.__new__(BackendAPI)
    import threading
    api._config_lock = threading.Lock()
    api._config = app_config.AppConfig()
    api.set_session_notes('a.csv', '  rear 0.8 bar, 11/80 gearing \n')
    assert api._config.session_notes == {'a.csv': 'rear 0.8 bar, 11/80 gearing'}
    assert app_config.AppConfig.load().session_notes == {'a.csv': 'rear 0.8 bar, 11/80 gearing'}
    api.set_session_notes('a.csv', '   ')
    assert api._config.session_notes == {}
