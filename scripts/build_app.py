"""
build_app.py — Build the OpenLap desktop app, ready to zip or install.

  1. the export page, then the Python backend that bundles it, with
     PyInstaller (bundle/openlap-backend.spec)
     -> dist/openlap-backend/
  2. the Tauri app, which builds the UI and the export page first
     (tauri.conf.json beforeBuildCommand) -> <cargo target>/release/openlap(.exe)
  3. both put together the way the app looks for its backend
     (src-tauri/src/sidecar.rs, default_launch):
        dist/app/OpenLap(.exe)
        dist/app/resources/backend/openlap-backend(.exe) + its files

Usage:
  python scripts/build_app.py [--skip-backend] [--skip-app] [--out DIR]

Needs: the pyproject.toml dependencies with the [package] extra, Node with
`npm ci` done, Rust, and ffmpeg/ffprobe in the repository root or on PATH
(they are bundled with the backend). Then check the result with
  python scripts/smoke_test_build.py -- dist/app/OpenLap.exe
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


def run(cmd: list) -> None:
    print('>', ' '.join(str(c) for c in cmd), flush=True)
    exe = shutil.which(cmd[0]) or cmd[0]      # npx is npx.cmd on Windows
    subprocess.run([exe, *cmd[1:]], cwd=ROOT, check=True)


def build_backend() -> Path:
    run(['npm', 'run', 'build:export'])       # export_page/, which the backend bundles
    run([sys.executable, '-m', 'PyInstaller', 'bundle/openlap-backend.spec', '--clean', '-y'])
    out = ROOT / 'dist' / 'openlap-backend'
    if not (out / f'openlap-backend{EXE}').is_file():
        sys.exit(f'The backend build is missing {out / ("openlap-backend" + EXE)}')
    return out


def cargo_target() -> Path:
    t = os.environ.get('CARGO_TARGET_DIR')
    return Path(t) if t else ROOT / 'src-tauri' / 'target'


def build_app() -> Path:
    # --no-bundle: the installer is made from the folder this script puts
    # together (bundle/windows-installer.iss on Windows).
    run(['npx', 'tauri', 'build', '--no-bundle'])
    exe = cargo_target() / 'release' / f'openlap{EXE}'
    if not exe.is_file():
        sys.exit(f'The app build is missing {exe}')
    return exe


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--skip-backend', action='store_true', help='reuse dist/openlap-backend')
    ap.add_argument('--skip-app', action='store_true', help='reuse the last Tauri build')
    ap.add_argument('--out', default=str(ROOT / 'dist' / 'app'))
    args = ap.parse_args()

    backend = ROOT / 'dist' / 'openlap-backend' if args.skip_backend else build_backend()
    exe = cargo_target() / 'release' / f'openlap{EXE}' if args.skip_app else build_app()

    out = Path(args.out)
    if out.exists():
        shutil.rmtree(out)
    (out / 'resources').mkdir(parents=True)
    shutil.copy2(exe, out / f'OpenLap{EXE}')
    shutil.copytree(backend, out / 'resources' / 'backend')
    print(f'\nOpenLap is in {out}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
