# -*- mode: python ; coding: utf-8 -*-
# OpenLap.spec — PyInstaller build spec
#
# Build:
#   pip install pyinstaller
#   pyinstaller OpenLap.spec
#
# Output: dist/OpenLap/  (onedir, faster startup than onefile)
#         dist/OpenLap.app/  (additionally, on macOS)
#
# With OPENLAP_BUILD=backend: dist/openlap-backend/, the Python backend of
# the OpenLap 2.0 (Tauri) app, which runs it as `openlap-backend --serve`
# over stdin/stdout (scripts/build_app.py builds both and puts them together).
#
# Requires:
#   - ffmpeg / ffprobe placed next to this spec (.exe on Windows) or on PATH
#   - All Python deps installed in the active environment

import json, os, shutil, sys
from importlib.metadata import version as _pkg_version
from pathlib import Path

HERE    = Path(SPECPATH)
BACKEND = os.environ.get('OPENLAP_BUILD') == 'backend'
NAME    = 'openlap-backend' if BACKEND else 'OpenLap'
IS_WIN  = sys.platform == 'win32'
IS_MAC  = sys.platform == 'darwin'
EXE_EXT = '.exe' if IS_WIN else ''

_ver_ns = {}
exec((HERE / '_version.py').read_text(), _ver_ns)
APP_VERSION = _ver_ns['__version__']

# ── Locate ffmpeg / ffprobe ───────────────────────────────────────────────────
def _find_bin(name):
    """Find ffmpeg/ffprobe: look next to spec first, then PATH."""
    local = HERE / (name + EXE_EXT)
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
    # Frontend (HTML/CSS/JS)
    (str(HERE / 'frontend'), 'frontend'),
    # The export page (npm run build:export): gauges drawn in workers.
    (str(HERE / 'export_page'), 'export_page'),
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
    p = HERE / dll
    if p.is_file():
        datas.append((str(p), '.'))

# FFmpeg binaries. These keep their own filename, which is what makes this
# work on both platforms: 'ffmpeg.exe' on Windows and 'ffmpeg' elsewhere, the
# two names utils.tool_path() looks for.
for _bin in (FFMPEG_BIN, FFPROBE_BIN):
    if _bin:
        datas.append((_bin, '.'))

# ── Hidden imports ────────────────────────────────────────────────────────────
# PyInstaller cannot automatically detect dynamically-imported modules.
# Include all style plugins and data loaders referenced at runtime.
hidden_imports = [
    # Data loaders
    'racebox_data',
    'aim_data',
    'gpx_data',
    'motec_data',
    'racebox_downloader',
    # PyWebView internals
    'webview',
    'webview.platforms',
    # Multiprocessing support
    'multiprocessing.pool',
    'multiprocessing.managers',
    # Misc runtime imports
    'numpy',
    'pandas',
    'PIL',
    'PIL.Image',
    'xml.etree.ElementTree',
    'json',
    'logging.handlers',
]

# The pywebview backend is platform-specific, and naming another platform's
# backend here only produces a missing-module warning that hides real ones.
if IS_WIN:
    hidden_imports += [
        'webview.platforms.winforms',
        'clr',                       # pythonnet (required by winforms backend)
    ]
elif IS_MAC:
    hidden_imports += ['webview.platforms.cocoa']
else:
    hidden_imports += ['webview.platforms.gtk']

# ── Icon ──────────────────────────────────────────────────────────────────────
# Windows wants .ico; macOS wants .icns and errors on an .ico. We only ship the
# .ico today, so a macOS build takes the default icon until an .icns is added.
if IS_WIN:
    ICON_PATH = str(HERE / 'frontend' / 'icon.ico')
else:
    _icns = HERE / 'frontend' / 'icon.icns'
    ICON_PATH = str(_icns) if _icns.is_file() else None

# ── Analysis ──────────────────────────────────────────────────────────────────
a = Analysis(
    ['main.py'],
    pathex=[str(HERE)],
    binaries=[],
    datas=datas,
    hiddenimports=hidden_imports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=['rthooks/pyi_rth_path.py'],
    excludes=[
        # Exclude heavy packages we do not need at runtime
        'tkinter',
        'PyQt5', 'PyQt6',
        'PySide2', 'PySide6',
        'wx',
        'IPython',
        'notebook',
        'pytest',
        # Gauges are drawn by the frontend's Canvas renderers; nothing uses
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
    # No terminal window. The 2.0 backend is a console program: its stdin
    # and stdout are the channel to the app, which starts it without a
    # window (CREATE_NO_WINDOW).
    console=BACKEND,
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

# ── macOS .app bundle ─────────────────────────────────────────────────────────
# BUNDLE is a no-op on other platforms, but referencing it at all is a syntax
# error there, so it stays behind the guard.
if IS_MAC and not BACKEND:
    app = BUNDLE(
        coll,
        name='OpenLap.app',
        icon=ICON_PATH,
        bundle_identifier='com.openlap.app',
        version=APP_VERSION,
        info_plist={
            'NSHighResolutionCapable': True,
            'CFBundleShortVersionString': APP_VERSION,
            'CFBundleVersion': APP_VERSION,
            # The app reads telemetry and video the user picks through a native
            # folder dialog; macOS 13+ will not hand those over without this.
            'NSDesktopFolderUsageDescription':   'OpenLap reads telemetry and video files you select.',
            'NSDocumentsFolderUsageDescription': 'OpenLap reads telemetry and video files you select.',
            'NSDownloadsFolderUsageDescription': 'OpenLap reads telemetry and video files you select.',
            'NSRemovableVolumesUsageDescription':
                'OpenLap reads telemetry and video files directly from a camera or lap timer SD card.',
        },
    )
