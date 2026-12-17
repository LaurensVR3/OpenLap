# OpenLap — Todo

Findings from the full code/feature review (2026-09-25). Roughly in suggested fix order.

## Critical

- [x] **Release builds ship without scipy** — `auto_sync.py` imports `scipy.signal`, but `.github/workflows/release.yml` never installs it (v0.3.3 zip contains no scipy). Video auto-sync and secondary-telemetry sync die with an ImportError in a background thread; UI never gets `auto_sync_done` / `channel_sync_done`.
- [x] **Release builds ship without requests** (found while doing the next item) — RaceBox cloud download imports `requests`, which the release workflow never installed; absent from the v0.3.3 exe. Fixed by installing the release from `pyproject.toml`.
- [x] **CI never runs tests** — only workflow is the tag-triggered release build. Add a PR/push job running pytest + vitest, and a post-build smoke test that imports every module inside the frozen build.
- [x] **Export ignores secondary telemetry** — `export_runner.load_any_session` never calls `merge_sessions`, so gauges bound to secondary-file channels render blank/zero in exported video while the preview shows them. Route export through the same loader as `WebviewAPI._load_session`.
- [x] **Mux failure reported as success** — `video_renderer.py` (end of `render_lap`) logs the failure, leaves `_raw.avi`, and returns normally.
- [x] **Skipped export items reported as success** — "no video", "no timed lap", "CSV not found" in `export_runner.py` aren't added to `errors`, so the run can report "Done — N exported" with no output.

## Correctness bugs

- [x] **RaceBox outlap and in-lap merged into one "lap 0"** (found while fixing the next item) — laps were grouped by lap number, and RaceBox numbers both the drive out and the drive back 0, so lap 0 spanned the whole session (747 s with a 600 s hole on a real file). Laps are now contiguous runs.
- [x] **Lap durations short by one sample interval** — all loaders use `pts[-1] - pts[0]` (`racebox_data.py`, `aim_data.py`, `vbox_data.py`, `unipro_data.py`, `motec_data.py`); 60.000s laps at 25 Hz show as 59.960s. Use next lap's start (or device-reported lap times).
- [x] **Export filenames collide / overwrite silently** — `selected_lap` labels by index incl. outlap (`Lap{lap_idx+1}`), `all_laps` by timed-lap ordinal; "Lap03" means different laps. Use `lap_num` consistently and never overwrite without a suffix.
- [x] **Joined-video cache can serve the wrong video** — keyed by CSV basename + mtime only (`export_runner.py`, `joined_{basename}.mp4`). Key by hash of the clip list; add cleanup of `~/.openlap/video_cache`.
- [x] **Channel (telemetry-vs-telemetry) sync lacks peak-margin check** — `auto_sync.correlate_channels` uses confidence only; lap-periodic Speed traces will produce confidently wrong offsets. Apply `MIN_PEAK_MARGIN` like video sync.
- [x] ~~**Video auto-sync search window fixed at ±120s around 0**~~ — investigated, not changed: across the 16 user-confirmed sessions the camera clocks were 10 s to 9 min off from the telemetry (one 7.5 years, a reset clock), so a clock-centred window would miss most of them, while every confirmed offset lies within −12.5…+18.7 s — well inside the existing window.
- [x] **Frame stepping assumes 30 fps** — `frontend/js/pages/data.js` (`let fps = 30`). Get real fps from ffprobe (store in scan cache) or `requestVideoFrameCallback`.
- [x] **XSS via telemetry channel names** — `editor.js` Multi-Line picker (`<option value="${o.value}">${o.label}</option>`) and `_channelLabel` output are unescaped; channel names come from telemetry files and page script can call `pywebview.api`. Also escape preset names in `rebuildPresetSelector`.
- [x] **Image/Logo gauge never showed in the editor preview** (found while fixing the next item) — the preview loads it through the local file server, which refused every non-video extension (403).
- [x] **Video extension allowlists incomplete** — `session_scanner.VIDEO_EXTENSIONS` and `webview_api._ALLOWED_VIDEO_EXTENSIONS` miss `.mts`, `.m2ts`, `.webm`, mixed case (`.Mp4`). Compare case-insensitively; keep one shared list.

## Preview ≠ export parity

- [x] **Info gauge time is UTC in export, local in preview** — `video_renderer._build_session_meta` formats `date_utc` directly.
- [x] **Multi-Line drops dynamic channels in export** — `gauge_channels.build_multi_data` skips anything not in `GAUGE_CHANNELS`.
- [x] **Dynamic channels lose label/unit in export** — `overlay_worker.py` calls `gauge_data(channel, history, ...)` without `extra_label`/`extra_unit`; pass `session.extra_channel_meta` through.
- [x] **Line gauge history window differs** — preview: last 41 telemetry samples (`editor.js` `histStart`); export: last 120 video frames (`styles/gauge_line.py`). Make both time-based (e.g. N seconds).
- [x] **Reference-lap gauges can't be previewed** — Delta, Compare, Splits, Sector Bar and the ref ghost on maps use dummy/empty data in the editor. Compute delta/reference data for the preview too.
- [x] **Dynamic-channel auto-range rescales every frame** — makes Bar/Dial meaningless; use session-wide min/max.
- [x] **Preview ignores session_info track override** — editor uses raw `meta.track`; export uses the renamed track.

## Performance / architecture

- [x] **No session cache** — every RPC re-parses the file (`WebviewAPI._load_session`): 4 full parses to open a session in the editor, another per lap switch, ~1s extra per secondary merge; `get_laps_for_ref_picker` parses the whole library. Add an LRU keyed by (path, size, mtime, secondary, offset).
- [x] **Move compositing into FFmpeg** — current path: cv2 decode → MJPG intermediate → re-encode (double lossy), full frame + ~600 history dicts pickled per frame. Render only the RGBA overlay (existing overlay-only path) and composite with FFmpeg `overlay`; enables hwaccel decode and exact audio/frame timing.
- [x] **Per-frame matplotlib cost** — ~55 ms/frame/core for the default layout. Cache static gauges (Info, Image), skip re-render when the displayed value is unchanged, reuse figures or move to PIL/Skia.
- [x] **Reuse the worker Pool across laps** in an all-laps export instead of spawning per `render_lap`.
- [x] ~~**Video matching by start-time proximity**~~ — measured and kept: on the real library, matching by "was the camera running at session start" picked the previous run's recording whenever a camera clock ran minutes fast; start proximity was right in every checked case. The real faults were in grouping (next items).
- [x] **Separate recordings merged into one "recording"** (found while doing the above) — clips within 2 minutes were grouped, so a camera restarted between runs merged two sessions' videos: all 8 such groups in the real library were two sessions joined, so both matched video that began with the other run. Now only frame-contiguous chapters (or one DJI/GoPro recording number, consecutive chapters) group. Saved offsets follow the change: shifted when a chapter is added in front, auto ones re-synced, hand-set ones kept and flagged "⚠ check".
- [x] **Multi-camera clips merged** — `group_videos` groups purely by time; front/rear cameras get concatenated. Group per camera (model tag / resolution / folder).
- [x] **Timezone handling** — AIM confirmed wrong and fixed: the session time was the MyChron's local clock labelled UTC (+2 h Spain, −4 h North America on real files); now taken from the GPS time the logger records. MoTeC header time now read as local (the PC-set logger clock); unverified — no GPS time channel in the files available. DJI, RaceBox, GPX, VBOX, Unipro checked UTC.

## Code health

- [x] Unify loader dispatch — three divergent copies (`webview_api._load_one_session`, `export_runner.load_any_session`, `auto_sync._load_session`).
- [x] Remove dead code: `BatchState` / `SessionState` / `build_batch_state` and `CSV_SOURCE_*` (`session_scanner.py`), `save_scan_cache` (`app_config.py`).
- [x] `styles/map_progress.py` is orphaned (no JS twin, not in editor, not routed as a map in `overlay_worker`) — wire it up or delete.
- [x] README claims dropping a `.py` into `styles/` makes it appear in the UI — false (editor type list is hard-coded; styles are bundled in `_internal`). Fix the claim or the mechanism.
- [x] Update stale test counts and architecture notes in `CLAUDE.md`.
- [x] Minor: `install_playwright_chromium` uses raw `subprocess.Popen` (console flash on Windows); cache files (`scan_cache.json`, `file_meta_cache.json`) aren't written atomically; in/out-lap heuristics differ between loaders.

## Feature gaps

- [x] **Embedded camera telemetry — GoPro done**: GPMF GPS read from the video itself (checked against GoPro's HERO5/HERO6/MAX sample clips); a GoPro recording no logger session matched becomes a session in sync by construction (offset 0).
- [ ] **DJI / Insta360 embedded telemetry — not done, on purpose**: the user's DJI Osmo files carry no telemetry (their DJI.Meta stream is one packet of thumbnails; GPS needs DJI's GPS remote, stored in an undocumented protobuf stream). Insta360's format is proprietary. Both need real sample files to build and verify against; without them a parser would be guesswork.
- [x] GPS lap detection with user-defined start/finish line and sectors (GPX is one lap; `.uni` is heuristic; sectors are fixed thirds).
- [x] Multi-camera / picture-in-picture.
- [x] Side-by-side / ghost comparison of two laps' videos.
- [x] Editor: undo/redo, keyboard nudge/delete/duplicate, delete/rename presets.
- [x] Export: output resolution/fps, bitrate control; persist export queue across restarts.
- [x] Update-available notification.

## Next (after 0.4.0)

Shortcomings left after the 0.4.0 work, roughly in priority order.

- [x] **Previews play only a session's first clip** — fixed everywhere: the Analysis player and the Overlay editor play every clip, and the Data tab's alignment video plays the recording on one timeline (`clip_timeline.js`), so any lap can be checked and Mark works in any chapter.

## In-app playback and telemetry analysis (branch `feature/analysis`)

Goal (2026-12-15): watching a lap with its telemetry inside OpenLap is good enough that exporting is optional, and OpenLap is a full telemetry analysis app.

- [x] **Analysis page**: whole session plays lap after lap across clips, overlay gauges drawn per video frame and interpolated between samples, 0.25–4×, frame step, full screen; lap table; channel-vs-distance trace with reference lap and delta, cursor synced to the video, click to seek. Sessions without video play on a clock. Measured on 2.7K DJI footage at 2.5× display scaling: 1× and 2× with no dropped frames from the overlay; at 4× the decoder drops about half the frames with or without gauges.
- [x] Video gauges (second camera, reference lap video) in the player.
- [x] Editor preview: plays the clip a lap is in (all clips, scrub across the recording), gauges interpolated and drawn per video frame, sharp at high DPI. (Still its own loop rather than `OverlayPlayer`: it needs per-gauge canvases for dragging.)
- [x] One gauge renderer table (`gauges/registry.js`) for editor, player and Canvas export.
- [x] Personal/day-best reference: a persistent best-lap index (`best_lap_index.py`), so a lookup loads only the winning session; files are read again only when they (or the track lines) change.
- [x] Lap comparison: any lap of any session at the track as the reference (picker, or ◎ on a lap row); its video plays beside the main one at the same place on track (measured on DJI 2.7K: within ±25 ms at 0.25–1×; above 1× the reference holds still, as two 2.7K decodes at 2× dropped 70 % of the main video's frames).
- [x] More analysis views: up to four stacked channels, track map coloured by speed or by time gained/lost with the reference's ghost dot, sector times with best sectors and theoretical best, minimum speed per corner against the session's best.
- [x] Session notes (setup, tyres, conditions) in the Analysis page's Notes tab, saved per session (`AppConfig.session_notes`). Structured setup fields (pressures, gearing) could follow.
- [x] Reference laps carry every channel their logger recorded (water temperature, throttle, ...), not only speed, G, lean, rpm, exhaust temp, altitude and gear: the Analysis traces, the preview and exported gauges compare them whenever both laps have the channel (checked on a real MyChron session: 31 channels).
- [x] Export from the same renderer as the editor and player (`canvas_export.py`): the default and only renderer; `styles/`, `style_registry.py`, `overlay_utils.py`, `overlay_themes.py` and matplotlib removed. Measured on a real 2.7K lap (2117 frames): 40.5 s against 103.7 s with matplotlib at 4 workers. FFmpeg is the limit now.
- [ ] **Real-footage checks for new features** — the library has no second onboard camera and no GoPro track footage (only 10–16 s phone clips from beside the track, 2026-08-30 Genk). Those showed second-camera audio sync accepting wrong matches (a phone clip placed 270 s off at confidence 5.5; unrelated audio reached 4–5.5 with a passing margin); it now needs the video-sync threshold (6), which every real match of 60 s or more passed (6.2–8.2) — shorter clips need the offset set by hand. Still to check with a real second onboard camera and real GoPro track footage.
- [x] **Every gauge is written twice** (JS preview + Python export): fixed, one Canvas renderer per gauge draws the preview, the player and the export.
- [x] **Config keyed by absolute paths** — settings now follow moved files: after a scan, a path the config names that no longer exists is matched to the scanned file with the same (unique) name and re-keyed (`path_relocation.py`); a moved video folder no longer clears auto offsets or flags hand-set ones for review.
- [x] **Automated export test inside the packaged app** — `smoke_test_build.py --export` (`--self-test --export`) exports one second of a made-up lap through the hidden export window and the bundled FFmpeg and checks gauges were drawn; passes in a fresh build. release.yml runs it, not yet blocking until seen passing on the GitHub runner (make it blocking then).
- [x] **HDR footage** — PQ/HLG clips are tone-mapped to SDR BT.709 in the export (zscale + tonemap, tested on a real PQ HEVC clip; logged when FFmpeg lacks zscale). 10-bit SDR (e.g. D-Log M) was already fine: converted to 8-bit BT.709. A Video gauge's HDR second recording is tone-mapped the same way.
- [ ] **Unverified inputs** — MoTeC time read as local: still unverifiable, the only MoTeC file at hand (`Testing Bennett.ld`) has no GPS time channel to check against; DJI/Insta360 telemetry (above).
- [ ] **Distribution** — Chromium is no longer bundled (−390 MB): RaceBox login drives the installed Microsoft Edge, with Settings' one-off Chromium download as fallback. Left: ffmpeg/ffprobe are the 200 MB "full" builds each (an "essentials" build would halve them, once its encoders are checked: NVENC/QSV/AMF, x264/x265, ProRes); Windows-only releases (the macOS spec from PR #22 has no release job); unsigned installer triggers SmartScreen (needs a code-signing certificate).
- [x] **Split the two largest files** — `webview_api.py` (2,480 lines) is now the core (window, config, overlay, export, video server: 350) plus one mixin per feature (`api_sessions`, `api_laps`, `api_sync`, `api_racebox`, `api_system`) and `api_common`; `editor.js` (2,530) lost its gauge property panel to `pages/editor_props.js` (2,110 + 460). The rest of `editor.js` shares one closure's state (layout, selection, live preview); splitting it further means passing that state around.

## OpenLap 1.0 (branch `release/1.0`)

Ships as 1.0.0, the next version after 0.4.1.

Tauri 2 shell + React UI over the same Python backend (2026-12-16).

- [x] Shell: sidebar, title bar with background-work indicator, Ctrl+K palette (go anywhere, sessions, scan, RaceBox, export the queue), light/dark/system theme, design system at `#/design`.
- [x] Data Management: sessions and tracks, filters, session detail (overview, video sync with Mark and auto-sync, laps & sectors on the map, extra data / second file, notes), queue export (gauges only when there is no video).
- [x] Telemetry: player with overlay, reference video, lap and corner tables, stacked traces, track map, keyboard.
- [x] Video Workspace: overlay editor (drag, resize with snapping, undo/redo, presets, every gauge type's settings) over the player; export panel with the queue.
- [x] Settings: folders, auto-sync, export quality, RaceBox, AIM reader, updates.
- [x] Packaging: `scripts/build_app.py` → `dist/app` (app + PyInstaller backend in `resources/backend`); passes `smoke_test_build.py` with `--export`; release workflow and installer build from it.
- [ ] **Releases** — `v1.0.0-dev` (2026-12-17), `v1.0.1-dev` (first fix). Next `v1.0.1-rc1`, then `v1.0.1`: the app offers only higher versions, so anything called 1.0.0 would no longer reach testers on 1.0.1-dev. A tag with a `-` is published as a pre-release. `openlap/_version.py`, `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `Cargo.lock` and `tauri.conf.json` must carry the tag's version.
- [x] **Export test in CI** — passed on the GitHub runner for v1.0.0-dev; a failing export now stops the release (`release.yml`).
- [ ] **macOS / Linux packages** — `build_app.py` lays out the Windows folder; a macOS `.app` needs the backend in `Contents/Resources/resources/backend` and signing.
- [x] **Screenshots** — `docs/readme/` shows 1.0; the README's setup steps follow the new app.
- [x] **Cutover** (2026-12-17) — the old UI (`frontend/`), the pywebview shell and the legacy shim are gone; the Python backend is the `openlap/` package, packaging lives in `bundle/`. Older entries above name files by their 0.x paths.
