/**
 * What a gauge shows in the editor while there is no telemetry to show:
 * plausible sample values, so a layout can be designed before any session
 * is loaded (or while the video is outside a lap). Ported from the 0.x
 * editor's dummyData.
 */
import type { ChannelInfo, GaugeConfig } from '@/backend/types';
import { LiveData } from '@/engine/live_data.js';

type Data = Record<string, unknown>;

const LD = LiveData as unknown as {
  fields: (u: string) => Record<string, { label: string; unit: string; min: number; max: number; sym: boolean }>;
  kmhToUnit: (v: number, u: string) => number;
  SPEED_UNIT_LABELS: Record<string, string>;
};

const wave = (n: number, f: (i: number) => number) => Array.from({ length: n }, (_, i) => f(i));

export function sampleData(g: GaugeConfig, theme: string, unit: string, extra: ChannelInfo[]): Data {
  const base: Data = { theme };
  const type = g.type;
  switch (type) {
    case 'Info': {
      const ov = (g.info_overrides || {}) as Record<string, string>;
      return {
        ...base,
        info_track: ov.track || 'Spa-Francorchamps',
        info_date: ov.date || '2026-06-15',
        info_time: ov.time || '14:32',
        info_vehicle: ov.vehicle || 'Porsche 992 GT3 R',
        info_session: ov.session || 'Practice',
        info_weather: ov.weather || '22°C  Partly cloudy',
        info_wind: ov.wind || 'NW  8 km/h',
        selected_fields: g.selected_fields || ['track', 'datetime', 'vehicle', 'weather', 'wind'],
      };
    }
    case 'Scoreboard':
      return {
        ...base, lap_num: 3, total_laps: 8, lap_elapsed: 45.234, best_so_far: 83.456, delta_time: -0.234,
        selected_fields: g.selected_fields || ['lap', 'best', 'current', 'delta'],
      };
    case 'Image':
      return { ...base, image_path: g.image_path || '', image_url: '', opacity: g.opacity ?? 1, fit: g.fit || 'contain' };
    case 'Progress':
      return { ...base, lats: new Array(100).fill(0), lons: [], cur_idx: 62 };
    case 'Circuit':
    case 'Zoomed': {
      // A rounded rectangle of a track, so the map gauges show something.
      const lats: number[] = [], lons: number[] = [];
      for (let i = 0; i <= 120; i++) {
        const a = (i / 120) * Math.PI * 2;
        lats.push(50.4 + 0.004 * Math.sin(a) + 0.0012 * Math.sin(3 * a));
        lons.push(5.97 + 0.007 * Math.cos(a));
      }
      return {
        ...base, lats, lons, cur_idx: 38, zoom_radius_m: g.zoom_radius_m ?? 150,
        show_ref: g.show_ref !== false, ref_lats: [], ref_lons: [],
      };
    }
    case 'Multi-Line': {
      const F = LD.fields(unit);
      const keys = (g.multi_channels as string[] | undefined)?.length ? (g.multi_channels as string[]) : ['speed', 'gforce_lat'];
      return {
        ...base,
        multi_channels: keys.map((ch, ci) => {
          const ex = extra.find(c => c.key === ch);
          const m = F[ch] || { label: ex?.label || ch, unit: ex?.unit || '', min: 0, max: 100, sym: false };
          const amp = (m.max - m.min) * 0.35, off = (m.max + m.min) / 2;
          return {
            channel: ch, label: m.label, unit: m.unit,
            values: wave(40, i => amp * Math.sin(i * 0.25 + ci) + off), value: off + amp * 0.5,
            min_val: m.min, max_val: m.max, symmetric: m.sym, color_idx: ci,
          };
        }),
      };
    }
    default: {
      const channel = type === 'G-Meter' ? 'g_meter' : (g.channel || 'speed');
      const k = (v: number) => LD.kmhToUnit(v, unit);
      const table: Record<string, { label: string; unit: string; min: number; max: number; sym: boolean; val: number }> = {
        speed: { label: 'Speed', unit: LD.SPEED_UNIT_LABELS?.[unit] || 'km/h', min: k(0), max: k(250), sym: false, val: k(185) },
        rpm: { label: 'RPM', unit: 'rpm', min: 0, max: 14000, sym: false, val: 7200 },
        exhaust_temp: { label: 'Exh Temp', unit: '°C', min: 0, max: 900, sym: false, val: 650 },
        gforce_lon: { label: 'Long G', unit: 'G', min: -3, max: 3, sym: true, val: -1.2 },
        gforce_lat: { label: 'Lat G', unit: 'G', min: -3, max: 3, sym: true, val: 2.1 },
        g_meter: { label: 'G-Meter', unit: 'G', min: -3, max: 3, sym: true, val: 1.5 },
        lean: { label: 'Lean', unit: '°', min: -60, max: 60, sym: true, val: -35 },
        altitude: { label: 'Altitude', unit: 'm', min: 0, max: 500, sym: false, val: 220 },
        lap_time: { label: 'Lap Time', unit: '', min: 0, max: 120, sym: false, val: 84.5 },
        delta_time: { label: 'Delta', unit: 's', min: -30, max: 30, sym: true, val: -0.234 },
        gear: { label: 'Gear', unit: '', min: 0, max: 6, sym: false, val: 3 },
      };
      const ex = extra.find(c => c.key === channel);
      const m = table[channel] || { label: ex?.label || 'Value', unit: ex?.unit || '', min: 0, max: 100, sym: false, val: 42 };
      const hist = wave(40, i => {
        const t = i * 0.1;
        return m.min + (m.max - m.min) * (0.35 + 0.25 * Math.sin(t * 1.3) + 0.1 * Math.sin(t * 3.1));
      });
      const d: Data = {
        ...base, value: m.val, history_vals: hist, ref_history_vals: [], label: m.label, unit: m.unit,
        min_val: m.min, max_val: m.max, symmetric: m.sym, channel,
        sectors: type === 'Splits' || type === 'Sector Bar' ? [
          { num: 1, ref_t: 24.5, cur_t: 24.3, delta: -0.2, done: true, boundary_elapsed: 24.3 },
          { num: 2, ref_t: 23.1, cur_t: 24.4, delta: 1.3, done: true, boundary_elapsed: 48.7 },
          { num: 3, ref_t: 25.8, cur_t: null, delta: null, done: false, boundary_elapsed: Infinity },
        ] : [],
      };
      if (type === 'G-Meter') {
        d.value_gy = 0.8;
        d.history_gy = wave(40, i => 1.5 * Math.cos(i * 0.25));
      }
      return d;
    }
  }
}
