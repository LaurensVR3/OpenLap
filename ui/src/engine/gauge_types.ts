/**
 * Every gauge type the Overlay editor offers, and how its data is chosen:
 *   single — one data channel (Data Channel picker)
 *   multi  — a list of channels (Multi-Line)
 *   none   — no channel (maps, session info, image, video…)
 * tests/test_preview_export_parity.py checks this list against
 * gauge_channels.GAUGE_TYPES and gauges/registry.js.
 */
export type GaugeBucket = 'single' | 'multi' | 'none';

export interface GaugeTypeInfo {
  value: string;
  label: string;
  bucket: GaugeBucket;
}

export const GAUGE_TYPES: GaugeTypeInfo[] = [
  { value: 'Dial',       label: 'Dial',         bucket: 'single' },
  { value: 'Bar',        label: 'Bar',          bucket: 'single' },
  { value: 'Numeric',    label: 'Numeric',      bucket: 'single' },
  { value: 'Line',       label: 'Line',         bucket: 'single' },
  { value: 'Compare',    label: 'Compare',      bucket: 'single' },
  { value: 'Delta',      label: 'Delta',        bucket: 'single' },
  { value: 'Lean',       label: 'Lean',         bucket: 'single' },
  { value: 'Splits',     label: 'Splits',       bucket: 'single' },
  { value: 'Sector Bar', label: 'Sector Bar',   bucket: 'single' },
  { value: 'Multi-Line', label: 'Multi-Line',   bucket: 'multi'  },
  { value: 'Info',       label: 'Session Info', bucket: 'none'   },
  { value: 'Scoreboard', label: 'Lap Info',     bucket: 'none'   },
  { value: 'Image',      label: 'Image / Logo', bucket: 'none'   },
  { value: 'Circuit',    label: 'Circuit Map',  bucket: 'none'   },
  { value: 'Zoomed',     label: 'Zoomed Map',   bucket: 'none'   },
  { value: 'Progress',   label: 'Lap Progress', bucket: 'none'   },
  { value: 'Video',      label: 'Video (2nd camera / ref lap)', bucket: 'none' },
  { value: 'G-Meter',    label: 'G-Meter',      bucket: 'none'   },
];

export function gaugeTypeBucket(type: string): GaugeBucket {
  return GAUGE_TYPES.find(t => t.value === type)?.bucket || 'single';
}

/** Fixed data channels for a 'single' gauge or a Multi-Line entry. */
export const DATA_CHANNELS: { value: string; label: string }[] = [
  { value: 'speed',        label: 'Speed' },
  { value: 'rpm',          label: 'RPM' },
  { value: 'exhaust_temp', label: 'Exhaust Temp' },
  { value: 'gforce_lon',   label: 'Long G' },
  { value: 'gforce_lat',   label: 'Lat G' },
  { value: 'lean',         label: 'Lean Angle' },
  { value: 'altitude',     label: 'Altitude' },
  { value: 'lap_time',     label: 'Lap Time' },
  { value: 'delta_time',   label: 'Delta' },
  { value: 'gear',         label: 'Gear' },
];
