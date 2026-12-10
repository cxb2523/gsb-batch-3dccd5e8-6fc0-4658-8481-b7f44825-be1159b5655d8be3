// Suite "chart-export": the TTFT chart saved as a picture. The size is the caller's and independent of the window; the
// same run and the same options give the same pixels; the picture holds the state at the moment asked, faults and
// samples included, and an empty run still has axes and a caption. Quick repeats each get a whole picture, no download
// link stays behind, and the caption follows the page's language.
import assert from 'node:assert/strict';

const ready = (page) => page.waitForFunction(() => window.__drylay && !document.body.inert);
const frame = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
// A cascade of two LLM models, the small one taken down at 30 s and restored at 90 s: a fault line and failure bars.
const FAULTY = {
  dir: 'h', cfg: { thr: 75 },
  nodes: [
    { id: 's', type: 'source', name: 'Client', x: 40, y: 140, p: { rps: 4 } },
    { id: 'r', type: 'router', name: 'Router', x: 280, y: 140, p: { strategy: 'cascade' } },
    { id: 'a', type: 'llm', name: 'Model A', x: 520, y: 30 },
    { id: 'b', type: 'llm', name: 'Model B', x: 520, y: 250 },
  ],
  edges: [{ id: 'sr', from: 's', to: 'r' }, { id: 'ra', from: 'r', to: 'a' }, { id: 'rb', from: 'r', to: 'b' }],
  events: [{ t: 30, do: 'kill', node: 'a' }, { t: 90, do: 'restore', node: 'a' }],
};
const faulty = async (page) => {
  await page.locator('#menu summary').click();
  await page.locator('#menu [data-dlg="json"]').click();
  await page.locator('#json').fill(JSON.stringify(FAULTY));
  await page.locator('#json-load').click();
  await page.locator('#dlg-json').waitFor({ state: 'hidden' });
};
const runTo = async (page, t) => {
  await page.locator('[data-sp="16"]').click();
  await page.locator('#run').click();
  await page.waitForFunction((x) => window.__drylay.sim.t >= x, t);
  await page.locator('#run').click();
  await frame(page);
};
// An export as base64 and the size it claims.
const bytes = (page, opts) => page.evaluate(async (o) => {
  const out = await window.__drylay.exportChart(o);
  const buf = await out.blob.arrayBuffer(); const u = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192));
  return { b64: btoa(s), width: out.width, height: out.height, name: out.fileName };
}, opts);
const isPng = (b64) => Buffer.from(b64, 'base64').subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
const size = (b64) => { const b = Buffer.from(b64, 'base64'); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

export const checks = [
  {
    name: 'a run exports a picture at the caller size, the same pixels twice, and independent of the window',
    async run({ open }) {
      const one = await open({ viewport: { width: 1280, height: 800 } });
      await ready(one.page);
      await faulty(one.page);
      await runTo(one.page, 120);
      const a = await bytes(one.page, { width: 1200, height: 675 });
      const b = await bytes(one.page, { width: 1200, height: 675 });
      assert.ok(isPng(a.b64), 'a PNG');
      assert.deepEqual(size(a.b64), [1200, 675], 'the PNG is the size asked');
      assert.equal(a.b64, b.b64, 'the same run and options give the same pixels');
      assert.equal(a.name, 'drylay-ttft-1200x675.png');
      // A second window of another shape, the same run: the same picture, and another size to prove independence.
      const two = await open({ viewport: { width: 900, height: 1400 } });
      await ready(two.page);
      await faulty(two.page);
      await runTo(two.page, 120);
      assert.equal((await bytes(two.page, { width: 1200, height: 675 })).b64, a.b64, 'the window does not change the picture');
      const c = await bytes(two.page, { width: 800, height: 600 });
      assert.deepEqual(size(c.b64), [800, 600], 'another size is drawn at it');
      assert.notEqual(c.b64, a.b64, 'a different size is a different picture');
    },
  },
  {
    name: 'a mid-run export holds the samples and fault so far; a reset run still draws axes and a caption',
    async run({ open }) {
      const { page } = await open({ viewport: { width: 1200, height: 800 } });
      await faulty(page);
      await page.locator('[data-sp="16"]').click();
      await page.locator('#run').click();
      await page.waitForFunction(() => window.__drylay.sim.t >= 45);
      const mid = await page.evaluate(async () => {
        const s = window.__drylay.sim;
        const out = await window.__drylay.exportChart({ width: 900, height: 500 });
        return { t: s.t, samples: s.hist.filter((p) => p.ttft95 != null).length, faults: s.events.length, bytes: out.blob.size };
      });
      assert.ok(mid.t > 45, 'the run went on during the export');
      assert.ok(mid.samples > 0 && mid.faults > 0, 'the export saw samples and the fault');
      assert.ok(mid.bytes > 10000, 'the picture is not blank');
      assert.equal(await page.evaluate(() => window.__drylay.sim.t > 45), true, 'the page is still live');
      await page.locator('#run').click();
      await page.locator('#reset').click();
      await frame(page);
      const ink = await page.evaluate(async () => {
        const out = await window.__drylay.exportChart({ width: 640, height: 400 });
        const img = new Image(); const url = URL.createObjectURL(out.blob);
        await new Promise((r) => { img.onload = r; img.src = url; });
        const c = document.createElement('canvas'); c.width = 640; c.height = 400;
        const x = c.getContext('2d'); x.drawImage(img, 0, 0); URL.revokeObjectURL(url);
        const d = x.getImageData(0, 0, 640, 400).data, bg = [d[0], d[1], d[2]];
        let marks = 0;
        for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) > 12) marks++;
        return { t: window.__drylay.sim.t, marks };
      });
      assert.equal(ink.t, 0, 'the run is reset');
      assert.ok(ink.marks > 1000, `an empty run still draws axes and a caption, ${ink.marks} marks`);
    },
  },
  {
    name: 'quick repeats each get a whole picture and leave no download link on the page',    async run({ open }) {
      const { page } = await open({ viewport: { width: 1280, height: 800 } });
      await faulty(page);
      await runTo(page, 40);
      const many = await page.evaluate(async () => {
        const jobs = [];
        for (let i = 0; i < 10; i++) jobs.push(window.__drylay.exportChart({ width: 640 + (i % 3) * 20, height: 400 }).then((o) => o.width + 'x' + o.height + ':' + o.blob.size));
        const out = await Promise.all(jobs);
        return { out, links: document.querySelectorAll('a[download]').length };
      });
      assert.equal(many.out.length, 10, 'each click has its own result');
      assert.ok(many.out.every((s) => !/:0$/.test(s)), `no empty picture among them: ${many.out.join(', ')}`);
      assert.equal(many.links, 0, 'no download link stays on the page');
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => document.querySelectorAll('a[download]').length), 0, 'and none after a moment');
    },
  },
  {
    name: 'the dialog previews the picture; a preset sets the size; the caption follows the language',
    async run({ open }) {
      const { page } = await open({ viewport: { width: 1280, height: 800 }, hash: '?lang=en' });
      await faulty(page);
      await runTo(page, 60);
      // The chart carries its own export button: it opens the dialog without going through the menu.
      await page.locator('#ch-export').click();
      await page.waitForFunction(() => document.querySelector('#dlg-export').open && document.querySelector('#ex-preview').width > 0);
      assert.equal(await page.locator('#dlg-export').isVisible(), true, 'the chart button opens the dialog');
      await page.waitForTimeout(500);
      assert.equal(await page.locator('#ex-preview').isVisible(), true, 'the preview shows');
      assert.equal(await page.locator('#ex-width').inputValue(), '1200');
      await page.locator('[data-preset="square"]').click();
      assert.equal(await page.locator('#ex-width').inputValue(), '1080', 'a preset sets the size');
      assert.equal(await page.locator('#ex-height').inputValue(), '1080');
      assert.equal(await page.locator('[data-preset="square"]').getAttribute('aria-pressed'), 'true');
      // The caption band differs between languages: the text is drawn in the language of the page.
      const band = () => page.evaluate(async () => {
        const out = await window.__drylay.exportChart({ width: 900, height: 500 });
        const img = new Image(); const url = URL.createObjectURL(out.blob);
        await new Promise((r) => { img.onload = r; img.src = url; });
        const c = document.createElement('canvas'); c.width = 900; c.height = 500;
        const x = c.getContext('2d'); x.drawImage(img, 0, 0); URL.revokeObjectURL(url);
        const d = x.getImageData(0, 0, 900, 80).data; let s = 0;
        for (let i = 0; i < d.length; i += 7) s = (s * 31 + d[i]) >>> 0;
        return s;
      });
      const en = await band();
      await page.locator('#dlg-export [data-close]').click();
      await page.locator('#language').click();
      await page.waitForFunction(() => document.documentElement.lang === 'ru');
      await frame(page);
      assert.notEqual(await band(), en, 'the Russian caption differs from the English one');
    },
  },
];
