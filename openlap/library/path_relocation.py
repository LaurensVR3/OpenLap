"""
openlap/library/path_relocation.py — Follow telemetry and video files to where they moved.

Per-session settings are keyed by the file's absolute path: sync offsets,
session info (track renames, an assigned video), notes, bike mode, a
second telemetry file, a second camera. Moving or renaming a data folder
used to lose all of them, and a moved video folder made the next scan
clear auto-detected offsets and flag hand-set ones for review.

After a scan, a path the settings name that no longer exists is matched
to a scanned file with the same file name, when exactly one missing path
and exactly one scanned (and not otherwise claimed) file share that name.
Logger and camera file names carry an id, a date or a running number
(RaceBox "69959e4b4795a823c608562c.csv", DJI "DJI_0725.MP4"), so a name
alone identifies the file; an ambiguous name is left alone rather than
guessed. The settings are then re-keyed to the new path.
"""
from __future__ import annotations

import logging
import os
from collections import defaultdict
from typing import Callable, Dict, Iterable, List

logger = logging.getLogger(__name__)

# AppConfig fields keyed by a session's telemetry path, and lists of them.
CSV_DICT_FIELDS = ('offsets', 'offset_sources', 'bike_overrides', 'session_info',
                   'session_notes', 'secondary_source', 'secondary_offsets',
                   'secondary_offset_sources', 'second_camera')
CSV_LIST_FIELDS = ('auto_sync_failed', 'secondary_sync_failed', 'offset_review')


def _name(p: str) -> str:
    return os.path.basename(p.replace('\\', '/')).lower()


def match_moved(missing: Iterable[str], found: Iterable[str]) -> Dict[str, str]:
    """old → new for each missing path whose file name is unique among the
    missing paths and occurs exactly once among *found*."""
    missing = list(dict.fromkeys(missing))
    by_name: Dict[str, List[str]] = defaultdict(list)
    for p in dict.fromkeys(found):
        by_name[_name(p)].append(p)
    miss_count: Dict[str, int] = defaultdict(int)
    for p in missing:
        miss_count[_name(p)] += 1
    out = {}
    for old in missing:
        n = _name(old)
        cands = by_name.get(n, [])
        if miss_count[n] == 1 and len(cands) == 1:
            out[old] = cands[0]
    return out


def _video_refs(cfg) -> List[str]:
    refs = []
    for cam in (cfg.second_camera or {}).values():
        refs += [p for p in (cam or {}).get('paths') or [] if p]
    for si in (cfg.session_info or {}).values():
        v = (si or {}).get('_video_override')
        if v:
            refs.append(v)
    return refs


def relocate_config(cfg, scanned_csvs: Iterable[str], scanned_videos: Iterable[str],
                    exists: Callable[[str], bool] = os.path.exists) -> Dict[str, str]:
    """Re-key *cfg*'s per-session settings from paths that no longer exist
    to the scanned files they moved to. Returns the old → new paths it
    followed (telemetry and video), empty when nothing moved. The caller
    saves the config."""
    scanned_csvs, scanned_videos = list(scanned_csvs), list(scanned_videos)
    keys = set()
    for f in CSV_DICT_FIELDS:
        keys |= set(getattr(cfg, f) or {})
    for f in CSV_LIST_FIELDS:
        keys |= set(getattr(cfg, f) or [])
    keys |= {v for v in (cfg.secondary_source or {}).values() if v}
    scanned = set(scanned_csvs)
    missing = [k for k in keys if k not in scanned and not exists(k)]
    csv_map = match_moved(missing, [p for p in scanned_csvs if p not in keys]) if missing else {}

    vrefs = _video_refs(cfg)
    vscanned = set(scanned_videos)
    vmissing = [v for v in vrefs if v not in vscanned and not exists(v)]
    vid_map = (match_moved(vmissing, [v for v in scanned_videos if v not in set(vrefs)])
               if vmissing else {})

    if csv_map:
        for f in CSV_DICT_FIELDS:
            d = getattr(cfg, f)
            for old, new in csv_map.items():
                if old in d and new not in d:
                    d[new] = d.pop(old)
        for f in CSV_LIST_FIELDS:
            setattr(cfg, f, [csv_map.get(p, p) for p in getattr(cfg, f)])
        cfg.secondary_source = {k: csv_map.get(v, v) for k, v in cfg.secondary_source.items()}
    if vid_map:
        for cam in cfg.second_camera.values():
            if cam and cam.get('paths'):
                cam['paths'] = [vid_map.get(p, p) for p in cam['paths']]
        for si in cfg.session_info.values():
            if si and si.get('_video_override') in vid_map:
                si['_video_override'] = vid_map[si['_video_override']]
    for old, new in {**csv_map, **vid_map}.items():
        logger.info('Moved: %s → %s (its settings follow it)', old, new)
    return {**csv_map, **vid_map}
