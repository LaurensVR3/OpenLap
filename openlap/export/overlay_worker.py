"""
openlap/export/overlay_worker.py — What each gauge shows in one export frame, and where.
=========================================================================
The export draws its gauges with the app's Canvas renderers
(openlap/export/canvas_export.py, ui/src/engine/gauges/). This module lays them out and
feeds them: gauge_rect places a gauge in the frame, atlas_layout packs
every drawn gauge into one compact *atlas* image (FFmpeg crops the gauges
back out and overlays each at its position), and frame_gauges gives each
gauge's data for one frame, the same dicts the editor preview draws from.

At 2.7K the gauges are spread over the whole frame but cover a fraction of
it, so an atlas of just their pixels is far less to draw, send and overlay
than a frame-sized canvas.
"""
from __future__ import annotations

import logging
import os
from typing import Tuple

logger = logging.getLogger(__name__)

# (path, mtime, w, h) → the image resized, as RGBA.
_IMAGE_CACHE: dict = {}


def default_layout() -> dict:
    """Return a default overlay layout dict (used when no config is present)."""
    return {
        'is_bike': False,
        'theme':   'Dark',
        'gauges': [
            {'type': 'Circuit', 'visible': True, 'x': 0.74, 'y': 0.02, 'w': 0.24, 'h': 0.30},
            {'type': 'Dial',    'channel': 'speed',      'visible': True, 'x': 0.01, 'y': 0.74, 'w': 0.13, 'h': 0.23},
            {'type': 'Bar',     'channel': 'gforce_lat', 'visible': True, 'x': 0.15, 'y': 0.74, 'w': 0.10, 'h': 0.23},
            {'type': 'Bar',     'channel': 'gforce_lon', 'visible': True, 'x': 0.26, 'y': 0.74, 'w': 0.10, 'h': 0.23},
            {'type': 'Numeric', 'channel': 'lap_time',   'visible': True, 'x': 0.37, 'y': 0.74, 'w': 0.13, 'h': 0.23},
        ],
    }


_MAP_TYPES = ('Circuit', 'Zoomed', 'Progress')


def gauge_rect(g: dict, vw: int, vh: int) -> Tuple[int, int, int, int]:
    """Pixel rectangle (x, y, w, h) a gauge is drawn at in a vw×vh frame."""
    x = int(g.get('x', 0.0) * vw)
    y = int(g.get('y', 0.0) * vh)
    w = max(32, int(g.get('w', 0.12) * vw))
    h = max(24, int(g.get('h', 0.20) * vh))
    if g.get('type') in _MAP_TYPES:
        w, h = max(60, w), max(60, h)
    return x, y, w, h


def _gauge_drawn(g: dict, show_map: bool, show_telemetry: bool) -> bool:
    if not g.get('visible', True) or g.get('type') == 'Video':
        return False          # a second video, overlaid by FFmpeg itself (video_layers)
    if g.get('type') in _MAP_TYPES:
        return show_map
    if g.get('type') in ('Info', 'Scoreboard', 'Image'):
        return True
    return show_telemetry


def atlas_layout(layout: dict, vw: int, vh: int, show_map: bool = True,
                 show_telemetry: bool = True):
    """Pack every drawn gauge into one atlas image.

    Returns (tiles, (atlas_w, atlas_h)) with tiles a list of dicts
    {idx, x, y, w, h, ax, ay}: gauge index in the layout, its position and
    size in the frame, and its slot in the atlas. Sizes and atlas positions
    are even (4:2:0 video cannot be cropped at odd offsets); frame positions
    are rounded to even for the same reason, at most a 1 px shift. Tiles
    keep layout order, which is the order FFmpeg overlays them in, so
    overlapping gauges stack exactly as they do in the editor. Returns
    ([], None) when nothing is drawn.
    """
    import math
    tiles = []
    for idx, g in enumerate((layout or {}).get('gauges', [])):
        if not _gauge_drawn(g, show_map, show_telemetry):
            continue
        x, y, w, h = gauge_rect(g, vw, vh)
        tiles.append({'idx': idx, 'x': x // 2 * 2, 'y': y // 2 * 2,
                      'w': w + w % 2, 'h': h + h % 2})
    if not tiles:
        return [], None
    area  = sum(t['w'] * t['h'] for t in tiles)
    width = max(max(t['w'] for t in tiles), int(math.sqrt(area) * 1.2))
    width += width % 2
    # Shelf packing, tallest first: rows of tiles left to right.
    x = y = shelf = 0
    for t in sorted(tiles, key=lambda t: -t['h']):
        if x and x + t['w'] > width:
            y, x, shelf = y + shelf, 0, 0
        t['ax'], t['ay'] = x, y
        x += t['w']
        shelf = max(shelf, t['h'])
    height = y + shelf
    return tiles, (width, height + height % 2)


def _image_gauge(g: dict, gw: int, gh: int):
    import numpy as np
    image_path = g.get('image_path', '')
    if not image_path or not os.path.isfile(image_path):
        return None
    if os.path.getsize(image_path) > 50 * 1024 * 1024:
        logger.debug('Skipping oversized image (>50 MB): %s', image_path)
        return None
    from PIL import Image as _PILImage
    cache_key = (image_path, os.path.getmtime(image_path), gw, gh)
    rgba = _IMAGE_CACHE.get(cache_key)
    if rgba is None:
        img = _PILImage.open(image_path).convert('RGBA').resize((gw, gh), _PILImage.LANCZOS)
        rgba = _IMAGE_CACHE[cache_key] = np.array(img)
    opacity = float(g.get('opacity', 1.0))
    if opacity < 1.0:
        rgba = rgba.copy()
        rgba[:, :, 3] = (rgba[:, :, 3] * opacity).astype(rgba.dtype)
    return rgba


def frame_gauges(ctx: dict, frame: dict):
    """What every drawn gauge shows in one frame, renderer-independent.

    Yields (idx, element, gtype, data, w, h): the gauge's index in the
    layout, 'gauge' / 'map' or 'image' (data is then the gauge dict itself),
    its type, the data dict its renderer takes, and its size in pixels."""
    vw, vh = ctx['vw'], ctx['vh']
    tiles = {t['idx']: t for t in ctx['tiles']}
    layout = ctx['layout'] or default_layout()
    theme  = layout.get('theme', 'Dark')
    speed_unit = ctx.get('speed_unit', 'kmh')
    extra_meta = ctx.get('extra_meta') or {}

    history     = frame.get('history') or []
    ref_history = frame.get('ref_history') or []
    cur_pt_idx  = frame.get('cur_map_idx', 0)
    lap_lats, lap_lons = ctx.get('map_lats') or [], ctx.get('map_lons') or []
    ref_lats, ref_lons = ctx.get('ref_lats') or [], ctx.get('ref_lons') or []

    for idx, g in enumerate(layout.get('gauges', [])):
        if not _gauge_drawn(g, ctx['show_map'], ctx['show_telemetry']) or idx not in tiles:
            continue
        gtype   = g.get('type', 'Dial')
        channel = g.get('channel', 'speed')
        _, _, gw, gh = gauge_rect(g, vw, vh)
        try:
            item = _gauge_frame_data(ctx, g, gtype, channel, theme, speed_unit, extra_meta,
                                     history, ref_history, cur_pt_idx,
                                     lap_lats, lap_lons, ref_lats, ref_lons)
        except Exception as e:
            logger.debug('Failed to build data for gauge %s/%s: %s', gtype, channel, e)
            continue
        if item is not None:
            element, gd = item
            yield idx, element, gtype, gd, gw, gh


def _gauge_frame_data(ctx, g, gtype, channel, theme, speed_unit, extra_meta,
                      history, ref_history, cur_pt_idx,
                      lap_lats, lap_lons, ref_lats, ref_lons):
    """(element, data) for one gauge in one frame, or None when it shows
    nothing (see frame_gauges)."""
    from openlap.export.gauge_channels import gauge_data, GAUGE_CHANNELS, build_multi_data, gauge_data_lap_info
    if gtype == 'Info':
        gd = dict(ctx.get('session_meta') or {})
        # Per-gauge overrides only fill fields the session doesn't
        # provide, so session data wins over stale editor text.
        for k, v in (g.get('info_overrides') or {}).items():
            if v and not gd.get(f'info_{k}'):
                gd[f'info_{k}'] = v
        gd['selected_fields'] = g.get('selected_fields') or g.get('channels') or []
        gd['_theme'] = theme
        return 'gauge', gd

    if gtype == 'Scoreboard':
        gd = gauge_data_lap_info(history)
        gd['selected_fields'] = g.get('selected_fields') or ['lap', 'best', 'current', 'delta']
        gd['_theme'] = theme
        return 'gauge', gd

    if gtype == 'Image':
        return 'image', g

    if gtype in _MAP_TYPES:
        if not lap_lats:
            return None
        ref_duration = ctx.get('ref_duration', 0.0)
        if ref_lats:
            if ref_duration > 0 and history:
                cur_elapsed = history[-1].get('t', 0.0)
                ref_frac    = min(1.0, max(0.0, cur_elapsed / ref_duration))
                ref_cur_idx = int(ref_frac * max(0, len(ref_lats) - 1))
            else:
                ref_cur_idx = int(cur_pt_idx / max(1, len(lap_lats) - 1)
                                  * max(0, len(ref_lats) - 1))
        else:
            ref_cur_idx = 0
        osm_on = g.get('track_map_enabled', True)
        return 'map', {
            'lats': lap_lats, 'lons': lap_lons, 'cur_idx': cur_pt_idx,
            '_theme': theme,
            'zoom_radius_m':  g.get('zoom_radius_m', 150),
            'show_ref':       g.get('show_ref', True),
            'ref_lats':       ref_lats,
            'ref_lons':       ref_lons,
            'ref_cur_idx':    ref_cur_idx,
            'track_map_lats':  ctx.get('track_map_lats', []) if osm_on else [],
            'track_map_lons':  ctx.get('track_map_lons', []) if osm_on else [],
            'track_map_areas': ctx.get('track_map_areas', []) if osm_on else [],
        }

    if not history:
        return None
    if gtype == 'Multi-Line':
        sub_channels = g.get('multi_channels') or g.get('channels') or []
        if not sub_channels:
            return None
        gd = build_multi_data(sub_channels, history, ref_history,
                              unit=speed_unit, extra_meta=extra_meta)
        gd['_theme'] = theme
        return 'gauge', gd

    if gtype == 'G-Meter':
        channel = 'g_meter'   # fixed by the type itself, not user-selectable
    gd = gauge_data(channel, history, unit=speed_unit, extra_meta=extra_meta)
    gd['lap_duration'] = ctx.get('lap_duration', 0.0)
    gd['is_bike']      = ctx.get('is_bike', False)
    gd['_theme']       = theme
    cur_elapsed = history[-1].get('t', 0.0)
    gd['sectors'] = [
        {**s, 'done': s['done'] and s.get('boundary_elapsed', float('inf')) <= cur_elapsed}
        for s in ctx.get('sectors') or []
    ]
    if channel == 'speed':
        gd['max_val'] = ctx.get('max_speed', gd['max_val'])
    if ref_history and channel in GAUGE_CHANNELS:
        hk = GAUGE_CHANNELS[channel]['hist_key']
        ref_vals = [p.get(hk, 0.0) for p in ref_history]
        if channel == 'speed' and speed_unit != 'kmh':
            from openlap.units import KMH_PER_UNIT
            factor = KMH_PER_UNIT.get(speed_unit, 1.0)
            ref_vals = [v * factor for v in ref_vals]
        gd['ref_history_vals'] = ref_vals
    elif ref_history and channel in ref_history[-1]:
        # A channel of the logger's own, recorded on the reference lap too.
        gd['ref_history_vals'] = [p.get(channel, 0.0) for p in ref_history]
    if gtype == 'G-Meter':
        gd['history_gy'] = [p.get('gy', 0.0) for p in history]
        gd['value_gy']   = history[-1].get('gy', 0.0)
    return 'gauge', gd
