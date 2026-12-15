/**
 * analysis.js — Analysis page: watch a session with its telemetry.
 *
 *  - The player (overlay_player.js) plays the whole session's video with
 *    an overlay's gauges drawn live on top, lap after lap, at 0.25–4×.
 *  - Reference: the lap every lap is compared with — this session's best,
 *    the best so far, the personal or day best at the track, or any lap
 *    picked by hand (from any session at the track). Its video can play
 *    beside the main one, kept at the same place on the track.
 *  - The lap table lists every lap with its gap to the best and its sector
 *    times (the best of each sector highlighted; the theoretical best they
 *    add up to underneath). The corner table gives the lap's minimum speed
 *    in every corner against the best of the session.
 *  - The track map draws the lap coloured by speed, or by where time was
 *    gained and lost against the reference.
 *  - The trace plots one or more channels over the lap's distance against
 *    the reference lap, with the time gained or lost (delta) underneath;
 *    the cursor follows the video, and clicking the trace or the map seeks.
 *
 * Keyboard: Space play/pause · ←/→ 2 s · Shift+←/→ one frame · [ ] lap ·
 * O gauges on/off · R reference video · F full screen · M sound.
 */
(function () {
  let _container = null;
  let _player    = null;
  let _refPlayer = null;       // the reference lap's video, driven by _player
  let _gen       = 0;          // bumps on unmount and session change: stale async work bails
  let _session   = null;       // {csv_path, video_paths, sync_offset, csv_start, ...}
  let _sessions  = [];
  let _config    = null;
  let _laps      = [];
  let _channels  = [];         // get_available_channels
  let _meta      = {};
  let _analysis  = null;       // get_session_analysis
  let _layout    = null;       // overlay shown on the video
  let _refMode   = 'session_best';
  let _manualRef = null;       // {csv, lapNum, label} when _refMode is 'manual'
  let _chartKeys = ['speed'];
  let _lapIdx    = -1;         // lap playing
  let _frame     = null;       // last onFrame info
  let _keyHandler = null;
  let _resizeObs = null;
  let _refQueue  = Promise.resolve();   // reference requests, one at a time
  let _refVideoOn = false;
  let _refSrc    = null;       // {csv, ready, hasVideo}: the recording the reference player holds
  let _sideTab   = 'laps';
  let _mapMode   = 'auto';     // 'speed' | 'delta' | 'auto' (delta when there is a reference)
  let _port      = 0;
  let _saveNotes = null;

  const REF_MODES = [
    ['none',                'No reference'],
    ['session_best',        'Best lap of this session'],
    ['session_best_so_far', 'Best lap so far'],
    ['personal_best',       'Personal best at this track'],
    ['day_best',            'Best lap of the day'],
    ['manual',              'A lap I choose…'],
  ];
  const REF = '#cc44ff', GAIN = '#22c55e', LOSS = '#ef4444';
  const LANE_COLOURS = ['#00d4ff', '#ffb020', '#7cf29a', '#ff6fb5'];
  const MAX_LANES = 4;

  function _esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  const fmtLap = t => OverlayPlayer.fmtLap(t);
  const lapName = l => l.is_outlap ? 'Outlap' : l.is_inlap ? 'Inlap' : `Lap ${l.lap_num}`;
  const timed = l => !l.is_outlap && !l.is_inlap;

  // A missing or blocked localStorage only loses these preferences.
  function _pref(key, fallback) {
    try { const v = globalThis.localStorage?.getItem('analysis.' + key); return v == null ? fallback : JSON.parse(v); }
    catch (_) { return fallback; }
  }
  function _setPref(key, value) {
    try { globalThis.localStorage?.setItem('analysis.' + key, JSON.stringify(value)); } catch (_) {}
  }

  function _speedUnit() {
    const u = _config?.speed_unit;
    return (u && u !== 'auto') ? u : (_meta.speed_unit || 'kmh');
  }

  function _when(iso) {
    try { return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''; }
    catch (_) { return ''; }
  }

  // ── Mount ──────────────────────────────────────────────────────────────────
  async function mount(container) {
    _container = container;
    const myGen = ++_gen;
    _chartKeys = _pref('channels', ['speed']);
    if (!Array.isArray(_chartKeys) || !_chartKeys.length) _chartKeys = ['speed'];
    _refVideoOn = !!_pref('refVideo', false);
    _sideTab = ['laps', 'corners', 'notes'].includes(_pref('sideTab', 'laps')) ? _pref('sideTab', 'laps') : 'laps';
    _mapMode = _pref('mapMode', 'auto');
    container.innerHTML = `
      <div class="an-page">
        <div class="an-head">
          <select id="an-session" class="an-select" title="Session"></select>
          <label class="an-lbl">Reference
            <select id="an-ref" class="an-select">
              ${REF_MODES.map(([v, l]) => `<option value="${v}">${_esc(l)}</option>`).join('')}
            </select>
          </label>
          <button id="an-ref-pick" class="btn btn-sm hidden" title="Choose the lap to compare with">Choose lap…</button>
          <button id="an-refvid" class="btn btn-sm" title="Play the reference lap's video beside this one (R)">Reference video</button>
          <label class="an-lbl">Overlay
            <select id="an-overlay" class="an-select"></select>
          </label>
          <span id="an-status" class="an-status"></span>
        </div>
        <div class="an-main">
          <div id="an-player" class="an-player"></div>
          <div class="an-side">
            <div class="an-tabs">
              <button class="an-tab" data-tab="laps">Laps</button>
              <button class="an-tab" data-tab="corners">Corners</button>
              <button class="an-tab" data-tab="notes">Notes</button>
            </div>
            <div id="an-laps" class="an-laps"></div>
            <div id="an-corners" class="an-laps hidden"></div>
            <div id="an-notes" class="an-notes hidden">
              <textarea id="an-notes-text" spellcheck="true"
                placeholder="Notes for this session: tyre pressures, gearing, setup changes, conditions, what to try next…"></textarea>
              <div id="an-notes-saved" class="an-dim an-notes-saved"></div>
            </div>
            <div id="an-map-box" class="an-map-box">
              <canvas id="an-map"></canvas>
              <div class="an-map-dot ref hidden"></div>
              <div class="an-map-dot hidden"></div>
              <select id="an-map-mode" class="an-select an-map-mode" title="Colour the lap by">
                <option value="auto">Auto</option>
                <option value="speed">Speed</option>
                <option value="delta">Gain / loss</option>
              </select>
            </div>
          </div>
        </div>
        <div class="an-chart">
          <div class="an-chart-bar">
            <div id="an-chans" class="an-chans"></div>
            <span id="an-readout" class="an-readout"></span>
          </div>
          <div id="an-chart-box" class="an-chart-box">
            <canvas id="an-chart-base"></canvas>
            <div class="an-cursor hidden"></div>
            <div class="an-hover hidden"></div>
          </div>
        </div>
      </div>`;

    _player = new OverlayPlayer(container.querySelector('#an-player'), {
      onFrame: f => { _frame = f; _drawCursor(); _followRef(f); },
      onLap:   k => { _lapIdx = k; _markLap(); _drawChart(); _drawMap(); _renderCorners(); _syncRefSource(); },
    });
    _wireChart();
    _wireMap();
    _wireKeys();
    _wireSide();
    _showRefVideo(_refVideoOn);

    try { _config = await API.getConfig(); } catch (_) { _config = {}; }
    if (_gen !== myGen) return;
    _sessions = State.get('sessions') || [];
    if (!_sessions.length) {
      try { _sessions = await API.scanSessions('__cache__') || []; } catch (_) { _sessions = []; }
      if (_gen !== myGen) return;
    }
    _fillSessionPicker(_sessions);
    _fillOverlayPicker();

    container.querySelector('#an-session').addEventListener('change', e => {
      const s = _sessions.find(x => x.csv_path === e.target.value);
      if (s) _openSession(s);
    });
    container.querySelector('#an-ref').addEventListener('change', e => {
      if (e.target.value === 'manual') {
        e.target.value = _refMode;     // until a lap is picked
        _openLapPicker();
        return;
      }
      _setRefMode(e.target.value);
    });
    container.querySelector('#an-ref-pick').addEventListener('click', () => _openLapPicker());
    container.querySelector('#an-refvid').addEventListener('click', () => _showRefVideo(!_refVideoOn));
    container.querySelector('#an-overlay').addEventListener('change', e => {
      _layout = _layoutFor(e.target.value);
      _player?.setLayout(_layout);
      _player?.reloadLaps();     // Video gauges' recordings depend on the overlay
    });

    const prev = State.get('previewSession');
    const start = (prev && _sessions.find(x => x.csv_path === prev.csv_path)) || prev || _sessions[0];
    if (start) _openSession({ ...start, lap_idx: prev?.lap_idx });
    else _status('No sessions yet: add your telemetry folders in Settings, then scan on the Data page.');
  }

  function unmount() {
    _saveNotes?.();
    _saveNotes = null;
    _gen++;
    _player?.destroy();
    _player = null;
    _refPlayer?.destroy();
    _refPlayer = null;
    _refSrc = null;
    if (_keyHandler) document.removeEventListener('keydown', _keyHandler);
    _keyHandler = null;
    _resizeObs?.disconnect();
    _resizeObs = null;
    document.querySelector('.an-modal-backdrop')?.remove();
    _container = null;
  }

  function _status(msg) {
    const el = _container?.querySelector('#an-status');
    if (el) el.textContent = msg || '';
  }

  function _trackOf(s) {
    return _config?.session_info?.[s.csv_path]?.info_track || s.track || '';
  }

  function _fillSessionPicker(sessions) {
    const sel = _container.querySelector('#an-session');
    const label = s => {
      const track = _trackOf(s);
      return `${_when(s.csv_start)}${track ? ' · ' + track : ''}${(s.video_paths || []).length ? '' : ' · no video'}`;
    };
    const sorted = [...sessions].sort((a, b) => String(b.csv_start || '').localeCompare(String(a.csv_start || '')));
    sel.innerHTML = sorted.map(s =>
      `<option value="${_esc(s.csv_path)}">${_esc(label(s) || s.csv_path)}</option>`).join('');
  }

  /** The overlay shown on the video: the editor's current one, or a preset. */
  function _layoutFor(name) {
    const raw = name ? (_config?.presets?.[name] || _config?.overlay) : _config?.overlay;
    const lay = JSON.parse(JSON.stringify(raw || { gauges: [] }));
    // Older presets name a gauge's type 'style' (app_config normalises the same way).
    (lay.gauges || []).forEach(g => { if (!g.type && g.style) g.type = g.style; });
    return lay;
  }

  function _fillOverlayPicker() {
    const sel = _container.querySelector('#an-overlay');
    const names = Object.keys(_config?.presets || {}).sort();
    const active = _config?.overlay?.active_preset || '';
    sel.innerHTML = `<option value="">Current overlay${active ? ` (${_esc(active)})` : ''}</option>` +
      names.map(n => `<option value="${_esc(n)}">${_esc(n)}</option>`).join('');
    _layout = _layoutFor('');
    // Default reference: the one the overlay uses, else this session's best.
    const rm = _layout.ref_mode;
    _refMode = (rm && rm !== 'none' && rm !== 'manual') ? rm : 'session_best';
    _syncRefPicker();
  }

  // ── Reference ──────────────────────────────────────────────────────────────
  function _setRefMode(mode, manual = null) {
    _refMode = mode;
    _manualRef = mode === 'manual' ? manual : null;
    _syncRefPicker();
    _player?.reloadLaps();
    _renderLapTable();
    _drawChart();
    _drawMap();
    _syncRefSource();
  }

  function _syncRefPicker() {
    const sel = _container?.querySelector('#an-ref');
    if (!sel) return;
    const opt = sel.querySelector('option[value="manual"]');
    if (opt) opt.textContent = _manualRef ? `Compare with ${_manualRef.label}` : 'A lap I choose…';
    sel.value = _refMode;
    _container.querySelector('#an-ref-pick')?.classList.toggle('hidden', _refMode !== 'manual');
  }

  /** Compare with lap *k* of the session playing. */
  function _useLapAsRef(k) {
    const l = _laps[k];
    if (!l || !timed(l)) return;
    _setRefMode('manual', { csv: _session.csv_path, lapNum: l.lap_num,
                            label: `${lapName(l)} (${fmtLap(l.duration)})` });
  }

  /** Pick any lap of any session at this track to compare with. */
  async function _openLapPicker() {
    if (!_session) return;
    document.querySelector('.an-modal-backdrop')?.remove();
    const back = document.createElement('div');
    back.className = 'modal-backdrop an-modal-backdrop';
    back.innerHTML = `
      <div class="modal an-modal">
        <div class="modal-title">Compare with a lap</div>
        <div class="an-pick">
          <div class="an-pick-col" id="an-pick-sessions"><div class="an-empty">Finding sessions at this track…</div></div>
          <div class="an-pick-col" id="an-pick-laps"></div>
        </div>
        <div class="modal-footer"><button class="btn" id="an-pick-cancel">Cancel</button></div>
      </div>`;
    document.body.appendChild(back);
    const close = () => back.remove();
    back.addEventListener('click', e => { if (e.target === back) close(); });
    back.querySelector('#an-pick-cancel').addEventListener('click', close);
    const myGen = _gen;
    const rows = await API.getSessionsAtTrack(_session.csv_path).catch(() => []);
    if (_gen !== myGen || !back.isConnected) return;
    const sBox = back.querySelector('#an-pick-sessions'), lBox = back.querySelector('#an-pick-laps');
    if (!rows.length) {
      sBox.innerHTML = '<div class="an-empty">No sessions found at this track.</div>';
      return;
    }
    sBox.innerHTML = rows.map((r, i) => `
      <div class="an-pick-row" data-i="${i}">
        <span>${_esc(r.current ? 'This session' : _when(r.csv_start) || r.csv_path)}${r.has_video ? '' : ' <span class="an-dim">· no video</span>'}</span>
        <span class="an-mono">${r.best ? fmtLap(r.best) : ''}</span>
      </div>`).join('');
    const showLaps = async i => {
      sBox.querySelectorAll('.an-pick-row').forEach(el => el.classList.toggle('cur', +el.dataset.i === i));
      const r = rows[i];
      lBox.innerHTML = '<div class="an-empty">Loading laps…</div>';
      const laps = r.current ? _laps : await API.getLaps(r.csv_path).catch(() => []);
      if (!back.isConnected) return;
      const list = (laps || []).filter(timed);
      lBox.innerHTML = list.length ? list.map(l => `
        <div class="an-pick-row ${l.is_best ? 'best' : ''}" data-n="${l.lap_num}">
          <span>${_esc(lapName(l))}</span><span class="an-mono">${fmtLap(l.duration)}</span>
        </div>`).join('') : '<div class="an-empty">No timed laps.</div>';
      lBox.querySelectorAll('.an-pick-row').forEach(el => el.addEventListener('click', () => {
        const l = list.find(x => x.lap_num === +el.dataset.n);
        const where = r.current ? '' : `, ${_when(r.csv_start)}`;
        _setRefMode('manual', { csv: r.csv_path, lapNum: l.lap_num,
                                label: `${lapName(l)} (${fmtLap(l.duration)}${where})` });
        close();
      }));
    };
    sBox.querySelectorAll('.an-pick-row').forEach(el => el.addEventListener('click', () => showLaps(+el.dataset.i)));
    showLaps(0);
  }

  // ── Session ────────────────────────────────────────────────────────────────
  async function _openSession(s) {
    const myGen = ++_gen;
    _session = s;
    _lapIdx = -1;
    _frame = null;
    _analysis = null;
    _saveNotes?.();            // the previous session's, before switching
    const csv = s.csv_path;
    const sel = _container?.querySelector('#an-session');
    if (sel) sel.value = csv;
    const ta = _container?.querySelector('#an-notes-text');
    if (ta) {
      ta.dataset.csv = csv;
      ta.value = _config?.session_notes?.[csv] || '';
      _container.querySelector('#an-notes-saved').textContent = '';
    }
    State.set('previewSession', {
      csv_path: csv, lap_idx: s.lap_idx ?? 0, video_paths: s.video_paths || [],
      sync_offset: _config?.offsets?.[csv] ?? s.sync_offset ?? 0,
      source: s.source || '', csv_start: s.csv_start || null,
    });
    _status('Loading…');

    const [meta, laps, channels, timeline, port] = await Promise.all([
      API.getSessionMeta(csv).catch(() => ({})),
      API.getLaps(csv).catch(() => []),
      API.getAvailableChannels(csv).catch(() => []),
      (s.video_paths || []).length ? API.getVideoTimeline(s.video_paths).catch(() => null) : null,
      API.getVideoServerPort().catch(() => 0),
    ]);
    if (_gen !== myGen || !_player) return;
    _meta = meta || {};
    _laps = laps || [];
    _channels = channels || [];
    _port = port;
    _renderChannelChips();
    _renderLapTable();
    _renderCorners();

    const offset = _config?.offsets?.[csv] ?? s.sync_offset ?? 0;
    const ctx = {
      speedUnit: _speedUnit(), extraChannels: _channels, sessionMeta: _meta,
      csvPath: csv, csvStart: s.csv_start || null, sessionInfo: _config?.session_info || {},
      weather: null, port, trackMap: null, layers: [],
    };
    await _player.load({ timeline, offset, laps: _laps, layout: _layout, ctx,
                         loadLap: k => _loadLap(csv, k, myGen) });
    if (_gen !== myGen) return;
    const noVideo = !(timeline?.clips || []).length;
    const unsynced = !noVideo && _config?.offsets?.[csv] == null && !s.sync_offset;
    _status(noVideo ? 'No video: telemetry only.'
          : unsynced ? 'Video not synced yet: set the offset on the Data page.' : '');

    // Sector times and corners (quick: the session is already loaded).
    API.getSessionAnalysis(csv).then(a => {
      if (_gen !== myGen) return;
      _analysis = a || null;
      _renderLapTable();
      _renderCorners();
      _drawMap();
      _drawChart();
    }).catch(() => {});

    // Start at the requested lap, else the best one.
    const want = _laps[s.lap_idx] && timed(_laps[s.lap_idx]) ? s.lap_idx
               : (_laps.findIndex(l => l.is_best) >= 0 ? _laps.findIndex(l => l.is_best) : 0);
    if (_laps.length) await _player.gotoLap(want);

    // Weather and the OSM track outline arrive later; gauges pick them up.
    const lap0 = await (_player?.lapCache.get(want) || _loadLap(csv, want, myGen));
    const p0 = (lap0?.points || []).find(p => p.lat && p.lon);
    if (p0 && _gen === myGen) {
      if (s.csv_start) {
        API.getWeather(p0.lat, p0.lon, s.csv_start).then(w => {
          if (_gen === myGen && w?.weather && w.weather !== '—') _player?.updateCtx({ weather: w });
        }).catch(() => {});
      }
      const lats = lap0.lats.filter(Boolean), lons = lap0.lons.filter(Boolean);
      const avg = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);
      API.getTrackMapGeometry(csv, avg(lats), avg(lons)).then(g => {
        if (_gen === myGen && g?.lats?.length) _player?.updateCtx({ trackMap: g });
      }).catch(() => {});
    }
  }

  /** One lap's samples and distance trace. Its reference data (delta,
   *  reference traces, ghost) follows when ready: finding a personal best
   *  can read every session at the track, and the lap should not wait. */
  async function _loadLap(csv, k, myGen) {
    const pts = await API.loadLapHistory(csv, k).catch(() => []);
    if (_gen !== myGen) return null;
    const points = pts || [];
    points.forEach(p => { p.delta_time = 0; });
    const lap = { points, lats: points.map(p => p.lat), lons: points.map(p => p.lon),
                  ref: null, refDesc: '', dist: _distance(points), layers: [] };
    // Video gauges' recordings follow (finding a reference lap can take a while).
    _loadLayers(csv, k).then(layers => {
      if (_gen !== myGen || !layers.length) return;
      lap.layers = layers;
      if (_player?.lapCache.get(k) === lap) _player._draw();
    });
    if (k === _lapIdx) setTimeout(() => { _renderChannelChips(); _drawChart(); _drawMap(); }, 0);
    _loadRef(csv, k, lap, myGen);
    return lap;
  }

  /** The overlay's Video gauges' recordings for lap *k* (second camera,
   *  or the reference lap: the one chosen on this page). */
  async function _loadLayers(csv, k) {
    if (!(_layout?.gauges || []).some(g => g.type === 'Video' && g.visible !== false)) return [];
    const lay = { ..._layout, ref_mode: _refMode,
                  ref_lap_csv_path: _manualRef?.csv || '', ref_lap_num: _manualRef?.lapNum || 0 };
    const layers = await API.getVideoLayers(csv, k, lay).catch(() => []);
    return Array.isArray(layers) ? layers : [];
  }

  async function _loadRef(csv, k, lap, myGen) {
    const mode = _refMode, man = _manualRef;
    if (mode === 'none') return;
    if (mode === 'manual' && !man) return;
    // One request at a time: the first finds the reference lap and the
    // backend remembers it for the rest; in parallel every lap would
    // search the library at once.
    const ask = () => (_gen === myGen && mode === _refMode && man === _manualRef)
      ? API.getReferencePreview(csv, k, mode, man?.csv || '', man?.lapNum || 0).catch(() => null)
      : null;
    const job = _refQueue.then(ask);
    _refQueue = job.catch(() => null);
    const ref = await job;
    if (_gen !== myGen || mode !== _refMode || man !== _manualRef) return;
    lap.ref = ref?.ok ? ref : null;
    lap.refDesc = ref?.desc || '';
    lap.points.forEach((p, i) => { p.delta_time = lap.ref?.delta?.[i] ?? 0; });
    if (_player?.lapCache.get(k) === lap) {
      _player._draw();
      if (k === _lapIdx) { _drawChart(); _drawMap(); _syncRefSource(); }
    }
  }

  /** Metres driven at each sample (GPS), or null without a usable track. */
  function _distance(points) {
    const out = new Float64Array(points.length);
    let d = 0, ok = false;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if (a.lat && a.lon && b.lat && b.lon) {
        const R = 6371000, toR = Math.PI / 180;
        const dLat = (b.lat - a.lat) * toR, dLon = (b.lon - a.lon) * toR;
        const x = Math.sin(dLat / 2) ** 2 +
                  Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) ** 2;
        d += 2 * R * Math.asin(Math.sqrt(x));
        ok = true;
      }
      out[i] = d;
    }
    return ok && d > 10 ? out : null;
  }

  // ── Reference video ────────────────────────────────────────────────────────
  function _showRefVideo(on) {
    _refVideoOn = on;
    _setPref('refVideo', on);
    _container?.querySelector('#an-refvid')?.classList.toggle('btn-accent', on);
    if (!_player) return;
    if (on && !_refPlayer) {
      // Inside the main player, beside its video: the two share its
      // viewport (and full screen), and its controls drive both.
      const box = document.createElement('div');
      box.className = 'an-refplayer';
      _player.setAside(box);
      _refPlayer = new OverlayPlayer(box, { controls: false });
      _refPlayer._muted = true;
      _refSrc = null;
    }
    if (!on && _refPlayer) {
      _refPlayer.destroy();
      _refPlayer = null;
      _refSrc = null;
      _player.setAside(null);
    }
    _syncRefSource();
  }

  /** Load the reference lap's recording into the reference player when the
   *  lap being compared with changes. */
  async function _syncRefSource() {
    if (!_refPlayer) return;
    const ref = _curLap()?.ref;
    if (!ref || !ref.ref_csv) {
      _refPlayer.setLabel('');
      _refPlayer._message(_refMode === 'none' ? 'Choose a reference lap to watch it here.'
                                              : 'No reference lap for this lap.', true);
      return;
    }
    if (_refSrc && _refSrc.csv === ref.ref_csv) {
      if (_refSrc.ready) { _refPlayer._message(_refSrc.hasVideo ? '' : 'The reference lap has no video.', !_refSrc.hasVideo); _labelRef(ref); }
      return;
    }
    const csv = ref.ref_csv;
    _refSrc = { csv, ready: false };
    const s = _sessions.find(x => x.csv_path === csv) || (csv === _session?.csv_path ? _session : null);
    const paths = s?.video_paths || [];
    const offset = _config?.offsets?.[csv] ?? s?.sync_offset ?? 0;
    const timeline = paths.length ? await API.getVideoTimeline(paths).catch(() => null) : null;
    if (!_refPlayer || _refSrc?.csv !== csv) return;
    await _refPlayer.load({ timeline, offset, laps: [], layout: { gauges: [] },
                            ctx: { port: _port }, loadLap: null });
    if (!_refPlayer || _refSrc?.csv !== csv) return;
    _refPlayer._muted = true;
    _refPlayer.videos.forEach(v => { v.muted = true; });
    const has = !!(timeline?.clips || []).length;
    _refSrc = { csv, ready: true, hasVideo: has };
    _refPlayer._message(has ? '' : 'The reference lap has no video.', !has);
    _labelRef(ref);
    if (_frame) _followRef(_frame);
  }

  function _labelRef(ref) {
    const s = _sessions.find(x => x.csv_path === ref.ref_csv);
    const same = ref.ref_csv === _session?.csv_path;
    _refPlayer?.setLabel(`Reference · Lap ${ref.ref_lap_num ?? '?'} · ${fmtLap(ref.ref_duration)}` +
                         (same ? '' : ` · ${_when(s?.csv_start)}`));
  }

  /** Keep the reference video at the same place on the track as the main
   *  one: reference time = lap time - delta at that point. */
  function _followRef(f) {
    if (!_refPlayer || !_refSrc?.ready || !_refSrc.hasVideo) return;
    const ref = f.lap?.ref;
    if (!ref || ref.ref_csv !== _refSrc.csv || ref.ref_elapsed_start == null || f.lapIdx < 0) {
      if (_refPlayer.isPlaying()) _refPlayer.pause();
      return;
    }
    const p = LiveData.pointAt(f.lap.points, f.idx);
    const refT = Math.max(0, Math.min(ref.ref_duration || 0, f.lapT - (p.delta_time || 0)));
    // Two high-resolution videos decoding at once only keep up at normal
    // speed: faster, the reference holds still (measured at 2x on 2.7K
    // footage: the main video dropped 70 % of its frames with both playing)
    // and catches up when the main video pauses or slows down.
    const rate = _player?.rate || 1;
    const playing = !!_player?.isPlaying() && rate <= 1;
    if (!playing && _player?.isPlaying()) {
      if (_refPlayer.isPlaying()) _refPlayer.pause();
      _refPlayer._message('The reference video plays at 1× and slower.', true);
      return;
    }
    _refPlayer._message('', false);
    // Reference seconds per lap second here: 1 - the delta's slope.
    const pts = f.lap.points, i = Math.floor(f.idx);
    const a = pts[Math.max(0, i - 3)], b = pts[Math.min(pts.length - 1, i + 4)];
    const pace = (a && b && b.t > a.t) ? 1 - ((b.delta_time || 0) - (a.delta_time || 0)) / (b.t - a.t) : 1;
    _refPlayer.follow(_refPlayer.offset + ref.ref_elapsed_start + refT, playing, rate, pace);
  }

  // ── Lap table ──────────────────────────────────────────────────────────────
  function _renderLapTable() {
    const box = _container?.querySelector('#an-laps');
    if (!box) return;
    const best = Math.min(...(_laps.filter(l => timed(l) && l.duration).map(l => l.duration)), Infinity);
    const rows = _analysis?.laps || [];
    const bestS = _analysis?.best_sectors || [];
    const cols = `1fr 64px 50px ${'44px '.repeat(bestS.length)}18px`;
    const head = `<div class="an-lap an-lap-head" style="grid-template-columns:${cols}">
        <span>Lap</span><span>Time</span><span>Gap</span>
        ${bestS.map((_, j) => `<span>S${j + 1}</span>`).join('')}<span></span></div>`;
    const body = _laps.map((l, k) => {
      const gap = (timed(l) && l.duration && isFinite(best))
        ? (l.duration - best < 0.0005 ? 'best' : `+${(l.duration - best).toFixed(3)}`) : '';
      const secs = rows[k]?.sectors;
      const sc = bestS.map((b, j) => {
        const v = secs?.[j];
        const cls = (v != null && b != null && Math.abs(v - b) < 0.0005) ? 'sb' : '';
        return `<span class="an-sec ${cls}">${v != null ? v.toFixed(2) : ''}</span>`;
      }).join('');
      const isRef = _refMode === 'manual' && _manualRef?.csv === _session?.csv_path && _manualRef?.lapNum === l.lap_num;
      return `<div class="an-lap ${l.is_best ? 'best' : ''} ${timed(l) ? '' : 'inout'}" data-k="${k}" style="grid-template-columns:${cols}">
          <span class="an-lap-name">${_esc(lapName(l))}</span>
          <span class="an-lap-time">${fmtLap(l.duration)}</span>
          <span class="an-lap-gap">${gap}</span>${sc}
          ${timed(l) ? `<span class="an-useref ${isRef ? 'on' : ''}" title="Compare every lap with this one">◎</span>` : '<span></span>'}
        </div>`;
    }).join('');
    const theo = _analysis?.theoretical_best;
    const tip = 'The best time of each sector, added up' + (_analysis?.sector_source === 'auto'
      ? ' (sectors at thirds of the best lap: set your own sector lines on the Data page)' : '');
    const foot = theo ? `<div class="an-lap an-lap-foot" style="grid-template-columns:${cols}" title="${_esc(tip)}">
        <span>Theoretical</span><span class="an-lap-time">${fmtLap(theo)}</span>
        <span class="an-lap-gap">${isFinite(best) ? (theo - best).toFixed(3) : ''}</span>
        ${bestS.map(b => `<span class="an-sec sb">${b != null ? b.toFixed(2) : ''}</span>`).join('')}<span></span></div>` : '';
    box.innerHTML = _laps.length ? head + body + foot : '<div class="an-empty">No laps in this session.</div>';
    box.querySelectorAll('.an-lap[data-k]').forEach(row => {
      row.addEventListener('click', e => {
        const k = parseInt(row.dataset.k);
        if (e.target.classList.contains('an-useref')) { _useLapAsRef(k); return; }
        _player?.gotoLap(k);
      });
    });
    _markLap();
  }

  function _markLap() {
    _container?.querySelectorAll('.an-lap[data-k]').forEach(row => {
      const on = parseInt(row.dataset.k) === _lapIdx;
      row.classList.toggle('cur', on);
      if (on) row.scrollIntoView({ block: 'nearest' });
    });
  }

  // ── Corner table ───────────────────────────────────────────────────────────
  function _renderCorners() {
    const box = _container?.querySelector('#an-corners');
    if (!box) return;
    const corners = _analysis?.corners || [];
    if (!corners.length) {
      box.innerHTML = `<div class="an-empty">${_analysis ? 'No corners found (no GPS track, or no laps).' : 'Loading…'}</div>`;
      return;
    }
    const rows = _analysis.laps || [];
    const mine = rows[_lapIdx]?.corners;
    const unit = _speedUnit(), f = LiveData.KMH_PER_UNIT[unit] ?? 1;
    const ul = LiveData.SPEED_UNIT_LABELS[unit] || unit;
    const bestOf = j => Math.max(...rows.map(r => r.corners?.[j]).filter(v => v != null), -Infinity);
    box.innerHTML = `<div class="an-lap an-lap-head an-corner"><span>Corner</span><span>This lap</span><span>Best</span><span>Δ</span></div>` +
      corners.map((c, j) => {
        const v = mine?.[j], b = bestOf(j);
        const d = (v != null && isFinite(b)) ? (v - b) / f : null;
        const cls = d == null ? '' : d > -0.5 ? 'good' : d < -3 ? 'bad' : '';
        return `<div class="an-lap an-corner" data-c="${j}" title="Minimum speed through the corner (${_esc(ul)}); click to watch it">
          <span>T${c.num}</span>
          <span class="an-mono">${v != null ? (v / f).toFixed(1) : '—'}</span>
          <span class="an-mono an-dim">${isFinite(b) ? (b / f).toFixed(1) : '—'}</span>
          <span class="an-mono an-cd ${cls}">${d == null ? '' : (d >= 0 ? '+' : '') + d.toFixed(1)}</span>
        </div>`;
      }).join('');
    box.querySelectorAll('.an-corner[data-c]').forEach(row => {
      row.addEventListener('click', () => _seekToCorner(corners[+row.dataset.c]));
    });
  }

  /** Jump to a little before corner *c* on the lap playing. */
  function _seekToCorner(c) {
    const lap = _curLap();
    if (!lap || !c || _lapIdx < 0) return;
    const i = _nearestSample(lap, c.lat, c.lon);
    if (i < 0) return;
    const t = Math.max(0, lap.points[i].t - 3);
    _player?.seekSession((_laps[_lapIdx].elapsed_start || 0) + t);
  }

  function _nearestSample(lap, lat, lon) {
    let best = -1, bd = Infinity;
    const k = Math.cos(lat * Math.PI / 180);
    lap.points.forEach((p, i) => {
      if (!p.lat || !p.lon) return;
      const dx = (p.lon - lon) * k, dy = p.lat - lat, d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  }

  function _wireSide() {
    const tabs = _container.querySelectorAll('.an-tab');
    const show = t => {
      _sideTab = t;
      _setPref('sideTab', t);
      tabs.forEach(b => b.classList.toggle('on', b.dataset.tab === t));
      _container.querySelector('#an-laps').classList.toggle('hidden', t !== 'laps');
      _container.querySelector('#an-corners').classList.toggle('hidden', t !== 'corners');
      _container.querySelector('#an-notes').classList.toggle('hidden', t !== 'notes');
    };
    tabs.forEach(b => b.addEventListener('click', () => show(b.dataset.tab)));
    show(_sideTab);
    // Notes save themselves a moment after typing stops, and on leaving the box.
    const ta = _container.querySelector('#an-notes-text');
    let timer = null;
    const save = () => {
      clearTimeout(timer); timer = null;
      const csv = _session?.csv_path;
      if (!csv || ta.dataset.csv !== csv) return;
      const text = ta.value;
      if ((_config.session_notes?.[csv] || '') === text.trim()) return;
      API.setSessionNotes(csv, text).then(() => {
        _config.session_notes = { ...(_config.session_notes || {}), [csv]: text.trim() };
        const el = _container?.querySelector('#an-notes-saved');
        if (el) el.textContent = 'Saved';
      }).catch(() => {});
    };
    ta.addEventListener('input', () => {
      _container.querySelector('#an-notes-saved').textContent = '';
      clearTimeout(timer); timer = setTimeout(save, 800);
    });
    ta.addEventListener('blur', save);
    _saveNotes = save;
    const mm = _container.querySelector('#an-map-mode');
    mm.value = ['speed', 'delta', 'auto'].includes(_mapMode) ? _mapMode : 'auto';
    mm.addEventListener('change', e => { _mapMode = e.target.value; _setPref('mapMode', _mapMode); _drawMap(); });
  }

  // ── Track map ──────────────────────────────────────────────────────────────
  let _mapGeom = null;

  function _drawMap() {
    const box = _container?.querySelector('#an-map-box');
    const cv = _container?.querySelector('#an-map');
    if (!box || !cv) return;
    const W = box.clientWidth, H = box.clientHeight;
    if (!W || !H) return;
    const ctx = _sizeCanvas(cv, W, H);
    _mapGeom = null;
    const lap = _curLap();
    const pts = (lap?.points || []).filter(p => p.lat && p.lon);
    if (pts.length < 10) { _moveMapDots(); return; }
    const ref = lap.ref;
    // The reference's track, without samples that have no GPS fix (0, 0).
    const refIdx = (ref?.ref_lats || []).map((_, i) => i)
      .filter(i => ref.ref_lats[i] && ref.ref_lons[i] && isFinite(ref.ref_lats[i]) && isFinite(ref.ref_lons[i]));
    const rLat = refIdx.map(i => ref.ref_lats[i]), rLon = refIdx.map(i => ref.ref_lons[i]);
    const allLat = pts.map(p => p.lat).concat(rLat);
    const allLon = pts.map(p => p.lon).concat(rLon);
    const la0 = Math.min(...allLat), la1 = Math.max(...allLat);
    const lo0 = Math.min(...allLon), lo1 = Math.max(...allLon);
    const k = Math.cos(((la0 + la1) / 2) * Math.PI / 180);
    const spanX = (lo1 - lo0) * k || 1e-6, spanY = (la1 - la0) || 1e-6;
    const pad = 16, top = 16;
    const s = Math.min((W - 2 * pad) / spanX, (H - 2 * pad - top) / spanY);
    const ox = (W - spanX * s) / 2, oy = (H - top - spanY * s) / 2 + top;
    const X = lon => ox + (lon - lo0) * k * s;
    const Y = lat => oy + (la1 - lat) * s;
    _mapGeom = { lap, X, Y };

    if (rLat.length) {
      ctx.beginPath();
      rLat.forEach((la, i) => {
        const x = X(rLon[i]), y = Y(la);
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      });
      ctx.strokeStyle = 'rgba(204,68,255,0.3)'; ctx.lineWidth = 7; ctx.lineJoin = 'round';
      ctx.stroke();
    }

    const mode = _mapMode === 'auto' ? (ref ? 'delta' : 'speed') : _mapMode;
    const byGain = mode === 'delta' && ref && lap.dist;
    const colours = byGain ? _gainColours(lap) : _speedColours(lap);
    ctx.lineWidth = 3; ctx.lineCap = 'round';
    for (let i = 1; i < lap.points.length; i++) {
      const a = lap.points[i - 1], b = lap.points[i];
      if (!a.lat || !a.lon || !b.lat || !b.lon) continue;
      ctx.beginPath();
      ctx.moveTo(X(a.lon), Y(a.lat)); ctx.lineTo(X(b.lon), Y(b.lat));
      ctx.strokeStyle = colours[i];
      ctx.stroke();
    }
    // Corner numbers, outside the line (away from the map's centre).
    ctx.font = '600 10px Segoe UI, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const cx = W / 2, cy = (H + top) / 2;
    for (const c of _analysis?.corners || []) {
      const x = X(c.lon), y = Y(c.lat);
      const dx = x - cx, dy = y - cy, n = Math.hypot(dx, dy) || 1;
      const lx = x + (dx / n) * 13, ly = y + (dy / n) * 13;
      ctx.fillStyle = 'rgba(13,15,24,0.75)';
      ctx.fillRect(lx - 10, ly - 7, 20, 14);
      ctx.fillStyle = '#e8eaf6';
      ctx.fillText(`T${c.num}`, lx, ly);
    }
    ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.font = '10px Segoe UI, sans-serif';
    ctx.fillStyle = '#8892b0';
    ctx.fillText(byGain ? 'green gaining · red losing' : 'blue slow · red fast', 8, 6);
    _moveMapDots();
  }

  function _speedColours(lap) {
    const v = lap.points.map(p => p.speed || 0);
    const lo = Math.min(...v), hi = Math.max(...v), span = (hi - lo) || 1;
    return v.map(x => `hsl(${Math.round(230 - 230 * (x - lo) / span)},85%,55%)`);
  }

  /** Where time is gained (green) or lost (red) against the reference: the
   *  slope of the delta over the surrounding stretch of track. */
  function _gainColours(lap) {
    const pts = lap.points, n = pts.length, dist = lap.dist;
    const out = new Array(n).fill('#8892b0');
    const w = Math.max(2, Math.round(n / 150));
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - w), b = Math.min(n - 1, i + w);
      const dd = dist[b] - dist[a];
      if (dd <= 0.5) continue;
      const slope = (pts[b].delta_time - pts[a].delta_time) / dd;   // s per m
      const t = Math.max(-1, Math.min(1, slope / 0.004));
      out[i] = t >= 0
        ? `rgb(${Math.round(140 + 99 * t)},${Math.round(140 - 72 * t)},${Math.round(160 - 92 * t)})`
        : `rgb(${Math.round(140 - 106 * -t)},${Math.round(140 + 57 * -t)},${Math.round(160 - 66 * -t)})`;
    }
    return out;
  }

  function _wireMap() {
    const box = _container.querySelector('#an-map-box');
    _resizeObs = new ResizeObserver(() => { _drawChart(); _drawMap(); });
    _resizeObs.observe(box);
    _resizeObs.observe(_container.querySelector('#an-chart-box'));
    box.addEventListener('click', e => {
      if (e.target.tagName === 'SELECT' || !_mapGeom || _lapIdx < 0) return;
      const r = box.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      let best = -1, bd = 400;   // within 20 px
      _mapGeom.lap.points.forEach((p, i) => {
        if (!p.lat || !p.lon) return;
        const dx = _mapGeom.X(p.lon) - mx, dy = _mapGeom.Y(p.lat) - my, d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = i; }
      });
      if (best >= 0) _player?.seekSession((_laps[_lapIdx].elapsed_start || 0) + _mapGeom.lap.points[best].t);
    });
  }

  // ── Trace chart ────────────────────────────────────────────────────────────
  /** Channels to plot: key -> {label, unit, key (on the points), factor}. */
  function _chartChannels() {
    const unit = _speedUnit();
    const F = LiveData.fields(unit);
    const out = {};
    // Not traces: the lap clock, the delta (its own lane) and the G-meter
    // (two channels at once).
    const SKIP = new Set(['lap_time', 'delta_time', 'g_meter']);
    for (const [ch, m] of Object.entries(F)) {
      if (SKIP.has(ch)) continue;
      out[ch] = { label: m.label, unit: m.unit, key: m.key,
                  factor: ch === 'speed' ? (LiveData.KMH_PER_UNIT[unit] ?? 1) : 1 };
    }
    for (const c of _channels) {
      if (!out[c.key] && !c.noisy && !SKIP.has(c.key)) out[c.key] = { label: c.label || c.key, unit: c.unit || '', key: c.key, factor: 1 };
    }
    return out;
  }

  function _renderChannelChips() {
    const box = _container?.querySelector('#an-chans');
    if (!box) return;
    const chans = _chartChannels();
    _chartKeys = _chartKeys.filter(k => chans[k]);
    if (!_chartKeys.length) _chartKeys = ['speed'];
    const chips = _chartKeys.map((k, i) => `
      <span class="an-chip" style="--c:${LANE_COLOURS[i % LANE_COLOURS.length]}">${_esc(chans[k].label)}${
        _chartKeys.length > 1 ? `<span class="an-chip-x" data-k="${_esc(k)}" title="Remove">×</span>` : ''}</span>`).join('');
    // Offer only channels this session recorded (not all zero).
    const lap = _curLap();
    const has = c => !lap || lap.points.some(p => p[c.key]);
    const free = Object.entries(chans).filter(([k, c]) => !_chartKeys.includes(k) && has(c));
    const add = _chartKeys.length < MAX_LANES && free.length
      ? `<select class="an-select an-chip-add" title="Add a channel"><option value="">+ Channel</option>
          ${free.map(([k, c]) => `<option value="${_esc(k)}">${_esc(c.label)}</option>`).join('')}</select>` : '';
    box.innerHTML = chips + add;
    box.querySelectorAll('.an-chip-x').forEach(x => x.addEventListener('click', () => {
      _chartKeys = _chartKeys.filter(k => k !== x.dataset.k);
      _setPref('channels', _chartKeys);
      _renderChannelChips(); _drawChart();
    }));
    box.querySelector('.an-chip-add')?.addEventListener('change', e => {
      if (!e.target.value) return;
      _chartKeys.push(e.target.value);
      _setPref('channels', _chartKeys);
      _renderChannelChips(); _drawChart();
    });
  }

  function _curLap() {
    const d = _player?.lapCache.get(_lapIdx);
    return d && !(d instanceof Promise) ? d : null;
  }

  /** Chart geometry for the current lap, or null. */
  function _geom() {
    const box = _container?.querySelector('#an-chart-box');
    const lap = _curLap();
    if (!box || !lap || lap.points.length < 2) return null;
    const W = box.clientWidth, H = box.clientHeight;
    const hasDelta = !!lap.ref;
    const padL = 44, padR = 10, padT = 6, axisH = 16, gap = 8;
    const n = _chartKeys.length;
    const deltaH = hasDelta ? Math.max(40, Math.round(H * (n > 1 ? 0.22 : 0.3))) : 0;
    const laneH = (H - padT - axisH - deltaH - (hasDelta ? gap : 0) - gap * (n - 1)) / n;
    const xs = lap.dist || lap.points.map(p => p.t);
    const xMax = xs[xs.length - 1] || 1;
    return { box, lap, W, H, padL, padR, padT, axisH, gap, laneH, deltaH, xs, xMax,
             byDist: !!lap.dist, lanes: [],
             x: v => padL + (v / xMax) * (W - padL - padR) };
  }

  function _sizeCanvas(c, W, H) {
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
      c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
    }
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    return ctx;
  }

  function _drawChart() {
    const base = _container?.querySelector('#an-chart-base');
    if (!base) return;
    const g = _geom();
    const box = _container.querySelector('#an-chart-box');
    const ctx = _sizeCanvas(base, box.clientWidth, box.clientHeight);
    if (!g) {
      ctx.fillStyle = '#8892b0';
      ctx.font = '12px Segoe UI, sans-serif';
      ctx.fillText(_lapIdx < 0 ? 'Outside the laps.' : 'Loading lap…', 12, 22);
      _lastGeom = null;
      _drawCursor();
      return;
    }
    const chans = _chartChannels();
    ctx.font = '10px Segoe UI, sans-serif';

    const line = (vals, y, colour, width) => {
      ctx.beginPath();
      vals.forEach((v, i) => { const xx = g.x(g.xs[i]), yy = y(v); i ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy); });
      ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.stroke();
    };

    _chartKeys.forEach((key, li) => {
      const ch = chans[key] || chans.speed;
      const top = g.padT + li * (g.laneH + g.gap);
      const cur = g.lap.points.map(p => (p[ch.key] ?? 0) * ch.factor);
      const refArr = g.lap.ref?.ref?.[ch.key];
      const ref = refArr ? refArr.map(v => (v ?? 0) * ch.factor) : null;
      let lo = Math.min(...cur, ...(ref || [])), hi = Math.max(...cur, ...(ref || []));
      if (!(hi > lo)) { hi = lo + 1; }
      const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
      const y = v => top + g.laneH - ((v - lo) / (hi - lo)) * g.laneH;
      g.lanes.push({ key, ch });

      ctx.strokeStyle = '#2a2e47'; ctx.lineWidth = 1;
      ctx.fillStyle = '#8892b0'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      const ticks = g.laneH > 80 ? 4 : 2;
      for (let i = 0; i <= ticks; i++) {
        const v = lo + (hi - lo) * i / ticks, yy = Math.round(y(v)) + 0.5;
        ctx.beginPath(); ctx.moveTo(g.padL, yy); ctx.lineTo(g.W - g.padR, yy); ctx.stroke();
        // The lane's top and bottom labels sit inside it, clear of the next lane's.
        ctx.textBaseline = i === ticks ? 'top' : i === 0 ? 'bottom' : 'middle';
        ctx.fillText(Math.abs(hi - lo) < 10 ? v.toFixed(1) : Math.round(v), g.padL - 6, yy);
      }
      if (ref) line(ref, y, REF, 1.3);
      line(cur, y, LANE_COLOURS[li % LANE_COLOURS.length], 1.7);
      if (_chartKeys.length > 1) {
        ctx.textAlign = 'right'; ctx.textBaseline = 'top';
        ctx.fillStyle = LANE_COLOURS[li % LANE_COLOURS.length];
        ctx.fillText(`${ch.label}${ch.unit ? ' (' + ch.unit + ')' : ''}`, g.W - g.padR - 4, top + 1);
      }
    });

    // Distance axis.
    const plotBottom = g.H - g.axisH;
    ctx.strokeStyle = '#2a2e47'; ctx.fillStyle = '#8892b0'; ctx.lineWidth = 1;
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const step = _niceStep(g.xMax / 8);
    for (let v = 0; v <= g.xMax; v += step) {
      const xx = Math.round(g.x(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(xx, g.padT); ctx.lineTo(xx, plotBottom); ctx.stroke();
      ctx.fillText(g.byDist ? `${Math.round(v)} m` : `${v.toFixed(0)} s`, xx, plotBottom + 3);
    }
    // Corner numbers along the top.
    if (g.byDist && _analysis?.corners?.length) {
      ctx.fillStyle = 'rgba(232,234,246,0.5)'; ctx.textBaseline = 'top';
      for (const c of _analysis.corners) {
        const i = _nearestSample(g.lap, c.lat, c.lon);
        if (i >= 0) ctx.fillText(`T${c.num}`, g.x(g.xs[i]), g.padT);
      }
    }

    // Delta lane: time gained (green, below zero) or lost (red) vs the reference.
    if (g.deltaH) {
      const d = g.lap.points.map(p => p.delta_time ?? 0);
      const m = Math.max(0.1, ...d.map(Math.abs)) * 1.1;
      const top = plotBottom - g.deltaH;
      // Time lost plots up, time gained down.
      const yd = v => top + g.deltaH / 2 - (v / m) * (g.deltaH / 2);
      ctx.strokeStyle = '#2a2e47';
      ctx.beginPath(); ctx.moveTo(g.padL, Math.round(yd(0)) + 0.5); ctx.lineTo(g.W - g.padR, Math.round(yd(0)) + 0.5); ctx.stroke();
      for (const [sign, colour] of [[1, LOSS], [-1, GAIN]]) {
        ctx.beginPath();
        ctx.moveTo(g.x(g.xs[0]), yd(0));
        d.forEach((v, i) => ctx.lineTo(g.x(g.xs[i]), yd(sign * v > 0 ? v : 0)));
        ctx.lineTo(g.x(g.xs[d.length - 1]), yd(0));
        ctx.closePath();
        ctx.fillStyle = colour + '55'; ctx.fill();
      }
      ctx.beginPath();
      d.forEach((v, i) => { const xx = g.x(g.xs[i]), yy = yd(v); i ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy); });
      ctx.strokeStyle = '#e8eaf6'; ctx.lineWidth = 1; ctx.stroke();
      ctx.fillStyle = '#8892b0'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(`+${m.toFixed(2)}`, g.padL - 6, top + 6);
      ctx.fillText(`-${m.toFixed(2)}`, g.padL - 6, top + g.deltaH - 6);
      ctx.fillText('Δ s', g.padL - 6, yd(0));
    }
    _lastGeom = g;
    _drawCursor();
  }
  let _lastGeom = null;
  let _hoverX = null;

  function _niceStep(raw) {
    const p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
    const n = raw / p;
    return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * p;
  }

  /** x value (distance or time) at fractional sample index f. */
  function _xAt(g, f) {
    const i = Math.max(0, Math.min(g.xs.length - 1, Math.floor(f))), a = f - i;
    return i + 1 < g.xs.length ? g.xs[i] + (g.xs[i + 1] - g.xs[i]) * a : g.xs[i];
  }

  /** Move the cursors (trace and map) to the video's position. Moved
   *  elements, not redrawn canvases: redrawing a chart-wide canvas every
   *  frame cost a third of the frames at 2x. The readout text changes at
   *  most 10 times a second. */
  function _drawCursor() {
    const box = _container?.querySelector('#an-chart-box');
    if (!box) return;
    const cur = box.querySelector('.an-cursor'), hov = box.querySelector('.an-hover');
    const readout = _container.querySelector('#an-readout');
    const g = _lastGeom;
    if (_hoverX != null) hov.style.transform = `translateX(${_hoverX}px)`;
    hov.classList.toggle('hidden', _hoverX == null || !g);
    _moveMapDots();
    if (!g || g.lap !== _curLap() || !_frame || _frame.lapIdx !== _lapIdx) {
      cur.classList.add('hidden');
      if (readout) readout.textContent = '';
      return;
    }
    const f = _frame.idx;
    cur.style.transform = `translateX(${g.x(_xAt(g, f))}px)`;
    cur.style.top = `${g.padT}px`;
    cur.style.height = `${g.H - g.axisH - g.padT}px`;
    cur.classList.remove('hidden');
    const now = performance.now();
    if (!readout || (now - _readoutAt < 100 && _player?.isPlaying())) return;
    _readoutAt = now;
    const p = LiveData.pointAt(g.lap.points, f);
    const i = Math.floor(f), a = f - i;
    const parts = [];
    if (g.byDist) parts.push(`${Math.round(_xAt(g, f))} m`);
    for (const ln of g.lanes) {
      const v = (p[ln.ch.key] ?? 0) * ln.ch.factor;
      const arr = g.lap.ref?.ref?.[ln.ch.key];
      const rv = arr ? ((arr[i] ?? 0) + ((arr[i + 1] ?? arr[i] ?? 0) - (arr[i] ?? 0)) * a) * ln.ch.factor : null;
      const dec = Math.abs(v) < 10 ? 2 : 1;
      let t = `${ln.ch.label} ${v.toFixed(dec)}${ln.ch.unit ? ' ' + ln.ch.unit : ''}`;
      if (rv != null) t += ` (ref ${rv.toFixed(dec)})`;
      parts.push(t);
    }
    if (g.lap.ref) {
      const dt = p.delta_time ?? 0;
      parts.push(`Δ ${dt >= 0 ? '+' : ''}${dt.toFixed(3)} s`);
    } else if (_refMode !== 'none' && g.lap.refDesc) {
      parts.push(`no reference (${g.lap.refDesc})`);
    }
    readout.textContent = parts.join('  ·  ');
  }
  let _readoutAt = 0;

  /** The map's position dots: this lap now, and where the reference lap
   *  was at the same lap time (the ghost). */
  function _moveMapDots() {
    const box = _container?.querySelector('#an-map-box');
    if (!box) return;
    const [refDot, dot] = box.querySelectorAll('.an-map-dot');
    const m = _mapGeom;
    if (!m || m.lap !== _curLap() || !_frame || _frame.lapIdx !== _lapIdx) {
      dot.classList.add('hidden'); refDot.classList.add('hidden');
      return;
    }
    const p = LiveData.pointAt(m.lap.points, _frame.idx);
    if (p.lat && p.lon) {
      dot.style.transform = `translate(${m.X(p.lon)}px, ${m.Y(p.lat)}px)`;
      dot.classList.remove('hidden');
    }
    const ref = m.lap.ref;
    const n = ref?.ref_lats?.length || 0;
    if (n > 1 && ref.ref_duration > 0) {
      const f = Math.max(0, Math.min(1, _frame.lapT / ref.ref_duration)) * (n - 1);
      const j = Math.floor(f), a = f - j, j2 = Math.min(n - 1, j + 1);
      const la = ref.ref_lats[j] + (ref.ref_lats[j2] - ref.ref_lats[j]) * a;
      const lo = ref.ref_lons[j] + (ref.ref_lons[j2] - ref.ref_lons[j]) * a;
      const fix = ref.ref_lats[j] && ref.ref_lats[j2] && ref.ref_lons[j] && ref.ref_lons[j2];
      refDot.style.transform = `translate(${m.X(lo)}px, ${m.Y(la)}px)`;
      refDot.classList.toggle('hidden', !fix);
    } else {
      refDot.classList.add('hidden');
    }
  }

  function _wireChart() {
    const box = _container.querySelector('#an-chart-box');
    const sampleAt = e => {
      const g = _lastGeom;
      if (!g || g.lap !== _curLap()) return null;
      const r = box.getBoundingClientRect();
      const v = ((e.clientX - r.left - g.padL) / (g.W - g.padL - g.padR)) * g.xMax;
      let lo = 0, hi = g.xs.length - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (g.xs[mid] <= v) lo = mid; else hi = mid; }
      return { x: e.clientX - r.left, i: lo };
    };
    let dragging = false;
    const seekTo = e => {
      const s = sampleAt(e);
      if (!s || _lapIdx < 0) return;
      const t = (_laps[_lapIdx].elapsed_start || 0) + _curLap().points[s.i].t;
      _player?.seekSession(t);
    };
    box.addEventListener('pointerdown', e => { dragging = true; box.setPointerCapture(e.pointerId); seekTo(e); });
    box.addEventListener('pointermove', e => {
      if (dragging) { seekTo(e); return; }
      const s = sampleAt(e);
      _hoverX = s ? s.x : null;
      _drawCursor();
    });
    box.addEventListener('pointerup', () => { dragging = false; });
    box.addEventListener('pointerleave', () => { _hoverX = null; _drawCursor(); });
  }

  // ── Keyboard ───────────────────────────────────────────────────────────────
  function _wireKeys() {
    _keyHandler = e => {
      if (!_player || document.querySelector('.an-modal-backdrop')) return;
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      if (k === ' ')               { _player.toggle(); }
      else if (k === 'ArrowLeft')  { e.shiftKey ? _player.step(-1) : _player.seek(_player.currentTime() - 2); }
      else if (k === 'ArrowRight') { e.shiftKey ? _player.step(1)  : _player.seek(_player.currentTime() + 2); }
      else if (k === '[')          { _player.gotoLap(_player._lapForNav() - 1); }
      else if (k === ']')          { _player.gotoLap(_player._lapForNav() + 1); }
      else if (k === 'o' || k === 'O') { _player.setOverlay(!_player.overlayOn); }
      else if (k === 'r' || k === 'R') { _showRefVideo(!_refVideoOn); }
      else if (k === 'f' || k === 'F') { _player.toggleFullscreen(); }
      else if (k === 'm' || k === 'M') { _player.toggleMute(); }
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', _keyHandler);
  }

  Router.register('analysis', { mount, unmount });
})();
