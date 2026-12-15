/**
 * analysis.js — Analysis page: watch a session with its telemetry.
 *
 *  - The player (overlay_player.js) plays the whole session's video with
 *    an overlay's gauges drawn live on top, lap after lap, at 0.25–4×.
 *  - The lap table lists every lap with its gap to the best; click one to
 *    jump to it.
 *  - The trace below plots a channel over the lap's distance against the
 *    reference lap, with the time gained or lost (delta) underneath; its
 *    cursor follows the video, and clicking it seeks the video there.
 *
 * Keyboard: Space play/pause · ←/→ 2 s · Shift+←/→ one frame · [ ] lap ·
 * O gauges on/off · F full screen · M sound.
 */
(function () {
  let _container = null;
  let _player    = null;
  let _gen       = 0;          // bumps on unmount and session change: stale async work bails
  let _session   = null;       // {csv_path, video_paths, sync_offset, csv_start, ...}
  let _config    = null;
  let _laps      = [];
  let _channels  = [];         // get_available_channels
  let _meta      = {};
  let _layout    = null;       // overlay shown on the video
  let _refMode   = 'session_best';
  let _chartKey  = 'speed';
  let _lapIdx    = -1;         // lap playing
  let _frame     = null;       // last onFrame info
  let _keyHandler = null;
  let _chartObs  = null;
  let _refQueue  = Promise.resolve();   // reference requests, one at a time

  const REF_MODES = [
    ['none',                'No reference'],
    ['session_best',        'Best lap of this session'],
    ['session_best_so_far', 'Best lap so far'],
    ['personal_best',       'Personal best at this track'],
    ['day_best',            'Best lap of the day'],
  ];
  const ACC = '#00d4ff', REF = '#cc44ff', GAIN = '#22c55e', LOSS = '#ef4444';

  function _esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  const fmtLap = t => OverlayPlayer.fmtLap(t);
  const lapName = l => l.is_outlap ? 'Outlap' : l.is_inlap ? 'Inlap' : `Lap ${l.lap_num}`;
  const timed = l => !l.is_outlap && !l.is_inlap;

  function _speedUnit() {
    const u = _config?.speed_unit;
    return (u && u !== 'auto') ? u : (_meta.speed_unit || 'kmh');
  }

  // ── Mount ──────────────────────────────────────────────────────────────────
  async function mount(container) {
    _container = container;
    const myGen = ++_gen;
    container.innerHTML = `
      <div class="an-page">
        <div class="an-head">
          <select id="an-session" class="an-select" title="Session"></select>
          <label class="an-lbl">Reference
            <select id="an-ref" class="an-select">
              ${REF_MODES.map(([v, l]) => `<option value="${v}">${_esc(l)}</option>`).join('')}
            </select>
          </label>
          <label class="an-lbl">Overlay
            <select id="an-overlay" class="an-select"></select>
          </label>
          <span id="an-status" class="an-status"></span>
        </div>
        <div class="an-main">
          <div id="an-player" class="an-player"></div>
          <div class="an-side">
            <div class="an-side-title">Laps</div>
            <div id="an-laps" class="an-laps"></div>
          </div>
        </div>
        <div class="an-chart">
          <div class="an-chart-bar">
            <select id="an-channel" class="an-select" title="Channel"></select>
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
      onFrame: f => { _frame = f; _drawCursor(); },
      onLap:   k => { _lapIdx = k; _markLap(); _drawChart(); },
    });
    _wireChart();
    _wireKeys();

    try { _config = await API.getConfig(); } catch (_) { _config = {}; }
    if (_gen !== myGen) return;
    let sessions = State.get('sessions') || [];
    if (!sessions.length) {
      try { sessions = await API.scanSessions('__cache__') || []; } catch (_) { sessions = []; }
      if (_gen !== myGen) return;
    }
    _fillSessionPicker(sessions);
    _fillOverlayPicker();

    container.querySelector('#an-session').addEventListener('change', e => {
      const s = sessions.find(x => x.csv_path === e.target.value);
      if (s) _openSession(s);
    });
    container.querySelector('#an-ref').addEventListener('change', e => {
      _refMode = e.target.value;
      _player?.reloadLaps();
    });
    container.querySelector('#an-overlay').addEventListener('change', e => {
      _layout = _layoutFor(e.target.value);
      _player?.setLayout(_layout);
    });
    container.querySelector('#an-channel').addEventListener('change', e => {
      _chartKey = e.target.value;
      _drawChart();
    });

    const prev = State.get('previewSession');
    const start = (prev && sessions.find(x => x.csv_path === prev.csv_path)) || prev || sessions[0];
    if (start) _openSession({ ...start, lap_idx: prev?.lap_idx });
    else _status('No sessions yet: add your telemetry folders in Settings, then scan on the Data page.');
  }

  function unmount() {
    _gen++;
    _player?.destroy();
    _player = null;
    if (_keyHandler) document.removeEventListener('keydown', _keyHandler);
    _keyHandler = null;
    _chartObs?.disconnect();
    _chartObs = null;
    _container = null;
  }

  function _status(msg) {
    const el = _container?.querySelector('#an-status');
    if (el) el.textContent = msg || '';
  }

  function _fillSessionPicker(sessions) {
    const sel = _container.querySelector('#an-session');
    const label = s => {
      let when = '';
      try { if (s.csv_start) when = new Date(s.csv_start).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); } catch (_) {}
      const track = _config?.session_info?.[s.csv_path]?.info_track || s.track || '';
      return `${when}${track ? ' · ' + track : ''}${(s.video_paths || []).length ? '' : ' · no video'}`;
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
    _container.querySelector('#an-ref').value = _refMode;
  }

  // ── Session ────────────────────────────────────────────────────────────────
  async function _openSession(s) {
    const myGen = ++_gen;
    _session = s;
    _lapIdx = -1;
    _frame = null;
    const csv = s.csv_path;
    const sel = _container?.querySelector('#an-session');
    if (sel) sel.value = csv;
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
    _fillChannelPicker();
    _renderLapTable();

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
   *  reads every session at the track, and the lap should not wait for it. */
  async function _loadLap(csv, k, myGen) {
    const pts = await API.loadLapHistory(csv, k).catch(() => []);
    if (_gen !== myGen) return null;
    const points = pts || [];
    points.forEach(p => { p.delta_time = 0; });
    const lap = { points, lats: points.map(p => p.lat), lons: points.map(p => p.lon),
                  ref: null, refDesc: '', dist: _distance(points) };
    if (k === _lapIdx) setTimeout(_drawChart, 0);
    _loadRef(csv, k, lap, myGen);
    return lap;
  }

  async function _loadRef(csv, k, lap, myGen) {
    const mode = _refMode, lay = _layout || {};
    if (mode === 'none') return;
    // One request at a time: the first finds the reference lap (slow for a
    // personal best) and the backend remembers it for the rest; in parallel
    // every lap would search the whole library at once.
    const ask = () => (_gen === myGen && mode === _refMode)
      ? API.getReferencePreview(csv, k, mode, lay.ref_lap_csv_path, lay.ref_lap_num).catch(() => null)
      : null;
    const job = _refQueue.then(ask);
    _refQueue = job.catch(() => null);
    const ref = await job;
    if (_gen !== myGen || mode !== _refMode) return;
    lap.ref = ref?.ok ? ref : null;
    lap.refDesc = ref?.desc || '';
    lap.points.forEach((p, i) => { p.delta_time = lap.ref?.delta?.[i] ?? 0; });
    if (_player?.lapCache.get(k) === lap) {
      _player._draw();
      if (k === _lapIdx) _drawChart();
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

  // ── Lap table ──────────────────────────────────────────────────────────────
  function _renderLapTable() {
    const box = _container?.querySelector('#an-laps');
    if (!box) return;
    const best = Math.min(...(_laps.filter(l => timed(l) && l.duration).map(l => l.duration)), Infinity);
    box.innerHTML = _laps.length ? _laps.map((l, k) => {
      const gap = (timed(l) && l.duration && isFinite(best))
        ? (l.duration - best < 0.0005 ? 'best' : `+${(l.duration - best).toFixed(3)}`) : '';
      return `<div class="an-lap ${l.is_best ? 'best' : ''} ${timed(l) ? '' : 'inout'}" data-k="${k}">
          <span class="an-lap-name">${_esc(lapName(l))}</span>
          <span class="an-lap-time">${fmtLap(l.duration)}</span>
          <span class="an-lap-gap">${gap}</span>
        </div>`;
    }).join('') : '<div class="an-empty">No laps in this session.</div>';
    box.querySelectorAll('.an-lap').forEach(row => {
      row.addEventListener('click', () => _player?.gotoLap(parseInt(row.dataset.k)));
    });
    _markLap();
  }

  function _markLap() {
    _container?.querySelectorAll('.an-lap').forEach(row => {
      const on = parseInt(row.dataset.k) === _lapIdx;
      row.classList.toggle('cur', on);
      if (on) row.scrollIntoView({ block: 'nearest' });
    });
  }

  // ── Trace chart ────────────────────────────────────────────────────────────
  /** Channels to plot: key -> {label, unit, key (on the points), factor}. */
  function _chartChannels() {
    const unit = _speedUnit();
    const F = LiveData.fields(unit);
    const out = {};
    for (const [ch, m] of Object.entries(F)) {
      if (ch === 'lap_time' || ch === 'delta_time') continue;
      out[ch] = { label: m.label, unit: m.unit, key: m.key,
                  factor: ch === 'speed' ? (LiveData.KMH_PER_UNIT[unit] ?? 1) : 1 };
    }
    for (const c of _channels) {
      if (!out[c.key] && !c.noisy) out[c.key] = { label: c.label || c.key, unit: c.unit || '', key: c.key, factor: 1 };
    }
    return out;
  }

  function _fillChannelPicker() {
    const sel = _container?.querySelector('#an-channel');
    if (!sel) return;
    const chans = _chartChannels();
    if (!chans[_chartKey]) _chartKey = 'speed';
    sel.innerHTML = Object.entries(chans).map(([k, c]) =>
      `<option value="${_esc(k)}" ${k === _chartKey ? 'selected' : ''}>${_esc(c.label)}</option>`).join('');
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
    const padL = 44, padR = 10, padT = 8;
    const laneGap = 10;
    const deltaH = hasDelta ? Math.round(H * 0.3) : 0;
    const mainH = H - padT - 18 - deltaH - (hasDelta ? laneGap : 0);
    const xs = lap.dist || lap.points.map(p => p.t);
    const xMax = xs[xs.length - 1] || 1;
    return { box, lap, W, H, padL, padR, padT, mainH, deltaH, laneGap, xs, xMax,
             byDist: !!lap.dist,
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
      _drawCursor();
      return;
    }
    const ch = _chartChannels()[_chartKey] || _chartChannels().speed;
    const cur = g.lap.points.map(p => (p[ch.key] ?? 0) * ch.factor);
    const refArr = g.lap.ref?.ref?.[ch.key];
    const ref = refArr ? refArr.map(v => (v ?? 0) * ch.factor) : null;
    let lo = Math.min(...cur, ...(ref || [])), hi = Math.max(...cur, ...(ref || []));
    if (!(hi > lo)) { hi = lo + 1; }
    const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const y = v => g.padT + g.mainH - ((v - lo) / (hi - lo)) * g.mainH;
    g.yMain = y; g.lo = lo; g.hi = hi;

    // Grid and axis labels.
    ctx.strokeStyle = '#2a2e47'; ctx.lineWidth = 1;
    ctx.fillStyle = '#8892b0'; ctx.font = '10px Segoe UI, sans-serif';
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const v = lo + (hi - lo) * i / 4, yy = Math.round(y(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(g.padL, yy); ctx.lineTo(g.W - g.padR, yy); ctx.stroke();
      ctx.fillText(Math.abs(hi - lo) < 10 ? v.toFixed(1) : Math.round(v), g.padL - 6, yy);
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const step = _niceStep(g.xMax / 8);
    for (let v = 0; v <= g.xMax; v += step) {
      const xx = Math.round(g.x(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(xx, g.padT); ctx.lineTo(xx, g.padT + g.mainH); ctx.stroke();
      ctx.fillText(g.byDist ? `${Math.round(v)} m` : `${v.toFixed(0)} s`, xx, g.H - 14);
    }

    const line = (vals, colour, width) => {
      ctx.beginPath();
      vals.forEach((v, i) => { const xx = g.x(g.xs[i]), yy = y(v); i ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy); });
      ctx.strokeStyle = colour; ctx.lineWidth = width; ctx.stroke();
    };
    if (ref) line(ref, REF, 1.4);
    line(cur, ACC, 1.8);

    // Delta lane: time gained (green, below zero) or lost (red) vs the reference.
    if (g.deltaH) {
      const d = g.lap.points.map(p => p.delta_time ?? 0);
      const m = Math.max(0.1, ...d.map(Math.abs)) * 1.1;
      const top = g.padT + g.mainH + g.laneGap;
      // Time lost plots up, time gained down.
      const yd = v => top + g.deltaH / 2 - (v / m) * (g.deltaH / 2);
      g.yDelta = yd; g.deltaMax = m;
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

  /** Move the cursor to the video's position. A moved element, not a
   *  redrawn canvas: redrawing a chart-wide canvas every frame cost a third
   *  of the frames at 2x. The readout text changes at most 10 times a second. */
  function _drawCursor() {
    const box = _container?.querySelector('#an-chart-box');
    if (!box) return;
    const cur = box.querySelector('.an-cursor'), hov = box.querySelector('.an-hover');
    const readout = _container.querySelector('#an-readout');
    const g = _lastGeom;
    if (_hoverX != null) hov.style.transform = `translateX(${_hoverX}px)`;
    hov.classList.toggle('hidden', _hoverX == null || !g);
    if (!g || g.lap !== _curLap() || !_frame || _frame.lapIdx !== _lapIdx) {
      cur.classList.add('hidden');
      if (readout) readout.textContent = '';
      return;
    }
    const f = _frame.idx;
    cur.style.transform = `translateX(${g.x(_xAt(g, f))}px)`;
    cur.style.top = `${g.padT}px`;
    cur.style.height = `${g.H - 18 - g.padT}px`;
    cur.classList.remove('hidden');
    const now = performance.now();
    if (!readout || (now - _readoutAt < 100 && _player?.isPlaying())) return;
    _readoutAt = now;
    const ch = _chartChannels()[_chartKey] || _chartChannels().speed;
    const p = LiveData.pointAt(g.lap.points, f);
    const v = (p[ch.key] ?? 0) * ch.factor;
    const arr = g.lap.ref?.ref?.[ch.key];
    const i = Math.floor(f), a = f - i;
    const rv = arr ? ((arr[i] ?? 0) + ((arr[i + 1] ?? arr[i] ?? 0) - (arr[i] ?? 0)) * a) * ch.factor : null;
    const dec = Math.abs(v) < 10 ? 2 : 1;
    const where = g.byDist ? `${Math.round(_xAt(g, f))} m` : '';
    let txt = `${where}  ${ch.label} ${v.toFixed(dec)} ${ch.unit}`;
    if (rv != null) txt += `  ·  ref ${rv.toFixed(dec)}`;
    if (g.lap.ref) {
      const dt = p.delta_time ?? 0;
      txt += `  ·  Δ ${dt >= 0 ? '+' : ''}${dt.toFixed(3)} s`;
    } else if (_refMode !== 'none' && g.lap.refDesc) {
      txt += `  ·  no reference (${g.lap.refDesc})`;
    }
    readout.textContent = txt;
  }
  let _readoutAt = 0;

  function _wireChart() {
    const box = _container.querySelector('#an-chart-box');
    _chartObs = new ResizeObserver(() => _drawChart());
    _chartObs.observe(box);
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
      if (!_player) return;
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
      const k = e.key;
      if (k === ' ')               { _player.toggle(); }
      else if (k === 'ArrowLeft')  { e.shiftKey ? _player.step(-1) : _player.seek(_player.currentTime() - 2); }
      else if (k === 'ArrowRight') { e.shiftKey ? _player.step(1)  : _player.seek(_player.currentTime() + 2); }
      else if (k === '[')          { _player.gotoLap(_player._lapForNav() - 1); }
      else if (k === ']')          { _player.gotoLap(_player._lapForNav() + 1); }
      else if (k === 'o' || k === 'O') { _player.setOverlay(!_player.overlayOn); }
      else if (k === 'f' || k === 'F') { _player.toggleFullscreen(); }
      else if (k === 'm' || k === 'M') { _player.toggleMute(); }
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', _keyHandler);
  }

  Router.register('analysis', { mount, unmount });
})();
