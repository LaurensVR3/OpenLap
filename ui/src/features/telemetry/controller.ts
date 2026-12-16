/**
 * The Telemetry page's engine: one session played with its overlay
 * (OverlayPlayer), the laps loaded as it plays, each lap's reference data
 * (delta, reference traces, ghost) fetched one request at a time, and the
 * reference lap's own video kept beside the main one at the same place on
 * track. React reads its state from a store; per-frame positions go to
 * frame listeners (cursor, map dots, clock) without re-rendering.
 *
 * Ported from the 0.x Analysis page (frontend/js/pages/analysis.js).
 */
import { createStore } from 'zustand/vanilla';
import { api } from '@/backend/api';
import type { AppConfig, LapInfo, LibrarySession, OverlayLayout, SessionMeta, ChannelInfo } from '@/backend/types';
import { LiveData } from '@/engine/live_data.js';
import { OverlayPlayer } from '@/engine/overlay_player.js';
import { GaugeImage } from '@/engine/gauges/image.js';
import '@/engine/gauges/with_image.js';

export type RefMode = 'none' | 'session_best' | 'session_best_so_far' | 'personal_best' | 'day_best' | 'manual';
export const REF_MODES: RefMode[] = ['none', 'session_best', 'session_best_so_far', 'personal_best', 'day_best', 'manual'];

export interface ManualRef {
  csv: string;
  lapNum: number;
  duration: number | null;
  /** Start of the session it is from, when not this one. */
  when: string | null;
}

export interface RefData {
  ok: true;
  desc: string;
  delta: number[];
  ref: Record<string, number[]>;
  ref_csv: string;
  ref_lap_idx: number | null;
  ref_lap_num: number;
  ref_elapsed_start: number | null;
  sectors: unknown[];
  ref_lats: number[];
  ref_lons: number[];
  ref_duration: number;
}

export type Point = Record<string, number> & { t: number; lat: number; lon: number; speed: number; delta_time: number };

export interface LapData {
  points: Point[];
  lats: number[];
  lons: number[];
  ref: RefData | null;
  refDesc: string;
  /** Metres driven at each sample, or null without usable GPS. */
  dist: Float64Array | null;
  layers: unknown[];
}

export interface Analysis {
  sector_source: 'lines' | 'auto' | 'none';
  laps: { lap_idx: number; sectors: number[] | null; max_speed: number | null; corners: (number | null)[] | null }[];
  best_sectors: (number | null)[];
  theoretical_best: number | null;
  best_lap: number | null;
  corners: { num: number; lat: number; lon: number; [k: string]: unknown }[];
}

export interface Frame {
  T: number;
  sessT: number;
  lapIdx: number;
  lapT: number;
  idx: number;
  lap: LapData | null;
}

export interface TelemetryState {
  csv: string | null;
  loading: boolean;
  laps: LapInfo[];
  analysis: Analysis | null;
  channels: ChannelInfo[];
  meta: Partial<SessionMeta>;
  hasVideo: boolean;
  lapIdx: number;
  /** Bumps when the current lap's data (or its reference) arrives. */
  lapVersion: number;
  refMode: RefMode;
  manualRef: ManualRef | null;
  refVideoOn: boolean;
  /** What the reference video shows: a message instead of video, or ''. */
  refVideoMsg: string;
  playing: boolean;
  rate: number;
  muted: boolean;
  overlayOn: boolean;
  duration: number;
}

const initial: TelemetryState = {
  csv: null, loading: false, laps: [], analysis: null, channels: [], meta: {}, hasVideo: false,
  lapIdx: -1, lapVersion: 0, refMode: 'session_best', manualRef: null, refVideoOn: false, refVideoMsg: '',
  playing: false, rate: 1, muted: false, overlayOn: true, duration: 0,
};

export const timedLap = (l: LapInfo) => !l.is_outlap && !l.is_inlap;

/** Metres driven at each sample (GPS), or null without a usable track. */
export function lapDistance(points: { lat: number; lon: number }[]): Float64Array | null {
  const out = new Float64Array(points.length);
  let d = 0;
  let ok = false;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (a.lat && a.lon && b.lat && b.lon) {
      const R = 6371000, toR = Math.PI / 180;
      const dLat = (b.lat - a.lat) * toR, dLon = (b.lon - a.lon) * toR;
      const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) ** 2;
      d += 2 * R * Math.asin(Math.sqrt(x));
      ok = true;
    }
    out[i] = d;
  }
  return ok && d > 10 ? out : null;
}

/** Sample of *lap* nearest to a place. */
export function nearestSample(lap: LapData, lat: number, lon: number): number {
  let best = -1, bd = Infinity;
  const k = Math.cos((lat * Math.PI) / 180);
  lap.points.forEach((p, i) => {
    if (!p.lat || !p.lon) return;
    const dx = (p.lon - lon) * k, dy = p.lat - lat, d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

/** The overlay shown on the video: the editor's current one, or a preset. */
export function layoutFor(config: AppConfig | undefined, name: string): OverlayLayout {
  const raw = name ? config?.presets?.[name] || config?.overlay : config?.overlay;
  const lay = JSON.parse(JSON.stringify(raw || { gauges: [] })) as OverlayLayout;
  // Older presets name a gauge's type 'style' (app_config normalises the same way).
  for (const g of lay.gauges || []) if (!g.type && (g as { style?: string }).style) g.type = (g as { style?: string }).style!;
  return lay;
}

// The engine is plain JS: typed loosely here.
type Player = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const Engine = OverlayPlayer as unknown as new (root: HTMLElement, opts: Record<string, unknown>) => Player;

export class TelemetryController {
  store = createStore<TelemetryState>(() => ({ ...initial }));
  player: Player | null = null;
  refPlayer: Player | null = null;
  frame: Frame | null = null;
  private frameListeners = new Set<(f: Frame | null) => void>();
  private gen = 0;
  private session: LibrarySession | null = null;
  private sessions: LibrarySession[] = [];
  private config: AppConfig | undefined;
  private layout: OverlayLayout = { gauges: [] } as unknown as OverlayLayout;
  private port = 0;
  private refQueue: Promise<unknown> = Promise.resolve();
  private refSrc: { csv: string; ready: boolean; hasVideo?: boolean } | null = null;
  private root: HTMLElement | null = null;
  private labels: { refLabel: (ref: RefData, sameSession: boolean, when: string) => string; msgs: Record<string, string> } = {
    refLabel: () => '', msgs: {},
  };

  get state() { return this.store.getState(); }
  private set(patch: Partial<TelemetryState>) { this.store.setState(patch); }

  /** Texts the controller shows inside the player (translated by the page). */
  setLabels(labels: TelemetryController['labels']) { this.labels = labels; }

  onFrame(cb: (f: Frame | null) => void) {
    this.frameListeners.add(cb);
    return () => { this.frameListeners.delete(cb); };
  }

  attach(root: HTMLElement) {
    this.root = root;
    (GaugeImage as unknown as { onLoad: (fn: () => void) => void }).onLoad(() => this.redraw());
    this.player = new Engine(root, {
      controls: false,
      onFrame: (f: Frame) => {
        this.frame = f;
        for (const l of this.frameListeners) l(f);
        this.followRef(f);
      },
      onLap: (k: number) => {
        this.set({ lapIdx: k, lapVersion: this.state.lapVersion + 1 });
        this.syncRefSource();
      },
      onState: () => {
        const p = this.player;
        if (!p) return;
        this.set({ playing: p.isPlaying(), rate: p.rate, muted: !!p._muted, overlayOn: p.overlayOn });
      },
    });
    if (this.state.refVideoOn) this.showRefVideo(true);
  }

  detach() {
    this.gen++;
    this.player?.destroy();
    this.player = null;
    this.refPlayer?.destroy();
    this.refPlayer = null;
    this.refSrc = null;
    this.root = null;
    this.frame = null;
  }

  setContext(config: AppConfig | undefined, sessions: LibrarySession[], port: number) {
    this.config = config;
    this.sessions = sessions;
    this.port = port;
  }

  /** Show another overlay. *reload*: refetch the laps' Video gauge
   *  recordings too (they depend on the overlay's Video gauges). */
  setLayout(layout: OverlayLayout, reload = true) {
    this.layout = layout;
    this.player?.setLayout(layout);
    if (reload) this.player?.reloadLaps();
  }

  /** Redraw the gauges as they are (e.g. an image finished loading). */
  redraw() { this.player?._draw(); }

  speedUnit(): string {
    const u = this.config?.speed_unit;
    return u && u !== 'auto' ? u : this.state.meta.speed_unit || 'kmh';
  }

  curLap(): LapData | null {
    const d = this.player?.lapCache.get(this.state.lapIdx);
    return d && !(d instanceof Promise) ? (d as LapData) : null;
  }

  // ── Session ────────────────────────────────────────────────────────────────
  async open(s: LibrarySession, lapIdx: number | null) {
    const gen = ++this.gen;
    this.session = s;
    this.frame = null;
    const csv = s.csv_path;
    this.trackCentre = null;
    this.set({ csv, loading: true, analysis: null, laps: [], lapIdx: -1, hasVideo: s.video_paths.length > 0 });
    const [meta, laps, channels, timeline, port] = await Promise.all([
      api.getSessionMeta(csv).catch(() => ({})),
      api.getLaps(csv).catch(() => []),
      api.getAvailableChannels(csv).catch(() => []),
      s.video_paths.length ? api.getVideoTimeline(s.video_paths).catch(() => null) : null,
      this.port ? this.port : api.getVideoServerPort().catch(() => 0),
    ]);
    if (gen !== this.gen || !this.player) return;
    this.port = port;
    this.set({ meta: meta as Partial<SessionMeta>, laps: laps || [], channels: channels || [] });
    const ctx = {
      speedUnit: this.speedUnit(), extraChannels: channels || [], sessionMeta: meta || {},
      csvPath: csv, csvStart: s.csv_start || null, sessionInfo: this.config?.session_info || {},
      weather: null, port, trackMap: null, layers: [],
    };
    await this.player.load({
      timeline, offset: s.sync_offset ?? 0, laps: laps || [], layout: this.layout, ctx,
      loadLap: (k: number) => this.loadLap(csv, k, gen),
    });
    if (gen !== this.gen) return;
    const hasVideo = !!timeline?.clips?.length;
    this.set({ loading: false, hasVideo, duration: this.player._end() });

    api.getSessionAnalysis(csv).then(a => {
      if (gen !== this.gen) return;
      this.set({ analysis: (a as unknown as Analysis) || null, lapVersion: this.state.lapVersion + 1 });
    }).catch(() => {});

    // Start at the requested lap, else the best one.
    const list = laps || [];
    const want = lapIdx != null && list[lapIdx] && timedLap(list[lapIdx]) ? lapIdx
      : Math.max(0, list.findIndex(l => l.is_best));
    if (list.length) await this.player.gotoLap(want);

    // Weather and the OSM outline arrive later; gauges pick them up.
    const lap0 = (await (this.player?.lapCache.get(want) || this.loadLap(csv, want, gen))) as LapData | null;
    const p0 = lap0?.points.find(p => p.lat && p.lon);
    if (p0 && gen === this.gen) {
      if (s.csv_start) {
        api.getWeather(p0.lat, p0.lon, s.csv_start).then(w => {
          if (gen === this.gen && w?.weather && w.weather !== '—') this.player?.updateCtx({ weather: w });
        }).catch(() => {});
      }
      const lats = lap0!.lats.filter(Boolean), lons = lap0!.lons.filter(Boolean);
      const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
      this.trackCentre = { lat: avg(lats), lon: avg(lons) };
      this.refreshTrackMap();
    }
  }

  private trackCentre: { lat: number; lon: number } | null = null;

  /** Fetch the circuit's OSM outline again (another circuit was chosen). */
  refreshTrackMap() {
    const csv = this.state.csv, gen = this.gen, at = this.trackCentre;
    if (!csv || !at) return;
    api.getTrackMapGeometry(csv, at.lat, at.lon).then(g => {
      if (gen !== this.gen) return;
      this.player?.updateCtx({ trackMap: (g as { lats?: number[] })?.lats?.length ? g : null });
    }).catch(() => {});
  }

  /** One lap's samples and distance trace; its reference data follows. */
  private async loadLap(csv: string, k: number, gen: number): Promise<LapData | null> {
    const pts = (await api.loadLapHistory(csv, k).catch(() => [])) as unknown as Point[];
    if (gen !== this.gen) return null;
    const points = pts || [];
    for (const p of points) p.delta_time = 0;
    const lap: LapData = {
      points, lats: points.map(p => p.lat), lons: points.map(p => p.lon),
      ref: null, refDesc: '', dist: lapDistance(points), layers: [],
    };
    this.loadLayers(csv, k).then(layers => {
      if (gen !== this.gen || !layers.length) return;
      lap.layers = layers;
      if (this.player?.lapCache.get(k) === lap) this.player._draw();
    });
    if (k === this.state.lapIdx) setTimeout(() => this.bump(), 0);
    this.loadRef(csv, k, lap, gen);
    return lap;
  }

  private bump() { this.set({ lapVersion: this.state.lapVersion + 1 }); }

  private async loadLayers(csv: string, k: number): Promise<unknown[]> {
    if (!(this.layout?.gauges || []).some(g => g.type === 'Video' && g.visible !== false)) return [];
    const { refMode, manualRef } = this.state;
    const lay = { ...this.layout, ref_mode: refMode, ref_lap_csv_path: manualRef?.csv || '', ref_lap_num: manualRef?.lapNum || 0 };
    const layers = await api.getVideoLayers(csv, k, lay).catch(() => []);
    return Array.isArray(layers) ? layers : [];
  }

  private async loadRef(csv: string, k: number, lap: LapData, gen: number) {
    const mode = this.state.refMode, man = this.state.manualRef;
    if (mode === 'none' || (mode === 'manual' && !man)) return;
    // One request at a time: the first finds the reference lap and the
    // backend remembers it for the rest.
    const still = () => gen === this.gen && mode === this.state.refMode && man === this.state.manualRef;
    const ask = () => (still()
      ? api.getReferencePreview(csv, k, mode, man?.csv || '', man?.lapNum || 0).catch(() => null)
      : null);
    const job = this.refQueue.then(ask);
    this.refQueue = job.catch(() => null);
    const ref = (await job) as (RefData | { ok: false; desc: string }) | null;
    if (!still()) return;
    lap.ref = ref?.ok ? (ref as RefData) : null;
    lap.refDesc = ref?.desc || '';
    lap.points.forEach((p, i) => { p.delta_time = lap.ref?.delta?.[i] ?? 0; });
    if (this.player?.lapCache.get(k) === lap) {
      this.player._draw();
      if (k === this.state.lapIdx) { this.bump(); this.syncRefSource(); }
    }
  }

  // ── Reference ──────────────────────────────────────────────────────────────
  setRefMode(mode: RefMode, manual: ManualRef | null = null) {
    this.set({ refMode: mode, manualRef: mode === 'manual' ? manual : null });
    this.player?.reloadLaps();
    this.bump();
    this.syncRefSource();
  }

  /** Compare with lap *k* of the session playing. */
  useLapAsRef(k: number) {
    const l = this.state.laps[k];
    if (!l || !timedLap(l) || !this.session) return;
    this.setRefMode('manual', { csv: this.session.csv_path, lapNum: l.lap_num, duration: l.duration, when: null });
  }

  showRefVideo(on: boolean) {
    this.set({ refVideoOn: on });
    const p = this.player;
    if (!p) return;
    if (on && !this.refPlayer) {
      // Inside the main player, beside its video: they share its viewport
      // (and full screen), and its controls drive both.
      const box = document.createElement('div');
      box.className = 'an-refplayer';
      p.setAside(box);
      this.refPlayer = new Engine(box, { controls: false });
      this.refPlayer._muted = true;
      this.refSrc = null;
    }
    if (!on && this.refPlayer) {
      this.refPlayer.destroy();
      this.refPlayer = null;
      this.refSrc = null;
      p.setAside(null);
    }
    this.syncRefSource();
  }

  private refMsg(key: string, show = true) {
    this.refPlayer?._message(key ? this.labels.msgs[key] || key : '', show && !!key);
  }

  /** Load the reference lap's recording into the reference player when the
   *  lap being compared with changes. */
  private async syncRefSource() {
    if (!this.refPlayer) return;
    const ref = this.curLap()?.ref;
    if (!ref || !ref.ref_csv) {
      this.refPlayer.setLabel('');
      this.refMsg(this.state.refMode === 'none' ? 'chooseRef' : 'noRefLap');
      return;
    }
    if (this.refSrc && this.refSrc.csv === ref.ref_csv) {
      if (this.refSrc.ready) {
        this.refMsg(this.refSrc.hasVideo ? '' : 'refNoVideo', !this.refSrc.hasVideo);
        this.labelRef(ref);
      }
      return;
    }
    const csv = ref.ref_csv;
    this.refSrc = { csv, ready: false };
    const s = this.sessions.find(x => x.csv_path === csv) || (csv === this.session?.csv_path ? this.session : null);
    const paths = s?.video_paths || [];
    const timeline = paths.length ? await api.getVideoTimeline(paths).catch(() => null) : null;
    if (!this.refPlayer || this.refSrc?.csv !== csv) return;
    await this.refPlayer.load({ timeline, offset: s?.sync_offset ?? 0, laps: [], layout: { gauges: [] }, ctx: { port: this.port }, loadLap: null });
    if (!this.refPlayer || this.refSrc?.csv !== csv) return;
    this.refPlayer._muted = true;
    this.refPlayer.videos.forEach((v: HTMLVideoElement) => { v.muted = true; });
    const has = !!timeline?.clips?.length;
    this.refSrc = { csv, ready: true, hasVideo: has };
    this.refMsg(has ? '' : 'refNoVideo', !has);
    this.labelRef(ref);
    if (this.frame) this.followRef(this.frame);
  }

  private labelRef(ref: RefData) {
    const s = this.sessions.find(x => x.csv_path === ref.ref_csv);
    const same = ref.ref_csv === this.session?.csv_path;
    this.refPlayer?.setLabel(this.labels.refLabel(ref, same, s?.csv_start || ''));
  }

  /** Keep the reference video at the same place on track as the main one:
   *  reference time = lap time − delta at that point. */
  private followRef(f: Frame) {
    const rp = this.refPlayer;
    if (!rp || !this.refSrc?.ready || !this.refSrc.hasVideo) return;
    const ref = f.lap?.ref;
    if (!ref || ref.ref_csv !== this.refSrc.csv || ref.ref_elapsed_start == null || f.lapIdx < 0 || !f.lap) {
      if (rp.isPlaying()) rp.pause();
      return;
    }
    const p = LiveData.pointAt(f.lap.points, f.idx) as Point;
    const refT = Math.max(0, Math.min(ref.ref_duration || 0, f.lapT - (p.delta_time || 0)));
    // Two high-resolution videos decoding at once only keep up at normal
    // speed: faster, the reference holds still and catches up on pause.
    const rate = this.player?.rate || 1;
    const playing = !!this.player?.isPlaying() && rate <= 1;
    if (!playing && this.player?.isPlaying()) {
      if (rp.isPlaying()) rp.pause();
      this.refMsg('refAt1x');
      return;
    }
    rp._message('', false);
    const pts = f.lap.points, i = Math.floor(f.idx);
    const a = pts[Math.max(0, i - 3)], b = pts[Math.min(pts.length - 1, i + 4)];
    const pace = a && b && b.t > a.t ? 1 - ((b.delta_time || 0) - (a.delta_time || 0)) / (b.t - a.t) : 1;
    rp.follow(rp.offset + ref.ref_elapsed_start + refT, playing, rate, pace);
  }

  // ── Transport (for the page's controls and keys) ───────────────────────────
  toggle() { this.player?.toggle(); }
  seek(T: number) { this.player?.seek(T); }
  seekSession(t: number) { this.player?.seekSession(t); }
  /** Seek to lap time *t* of the lap playing. */
  seekLapTime(t: number) {
    const k = this.state.lapIdx;
    const l = this.state.laps[k];
    if (l) this.player?.seekSession((l.elapsed_start || 0) + t);
  }
  step(n: number) { this.player?.step(n); }
  jump(secs: number) { if (this.player) this.player.seek(this.player.currentTime() + secs); }
  gotoLap(k: number) { this.player?.gotoLap(k); }
  prevLap() { if (this.player) this.player.gotoLap(this.player._lapForNav() - 1); }
  nextLap() { if (this.player) this.player.gotoLap(this.player._lapForNav() + 1); }
  setRate(r: number) { this.player?.setRate(r); }
  toggleMute() { this.player?.toggleMute(); }
  setOverlay(on: boolean) { this.player?.setOverlay(on); }
  end(): number { return this.player?._end() || 0; }
  offset(): number { return this.player?.offset || 0; }
  currentTime(): number { return this.player?.currentTime() || 0; }
  get rootEl() { return this.root; }
}
