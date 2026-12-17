"""
OpenLap's backend. The desktop app (src-tauri/) starts it; by hand:

    python -m openlap --serve        the app's backend, over stdin/stdout
    python -m openlap --serve-http   the same API over HTTP, for the UI in a browser (development)
    python -m openlap --self-test    build verification (openlap/self_test.py)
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


def main() -> int:
    _setup_logging()
    mode, args = (sys.argv[1] if len(sys.argv) > 1 else ''), sys.argv[2:]
    if mode == '--serve':
        from openlap.server import ipc
        return ipc.serve_stdio()
    if mode == '--serve-http':
        from openlap.server import ipc
        return ipc.serve_http(int(args[0]) if args else 8765)
    if mode == '--self-test':
        if os.environ.get('OPENLAP_HOST') == 'stdio':     # run by the Tauri app
            from openlap.server import ipc
            return ipc.self_test_stdio(args)
        from openlap import self_test
        return self_test.run(args)
    print(__doc__.strip(), file=sys.stderr)
    return 2


if __name__ == '__main__':
    sys.exit(main())
