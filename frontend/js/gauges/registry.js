/**
 * registry.js — gauge type → Canvas renderer: the one table the Overlay
 * editor, the Analysis player and the Canvas export page all draw with.
 * Load after the gauge scripts.
 *
 * 'Image' draws an <img>, which a Web Worker has no DOM for: it is here
 * only where GaugeImage is loaded (the app), and the Canvas export takes
 * its pixels from Python. 'Video' has no renderer: the player and the
 * export show the recording itself, the editor a placeholder.
 */
globalThis.GaugeRenderers = {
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
if (typeof GaugeImage !== 'undefined') {
  globalThis.GaugeRenderers['Image'] = (c, d, w, h) => GaugeImage.render(c, d, w, h);
}
