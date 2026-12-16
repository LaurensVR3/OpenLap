import sys
import os
from pathlib import Path

import pytest

# Ensure the project root is importable
sys.path.insert(0, str(Path(__file__).parent.parent))

FIXTURES_DIR = Path(__file__).parent / "fixtures"


@pytest.fixture
def racebox_car_csv_path():
    return str(FIXTURES_DIR / "racebox_car.csv")


@pytest.fixture
def racebox_bike_csv_path():
    return str(FIXTURES_DIR / "racebox_bike.csv")


@pytest.fixture
def aim_csv_path():
    return str(FIXTURES_DIR / "aim_session.csv")


@pytest.fixture
def not_telemetry_csv_path():
    return str(FIXTURES_DIR / "not_a_telemetry_file.csv")


@pytest.fixture
def racebox_car_session(racebox_car_csv_path):
    from racebox_data import load_csv
    return load_csv(racebox_car_csv_path)


@pytest.fixture(autouse=True)
def _private_best_lap_index(tmp_path_factory, monkeypatch):
    """Keep tests' best-lap index out of ~/.openlap."""
    import best_lap_index
    import export_runner
    monkeypatch.setattr(best_lap_index, "INDEX_FILE",
                        tmp_path_factory.mktemp("bestlaps") / "best_laps.json")
    monkeypatch.setattr(export_runner, "_BEST_LAPS", None)


@pytest.fixture
def tmp_config_dir(tmp_path, monkeypatch):
    """Redirect config to a temp dir so tests don't touch ~/.openlap/config.json."""
    import app_config
    fake_config = tmp_path / "config.json"
    nonexistent = tmp_path / "nonexistent.json"
    monkeypatch.setattr(app_config, "CONFIG_FILE", fake_config)
    monkeypatch.setattr(app_config, "_OLD_CONFIG_V2", nonexistent)
    monkeypatch.setattr(app_config, "_OLD_CONFIG_V1", nonexistent)
    return tmp_path


class SolidGaugeRenderer:
    """Stands in for the export window (canvas_export.CanvasRenderer), which
    needs the app's webview: same interface, draws every gauge as an opaque
    grey box. *fail*: an exception get() raises, as when the page fails.
    canvas_export's own protocol is tested in test_canvas_export.py."""

    def __init__(self, fail: Exception = None):
        self.fail = fail
        self.frames = []               # per frame: the gauges drawn

    def start_job(self, ctx):
        import numpy as np
        self.tiles = {t['idx']: t for t in ctx['tiles']}
        aw, ah = ctx['atlas']
        self.atlas = np.zeros((ah, aw, 4), dtype=np.uint8)

    def submit(self, frames):
        renderer = self

        class _Batch:
            def get(self, timeout=120.0):
                if renderer.fail is not None:
                    raise renderer.fail
                return (renderer._draw(f) for f in frames)
        return _Batch()

    def _draw(self, gauges):
        self.frames.append([(idx, gtype) for idx, _el, gtype, *_ in gauges])
        for idx, *_ in gauges:
            t = self.tiles[idx]
            self.atlas[t['ay']:t['ay'] + t['h'], t['ax']:t['ax'] + t['w']] = (128, 128, 128, 255)
        return memoryview(self.atlas).cast('B')


@pytest.fixture(autouse=True)
def gauge_renderer(monkeypatch):
    """Exports in tests draw with SolidGaugeRenderer, never a real window."""
    import canvas_export
    r = SolidGaugeRenderer()
    monkeypatch.setattr(canvas_export, 'app_renderer', lambda: r)
    return r
