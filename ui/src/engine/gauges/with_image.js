/**
 * with_image.js — the app's renderers: the shared table plus 'Image', which
 * needs the DOM (an <img>) and so cannot be drawn in the export's workers.
 * Import this in the app; the export worker imports registry.js.
 */
import { GaugeImage } from './image.js';
import { GaugeRenderers } from './registry.js';

GaugeRenderers['Image'] = (c, d, w, h) => GaugeImage.render(c, d, w, h);

export { GaugeRenderers };
