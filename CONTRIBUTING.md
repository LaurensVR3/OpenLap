# Contributing to OpenLap

Thanks for your interest. OpenLap is a Tauri desktop app — a Python backend and a React UI whose gauges are drawn on HTML Canvas. Read `CLAUDE.md` first for the full architecture overview.

## Getting started

```bash
git clone https://github.com/LaurensVR3/OpenLap.git
cd OpenLap
pip install -e ".[dev]"
npm install
npm run build:export     # the page exports draw their gauges in
npm run tauri dev        # needs Rust; see README for running the UI in a browser instead
```

FFmpeg must be on your PATH. On Windows: `winget install Gyan.FFmpeg`.

## Running tests

```bash
# Python
python -m pytest tests/ -q

# JavaScript (requires Node)
npm run test:run
npm run typecheck

# Every module and dependency imports (also run by CI on the packaged build)
python scripts/smoke_test_build.py -- python -m openlap
```

CI (`.github/workflows/test.yml`) runs all of these on Windows and Linux for every push and PR. All tests must pass before opening a PR. If you're adding a feature, add a test.

## Project layout

```
openlap/              the Python backend (python -m openlap)
  __main__.py         entry point: --serve (the app), --serve-http (browser dev), --self-test
  server/             ipc.py serves the API over stdio; host.py asks the app for windows and dialogs
  api/                backend.py: BackendAPI, every public method callable from the UI,
                      made of one mixin per feature (sessions, laps, library, sync, racebox, system)
  loaders/            one module per telemetry format
  telemetry/          data model, session loading and merging, laps, analysis, auto-sync
  library/            scanning folders, matching videos, moved files, best laps, reference laps
  export/             gauge data per frame, the export window, FFmpeg
  online/             RaceBox cloud, OpenStreetMap circuits, weather
  app_config.py       AppConfig, persisted to ~/.openlap/config.json
ui/                   the React UI; ui/src/engine/ draws the gauges (editor, player and export)
src-tauri/            the desktop shell (Rust): windows, dialogs, runs the backend
bundle/               packaging: PyInstaller spec of the backend, Windows installer script
scripts/              build_app.py and the build checks CI runs
tests/                pytest (UI tests sit next to the code in ui/src)
```

Every gauge is drawn by one renderer in `ui/src/engine/gauges/`, in the overlay editor, the Telemetry player and exported videos alike.

## Adding a gauge style

1. Add it to `GAUGE_TYPES` in `openlap/export/gauge_channels.py` with its bucket (`single`, `multi` or `none` — see the comment there).
2. Copy `ui/src/engine/gauges/numeric.js` → `ui/src/engine/gauges/myname.js` and implement its `render(ctx, data, w, h)`.
3. Import it in `ui/src/engine/gauges/registry.js` and add it to `GaugeRenderers`, and to `GAUGE_TYPES` in `ui/src/engine/gauge_types.ts` (same name and bucket). Exports draw it too after `npm run build:export`.
4. Run the tests: `tests/test_preview_export_parity.py` fails if it is missing from any of these places.

## Adding a telemetry channel

Channels are defined in `openlap/telemetry/data_model.py` (`DataPoint` dataclass). All loaders in `openlap/loaders/` must populate the same fields — never add source-specific fields to `DataPoint`.

## Good first issues

- **Add a test** for an untested module (a page in `ui/src/features/`, any gauge renderer)
- **Improve an error message** — search for `console.warn` or `logger.exception` and see if the user-facing message could be clearer
- **Add a gauge style** — see above

## Pull requests

- Keep PRs focused — one feature or fix per PR
- Match the existing code style (no linter enforced, just be consistent)
- Update `README.md` if you add user-visible functionality
- If your change touches the overlay editor or export pipeline, test an actual export on a real session before opening the PR
