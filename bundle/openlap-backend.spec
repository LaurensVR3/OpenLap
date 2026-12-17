# -*- mode: python ; coding: utf-8 -*-
# openlap-backend.spec — PyInstaller build of the Python backend.
#
# scripts/build_app.py runs it (pyinstaller bundle/openlap-backend.spec) and
# puts the result, dist/openlap-backend/, inside the Tauri app, which starts
# it as `openlap-backend --serve` over stdin/stdout.
#
# Requires:
#   - ffmpeg / ffprobe in the repository root (.exe on Windows) or on PATH
#   - export_page/ built (npm run build:export)
#   - all Python deps installed in the active environment

import shutil, sys
from pathlib import Path

from PyInstaller.utils.hooks import collect_submodules

sys.path.insert(0, str(Path(SPECPATH).parent))     # collect_submodules imports openlap

BUNDLE_DIR = Path(SPECPATH)
ROOT    = BUNDLE_DIR.parent
NAME    = 'openlap-backend'
IS_WIN  = sys.platform == 'win32'
IS_MAC  = sys.platform == 'darwin'
EXE_EXT = '.exe' if IS_WIN else ''

# ── Locate ffmpeg / ffprobe ───────────────────────────────────────────────────
def _find_bin(name):
    """Find ffmpeg/ffprobe: look in the repository root first, then PATH."""
    local = ROOT / (name + EXE_EXT)
    if local.is_file():
        return str(local)
    found = shutil.which(name)
    if found:
        return found
    return None

FFMPEG_BIN  = _find_bin('ffmpeg')
FFPROBE_BIN = _find_bin('ffprobe')

# ── Data files ────────────────────────────────────────────────────────────────
datas = [
    # The export page (npm run build:export): gauges drawn in workers.
    (str(ROOT / 'export_page'), 'export_page'),
]

# AIM / DLL files present in the project root (Windows-only; macOS and Linux
# read XRK through libxrk, which pip installs as a normal wheel).
_dlls = [
    'MatLabXRK-2022-64-ReleaseU.dll',
    'libiconv-2.dll',
    'libxml2-2.dll',
    'libz.dll',
    'pthreadVC2_x64.dll',
]
for dll in _dlls:
    p = ROOT / dll
    if p.is_file():
        datas.append((str(p), '.'))

# FFmpeg binaries. These keep their own filename, which is what makes this
# work on both platforms: 'ffmpeg.exe' on Windows and 'ffmpeg' elsewhere, the
# two names utils.tool_path() looks for.
for _bin in (FFMPEG_BIN, FFPROBE_BIN):
    if _bin:
        datas.append((_bin, '.'))

# ── Hidden imports ────────────────────────────────────────────────────────────
# Most modules are imported inside functions; take the whole package rather
# than rely on PyInstaller finding each one.
hidden_imports = collect_submodules('openlap') + ['logging.handlers']

# Windows wants .ico; macOS wants .icns and errors on an .ico.
_icons = ROOT / 'src-tauri' / 'icons'
ICON_PATH = str(_icons / 'icon.ico') if IS_WIN else str(_icons / 'icon.icns') if IS_MAC else None

# ── Analysis ──────────────────────────────────────────────────────────────────
a = Analysis(
    [str(BUNDLE_DIR / 'backend_entry.py')],
    pathex=[str(ROOT)],
    binaries=[],
    datas=datas,
    hiddenimports=hidden_imports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[str(BUNDLE_DIR / 'pyi_rth_path.py')],
    excludes=[
        # Exclude heavy packages we do not need at runtime
        'tkinter',
        'PyQt5', 'PyQt6',
        'PySide2', 'PySide6',
        'wx',
        'IPython',
        'notebook',
        'pytest',
        # Gauges are drawn by the UI's Canvas renderers; nothing uses
        # matplotlib, though pandas and scipy name it as an optional import.
        'matplotlib', 'mpl_toolkits',
    ],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=None,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=None)

# UPX mangles Mach-O binaries badly enough that the result will not launch (and
# would invalidate any code signature), so it is Windows/Linux only.
USE_UPX = not IS_MAC

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name=NAME,
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=USE_UPX,
    # A console program: its stdin and stdout are the channel to the app,
    # which starts it without a window (CREATE_NO_WINDOW).
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=ICON_PATH,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=USE_UPX,
    upx_exclude=[],
    name=NAME,
)
