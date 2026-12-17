"""
openlap/library/best_lap_index.py — each session's fastest lap, remembered on disk.

The personal-best and day-best reference laps are the fastest lap of every
session at a track (of the day). Finding one used to parse every one of those
files, 6–17 s for a library of 38 sessions, again after every restart. This
index keeps each file's best lap time, keyed on what the laps depend on (the
file's size and mtime, an attached secondary file, its offset, and the user's
start/finish and sector lines), so a lookup parses only the winning session
and only files that changed are read again.
"""
from __future__ import annotations

import json
import logging
import os
import threading
from pathlib import Path
from typing import Callable, Optional

logger = logging.getLogger(__name__)

INDEX_FILE = Path.home() / '.openlap' / 'best_laps.json'


class BestLapIndex:
    """csv path -> {sig, best, lap_num}; *sig* is the caller's description of
    everything the session's laps depend on, so a changed file or changed
    track lines is a miss, never a stale hit."""

    def __init__(self, path: Optional[Path] = None):
        self._path = Path(path) if path else INDEX_FILE
        self._lock = threading.Lock()
        self._data: Optional[dict] = None
        self._dirty = False

    def _load(self) -> dict:
        if self._data is None:
            try:
                with open(self._path, 'r', encoding='utf-8') as f:
                    self._data = json.load(f).get('sessions', {})
            except Exception:
                self._data = {}
        return self._data

    @staticmethod
    def _key(csv_path: str) -> str:
        return os.path.normcase(os.path.abspath(csv_path))

    def get(self, csv_path: str, sig: str) -> Optional[dict]:
        """The stored entry for *csv_path* if it was made with *sig*."""
        with self._lock:
            e = self._load().get(self._key(csv_path))
        return e if e and e.get('sig') == sig else None

    def put(self, csv_path: str, sig: str, best: Optional[float], lap_num: Optional[int]) -> None:
        with self._lock:
            self._load()[self._key(csv_path)] = {'sig': sig, 'best': best, 'lap_num': lap_num}
            self._dirty = True

    def best_of(self, csv_path: str, sig: str, load_session: Callable) -> Optional[float]:
        """Fastest timed lap of *csv_path* in seconds (None: no timed laps),
        from the index, else by loading the session and remembering it."""
        e = self.get(csv_path, sig)
        if e is not None:
            return e.get('best')
        try:
            sess = load_session(csv_path)
            lap = sess.fastest_lap if sess else None
        except Exception as ex:
            logger.debug('best_lap_index: could not load %s: %s', csv_path, ex)
            return None      # unreadable now; try again next time
        best = float(lap.duration) if lap and lap.duration else None
        self.put(csv_path, sig, best, lap.lap_num if lap else None)
        return best

    def save(self) -> None:
        with self._lock:
            if not self._dirty or self._data is None:
                return
            data = dict(self._data)
            self._dirty = False
        try:
            from openlap.utils import write_json_atomic
            self._path.parent.mkdir(parents=True, exist_ok=True)
            write_json_atomic(self._path, {'sessions': data})
        except Exception:
            logger.debug('best_lap_index: could not save %s', self._path, exc_info=True)
