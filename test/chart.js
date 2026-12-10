'use strict';
// The TTFT chart without a page: what it captures from a run, the scale it chooses, its caption in both languages,
// and the geometry the standalone picture draws at. The drawing itself needs a canvas; these checks pin the data and
// the numbers an export cannot get wrong.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Sim } = require('../sim.js');
const { template, planOf } = require('../types.js');
const chart = require('../ui/chart.js');
const i18n = require('../i18n.js');

// A word and number table like ui/format.js, in the language asked, matching what the page passes the chart. The real
// module reads the page for its language; this one takes the language as an argument.
function fmt(lang) {
  i18n.set(lang);
  const locale = lang === 'ru' ? 'ru-RU' : 'en-US';
  const nf = [0, 1, 2, 3].map((d) => new Intl.NumberFormat(locale, { minimumFractionDigits: d, maximumFractionDigits: d }));
  const tr = i18n.t;
  return {
    tr,
    message: (en, ru, ...v) => tr(en, ru).replace(/\{(\d+)\}/g, (_, i) => v[i]),
    fixed: (v, d) => nf[d].format(v),
    num: (v) => nf[0].format(v),
    clock: (t) => { t += 1e-6; return Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0'); },
  };
}
const graph = () => {
  const g = template('gateway', 'h');
  g.events = [{ t: 30, do: 'kill', node: g.nodes[1].id }];
  return g;
};
const stepTo = (sim, t) => { while (sim.t < t - 1e-9) sim.step(0.01); };
const simOf = (g) => { const s = new Sim(g, 1); s.plan = planOf(g); return s; };

test('the caption is in the language of the page and states the value scale', () => {
  const sim = simOf(graph()), out = {};
  stepTo(sim, 120);
  for (const lang of ['en', 'ru']) out[lang] = chart.caption(chart.capture(sim), fmt(lang));
  assert.match(out.en, /^TTFT p95, scale to \d+ s/);
  assert.match(out.ru, /^TTFT p95, шкала до \d+ с/);
  assert.i18n = i18n.set('en');
  assert.ok(out.en.includes('·') && out.ru.includes(';'), `both captions: ${out.en} | ${out.ru}`);
});

test('a run with no samples still has a caption that says so, and a scale to draw', () => {
  const sim = simOf(graph());
  const snap = chart.capture(sim);
  assert.equal(snap.t1, 10, 'a shorter-than-10 s run is shown as 10 s wide');
  assert.equal(chart.scaleOf(snap), 1, 'the scale of an empty run is 1 s');
  assert.equal(chart.caption(snap, fmt('en')), 'TTFT p95, scale to 1 s · no samples yet');
  assert.equal(chart.caption(snap, fmt('ru')), 'TTFT p95, шкала до 1 с; выборок пока нет');
  i18n.set('en');
});

test('the capture holds the samples and faults that exist now, not later ones', () => {
  const g = graph(), sim = simOf(g);
  stepTo(sim, 40);
  const snap = chart.capture(sim);
  const done = sim.hist.filter((p) => p.t >= snap.t0 && p.t <= snap.t1);
  assert.equal(snap.hist.length, done.length, 'every sample up to the moment is kept');
  assert.ok(snap.hist.every((p) => p.t <= snap.t1), 'no sample after the moment');
  assert.deepEqual(snap.events.map((e) => Math.round(e.t)), [30], 'the fault so far is there');
  const t = snap.hist.length, more = sim.hist.length;
  stepTo(sim, 60);
  assert.equal(snap.hist.length, t, 'the copy is frozen');
  assert.ok(sim.hist.length > more, 'the run itself went on');
});

test('the value axis uses a round step and holds the peak under its top', () => {
  for (const max of [0, 0.03, 0.4, 1.7, 7, 22.5, 55, 260]) {
    const snap = { t0: 0, t1: 60, shown: 60, hist: [{ t: 30, rps: 1, ttft95: max || null, failShare: 0 }], events: [] };
    const top = chart.scaleOf(snap), { values, step } = chart.yTicks(top);
    assert.ok(top >= max * 1.15 || top === 1, `the top covers the peak ${max}`);
    assert.ok(values[0] === 0 && values[values.length - 1] >= max - 1e-9, 'the ticks span the data');
    const mant = step / Math.pow(10, Math.floor(Math.log10(step) + 1e-9));
    assert.ok([1, 2, 5, 10].includes(Math.round(mant * 1e6) / 1e6), `the step ${step} is 1, 2 or 5 by a power of ten`);
  }
  assert.equal(chart.valueLabel(5, 5, fmt('en')), '5', 'a round value has no decimals');
  assert.equal(chart.valueLabel(0.05, 0.05, fmt('en')), '0.05', 'a small step keeps its decimals');
  i18n.set('en');
});

test('the picture keeps a readable type size and leaves the axes room at every size', () => {
  for (const [w, h] of [[640, 400], [1200, 675], [1080, 1080], [1920, 800], [4000, 3000]]) {
    const fs = chart.fontSize(w, h), m = chart.margins(fs), area = { left: m.left, width: w - m.left - m.right, top: m.top, bottom: h - m.bottom };
    assert.ok(fs >= 11 && fs <= 18, `${w}×${h}: a type size between 11 and 18, got ${fs}`);
    assert.ok(area.width >= w * 0.7, `${w}×${h}: the plot takes most of the width`);
    assert.ok(area.top >= fs * 3, `${w}×${h}: the caption and legend fit above the plot`);
  }
});

test('an export size is whole pixels within a browser-safe range, and the file names its size', () => {
  assert.deepEqual(chart.sizeOf({}), { width: 1200, height: 675 }, 'the default size');
  assert.deepEqual(chart.sizeOf({ width: '800', height: '600' }), { width: 800, height: 600 }, 'text numbers are read');
  assert.deepEqual(chart.sizeOf({ width: 10000, height: 10 }), { width: 8192, height: 64 }, 'a huge or tiny size is clamped');
  assert.deepEqual(chart.sizeOf({ width: NaN, height: undefined }), { width: 1200, height: 675 }, 'a missing size falls back');
  assert.deepEqual(chart.sizeOf({ width: 0, height: 0 }), { width: 64, height: 64 }, 'an explicit zero clamps to the minimum');
  assert.equal(chart.fileName({ width: 800, height: 600 }), 'drylay-ttft-800x600.png');
});
