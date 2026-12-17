"""One version: openlap/_version.py. The app shell (Tauri, Cargo) and the UI
package must carry the same, or the installer, the About box and the update
check would disagree."""
import json
import re
from pathlib import Path

from openlap._version import __version__

ROOT = Path(__file__).resolve().parent.parent


def test_tauri_config_matches():
    conf = json.loads((ROOT / 'src-tauri' / 'tauri.conf.json').read_text(encoding='utf-8'))
    assert conf['version'] == __version__


def test_cargo_matches():
    cargo = (ROOT / 'src-tauri' / 'Cargo.toml').read_text(encoding='utf-8')
    assert re.search(r'^version = "([^"]+)"', cargo, re.M).group(1) == __version__


def test_package_json_matches():
    pkg = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))
    assert pkg['version'] == __version__
