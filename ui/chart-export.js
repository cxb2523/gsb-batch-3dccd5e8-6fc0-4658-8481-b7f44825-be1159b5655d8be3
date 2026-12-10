'use strict';
// Exporting the TTFT chart as a PNG the caller sizes: the chart of the moment the export was asked for, drawn into a
// canvas that is not on the page so the window's size, scroll and pixel ratio play no part. Requests run one after
// another on a single reused canvas, so two quick clicks each get a whole picture and never paint over one another.
// Every request keeps the run as it was when it was asked and draws only from that copy; nothing is added to the page
// and the canvas, the blob and its object URL are dropped once the download starts.
const chart = require('./chart.js');
const format = require('./format.js');
const { tr } = format;
const sizeOf = chart.sizeOf, fileName = chart.fileName;

// A canvas for one export. OffscreenCanvas keeps it out of the document entirely; a browser without it gets a detached
// canvas element, which the page never shows and no layout measures.
function makeCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(width, height);
  const c = document.createElement('canvas');
  c.width = width; c.height = height;
  return c;
}
const contextOf = (c) => c.getContext('2d', { alpha: false }) || c.getContext('2d');
function toBlob(c) {
  return new Promise((resolve, reject) => {
    if (typeof c.convertToBlob === 'function') c.convertToBlob({ type: 'image/png' }).then(resolve, reject);
    else c.toBlob((b) => (b ? resolve(b) : reject(new Error('The browser could not encode the image.')), 'image/png'));
  });
}

// ctx: {session, style(): the colours and font stack, toast(text)}. The returned exportImage(opts) resolves with
// {blob, width, height, fileName} once the picture is drawn and the download has been offered.
// opts: {width, height} in pixels and {download: false} to get the image without a download.
function createChartExport(ctx) {
  const { session } = ctx;
  let canvas = null, chain = Promise.resolve();
  // The fonts of the page, when it has them, settle before the first drawing so one run always looks the same.
  const fontsReady = () => (document.fonts && document.fonts.ready ? document.fonts.ready.catch(() => {}) : Promise.resolve());

  // One canvas at a time, released once the picture is encoded: nothing a finished export used stays in memory, so a
  // long series of exports never accumulates canvases. A request is never drawn on the canvas of another.
  async function draw(snap, size, style) {
    await fontsReady();
    if (!canvas || canvas.width !== size.width || canvas.height !== size.height) canvas = makeCanvas(size.width, size.height);
    const x = contextOf(canvas);
    x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.setLineDash([]); x.textBaseline = 'alphabetic'; x.textAlign = 'left';
    chart.drawExport(x, snap, size, style, format);
    try { return await toBlob(canvas); } finally { canvas = null; }
  }
  function offer(blob, name) {
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener'; a.style.display = 'none';
    document.body.append(a); a.click(); a.remove();
    // The link is gone at once; the URL lives only until the download has read it.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  function exportImage(opts = {}) {
    const size = sizeOf(opts), snap = chart.capture(session.sim), style = ctx.style(), download = opts.download !== false;
    const name = fileName(size);
    // Drawn in turn: a request never sees a canvas another request is still drawing on.
    const run = chain.then(() => draw(snap, size, style)).then((blob) => {
      if (download) offer(blob, name);
      return { blob, width: size.width, height: size.height, fileName: name };
    }).catch((e) => {
      ctx.toast?.(tr('Could not export the chart image. ', 'Не удалось сохранить картинку графика. ') + (e && e.message ? e.message : ''));
      throw e;
    });
    chain = run.then(() => {}, () => {});
    return run;
  }
  // The preview draws into a caller's canvas at that canvas's own pixel size, from the same run, options and colours:
  // a proportional copy of the picture the export would save. It is not a download.
  function renderPreview(target, logical) {
    return chain.then(async () => {
      await fontsReady();
      const x = target.getContext('2d');
      x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.setLineDash([]); x.textBaseline = 'alphabetic'; x.textAlign = 'left';
      // The scale keeps the type and margins in proportion to the logical picture, drawn at the canvas's pixels.
      const scale = Math.max(0.2, Math.min(1, Math.min(target.width / logical.width, target.height / logical.height)));
      chart.drawExport(x, chart.capture(session.sim), { width: target.width, height: target.height }, ctx.style(), format, scale);
    });
  }

  return { exportImage, renderPreview };
}

module.exports = { createChartExport, sizeOf, fileName };
