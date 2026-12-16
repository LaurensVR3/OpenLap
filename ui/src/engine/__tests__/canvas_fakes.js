/** Canvas stand-ins for the engine tests (from frontend/tests/helpers.js). */

/**
 * Minimal CanvasRenderingContext2D stand-in for testing font-fit logic.
 * jsdom does not implement real text metrics, so measureText() here
 * approximates width from the font-size number embedded in ctx.font
 * (set as "<weight> <size>px <family>") and the string length — good enough
 * to unit-test shrink/clamp behaviour, not for pixel-perfect assertions.
 */
export function makeFakeCanvasCtx() {
  return {
    font: '',
    measureText(text) {
      const m = /(\d+(?:\.\d+)?)px/.exec(this.font);
      const size = m ? parseFloat(m[1]) : 10;
      return { width: text.length * size * 0.55 };
    },
  };
}

/**
 * A permissive CanvasRenderingContext2D stand-in that supports a *full*
 * gauge render(ctx, data, w, h) call — every drawing method the 15 gauge
 * files use (fillRect, beginPath, moveTo/lineTo, arc, stroke, fill, save/
 * restore, clip, translate, rotate, createLinearGradient, …) is a harmless
 * no-op via a Proxy, and any property (fillStyle, textAlign, lineWidth, …)
 * is freely settable. Only `fillText` is a real spy — recorded in the
 * returned `._fillTextCalls` array as {text, x, y} — since that's what
 * gauge-formatting regression tests need to assert against; nothing else
 * about the render's actual pixel output is verified this way.
 */
export function makeFullCanvasCtx() {
  const fillTextCalls = [];
  const base = {
    font: '',
    measureText(text) {
      const m = /(\d+(?:\.\d+)?)px/.exec(this.font);
      const size = m ? parseFloat(m[1]) : 10;
      return { width: text.length * size * 0.55 };
    },
    fillText(text, x, y) {
      fillTextCalls.push({ text, x, y, font: base.font });
    },
    createLinearGradient()  { return { addColorStop() {} }; },
    createRadialGradient()  { return { addColorStop() {} }; },
    getWindowExtent: undefined,
    _fillTextCalls: fillTextCalls,
  };
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop];
      // Any other canvas method call this gauge code makes (fillRect,
      // strokeRect, beginPath, moveTo, lineTo, arc, stroke, fill, save,
      // restore, clip, translate, rotate, setLineDash, …) — harmless no-op.
      return () => {};
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  });
}
