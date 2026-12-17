"""
openlap/telemetry/lap_analysis.py — the numbers a telemetry analysis puts next to the video:
sector times per lap, the best of each sector and the theoretical best lap
they add up to, and each lap's minimum speed in every corner.

Sectors are split at the user's sector lines (see lap_detection) when the
session has them, else at two automatic lines placed at a third and two
thirds of the fastest lap's distance, square to the direction of travel:
lines by place, so every lap is split at the same spots on the track.

Corners are the low points of the fastest lap's speed (a slow-down of at
least a few km/h); each lap's corner speed is its minimum within a short
distance of that place.
"""
from __future__ import annotations

import math
from typing import List, Optional

import numpy as np

AUTO_SECTORS = 3
_R = 6371000.0


def _xy(lat, lon, lat0, lon0):
    """Metres east/north of (lat0, lon0)."""
    lat = np.asarray(lat, dtype=float)
    lon = np.asarray(lon, dtype=float)
    k = math.cos(math.radians(lat0))
    return np.radians(lon - lon0) * _R * k, np.radians(lat - lat0) * _R


def _dist(points) -> np.ndarray:
    from openlap.telemetry.delta_time import compute_lap_profile
    return compute_lap_profile(_Pts(points))[1]


class _Pts:
    def __init__(self, pts):
        self.points = pts


def _has_gps(lap) -> bool:
    good = sum(1 for p in lap.points if p.lat and p.lon)
    return good >= max(10, len(lap.points) // 2)


def auto_sector_lines(lap, n: int = AUTO_SECTORS) -> List[dict]:
    """Sector lines at 1/n … (n-1)/n of *lap*'s distance."""
    from openlap.telemetry.lap_detection import line_at
    if lap is None or not _has_gps(lap):
        return []
    pts = [p for p in lap.points if p.lat and p.lon]
    d = _dist(pts)
    total = float(d[-1]) if len(d) else 0.0
    if total < 200:
        return []
    out = []
    for i in range(1, n):
        j = int(np.searchsorted(d, total * i / n))
        j = min(max(j, 0), len(pts) - 1)
        line = line_at(pts, pts[j].lat, pts[j].lon)
        if line is None:
            return []
        out.append(line.to_dict())
    return out


def find_corners(lap, min_drop_kmh: float = 6.0, min_gap_m: float = 60.0) -> List[dict]:
    """Corners of *lap*: local speed minima that the car slows at least
    *min_drop_kmh* into and accelerates out of, at least *min_gap_m* apart."""
    if lap is None or not _has_gps(lap) or len(lap.points) < 20:
        return []
    pts = [p for p in lap.points if p.lat and p.lon]
    d = _dist(pts)
    v = np.array([p.speed for p in pts], dtype=float)
    # Smooth over ~15 m against GPS speed noise.
    step = max(1e-3, float(d[-1]) / max(1, len(d) - 1))
    win = max(1, int(round(15.0 / step)))
    if win > 1:
        kernel = np.ones(win) / win
        v = np.convolve(np.pad(v, (win // 2, win - 1 - win // 2), mode='edge'), kernel, mode='valid')
    gap = max(1, int(round(min_gap_m / step)))
    idx = _minima(v, min_drop_kmh, gap)
    return [{'num': n + 1, 'dist': float(d[i]), 'lat': pts[i].lat, 'lon': pts[i].lon,
             'speed': float(pts[i].speed)} for n, i in enumerate(idx)]


def _minima(v: np.ndarray, prominence: float, gap: int) -> List[int]:
    """Local minima of *v* that rise at least *prominence* on both sides
    before a lower value, at least *gap* samples apart (the lower one wins).
    scipy.signal.find_peaks does this too, but importing it takes seconds."""
    n = len(v)
    cand = [i for i in range(1, n - 1) if v[i] < v[i - 1] and v[i] <= v[i + 1]]
    keep = []
    for i in cand:
        left = v[i]
        j = i - 1
        while j >= 0 and v[j] >= v[i]:
            left = max(left, v[j]); j -= 1
        right = v[i]
        j = i + 1
        while j < n and v[j] >= v[i]:
            right = max(right, v[j]); j += 1
        if min(left, right) - v[i] >= prominence:
            keep.append(i)
    out: List[int] = []
    for i in sorted(keep, key=lambda i: v[i]):
        if all(abs(i - j) >= gap for j in out):
            out.append(i)
    return sorted(out)


def corner_speeds(lap, corners: List[dict], window_m: float = 30.0) -> List[Optional[float]]:
    """*lap*'s minimum speed near each corner (None where it has no GPS there)."""
    if not corners or not _has_gps(lap):
        return [None] * len(corners)
    pts = [p for p in lap.points if p.lat and p.lon]
    d = _dist(pts)
    total = float(d[-1]) or 1.0
    ref_total = max(c['dist'] for c in corners) or 1.0
    lat0, lon0 = corners[0]['lat'], corners[0]['lon']
    x, y = _xy([p.lat for p in pts], [p.lon for p in pts], lat0, lon0)
    v = np.array([p.speed for p in pts], dtype=float)
    out = []
    for c in corners:
        cx, cy = _xy(c['lat'], c['lon'], lat0, lon0)
        r2 = (x - cx) ** 2 + (y - cy) ** 2
        # Only the part of the lap around the corner's share of the distance:
        # a circuit can pass close to itself elsewhere.
        frac = c['dist'] / max(ref_total, total)
        near = np.abs(d / total - frac) < 0.2
        if not near.any():
            out.append(None)
            continue
        r2 = np.where(near, r2, np.inf)
        i = int(np.argmin(r2))
        if not math.isfinite(r2[i]) or r2[i] > 40.0 ** 2:
            out.append(None)
            continue
        sel = np.abs(d - d[i]) <= window_m
        out.append(float(v[sel].min()))
    return out


def session_analysis(session) -> dict:
    """{sector_source, sector_lines, laps: [{lap_idx, sectors, max_speed,
    corners}], best_sectors, theoretical_best, best_lap, corners}"""
    from openlap.telemetry.lap_detection import sector_boundaries
    laps = session.laps
    fastest = session.fastest_lap
    lines = list(getattr(session, 'sector_lines', None) or [])
    source = 'lines' if lines else 'auto'
    if not lines:
        lines = auto_sector_lines(fastest)
    corners = find_corners(fastest)

    rows = []
    for i, lap in enumerate(laps):
        timed = not lap.is_outlap and not lap.is_inlap
        row = {'lap_idx': i, 'sectors': None, 'max_speed': lap.max_speed if lap.points else None,
               'corners': None}
        if timed and lines and lap.duration:
            b = sector_boundaries(lap, lines)
            if b is not None:
                bounds = [0.0] + b + [lap.duration]
                secs = [bounds[j + 1] - bounds[j] for j in range(len(bounds) - 1)]
                if all(s > 0 for s in secs):
                    row['sectors'] = [round(s, 3) for s in secs]
        if timed and corners:
            row['corners'] = [None if s is None else round(s, 1) for s in corner_speeds(lap, corners)]
        rows.append(row)

    n = len(lines) + 1 if lines else 0
    best = []
    for j in range(n):
        vals = [r['sectors'][j] for r in rows if r['sectors']]
        best.append(min(vals) if vals else None)
    theo = round(sum(best), 3) if best and all(b is not None for b in best) else None
    return {'sector_source': source if lines else 'none', 'sector_lines': lines,
            'laps': rows, 'best_sectors': best, 'theoretical_best': theo,
            'best_lap': round(fastest.duration, 3) if fastest else None,
            'corners': corners}
