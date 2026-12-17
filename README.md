# OpenLap — Free Motorsport Telemetry Overlay Software

<p align="center">
  <img src="docs/readme/banner.svg" alt="OpenLap: your race video with live telemetry. Free and open source." width="100%">
</p>

**OpenLap** is a free, open-source desktop application that overlays telemetry data on racing video footage. It supports **RaceBox**, **AIM MyChron**, **MoTeC**, **GPX**, **VBOX** and **Unipro Laptimer** data sources, plus the GPS **GoPro** cameras record into their own video, and runs entirely on your PC — no subscription, no cloud, no fees.

Point it at your telemetry files and a folder of race videos, and it matches sessions, syncs timing, and renders professional gauge overlays — all from a single window.

> Licensed under the **GNU General Public License v3**. Free forever. Forks must stay open source.

---

## Download

<p align="center">
  <a href="https://github.com/LaurensVR3/OpenLap/releases/tag/v0.4.1"><img src="docs/readme/download-stable.svg" alt="Download OpenLap 0.4.1, the stable version" width="49%"></a>
  <a href="https://github.com/LaurensVR3/OpenLap/releases/tag/v1.0.0-dev"><img src="docs/readme/download-preview.svg" alt="Download OpenLap 1.0.0-dev, the test version" width="49%"></a>
</p>

| | 0.4.1 (stable) | 1.0.0-dev (test version) |
|---|---|---|
| **Choose it if** | you want the version that has been used the longest | you want to try the new app and help improve it |
| **Installer** | [OpenLap-Setup-0.4.1.exe](https://github.com/LaurensVR3/OpenLap/releases/download/v0.4.1/OpenLap-Setup-0.4.1.exe) | [OpenLap-Setup-1.0.0-dev.exe](https://github.com/LaurensVR3/OpenLap/releases/download/v1.0.0-dev/OpenLap-Setup-1.0.0-dev.exe) |
| **No install (zip)** | [OpenLap-v0.4.1-windows.zip](https://github.com/LaurensVR3/OpenLap/releases/download/v0.4.1/OpenLap-v0.4.1-windows.zip) | [OpenLap-v1.0.0-dev-windows.zip](https://github.com/LaurensVR3/OpenLap/releases/download/v1.0.0-dev/OpenLap-v1.0.0-dev-windows.zip) |

> [!IMPORTANT]
> **Trying 1.0.0-dev?** Its installer replaces 0.4.1, and both versions share their settings. Back up the folder `%USERPROFILE%\.openlap` first if you may want to go back.
>
> Found a bug or missing something? [Tell us in an issue](https://github.com/LaurensVR3/OpenLap/issues/new) and mention that you use 1.0.0-dev.

---

## Quick Start (Windows — no technical knowledge needed)

No Python, no FFmpeg, no installation hassle. Everything is bundled.

**1. Download**

Pick a version under **[Download](#download)** above and get its installer, `OpenLap-Setup-<version>.exe`.

**2. Run the installer**

Double-click it and follow the wizard. No admin rights required — it installs for your user account only.

> **Windows SmartScreen warning?** Windows shows this for all software that isn't commercially signed. OpenLap is open source and safe. Click **More info**, then **Run anyway**.

**3. Launch**

OpenLap starts automatically at the end of the wizard, and you'll find it afterwards in the Start Menu (and on your Desktop if you checked that option).

> Prefer a portable, no-install copy instead? A `.zip` is also attached to each release. Extract it fully before running `OpenLap.exe` — don't run it from inside the zip, and keep `OpenLap.exe` next to its `resources` folder.
>
> OpenLap uses Microsoft Edge WebView2, which Windows 10 and 11 already have. Upgrading from 0.x? The installer replaces it in place; your settings, presets, sync offsets and export queue (in `%USERPROFILE%\.openlap`) carry over.

**4. Set up your folders (Settings tab)**

When the app opens, go to the **Settings tab first** and tell it where your files live:

- **RaceBox folder** — the folder where your RaceBox `.csv` files are stored
- **AIM folder** — the folder containing your AIM `.xrk` / `.xrz` / `.drk` files
- **MoTeC folder** — the folder containing your MoTeC `.ld` files
- **GPX folder** — the folder containing your `.gpx` files
- **VBOX folder** — the folder containing your Racelogic `.vbo` files
- **Unipro folder** — the folder containing your Unipro `.tsv` (preferred) or `.uni` files
- **Video folder** — the folder where your race videos are stored
- **Export folder** — where finished videos will be saved

You only need to fill in the sources you actually use.

**First-time setup for AIM users:** click **Download DLL** in the AIM section. This fetches the conversion library that reads `.xrk` files. You only need to do this once.

**First-time setup for RaceBox cloud users:** click **Download Login Component**, wait for it to finish, then click **Check Auth** and log in with your RaceBox account.

**5. Scan your sessions (Data tab)**

Go to the **Data tab**. Sessions are scanned automatically on startup — they will appear grouped by date. If nothing shows up, click **Scan**.

Each session shows its laps and whether a matching video was found:
- `✓ user` — sync confirmed, ready to export
- `~ auto` — sync detected automatically (blue); scrub to verify, click **Confirm** to lock it in
- `≈ unset` — no sync offset set yet; use the Align Video panel to set it manually
- `no vid` — no matching video found; click **Browse for video…** to link one manually

**6. Set the sync offset**

The sync offset tells OpenLap exactly where in the video the lap timer starts. Without it, gauges will be out of step with the footage.

- **Auto-sync (recommended):** enable **Auto Sync** in Settings. After scanning, OpenLap cross-correlates video motion against G-force to detect the offset automatically. Works best with RaceBox, AIM, and MoTeC data. GPX files do not contain G-force, so auto-sync will not run for GPX sessions.
- **Manual sync:** in the Data tab, select a session and use the **Align Video** panel. Scrub the video to the exact moment the lap timer starts, then click **Mark**.

**7. Edit the overlay (Overlay tab)**

Click **Open in Overlay →** on any session to jump to the editor.

- Use the lap selector (◀ ▶ or dropdown) to switch between laps
- Click **Add Gauge** to place a new element, then pick a **Gauge Type** (Dial, Bar, Numeric, Line, Multi-Line, Session Info, Circuit Map, etc.). For single-value types, a **Data Channel** dropdown appears below it — pick from the fixed channel set plus anything your telemetry file actually captured (e.g. ECU coolant temp, throttle position, gear paddle) and, if you've attached a secondary file, its channels too
- Drag gauges to reposition; drag the corner handle to resize
- Switch themes (Dark · Light · Colorful · Monochrome) using the theme picker
- Save your layout as a named preset so you can reuse it

**8. Export (Export tab)**

Click **+ Export** on the lap or session you want, then go to the **Export tab**.

- Choose scope: **This Lap**, **Fastest Lap**, **All Laps**, or **Full Session**
- Choose encoder: OpenLap auto-detects your GPU (NVIDIA NVENC · AMD AMF · Intel QSV). If no GPU is found it falls back to CPU (libx264) — this is slower but always works
- Click **Start Export**. Progress and a log are shown live. Finished videos are saved to your Export Folder.

---

## Preview

**Sample output video** — Karting Haute Picardie Arvillers:

[![OpenLap telemetry overlay on karting video — speed, RPM, G-force, circuit map gauges](https://img.youtube.com/vi/gsKdIWs6FvM/maxresdefault.jpg)](https://youtu.be/gsKdIWs6FvM)

### Screenshots

| Data tab | Overlay tab | Export tab | Settings tab |
|---|---|---|---|
| ![Data tab — session list with lap times and sync status](docs/screenshot_data.png) | ![Overlay tab — live video preview with gauge editor](docs/screenshot_overlay.png) | ![Export tab — encoder selection and progress log](docs/screenshot_export.png) | ![Settings tab — telemetry and video folder configuration](docs/screenshot_settings.png) |

---

## Troubleshooting

**Sessions are not appearing in Data Management**
- Check that the correct folder is set in Settings for your data source
- Make sure the files are the right type (`.csv` for RaceBox, `.xrk`/`.xrz`/`.drk` for AIM, `.ld` for MoTeC, `.gpx` for GPX, `.vbo` for VBOX, `.tsv`/`.uni` for Unipro)
- Click **Scan** to force a rescan
- AIM files also need AIM's reader downloaded (Settings → Devices and cloud)

**No video matched to a session**
- OpenLap matches by timestamp. Make sure your camera clock is roughly correct
- Use **Choose its video…** in Data Management to link a video manually
- Supported video formats: anything FFmpeg can read (MP4, MOV, MTS, AVI, etc.)

**Auto-sync did nothing / sync is wrong**
- Auto-sync requires G-force data. GPX sessions do not have G-force — use manual sync instead
- If confidence was too low the result is discarded. Sync by hand in the session's **Video sync** tab
- A manually set offset (`✓ user`) is never overwritten by auto-sync

**Secondary telemetry Auto-sync found no confident match**
- This tries RPM, G-force, Speed, and Altitude in turn and keeps whichever matches best — if neither file has usable data for any of those (e.g. a very short test capture, or one file barely overlapping the other in time), there's nothing to correlate against. Set the offset manually instead
- A prior failed attempt no longer blocks retrying — click **Auto-sync** again any time after fixing the underlying issue (e.g. re-exporting the file)

**Export failed or produced no output**
- Check the log under Video Workspace → Export for the specific error
- Make sure the Export Folder is set in Settings and the folder actually exists
- Try switching to the CPU encoder (libx264) if a GPU encoder fails

**App crashes on launch**
- Make sure `OpenLap.exe` and the `resources` folder are in the same directory — never move the `.exe` on its own
- The backend's log is in `%USERPROFILE%\.openlap\logs\openlap.log`; please attach it to a bug report

---

## Features

### Data & Session Management
- Per-source telemetry folders — configure separate directories for RaceBox, AIM, MoTeC, GPX, VBOX, and Unipro data
- Auto-scan on startup with persistent session cache for fast restarts
- Sessions grouped by date with lap list, best time, and video match status
- Manual video reassignment for sessions where auto-matching doesn't find the right clip
- Multi-clip support — a camera's chapter files are read as one recording, per camera (a second camera or a phone clip is never mixed in), with no joined copy of the footage
- Laps timed at the start/finish line, between samples — within 1 ms of the logger's own best lap on average. GPX tracks, Unipro `.uni` files and GoPro GPS get laps found from the track itself
- **Laps & sectors** — click on the track map (Data Management) to move the start/finish line or add sector lines; they apply to every session on that circuit and drive the Splits and Sector Bar gauges
- **Auto-sync** (opt-in): cross-correlates video motion against G-force to detect the sync offset automatically after each scan — results appear as **Auto** and can be confirmed or fine-tuned in the session's Video sync tab
- Frame-accurate manual sync: step the video by its real frame rate to where the lap timer starts, press **Mark** — saves as a **Synced** (your own) offset that auto-sync will never overwrite
- GoPro recordings with no logger become sessions of their own, already in sync
- RaceBox cloud download directly from the app (requires a RaceBox account)
- AIM `.xrk` / `.xrz` / `.drk` files are converted to CSV on first scan using the AIM MatLabXRK DLL

### Multi-File Sessions (Secondary Telemetry)
- Attach a second telemetry file to a session (e.g. a MoTeC ECU log alongside an AIM GPS log) to combine both into one overlay
- Data Management lists every channel each file actually has, side by side — no manual "which file wins" configuration needed
- Every channel from both files is selectable as a gauge's Data Channel; if both files have a channel with the same name, both stay available, labeled by file (e.g. `Speed` and `Speed (MoTeC Data.ld)`)
- **Auto-sync** between the two files tries RPM, G-force, Speed, and Altitude in turn and keeps whichever channel gives the highest-confidence match — works even when the files don't share an RPM channel

### Telemetry (in-app analysis)
- Plays a whole session lap after lap across all its clips, with the overlay drawn on every video frame — exporting is optional
- Lap table with sector times and the theoretical best; corner table with every lap's minimum speed per corner
- Track map coloured by speed or by time gained and lost against the reference
- Stacked channel traces against distance with the reference lap and the running delta, cursor synced to the video; click to seek
- Reference: your personal or day best at the track, or any lap of any session there — with its own video beside yours, kept at the same place on track
- Keyboard: Space plays, ←/→ step (Shift: one frame), [ and ] change lap, F full screen

### Video Workspace (overlay editor)
- Live video preview with scrub bar — see exactly how gauges look on your footage before exporting
- Freely positionable, resizable gauge elements — drag to move, drag corner handle to resize
- Snapping to the frame, its centre and the other gauges, with alignment guides (hold Alt to place freely, Shift to keep a gauge's shape)
- Lap selector — switch between laps while the video preview stays in sync
- **Overlay themes**: Dark · Light · Colorful · Monochrome · Minimal
- **Gauge types**: Numeric · Bar · Dial · Line · Delta · Compare · Lean · G-Meter · Splits · Sector Bar · Multi-Line · Circuit Map · Zoomed Map · Lap Progress · Scoreboard · Info · Image/Logo · Video — most types take any data channel, not just the fixed set (see below)
- **Video gauge** — a second camera's recording of the session (synced by its audio), or the reference lap's own video running side by side from the line
- The preview shows what the export renders: real delta, reference traces, sectors and weather, the same history span and the same gauge scales
- Undo/redo, arrow-key nudging, duplicate and delete shortcuts
- Bike mode — enables Lean gauge and reads lean angle from compatible devices
- Reference lap overlay — compare any lap against a reference with live delta time
- Named preset layouts — save, load, rename, delete and switch overlay configurations

### Export
- **Scope**: This Lap, Fastest Lap, All Laps (one file per lap), or Full Session
- GPU-accelerated encoding with auto-detection: NVENC (NVIDIA) · AMF (AMD) · QSV (Intel) · libx264 (CPU fallback)
- Adjustable quality (CRF) or a fixed bitrate, output size (e.g. 1080p from 4K) and frame rate
- Rendering is done by FFmpeg in one pass from your original clips — about 4-5× faster than earlier versions on 2.7K footage, with no intermediate file
- The export queue is kept between runs
- Configurable pre/post lap padding
- Progress bar and log output per render job; exports keep running while you use the rest of the app

### Extensibility
- Each gauge is one Canvas renderer, drawing the editor preview, in-app playback and the exported video alike, so what you see is what you export (see [CONTRIBUTING.md](CONTRIBUTING.md#adding-a-gauge-style))
- All styles receive theme colour tokens, so a new style supports every theme with no extra work

---

## Supported Data Sources

| Source | Devices / File types | Notes |
|---|---|---|
| **RaceBox** | RaceBox Mini, Mini S, Pro, Bike (`.csv`) | Car and bike mode; cloud download built-in |
| **AIM MyChron** | MyChron 5, MyChron 5S, Solo 2 (`.xrk` · `.xrz` · `.drk`) | Auto-converted to CSV on scan |
| **MoTeC** | Any MoTeC logger exporting `.ld` | Binary i2 format; full session lap timing |
| **GPX** | Any GPS device or phone app (`.gpx`) | Laps found from the track; G-force derived from the track; auto-sync not available |
| **GoPro** | HERO5 and later (GPS in the video's own GPMF track) | Read from the video itself — no separate file, and in sync by construction |
| **VBOX** | Racelogic VBOX loggers (`.vbo`) | Full channel + lap-trigger support |
| **Unipro Laptimer** | Unipro GPS laptimer (`.tsv`, `.uni`) | See below — prefer `.tsv` when available |

**A note on Unipro support:** Unipro publishes no file format spec, so this was built by reverse-engineering. Two formats are supported, and they are **not equivalent**:

- **`.tsv` (recommended)** — export it from Unipro Analyser's own "Export to TSV" function. This is a full, documented parse: every channel (RPM, gear, exhaust temp, real accelerometer-measured G-force, and the device's own true lap numbering) comes through directly and accurately. Use this whenever you can.
- **`.uni` (the raw binary the device itself writes)** — supported directly so you don't strictly need Analyser installed, but only GPS position, altitude, and speed could be reverse-engineered from it. RPM, gear, gyro, and exhaust temp are unavailable and read as zero. Longitudinal/lateral G and lap boundaries are *estimated* from the GPS track (a beacon-crossing heuristic) rather than read from the device — cross-checked against a `.tsv` export of the same session, this heuristic under-counted by one lap. If you only have a raw `.uni` file and need complete or lap-accurate data, export a `.tsv` from Analyser and use that instead.

### Telemetry channels

The fixed set, always available regardless of data source:

| Channel | Label | Unit |
|---|---|---|
| `speed` | Speed | km/h |
| `rpm` | RPM | rpm |
| `exhaust_temp` | Exhaust Temp | °C |
| `gforce_lon` | Long G | G |
| `gforce_lat` | Lat G | G |
| `lean` | Lean Angle | ° |
| `altitude` | Altitude | m |
| `lap_time` | Lap Time | s |
| `delta_time` | Delta | s |
| `gear` | Gear | — |

Beyond this fixed set, OpenLap also discovers whatever else your file actually logged — MoTeC and AIM files in particular often carry dozens of extra CAN/ECU channels (coolant temp, throttle position, brake pressure, fuel pressure, and more). These show up automatically in the Overlay editor's Data Channel picker under "Session Channels," with a "Show all" toggle to reveal noisier diagnostic/state channels that are hidden by default.

---

## Why OpenLap?

Most telemetry overlay tools are expensive, subscription-based, or locked to a single data source. OpenLap is:

- **Free** — no licence fees, no watermarks, no export limits
- **Open source** — GPL v3; inspect, modify, and contribute
- **Multi-source** — RaceBox, AIM MyChron, MoTeC, GPX, VBOX, and Unipro Laptimer in one app
- **GPU-accelerated** — NVIDIA NVENC, AMD AMF, Intel QSV; renders fast on any modern PC
- **Offline** — no internet required after initial setup; your data stays on your machine (an update check at startup asks GitHub for the latest version number; it can be switched off in Settings)

Common use cases: karting, circuit racing, track days, hillclimb, motorcycle track riding, autocross etc

---

## Credits

Thanks to community contributors who've helped extend OpenLap beyond Windows:

- **[caezium](https://github.com/caezium)** — macOS + Linux cross-platform support, including AIM `.xrk` reading via `libxrk` for non-Windows platforms
- **[jorlandobr](https://github.com/jorlandobr)** — Linux compatibility fixes (Pop!_OS icon loading, local storage, DevTools behavior) and RaceBox RPM channel support

---

## Support the project

OpenLap is free and always will be. If you want to see more/faster progress, please consider sponsoring.

[![GitHub Sponsors](https://img.shields.io/github/sponsors/LaurensVR3?label=Sponsor&logo=github&color=ea4aaa)](https://github.com/sponsors/LaurensVR3)

---

## Run from source

Works on Windows, macOS, and Linux.

**Requirements**

- Python 3.10+
- FFmpeg available on your system `PATH` (`brew install ffmpeg` on macOS)

**Install Python dependencies**

```bash
pip install -e .
```

RaceBox cloud download needs nothing extra: it logs in to racebox.pro in a window of the app itself.

**Run**

OpenLap is a [Tauri](https://tauri.app) app: the Python backend (`openlap/`) plus a React UI (`ui/`). It needs Node 22+ and Rust (and on Windows the MSVC build tools; see [Tauri's prerequisites](https://tauri.app/start/prerequisites/)).

```bash
npm install
npm run build:export     # the page exports draw their gauges in
npm run tauri dev        # the app, with the UI reloading as you edit it
```

Without Rust, the UI also runs in a browser against the backend: `npm run backend:dev` in one terminal, `npm run dev` in another, then open http://127.0.0.1:1420 (exports need the app).

Configuration is stored at `~/.openlap/config.json`.

**Known macOS / Linux limitations**

- AIM `.xrk` / `.xrz` / `.drk` conversion uses **libxrk** (installed automatically via `pip install -e .`). The AIM MatLabXRK DLL is a Windows binary and will not run on macOS or Linux — libxrk is the only supported reader on these platforms.
- Hardware-accelerated encoding uses **VideoToolbox** (`h264_videotoolbox`) on macOS. NVENC / AMF / QSV are Windows/Linux only.

---

## Building from source

### Windows

```bash
pip install -e ".[package]"
npm ci
python scripts/build_app.py                                  # -> dist/app/
python scripts/smoke_test_build.py -- dist/app/OpenLap.exe
```

`build_app.py` builds the Python backend with PyInstaller (`bundle/openlap-backend.spec`), then the Tauri app, and puts them together: `OpenLap.exe` and `resources/backend/`. `ffmpeg.exe` and `ffprobe.exe` are bundled from the repository root or from `PATH`.

To also build the installer (requires [Inno Setup](https://jrsoftware.org/isinfo.php)):

```bash
iscc /DMyAppVersion=1.0.0 bundle\windows-installer.iss
```

The installer is output to `dist/installer/OpenLap-Setup-1.0.0.exe`.

### macOS

The app is not packaged for macOS yet (`build_app.py` lays out the Windows and Linux folder, not an `.app` bundle). From source, `npm run tauri dev` works as on Windows.

---

## License

GNU General Public License v3 — see [LICENSE](LICENSE) for details.
