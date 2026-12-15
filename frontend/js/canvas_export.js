/**
 * canvas_export.js — the export page: hands frames to drawing workers
 * (PROTOTYPE, see canvas_export.py).
 *
 * Loop: GET /next → a batch of frames → each frame to one of several Web
 * Workers (canvas_export_worker.js), round robin → each worker draws its
 * frame's changed gauges and returns their pixels, run-length encoded →
 * POST /frame. Frames are independent of each other (each carries its
 * gauges' data relative to the export's static data), so workers draw in
 * parallel; Python puts the frames back in order.
 */
(function () {
  const params = new URLSearchParams(location.search);
  const TOKEN = params.get('t') || '';
  const DEBUG = params.get('debug') === '1';
  const N = parseInt(params.get('workers')) ||
            Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 2));

  /** Log *msg* in the app's log; *fatal*: frames will stop coming, so the
   *  export fails now rather than after its wait for them runs out. */
  function report(msg, fatal = false) {
    fetch(`/log?t=${TOKEN}${fatal ? '&fatal=1' : ''}`, { method: 'POST', body: String(msg) }).catch(() => {});
  }

  const stats = { draw: 0, read: 0, encode: 0, bytes: 0, frames: 0 };
  const workers = [];
  for (let i = 0; i < N; i++) {
    const w = new Worker('/js/canvas_export_worker.js');
    w.postMessage({ scripts: window.GAUGE_SCRIPTS });
    w.onmessage = e => {
      const m = e.data;
      if (m.error) { report(m.error); return; }
      for (const k of ['draw', 'read', 'encode']) stats[k] += m.timing[k];
      stats.bytes += m.buf.byteLength; stats.frames++;
      fetch(`/frame?t=${TOKEN}&seq=${m.seq}&k=${m.k}`, { method: 'POST', body: m.buf })
        .catch(err => report(`post failed: ${err}`));
    };
    w.onerror = e => report(`worker error: ${e.message}`, true);
    workers.push(w);
  }
  let next = 0;

  async function loop() {
    for (;;) {
      let msg;
      try {
        const r = await fetch(`/next?t=${TOKEN}`, { cache: 'no-store' });
        msg = await r.json();
      } catch (e) {
        await new Promise(r => setTimeout(r, 1000));   // server gone or busy
        continue;
      }
      if (msg.idle) continue;
      // Every worker needs the job and the static data before its frames;
      // messages to one worker arrive in the order they were sent.
      if (msg.job || msg.static)
        for (const w of workers) w.postMessage({ job: msg.job, static: msg.static });
      msg.frames.forEach((gauges, k) => {
        workers[next].postMessage({ seq: msg.seq, k, gauges });
        next = (next + 1) % workers.length;
      });
      if (DEBUG && stats.frames >= 120) {
        const f = stats.frames;
        report(`TIMING ${N} workers, per frame: draw ${(stats.draw / f).toFixed(1)} ms, read back ` +
               `${(stats.read / f).toFixed(1)} ms, encode ${(stats.encode / f).toFixed(1)} ms, ` +
               `${(stats.bytes / f / 1024).toFixed(0)} KB sent`);
        Object.assign(stats, { draw: 0, read: 0, encode: 0, bytes: 0, frames: 0 });
      }
    }
  }

  window.addEventListener('error', e => report(`page error: ${e.message}`, true));
  loop();
})();
