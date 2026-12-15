/**
 * overlay_player.js — plays a session's video with the overlay's gauges
 * drawn on top, live, so a lap can be watched with its telemetry without
 * exporting it first.
 *
 *  - The whole recording plays as one timeline: its clips (DJI/GoPro
 *    chapters) are laid end to end exactly as the export reads them
 *    (get_video_timeline), with the next clip preloaded in a second <video>
 *    and swapped in when the current one ends.
 *  - Laps follow each other: the lap shown is the one the video time falls
 *    in (video time - sync offset = session time), so playback runs from
 *    the outlap to the in-lap without stopping.
 *  - Gauges are drawn for every presented video frame
 *    (requestVideoFrameCallback), from telemetry interpolated to that
 *    frame's exact time (live_data.js), at the screen's pixel density.
 *  - Without a video the same timeline runs on a clock over a black frame,
 *    so a session without footage can still be played back.
 *
 * Usage:
 *   const p = new OverlayPlayer(el, { onFrame, onLap });
 *   await p.load({ timeline, offset, laps, layout, ctx, loadLap });
 *     timeline  {clips: [{path, start, duration, fps, width, height}], duration}
 *     offset    sync offset (video time - offset = session time)
 *     laps      get_laps result
 *     layout    overlay layout {theme, gauges}
 *     ctx       static LiveData context (speedUnit, sessionMeta, port, ...)
 *     loadLap   lapIdx => Promise<{points, lats, lons, ref, layers}>
 *               layers: get_video_layers for the lap: the Video gauges'
 *               second recordings (second camera, reference lap), shown
 *               in their boxes at main video time + offset
 *   p.seekSession(t) / p.play() / p.pause() / p.setRate(2) / p.destroy()
 */
class OverlayPlayer {
  static RATES = [0.25, 0.5, 1, 2, 4];
  static maxDpr = 4;   // gauge canvases' pixel density cap

  constructor(root, { onFrame = null, onLap = null, controls = true } = {}) {
    this.root    = root;
    this.controls = controls;   // false: no control bar (a player another one drives)
    this.onFrame = onFrame;   // ({T, sessT, lapIdx, lapT, idx, lap}) per drawn frame
    this.onLap   = onLap;     // (lapIdx) when the lap shown changes
    this.clips   = [];
    this.duration = 0;
    this.offset  = 0;
    this.laps    = [];
    this.layout  = { gauges: [] };
    this.ctx     = {};
    this.loadLap = null;
    this.rate    = 1;
    this.overlayOn = true;
    this.curLap  = -2;
    this.lapCache = new Map();    // lapIdx -> data, or a Promise while loading
    this._virtT  = 0;             // timeline time without a video
    this._playingNoVideo = false;
    this._clipOf = [-1, -1];      // clip index each <video> holds
    this._active = 0;             // which <video> is showing
    this._raf    = null;
    this._vfc    = [null, null];
    this._gaugeEls = [];
    this._layerEls = new Map();   // Video gauge index -> its <video> over the gauge's box
    this._dead   = false;
    this._blank  = true;            // nothing drawn on the gauge canvas
    if (controls) OverlayPlayer.current = this;   // the one on screen (debugging, tests)
    root.overlayPlayer = this;
    this._build();
  }

  // ── DOM ────────────────────────────────────────────────────────────────────
  _build() {
    this.root.classList.add('op-root');
    this.root.innerHTML = `
      <div class="op-viewport">
        <div class="op-stage">
          <video class="op-video" preload="auto" playsinline></video>
          <video class="op-video op-standby" preload="auto" playsinline muted></video>
          <canvas class="op-gauges"></canvas>
          <div class="op-msg hidden"></div>
          <div class="op-label hidden"></div>
        </div>
      </div>
      <div class="op-bar">
        <button class="op-btn op-play" title="Play / pause (Space)">▶</button>
        <button class="op-btn op-lapprev" title="Previous lap ([)">⏮</button>
        <button class="op-btn op-stepb" title="Back one frame (Shift+←)">◀︎|</button>
        <button class="op-btn op-stepf" title="Forward one frame (Shift+→)">|▶︎</button>
        <button class="op-btn op-lapnext" title="Next lap (])">⏭</button>
        <div class="op-time"><span class="op-lap">—</span><span class="op-laptime">—</span></div>
        <div class="op-seek" title="Click or drag to seek">
          <div class="op-seek-laps"></div>
          <div class="op-seek-fill"></div>
          <div class="op-seek-head"></div>
        </div>
        <span class="op-clock">0:00</span>
        <select class="op-rate" title="Playback speed">
          ${OverlayPlayer.RATES.map(r => `<option value="${r}" ${r === 1 ? 'selected' : ''}>${r}×</option>`).join('')}
        </select>
        <button class="op-btn op-mute" title="Sound on/off (M)">🔊</button>
        <button class="op-btn op-ovl op-on" title="Gauges on/off (O)">Gauges</button>
        <button class="op-btn op-full" title="Full screen (F)">⛶</button>
      </div>`;
    const q = sel => this.root.querySelector(sel);
    if (!this.controls) this.root.classList.add('op-nobar');
    this.labelEl  = q('.op-label');
    this.viewport = q('.op-viewport');
    this.stage    = q('.op-stage');
    this.videos   = [...this.root.querySelectorAll('.op-video')];
    this.gaugeLayer = q('.op-gauges');
    this.gctx = this.gaugeLayer.getContext('2d');
    this.msgEl    = q('.op-msg');
    this.seekEl   = q('.op-seek');
    this._ui = { fill: q('.op-seek-fill'), head: q('.op-seek-head'), clock: q('.op-clock'),
                 lap: q('.op-lap'), lapTime: q('.op-laptime'), play: q('.op-play'), mute: q('.op-mute') };

    q('.op-play').addEventListener('click', () => this.toggle());
    q('.op-stepb').addEventListener('click', () => this.step(-1));
    q('.op-stepf').addEventListener('click', () => this.step(1));
    q('.op-lapprev').addEventListener('click', () => this.gotoLap(this._lapForNav() - 1));
    q('.op-lapnext').addEventListener('click', () => this.gotoLap(this._lapForNav() + 1));
    q('.op-rate').addEventListener('change', e => this.setRate(parseFloat(e.target.value)));
    q('.op-mute').addEventListener('click', () => this.toggleMute());
    q('.op-ovl').addEventListener('click', () => this.setOverlay(!this.overlayOn));
    q('.op-full').addEventListener('click', () => this.toggleFullscreen());

    // Seek bar: click or drag anywhere on it.
    const seekTo = e => {
      const r = this.seekEl.getBoundingClientRect();
      const f = Math.min(1, Math.max(0, (e.clientX - r.left) / (r.width || 1)));
      this.seek(f * this._end());
    };
    this.seekEl.addEventListener('pointerdown', e => {
      this.seekEl.setPointerCapture(e.pointerId);
      this._dragging = true;
      seekTo(e);
    });
    this.seekEl.addEventListener('pointermove', e => { if (this._dragging) seekTo(e); });
    this.seekEl.addEventListener('pointerup', () => { this._dragging = false; });

    this.videos.forEach((v, i) => {
      v.addEventListener('ended', () => { if (i === this._active) this._onClipEnded(); });
      v.addEventListener('seeked', () => { if (i === this._active) this._draw(); });
      v.addEventListener('play',  () => this._updateButtons());
      v.addEventListener('pause', () => { this._updateButtons(); if (i === this._active) this._draw(); });
      v.addEventListener('error', () => {
        if (i === this._active && v.getAttribute('src')) this._message('This video cannot be played here.');
      });
    });

    this._resizeObs = new ResizeObserver(() => this._layout());
    this._resizeObs.observe(this.viewport);
    this._onFsChange = () => this._layout();
    document.addEventListener('fullscreenchange', this._onFsChange);
  }

  // ── Loading ────────────────────────────────────────────────────────────────
  async load({ timeline, offset = 0, laps = [], layout, ctx = {}, loadLap }) {
    this.clips    = (timeline?.clips || []).filter(c => c.duration > 0);
    this.duration = this.clips.length ? timeline.duration : 0;
    this.offset   = this.clips.length ? offset : 0;
    this.laps     = laps || [];
    this.layout   = layout || { gauges: [] };
    this.ctx      = ctx;
    this.loadLap  = loadLap;
    this.lapCache.clear();
    this.curLap   = -2;
    this._clearLayers();
    // A new recording: neither video holds any of its clips yet.
    this.videos.forEach(v => { v.pause(); v.removeAttribute('src'); });
    this._clipOf = [-1, -1];
    this._virtT = 0;
    this._playingNoVideo = false;
    const c0 = this.clips[0];
    this.aspect = (c0 && c0.width && c0.height) ? c0.width / c0.height : 16 / 9;
    this._message(this.clips.length ? '' : 'No video for this session: telemetry only.', !this.clips.length);
    this._buildGauges();
    this._buildLapMarks();
    this._layout();
    if (this.clips.length) {
      await this._showClip(0, 0);
      this._preloadNext();
    }
    this._startLoop();
  }

  /** Change the overlay's gauges or their settings (and redraw). */
  setLayout(layout) {
    this.layout = layout || { gauges: [] };
    this._buildGauges();
    this._layout();
  }

  /** Change the static gauge context (weather, track map, units...). */
  updateCtx(patch) {
    Object.assign(this.ctx, patch);
    this._draw();
  }

  /** Forget loaded lap data (e.g. the reference lap changed) and redraw. */
  reloadLaps() {
    this.lapCache.clear();
    this.curLap = -2;
    this._draw();
  }

  destroy() {
    this._dead = true;
    this._clearLayers();
    if (this._raf) cancelAnimationFrame(this._raf);
    this.videos.forEach((v, i) => {
      if (this._vfc[i] != null && v.cancelVideoFrameCallback) v.cancelVideoFrameCallback(this._vfc[i]);
      v.pause();
      v.removeAttribute('src');
      try { v.load(); } catch (_) { /* jsdom */ }
    });
    this._resizeObs?.disconnect();
    document.removeEventListener('fullscreenchange', this._onFsChange);
    if (document.fullscreenElement === this.root) document.exitFullscreen?.().catch(() => {});
  }

  // ── Timeline ───────────────────────────────────────────────────────────────
  /** End of the timeline: the video, or the last lap without one. */
  _end() {
    if (this.clips.length) return this.duration;
    const last = this.laps[this.laps.length - 1];
    return last ? (last.elapsed_start || 0) + (last.duration || 0) : 0;
  }

  _clipIndexAt(T) {
    let i = 0;
    while (i + 1 < this.clips.length && this.clips[i + 1].start <= T) i++;
    return i;
  }

  _vid() { return this.videos[this._active]; }

  /** Timeline time now (video time across all clips). */
  currentTime() {
    if (!this.clips.length) return this._virtT;
    const ci = this._clipOf[this._active];
    return (this.clips[ci]?.start || 0) + (this._vid().currentTime || 0);
  }

  isPlaying() {
    return this.clips.length ? !this._vid().paused : this._playingNoVideo;
  }

  /** Lap index at session time *sessT*, or -1 outside every lap. */
  lapAt(sessT) {
    const laps = this.laps;
    if (!laps.length || sessT < (laps[0].elapsed_start || 0)) return -1;
    let k = 0;
    while (k + 1 < laps.length && (laps[k + 1].elapsed_start || 0) <= sessT) k++;
    const end = (laps[k].elapsed_start || 0) + (laps[k].duration || 0);
    return (k === laps.length - 1 && laps[k].duration && sessT > end + 0.5) ? -1 : k;
  }

  /** Point *el* (one of the two videos) at clip *ci*, at *localT*. */
  _loadInto(el, ci, localT) {
    const i = this.videos.indexOf(el);
    const clip = this.clips[ci];
    return new Promise(resolve => {
      const done = () => {
        el.removeEventListener('loadedmetadata', onMeta);
        resolve();
      };
      const onMeta = () => {
        try { el.currentTime = Math.max(0, Math.min(localT, (el.duration || clip.duration) - 0.001)); } catch (_) {}
        done();
      };
      if (this._clipOf[i] === ci && el.readyState >= 1) {
        el.currentTime = Math.max(0, Math.min(localT, (el.duration || clip.duration) - 0.001));
        resolve();
        return;
      }
      this._clipOf[i] = ci;
      el.addEventListener('loadedmetadata', onMeta);
      el.src = `http://127.0.0.1:${this.ctx.port}/?f=${encodeURIComponent(clip.path)}`;
      setTimeout(done, 8000);   // never hang the player on a file that will not open
    });
  }

  /** Show clip *ci* from *localT*, swapping in the preloaded video if it has it. */
  async _showClip(ci, localT, autoplay = false) {
    const other = 1 - this._active;
    if (this._clipOf[other] === ci) this._swap();
    const el = this._vid();
    await this._loadInto(el, ci, localT);
    el.playbackRate = this.rate;
    el.muted = !!this._muted;
    if (autoplay) el.play().catch(() => {});
    this._watchFrames();
  }

  _swap() {
    const old = this._vid();
    old.pause();
    this._active = 1 - this._active;
    const now = this._vid();
    now.classList.remove('op-standby');
    old.classList.add('op-standby');
    old.muted = true;
    now.muted = !!this._muted;
    now.playbackRate = this.rate;
  }

  /** Have the hidden video wait at the start of the next clip. */
  _preloadNext() {
    const ci = this._clipOf[this._active] + 1;
    if (ci >= this.clips.length) return;
    const standby = this.videos[1 - this._active];
    if (this._clipOf[1 - this._active] === ci) return;
    this._loadInto(standby, ci, 0);
  }

  _onClipEnded() {
    const ci = this._clipOf[this._active] + 1;
    if (ci >= this.clips.length) { this._updateButtons(); return; }
    this._showClip(ci, 0, true).then(() => this._preloadNext());
  }

  // ── Transport ──────────────────────────────────────────────────────────────
  play() {
    if (!this.clips.length) {
      if (this._virtT >= this._end()) this._virtT = 0;
      this._playingNoVideo = true;
      this._lastTick = performance.now();
    } else {
      this._vid().play().catch(() => {});
    }
    this._updateButtons();
  }

  pause() {
    if (!this.clips.length) this._playingNoVideo = false;
    else this._vid().pause();
    this._updateButtons();
    this._draw();
  }

  toggle() { this.isPlaying() ? this.pause() : this.play(); }

  /** Jump to timeline time *T*. */
  async seek(T) {
    T = Math.max(0, Math.min(T, this._end()));
    if (!this.clips.length) { this._virtT = T; this._draw(); return; }
    const ci = this._clipIndexAt(T);
    const wasPlaying = this.isPlaying();
    if (ci !== this._clipOf[this._active]) {
      await this._showClip(ci, T - this.clips[ci].start, wasPlaying);
      this._preloadNext();
    } else {
      this._vid().currentTime = T - this.clips[ci].start;
    }
    this._draw();
  }

  /** Jump to session time *t* (telemetry clock). */
  seekSession(t) { return this.seek(t + this.offset); }

  gotoLap(k) {
    if (k < 0 || k >= this.laps.length) return;
    // Just past the line: a video lands on a frame start, which can be a
    // hair before the lap's first sample and so still in the previous lap.
    const fps = this.clips[this._clipOf[this._active]]?.fps || 30;
    return this.seekSession((this.laps[k].elapsed_start || 0) + 0.5 / fps);
  }

  /** The lap prev/next count from: the one playing, else the nearest one. */
  _lapForNav() {
    const k = this.lapAt(this.currentTime() - this.offset);
    if (k >= 0) return k;
    const sessT = this.currentTime() - this.offset;
    return sessT < (this.laps[0]?.elapsed_start || 0) ? -1 : this.laps.length;
  }

  /** Step *n* video frames (or 1/30 s without a video), pausing first. */
  step(n) {
    if (this.isPlaying()) this.pause();
    const ci  = this._clipOf[this._active];
    const fps = this.clips[ci]?.fps || 30;
    const T   = this.currentTime();
    // Land in the middle of the target frame, never on a boundary.
    const frame = Math.floor((T - (this.clips[ci]?.start || 0)) * fps + 1e-6) + n;
    this.seek((this.clips[ci]?.start || 0) + (frame + 0.5) / fps);
  }

  setRate(r) {
    this.rate = r;
    this.videos.forEach(v => { v.playbackRate = r; });
    const sel = this.root.querySelector('.op-rate');
    if (sel && parseFloat(sel.value) !== r) sel.value = String(r);
  }

  toggleMute() {
    this._muted = !this._muted;
    this._vid().muted = this._muted;
    this._updateButtons();
  }

  setOverlay(on) {
    this.overlayOn = on;
    this.gaugeLayer.classList.toggle('hidden', !on);
    this.root.querySelector('.op-ovl')?.classList.toggle('op-on', on);
    this._draw();
  }

  toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else this.root.requestFullscreen?.().catch(() => {});
  }

  /** Corner caption over the video (e.g. which lap a reference video is). */
  setLabel(text) {
    this.labelEl.textContent = text || '';
    this.labelEl.classList.toggle('hidden', !text);
  }

  /** Stay at timeline time *T* while another player drives this one (a
   *  reference lap's video beside the main one). Playing, small drift is
   *  taken up by nudging the playback rate, so the picture never jumps;
   *  only a large one (a lap change, a seek) is a seek. Paused, it shows
   *  the frame at *T*. */
  follow(T, playing, rate = 1, pace = 1) {
    if (this._dead) return;
    T = Math.max(0, Math.min(T, this._end()));
    if (!this.clips.length) { this._virtT = T; this._draw(); return; }
    const v = this._vid();
    const fps = this.clips[this._clipOf[this._active]]?.fps || 30;
    const err = T - this.currentTime();
    if (this._clipIndexAt(T) !== this._clipOf[this._active] || Math.abs(err) > (playing ? 0.35 : 0.5 / fps)) {
      if (this._following) return;          // a seek is under way
      this._following = true;
      Promise.resolve(this.seek(T)).finally(() => {
        this._following = false;
        const w = this._vid();
        w.playbackRate = rate;
        if (playing && w.paused) w.play().catch(() => {});
      });
      if (!playing && !v.paused) v.pause();
      return;
    }
    if (!playing) { if (!v.paused) v.pause(); return; }
    // *pace*: how fast the target itself moves per second of the driving
    // player (a reference lap runs faster where it gains time); on top of
    // that, a tenth of a second behind plays 8 % faster until caught up.
    v.playbackRate = rate * Math.max(0.5, Math.min(1.5, pace)) * (1 + Math.max(-0.25, Math.min(0.25, err * 0.8)));
    if (v.paused && !v.ended) v.play().catch(() => {});
  }

  // ── Drawing ────────────────────────────────────────────────────────────────
  _startLoop() {
    // The clock-driven loop (no video, or while a video is not presenting
    // frames) keeps the time display and gauges current; video frames
    // themselves are drawn from requestVideoFrameCallback.
    const tick = now => {
      if (this._dead) return;
      this._raf = requestAnimationFrame(tick);
      if (!this.clips.length) {
        if (this._playingNoVideo) {
          this._virtT += ((now - (this._lastTick || now)) / 1000) * this.rate;
          if (this._virtT >= this._end()) { this._virtT = this._end(); this._playingNoVideo = false; this._updateButtons(); }
          this._draw();
        }
        this._lastTick = now;
      } else if (!this._vid().requestVideoFrameCallback && this.isPlaying()) {
        this._draw();
      }
    };
    this._raf = requestAnimationFrame(tick);
    this._draw();
  }

  /** Draw on every frame the active video presents, at that frame's time. */
  _watchFrames() {
    const i = this._active, v = this.videos[i];
    if (!v.requestVideoFrameCallback || this._vfc[i] != null) return;
    const cb = (_now, meta) => {
      this._vfc[i] = null;
      if (this._dead) return;
      if (i === this._active) {
        const ci = this._clipOf[i];
        this._draw((this.clips[ci]?.start || 0) + meta.mediaTime);
        this._vfc[i] = v.requestVideoFrameCallback(cb);
      }
    };
    this._vfc[i] = v.requestVideoFrameCallback(cb);
  }

  _buildGauges() {
    // All gauges go on one canvas over the video: every canvas the page
    // updates per frame has a fixed compositing cost, which with one canvas
    // per gauge (as in the editor) cost a frame in three at 2x.
    this._gaugeEls = (this.layout.gauges || []).filter(g =>
      // Video gauges (second camera / reference video) are not played here yet.
      g.visible !== false && g.type !== 'Video' && OverlayPlayer.RENDERERS[g.type]
    ).map(g => ({ g, x: 0, y: 0, w: 0, h: 0 }));
  }

  _buildLapMarks() {
    const box = this.root.querySelector('.op-seek-laps');
    const end = this._end() || 1;
    box.innerHTML = this.laps.map((l, k) => {
      const a = ((l.elapsed_start || 0) + this.offset) / end;
      const b = ((l.elapsed_start || 0) + (l.duration || 0) + this.offset) / end;
      if (b <= 0 || a >= 1) return '';
      const left = Math.max(0, a) * 100, width = (Math.min(1, b) - Math.max(0, a)) * 100;
      const cls = l.is_best ? 'best' : (l.is_outlap || l.is_inlap) ? 'inout' : (k % 2 ? 'odd' : 'even');
      const name = l.is_outlap ? 'Outlap' : l.is_inlap ? 'Inlap' : `Lap ${l.lap_num}`;
      return `<div class="op-seek-lap ${cls}" style="left:${left}%;width:${width}%" title="${name}"></div>`;
    }).join('');
  }

  /** Put *el* (another player, e.g. the reference lap's video) beside the
   *  video, inside this player: the two share the viewport, full screen
   *  included, and the controls stay full width. null removes it. */
  setAside(el) {
    if (this._aside && this._aside !== el) this._aside.remove();
    this._aside = el || null;
    if (el) { el.classList.add('op-aside'); this.viewport.appendChild(el); }
    this._layout();
  }

  /** Fit the stage to the viewport at the video's aspect ratio, and size
   *  the gauge canvases' pixels to the screen's density. */
  _layout() {
    const fullW = this.viewport.clientWidth, vh = this.viewport.clientHeight;
    if (!fullW || !vh) return;
    const GAP = 6;
    const vw = this._aside ? Math.floor((fullW - GAP) / 2) : fullW;
    if (this._aside) {
      Object.assign(this._aside.style, { left: `${vw + GAP}px`, top: '0px', width: `${fullW - vw - GAP}px`, height: `${vh}px` });
    }
    let w = vw, h = vw / this.aspect;
    if (h > vh) { h = vh; w = vh * this.aspect; }
    Object.assign(this.stage.style, {
      width: `${Math.round(w)}px`, height: `${Math.round(h)}px`,
      left: `${Math.round((vw - w) / 2)}px`, top: `${Math.round((vh - h) / 2)}px`,
    });
    const dpr = Math.min(window.devicePixelRatio || 1, OverlayPlayer.maxDpr);
    this._dpr = dpr;
    this._sw = Math.round(w); this._sh = Math.round(h);
    this.gaugeLayer.width  = Math.round(this._sw * dpr);
    this.gaugeLayer.height = Math.round(this._sh * dpr);
    this._blank = true;
    for (const e of this._gaugeEls) {
      e.x = Math.round(e.g.x * w); e.y = Math.round(e.g.y * h);
      e.w = Math.max(16, Math.round(e.g.w * w));
      e.h = Math.max(12, Math.round(e.g.h * h));
    }
    this._draw();
  }

  /** Lap data for *k*, loading it (and the next lap) if needed; null until loaded. */
  _lapData(k) {
    const have = this.lapCache.get(k);
    if (have && !(have instanceof Promise)) return have;
    if (!have && this.loadLap) {
      const p = this.loadLap(k).then(d => {
        if (this._dead || this.lapCache.get(k) !== p) return d;   // destroyed, or reloadLaps()
        this.lapCache.set(k, d || { points: [] });
        this._draw();
        return d;
      }).catch(() => {
        if (this.lapCache.get(k) === p) this.lapCache.set(k, { points: [] });
        return null;
      });
      this.lapCache.set(k, p);
    }
    return null;
  }

  _clearGauges() {
    if (this._blank || !this.gctx) return;
    this.gctx.setTransform(1, 0, 0, 1, 0, 0);
    this.gctx.clearRect(0, 0, this.gaugeLayer.width, this.gaugeLayer.height);
    this._blank = true;
  }

  /** Draw the gauges for timeline time *T* (default: now). */
  _draw(T) {
    if (this._dead) return;
    if (T == null) T = this.currentTime();
    const sessT = T - this.offset;
    const k = this.lapAt(sessT);
    if (k !== this.curLap) {
      this.curLap = k;
      if (k >= 0 && k + 1 < this.laps.length) this._lapData(k + 1);   // preload
      this.onLap?.(k);
    }
    const lap  = k >= 0 ? this._lapData(k) : null;
    const lapT = k >= 0 ? sessT - (this.laps[k].elapsed_start || 0) : 0;
    const idx  = lap?.points?.length ? LiveData.indexAt(lap.points, lapT) : 0;
    this._updateTime(T, k, lapT);
    this.onFrame?.({ T, sessT, lapIdx: k, lapT, idx, lap });
    this._syncLayers(lap, T);

    if (!this.overlayOn || !lap || !lap.points?.length) { this._clearGauges(); return; }
    const s = { ...this.ctx, theme: this.layout.theme || 'Dark', gauges: this.layout.gauges,
                points: lap.points, lats: lap.lats, lons: lap.lons, ref: lap.ref,
                idx, laps: this.laps, lapIdx: k };
    const c = this.gctx, dpr = this._dpr || 1;
    if (!c) return;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.gaugeLayer.width, this.gaugeLayer.height);
    this._blank = false;
    for (const e of this._gaugeEls) {
      if (!e.w) continue;
      const data = LiveData.build(e.g.type, e.g.channel, s, e.g);
      if (!data) continue;
      // Each gauge draws in its own box, as on its own canvas.
      c.save();
      c.setTransform(dpr, 0, 0, dpr, e.x * dpr, e.y * dpr);
      c.beginPath(); c.rect(0, 0, e.w, e.h); c.clip();
      try { OverlayPlayer.RENDERERS[e.g.type](c, data, e.w, e.h); }
      catch (err) { console.error('[OverlayPlayer] gauge', e.g.type, err); }
      c.restore();
    }
  }

  // ── Video gauges ───────────────────────────────────────────────────────────
  _clearLayers() {
    for (const el of this._layerEls.values()) {
      el.pause();
      el.removeAttribute('src');
      el.remove();
    }
    this._layerEls.clear();
  }

  /** Keep each Video gauge's recording in its box at timeline time *T* +
   *  the layer's offset, in the clip that time falls in (the same numbers
   *  the export overlays). */
  _syncLayers(lap, T) {
    const layers = (this.overlayOn && lap?.layers) || [];
    const want = new Set(layers.map(l => l.gauge_idx));
    for (const [k, el] of this._layerEls) {
      if (!want.has(k)) { el.pause(); el.removeAttribute('src'); el.remove(); this._layerEls.delete(k); }
    }
    if (!layers.length) return;
    const playing = this.isPlaying();
    for (const layer of layers) {
      const g = (this.layout.gauges || [])[layer.gauge_idx];
      if (!g || g.visible === false) continue;
      let el = this._layerEls.get(layer.gauge_idx);
      if (!el) {
        el = document.createElement('video');
        el.className = 'op-layer';
        el.muted = true; el.playsInline = true; el.preload = 'auto';
        this.stage.insertBefore(el, this.gaugeLayer);
        this._layerEls.set(layer.gauge_idx, el);
      }
      Object.assign(el.style, { left: `${g.x * 100}%`, top: `${g.y * 100}%`,
                                width: `${g.w * 100}%`, height: `${g.h * 100}%` });
      const t = T + (layer.offset || 0);
      const clip = (layer.clips || []).find(c => t >= c.start && t < c.start + c.duration);
      if (!clip) {
        el.style.visibility = 'hidden';
        if (!el.paused) el.pause();
        continue;
      }
      el.style.visibility = 'visible';
      const url = `http://127.0.0.1:${this.ctx.port}/?f=${encodeURIComponent(clip.path)}`;
      if (el.dataset.src !== url) { el.dataset.src = url; el.src = url; }
      const local = t - clip.start;
      if (el.readyState >= 1 && !el.seeking && Math.abs(el.currentTime - local) > (playing ? 0.25 : 0.04)) {
        el.currentTime = local;
      }
      if (el.playbackRate !== this.rate) el.playbackRate = this.rate;
      if (playing && el.paused) el.play().catch(() => {});
      if (!playing && !el.paused) el.pause();
    }
  }

  // ── Controls ───────────────────────────────────────────────────────────────
  _message(text, show = !!text) {
    this.msgEl.textContent = text || '';
    this.msgEl.classList.toggle('hidden', !show);
  }

  _updateButtons() {
    this._ui.play.textContent = this.isPlaying() ? '❚❚' : '▶';
    this._ui.mute.textContent = this._muted ? '🔇' : '🔊';
  }

  _updateTime(T, k, lapT) {
    const end = this._end() || 1;
    const pct = `${Math.min(100, Math.max(0, (T / end) * 100))}%`;
    const ui = this._ui;
    ui.fill.style.width = pct;
    ui.head.style.left = pct;
    ui.clock.textContent = OverlayPlayer.fmtClock(T);
    const lap = this.laps[k];
    ui.lap.textContent = !lap ? '—'
      : lap.is_outlap ? 'Outlap' : lap.is_inlap ? 'Inlap' : `Lap ${lap.lap_num}`;
    ui.lapTime.textContent = lap ? OverlayPlayer.fmtLap(lapT) : '';
  }

  static fmtClock(t) {
    t = Math.max(0, t || 0);
    const m = Math.floor(t / 60), s = Math.floor(t % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  static fmtLap(t) {
    if (t == null || !isFinite(t)) return '—';
    const neg = t < 0; t = Math.abs(t);
    const m = Math.floor(t / 60), s = (t % 60).toFixed(3).padStart(6, '0');
    return `${neg ? '-' : ''}${m}:${s}`;
  }
}

/** Gauge type -> Canvas renderer, as in the Overlay editor. */
OverlayPlayer.RENDERERS = {
  'Numeric':    (c, d, w, h) => GaugeNumeric.render(c, d, w, h),
  'Info':       (c, d, w, h) => GaugeInfo.render(c, d, w, h),
  'Scoreboard': (c, d, w, h) => GaugeScoreboard.render(c, d, w, h),
  'Bar':        (c, d, w, h) => GaugeBar.render(c, d, w, h),
  'Line':       (c, d, w, h) => GaugeLine.render(c, d, w, h),
  'Delta':      (c, d, w, h) => GaugeDelta.render(c, d, w, h),
  'Compare':    (c, d, w, h) => GaugeCompare.render(c, d, w, h),
  'Multi-Line': (c, d, w, h) => GaugeMultiline.render(c, d, w, h),
  'Splits':     (c, d, w, h) => GaugeSplits.render(c, d, w, h),
  'Sector Bar': (c, d, w, h) => GaugeSectorBar.render(c, d, w, h),
  'Dial':       (c, d, w, h) => GaugeDial.render(c, d, w, h),
  'G-Meter':    (c, d, w, h) => GaugeGmeter.render(c, d, w, h),
  'Lean':       (c, d, w, h) => GaugeLean.render(c, d, w, h),
  'Circuit':    (c, d, w, h) => GaugeMap.render(c, d, w, h),
  'Zoomed':     (c, d, w, h) => GaugeMap.renderZoomed(c, d, w, h),
  'Progress':   (c, d, w, h) => GaugeMap.renderProgress(c, d, w, h),
  'Image':      (c, d, w, h) => GaugeImage.render(c, d, w, h),
};
