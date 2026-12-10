'use strict';
// The export dialog: the picture size, a live preview drawn by the same chart code the export uses, and the ways out —
// save a PNG or copy it to the clipboard. The preview never blocks the page: it redraws after the run settles and only
// while the dialog is open. Settings are the caller's to keep; this module reads them and reports what was chosen.
const { tr, setText } = require('./format.js');

const DEFAULT = { width: 1200, height: 675 };
const PRESETS = [
  { id: '16:9', width: 1200, height: 675 },
  { id: '4:3', width: 1200, height: 900 },
  { id: 'square', width: 1080, height: 1080 },
  { id: 'wide', width: 1920, height: 800 },
];

// ctx: {size(): the stored settings, saveSize(size), renderPreview(canvas, size): a promise that fills a detached
// canvas of the asked pixel size, exportImage(opts): the promise of one export}.
function createExportDialog(ctx) {
  const dlg = document.querySelector('#dlg-export'), widthIn = dlg.querySelector('#ex-width'), heightIn = dlg.querySelector('#ex-height');
  const preview = dlg.querySelector('#ex-preview'), status = dlg.querySelector('#ex-msg');
  let busy = false, t = 0, seq = 0, lastDraw = 0;
  // Previews are throttled: a live run asks for a redraw several times a second, and the picture need not keep up. At
  // most one draws every 250 ms; the last ask always draws once the quiet comes.
  function schedulePreview(force) {
    clearTimeout(t);
    const wait = Math.max(40, 250 - (Date.now() - lastDraw));
    t = setTimeout(() => { lastDraw = Date.now(); renderPreview(); }, force ? 0 : wait);
  }
  const W = () => Math.max(64, Math.min(8192, Math.round(Number(widthIn.value) || ctx.size().width)));
  const H = () => Math.max(64, Math.min(8192, Math.round(Number(heightIn.value) || ctx.size().height)));
  const current = () => ({ width: W(), height: H() });
  const markPreset = () => {
    const size = current();
    for (const b of dlg.querySelectorAll('[data-preset]')) {
      const p = PRESETS.find((x) => x.id === b.dataset.preset);
      b.setAttribute('aria-pressed', String(!!p && p.width === size.width && p.height === size.height));
    }
  };

  // The preview: the picture at a size that fits the dialog, drawn by the same code and options as the export so what
  // shows is what saves. It draws at the shown canvas's own pixel size (the window's pixel ratio), not at the export
  // size, so it stays sharp and cheap on any screen; later runs' results replace earlier ones in order.
  function renderPreview() {
    if (!dlg.open) return;
    const size = current(), dpr = window.devicePixelRatio || 1, mine = ++seq;
    const box = preview.parentNode.getBoundingClientRect(), room = Math.min(560, Math.max(240, box.width - 2));
    const ratio = size.width / size.height;
    const cssW = Math.round(ratio >= 1 ? room : room * ratio), cssH = Math.round(ratio >= 1 ? room / ratio : room);
    if (preview.width !== Math.round(cssW * dpr) || preview.height !== Math.round(cssH * dpr)) { preview.width = Math.round(cssW * dpr); preview.height = Math.round(cssH * dpr); }
    preview.style.width = cssW + 'px'; preview.style.height = cssH + 'px';
    ctx.renderPreview(preview, size).then(() => { if (mine === seq && dlg.open) markPreset(); }).catch(() => {});
  }
  // The dialog follows the run: while it is open, a redraw is due once the numbers settle.
  function followRun() { if (dlg.open) schedulePreview(); }

  function sync() {
    const s = ctx.size();
    widthIn.value = String(s.width); heightIn.value = String(s.height);
    markPreset(); schedulePreview();
  }
  function onPreset(b) { const p = PRESETS.find((x) => x.id === b.dataset.preset); if (!p) return; widthIn.value = String(p.width); heightIn.value = String(p.height); ctx.saveSize(current()); markPreset(); schedulePreview(); }
  function commitSize() { const size = current(); widthIn.value = String(size.width); heightIn.value = String(size.height); ctx.saveSize(size); markPreset(); schedulePreview(); }
  function setBusy(v, text) { busy = v; setText(status, text || ''); for (const b of dlg.querySelectorAll('[data-ex]')) b.disabled = v; }

  async function save() {
    if (busy) return;
    const size = current(); ctx.saveSize(size);
    setBusy(true, tr('Drawing the image…', 'Рисую картинку…'));
    try {
      const out = await ctx.exportImage({ width: size.width, height: size.height });
      setBusy(false, tr('Saved as ', 'Сохранено: ') + out.fileName);
    } catch { setBusy(false, tr('The image could not be saved.', 'Не удалось сохранить картинку.')); }
  }
  async function copy() {
    if (busy) return;
    const size = current();
    if (!navigator.clipboard || typeof ClipboardItem === 'undefined') return void save();
    setBusy(true, tr('Copying the image…', 'Копирую картинку…'));
    try {
      const out = await ctx.exportImage({ width: size.width, height: size.height, download: false });
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': out.blob })]);
      setBusy(false, tr('Copied to the clipboard.', 'Скопировано в буфер обмена.'));
    } catch { setBusy(false, tr('The image could not be copied. Save it instead.', 'Не удалось скопировать картинку. Сохраните её файлом.')); }
  }
  widthIn.addEventListener('input', () => { ctx.saveSize(current()); markPreset(); schedulePreview(); });
  heightIn.addEventListener('input', () => { ctx.saveSize(current()); markPreset(); schedulePreview(); });
  widthIn.addEventListener('change', commitSize);
  heightIn.addEventListener('change', commitSize);
  dlg.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.preset) return onPreset(b);
    if (b.dataset.ex === 'save') return void save();
    if (b.dataset.ex === 'copy') return void copy();
    if (b.hasAttribute('data-close')) dlg.close();
  });
  dlg.addEventListener('close', () => { clearTimeout(t); setText(status, ''); });
  function open() {
    sync();
    if (!dlg.open) dlg.showModal();
    schedulePreview();
  }
  return { open, followRun };
}

module.exports = { createExportDialog, PRESETS, DEFAULT };
