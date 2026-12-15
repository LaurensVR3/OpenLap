/**
 * canvas_export_worker.js — draws export frames (PROTOTYPE, see
 * canvas_export.py and canvas_export.js).
 *
 * Messages in:
 *   {scripts}            the gauge renderer scripts to load (once)
 *   {job, static}        a new export's tiles, and/or gauges' full data
 *   {seq, k, gauges}     one frame: [{idx, d}], d = keys differing from static
 * Message out per frame: {seq, k, buf, timing}, buf = uint32 header
 *   [n, idx0, words0, ...] + each drawn gauge's runs [count, rgba, ...].
 */
let tiles = {};     // gauge idx → {w, h, ctx, rle}
let statics = {};   // gauge idx → {type, d}

const RENDERERS = {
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
};

/** Runs of identical pixels: [count, rgba, count, rgba, ...] (rgba as the
 *  4 bytes read little-endian). Returns the number of words used. */
function encodeRuns(px, out) {
  const n = px.length;
  let o = 0, prev = px[0], run = 1;
  for (let i = 1; i < n; i++) {
    const v = px[i];
    if (v === prev) { run++; continue; }
    out[o++] = run; out[o++] = prev;
    prev = v; run = 1;
  }
  out[o++] = run; out[o++] = prev;
  return o;
}

function drawFrame(gauges) {
  const timing = { draw: 0, read: 0, encode: 0 };
  const parts = [];
  for (const g of gauges) {
    const t = tiles[g.idx], s = statics[g.idx];
    if (!t || !s) continue;
    const d = Object.assign({}, s.d, g.d);
    let a = performance.now();
    t.ctx.clearRect(0, 0, t.w, t.h);
    try {
      RENDERERS[s.type]?.(t.ctx, d, t.w, t.h);
    } catch (e) {
      postMessage({ error: `${s.type}: ${e && e.stack || e}` });
    }
    let b = performance.now(); timing.draw += b - a;
    const px = new Uint32Array(t.ctx.getImageData(0, 0, t.w, t.h).data.buffer);
    a = performance.now(); timing.read += a - b;
    const words = encodeRuns(px, t.rle);
    timing.encode += performance.now() - a;
    parts.push([g.idx, words, t.rle]);
  }
  const total = 1 + 2 * parts.length + parts.reduce((s, p) => s + p[1], 0);
  const out = new Uint32Array(total);
  out[0] = parts.length;
  let pos = 1 + 2 * parts.length;
  parts.forEach(([idx, words, rle], i) => {
    out[1 + 2 * i] = idx; out[2 + 2 * i] = words;
    out.set(rle.subarray(0, words), pos);
    pos += words;
  });
  return { buf: out.buffer, timing };
}

onmessage = e => {
  const m = e.data;
  if (m.scripts) { importScripts(...m.scripts); return; }
  if (m.job) {
    tiles = {}; statics = {};
    for (const t of m.job.tiles) {
      const canvas = new OffscreenCanvas(t.w, t.h);
      // willReadFrequently: drawn on the CPU, so reading it back every
      // frame is a copy rather than a GPU round trip.
      tiles[t.idx] = { w: t.w, h: t.h,
                       ctx: canvas.getContext('2d', { willReadFrequently: true }),
                       rle: new Uint32Array(2 * t.w * t.h + 2) };
    }
  }
  if (m.static) Object.assign(statics, m.static);
  if (m.gauges) {
    const { buf, timing } = drawFrame(m.gauges);
    postMessage({ seq: m.seq, k: m.k, buf, timing }, [buf]);
  }
};
