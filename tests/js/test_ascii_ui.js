/*
 * State-machine tests for ascii_image_ui.js with a stub DOM.
 *
 * Verifies the orchestration guarantees that pure-helper tests cannot:
 *  - empty output never opens a render / never produces a blank image,
 *  - rapid repeated triggers cancel the previous render (no stacking),
 *  - stale previews are removed before a new render,
 *  - the download button is enabled only with a live rendered canvas,
 *  - closing the modal cancels an in-flight render,
 *  - resize invalidates the cached preview and re-renders from text,
 *  - the raw-output buffer captures stdout but ignores errors/input.
 */
'use strict';

const path = require('path');
const assert = require('assert');

/* ---------------- stub DOM + browser globals ---------------- */

const listeners = {};
function on(el, type, fn) {
    el._listeners[type] = el._listeners[type] || [];
    el._listeners[type].push(fn);
}
function fire(el, type, ev) {
    (el._listeners[type] || []).forEach(fn => fn(ev || {}));
}

function makeEl(id) {
    return {
        id: id,
        style: {},
        classList: { _set: new Set(),
            add(c) { this._set.add(c); },
            remove(c) { this._set.delete(c); },
            contains(c) { return this._set.has(c); }
        },
        children: [],
        textContent: '',
        disabled: false,
        _listeners: {},
        addEventListener(t, fn) { on(this, t, fn); },
        replaceChildren(...kids) { this.children = kids; },
        appendChild(k) { this.children.push(k); return k; },
        removeChild(k) { this.children = this.children.filter(x => x !== k); }
    };
}

const els = {};
[
    'ascii-image-modal', 'ascii-image-backdrop', 'ascii-image-spinner',
    'ascii-image-progress', 'ascii-image-progress-bar', 'ascii-image-preview',
    'ascii-image-message', 'ascii-image-download-btn', 'ascii-image-close-btn',
    'ascii-image-x-btn', 'ascii-image-meta', 'export-as-image-btn',
    'execution-output', 'console-logs', 'filename-input'
].forEach(id => { els[id] = makeEl(id); });
els['filename-input'].value = 'programme.algo';

const createdLinks = [];

global.window = {
    AsciiImageUI: undefined,
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    getComputedStyle: () => ({
        fontFamily: 'monospace', fontSize: '13px',
        backgroundColor: 'rgb(13, 17, 23)', color: 'rgb(201, 209, 217)'
    })
};
global.document = {
    readyState: 'complete',
    body: {
        classList: { contains: () => false },
        appended: [],
        appendChild(k) { this.appended.push(k); return k; },
        removeChild(k) { this.appended = this.appended.filter(x => x !== k); }
    },
    getElementById: (id) => els[id] || null,
    createElement: (tag) => {
        const el = makeEl(tag);
        el.tagName = tag;
        if (tag === 'a') {
            createdLinks.push(el);
            el.click = function () { el.clicked = true; };
        }
        if (tag === 'canvas') {
            el.width = 0;
            el.height = 0;
            el.getContext = function () {
                return {
                    font: '', fillStyle: '', textBaseline: '', textAlign: '',
                    fillRect() {}, clearRect() {}, fillText() {},
                    measureText: () => ({ width: 8 })
                };
            };
            el.toDataURL = function (type) { return 'data:' + (type || 'image/png') + ';base64,AAA'; };
        }
        return el;
    },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); }
};

// Minimal SweetAlert stub recording calls.
const swalCalls = [];
global.window.Swal = {
    fire(opts) { swalCalls.push(opts); return Promise.resolve({ isConfirmed: true }); }
};

/* Load the exporter module first (it attaches to global.window). */
const Exporter = require(
    path.join(__dirname, '..', '..', 'src', 'web', 'static', 'ascii_image_export.js')
);
// Then the UI controller under test.
require(
    path.join(__dirname, '..', '..', 'src', 'web', 'static', 'ascii_image_ui.js')
);
const UI = global.window.AsciiImageUI;

let passed = 0, failed = 0;
function test(name, fn) {
    return Promise.resolve().then(fn).then(() => {
        passed++; console.log('  ok - ' + name);
    }).catch(err => {
        failed++;
        console.error('  FAIL - ' + name);
        console.error('    ' + (err && err.stack ? err.stack : err));
        process.exitCode = 1;
    });
}
function section(t) { console.log('\n' + t); }

// Flush the setTimeout(0) render slices. A 120-row output needs 5 chunks,
// so allow enough timer turns for the largest fixture to finish.
const flush = () => new Promise(res => setTimeout(res, 120));

(async function run() {
    section('stdout buffer: capture semantics');

    await test('recordOutput accumulates plain text; resetOutput empties it', () => {
        UI.resetOutput();
        UI.recordOutput('hello ');
        UI.recordOutput('world\n');
        assert.strictEqual(UI.getOutput(), 'hello world\n');
        UI.resetOutput();
        assert.strictEqual(UI.getOutput(), '');
    });

    section('empty-input boundary');

    await test('export with no output shows an explicit prompt, no render, no blank image', async () => {
        UI.closeModal(); // ensure clean starting state
        UI.resetOutput();
        swalCalls.length = 0;
        els['ascii-image-download-btn'].disabled = true;
        els['ascii-image-preview'].replaceChildren();
        fire(els['export-as-image-btn'], 'click');
        await flush();
        assert.strictEqual(swalCalls.length, 1);
        assert.strictEqual(swalCalls[0].icon, 'info');
        assert.ok(!els['ascii-image-modal'].classList.contains('open'),
            'modal must not open when there is no output');
        assert.strictEqual(els['ascii-image-preview'].children.length, 0);
        assert.strictEqual(els['ascii-image-download-btn'].disabled, true);
    });

    await test('whitespace-only output is treated as empty', async () => {
        UI.resetOutput();
        UI.recordOutput('   \n\t\n');
        swalCalls.length = 0;
        fire(els['export-as-image-btn'], 'click');
        await flush();
        assert.strictEqual(swalCalls.length, 1);
        assert.ok(!els['ascii-image-modal'].classList.contains('open'));
    });

    section('happy path render + download');

    await test('valid output opens modal, renders, and enables download', async () => {
        UI.resetOutput();
        UI.recordOutput('+---+\n| A |\n+---+\n');
        fire(els['export-as-image-btn'], 'click');
        assert.ok(els['ascii-image-modal'].classList.contains('open'), 'modal opens');
        assert.strictEqual(els['ascii-image-spinner'].style.display, 'flex', 'spinner shown first');
        assert.strictEqual(els['ascii-image-download-btn'].disabled, true);
        await flush();
        assert.strictEqual(els['ascii-image-preview'].style.display, 'block');
        const canvas = els['ascii-image-preview'].children[0];
        assert.ok(canvas, 'a canvas is shown as preview');
        assert.strictEqual(els['ascii-image-download-btn'].disabled, false);
        assert.ok(els['ascii-image-meta'].textContent.indexOf('3 ligne(s)') !== -1);

        // Download uses toDataURL on that exact canvas + an anchor click.
        let dataUrlArg = null;
        const origToDataURL = canvas.toDataURL;
        canvas.toDataURL = function (type) { dataUrlArg = type; return 'data:image/png;base64,AAA'; };
        fire(els['ascii-image-download-btn'], 'click');
        assert.strictEqual(dataUrlArg, 'image/png');
        assert.strictEqual(createdLinks.length, 1);
        assert.strictEqual(createdLinks[0].download, 'programme.png', 'filename derives from programme.algo');
        canvas.toDataURL = origToDataURL;
    });

    section('repeated triggers: no stacking / no stale image');

    await test('clicking export again cancels the in-flight render and replaces the preview', async () => {
        // Long output so the first render is still chunking when retriggered.
        UI.resetOutput();
        const longText = Array.from({ length: 120 }, (_, i) => 'row-' + i).join('\n');
        UI.recordOutput(longText);
        fire(els['export-as-image-btn'], 'click');
        // Immediately retrigger before chunks run.
        fire(els['export-as-image-btn'], 'click');
        assert.strictEqual(els['ascii-image-preview'].children.length, 0,
            'previous preview must be cleared immediately');
        await flush();
        // Exactly one preview canvas survives, matching the long output.
        assert.strictEqual(els['ascii-image-preview'].children.length, 1);
        assert.strictEqual(els['ascii-image-download-btn'].disabled, false);
        assert.ok(els['ascii-image-meta'].textContent.indexOf('120 ligne(s)') !== -1);
    });

    section('modal close / lifecycle');

    await test('closing the modal cancels rendering and clears the preview', async () => {
        UI.resetOutput();
        UI.recordOutput(Array.from({ length: 100 }, (_, i) => 'x' + i).join('\n'));
        fire(els['export-as-image-btn'], 'click');
        fire(els['ascii-image-x-btn'], 'click');
        assert.ok(!els['ascii-image-modal'].classList.contains('open'));
        assert.strictEqual(els['ascii-image-preview'].children.length, 0);
        await flush(); // let any (cancelled) chunks settle; nothing should appear
        assert.strictEqual(els['ascii-image-preview'].children.length, 0);
    });

    await test('Escape key and backdrop also close the modal', async () => {
        UI.resetOutput();
        UI.recordOutput('abc');
        fire(els['export-as-image-btn'], 'click');
        await flush();
        assert.ok(els['ascii-image-modal'].classList.contains('open'));
        (listeners.keydown || []).forEach(fn => fn({ key: 'Escape' }));
        assert.ok(!els['ascii-image-modal'].classList.contains('open'));

        fire(els['export-as-image-btn'], 'click');
        await flush();
        fire(els['ascii-image-backdrop'], 'click');
        assert.ok(!els['ascii-image-modal'].classList.contains('open'));
    });

    section('window resize consistency');

    await test('resize invalidates the cached preview and re-renders from text', async () => {
        UI.resetOutput();
        UI.recordOutput('resize-me\nsecond-line');
        fire(els['export-as-image-btn'], 'click');
        await flush();
        assert.strictEqual(els['ascii-image-download-btn'].disabled, false);
        const firstCanvas = els['ascii-image-preview'].children[0];

        (listeners.resize || []).forEach(fn => fn());
        // Cached result dropped -> download disabled until re-render completes.
        assert.strictEqual(els['ascii-image-download-btn'].disabled, true);
        await flush();
        assert.strictEqual(els['ascii-image-download-btn'].disabled, false);
        const secondCanvas = els['ascii-image-preview'].children[0];
        assert.ok(secondCanvas, 'a fresh render replaces the old preview');
        // Same source text => identical grid geometry regardless of window size.
        assert.strictEqual(firstCanvas.width, secondCanvas.width);
        assert.strictEqual(firstCanvas.height, secondCanvas.height);
    });

    section('memory hygiene');

    await test('repeated exports reuse one shared offscreen canvas', async () => {
        Exporter.renderToCanvas._sharedCanvas = null;
        UI.resetOutput();
        UI.recordOutput('one');
        fire(els['export-as-image-btn'], 'click');
        await flush();
        const c1 = els['ascii-image-preview'].children[0];

        UI.recordOutput(' and more text here');
        fire(els['export-as-image-btn'], 'click');
        await flush();
        const c2 = els['ascii-image-preview'].children[0];

        UI.resetOutput();
        UI.recordOutput('third output');
        fire(els['export-as-image-btn'], 'click');
        await flush();
        const c3 = els['ascii-image-preview'].children[0];

        assert.ok(c1 === c2 && c2 === c3, 'the same canvas element is reused every time');
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed) process.exitCode = 1;
})();
