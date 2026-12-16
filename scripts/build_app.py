"""
build_app.py — Build the OpenLap 2.0 desktop app, ready to zip or install.

  1. the Python backend with PyInstaller (OpenLap.spec, OPENLAP_BUILD=backend)
     -> dist/openlap-backend/
  2. the Tauri app, which builds the UI and the export page first
     (tauri.conf.json beforeBuildCommand) -> <cargo target>/release/openlap(.exe)
  3. both put together the way the app looks for its backend
     (src-tauri/src/sidecar.rs, default_launch):
        dist/OpenLap-2/OpenLap(.exe)
        dist/OpenLap-2/resources/backend/openlap-backend(.exe) + its files

Usage:
  python scripts/build_app.py [--skip-backend] [--skip-app] [--out DIR]

Needs: the pyproject.toml dependencies with the [package] extra, Node with
`npm ci` done, Rust, and ffmpeg/ffprobe next to OpenLap.spec or on PATH
(they are bundled with the backend). Then check the result with
  python scripts/smoke_test_build.py -- dist/OpenLap-2/OpenLap.exe
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

# absolute(), not resolve(): on a mapped network drive resolve() gives the
# UNC path, which cmd.exe (and so npx) cannot use as its folder.
ROOT = Path(os.path.abspath(__file__)).parent.parent
EXE = '.exe' if sys.platform == 'win32' else ''


def run(cmd: list, env: dict | None = None) -> None:
    print('>', ' '.join(str(c) for c in cmd), flush=True)
    exe = shutil.which(cmd[0]) or cmd[0]      # npx is npx.cmd on Windows
    subprocess.run([exe, *cmd[1:]], cwd=ROOT, env=env, check=True)


def build_backend() -> Path:
    env = dict(os.environ, OPENLAP_BUILD='backend')
    run([sys.executable, '-m', 'PyInstaller', 'OpenLap.spec', '--clean', '-y'], env=env)
    out = ROOT / 'dist' / 'openlap-backend'
    if not (out / f'openlap-backend{EXE}').is_file():
        sys.exit(f'The backend build is missing {out / ("openlap-backend" + EXE)}')
    return out


def cargo_target() -> Path:
    t = os.environ.get('CARGO_TARGET_DIR')
    return Path(t) if t else ROOT / 'src-tauri' / 'target'


def build_app() -> Path:
    # --no-bundle: the installer is made from the folder this script puts
    # together (installer/OpenLap.iss on Windows).
    run(['npx', 'tauri', 'build', '--no-bundle'])
    exe = cargo_target() / 'release' / f'openlap{EXE}'
    if not exe.is_file():
        sys.exit(f'The app build is missing {exe}')
    return exe


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--skip-backend', action='store_true', help='reuse dist/openlap-backend')
    ap.add_argument('--skip-app', action='store_true', help='reuse the last Tauri build')
    ap.add_argument('--out', default=str(ROOT / 'dist' / 'OpenLap-2'))
    args = ap.parse_args()

    backend = ROOT / 'dist' / 'openlap-backend' if args.skip_backend else build_backend()
    exe = cargo_target() / 'release' / f'openlap{EXE}' if args.skip_app else build_app()

    out = Path(args.out)
    if out.exists():
        shutil.rmtree(out)
    (out / 'resources').mkdir(parents=True)
    shutil.copy2(exe, out / f'OpenLap{EXE}')
    shutil.copytree(backend, out / 'resources' / 'backend')
    print(f'\nOpenLap 2.0 is in {out}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
