/**
 * data.js — Data Selection page.
 *
 * Layout: sessions list (left, scrollable) | detail + sync panel (right, fixed 340px)
 *
 * Flow:
 *  1. Mount: load cache immediately, auto-trigger background scan
 *  2. Sessions grouped by actual date (YYYY-MM-DD), newest-first
 *  3. Click session → right panel shows info, lap chips, video sync
 *  4. Lap chips → staged, then "Add to Export" queues them in State
 *  5. Align video: <video> element + scrub slider + mark button → saves offset
 */
(function () {

  // ── Persistent module state ───────────────────────────────────────────────────
  let _sessions   = [];   // flat list, sorted newest-first
  let _meta       = {};   // csv_path → {track, laps, best}
  let _lapDetails = {};   // csv_path → [{lap_idx, duration, is_best}]
  let _selCsv     = null; // currently selected session csv_path
  let _config     = null;
  let _scanning     = false;
  let _autoSyncing  = false;
  let _channelSyncing = false;
  let _lastSyncChannel = {};   // csv_path -> channel name the last successful auto-sync matched on (RPM/G-Force/Speed/Altitude)

  let _channelLists = {};          // csv_path -> [{key,label,unit,noisy}, ...]
  let _channelListsLoading = new Set();
  let _showAllChannels = false;    // "show noisy channels" toggle, shared across cards

  let _statusMsg   = '';
  let _container   = null;
  let _metaQueue   = [];   // sessions waiting for meta fetch
  let _metaBusy    = false;
  let _videoPort   = 0;    // localhost port of the Python video file server
  let _unlistenFns = [];   // push-event unlisten callbacks

  // Best per day: csv_path → true if this session has the day's best lap
  let _dayBest = {};

  // ── Utilities ─────────────────────────────────────────────────────────────────

  function fmtTime(secs) {
    if (secs == null || secs < 0 || isNaN(secs)) return '—';
    const m = Math.floor(secs / 60);
    const s = (secs % 60).toFixed(3).padStart(6, '0');
    return `${m}:${s}`;
  }

  function fmtDateTime(iso) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString(undefined,
        { year:'numeric', month:'2-digit', day:'2-digit',
          hour:'2-digit', minute:'2-digit' });
    } catch { return iso; }
  }

  function dateKey(iso) {
    if (!iso) return 'Unknown';
    try { return new Date(iso).toISOString().slice(0, 10); }
    catch { return 'Unknown'; }
  }

  function esc(s) {
    return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;')
      .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  function baseName(p) {
    return (p||'').replace(/\\/g,'/').split('/').pop() || p;
  }

  // localStorage holds one cosmetic preference (the split ratio), so it is a
  // convenience and never a requirement.  It is not always reachable: WKWebView
  // refuses it outright on some origins and jsdom leaves it undefined, and a
  // bare reference throws hard enough to abort mount().  Degrade to the default.
  function storageGet(key) {
    try { return globalThis.localStorage?.getItem(key) ?? null; }
    catch { return null; }
  }

  function storageSet(key, value) {
    try { globalThis.localStorage?.setItem(key, value); }
    catch { /* preference simply does not persist */ }
  }

  function videoUrl(winPath) {
    // Pass path as a query param so browser slash-normalization never mangles UNC paths
    if (_videoPort) return `http://127.0.0.1:${_videoPort}/?f=${encodeURIComponent(winPath)}`;
    return 'file:///' + winPath.replace(/\\/g, '/');
  }

  // ── Compute day-best ──────────────────────────────────────────────────────────

  function recomputeDayBest() {
    _dayBest = {};
    const byDay = {};
    for (const s of _sessions) {
      const d = dateKey(s.csv_start);
      if (!byDay[d]) byDay[d] = [];
      const m = _meta[s.csv_path];
      if (m && m.best_secs != null) byDay[d].push({ csv: s.csv_path, best: m.best_secs });
    }
    for (const entries of Object.values(byDay)) {
      if (!entries.length) continue;
      entries.sort((a, b) => a.best - b.best);
      _dayBest[entries[0].csv] = true;
    }
  }

  // ── Session grouping ──────────────────────────────────────────────────────────

  function sortedGroups() {
    const sorted = [..._sessions].sort((a, b) => {
      const ta = a.csv_start ? new Date(a.csv_start).getTime() : 0;
      const tb = b.csv_start ? new Date(b.csv_start).getTime() : 0;
      return tb - ta;
    });
    const groups = [];
    let lastDay = null;
    for (const s of sorted) {
      const day = dateKey(s.csv_start);
      if (day !== lastDay) { groups.push({ day, sessions: [] }); lastDay = day; }
      groups[groups.length - 1].sessions.push(s);
    }
    return groups;
  }

  // ── Left panel: session list ──────────────────────────────────────────────────

  function renderLeft() {
    const pane = _container?.querySelector('#data-left');
    if (!pane) return;

    if (_sessions.length === 0) {
      pane.innerHTML = `<div class="dl-empty">No sessions — configure folders in Settings and click Scan.</div>`;
      return;
    }

    const groups = sortedGroups();
    pane.innerHTML = groups.map(g => `
      <div class="dl-day-hdr">
        <span>${esc(g.day)}</span>
        ${dayLinkButton(g.day)}
      </div>
      ${g.sessions.map(s => sessionRow(s)).join('')}
    `).join('');

    pane.querySelectorAll('.dl-row').forEach(row => {
      row.addEventListener('click', () => selectSession(row.dataset.csv));
    });
    pane.querySelectorAll('.dl-link-cam-btn').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        onDayLinkClick(btn.dataset.day, btn);
      });
    });
  }

  // ── Camera-folder day linking (action cams with a wrong clock) ─────────────────

  function linkedFolderForDay(day) {
    return (_config?.linked_camera_folders || []).find(e => e.day === day) || null;
  }

  function fmtOffset(secs) {
    const sign = secs < 0 ? '−' : '+';
    let s = Math.abs(Math.round(secs));
    const days = Math.floor(s / 86400); s -= days * 86400;
    const hrs  = Math.floor(s / 3600);  s -= hrs * 3600;
    const mins = Math.floor(s / 60);
    const parts = [];
    if (days) parts.push(`${days}d`);
    if (days || hrs) parts.push(`${hrs}h`);
    parts.push(`${mins}m`);
    return `${sign}${parts.join(' ')}`;
  }

  function dayLinkButton(day) {
    const linked = linkedFolderForDay(day);
    const title = linked
      ? `Linked: ${baseName(linked.folder)} (clock offset ${fmtOffset(linked.offset_seconds)}) — click to relink or unlink`
      : 'Link a video folder to this day (for action cams with a wrong clock)';
    return `<button class="dl-link-cam-btn${linked ? ' linked' : ''}" data-day="${esc(day)}" title="${esc(title)}">📷</button>`;
  }

  function onDayLinkClick(day, btn) {
    const existingMenu = btn.parentElement.querySelector('.dl-link-menu');
    if (existingMenu) { existingMenu.remove(); return; }

    const linked = linkedFolderForDay(day);
    if (!linked) {
      promptAndLink(day);
      return;
    }

    const menu = document.createElement('div');
    menu.className = 'dl-link-menu';
    menu.innerHTML = `
      <button class="dl-link-menu-item" data-act="relink">Relink…</button>
      <button class="dl-link-menu-item" data-act="unlink">Unlink</button>
    `;
    btn.parentElement.appendChild(menu);
    menu.querySelector('[data-act="relink"]').addEventListener('click', () => {
      menu.remove();
      promptAndLink(day);
    });
    menu.querySelector('[data-act="unlink"]').addEventListener('click', async () => {
      menu.remove();
      await API.unlinkCameraFolder(day, linked.folder).catch(() => {});
      _config.linked_camera_folders = (_config.linked_camera_folders || [])
        .filter(e => !(e.day === day && e.folder === linked.folder));
      renderLeft();
      setStatus('Camera folder unlinked.');
      doScan(true);
    });
  }

  async function promptAndLink(day) {
    const folder = await API.openFolderDialog(_config?.video_path || '').catch(() => null);
    if (!folder) return;

    const daySessions = _sessions
      .filter(s => dateKey(s.csv_start) === day)
      .map(s => ({ csv_path: s.csv_path, csv_start: s.csv_start }));
    if (!daySessions.length) {
      setStatus('No telemetry sessions found for that day.');
      return;
    }

    setStatus('Linking camera folder…');
    try {
      const r = await API.linkCameraFolder(day, folder, daySessions);
      if (!_config.linked_camera_folders) _config.linked_camera_folders = [];
      _config.linked_camera_folders = _config.linked_camera_folders
        .filter(e => !(e.day === day && e.folder === folder));
      _config.linked_camera_folders.push({ day, folder, offset_seconds: r.offset_seconds, source: 'auto' });
      renderLeft();
      setStatus(`Camera folder linked — ${r.matched_count} of ${r.total_groups} clip group(s) matched `
               + `(clock offset ${fmtOffset(r.offset_seconds)}). Re-scanning…`);
      await doScan(true);
    } catch (e) {
      setStatus('Linking failed: ' + e);
    }
  }

  function sessionRow(s) {
    const m       = _meta[s.csv_path] || {};
    const isSel   = s.csv_path === _selCsv;
    const isDayB  = _dayBest[s.csv_path];
    const time    = s.csv_start ? new Date(s.csv_start)
                      .toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'}) : '—';
    const trackOverride = _config?.session_info?.[s.csv_path]?.info_track;
    const track   = trackOverride || m.track || baseName(s.csv_path);
    const lapStr  = m.laps  || '—';
    const bestStr = m.best  || (m.best_secs != null ? fmtTime(m.best_secs) : '—');
    const syncLabel = s.needs_conversion           ? '↻ conv'
                    : (!s.matched)                  ? 'no vid'
                    : s.sync_offset != null && s.sync_review ? '⚠ check'
                    : s.sync_offset != null && s.sync_source === 'auto' ? '~ auto'
                    : s.sync_source === 'camera'   ? '✓ camera'
                    : s.sync_offset != null         ? '✓ user'
                    : '≈ unset';
    const iconCls   = s.needs_conversion           ? 'di-pending'
                    : (!s.matched)                  ? 'di-novid'
                    : s.sync_offset != null && s.sync_review ? 'di-unsync'
                    : s.sync_offset != null && s.sync_source === 'auto' ? 'di-auto'
                    : s.sync_offset != null         ? 'di-user'
                    : 'di-unsync';
    const secondaryPath = _config?.secondary_source?.[s.csv_path];
    const secondaryBadge = secondaryPath
      ? `<span class="dl-secondary-badge" title="Secondary telemetry: ${esc(secondaryPath)}">+${esc(baseName(secondaryPath))}</span>`
      : '';

    return `<div class="dl-row${isSel?' sel':''}${isDayB?' day-best':''}" data-csv="${esc(s.csv_path)}">
      <span class="dl-sync ${iconCls}">${syncLabel}</span>
      <span class="dl-time">${esc(time)}</span>
      <span class="dl-track" title="${esc(s.csv_path)}">${esc(track)}${secondaryBadge}</span>
      <span class="dl-source">${esc(s.source||'RaceBox')}</span>
      <span class="dl-num">${esc(lapStr)}</span>
      <span class="dl-num">${esc(bestStr)}</span>
    </div>`;
  }

  function selectSession(csvPath) {
    _selCsv = csvPath;
    _container?.querySelectorAll('.dl-row').forEach(r => {
      r.classList.toggle('sel', r.dataset.csv === csvPath);
    });
    renderRight();

    const s = _sessions.find(x => x.csv_path === csvPath);
    if (!s) return;

    // Always keep previewSession in sync with the selected session
    // so navigating to Overlay via the sidebar also works
    State.set('previewSession', {
      csv_path:    s.csv_path,
      lap_idx:     0,
      video_paths: s.video_paths || [],
      sync_offset: s.sync_offset ?? 0,
      source:      s.source || 'RaceBox',
      csv_start:   s.csv_start  || null,
    });

    if (!_lapDetails[csvPath]) loadLaps(s);
  }

  // ── Right panel: session detail + sync ────────────────────────────────────────

  function renderRight() {
    const pane = _container?.querySelector('#data-right');
    if (!pane) return;

    const s = _sessions.find(x => x.csv_path === _selCsv);
    if (!s) {
      pane.innerHTML = `<div class="dr-empty">Select a session to see details and align video.</div>`;
      return;
    }

    const m   = _meta[s.csv_path] || {};
    const off = s.sync_offset;

    // Session info
    const vidPaths    = s.video_paths || [];
    const hasVid      = s.matched && vidPaths.length > 0;
    const trackOverride  = _config?.session_info?.[s.csv_path]?.info_track;
    const effectiveTrack = trackOverride || m.track || '';

    pane.innerHTML = `
<!-- Info card -->
<div class="dr-card">
  <div class="dr-card-title">SESSION INFO</div>
  <div class="dr-rows">
    <div class="dr-row"><span class="dr-lbl">Source</span><span class="dr-val">${esc(s.source||'RaceBox')}</span></div>
    <div class="dr-row">
      <span class="dr-lbl">Track</span>
      <span class="dr-val dr-track-val" id="dr-track-display">
        ${esc(effectiveTrack||'—')}
        <button class="btn-inline-edit" id="dr-track-edit-btn" title="Edit track name" style="margin-left:4px;opacity:0.6;font-size:9px;cursor:pointer;border:none;background:none;color:var(--acc2);padding:0 2px">✎</button>
      </span>
    </div>
    <div class="dr-row"><span class="dr-lbl">Date</span><span class="dr-val">${esc(fmtDateTime(s.csv_start))}</span></div>
    <div class="dr-row"><span class="dr-lbl">Laps</span><span class="dr-val">${esc(m.laps||'—')}</span></div>
    <div class="dr-row"><span class="dr-lbl">Best</span><span class="dr-val" style="color:var(--ok)">${esc(m.best||'—')}</span></div>
    <div class="dr-row"><span class="dr-lbl">Video</span><span class="dr-val ${hasVid?'':'dr-warn'}">${hasVid ? `✓ ${vidPaths.length} clip(s)` : '✗ No match'}</span></div>
    <div class="dr-row"><span class="dr-lbl">Offset</span><span class="dr-val ${off!=null?'':'dr-warn'}" id="dr-off-display">${
      off!=null
        ? (s.sync_source === 'auto'
            ? `${off.toFixed(3)}s ~ auto`
            : `${off.toFixed(3)}s ✓`)
        : 'not set'
    }</span></div>
  </div>
  <div class="dr-actions">
    <label class="dr-mode-label">Mode:
      <select class="input-field dr-mode-sel" id="dr-bike-sel">
        <option value="car">Car</option>
        <option value="bike"${(s.is_bike?' selected':'')}>Bike</option>
      </select>
    </label>
  </div>
</div>

<!-- Primary actions: visible up top, no scrolling needed -->
<div style="display:flex; gap:6px; flex-shrink:0;">
  <button class="btn btn-accent" id="dr-goto-analysis"
          title="Play the session with its gauges and telemetry traces"
          style="flex:1; padding:9px; font-size:11px; font-weight:600; border-radius:var(--radius);">
    ▶ Watch
  </button>
  <button class="btn btn-secondary" id="dr-goto-overlay"
          style="flex:1; padding:9px; font-size:11px; font-weight:600; border-radius:var(--radius);">
    Open in Overlay →
  </button>
  <button class="btn btn-secondary" id="dr-queue-export"
          title="Queue this session's best lap for export without opening the overlay editor"
          style="flex-shrink:0; padding:9px 12px; font-size:11px; font-weight:600; border-radius:var(--radius); white-space:nowrap;">
    + Queue for Export
  </button>
</div>

<!-- AIM conversion -->
${s.needs_conversion ? `
<div class="dr-card" id="dr-conv-card">
  <div class="dr-card-title">AIM XRK CONVERSION</div>
  <div class="dr-hint">This session must be converted from XRK format before it can be used.</div>
  <div class="dr-actions" style="margin-top:8px">
    <button class="btn btn-secondary btn-sm" id="dr-conv-btn">Convert to CSV</button>
    <span id="dr-conv-msg" class="status-msg"></span>
  </div>
</div>` : ''}

<!-- Video align -->
${hasVid ? renderAlignCard(s, vidPaths, off) : `
<div class="dr-card">
  <div class="dr-card-title">VIDEO</div>
  <div class="dr-hint" style="color:var(--warn)">No matching video found.</div>
  <div class="dr-actions" style="margin-top:8px">
    <button class="btn btn-secondary btn-sm" id="dr-assign-vid-btn">Browse for video…</button>
    ${off != null ? `<button class="btn btn-secondary btn-sm" id="sv-unset"
        title="Forget the offset still stored for this session">Unset offset</button>` : ''}
    <span id="dr-assign-vid-msg" class="status-msg"></span>
  </div>
</div>`}

<!-- Second camera -->
${renderSecondCameraCard(s)}

<!-- Start/finish and sector lines -->
${renderLinesCard(s)}

<!-- Secondary telemetry -->
${renderSecondaryCard(s)}
`;

    wirePropPanel(s, pane);
    wireLinesCard(s, pane);
    wireSecondCameraCard(s, pane);
  }

  // ── Second camera ───────────────────────────────────────────────────────────
  // Another camera's recording of this session, for Video gauges. Synced by
  // audio (both cameras hear the same engine); camera clocks are not trusted.
  function renderSecondCameraCard(s) {
    const cam = _config?.second_camera?.[s.csv_path];
    const others = s.other_videos || [];
    if (!cam && !others.length && !s.matched) return '';
    const opts = others.map((paths, i) =>
      `<option value="${i}">${esc(baseName(paths[0]))}${paths.length > 1 ? ` (+${paths.length - 1})` : ''}</option>`).join('');
    const status = !cam ? (others.length
        ? `${others.length} other camera recording(s) found around this session.`
        : 'Show another camera’s recording of this session in a Video gauge.')
      : cam.offset == null ? 'Syncing by audio…'
      : `Synced: starts at ${cam.offset.toFixed(2)} s of the main video${cam.source === 'user' ? ' (set by hand)' : ' (by audio)'}.`;
    return `
<div class="dr-card" id="dr-cam2-card">
  <div class="dr-card-title">SECOND CAMERA</div>
  <div class="dr-hint" id="dr-cam2-status">${esc(status)}</div>
  ${cam ? `<div class="dr-hint">${esc(cam.paths.map(baseName).join(', '))}</div>` : ''}
  <div class="dr-actions" style="margin-top:6px;flex-wrap:wrap">
    ${others.length ? `<select class="input-field" id="dr-cam2-sel" style="max-width:180px">${opts}</select>
      <button class="btn btn-secondary btn-sm" id="dr-cam2-use">Use</button>` : ''}
    <button class="btn btn-secondary btn-sm" id="dr-cam2-browse">Browse…</button>
    ${cam ? `<input type="number" class="input-field input-narrow" id="dr-cam2-off" step="0.01"
               value="${cam.offset != null ? cam.offset.toFixed(2) : ''}" title="Main video time (s) at which the second recording starts">
      <button class="btn btn-secondary btn-sm" id="dr-cam2-set">Set</button>
      <button class="btn btn-secondary btn-sm" id="dr-cam2-remove">Remove</button>` : ''}
  </div>
</div>`;
  }

  function wireSecondCameraCard(s, pane) {
    const use = async paths => {
      const cam = await API.setSecondCamera(s.csv_path, paths);
      _config = { ..._config, second_camera: { ...(_config?.second_camera || {}), [s.csv_path]: cam } };
      if (!paths.length) delete _config.second_camera[s.csv_path];
      renderRight();
    };
    pane.querySelector('#dr-cam2-use')?.addEventListener('click', () => {
      const i = parseInt(pane.querySelector('#dr-cam2-sel')?.value || '0', 10);
      use((s.other_videos || [])[i] || []);
    });
    pane.querySelector('#dr-cam2-browse')?.addEventListener('click', async () => {
      const p = await API.openFileDialog(
        ['Video Files (*.mp4;*.mov;*.m4v;*.avi;*.mkv;*.mts;*.m2ts;*.webm)'],
        (s.video_paths || [])[0] || '');
      if (p) use([p]);
    });
    pane.querySelector('#dr-cam2-remove')?.addEventListener('click', () => use([]));
    pane.querySelector('#dr-cam2-set')?.addEventListener('click', async () => {
      const v = parseFloat(pane.querySelector('#dr-cam2-off')?.value);
      if (!Number.isFinite(v)) return;
      await API.setSecondCameraOffset(s.csv_path, v);
      const cam = _config.second_camera[s.csv_path];
      Object.assign(cam, { offset: v, source: 'user' });
      renderRight();
    });
  }

  // ── Start/finish and sector lines ──────────────────────────────────────────
  // Laps are timed where the track crosses the start/finish line. The logger's
  // own laps are used (timed between samples) unless the user places a line;
  // sources without laps (GPX, .uni) get an automatic one. Sector lines drive
  // the Splits and Sector Bar gauges. Lines are stored by place, so they apply
  // to every session on that circuit.
  let _linesMode = null;   // 'finish' | 'sector' while waiting for a map click

  function renderLinesCard(s) {
    return `
<div class="dr-card" id="dr-lines-card">
  <div class="dr-card-title">LAPS &amp; SECTORS</div>
  <div class="dr-hint" id="dr-lines-status">Loading track…</div>
  <canvas id="dr-lines-map" style="width:100%;height:170px;display:block;margin-top:6px;
          border-radius:4px;background:rgba(0,0,0,0.25)"></canvas>
  <div class="dr-actions" style="margin-top:6px;flex-wrap:wrap">
    <button class="btn btn-secondary btn-sm" id="dr-lines-finish" title="Click, then click the map where laps should start">Move finish line</button>
    <button class="btn btn-secondary btn-sm" id="dr-lines-sector" title="Click, then click the map where a sector should end">Add sector line</button>
    <button class="btn btn-secondary btn-sm" id="dr-lines-clear">Clear sectors</button>
    <button class="btn btn-secondary btn-sm" id="dr-lines-reset" title="Forget your lines for this circuit">Automatic</button>
  </div>
</div>`;
  }

  function wireLinesCard(s, pane) {
    const canvas = pane.querySelector('#dr-lines-map');
    const status = pane.querySelector('#dr-lines-status');
    if (!canvas) return;
    let data = null, proj = null;

    function setStatus(msg) { if (status) status.textContent = msg; }

    function describe() {
      if (!data?.finish) return 'No lap line: this track is not driven round a circuit.';
      const where = data.user ? 'your start/finish line' : 'the logger’s lap line (or an automatic one)';
      const secs = data.sectors.length
        ? `, ${data.sectors.length + 1} sectors at your lines`
        : ', sectors split by distance';
      return `Laps are timed at ${where}${secs}.`;
    }

    function draw() {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth || 300, h = canvas.clientHeight || 170;
      canvas.width = w * dpr; canvas.height = h * dpr;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const lats = data?.outline?.lats || [], lons = data?.outline?.lons || [];
      if (lats.length < 2) { proj = null; return; }
      const k = Math.cos(lats[0] * Math.PI / 180);
      const xs = lons.map(v => v * k), ys = lats;
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      const pad = 12, sc = Math.min((w - 2 * pad) / ((maxX - minX) || 1e-9), (h - 2 * pad) / ((maxY - minY) || 1e-9));
      const ox = (w - (maxX - minX) * sc) / 2, oy = (h - (maxY - minY) * sc) / 2;
      proj = {
        to:   (la, lo) => [ox + (lo * k - minX) * sc, h - (oy + (la - minY) * sc)],
        from: (px, py) => [minY + (h - py - oy) / sc, (minX + (px - ox) / sc) / k],
      };
      ctx.strokeStyle = 'rgba(200,210,230,0.7)'; ctx.lineWidth = 2;
      ctx.beginPath();
      lats.forEach((la, i) => { const [x, y] = proj.to(la, lons[i]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.stroke();
      const line = (d, colour, label) => {
        const [x, y] = proj.to(d.lat, d.lon);
        const hd = d.heading_deg * Math.PI / 180;
        const ax = Math.cos(hd), ay = Math.sin(hd);      // across the track, on screen
        ctx.strokeStyle = colour; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(x - ax * 10, y - ay * 10); ctx.lineTo(x + ax * 10, y + ay * 10); ctx.stroke();
        if (label) { ctx.fillStyle = colour; ctx.font = '10px sans-serif'; ctx.fillText(label, x + 12, y - 4); }
      };
      data.sectors.forEach((d, i) => line(d, '#64b5f6', `S${i + 1}`));
      if (data.finish) line(data.finish, '#4caf50', 'Start/Finish');
    }

    async function refresh(promise) {
      try {
        data = await promise;
      } catch (e) {
        setStatus('Could not read the track: ' + e);
        return;
      }
      if (_selCsv !== s.csv_path) return;
      setStatus(describe());
      draw();
    }

    function arm(mode, label) {
      _linesMode = mode;
      canvas.style.cursor = 'crosshair';
      setStatus(label);
    }
    pane.querySelector('#dr-lines-finish')?.addEventListener('click', () =>
      arm('finish', 'Click the map where laps should start.'));
    pane.querySelector('#dr-lines-sector')?.addEventListener('click', () =>
      arm('sector', 'Click the map where the sector should end.'));

    async function apply(kind, lat, lon) {
      _linesMode = null;
      canvas.style.cursor = '';
      setStatus('Re-timing laps…');
      await refresh(API.setTrackLine(s.csv_path, kind, lat, lon));
      delete _lapDetails[s.csv_path];   // laps changed: fetch them again
      loadLaps(s);
    }
    pane.querySelector('#dr-lines-clear')?.addEventListener('click', () => apply('clear_sectors'));
    pane.querySelector('#dr-lines-reset')?.addEventListener('click', () => apply('reset'));
    canvas.addEventListener('click', e => {
      if (!_linesMode || !proj) return;
      const r = canvas.getBoundingClientRect();
      const [lat, lon] = proj.from(e.clientX - r.left, e.clientY - r.top);
      apply(_linesMode, lat, lon);
    });

    refresh(API.getTrackLines(s.csv_path));
  }

  function renderSecondaryCard(s) {
    const secondaryPath = _config?.secondary_source?.[s.csv_path] || '';
    const secOffset      = _config?.secondary_offsets?.[s.csv_path];
    const secSource       = _config?.secondary_offset_sources?.[s.csv_path];
    const secFailed = (_config?.secondary_sync_failed || []).includes(s.csv_path);
    const isSyncing = _channelSyncing && secOffset == null && !secFailed;

    if (!secondaryPath) {
      return `
<div class="dr-card">
  <div class="dr-card-title">SECONDARY TELEMETRY</div>
  <div class="dr-hint">Combine a second telemetry file (e.g. a MoTeC engine log alongside this AIM GPS log) into one overlay.</div>
  <div class="dr-actions" style="margin-top:8px">
    <button class="btn btn-secondary btn-sm" id="dr-assign-secondary-btn">Attach second file…</button>
    <span id="dr-assign-secondary-msg" class="status-msg"></span>
  </div>
</div>`;
    }

    const autoNote = isSyncing
      ? `<div style="font-size:9px;color:#ffb74d;margin-bottom:6px;padding:5px 6px;
                     background:rgba(255,183,77,0.08);border-radius:4px;border-left:2px solid #ffb74d">
           Auto-detecting sync offset (trying RPM, G-force, Speed, Altitude)…
         </div>`
      : (secSource === 'auto'
      ? `<div style="font-size:9px;color:#64b5f6;margin-bottom:6px;padding:5px 6px;
                     background:rgba(100,181,246,0.08);border-radius:4px;border-left:2px solid #64b5f6">
           Auto-detected${_lastSyncChannel[s.csv_path] ? ' via ' + esc(_lastSyncChannel[s.csv_path]) : ''}: ${secOffset != null ? secOffset.toFixed(3) + 's' : '—'} — adjust below if needed.
         </div>`
      : '');

    // Plain per-file channel listing — no source picking. Overlapping
    // channels between the two files just show up under both (session_merge
    // qualifies the secondary's copy with the file name so both stay
    // separately selectable in the Overlay editor).
    const primaryList   = _channelLists[s.csv_path];
    const secondaryList = _channelLists[secondaryPath];
    let channelsHtml;
    if (!primaryList || !secondaryList) {
      loadChannelLists(s, secondaryPath);
      channelsHtml = `<div class="dr-hint">Loading channels…</div>`;
    } else {
      channelsHtml = `
        <div style="font-size:9px; color:var(--text3); margin:8px 0 4px;" title="${esc(s.csv_path)}">${esc(baseName(s.csv_path))}</div>
        <div class="dr-rows">${_renderChannelListRows(primaryList)}</div>
        <div style="font-size:9px; color:var(--text3); margin:10px 0 4px;" title="${esc(secondaryPath)}">${esc(baseName(secondaryPath))}</div>
        <div class="dr-rows">${_renderChannelListRows(secondaryList)}</div>`;
    }

    return `
<div class="dr-card">
  <div class="dr-card-title">SECONDARY TELEMETRY</div>
  ${autoNote}
  <div class="dr-rows">
    <div class="dr-row"><span class="dr-lbl">File</span><span class="dr-val" title="${esc(secondaryPath)}">${esc(baseName(secondaryPath))}</span></div>
    <div class="dr-row">
      <span class="dr-lbl">Offset (s)</span>
      <span class="dr-val">
        <input type="number" id="dr-secondary-off-input" class="input-field input-narrow" step="0.001"
               value="${secOffset != null ? secOffset.toFixed(3) : ''}" placeholder="0.000">
      </span>
    </div>
  </div>
  <div class="dr-actions" style="margin-top:6px; margin-bottom:8px;">
    <button class="btn btn-secondary btn-sm" id="dr-channel-sync-btn">Auto-sync</button>
    <button class="btn btn-secondary btn-sm" id="dr-clear-secondary-btn">Remove</button>
    <span id="dr-secondary-msg" class="status-msg"></span>
  </div>
  <div style="display:flex; align-items:center; justify-content:space-between; margin-top:4px;">
    <span style="font-size:9px; color:var(--text3);">AVAILABLE CHANNELS</span>
    <label style="font-size:9px; color:var(--text3); display:flex; align-items:center; gap:4px; cursor:pointer;">
      <input type="checkbox" id="dr-show-all-channels"${_showAllChannels ? ' checked' : ''}> Show all
    </label>
  </div>
  <div style="max-height:260px; overflow-y:auto; padding-right:4px;">
    ${channelsHtml}
  </div>
</div>`;
  }

  // Plain read-only listing of one telemetry file's channels (label + unit),
  // filtered by the shared "show all" (noisy/diagnostic) toggle.
  function _renderChannelListRows(list) {
    let entries = [...list].sort((a, b) => a.label.localeCompare(b.label));
    if (!_showAllChannels) entries = entries.filter(e => !e.noisy);
    if (!entries.length) {
      return `<div class="dr-hint">No channels found${_showAllChannels ? '' : ' — try "Show all"'}.</div>`;
    }
    return entries.map(e => `
    <div class="dr-row">
      <span class="dr-lbl" title="${esc(e.key)}">${esc(e.label)}</span>
      <span class="dr-val" style="opacity:0.6; font-size:9px;">${esc(e.unit || '')}</span>
    </div>`).join('');
  }

  async function loadChannelLists(s, secondaryPath) {
    const key = s.csv_path + '::' + secondaryPath;
    if (_channelListsLoading.has(key)) return;
    _channelListsLoading.add(key);
    try {
      const [primaryChans, secondaryChans] = await Promise.all([
        API.listSessionChannels(s.csv_path).catch(() => []),
        API.listSessionChannels(secondaryPath).catch(() => []),
      ]);
      _channelLists[s.csv_path]    = primaryChans;
      _channelLists[secondaryPath] = secondaryChans;
    } finally {
      _channelListsLoading.delete(key);
    }
    if (_selCsv === s.csv_path) renderRight();
  }

  function renderAlignCard(s, vidPaths, off) {
    const offVal    = off != null ? off.toFixed(3) : '';
    const isAuto    = s.sync_source === 'auto';
    const isSyncing = _autoSyncing && s.sync_offset == null && !s.auto_sync_failed;
    const reviewNote = (s.sync_review && off != null)
      ? `<div style="font-size:9px;color:var(--warn);margin-bottom:6px;padding:5px 6px;
                     border-radius:4px;border-left:2px solid var(--warn)">
           This session is now matched to different video than when you set this
           offset (the scan no longer mixes up recordings). Check that Lap 1 still
           lines up, then click Mark to confirm.
         </div>`
      : '';
    const autoNote  = reviewNote || (isSyncing
      ? `<div style="font-size:9px;color:#ffb74d;margin-bottom:6px;padding:5px 6px;
                     background:rgba(255,183,77,0.08);border-radius:4px;border-left:2px solid #ffb74d">
           Auto-detecting sync offset… scrub will be available once complete.
         </div>`
      : isAuto
      ? `<div style="font-size:9px;color:#64b5f6;margin-bottom:6px;padding:5px 6px;
                     background:rgba(100,181,246,0.08);border-radius:4px;border-left:2px solid #64b5f6">
           Auto-detected: ${off != null ? off.toFixed(3)+'s' : '—'} — scrub to verify, then click Mark to confirm
         </div>`
      : '');
    return `
<div class="dr-card dr-align-card">
  <div class="dr-card-title">ALIGN VIDEO</div>
  ${autoNote}
  <video id="sync-video" class="sync-video" preload="metadata"
         src="${esc(videoUrl(vidPaths[0]))}"></video>
  <div class="sync-controls">
    <button class="btn btn-sm" id="sv-mm">◀◀ −1s</button>
    <button class="btn btn-sm" id="sv-m">◀ −1f</button>
    <button class="btn btn-sm" id="sv-p">▶ +1f</button>
    <button class="btn btn-sm" id="sv-pp">▶▶ +1s</button>
    <span class="sync-time" id="sv-time">0:00.000</span>
  </div>
  <input type="range" id="sv-scrub" class="sync-scrub" min="0" max="1000" value="0" step="1">
  <div class="sync-mark-row">
    <button class="btn btn-ok btn-sm" id="sv-mark">${isAuto ? '✓ Confirm Lap 1 start' : '🏁 Mark Lap 1 start'}</button>
    <input type="number" id="sv-off-input" class="input-field input-narrow sync-off-input"
           step="0.001" value="${esc(offVal)}" placeholder="0.000" title="Current offset (s) — follows video position">
    <span class="sync-mark-val" id="sv-mark-val">${off!=null && !isAuto ? '✓ saved' : ''}</span>
  </div>
  ${vidPaths.length > 1 ? `<div style="font-size:9px;color:var(--text3);margin-top:4px">${vidPaths.length} clips, played end to end</div>` : ''}
  <div class="dr-actions" style="margin-top:6px">
    ${off != null ? `<button class="btn btn-secondary btn-sm" id="sv-unset"
        title="Forget this offset and let auto-sync try again">Unset offset</button>` : ''}
    ${s.video_override ? `<button class="btn btn-secondary btn-sm" id="sv-unlink-vid"
        title="Unlink ${esc(baseName(vidPaths[0]))} and clear its sync offset — the next scan may match a video automatically again">Unlink video</button>` : ''}
  </div>
</div>`;
  }

  function _showBulkRenamePrompt(pane, oldName, newName, count) {
    // Remove any existing prompt first
    pane.querySelector('#bulk-rename-banner')?.remove();

    const banner = document.createElement('div');
    banner.id = 'bulk-rename-banner';
    banner.style.cssText = `
      margin:8px 0 0; padding:8px 10px; border-radius:4px;
      background:rgba(99,102,241,0.12); border:1px solid rgba(99,102,241,0.35);
      font-size:10px; color:var(--text1); line-height:1.5;
    `;
    banner.innerHTML = `
      <div style="margin-bottom:6px">
        <strong>${count} other session${count !== 1 ? 's' : ''}</strong>
        also named <em>"${esc(oldName)}"</em>.<br>
        Rename all of them to <em>"${esc(newName)}"</em> as well?
      </div>
      <div style="display:flex;gap:6px">
        <button class="btn btn-sm btn-accent" id="bulk-rename-yes">Yes, rename all</button>
        <button class="btn btn-sm" id="bulk-rename-no">No, just this one</button>
      </div>
    `;

    // Insert after the info card (first .dr-card)
    const firstCard = pane.querySelector('.dr-card');
    firstCard ? firstCard.after(banner) : pane.prepend(banner);

    banner.querySelector('#bulk-rename-yes').addEventListener('click', async () => {
      banner.innerHTML = '<span style="color:var(--text3)">Renaming…</span>';
      try {
        // Compute the exact paths to rename here in JS where _meta is available,
        // rather than letting the backend guess from the (often empty) scan cache.
        if (!_config.session_info) _config.session_info = {};
        const pathsToRename = [];
        for (const sess of _sessions) {
          if (sess.csv_path === _selCsv) continue;
          const ov = _config.session_info[sess.csv_path]?.info_track;
          const mt = _meta[sess.csv_path]?.track;
          if ((ov || mt || '').trim().toLowerCase() === oldName.toLowerCase()) {
            pathsToRename.push(sess.csv_path);
          }
        }
        await API.bulkRenameTrack(pathsToRename, newName);
        // Apply to local config cache
        for (const csvPath of pathsToRename) {
          const ex = _config.session_info[csvPath] || {};
          _config.session_info[csvPath] = { ...ex, info_track: newName };
        }
        banner.remove();
        renderLeft();
      } catch (e) {
        banner.innerHTML = `<span style="color:var(--err)">Error: ${esc(String(e))}</span>`;
      }
    });

    banner.querySelector('#bulk-rename-no').addEventListener('click', () => banner.remove());
  }

  function wirePropPanel(s, pane) {
    // Inline track name edit
    pane.querySelector('#dr-track-edit-btn')?.addEventListener('click', () => {
      const display     = pane.querySelector('#dr-track-display');
      const trackOverride  = _config?.session_info?.[s.csv_path]?.info_track;
      const currentTrack   = trackOverride || _meta[s.csv_path]?.track || '';
      display.innerHTML = `
        <input type="text" class="input-field" id="dr-track-input"
               value="${esc(currentTrack)}" style="width:130px;font-size:11px;padding:1px 4px">
        <button class="btn btn-sm" id="dr-track-save" style="padding:1px 5px;margin-left:2px">✓</button>
        <button class="btn btn-sm" id="dr-track-cancel" style="padding:1px 5px">✕</button>
      `;
      const inp = pane.querySelector('#dr-track-input');
      inp?.focus(); inp?.select();

      const saveTrack = async () => {
        const newTrack = pane.querySelector('#dr-track-input')?.value?.trim() ?? '';
        if (newTrack === currentTrack) { renderRight(); return; }

        // Save this session first
        const existing = _config?.session_info?.[s.csv_path] || {};
        await API.editSessionInfo(s.csv_path, { ...existing, info_track: newTrack });
        if (!_config.session_info) _config.session_info = {};
        _config.session_info[s.csv_path] = { ...existing, info_track: newTrack };

        // Count other sessions sharing the old effective track name
        const others = currentTrack ? _sessions.filter(sess => {
          if (sess.csv_path === s.csv_path) return false;
          const ov = _config?.session_info?.[sess.csv_path]?.info_track;
          const mt = _meta[sess.csv_path]?.track;
          return (ov || mt || '').trim().toLowerCase() === currentTrack.toLowerCase();
        }) : [];

        renderRight();
        renderLeft();

        if (others.length > 0) {
          _showBulkRenamePrompt(pane, currentTrack, newTrack, others.length);
        }
      };

      pane.querySelector('#dr-track-save')?.addEventListener('click', saveTrack);
      pane.querySelector('#dr-track-cancel')?.addEventListener('click', () => renderRight());
      inp?.addEventListener('keydown', e => {
        if (e.key === 'Enter')  saveTrack();
        if (e.key === 'Escape') renderRight();
      });
    });

    // Watch: the Analysis page plays the whole session from the best lap.
    pane.querySelector('#dr-goto-analysis')?.addEventListener('click', () => {
      const laps = _lapDetails[s.csv_path] || [];
      const lap  = laps.find(l => l.is_best) || laps[0];
      State.set('previewSession', {
        csv_path:    s.csv_path,
        lap_idx:     lap ? lap.lap_idx : 0,
        video_paths: s.video_paths || [],
        sync_offset: s.sync_offset ?? 0,
        source:      s.source || 'RaceBox',
        csv_start:   s.csv_start  || null,
      });
      Router.navigate('analysis');
    });

    // Open in Overlay
    pane.querySelector('#dr-goto-overlay')?.addEventListener('click', () => {
      const laps = _lapDetails[s.csv_path] || [];
      const lap  = laps.find(l => l.is_best) || laps[0];
      State.set('previewSession', {
        csv_path:    s.csv_path,
        lap_idx:     lap ? lap.lap_idx : 0,
        video_paths: s.video_paths || [],
        sync_offset: s.sync_offset ?? 0,
        source:      s.source || 'RaceBox',
        csv_start:   s.csv_start  || null,
      });
      Router.navigate('editor');
    });

    // Queue for Export (skip the Overlay editor for the common case where
    // the gauge layout is already the way the user wants it)
    pane.querySelector('#dr-queue-export')?.addEventListener('click', () => {
      const laps = _lapDetails[s.csv_path] || [];
      const lap  = laps.find(l => l.is_best) || laps[0];
      const lapIdx = lap ? lap.lap_idx : 0;
      const trackOverride = _config?.session_info?.[s.csv_path]?.info_track;
      const track = trackOverride || _meta[s.csv_path]?.track || '';

      const item = {
        csv_path:     s.csv_path,
        lap_idx:      lapIdx,
        video_paths:  s.video_paths || [],
        sync_offset:  s.sync_offset ?? 0,
        source:       s.source || '',
        duration:     lap?.duration ?? null,
        is_best:      lap?.is_best ?? false,
        track,
        csv_start:    s.csv_start || null,
        scope:        'selected_lap',
        padding:      5.0,
        overlay_only: false,
      };
      const current = State.get('selectedItems') || [];
      const exists  = current.some(x => x.csv_path === item.csv_path && x.lap_idx === item.lap_idx);
      if (!exists) State.set('selectedItems', [...current, item]);

      const btn = pane.querySelector('#dr-queue-export');
      if (btn) {
        const orig = btn.textContent;
        btn.textContent = '✓ Queued';
        btn.disabled = true;
        setTimeout(() => { if (btn.isConnected) { btn.textContent = orig; btn.disabled = false; } }, 1500);
      }
    });

    // AIM XRK conversion
    pane.querySelector('#dr-conv-btn')?.addEventListener('click', async () => {
      const btn = pane.querySelector('#dr-conv-btn');
      const msg = pane.querySelector('#dr-conv-msg');
      btn.disabled = true;
      if (msg) { msg.textContent = 'Converting…'; msg.className = 'status-msg status-dim'; }
      try {
        const result = await API.convertXrkSession(s.csv_path);
        if (result && result.ok) {
          if (msg) { msg.textContent = 'Done — re-scanning…'; msg.className = 'status-msg status-ok'; }
          s.needs_conversion = false;
          await doScan(true);
        } else {
          if (msg) { msg.textContent = result?.error || 'Conversion failed.'; msg.className = 'status-msg status-err'; }
          btn.disabled = false;
        }
      } catch (e) {
        if (msg) { msg.textContent = String(e); msg.className = 'status-msg status-err'; }
        btn.disabled = false;
      }
    });

    // Manual video assignment
    pane.querySelector('#dr-assign-vid-btn')?.addEventListener('click', async () => {
      const btn = pane.querySelector('#dr-assign-vid-btn');
      const msg = pane.querySelector('#dr-assign-vid-msg');
      btn.disabled = true;
      const videoPath = await API.openFileDialog(
        ['Video Files (*.mp4;*.mov;*.m4v;*.avi;*.mkv;*.mts;*.m2ts;*.webm)'],
        _config?.video_path || ''
      ).catch(() => null);
      if (!videoPath) { btn.disabled = false; return; }
      try {
        await API.assignVideo(s.csv_path, videoPath);
        s.video_paths    = [videoPath];
        s.matched        = true;
        s.video_override = true;   // shows the Unlink button without a rescan
        // Update previewSession so editor picks up the new video immediately
        const prev = State.get('previewSession');
        if (prev?.csv_path === s.csv_path) {
          State.set('previewSession', { ...prev, video_paths: s.video_paths, sync_offset: s.sync_offset ?? 0 });
        }
        await API.saveSessionsCache(_sessions).catch(() => {});
        renderRight();
        renderLeft();
        // Trigger auto-sync for this session now that it has a video
        if (_config?.auto_sync_enabled && s.sync_offset == null && !s.auto_sync_failed) {
          API.startAutoSync([s]).then(r => {
            if (r?.queued > 0) {
              _autoSyncing = true;
              setStatus(`Video assigned — auto-syncing…`);
              if (_selCsv === s.csv_path) renderRight();
            }
          }).catch(() => {});
        }
      } catch (e) {
        if (msg) { msg.textContent = String(e); msg.className = 'status-msg status-err'; }
        btn.disabled = false;
      }
    });

    // Bike mode
    pane.querySelector('#dr-bike-sel')?.addEventListener('change', async e => {
      s.is_bike = e.target.value === 'bike';
      const cfg = await API.getConfig();
      const overrides = { ...(cfg.bike_overrides || {}) };
      overrides[s.csv_path] = s.is_bike;
      await API.saveConfig({ bike_overrides: overrides });
    });

    // Video sync
    wireSyncReset(s, pane);
    wireVideoSync(s, pane);

    // Secondary telemetry
    wireSecondaryTelemetry(s, pane);
  }

  function wireSecondaryTelemetry(s, pane) {
    // Attach a new secondary file
    pane.querySelector('#dr-assign-secondary-btn')?.addEventListener('click', async () => {
      const btn = pane.querySelector('#dr-assign-secondary-btn');
      const msg = pane.querySelector('#dr-assign-secondary-msg');
      btn.disabled = true;
      const path = await API.openFileDialog(
        ['Telemetry Files (*.ld;*.csv;*.xrk;*.gpx;*.vbo;*.uni;*.tsv)'],
        s.csv_path || ''
      ).catch(() => null);
      if (!path) { btn.disabled = false; return; }
      try {
        const secondary_source = { ...(_config?.secondary_source || {}), [s.csv_path]: path };
        _config = { ..._config, secondary_source };
        await API.saveConfig({ secondary_source });
        renderRight();
        renderLeft();
      } catch (e) {
        if (msg) { msg.textContent = String(e); msg.className = 'status-msg status-err'; }
        btn.disabled = false;
      }
    });

    // Remove secondary source (and everything keyed to it)
    pane.querySelector('#dr-clear-secondary-btn')?.addEventListener('click', async () => {
      const secondary_source = { ...(_config?.secondary_source || {}) };
      delete secondary_source[s.csv_path];
      const secondary_offsets = { ...(_config?.secondary_offsets || {}) };
      delete secondary_offsets[s.csv_path];
      const secondary_offset_sources = { ...(_config?.secondary_offset_sources || {}) };
      delete secondary_offset_sources[s.csv_path];
      _config = { ..._config, secondary_source, secondary_offsets, secondary_offset_sources };
      await API.saveConfig({ secondary_source, secondary_offsets, secondary_offset_sources });
      renderRight();
      renderLeft();
    });

    // Manual offset entry
    const offInp = pane.querySelector('#dr-secondary-off-input');
    offInp?.addEventListener('change', async () => {
      const val = parseFloat(offInp.value);
      if (!Number.isFinite(val)) return;
      const secondary_offsets = { ...(_config?.secondary_offsets || {}), [s.csv_path]: val };
      const secondary_offset_sources = { ...(_config?.secondary_offset_sources || {}), [s.csv_path]: 'user' };
      _config = { ..._config, secondary_offsets, secondary_offset_sources };
      await API.saveConfig({ secondary_offsets, secondary_offset_sources });
      renderRight();
    });

    // Auto-sync via cross-correlation (tries RPM, G-force, Speed, Altitude —
    // whichever channel both files have usable data for, keeps the best match)
    pane.querySelector('#dr-channel-sync-btn')?.addEventListener('click', async () => {
      const btn = pane.querySelector('#dr-channel-sync-btn');
      const msg = pane.querySelector('#dr-secondary-msg');
      btn.disabled = true;
      try {
        const r = await API.startChannelSync([s]);
        if (r?.queued > 0) {
          _channelSyncing = true;
          if (msg) { msg.textContent = 'Syncing…'; msg.className = 'status-msg'; }
          renderRight();
        } else {
          btn.disabled = false;
        }
      } catch (e) {
        if (msg) { msg.textContent = String(e); msg.className = 'status-msg status-err'; }
        btn.disabled = false;
      }
    });

    // "Show all channels" toggle (includes noisy/diagnostic channels)
    pane.querySelector('#dr-show-all-channels')?.addEventListener('change', e => {
      _showAllChannels = e.target.checked;
      renderRight();
    });
  }

  // Undo controls for the sync offset and a hand-assigned video. Wired
  // separately from wireVideoSync because they must also work when the video
  // is gone (an unreachable NAS, a moved file) — which is exactly when a
  // stored offset is most likely to need clearing.
  function wireSyncReset(s, pane) {
    // Forget the stored offset (manual or auto-detected) and let auto-sync
    // treat the session as a fresh candidate again.
    function forgetOffset() {
      s.sync_offset      = null;
      s.sync_source      = null;
      s.auto_sync_failed = false;
      if (_config) {
        const offsets        = { ...(_config.offsets || {}) };
        const offset_sources = { ...(_config.offset_sources || {}) };
        delete offsets[s.csv_path];
        delete offset_sources[s.csv_path];
        _config = { ..._config, offsets, offset_sources,
                    auto_sync_failed: (_config.auto_sync_failed || [])
                      .filter(p => p !== s.csv_path) };
      }
      const prev = State.get('previewSession');
      if (prev?.csv_path === s.csv_path) {
        State.set('previewSession', { ...prev, sync_offset: 0 });
      }
    }

    pane.querySelector('#sv-unset')?.addEventListener('click', async () => {
      await API.clearOffset(s.csv_path);
      forgetOffset();
      setStatus('Sync offset cleared.');
      renderLeft();
      renderRight();
    });

    // Unlink a hand-assigned video. The offset goes with it: it means "video
    // time at telemetry zero" for *that* video, so leaving it behind would
    // silently apply it to whatever video a later scan matches instead.
    pane.querySelector('#sv-unlink-vid')?.addEventListener('click', async () => {
      await API.unassignVideo(s.csv_path);
      await API.clearOffset(s.csv_path);
      s.video_paths    = [];
      s.matched        = false;
      s.video_override = false;
      forgetOffset();
      const prev = State.get('previewSession');
      if (prev?.csv_path === s.csv_path) {
        State.set('previewSession', { ...prev, video_paths: [] });
      }
      await API.saveSessionsCache(_sessions).catch(() => {});
      setStatus('Video unlinked and sync offset cleared.');
      renderLeft();
      renderRight();
    });
  }

  function wireVideoSync(s, pane) {
    const video  = pane.querySelector('#sync-video');
    const scrub  = pane.querySelector('#sv-scrub');
    const timeEl = pane.querySelector('#sv-time');
    const markEl = pane.querySelector('#sv-mark-val');
    const offInp = pane.querySelector('#sv-off-input');

    if (!video) return;

    // The whole recording on one timeline: a session whose camera split it
    // into chapters can be checked at any lap, not only in the first clip.
    // Times shown and saved count from the first clip's start, as the
    // export reads them.
    const tl = video._tl = new ClipTimeline(video, videoUrl);
    let fps = 30;      // real rate from the timeline (±1f steps land on frames)
    if ((s.video_paths || []).length) {
      API.getVideoTimeline(s.video_paths).then(t => {
        if (video._tl !== tl || !t?.clips?.length) return;
        tl.setClips(t.clips);
        if (t.clips[0].fps > 0) fps = t.clips[0].fps;
        scrub.max = Math.round(tl.duration * 1000);
        if (!_sought) seekToLap1();
      }).catch(() => {});
    }

    // outlapDur: elapsed_start of the first timed lap (already cached from loadLaps).
    // sync_offset = (video time at lap-1 mark) - outlapDur, matching video_renderer.py
    // semantics where sync_offset = video time at session start.
    function getOutlapDur() {
      const laps = _lapDetails[s.csv_path] || [];
      const firstTimed = laps.find(l => !l.is_outlap);
      return (firstTimed?.elapsed_start) || 0;
    }

    // Lap data arrives asynchronously (loadLaps → getLaps RPC). Until it is
    // here, outlapDur is unknown, so neither the auto-seek nor Mark may run:
    // treating a missing outlap as 0 silently puts "Lap 1 start" at the
    // session start instead — off by the whole outlap (typically 15–25 s).
    // A session always has at least one lap, so an empty list means "not
    // loaded yet" or "load failed" — never a legitimate zero-lap answer.
    function lapsLoaded() {
      return (_lapDetails[s.csv_path] || []).length > 0;
    }
    async function ensureLapsLoaded() {
      if (lapsLoaded()) return;
      try {
        _lapDetails[s.csv_path] = await API.getLaps(s.csv_path);
      } catch (err) {
        console.warn('getLaps failed for', s.csv_path, err);
        _lapDetails[s.csv_path] = [];
      }
    }

    function fmtVTime(t) {
      const m = Math.floor(t / 60);
      const sec = (t % 60).toFixed(3).padStart(6, '0');
      return `${m}:${sec}`;
    }

    let _sought = false; // guard: seek once per wireVideoSync call

    function seekToLap1() {
      if (s.sync_offset == null || !tl.duration) return;
      if (!lapsLoaded()) return; // loadLaps() re-renders this pane once laps are in
      const outlapDur = getOutlapDur();
      const lap1Vid = Math.max(0, Math.min(tl.duration, s.sync_offset + outlapDur));
      _sought = true;
      if (scrub) scrub.max = Math.round(tl.duration * 1000);
      tl.seek(lap1Vid);
      if (scrub) scrub.value = Math.round(lap1Vid * 1000);
      if (timeEl) timeEl.textContent = fmtVTime(lap1Vid);
      if (offInp) offInp.value = lap1Vid.toFixed(3);
    }

    video.addEventListener('loadedmetadata', () => {
      scrub.max = Math.round(tl.duration * 1000);
      if (!_sought) seekToLap1();
    });

    // The embedded browser cannot play every format FFmpeg can (MPEG-TS
    // .mts/.m2ts, some codecs); say so instead of showing an empty player.
    video.addEventListener('error', () => {
      if (markEl) {
        markEl.textContent = "This video can't be previewed here — export still works. "
          + 'Enter the offset by hand, or sync with a copy in MP4.';
        markEl.className = 'sync-mark-val status-err';
      }
    });

    // Fallback: canplay fires later than loadedmetadata and is more reliable in some WebView builds
    video.addEventListener('canplay', () => { if (!_sought) seekToLap1(); }, { once: true });

    video.addEventListener('timeupdate', () => {
      if (!video.seeking) {
        const T = tl.time;
        scrub.value = Math.round(T * 1000);
        if (timeEl) timeEl.textContent = fmtVTime(T);
        if (offInp) offInp.value = T.toFixed(3);
      }
    });

    scrub?.addEventListener('input', () => {
      _sought = true; // user is scrubbing; suppress any delayed auto-seek
      tl.seek(scrub.value / 1000);
      if (timeEl) timeEl.textContent = fmtVTime(scrub.value / 1000);
      if (offInp) offInp.value = (scrub.value / 1000).toFixed(3);
    });

    function step(frameDelta) {
      const dt = Math.abs(frameDelta) > 10 ? (frameDelta > 0 ? 1 : -1) : frameDelta / fps;
      tl.seek(tl.time + dt);
    }

    pane.querySelector('#sv-mm')?.addEventListener('click', () => step(-fps));
    pane.querySelector('#sv-m')?.addEventListener ('click', () => step(-1));
    pane.querySelector('#sv-p')?.addEventListener ('click', () => step(1));
    pane.querySelector('#sv-pp')?.addEventListener('click', () => step(fps));

    // Mark: save (timeline time - outlapDur) as sync_offset.
    // vid_t = sync_offset + lap.elapsed_start works correctly for all laps.
    pane.querySelector('#sv-mark')?.addEventListener('click', async () => {
      const rawTime   = tl.time;
      await ensureLapsLoaded();
      if (!lapsLoaded()) {
        // Without the outlap duration the offset would be wrong by the whole
        // outlap. Say so instead of silently saving a bad one.
        if (markEl) {
          markEl.textContent = '✗ lap data unavailable';
          markEl.className   = 'sync-mark-val status-err';
        }
        return;
      }
      const outlapDur = getOutlapDur();
      const offset    = rawTime - outlapDur;
      s.sync_offset = offset;
      s.sync_source = 'user';
      s.sync_review = false;
      await saveOffset(s);
      renderLeft();
      renderRight(); // re-renders the panel so the auto banner and button label update
    });

    // If metadata already available (e.g. browser cache), seek immediately.
    if (video.readyState >= 1 && s.sync_offset != null) {
      seekToLap1();
    } else if (video.readyState < 1) {
      // Force load in case preload="metadata" was suppressed (WebView2 cache behaviour)
      video.load();
    }
  }

  // Called after renderRight() from the auto_sync_progress 'done' handler.
  // wireVideoSync already attaches a loadedmetadata/canplay listener, but if the
  // browser returns readyState >= 1 immediately (cached metadata), those events
  // never fire and the existing readyState check inside wireVideoSync might have
  // run before video.load() finished.  This function does one final check and
  // seeks if the element is now ready.
  function _seekVideoAfterAutoSync(s, syncOffset) {
    const pane = _container?.querySelector('#data-right');
    const vid  = pane?.querySelector('#sync-video');
    const tl = vid?._tl;
    if (!vid || !tl || !tl.ready || !tl.duration) return;
    const laps       = _lapDetails[s.csv_path] || [];
    if (!laps.length) return; // outlap unknown yet — loadLaps() re-renders and seeks
    const firstTimed = laps.find(l => !l.is_outlap);
    const outlapDur  = firstTimed?.elapsed_start || 0;
    const lap1Vid    = Math.max(0, Math.min(tl.duration, syncOffset + outlapDur));
    const scrub  = pane.querySelector('#sv-scrub');
    const timeEl = pane.querySelector('#sv-time');
    const offInp = pane.querySelector('#sv-off-input');
    if (scrub) scrub.max = Math.round(tl.duration * 1000);
    tl.seek(lap1Vid);
    if (scrub) scrub.value = Math.round(lap1Vid * 1000);
    if (timeEl) timeEl.textContent = `${Math.floor(lap1Vid / 60)}:${(lap1Vid % 60).toFixed(3).padStart(6, '0')}`;
    if (offInp) offInp.value = lap1Vid.toFixed(3);
  }

  async function saveOffset(s) {
    const offsets        = { ...(_config?.offsets || {}),         [s.csv_path]: s.sync_offset };
    const offset_sources = { ...(_config?.offset_sources || {}),  [s.csv_path]: 'user' };
    _config = { ..._config, offsets, offset_sources };
    await API.saveConfig({ offsets, offset_sources });
    // Keep previewSession offset in sync
    const prev = State.get('previewSession');
    if (prev && prev.csv_path === s.csv_path) {
      State.set('previewSession', { ...prev, sync_offset: s.sync_offset });
    }
  }

  // ── Footer ────────────────────────────────────────────────────────────────────

  function refreshFooter() {
    const footer = _container?.querySelector('#data-footer');
    if (!footer) return;
    const hint = _sessions.length
      ? `${_sessions.length} session${_sessions.length !== 1 ? 's' : ''} — select one to get started.`
      : 'Select a session to get started.';
    footer.innerHTML = `<span class="footer-hint">${esc(hint)}</span>`;
  }

  // ── Lap loading ───────────────────────────────────────────────────────────────

  async function loadLaps(session) {
    if (_lapDetails[session.csv_path]) { renderRight(); return; }
    try {
      const laps = await API.getLaps(session.csv_path);
      _lapDetails[session.csv_path] = laps;
    } catch (err) {
      console.warn('getLaps failed for', session.csv_path, err);
      _lapDetails[session.csv_path] = [];
    }
    if (_selCsv === session.csv_path) {
      renderRight();
      // Update previewSession with best lap index now that we know it
      const laps  = _lapDetails[session.csv_path] || [];
      const best  = laps.find(l => l.is_best) || laps[0];
      const prev  = State.get('previewSession');
      if (prev && prev.csv_path === session.csv_path && best) {
        State.set('previewSession', { ...prev, lap_idx: best.lap_idx });
      }
    }
  }

  // ── Meta enrichment (track, laps, best) ──────────────────────────────────────

  async function enrichMeta(sessions) {
    // Queue sessions that don't have meta yet
    for (const s of sessions) {
      if (!_meta[s.csv_path]) _metaQueue.push(s);
    }
    if (_metaBusy) return;
    _metaBusy = true;

    while (_metaQueue.length > 0) {
      const batch = _metaQueue.splice(0, 6);
      await Promise.all(batch.map(async s => {
        try {
          const m = await API.getSessionMeta(s.csv_path);
          _meta[s.csv_path] = m;
          // Write track back into the session object so it persists in the cache
          if (m.track) s.track = m.track;
          // Mirror sync fields from config in case they updated since last scan
          if (_config?.offsets?.[s.csv_path] != null) {
            s.sync_offset = _config.offsets[s.csv_path];
            s.sync_source = _config.offset_sources?.[s.csv_path] ?? s.sync_source;
          }
        } catch (err) {
          console.warn('getSessionMeta failed for', s.csv_path, err);
        }
      }));
      recomputeDayBest();
      renderLeft();
    }
    _metaBusy = false;
    // Persist enriched track names to cache so backend queries (ref picker,
    // personal best, bulk rename) can match by track without loading every session.
    API.saveSessionsCache(_sessions).catch(() => {});
  }

  // ── Scan ──────────────────────────────────────────────────────────────────────

  function setStatus(msg) {
    _statusMsg = msg;
    const el = _container?.querySelector('#scan-status');
    if (el) el.textContent = msg;
    refreshFooter();
  }

  async function doScan(auto = false) {
    if (_scanning) return;
    // Always re-fetch config (not just on first load) so a folder just added
    // in Settings is picked up without needing an app restart.
    _config = await API.getConfig();
    const paths = _config?.all_telemetry_paths || [];
    if (!paths.length) {
      setStatus('No telemetry folders configured — go to Settings first.');
      return;
    }

    _scanning = true;
    _autoSyncing = false;
    setStatus(auto ? 'Auto-scanning…' : 'Scanning…');
    _container?.querySelector('#scan-btn')?.setAttribute('disabled', '');

    try {
      _sessions = await API.scanAllSessions(paths);
      // Apply stored offsets and sources
      for (const s of _sessions) {
        if (_config?.offsets?.[s.csv_path] != null) {
          s.sync_offset = _config.offsets[s.csv_path];
          s.sync_source = _config.offset_sources?.[s.csv_path] ?? s.sync_source;
        }
      }
      // Publish to global State so other pages (e.g. export) can access the list
      State.set('sessions', _sessions);
      _metaQueue = []; // reset queue so new sessions get fetched
      renderLeft();
      setStatus(`${_sessions.length} session${_sessions.length!==1?'s':''} found.`);
      enrichMeta(_sessions);
      // Persist the full merged list so next startup shows cached results immediately
      API.saveSessionsCache(_sessions).catch(() => {});
      // Trigger background auto-sync if enabled
      if (_config?.auto_sync_enabled) {
        const candidates = _sessions.filter(s => s.matched && s.video_paths?.length);
        API.startAutoSync(candidates).then(r => {
          if (r?.queued > 0) {
            _autoSyncing = true;
            setStatus(`${_sessions.length} sessions found — auto-syncing ${r.queued} session(s)…`);
          }
        }).catch(() => {});
      }
    } catch (e) {
      setStatus('Scan failed: ' + e);
    }

    _scanning = false;
    _container?.querySelector('#scan-btn')?.removeAttribute('disabled');
  }

  // ── Drag resizer ──────────────────────────────────────────────────────────────

  function initResizer(container) {
    const split     = container.querySelector('#data-split');
    const leftPanel = container.querySelector('#data-left-panel');
    const resizer   = container.querySelector('#data-resizer');
    if (!split || !leftPanel || !resizer) return;

    // Restore saved ratio (default 50%)
    const saved = parseFloat(storageGet('data-split-ratio') || '0.5');
    leftPanel.style.flexBasis = (saved * 100).toFixed(2) + '%';

    let dragging = false;

    resizer.addEventListener('mousedown', e => {
      dragging = true;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      e.preventDefault();
    });

    const onMove = e => {
      if (!dragging) return;
      const rect  = split.getBoundingClientRect();
      let   ratio = (e.clientX - rect.left) / rect.width;
      ratio = Math.max(0.2, Math.min(0.8, ratio));
      leftPanel.style.flexBasis = (ratio * 100).toFixed(2) + '%';
    };

    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      // Persist
      const rect      = split.getBoundingClientRect();
      const leftRect  = leftPanel.getBoundingClientRect();
      const ratio     = leftRect.width / rect.width;
      storageSet('data-split-ratio', ratio.toFixed(4));
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup',   onUp);

    // Clean up on unmount (store removers on the container element)
    container._resizerCleanup = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup',   onUp);
    };
  }

  // ── Mount / Unmount ────────────────────────────────────────────────────────────

  async function mount(container) {
    _container = container;

    container.innerHTML = `
<div class="page data-page">
  <div class="toolbar">
    <div class="toolbar-left">
      <span class="page-title">Data</span>
      <span class="status-text" id="scan-status">${esc(_statusMsg||'Loading…')}</span>
    </div>
    <div class="toolbar-right">
      <button class="btn btn-secondary" id="scan-btn">↺ Scan</button>
    </div>
  </div>
  <div class="page-divider"></div>

  <div class="data-split" id="data-split">

    <!-- Left: session list -->
    <div class="data-left-panel" id="data-left-panel">
      <div class="dl-header">
        <span class="dl-col dl-col-sync">Sync</span>
        <span class="dl-col dl-col-time">Time</span>
        <span class="dl-col dl-col-track">Track</span>
        <span class="dl-col dl-col-src">Source</span>
        <span class="dl-col dl-col-num">Laps</span>
        <span class="dl-col dl-col-num">Best</span>
      </div>
      <div class="dl-scroll" id="data-left"></div>
    </div>

    <!-- Drag resizer -->
    <div class="data-resizer" id="data-resizer"></div>

    <!-- Right: detail + sync -->
    <div class="data-right-panel" id="data-right">
      <div class="dr-empty">Select a session to see details and align video.</div>
    </div>

  </div>

  <div class="data-footer" id="data-footer">
    <span class="footer-hint">Select a session to get started.</span>
  </div>
</div>`;

    container.querySelector('#scan-btn').addEventListener('click', () => doScan(false));
    initResizer(container);

    // XRK auto-conversion progress from the backend
    _unlistenFns.push(API.on('scan_status', detail => {
      if (_scanning) setStatus(detail.message || '');
    }));

    // Listen to auto-sync push events to update session status in real-time.
    // Position and thresholds come from the event itself, never from state
    // held here: two sessions sync concurrently, so a counter kept on the page
    // cannot say whose progress it is showing, and it reset to "0 of 0"
    // whenever the Data page was reopened mid-run.
    let _asDone = 0, _asFailed = 0;

    function asWhere(detail) {
      return detail.current && detail.total
        ? `${detail.current} of ${detail.total}` : '';
    }
    // Name the session, since the position alone is ambiguous with two running.
    function asLabel(s) {
      const when = s.csv_start
        ? new Date(s.csv_start).toLocaleTimeString(undefined,
            { hour: '2-digit', minute: '2-digit' })
        : '';
      const track = _config?.session_info?.[s.csv_path]?.info_track
                 || _meta[s.csv_path]?.track || baseName(s.csv_path);
      return [when, track].filter(Boolean).join(' ');
    }

    _unlistenFns.push(API.on('auto_sync_progress', detail => {
      const s = _sessions.find(x => x.csv_path === detail.csv_path);
      if (!s) return;
      const where = asWhere(detail);
      if (detail.status === 'processing') {
        setStatus(`Auto-syncing ${where}: ${asLabel(s)}…`);
      } else if (detail.status === 'checking') {
        const conf = detail.confidence?.toFixed(2);
        const secs = detail.vid_t?.toFixed(0);
        // Thresholds come from the backend so this text cannot drift from the
        // values actually applied. 6x only stops the search early; anything
        // from 3x up is still accepted after the whole video is decoded, so
        // the old "(need 6x)" read as a failure when it was not one.
        const stop   = detail.early_exit_confidence;
        const accept = detail.min_confidence;
        const gates  = (stop != null && accept != null)
          ? ` (${stop}× stops early, ${accept}× accepted)` : '';
        setStatus(`Auto-syncing ${where}: ${asLabel(s)} — ${secs}s decoded, `
                  + `confidence ${conf}×${gates}`);
      } else if (detail.status === 'done') {
        _asDone++;
        // Don't overwrite if the user already confirmed this session while we were processing
        if (s.sync_source !== 'user') {
          s.sync_offset = detail.offset;
          s.sync_source = 'auto';
          // Keep previewSession in sync so editor gets the detected offset
          const prev = State.get('previewSession');
          if (prev?.csv_path === s.csv_path) {
            State.set('previewSession', { ...prev, video_paths: s.video_paths || prev.video_paths, sync_offset: detail.offset });
          }
          renderLeft();
          // Only the pane showing *this* session changes; re-rendering it for
          // any other session's result would recreate the <video> and throw
          // away the scrub position the user is aligning on.
          if (_selCsv === s.csv_path) {
            renderRight();
            // If the video element is already loaded (WebView2 cache), wireVideoSync's
            // readyState check runs before load() triggers metadata — seek it now.
            _seekVideoAfterAutoSync(s, detail.offset);
          }
        }
        const off = detail.offset >= 0 ? `+${detail.offset.toFixed(3)}s` : `${detail.offset.toFixed(3)}s`;
        setStatus(`Auto-sync: offset detected ${off} at ${detail.confidence?.toFixed(2)}× confidence`);
      } else if (detail.status === 'failed') {
        _asFailed++;
        s.auto_sync_failed = true;
        setStatus(`Auto-sync: no confident match (${detail.confidence?.toFixed(2)}× confidence) — set offset manually`);
        renderLeft();
        if (_selCsv === s.csv_path) renderRight();
      }
    }));
    _unlistenFns.push(API.on('auto_sync_done', (detail) => {
      _autoSyncing = false;
      if (detail?.error) { setStatus(detail.error); return; }
      const summary = _asDone > 0 || _asFailed > 0
        ? ` — ${_asDone} matched, ${_asFailed} skipped`
        : '';
      setStatus(`${_sessions.length} session${_sessions.length !== 1 ? 's' : ''} found. Auto-sync complete${summary}.`);
    }));

    // Secondary-telemetry channel sync push events — same shape as auto_sync_progress
    let _csIdx = 0, _csTotal = 0, _csDone = 0, _csFailed = 0;
    _unlistenFns.push(API.on('channel_sync_progress', detail => {
      const s = _sessions.find(x => x.csv_path === detail.csv_path);
      if (!s) return;
      if (detail.status === 'processing') {
        _csIdx = detail.current; _csTotal = detail.total;
        setStatus(`Syncing session ${_csIdx} of ${_csTotal}…`);
      } else if (detail.status === 'done') {
        _csDone++;
        _lastSyncChannel = { ..._lastSyncChannel, [detail.csv_path]: detail.channel };
        _config = {
          ..._config,
          secondary_offsets: { ...(_config?.secondary_offsets || {}), [detail.csv_path]: detail.offset },
          secondary_offset_sources: { ...(_config?.secondary_offset_sources || {}), [detail.csv_path]: 'auto' },
        };
        setStatus(`Synced via ${detail.channel}: offset detected ${detail.offset.toFixed(3)}s at ${detail.confidence?.toFixed(2)}× confidence`);
        if (_selCsv === s.csv_path) renderRight();
      } else if (detail.status === 'failed') {
        _csFailed++;
        _config = {
          ..._config,
          secondary_sync_failed: [...new Set([...(_config?.secondary_sync_failed || []), detail.csv_path])],
        };
        setStatus(`Sync: no confident match on any shared channel (${detail.confidence?.toFixed(2)}× confidence) — set offset manually`);
        if (_selCsv === s.csv_path) renderRight();
      }
    }));
    _unlistenFns.push(API.on('second_camera_sync', (detail) => {
      const cam = _config?.second_camera?.[detail.csv_path];
      if (cam) cam.offset = detail.offset;
      if (detail.offset == null) setStatus('Second camera: no confident audio match — set its offset by hand.');
      if (detail.csv_path === _selCsv) renderRight();
    }));

    _unlistenFns.push(API.on('channel_sync_done', (detail) => {
      _channelSyncing = false;
      if (detail?.error) { setStatus(detail.error); return; }
      const summary = _csDone > 0 || _csFailed > 0
        ? ` — ${_csDone} matched, ${_csFailed} skipped`
        : '';
      setStatus(`Sync complete${summary}.`);
    }));

    // Await the video server port before rendering so videoUrl() is correct from the start
    if (!_videoPort) {
      _videoPort = await API.getVideoServerPort().catch(() => 0);
    }

    // If we already have sessions from this session's scan, restore immediately
    if (_sessions.length > 0) {
      renderLeft();
      if (_selCsv) renderRight();
      refreshFooter();
      setStatus(_statusMsg);
      return;
    }

    // First visit: load config + cache, then auto-scan
    _config = await API.getConfig();

    // Apply stored offsets to sessions immediately
    const applyOffsets = () => {
      for (const s of _sessions) {
        if (_config?.offsets?.[s.csv_path] != null)
          s.sync_offset = _config.offsets[s.csv_path];
      }
    };

    try {
      const cached = await API.scanSessions('__cache__');
      if (cached && cached.length > 0) {
        _sessions = cached;
        applyOffsets();
        State.set('sessions', _sessions);
        renderLeft();
        setStatus(`${_sessions.length} cached sessions — rescanning in background…`);
        enrichMeta(_sessions);
        // Auto-scan in background
        setTimeout(() => doScan(true), 200);
        return;
      }
    } catch (err) {
      console.warn('Failed to load session cache:', err);
    }

    // No cache: auto-scan immediately
    setStatus('Scanning…');
    doScan(true);
  }

  function unmount() {
    if (_container?._resizerCleanup) _container._resizerCleanup();
    _unlistenFns.forEach(fn => fn());
    _unlistenFns = [];
    _container = null;
    // Module state (_sessions, _meta, etc.) preserved intentionally across navigations
  }

  Router.register('data', { mount, unmount });
})();
