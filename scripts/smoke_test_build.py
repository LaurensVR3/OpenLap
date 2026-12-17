"""
smoke_test_build.py — Verify a build can import everything OpenLap needs.

Runs the app's --self-test mode (see openlap/self_test.py) with a module list derived
from the source tree, so nothing here has to be kept in sync by hand:

  * every module of the openlap package (except __main__, the entry point)
  * the import package of every runtime dependency in pyproject.toml, plus
    any optional-dependency groups named with --extra
  * with --export, a short real export (hidden export window + FFmpeg)

Usage:
  python scripts/smoke_test_build.py [--extra NAME ...] -- LAUNCHER...

  LAUNCHER is the command that starts OpenLap, e.g.
    dist/app/OpenLap.exe              (packaged build)
    python -m openlap                 (source checkout; --export needs the app)

Exits non-zero, listing what's broken, if any check fails.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import tomllib
from importlib.metadata import packages_distributions
from pathlib import Path

from packaging.requirements import Requirement

ROOT = Path(__file__).resolve().parent.parent


def _norm(name: str) -> str:
    return re.sub(r'[-_.]+', '-', name).lower()


def first_party_modules() -> list:
    mods = []
    for p in sorted((ROOT / 'openlap').rglob('*.py')):
        parts = p.relative_to(ROOT).with_suffix('').parts
        if parts[-1] == '__main__':
            continue
        mods.append('.'.join(parts[:-1] if parts[-1] == '__init__' else parts))
    return mods


def dependency_modules(extras: list) -> list:
    """Import names for the runtime dependencies (and chosen extras) that
    apply to this platform, e.g. Pillow -> PIL.
    The mapping comes from the installed distributions' own metadata, so it
    must run in the environment the build was made from."""
    with open(ROOT / 'pyproject.toml', 'rb') as f:
        project = tomllib.load(f)['project']
    specs = list(project['dependencies'])
    for extra in extras:
        specs += project.get('optional-dependencies', {})[extra]

    dist_to_mods: dict = {}
    for mod, dists in packages_distributions().items():
        for d in dists:
            dist_to_mods.setdefault(_norm(d), []).append(mod)

    mods = []
    for spec in specs:
        req = Requirement(spec)
        if req.marker and not req.marker.evaluate():
            continue
        candidates = [m for m in dist_to_mods.get(_norm(req.name), [])
                      if not m.startswith('_')]
        if not candidates:
            # Not installed here — list it anyway so the self-test reports
            # it by name instead of this script guessing it's fine.
            candidates = [req.name.replace('-', '_')]
        # A distribution can ship helper top-level packages too (e.g.
        # setuptools also installs pkg_resources); when one is named after the
        # distribution itself, that's the one the app actually imports.
        own = [m for m in candidates if _norm(m) == _norm(req.name)]
        mods += own or candidates
    return sorted(set(mods))


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--extra', action='append', default=[],
                    help='optional-dependency group to include (repeatable)')
    ap.add_argument('--timeout', type=float, default=300.0)
    ap.add_argument('--export', action='store_true',
                    help='also render a short export in the build (needs a display and WebView2)')
    ap.add_argument('launcher', nargs='+', help='command that starts OpenLap')
    args = ap.parse_args()

    modules = first_party_modules() + dependency_modules(args.extra)

    with tempfile.TemporaryDirectory() as tmp:
        report_path = Path(tmp) / 'self_test.json'
        launcher = list(args.launcher)
        # Windows resolves a relative executable against the caller's
        # directory, not cwd=, so make an existing path absolute first.
        if os.path.isfile(launcher[0]):
            launcher[0] = os.path.abspath(launcher[0])
        cmd = (launcher + ['--self-test', str(report_path)]
               + (['--export'] if args.export else []) + modules)
        proc = subprocess.run(cmd, cwd=ROOT, timeout=args.timeout)
        if not report_path.exists():
            print(f'Self-test wrote no report (exit code {proc.returncode}). '
                  f'The app probably failed before reaching the self-test.')
            return 1
        report = json.loads(report_path.read_text(encoding='utf-8'))

    print(f'Checked {len(modules)} modules ({"packaged build" if report["frozen"] else "source"}).')
    for mod, err in report.get('failed_imports', {}).items():
        print(f'  import {mod}: {err}')
    page = report.get('export_page', {})
    if page.get('error'):
        print(f'  export page check failed: {page["error"]}')
    for script in page.get('missing', []):
        print(f'  export page file not bundled: export_page/{script}')
    exp = report.get('export')
    if exp is not None and not exp.get('ok'):
        print(f'  export: {exp}')
    elif exp is not None:
        print(f'  export: ok ({exp.get("bytes", 0)} bytes, gauges drawn)')
    for tool, status in report.get('ffmpeg', {}).items():
        if status != 'ok':
            print(f'  {tool}: {status}')

    if report.get('ok') and proc.returncode == 0:
        print('Self-test passed.')
        return 0
    print('Self-test FAILED.')
    return 1


if __name__ == '__main__':
    sys.exit(main())
