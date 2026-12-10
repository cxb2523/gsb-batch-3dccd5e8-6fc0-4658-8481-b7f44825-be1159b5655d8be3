'use strict';
// The TTFT chart of a run: what it shows at one instant, the scale it uses, its caption, and the two ways it is drawn —
// the live strip in the footer and the standalone picture the export writes. Drawing depends only on the snapshot, the
// resolved colours, the fonts and the size it is given, never on the window: the same run and the same options give the
// same pixels. Words and numbers come through the caller's `fmt`, so this module reads no page and can be tested alone.
const { DAY } = require('../core/clock.js');

// The scale steps of the value axis, in seconds: the smallest step that leaves a little head above the peak.
const Y_SCALES = [0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300];

// What the chart shows of the run now, copied so later steps cannot change it: the window is the last `span` seconds
// of the run, as in the live strip, and a run shorter than 10 s is shown as 10 s wide. An export made mid-run therefore
// holds the samples and the faults that exist at that moment, not later ones.
function capture(sim) {
  const day = sim.dayMode(), span = day ? DAY : 180;
  const t1 = Math.max(10, sim.t), t0 = Math.max(0, t1 - span), shown = t1 - t0;
  const hist = [];
  for (const p of sim.hist) {
    if (!(p.t >= t0 && p.t <= t1)) continue;
    hist.push({ t: p.t, rps: Number.isFinite(p.rps) ? p.rps : 0, ttft95: p.ttft95 == null ? null : p.ttft95, failShare: Number.isFinite(p.failShare) ? p.failShare : 0 });
  }
  const events = [];
  for (const e of sim.events) if (Number.isFinite(e.t) && e.t >= t0 && e.t <= t1) events.push({ t: e.t, text: String(e.text == null ? '' : e.text) });
  return { day, t0, t1, shown, hist, events };
}

function peak(snap) {
  let m = 0;
  for (const p of snap.hist) if (p.ttft95 != null && p.ttft95 > m) m = p.ttft95;
  return m;
}
function trafficPeak(snap) {
  let m = 0;
  for (const p of snap.hist) if (p.rps > m) m = p.rps;
  return m;
}
function hasSamples(snap) { return snap.hist.some((p) => p.ttft95 != null); }
// The top of the value axis: a familiar step above the peak, 1 s when the run has no samples yet.
function scaleOf(snap) {
  const max = peak(snap);
  if (!(max > 0)) return 1;
  return Y_SCALES.find((v) => v >= max * 1.15) || max * 1.2;
}

// The line above the chart: the value scale, the last fault when it is recent, or that no sample has arrived yet.
function caption(snap, fmt) {
  const top = scaleOf(snap);
  const scale = fmt.message('TTFT p95, scale to {0} s', 'TTFT p95, шкала до {0} с', top < 1 ? fmt.fixed(top, 2) : fmt.num(top));
  if (!hasSamples(snap)) return fmt.message('{0} · no samples yet', '{0}; выборок пока нет', scale);
  const last = snap.events[snap.events.length - 1];
  return last && snap.t1 - last.t < 20
    ? `${scale}. ${fmt.clock(last.t)} ${last.text}`
    : fmt.message('{0} · traffic in gray', '{0}; серым трафик', scale);
}

// What a standalone picture explains under its caption: the line, the bars, the fault lines and the traffic area.
function legend(fmt) {
  return [
    { kind: 'line', text: fmt.tr('TTFT p95', 'TTFT p95') },
    { kind: 'bar', text: fmt.tr('failed requests', 'неуспешные') },
    { kind: 'fault', text: fmt.tr('faults', 'поломки') },
    { kind: 'traffic', text: fmt.tr('traffic', 'трафик') },
  ];
}

// Where a time falls on the plot and how wide one sample is.
function plotOf(snap, area) {
  const X = (t) => area.left + ((t - snap.t0) / snap.shown) * area.width;
  return { X, bw: Math.max(1, area.width / snap.shown) };
}

// The data marks, shared by both drawings. area: {left, width, top, bottom, base}; base is the floor of the bars,
// the fault lines and the traffic area, bottom the floor of the curve. The colours come from style.
function drawData(ctx, snap, area, style, fmt) {
  const top = scaleOf(snap), maxR = trafficPeak(snap), { X, bw } = plotOf(snap, area);
  const Y = (v) => area.bottom - (v / top) * (area.bottom - area.top);
  // Входящий трафик — серая заливка за всем остальным.
  if (maxR > 0 && snap.hist.length > 1) {
    const sm = snap.day ? 30 : 5;
    let acc = 0; const q = [];
    ctx.fillStyle = style.ink2; ctx.globalAlpha = 0.16; ctx.beginPath(); ctx.moveTo(X(snap.hist[0].t), area.base);
    for (const p of snap.hist) {
      q.push(p.rps); acc += p.rps; if (q.length > sm) acc -= q.shift();
      ctx.lineTo(X(p.t), area.base - (acc / q.length) / (maxR * 1.1) * (area.base - area.top));
    }
    ctx.lineTo(X(snap.hist[snap.hist.length - 1].t), area.base); ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
  }
  // Доля неуспешных за секунду — столбики.
  ctx.fillStyle = style.bad; ctx.globalAlpha = 0.3;
  for (const p of snap.hist) {
    if (!(p.failShare > 0)) continue;
    const bh = Math.max(2, p.failShare * (area.base - area.top));
    ctx.fillRect(X(p.t) - bw, area.base - bh, Math.max(1.5, bw), bh);
  }
  ctx.globalAlpha = 1;
  // Поломки — вертикальные штриховые линии.
  ctx.strokeStyle = style.ink2; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
  for (const e of snap.events) { const px = X(e.t); ctx.beginPath(); ctx.moveTo(px, area.top - 2); ctx.lineTo(px, area.base); ctx.stroke(); }
  ctx.setLineDash([]);
  // TTFT p95 — сама кривая; одна точка рисуется точкой, иначе её не видно.
  const pts = [];
  for (const p of snap.hist) if (p.ttft95 != null) pts.push([X(p.t), Y(p.ttft95)]);
  ctx.strokeStyle = style.flow; ctx.lineWidth = 1.8; ctx.lineJoin = 'round'; ctx.beginPath();
  if (pts.length === 1) {
    ctx.fillStyle = style.flow; ctx.beginPath(); ctx.arc(pts[0][0], pts[0][1], 1.4, 0, Math.PI * 2); ctx.fill();
  } else {
    pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    ctx.stroke();
  }
}

// The live strip of the footer: the same geometry as before — the curve above a 3 px floor, 20 px of head for the label
// — drawn at the window's pixel ratio. Returns the text the label shows.
function drawLive(ctx, snap, { width, height, dpr, style, fmt }) {
  const y0 = 20;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  drawData(ctx, snap, { left: 0, width, top: y0, bottom: height - 3, base: height }, style, fmt);
  return caption(snap, fmt);
}

// The type size of a standalone picture: readable at 400 px wide and at 1600 px, and never larger than it needs.
function fontSize(width, height) { return Math.max(11, Math.min(18, Math.round(Math.min(width / 75, height / 30)))); }
// The room the axes, the caption and the legend take from a standalone picture.
function margins(fs) { return { left: Math.round(fs * 4.4), right: Math.round(fs * 1.2), top: Math.round(fs * 4), bottom: Math.round(fs * 2.4) }; }
// A value on the axis with as many decimals as the step needs, so a round number never shows as a long decimal.
function valueLabel(v, step, fmt) {
  if (!(v > 0)) return '0';
  const d = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0;
  return fmt.fixed(v, d);
}
// The tick values of the value axis: a round step — 1, 2 or 5 by a power of ten — that fits the scale in at most four
// steps, with the top of the axis among them.
function yTicks(top) {
  const raw = top / 4, pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw - 1e-12) || 10 * pow;
  const out = [];
  for (let v = 0; v <= top + 1e-9; v += step) out.push(v);
  if (out[out.length - 1] < top - 1e-9) out.push(top);
  return { values: out, step, top: out[out.length - 1] };
}

function drawTicks(ctx, snap, area, style, fs, fmt) {
  const { values, step, top } = yTicks(scaleOf(snap)), steps = 4;
  const Y = (v) => area.bottom - (v / top) * (area.bottom - area.top);
  ctx.save();
  ctx.strokeStyle = style.grid; ctx.lineWidth = 1;
  for (const v of values) {
    const py = Math.round(Y(v)) + 0.5;
    ctx.beginPath(); ctx.moveTo(area.left, py); ctx.lineTo(area.left + area.width, py); ctx.stroke();
  }
  for (let k = 0; k <= steps; k++) {
    const px = Math.round(area.left + (area.width * k) / steps) + 0.5;
    ctx.beginPath(); ctx.moveTo(px, area.top); ctx.lineTo(px, area.bottom); ctx.stroke();
  }
  // The axes themselves, a shade stronger than the grid.
  ctx.strokeStyle = style.line;
  ctx.beginPath(); ctx.moveTo(Math.round(area.left) + 0.5, area.top); ctx.lineTo(Math.round(area.left) + 0.5, area.bottom); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(area.left, Math.round(area.bottom) + 0.5); ctx.lineTo(area.left + area.width, Math.round(area.bottom) + 0.5); ctx.stroke();
  ctx.restore();
  // The numbers of both axes.
  const ls = Math.max(10, fs - 3);
  ctx.fillStyle = style.ink2; ctx.font = `500 ${ls}px ${style.font}`; ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  for (const v of values) ctx.fillText(valueLabel(v, step, fmt), area.left - Math.round(fs * 0.6), Y(v));
  ctx.textBaseline = 'top'; ctx.textAlign = 'center';
  for (let k = 0; k <= steps; k++) {
    const t = snap.t0 + (snap.shown * k) / steps;
    const x = area.left + (area.width * k) / steps;
    ctx.textAlign = k === 0 ? 'left' : k === steps ? 'right' : 'center';
    ctx.fillText(fmt.clock(t), x, area.bottom + Math.round(fs * 0.5));
  }
}

// A small sample of a mark and its word, as the legend draws them.
function drawSwatch(ctx, kind, x, mid, style, fs) {
  const w = Math.round(fs * 1.15), h = Math.max(1, Math.round(fs * 0.14));
  ctx.save();
  if (kind === 'line') { ctx.strokeStyle = style.flow; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(x, mid); ctx.lineTo(x + w, mid); ctx.stroke(); }
  else if (kind === 'bar') { ctx.fillStyle = style.bad; ctx.globalAlpha = 0.35; ctx.fillRect(x, mid - h * 2.2, Math.max(3, Math.round(w * 0.55)), h * 4.4); ctx.globalAlpha = 1; }
  else if (kind === 'fault') { ctx.strokeStyle = style.ink2; ctx.lineWidth = 1; ctx.setLineDash([2, 2]); ctx.beginPath(); ctx.moveTo(x + w / 2, mid - h * 2.2); ctx.lineTo(x + w / 2, mid + h * 2.2); ctx.stroke(); ctx.setLineDash([]); }
  else { ctx.fillStyle = style.ink2; ctx.globalAlpha = 0.28; ctx.fillRect(x, mid - h * 2.2, Math.max(3, Math.round(w * 0.7)), h * 4.4); ctx.globalAlpha = 1; }
  ctx.restore();
  return w;
}

// The caption line and the legend under it.
function drawCaption(ctx, snap, style, fs, width, fmt) {
  const text = caption(snap, fmt), x = Math.round(fs * 1.1), capBase = Math.round(fs * 1.5);
  ctx.fillStyle = style.ink2; ctx.font = `500 ${fs}px ${style.font}`; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
  ctx.fillText(text, x, capBase);
  const ls = Math.max(10, fs - 2);
  ctx.font = `500 ${ls}px ${style.font}`;
  let lx = x; const mid = Math.round(fs * 2.75), right = width - Math.round(fs * 1.1);
  for (const item of legend(fmt)) {
    const sw = drawSwatch(ctx, item.kind, lx, mid, style, ls);
    const tx = lx + sw + Math.round(fs * 0.35);
    const tw = ctx.measureText(item.text).width;
    if (tx + tw > right) break;
    ctx.fillStyle = style.ink2; ctx.textBaseline = 'middle';
    ctx.fillText(item.text, tx, mid);
    lx = tx + tw + Math.round(fs * 1.1);
  }
  return text;
}

// A standalone picture of the chart: an opaque page of the asked size, the axes with their numbers, the data marks
// and the caption with the legend. Returns the caption it drew, in the language of fmt. opts.scale (default 1) multiplies
// the type sizes and the margins, so a scaled-down preview keeps the proportions of the full picture at its own pixels.
function drawExport(ctx, snap, { width, height }, style, fmt, scale = 1) {
  const fs = Math.max(6, fontSize(width / scale, height / scale) * scale), m = margins(fs);
  const area = { left: m.left, width: Math.max(1, width - m.left - m.right), top: m.top, bottom: Math.max(m.top + 1, height - m.bottom), base: Math.max(m.top + 1, height - m.bottom) };
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = style.paper; ctx.fillRect(0, 0, width, height);
  drawTicks(ctx, snap, area, style, fs, fmt);
  drawData(ctx, snap, area, style, fmt);
  return drawCaption(ctx, snap, style, fs, width, fmt);
}

// The size one export draws at: whole pixels within a range a browser can hold, the caller's choice kept as it is.
const MIN_SIZE = 64, MAX_SIZE = 8192;
function sizeOf(opts = {}) {
  const pick = (v, fallback) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(MAX_SIZE, Math.max(MIN_SIZE, n)) : fallback;
  };
  return { width: pick(opts.width, 1200), height: pick(opts.height, 675) };
}
// The file the export saves: named by its size, so two exports at different sizes never overwrite each other.
function fileName(size) { return `drylay-ttft-${size.width}x${size.height}.png`; }

module.exports = { capture, scaleOf, caption, legend, drawLive, drawExport, fontSize, margins, valueLabel, yTicks, sizeOf, fileName };
