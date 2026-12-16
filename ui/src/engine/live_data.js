/**
 * live_data.js — what each gauge shows at a moment of a lap, from real
 * telemetry. Shared by the Overlay editor's preview and the Analysis
 * page's player, so both show exactly the same numbers.
 *
 * The moment is a *fractional* sample index: 12.4 means 40 % of the way
 * from sample 12 to sample 13. Values are interpolated between the two, so
 * gauges move smoothly at the video's frame rate instead of stepping at the
 * logger's (a 25 Hz RaceBox stepped visibly on 60 fps video). An integer
 * index gives exactly that sample, as before.
 *
 * Mirrors overlay_worker / gauge_channels on the export side: same channel
 * table, bounds, history window and reference-lap data.
 *
 * build(type, channel, s, gauge) takes everything it needs in *s*:
 *   points      lap samples [{t, speed, gx, gy, rpm, alt, lat, lon, lean, gear,
 *               delta_time, ...extra channels}], t = seconds into the lap
 *   lats, lons  the lap's GPS track (map gauges)
 *   idx         fractional sample index of the moment to show
 *   laps        the session's laps (get_laps); lapIdx: the lap shown
 *   ref         get_reference_preview result for this lap, or null
 *   theme, speedUnit ('kmh'|'mph'|'ms'), extraChannels (get_available_channels)
 *   sessionMeta (get_session_meta), csvPath, csvStart, sessionInfo (config)
 *   weather {weather, wind} | null, port (local file server), trackMap
 *   gauges (layout.gauges), layers (Video gauge sources, get_video_layers)
 * and returns the gauge's data dict, or null when there is no telemetry
 * (the editor then shows its sample data).
 */
export const LiveData = (() => {
  // Gauges show the same span of history in the preview and the export —
  // mirrors HISTORY_WINDOW_S / HISTORY_POINTS in gauge_channels.py.
  const HISTORY_WINDOW_S = 4.0;
  const HISTORY_POINTS   = 120;

  // Speed unit conversion (mirrors units.py on the Python side).
  const KMH_PER_UNIT      = { kmh: 1.0, mph: 0.621371, ms: 0.277778 };
  const SPEED_UNIT_LABELS = { kmh: 'km/h', mph: 'mph', ms: 'm/s' };
  function kmhToUnit(v, unit) { return v * (KMH_PER_UNIT[unit] ?? 1.0); }

  // Channels that jump between values rather than move: never interpolated.
  const STEP_KEYS = new Set(['gear', 'lap', 'lap_num']);

  /** Labels and bounds per channel, mirroring gauge_channels.GAUGE_CHANNELS,
   *  so a gauge scales the same in the preview as in the export. 'speed'
   *  bounds and unit depend on the display unit. */
  function fields(effUnit) {
    return {
      speed:       { key:'speed',       label:'Speed',    unit:SPEED_UNIT_LABELS[effUnit], min:kmhToUnit(0, effUnit), max:kmhToUnit(250, effUnit), sym:false },
      gforce_lon:  { key:'gx',          label:'Long G',   unit:'G',    min:-3,  max:3,     sym:true  },
      gforce_lat:  { key:'gy',          label:'Lat G',    unit:'G',    min:-3,  max:3,     sym:true  },
      rpm:         { key:'rpm',         label:'RPM',      unit:'rpm',  min:0,   max:14000, sym:false },
      exhaust_temp:{ key:'exhaust_temp',label:'Exhaust Temp', unit:'°C', min:0, max:900,   sym:false },
      altitude:    { key:'alt',         label:'Altitude', unit:'m',    min:0,   max:1000,  sym:false },
      lean:        { key:'lean',        label:'Lean',     unit:'°',    min:-60, max:60,    sym:true  },
      lap_time:    { key:'t',           label:'Lap Time', unit:'',     min:0,   max:120,   sym:false },
      delta_time:  { key:'delta_time',  label:'Delta',    unit:'s',    min:-30, max:30,    sym:true  },
      gear:        { key:'gear',        label:'Gear',     unit:'',     min:0,   max:6,     sym:false },
    };
  }

  /** Fractional sample index at lap time *t* (seconds into the lap),
   *  clamped to the lap. Binary search, then linear between samples. */
  function indexAt(points, t) {
    const n = points?.length || 0;
    if (!n) return 0;
    if (!(t > points[0].t)) return 0;
    if (t >= points[n - 1].t) return n - 1;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (points[mid].t <= t) lo = mid; else hi = mid;
    }
    const t0 = points[lo].t, t1 = points[hi].t;
    return t1 > t0 ? lo + (t - t0) / (t1 - t0) : lo;
  }

  /** The sample at fractional index *f*: numbers interpolated, everything
   *  else (and stepped channels like gear) from the nearer sample. */
  let _memo = { points: null, f: NaN, p: null };
  function pointAt(points, f) {
    const n = points.length;
    if (!(f > 0)) return points[0];
    if (f >= n - 1) return points[n - 1];
    const i = Math.floor(f), a = f - i;
    if (a === 0) return points[i];
    if (_memo.points === points && _memo.f === f) return _memo.p;
    const p0 = points[i], p1 = points[i + 1], out = {};
    for (const k in p0) {
      const v0 = p0[k], v1 = p1[k];
      out[k] = (typeof v0 === 'number' && typeof v1 === 'number' && !STEP_KEYS.has(k))
        ? v0 + (v1 - v0) * a
        : (a < 0.5 ? v0 : v1);
    }
    _memo = { points, f, p: out };
    return out;
  }

  /** Indices of the samples in the history window ending at sample *idx*,
   *  thinned evenly to at most HISTORY_POINTS, newest always included. */
  function historyIdx(points, idx) {
    const tNow = points[idx].t;
    let j = idx;
    while (j > 0 && points[j - 1].t >= tNow - HISTORY_WINDOW_S) j--;
    const n = idx - j + 1;
    if (n <= HISTORY_POINTS) return Array.from({ length: n }, (_, k) => j + k);
    const step = (n - 1) / (HISTORY_POINTS - 1);
    return Array.from({ length: HISTORY_POINTS }, (_, k) => j + Math.round(k * step));
  }

  /** Value of a per-sample array at fractional index *f*. */
  function arrAt(arr, f) {
    if (!arr || !arr.length) return 0;
    const i = Math.max(0, Math.min(arr.length - 1, Math.floor(f)));
    const a = f - i, v0 = arr[i] ?? 0;
    if (!(a > 0) || i + 1 >= arr.length) return v0;
    return v0 + ((arr[i + 1] ?? 0) - v0) * a;
  }

  /** Display range for a dynamic channel: the session-wide range from
   *  getAvailableChannels (channel_discovery.channel_ranges), falling back to
   *  the visible history only when the backend gave none. */
  function extraRange(meta, histVals, curVal) {
    if (meta && meta.min != null && meta.max != null) return [meta.min, meta.max];
    const lo = Math.min(...histVals, curVal);
    const hi = Math.max(...histVals, curVal);
    const pad = (hi - lo) * 0.1 || 1;
    return [lo - pad, hi + pad];
  }

  /** Sector splits vs the reference, each marked done once the lap has
   *  passed its boundary — as overlay_worker does per frame. */
  function sectorsAt(ref, t) {
    return (ref?.sectors || []).map(sec => ({
      ...sec,
      boundary_elapsed: sec.boundary_elapsed ?? Infinity,
      done: !!sec.done && sec.boundary_elapsed != null && sec.boundary_elapsed <= t,
    }));
  }

  function build(type, channel, s, gauge = null) {
    const points = s.points;
    if (!points || !points.length) return null;
    const theme = s.theme || 'Dark';
    if (type === 'G-Meter') channel = 'g_meter';   // fixed by the type itself
    const base  = { theme, channel };
    const f     = Math.max(0, Math.min(s.idx || 0, points.length - 1));
    const i     = Math.floor(f);
    const frac  = f - i;
    const p     = pointAt(points, f);
    const hIdx  = historyIdx(points, i);
    const hist  = hIdx.map(k => points[k]);
    if (frac > 0) hist.push(p);   // the history ends where the gauge's value is
    const refHist = (key, factor = 1.0) => {
      const arr = s.ref?.ref?.[key];
      if (!arr) return [];
      const out = hIdx.map(k => (arr[k] ?? 0) * factor);
      if (frac > 0) out.push(arrAt(arr, f) * factor);
      return out;
    };

    if (type === 'Progress') {
      return { theme, lats: s.lats || [], lons: s.lons || [], cur_idx: f };
    }
    if (type === 'Video') {
      const gi = (s.gauges || []).indexOf(gauge);
      return { theme, video_source: gauge?.video_source || 'camera',
               available: (s.layers || []).some(l => l.gauge_idx === gi) };
    }
    if (type === 'Circuit' || type === 'Zoomed') {
      const osmOn   = gauge?.track_map_enabled !== false;
      const refLats = s.ref?.ref_lats || [];
      const refLons = s.ref?.ref_lons || [];
      const refDur  = s.ref?.ref_duration || 0;
      // Ghost dot: where the reference lap was at this lap time (overlay_worker).
      const refF    = refLats.length && refDur > 0
        ? Math.min(1, Math.max(0, p.t / refDur)) * (refLats.length - 1) : 0;
      const tm = (osmOn && s.trackMap) ? s.trackMap : null;
      return {
        theme,
        lats: s.lats || [], lons: s.lons || [], cur_idx: i,
        // Exact position between samples, so the dot glides.
        cur_lat: p.lat, cur_lon: p.lon,
        zoom_radius_m:  gauge?.zoom_radius_m ?? 150,
        show_ref:       gauge?.show_ref !== false,
        ref_lats: refLats, ref_lons: refLons, ref_cur_idx: Math.round(refF),
        ref_cur_lat: refLats.length ? arrAt(refLats, refF) : null,
        ref_cur_lon: refLons.length ? arrAt(refLons, refF) : null,
        track_map_lats:  tm ? (tm.lats  || []) : [],
        track_map_lons:  tm ? (tm.lons  || []) : [],
        track_map_areas: tm ? (tm.areas || []) : [],
      };
    }
    if (type === 'G-Meter') {
      return {
        theme, channel,
        value:        p.gx ?? 0,
        value_gy:     p.gy ?? 0,
        history_vals: hist.map(pt => pt.gx ?? 0),
        history_gy:   hist.map(pt => pt.gy ?? 0),
        min_val: -3, max_val: 3, symmetric: true,
      };
    }
    const effUnit = s.speedUnit || 'kmh';
    const LF = fields(effUnit);
    const extras = s.extraChannels || [];
    if (type === 'Multi-Line') {
      const keys = (gauge?.multi_channels && gauge.multi_channels.length)
        ? gauge.multi_channels : ['speed', 'gforce_lat'];
      const multi_channels = keys.map((ch, ci) => {
        const factor = (ch === 'speed') ? (KMH_PER_UNIT[effUnit] ?? 1.0) : 1.0;
        if (LF[ch]) {
          const m = LF[ch];
          return {
            channel: ch, label: m.label, unit: m.unit,
            values:     hist.map(pt => (pt[m.key] ?? 0) * factor),
            value:      (p[m.key] ?? 0) * factor,
            ref_values: refHist(m.key, factor),
            min_val: m.min, max_val: m.max, symmetric: m.sym, color_idx: ci,
          };
        }
        // Dynamic/arbitrary channel — session-wide range, as the export uses.
        const extraMeta = extras.find(c => c.key === ch);
        const histVals  = hist.map(pt => pt[ch] ?? 0);
        const curVal    = p[ch] ?? 0;
        const [lo, hi]  = extraRange(extraMeta, histVals, curVal);
        return {
          channel: ch, label: extraMeta?.label || ch, unit: extraMeta?.unit || '',
          values: histVals, value: curVal, ref_values: refHist(ch),
          min_val: lo, max_val: hi, symmetric: false, color_idx: ci,
        };
      });
      return { theme, multi_channels };
    }
    if (type === 'Info') {
      const ov   = gauge?.info_overrides || {};
      const meta = s.sessionMeta || {};
      let info_date = '', info_time = '';
      if (s.csvStart) {
        try {
          const d = new Date(s.csvStart);
          info_date = d.toLocaleDateString();
          info_time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
        } catch (_) {}
      }
      const si = s.sessionInfo?.[s.csvPath] || {};
      return {
        ...base,
        // A renamed track (Data tab) wins, exactly as in the export.
        info_track:      si.info_track || meta.track || ov.track || '',
        info_date:       info_date    || ov.date   || '',
        info_time:       info_time    || ov.time   || '',
        info_vehicle:    meta.vehicle || ov.vehicle || '',
        info_session:    meta.session || ov.session || '',
        info_weather:    s.weather?.weather || ov.weather || '',
        info_wind:       s.weather?.wind    || ov.wind    || '',
        selected_fields: gauge?.selected_fields || ['track', 'datetime', 'vehicle', 'weather', 'wind'],
      };
    }
    if (type === 'Scoreboard') {
      const laps   = s.laps || [];
      const lapIdx = s.lapIdx ?? 0;
      const timed  = l => !l.is_outlap && !l.is_inlap;
      // As the export: the reference lap when one is set, else the best
      // timed lap completed *before* this one.
      const prevDurs = laps.slice(0, lapIdx)
                           .filter(l => timed(l) && l.duration != null)
                           .map(l => l.duration);
      const best = s.ref ? s.ref.ref_duration
                 : (prevDurs.length ? Math.min(...prevDurs) : null);
      // Count only timed laps up to and including this one.
      const timedBefore = laps.slice(0, lapIdx + 1).filter(timed).length;
      return {
        ...base,
        lap_num:     timedBefore || 1,
        total_laps:  laps.filter(timed).length || 1,
        lap_elapsed: p?.t ?? 0,
        best_so_far: best,
        delta_time:  p?.delta_time ?? null,
        selected_fields: gauge?.selected_fields || ['lap', 'best', 'current', 'delta'],
      };
    }
    if (type === 'Image') {
      const path = gauge?.image_path || '';
      const url  = (path && s.port)
        ? `http://127.0.0.1:${s.port}/?f=${encodeURIComponent(path)}`
        : '';
      return {
        ...base,
        image_path: path,
        image_url:  url,
        opacity:    gauge?.opacity ?? 1.0,
        fit:        gauge?.fit     || 'contain',
      };
    }
    const m = LF[channel];
    if (m) {
      const factor = (channel === 'speed') ? (KMH_PER_UNIT[effUnit] ?? 1.0) : 1.0;
      const lapDur = s.laps?.[s.lapIdx ?? 0]?.duration ?? 0;
      return {
        theme, channel,
        value:            (p[m.key] ?? 0) * factor,
        history_vals:     hist.map(pt => (pt[m.key] ?? 0) * factor),
        ref_history_vals: refHist(m.key, factor),
        label: m.label, unit: m.unit,
        min_val: m.min, max_val: m.max, symmetric: m.sym,
        sectors: sectorsAt(s.ref, p.t),
        lap_duration: lapDur,
      };
    }
    // Dynamic/arbitrary channel (see channel_discovery.py) — read directly
    // off the raw point dict by its own name (already flattened in by
    // load_lap_history's **p.extra), with the session-wide range.
    if (p && Object.prototype.hasOwnProperty.call(p, channel)) {
      const extraMeta = extras.find(c => c.key === channel);
      const histVals  = hist.map(pt => pt[channel] ?? 0);
      const curVal    = p[channel] ?? 0;
      const [lo, hi]  = extraRange(extraMeta, histVals, curVal);
      return {
        theme, channel,
        value: curVal, history_vals: histVals, ref_history_vals: refHist(channel),
        label: extraMeta?.label || channel, unit: extraMeta?.unit || '',
        min_val: lo, max_val: hi, symmetric: false,
        sectors: sectorsAt(s.ref, p.t),
      };
    }
    return null;
  }

  return {
    HISTORY_WINDOW_S, HISTORY_POINTS, KMH_PER_UNIT, SPEED_UNIT_LABELS,
    kmhToUnit, fields, indexAt, pointAt, historyIdx, extraRange, sectorsAt, build,
  };
})();
