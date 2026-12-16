# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Once, and after changing ui/src/engine: the export page (export_page/)
npm install
npm run build:export

# Run the app (old UI, pywebview)
python main.py

# OpenLap 2.0 UI in a browser (no Rust needed): two terminals
npm run backend:dev        # python main.py --serve-http (127.0.0.1:8765)
npm run dev                # Vite on http://127.0.0.1:1420 (#/design: the design system)

# OpenLap 2.0 as the desktop app (needs Rust + the platform's Tauri prerequisites)
npm run tauri dev          # OPENLAP_LEGACY_UI=1 opens the old UI inside the new shell

# Python tests
python -m pytest tests/ -q
python -m pytest tests/test_racebox_data.py -q          # single file
python -m pytest tests/ -k "test_delta" -q              # single test by name

# JS tests: ui/src/**/*.test.* (project "ui") and frontend/tests/ (project "legacy")
npm run test:run           # one-shot
npm test                   # watch mode
npm run typecheck          # tsc --noEmit

# Build OpenLap 2.0 (dist/OpenLap-2/: OpenLap.exe + resources/backend/openlap-backend.exe)
# PyInstaller backend (OpenLap.spec, OPENLAP_BUILD=backend) + `tauri build --no-bundle`
python scripts/build_app.py            # --skip-backend / --skip-app reuse the last build
# ffmpeg.exe / ffprobe.exe must be on PATH or placed next to OpenLap.spec
# Keep cargo's output off the NAS: CARGO_TARGET_DIR=%LOCALAPPDATA%\openlap-cargo-target

# The 0.x app (old UI, pywebview; dist/OpenLap/): pyinstaller OpenLap.spec --clean -y

# Verify a build can import every module and dependency
# (PyInstaller silently omits anything not installed; CI runs this after building)
python scripts/smoke_test_build.py -- dist/OpenLap-2/OpenLap.exe
python scripts/smoke_test_build.py --export -- python main.py   # same check from source, with a real export
```

CI: `.github/workflows/test.yml` runs pytest (Windows + Linux), Vitest + typecheck + UI build, and cargo test + clippy on every push to main and every PR. `release.yml` calls it first, so a failing suite blocks a release. Release dependencies are installed from `pyproject.toml` — add new runtime packages there, never to the workflow.

## OpenLap 2.0 (branch feature/openlap-2, in progress)

The old UI (`frontend/`, pywebview) is being replaced by a **Tauri 2** shell (`src-tauri/`) with a **React + TypeScript + Tailwind v4 + shadcn/ui** UI (`ui/`). The Python backend stays; only its transport changes:

- `python main.py --serve`: the backend as the Tauri app's sidecar. `ipc_server.py` reads JSON-lines calls on stdin and answers on stdout (fd 1 is reserved for the protocol; stray prints go to stderr). Events and *host requests* (open/eval/show/hide/close a window, file and folder dialogs, confirm) go the same way; `host.py` is the Python side (`get_host()`), `src-tauri/src/{sidecar,host}.rs` the Rust side. Under pywebview (`python main.py`) `PywebviewHost` does the same.
- `python main.py --serve-http`: development only, the same API over HTTP + SSE for the UI in a browser.
- `ui/src/backend/`: `transport.ts` (Tauri invoke or the dev HTTP bridge), `api.ts` (typed wrapper per backend method), `queries.ts` (TanStack Query; backend events invalidate), `events.ts`.
- `ui/src/engine/`: framework-free drawing code as ES modules: gauges, `live_data.js`, `clip_timeline.js`, `overlay_player.js`, `gauge_types.ts`, and the export page (`export/page.js` + `worker.js`, built by `vite.export.config.ts` into `export_page/`, which `canvas_export` serves). `frontend/js` keeps copies for the old UI until cutover; `tests/test_preview_export_parity.py` fails if they differ.
- Design tokens: `ui/src/design/index.css` (light `:root`, `.dark`), shadcn names plus `success/warning/info`, `brand-text` (lime is a fill; text accents use `brand-text`, olive in light mode), sector and chart colours. Every UI string goes through i18next (`ui/src/locales/en/translation.json`).
- Tabs (`ui/src/features/*`): Data Management (`/data`), Telemetry (`/telemetry`: `controller.ts` owns the players, `PlayerView`, side tables, traces), Video Workspace (`/video`: `editor.ts` is the overlay editor's zustand store with undo and debounced autosave, `EditLayer` the drag/resize layer over the player, `ExportPanel` + `exporting.ts` the queue and export), Settings (`/settings`).
- Shell: `components/shell/` (sidebar, title bar with `ActivityIndicator` for background work, Ctrl+K `CommandPalette`; pages add entries with `registerPaletteSource`). Page shortcuts go through `lib/keys.ts` `useGlobalKeys`, which stays out of the way of inputs, menus and dialogs.
- Background work is tracked in `stores/activity.ts` and fed by backend events in `backend/library.ts` (scan, auto-sync, channel sync, RaceBox, export).
- Release: the app runs `resources/backend/openlap-backend(.exe) --serve` (`sidecar.rs` `default_launch`; debug builds run `python main.py --serve`). `release.yml` builds with `scripts/build_app.py`, smoke-tests `dist/OpenLap-2/OpenLap.exe --self-test`, zips it and builds the Inno Setup installer with `/DTauri`.

## Architecture

OpenLap is a **PyWebView desktop app**: Python is the backend, a vanilla-JS/HTML Canvas frontend is the UI. There is no web server — pywebview loads `frontend/index.html` directly as a local file.

### Frontend ↔ Backend communication

Two channels:

1. **JS → Python (RPC):** `await window.pywebview.api.method_name(args)` — every public method on `WebviewAPI` (`webview_api.py`, which mixes in one class per feature: `api_sessions`, `api_laps`, `api_sync`, `api_racebox`, `api_system`) is callable from JS. Return values must be JSON-serialisable.
2. **Python → JS (push events):** `WebviewAPI._push(event_type, **payload)` calls `window.evaluate_js(...)` to fire a `CustomEvent('openlap', {detail})` that JS listens for with `window.addEventListener('openlap', ...)`.

Video playback uses a third channel: a local HTTP server (`_VideoFileHandler` in `api_common.py`) on a random port that serves local video and image files with HTTP range support — only extensions in `session_scanner.VIDEO_EXTENSIONS`/`IMAGE_EXTENSIONS`, and only paths the app registered (scanned, assigned, picked in a dialog, or used by a layout). JS gets the port via `get_video_server_port()` and builds URLs like `http://127.0.0.1:{port}/?f={encodedPath}`.

### One gauge renderer

Every gauge is drawn by one Canvas renderer in `frontend/js/gauges/*.js` — in the Overlay editor, the Analysis player and exported videos alike. Gauge type → renderer is one table, `frontend/js/gauges/registry.js` (`GaugeRenderers`); `base.js` holds the shared drawing primitives and theme tokens. There is no Python drawing code (matplotlib was removed).

What each gauge shows from real telemetry at a moment of a lap is built in JS by `frontend/js/live_data.js` (`LiveData.build`) for the editor preview and the Analysis player (interpolated between samples so gauges move at the video's frame rate), and in Python by `overlay_worker.frame_gauges` / `gauge_channels.py` for the export. `tests/test_preview_export_parity.py` fails if `live_data.js`'s channel table or history window (`HISTORY_WINDOW_S`, 4 s resampled to `HISTORY_POINTS`) drifts from `gauge_channels.py`, if a gauge type is missing from the editor list or `registry.js`, or if a `gauges/*.js` file is not loaded by the export page (`canvas_export.GAUGE_SCRIPTS`).

**How exports draw:** `canvas_export.py` opens a hidden window of the app (once, on first export) that loads the renderers into Web Workers (`frontend/js/canvas_export.js`, `canvas_export_worker.js`). Python sends each frame's gauge data (only what changed since the export's first frame; unchanged gauges are not sent or redrawn); the workers draw and return the changed tiles run-length encoded over a token-protected local HTTP server; Python rebuilds the atlas and pipes it to FFmpeg. Image (logo) gauges are drawn once in Python (`overlay_worker._image_gauge`, PIL) because a worker has no DOM. A crashed page or worker fails the export at once (`/log?fatal=1`); a page that never starts fails it after `STARTUP_TIMEOUT_S`. The window closes with the main window (`canvas_export.shutdown`, hooked in `main.py`). Tests draw with `SolidGaugeRenderer` (`tests/conftest.py`, autouse) instead of a window.

The `Video` gauge type has no renderer: FFmpeg overlays a second recording into its box (`video_layers.py`).

### Data model and loading

All loaders (racebox, aim, gpx, motec, vbox, unipro, gopro) return the same types from `data_model.py`: `Session`, `Lap`, `DataPoint`. Never add source-specific fields to `DataPoint`. **`session_loader.py` is the only place a file becomes a Session**: `load_file` (format detected from content), `load_merged` (+ secondary telemetry, + the user's track lines), and `SessionCache` for the UI's read-only endpoints (callers must not mutate cached sessions; export loads uncached because it does).

Laps are always cut by `data_model.build_laps`: contiguous runs of the lap column, each lap timed to the next lap's start, boundaries refined to the start/finish line crossing between samples (`lap_detection.py`), one classification rule set. Sources without laps (GPX, `.uni`, GoPro) get laps from `laps_from_track` (automatic line). User start/finish and sector lines (`AppConfig.track_lines`) are matched to sessions by place, not name.

`session_scanner.py` groups clips into recordings per camera (folder + format) and only by frame-contiguous chapters or DJI/GoPro recording numbers, matches sessions by start proximity, and maintains `~/.openlap/scan_cache.json`. When a rescan changes a session's first clip, `WebviewAPI._migrate_offsets` keeps its sync offset valid (shift / clear auto / flag user for review).

### Analysis backend

`lap_analysis.py` computes, per session, sector times (at the user's sector lines, else two automatic lines at thirds of the fastest lap's distance), best sectors, theoretical best, and corners (speed minima of the fastest lap) with every lap's minimum speed there (`get_session_analysis`). `best_lap_index.py` keeps every session's fastest lap time in `~/.openlap/best_laps.json`, keyed on what the laps depend on (file stat, secondary file and offset, track lines), so personal/day-best references load only the winning session (`reference_resolver(..., best_of=...)`).

### Config

`AppConfig` dataclass persisted to `~/.openlap/config.json`. Overlay layout is nested as `OverlayLayout` (with `gauges: List[dict]`). Named presets live in `AppConfig.presets` (name → serialized `OverlayLayout` dict). On load, if `active_preset` is set the overlay is always rebuilt from the preset — unsaved edits to the live layout are discarded on restart.

Settings are keyed by absolute path; after each scan `path_relocation.relocate_config` re-keys those whose file moved (matched by unique file name), so a moved or renamed data or video folder keeps them. Sync offsets are stored in `offsets` (csv_path → float), `offset_sources` (csv_path → `'user'`|`'auto'`), `auto_sync_failed` (tried, confidence too low) and `offset_review` (user offsets whose video changed on rescan). GoPro sessions are on the camera's own clock: offset 0, source `'camera'`.

### Auto-sync pipeline

`auto_sync.py` detects the video-telemetry sync offset automatically using cross-correlation of video motion signal vs telemetry G-force magnitude; a match must also beat the best rival peak by `MIN_PEAK_MARGIN` (laps repeat, so ambiguity is the normal failure). The same correlator syncs a second telemetry file (`correlate_channels`) and a second camera by audio (`audio_offset`). Runs as a background thread in `WebviewAPI._run_auto_sync_bg()` after each scan (opt-in via `auto_sync_enabled`). Key parameters: 5 fps decode, 320px wide frames, ±120s search window, confidence threshold 6× (need ≥3× to write). Uses `CREATE_NO_WINDOW` on Windows so no terminal flashes appear. Export cancels any running auto-sync via `_auto_sync_cancel` event. Auto results (`source='auto'`) are never written over a user-confirmed offset (`source='user'`).

### Video export pipeline

`export_runner.py` → `video_renderer.render_lap()`. One FFmpeg process per output reads the source clips in place (the clips the window covers, keyframe-seeked; never through the concat demuxer, which cannot seek), and the export window (`canvas_export`) draws each frame's gauges into a compact atlas (`overlay_worker.atlas_layout`) piped to FFmpeg, which crops the tiles back out and overlays them; video and audio are encoded in one pass. Overlay-only exports overlay the same tiles on a transparent frame (ProRes 4444). Output goes to `<name>.part.<ext>` and is renamed only on success; every skipped or failed item is counted. Frame window = the Lap 1 start contract (`frame_window`, see `tests/test_lap1_start_contract.py`). Requires `freeze_support()` on Windows (called in `main.py`).

### Build verification

`python main.py --self-test <report.json> <modules…>` (see `self_test.py`) imports modules inside a packaged build and checks the export page's scripts are bundled; `scripts/smoke_test_build.py` drives it with every module and `pyproject.toml` dependency. CI (`.github/workflows/test.yml`) runs tests on Windows and Linux; `release.yml` installs from `pyproject.toml`, runs the tests, builds, then smoke-tests the exe.

### Frontend structure

`frontend/js/`:
- `api.js` — thin wrappers around `window.pywebview.api` calls
- `state.js` — client-side app state
- `router.js` — SPA page switching
- `pages/` — per-tab logic (Data, Analysis, Overlay, Export, Settings)
- `live_data.js` — gauge data from telemetry (shared by the editor preview and the player)
- `overlay_player.js` — `OverlayPlayer`: plays a session's whole recording (clips end to end from `get_video_timeline`, next clip preloaded in a second `<video>`) with the overlay drawn per presented frame (`requestVideoFrameCallback`) on one canvas; laps follow each other. The Analysis page (`pages/analysis.js`) adds the lap table with sector times and theoretical best, a corner table (minimum speed per corner), a track map coloured by speed or by time gained/lost, stacked channel-vs-distance traces with the reference lap and delta, and the reference lap's own video beside the main one (a second, control-less `OverlayPlayer` in the main one's viewport via `setAside`, kept at the same place on track with `follow`). Reference laps can be any lap of any session at the track (`get_sessions_at_track`).
- `gauges/` — Canvas gauge renderers; `base.js` has shared utilities (`drawBackground`, `scaleFont`, `fmtValue`, theme definitions)

