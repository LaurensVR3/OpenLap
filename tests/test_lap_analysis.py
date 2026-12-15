"""Sector times, theoretical best and corner speeds for the Analysis page."""
import math
from datetime import datetime

import pytest

from data_model import DataPoint, Lap, Session


def _circle_lap(lap_num, t0, lap_time, slow_at=(), n=600, radius=150.0):
    """A lap round a circle near Spa, slowing to 40 km/h around each
    fraction in *slow_at* (corners), 100 km/h elsewhere."""
    pts = []
    lat0, lon0 = 50.437, 5.971
    for i in range(n):
        f = i / n
        a = 2 * math.pi * f
        lat = lat0 + (radius * math.sin(a)) / 111_320
        lon = lon0 + (radius * math.cos(a)) / (111_320 * math.cos(math.radians(lat0)))
        speed = 100.0
        for c in slow_at:
            d = min(abs(f - c), 1 - abs(f - c))
            speed = min(speed, 40.0 + 60.0 * min(1.0, d / 0.06))
        el = t0 + f * lap_time
        pts.append(DataPoint(record=len(pts), time=datetime(2026, 1, 1), lat=lat, lon=lon, alt=0.0,
                             speed=speed, gforce_x=0.0, gforce_y=0.0, gforce_z=1.0, lap=lap_num,
                             gyro_x=0.0, gyro_y=0.0, gyro_z=0.0, elapsed=el,
                             lap_elapsed=f * lap_time))
    return Lap(lap_num=lap_num, points=pts, duration=lap_time)


def _session(times, slow_at=(0.25, 0.7)):
    laps, t = [], 0.0
    for k, d in enumerate(times):
        laps.append(_circle_lap(k + 1, t, d, slow_at))
        t += d
    return Session(source='test', date_utc='', track='Test', configuration='', session_type='',
                   best_lap_time=min(times), all_points=[p for l in laps for p in l.points],
                   laps=laps, csv_path='x.csv')


def test_auto_sectors_split_every_lap_into_three():
    from lap_analysis import session_analysis
    a = session_analysis(_session([60.0, 58.0, 59.0]))
    assert a['sector_source'] == 'auto'
    for row, d in zip(a['laps'], [60.0, 58.0, 59.0]):
        assert len(row['sectors']) == 3
        assert sum(row['sectors']) == pytest.approx(d, abs=0.01)
        # Evenly paced laps: thirds of the lap time.
        assert row['sectors'][0] == pytest.approx(d / 3, abs=0.3)


def test_theoretical_best_adds_the_best_of_each_sector():
    from lap_analysis import session_analysis
    a = session_analysis(_session([60.0, 58.0, 59.0]))
    assert a['best_sectors'] == [min(r['sectors'][j] for r in a['laps']) for j in range(3)]
    assert a['theoretical_best'] == pytest.approx(sum(a['best_sectors']), abs=1e-3)
    assert a['theoretical_best'] <= a['best_lap'] + 1e-3


def test_corners_are_found_where_the_car_slows_and_measured_on_every_lap():
    from lap_analysis import session_analysis
    a = session_analysis(_session([60.0, 58.0, 59.0]))
    assert len(a['corners']) == 2
    for row in a['laps']:
        assert row['corners'] == [pytest.approx(40.0, abs=1.0)] * 2


def test_no_gps_means_no_sectors_or_corners_but_no_error():
    from lap_analysis import session_analysis
    s = _session([60.0, 58.0])
    for lap in s.laps:
        for p in lap.points:
            p.lat = p.lon = 0.0
    a = session_analysis(s)
    assert a['sector_source'] == 'none' and a['corners'] == []
    assert all(r['sectors'] is None for r in a['laps'])


def test_reference_map_track_stays_on_the_track_at_the_lap_ends():
    """Smoothing used to pad with zeros, pulling the lap's first and last
    points halfway to (0, 0): the ghost dot left the map at the line."""
    from video_renderer import reference_map_track
    lap = _session([60.0]).laps[0]
    lap.points[10].lat = lap.points[10].lon = 0.0      # a sample without a fix
    lats, lons = reference_map_track(lap)
    assert len(lats) == len(lons) > 100
    assert min(lats) > 50.43 and max(lats) < 50.45
    assert min(lons) > 5.96 and max(lons) < 5.99


def test_export_workers_default_to_all_cores_but_two(monkeypatch):
    import export_runner
    monkeypatch.setattr(export_runner.os, 'cpu_count', lambda: 16)
    assert export_runner.export_workers(0) == 12      # automatic, capped
    assert export_runner.export_workers(None) == 12
    assert export_runner.export_workers(6) == 6       # a chosen number is kept
    assert export_runner.export_workers(64) == 16     # but not past the cores
    monkeypatch.setattr(export_runner.os, 'cpu_count', lambda: 2)
    assert export_runner.export_workers(0) == 1
