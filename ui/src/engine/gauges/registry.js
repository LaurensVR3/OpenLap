/**
 * registry.js — gauge type → Canvas renderer: the one table the Overlay
 * editor, the Telemetry player and the export page all draw with.
 *
 * 'Image' draws an <img>, which a Web Worker has no DOM for: the app adds
 * it (gauges/with_image.js); the export takes its pixels from Python.
 * 'Video' has no renderer: the player and the export show the recording
 * itself, the editor a placeholder.
 */
import { GaugeBar } from './bar.js';
import { GaugeCompare } from './compare.js';
import { GaugeDelta } from './delta.js';
import { GaugeDial } from './dial.js';
import { GaugeGmeter } from './gmeter.js';
import { GaugeInfo } from './info.js';
import { GaugeLean } from './lean.js';
import { GaugeLine } from './line.js';
import { GaugeMap } from './map.js';
import { GaugeMultiline } from './multiline.js';
import { GaugeNumeric } from './numeric.js';
import { GaugeScoreboard } from './scoreboard.js';
import { GaugeSectorBar } from './sector_bar.js';
import { GaugeSplits } from './splits.js';

/** @type {Record<string, (ctx: any, data: any, w: number, h: number) => void>} */
export const GaugeRenderers = {
  'Numeric':    (c, d, w, h) => GaugeNumeric.render(c, d, w, h),
  'Info':       (c, d, w, h) => GaugeInfo.render(c, d, w, h),
  'Scoreboard': (c, d, w, h) => GaugeScoreboard.render(c, d, w, h),
  'Bar':        (c, d, w, h) => GaugeBar.render(c, d, w, h),
  'Line':       (c, d, w, h) => GaugeLine.render(c, d, w, h),
  'Multi-Line': (c, d, w, h) => GaugeMultiline.render(c, d, w, h),
  'Compare':    (c, d, w, h) => GaugeCompare.render(c, d, w, h),
  'Delta':      (c, d, w, h) => GaugeDelta.render(c, d, w, h),
  'Splits':     (c, d, w, h) => GaugeSplits.render(c, d, w, h),
  'Sector Bar': (c, d, w, h) => GaugeSectorBar.render(c, d, w, h),
  'Dial':       (c, d, w, h) => GaugeDial.render(c, d, w, h),
  'G-Meter':    (c, d, w, h) => GaugeGmeter.render(c, d, w, h),
  'Lean':       (c, d, w, h) => GaugeLean.render(c, d, w, h),
  'Circuit':    (c, d, w, h) => GaugeMap.render(c, d, w, h),
  'Zoomed':     (c, d, w, h) => GaugeMap.renderZoomed(c, d, w, h),
  'Progress':   (c, d, w, h) => GaugeMap.renderProgress(c, d, w, h),
};
