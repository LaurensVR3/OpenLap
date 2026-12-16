"""
main.py — OpenLap entry point.

Run with:
    python main.py              the pywebview app (legacy UI, until 2.0's cutover)
    python main.py --serve      the backend of the Tauri app (started by the app)
    python main.py --serve-http the same API over HTTP for the UI in a browser (development)
    python main.py --self-test  build verification (self_test.py)
"""
from __future__ import annotations

import logging
import logging.handlers
import os
import sys
from pathlib import Path


def _setup_logging() -> None:
    log_dir = Path.home() / '.openlap' / 'logs'
    log_dir.mkdir(parents=True, exist_ok=True)
    fmt = logging.Formatter('%(asctime)s %(levelname)-8s %(name)s — %(message)s')
    fh = logging.handlers.RotatingFileHandler(
        str(log_dir / 'openlap.log'), maxBytes=2*1024*1024, backupCount=3, encoding='utf-8')
    fh.setLevel(logging.DEBUG)
    fh.setFormatter(fmt)
    root = logging.getLogger()
    root.setLevel(logging.DEBUG)
    root.addHandler(fh)


_setup_logging()
logger = logging.getLogger(__name__)

# ── Locate frontend assets ────────────────────────────────────────────────────
# When running from source:  frontend/ is next to main.py
# When bundled by PyInstaller: sys._MEIPASS contains extracted files
if getattr(sys, 'frozen', False):
    _BASE = Path(sys._MEIPASS)  # type: ignore[attr-defined]
else:
    _BASE = Path(__file__).parent

FRONTEND_DIR  = _BASE / 'frontend'
FRONTEND_HTML = FRONTEND_DIR / 'index.html'



def _cache_busted_html() -> Path:
    """Return a copy of index.html with every local script/link URL suffixed
    ?v=<app version>.

    pywebview's WebView2 profile (%APPDATA%\\pywebview\\EBWebView) is shared by
    every pywebview app on the machine and reused at the exact same install
    path across rebuilds/updates — its V8 code cache is keyed by URL, not
    content, and does not reliably invalidate just because a file's mtime or
    contents changed underneath the same path. Without a version-varying
    query string, an updated build can keep serving pre-update JS from cache
    indefinitely. Written next to the real index.html so relative asset paths
    (js/..., css/...) keep resolving through pywebview's local static server.
    Falls back to the unmodified file if the install location isn't writable
    (e.g. a read-only Program Files install without elevation) — no worse
    than the pre-existing behavior in that case.
    """
    import re
    from _version import __version__

    try:
        html = FRONTEND_HTML.read_text(encoding='utf-8')

        def _bust(m: re.Match) -> str:
            attr, url = m.group(1), m.group(2)
            sep = '&' if '?' in url else '?'
            return f'{attr}="{url}{sep}v={__version__}"'

        busted = re.sub(r'(src|href)="((?:js|css)/[^"]+)"', _bust, html)
        out_path = FRONTEND_DIR / f'.index_v{__version__}.html'
        out_path.write_text(busted, encoding='utf-8')
        _cleanup_stale_cache_busted_html(out_path)
        return out_path
    except OSError:
        return FRONTEND_HTML


def _cleanup_stale_cache_busted_html(current: Path) -> None:
    """Remove .index_v*.html copies left behind by previous releases.

    _cache_busted_html() writes a new versioned copy on every launch but never
    removed the old ones, so they accumulate forever across updates. Wrapped
    in a broad try/except per-file so one permission error (e.g. AV scanner
    holding a handle) can't block startup or stop the rest from being cleaned.
    """
    try:
        for stale in FRONTEND_DIR.glob('.index_v*.html'):
            if stale == current:
                continue
            try:
                stale.unlink()
            except OSError:
                logger.debug('Could not remove stale cache-busted HTML %s', stale, exc_info=True)
    except OSError:
        logger.debug('Could not glob for stale cache-busted HTML', exc_info=True)


def main():
    if not FRONTEND_HTML.exists():
        sys.exit(f'Frontend not found at {FRONTEND_HTML}')
    import webview
    from webview_api import WebviewAPI

    api = WebviewAPI()

    # pywebview's `icon` is only honored by the Windows (edgechromium/mshtml)
    # and Linux (GTK/QT) backends. On macOS the cocoa backend takes its icon
    # from the app bundle's Info.plist, so we skip it entirely there.
    _icon: str | None = None
    if sys.platform != 'darwin':
        candidate = str(_BASE / 'frontend' / 'icon.ico')
        if os.path.isfile(candidate):
            # FIX: If on Linux, safely convert the compressed .ico container into a clean, 
            # standard uncompressed temporary PNG file to prevent GDK-Pixbuf crashes.
            if sys.platform == 'linux':
                try:
                    from PIL import Image
                    linux_png_icon = str(_BASE / 'frontend' / '.icon_linux_runtime.png')
                    if not os.path.isfile(linux_png_icon):
                        with Image.open(candidate) as img:
                            img.save(linux_png_icon, 'PNG')
                    _icon = linux_png_icon
                except Exception:
                    _icon = None  # Fallback to generic system icon if PIL fails
            else:
                _icon = candidate

    window = webview.create_window(
        title      = 'OpenLap',
        url        = str(_cache_busted_html()),
        js_api     = api,
        width      = 1280,
        height     = 840,
        min_size   = (960, 640),
        background_color = '#0d0f18',
    )

    api.set_window(window)
    # The export draws its gauges in a hidden window (canvas_export); close it
    # with the main window, or it would keep the app running unseen.
    import canvas_export
    window.events.closed += canvas_export.shutdown
    import racebox_downloader     # likewise the racebox.pro window
    window.events.closed += racebox_downloader.shutdown
        
    # KEEP DEBUG BACKENDS ACTIVE BUT DISABLE AUTOMATIC POPUPS
    # This leaves F12 and right-click functional without forcing the inspector open on startup
    webview.settings['OPEN_DEVTOOLS_IN_DEBUG'] = False

    # Use GUI thread blocking call — webview.start() must be on main thread.
    # Disable DevTools in packaged builds; keep enabled when running from source.
    # pop-os 24.04 needs "private_mode=False" or user videos are no shown on Data window
    webview.start(debug=not getattr(sys, 'frozen', False), icon=_icon, private_mode=False)


if __name__ == '__main__':
    # Required for multiprocessing on Windows (used by video export workers)
    from multiprocessing import freeze_support
    freeze_support()
    if len(sys.argv) > 1 and sys.argv[1] == '--serve':
        # OpenLap 2.0: the backend of the Tauri app, over stdin/stdout
        # (ipc_server.py). The app starts it; it is not run by hand.
        import ipc_server
        sys.exit(ipc_server.serve_stdio())
    if len(sys.argv) > 1 and sys.argv[1] == '--serve-http':
        # Development only: the React UI in a browser (npm run dev).
        import ipc_server
        sys.exit(ipc_server.serve_http(int(sys.argv[2]) if len(sys.argv) > 2 else 8765))
    if len(sys.argv) > 1 and sys.argv[1] == '--self-test':
        # Build verification, not a user feature — see self_test.py.
        if os.environ.get('OPENLAP_HOST') == 'stdio':     # run by the Tauri app
            import ipc_server
            sys.exit(ipc_server.self_test_stdio(sys.argv[2:]))
        import self_test
        sys.exit(self_test.run(sys.argv[2:]))
    main()
