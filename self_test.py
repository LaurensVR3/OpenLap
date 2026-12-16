"""
self_test.py — Check a build contains everything it needs, then exit.

Run as ``OpenLap.exe --self-test <report.json> [module ...]`` (or
``python main.py --self-test ...`` from source). PyInstaller silently leaves
out any package that wasn't installed at build time, and a missing one only
surfaces when a user reaches the feature that imports it: scipy and requests
were both absent from every release up to 0.3.3, breaking auto-sync and
RaceBox cloud download. scripts/smoke_test_build.py drives this from CI.

The packaged exe has no console, so results go to a JSON report file rather
than stdout; the exit code is 0 only if every check passed.
"""
from __future__ import annotations

import importlib
import json
import os
import sys
import traceback


def _check_imports(modules: list) -> dict:
    failed = {}
    for name in modules:
        try:
            importlib.import_module(name)
        except BaseException as e:   # SystemExit/ImportError alike count as broken
            failed[name] = ''.join(traceback.format_exception_only(type(e), e)).strip()
    return failed


def _check_export_page() -> dict:
    """The export draws its gauges with the app's Canvas renderers, in the
    export page canvas_export serves from the bundled export_page/ folder
    (a Vite build): check the page and its scripts are there."""
    import canvas_export
    files = canvas_export.export_page_files()
    missing = [] if 'export.html' in files else ['export.html']
    if not any(f.endswith('.js') for f in files):
        missing.append('assets/*.js')
    return {'folder': canvas_export.EXPORT_PAGE, 'missing': missing}


def _export_once(out_dir: str, renderer=None) -> dict:
    """Export one second of overlay (transparent ProRes, no source video
    needed) of a made-up lap, through video_renderer like any export, and
    check what came out: every frame, with gauges drawn."""
    from datetime import datetime, timezone
    from data_model import DataPoint, Lap, Session
    from video_renderer import RenderJob, render_lap
    from utils import _run, ffmpeg_path

    now = datetime(2024, 1, 1, tzinfo=timezone.utc)
    pts = [DataPoint(record=i, time=now, lat=51.0 + i * 1e-5, lon=4.0 + i * 1e-5, alt=0.0,
                     speed=60.0 + i, gforce_x=0.1, gforce_y=-0.2, gforce_z=1.0, lap=1,
                     gyro_x=0.0, gyro_y=0.0, gyro_z=0.0, elapsed=i * 0.1, lap_elapsed=i * 0.1)
           for i in range(11)]
    lap = Lap(lap_num=1, points=pts, duration=1.0)
    sess = Session(all_points=pts, laps=[lap], source='racebox', date_utc=None, track='',
                   configuration='', session_type='', best_lap_time=None)
    layout = {'theme': 'Dark', 'gauges': [
        {'type': 'Numeric', 'channel': 'speed', 'visible': True, 'x': 0.0, 'y': 0.0, 'w': 0.25, 'h': 0.25},
        {'type': 'Circuit', 'visible': True, 'x': 0.7, 'y': 0.7, 'w': 0.25, 'h': 0.25},
    ]}
    out = os.path.join(out_dir, 'self_test.mov')
    render_lap('', out, sess, RenderJob('self-test', lap), sync_offset=0.0, encoder='libx264',
               crf=18, show_map=True, show_telemetry=True, padding=0.0, overlay_layout=layout,
               overlay_only=True, renderer=renderer)
    # The first frame, top-left gauge: drawn pixels are not transparent.
    r = _run([ffmpeg_path(), '-v', 'error', '-i', out, '-frames:v', '1', '-vf', 'crop=96:96:96:96',
              '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], timeout=60)
    alpha = r.stdout[3::4] if r.returncode == 0 else b''
    frames = _run([ffmpeg_path(), '-v', 'error', '-i', out, '-map', '0:v', '-f', 'null', '-'],
                  text=True, timeout=60)
    return {'bytes': os.path.getsize(out), 'drawn': bool(alpha) and max(alpha) > 0,
            'decodes': frames.returncode == 0}


def _check_export() -> dict:
    """A real export in this build: the gauges drawn by the frontend's
    renderers in the app's hidden export window (canvas_export), encoded by
    the bundled FFmpeg. Needs a display and the webview runtime: the Tauri
    app hosts the window when it runs this (host.StdioHost), else pywebview."""
    import tempfile
    import canvas_export
    import host
    result = {}

    def job():
        try:
            with tempfile.TemporaryDirectory() as tmp:
                result.update(_export_once(tmp))
        except BaseException as e:
            result['error'] = ''.join(traceback.format_exception_only(type(e), e)).strip()
        finally:
            canvas_export.shutdown()

    if isinstance(host.get_host(), host.StdioHost):
        job()
    else:
        import webview

        def legacy_job():
            try:
                job()
            finally:
                for w in list(webview.windows):
                    w.destroy()
        win = webview.create_window('OpenLap self-test', html='<p>self-test</p>', hidden=True)
        host.set_host(host.PywebviewHost(win))
        webview.start(legacy_job)
    result['ok'] = bool(result.get('drawn') and result.get('decodes') and not result.get('error'))
    return result


def _check_ffmpeg() -> dict:
    """In a packaged build FFmpeg must ship inside the app, not merely be on
    this machine's PATH (the build machine has it on PATH; users don't)."""
    from utils import _bundled_dirs, _run
    exe_suffix = '.exe' if sys.platform == 'win32' else ''
    result = {}
    for tool in ('ffmpeg', 'ffprobe'):
        path = next((os.path.join(d, tool + exe_suffix) for d in _bundled_dirs()
                     if os.path.isfile(os.path.join(d, tool + exe_suffix))), None)
        if path is None:
            result[tool] = 'not bundled'
            continue
        try:
            r = _run([path, '-version'], text=True, timeout=30)
            result[tool] = 'ok' if r.returncode == 0 else f'exit code {r.returncode}'
        except Exception as e:
            result[tool] = f'could not run: {e}'
    return result


def run(argv: list) -> int:
    """argv: [report_path, [--export], module, ...]. Returns the process exit
    code. --export also renders a short export in this build."""
    if not argv:
        print('usage: --self-test <report.json> [--export] [module ...]', file=sys.stderr)
        return 2
    report_path, modules = argv[0], [a for a in argv[1:] if a != '--export']
    export = '--export' in argv[1:]

    report = {'frozen': bool(getattr(sys, 'frozen', False))}
    report['failed_imports'] = _check_imports(modules)
    ok = not report['failed_imports']

    try:
        report['export_page'] = _check_export_page()
        ok = ok and not report['export_page']['missing']
    except Exception as e:
        report['export_page'] = {'error': repr(e)}
        ok = False

    if report['frozen']:
        try:
            report['ffmpeg'] = _check_ffmpeg()
            ok = ok and all(v == 'ok' for v in report['ffmpeg'].values())
        except Exception as e:
            report['ffmpeg'] = {'error': repr(e)}
            ok = False

    if export:
        try:
            report['export'] = _check_export()
        except Exception as e:
            report['export'] = {'ok': False, 'error': repr(e)}
        ok = ok and report['export']['ok']

    report['ok'] = ok
    with open(report_path, 'w', encoding='utf-8') as f:
        json.dump(report, f, indent=2)
    return 0 if ok else 1
