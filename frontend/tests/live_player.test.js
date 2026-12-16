/**
 * live_data.js (what gauges show, interpolated between samples) and
 * overlay_player.js (the session timeline: clips, laps, sync offset).
 */
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { loadLiveData } from './helpers.js';

const JS_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../js');

function loadPlayer() {
  const code = readFileSync(resolve(JS_ROOT, 'overlay_player.js'), 'utf8');
  return new Function(`${code}; return OverlayPlayer;`)();
}

// Four samples at 25 Hz: speed climbs 10 km/h per sample, gear steps up.
const PTS = [
  { t: 0.00, speed: 100, gx: 0.0, gy: 0.0, lat: 50.0000, lon: 5.0000, gear: 3, delta_time: 0 },
  { t: 0.04, speed: 110, gx: 0.2, gy: 0.4, lat: 50.0001, lon: 5.0002, gear: 3, delta_time: 0.1 },
  { t: 0.08, speed: 120, gx: 0.4, gy: 0.8, lat: 50.0002, lon: 5.0004, gear: 4, delta_time: 0.2 },
  { t: 0.12, speed: 130, gx: 0.6, gy: 1.2, lat: 50.0003, lon: 5.0006, gear: 4, delta_time: 0.3 },
];

describe('LiveData', () => {
  const LiveData = loadLiveData();
  const state = idx => ({ points: PTS, lats: PTS.map(p => p.lat), lons: PTS.map(p => p.lon),
                          idx, laps: [{ lap_num: 1, duration: 60 }], lapIdx: 0, speedUnit: 'kmh' });

  it('finds the fractional sample index of a lap time', () => {
    expect(LiveData.indexAt(PTS, 0.06)).toBeCloseTo(1.5);
    expect(LiveData.indexAt(PTS, -1)).toBe(0);
    expect(LiveData.indexAt(PTS, 9)).toBe(3);
    expect(LiveData.indexAt(PTS, 0.08)).toBeCloseTo(2);
  });

  it('interpolates numbers between samples but never a stepped channel like gear', () => {
    const p = LiveData.pointAt(PTS, 1.25);
    expect(p.speed).toBeCloseTo(112.5);
    expect(p.gear).toBe(3);
    expect(LiveData.pointAt(PTS, 1.75).gear).toBe(4);
    expect(LiveData.pointAt(PTS, 2)).toBe(PTS[2]);   // an integer index is that sample
  });

  it('gives a gauge the value between samples, with its history ending there', () => {
    const d = LiveData.build('Numeric', 'speed', state(1.5), { type: 'Numeric', channel: 'speed' });
    expect(d.value).toBeCloseTo(115);
    expect(d.history_vals[d.history_vals.length - 1]).toBeCloseTo(115);
    expect(d.history_vals.slice(0, -1)).toEqual([100, 110]);
  });

  it('places the map dot between samples, and keeps the whole-sample index for the driven path', () => {
    const d = LiveData.build('Circuit', '', state(2.5), { type: 'Circuit' });
    expect(d.cur_idx).toBe(2);
    expect(d.cur_lat).toBeCloseTo(50.00025);
    expect(d.cur_lon).toBeCloseTo(5.0005);
  });

  it('runs the lap clock smoothly between samples', () => {
    const d = LiveData.build('Scoreboard', '', state(0.5), { type: 'Scoreboard' });
    expect(d.lap_elapsed).toBeCloseTo(0.02);
  });

  it('returns null without telemetry, so the editor can show sample data', () => {
    expect(LiveData.build('Numeric', 'speed', { points: [] }, null)).toBeNull();
  });

  it("compares a logger's own channel with the reference lap's, when it recorded it", () => {
    const pts = PTS.map((p, i) => ({ ...p, water_temp: 60 + i }));
    const ref = { ref: { speed: [1, 2, 3, 4], water_temp: [50, 51, 52, 53] } };
    const s = { ...state(2), points: pts, ref, extraChannels: [{ key: 'water_temp', label: 'Water' }] };
    const one = LiveData.build('Line', 'water_temp', s, { type: 'Line', channel: 'water_temp' });
    expect(one.ref_history_vals).toEqual([50, 51, 52]);
    const multi = LiveData.build('Multi-Line', '', s, { type: 'Multi-Line', multi_channels: ['water_temp'] });
    expect(multi.multi_channels[0].ref_values).toEqual([50, 51, 52]);
    const none = LiveData.build('Line', 'water_temp', { ...s, ref: { ref: { speed: [1, 2, 3, 4] } } },
                               { type: 'Line', channel: 'water_temp' });
    expect(none.ref_history_vals).toEqual([]);
  });

  it('converts speed to the display unit', () => {
    const d = LiveData.build('Numeric', 'speed', { ...state(0), speedUnit: 'mph' }, null);
    expect(d.value).toBeCloseTo(62.1371);
    expect(d.unit).toBe('mph');
  });
});

describe('OverlayPlayer timeline', () => {
  let OverlayPlayer, root;
  beforeEach(() => {
    loadLiveData();
    OverlayPlayer = loadPlayer();
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    HTMLCanvasElement.prototype.getContext = () => null;
    HTMLMediaElement.prototype.pause = () => {};
    HTMLMediaElement.prototype.load = () => {};
    root = document.createElement('div');
    document.body.appendChild(root);
  });
  afterEach(() => root.remove());

  const LAPS = [
    { lap_num: 0, elapsed_start: 0,  duration: 20, is_outlap: true },
    { lap_num: 1, elapsed_start: 20, duration: 60 },
    { lap_num: 2, elapsed_start: 80, duration: 58 },
  ];

  it('knows which lap a session time falls in, and when it is outside them all', () => {
    const p = new OverlayPlayer(root);
    p.laps = LAPS;
    expect(p.lapAt(-1)).toBe(-1);
    expect(p.lapAt(0)).toBe(0);
    expect(p.lapAt(19.99)).toBe(0);
    expect(p.lapAt(20)).toBe(1);
    expect(p.lapAt(137.9)).toBe(2);
    expect(p.lapAt(200)).toBe(-1);
    p.destroy();
  });

  it('finds the clip a timeline time is in, clips laid end to end', () => {
    const p = new OverlayPlayer(root);
    p.clips = [{ start: 0, duration: 409.1 }, { start: 409.1, duration: 409.2 }, { start: 818.3, duration: 157 }];
    expect(p._clipIndexAt(0)).toBe(0);
    expect(p._clipIndexAt(409.09)).toBe(0);
    expect(p._clipIndexAt(409.1)).toBe(1);
    expect(p._clipIndexAt(900)).toBe(2);
    p.destroy();
  });

  it('without a video, plays the laps on a clock and lands just inside a lap', async () => {
    const p = new OverlayPlayer(root);
    const seen = [];
    await p.load({ timeline: { clips: [], duration: 0 }, offset: 5, laps: LAPS,
                   layout: { gauges: [] }, ctx: {}, loadLap: async () => ({ points: PTS }) });
    p.onFrame = f => seen.push(f);
    expect(p.offset).toBe(0);            // no video: no sync offset to apply
    expect(p._end()).toBe(138);
    await p.gotoLap(2);
    const f = seen[seen.length - 1];
    expect(f.lapIdx).toBe(2);
    expect(f.lapT).toBeGreaterThan(0);
    expect(f.lapT).toBeLessThan(0.05);
    p.destroy();
  });

  /** A player whose active video is a stub at *now* seconds, playing or not. */
  function following(now, paused = false) {
    const p = new OverlayPlayer(root, { controls: false });
    p.clips = [{ start: 0, duration: 100, fps: 30 }];
    p._clipOf = [0, -1];
    p.duration = 100;
    const v = p.videos[0];
    Object.defineProperty(v, 'currentTime', { value: now, writable: true, configurable: true });
    Object.defineProperty(v, 'paused', { get: () => paused, configurable: true });
    v.play = () => { paused = false; return Promise.resolve(); };
    v.pause = () => { paused = true; };
    p.seeks = [];
    p.seek = T => { p.seeks.push(T); return Promise.resolve(); };
    return p;
  }

  it('follows a small lead by playing a little faster, at the pace it is told', () => {
    const p = following(10.0);
    p.follow(10.1, true, 1, 1);         // 0.1 s behind
    expect(p.seeks).toEqual([]);
    expect(p.videos[0].playbackRate).toBeCloseTo(1.08);
    p.follow(10.0, true, 0.5, 0.9);     // on time, target moving at 0.9x of a 0.5x player
    expect(p.videos[0].playbackRate).toBeCloseTo(0.45);
    p.destroy();
  });

  it('seeks instead when far off, and shows the exact frame when paused', () => {
    const p = following(10.0);
    p.follow(12.0, true, 1);
    expect(p.seeks).toEqual([12.0]);
    const q = following(10.0, true);
    q.follow(10.1, false);
    expect(q.seeks).toEqual([10.1]);
    q.destroy();
    p.destroy();
  });

  it('can hold another player beside its video, and has no controls when driven', () => {
    const p = new OverlayPlayer(root);
    const side = document.createElement('div');
    p.setAside(side);
    expect(side.parentElement).toBe(p.viewport);
    expect(side.classList.contains('op-aside')).toBe(true);
    p.setAside(null);
    expect(side.isConnected).toBe(false);
    const q = new OverlayPlayer(document.createElement('div'), { controls: false });
    expect(q.root.classList.contains('op-nobar')).toBe(true);
    p.destroy(); q.destroy();
  });
});

describe('OverlayPlayer Video gauges', () => {
  let OverlayPlayer, root;
  beforeEach(() => {
    loadLiveData();
    OverlayPlayer = loadPlayer();
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    HTMLCanvasElement.prototype.getContext = () => null;
    HTMLMediaElement.prototype.pause = () => {};
    HTMLMediaElement.prototype.load = () => {};
    HTMLMediaElement.prototype.play = () => Promise.resolve();
    root = document.createElement('div');
    document.body.appendChild(root);
  });
  afterEach(() => root.remove());

  it("shows a Video gauge's recording in its box, in the clip main time + offset falls in", async () => {
    const p = new OverlayPlayer(root);
    const layout = { gauges: [{ type: 'Video', x: 0.6, y: 0.1, w: 0.3, h: 0.25, video_source: 'camera' }] };
    const layers = [{ gauge_idx: 0, offset: -5, clips: [{ path: 'C:/cam/a.mp4', start: 0, duration: 30 },
                                                       { path: 'C:/cam/b.mp4', start: 30, duration: 30 }] }];
    await p.load({ timeline: { clips: [], duration: 0 }, laps: [{ lap_num: 1, elapsed_start: 0, duration: 60 }],
                   layout, ctx: { port: 1234 }, loadLap: async () => ({ points: PTS, layers }) });
    await p.gotoLap(0);
    await new Promise(r => setTimeout(r, 0));
    p._virtT = 40; p._draw();                     // layer time 35: second clip
    const el = root.querySelector('video.op-layer');
    expect(el).not.toBeNull();
    expect(el.style.left).toBe('60%');
    expect(el.style.width).toBe('30%');
    expect(decodeURIComponent(el.dataset.src)).toContain('C:/cam/b.mp4');
    p._virtT = 2; p._draw();                      // layer time -3: before the recording
    expect(el.style.visibility).toBe('hidden');
    p.setOverlay(false);                          // gauges off: no layer either
    expect(root.querySelector('video.op-layer')).toBeNull();
    p.destroy();
  });
});
