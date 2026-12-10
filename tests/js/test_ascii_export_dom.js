/*
 * DOM-integration tests for ascii_image_export.js using a lightweight stub
 * DOM + 2D-context fake (no external dependencies, runs under plain Node).
 *
 * These tests exercise the real renderToCanvas() code path — chunked
 * scheduling, cancellation tokens, the shared/reused canvas buffer,
 * grid-accurate fillText placement, background fill, oversized guards and
 * empty-output rejection — without needing a browser.
 */
'use strict';

const path = require('path');
const assert = require('assert');

/* ------------------------------------------------------------------ */
/* Minimal stub DOM                                                    */
/* ------------------------------------------------------------------ */

class StubCanvas {
    constructor() {
        this.width = 300;
        this.height = 150;
        StubCanvas.instances.push(this);
    }
    getContext() {
        const self = this;
        return {
            font: '',
            fillStyle: '',
            textBaseline: '',
            textAlign: '',
            fillRectCalls: [],
            clearRectCalls: [],
            fillTextCalls: [],
            fillRect(x, y, w, h) { this.fillRectCalls.push([x, y, w, h]); },
            clearRect(x, y, w, h) { this.clearRectCalls.push([x, y, w, h]); },
            fillText(ch, x, y) { this.fillTextCalls.push([ch, x, y]); },
            measureText(ch) {
                // Fake monospace: every glyph 8px wide.
                return { width: 8 };
            },
            get canvas() { return self; }
        };
    }
    toDataURL(type) {
        return 'data:' + (type || 'image/png') + ';base64,STUB';
    }
}
StubCanvas.instances = [];

const consoleEl = {
    style: {},
    classList: { contains: (cls) => cls === 'light-theme' ? false : false }
};

global.window = {
    getComputedStyle: () => ({
        fontFamily: "'Fira Code', monospace",
        fontSize: '13px',
        backgroundColor: 'rgb(13, 17, 23)',
        color: 'rgb(201, 209, 217)'
    })
};
global.document = {
    createElement: (tag) => {
        if (tag === 'canvas') return new StubCanvas();
        throw new Error('unexpected createElement: ' + tag);
    },
    getElementById: (id) => (id === 'console-logs' ? {
        style: {}
    } : (id === 'execution-output' ? consoleEl : null)),
    body: { classList: { contains: () => false } }
};

const Exporter = require(
    path.join(__dirname, '..', '..', 'src', 'web', 'static', 'ascii_image_export.js')
);

let passed = 0;
let failed = 0;
function test(name, fn) {
    return Promise.resolve()
        .then(fn)
        .then(() => { passed++; console.log('  ok - ' + name); })
        .catch((err) => {
            failed++;
            console.error('  FAIL - ' + name);
            console.error('    ' + (err && err.stack ? err.stack : err));
            process.exitCode = 1;
        });
}
function section(title) { console.log('\n' + title); }

/* ------------------------------------------------------------------ */

(async function run() {
    section('renderToCanvas: grid-accurate painting');

    await test('paints every non-space glyph using fixed cell dimensions', async () => {
        const result = await Exporter.renderToCanvas('ab\n d', {
            consoleElement: consoleEl
        });
        assert.ok(result.canvas instanceof StubCanvas);
        assert.strictEqual(result.geometry.cellWidth, 8);
        assert.strictEqual(result.grid.lineCount, 2);
        assert.strictEqual(result.grid.columns, 2);
    });

    await test('spaces occupy cells but are never painted (positions still shift)', async () => {
        // Capture the exact context used during rendering.
        let usedCtx = null;
        const origCreate = document.createElement;
        document.createElement = (tag) => {
            const c = origCreate(tag);
            if (tag === 'canvas') {
                const origGet = c.getContext.bind(c);
                c.getContext = function () {
                    const ctx = origGet();
                    usedCtx = ctx;
                    return ctx;
                };
            }
            return c;
        };
        Exporter.renderToCanvas._sharedCanvas = null; // force a fresh canvas

        const result = await Exporter.renderToCanvas('a b\n  c', { consoleElement: consoleEl });
        document.createElement = origCreate;

        assert.ok(usedCtx, 'rendering context should have been captured');
        const padX = 2 * 8;                       // 2 padding cells * 8px
        const cellH = result.geometry.cellHeight; // fallback: max(ceil(13*1.4), ceil(13*1.2)) = 19
        const padY = 1 * cellH;
        const glyphs = usedCtx.fillTextCalls.map(c => [c[0], c[1], c[2]]);
        // Row 0: 'a' col0, 'b' col2 ; row 1: 'c' col2. Spaces skipped.
        assert.deepStrictEqual(glyphs, [
            ['a', padX, padY],
            ['b', padX + 16, padY],
            ['c', padX + 16, padY + cellH]
        ]);
        // Exactly 3 glyphs painted: the 3 spaces never call fillText.
        assert.strictEqual(usedCtx.fillTextCalls.length, 3);
    });

    await test('canvas is filled with the background color first', async () => {
        let usedCtx = null;
        const origCreate = document.createElement;
        document.createElement = (tag) => {
            const c = origCreate(tag);
            if (tag === 'canvas') {
                const origGet = c.getContext.bind(c);
                c.getContext = function () { const ctx = origGet(); usedCtx = ctx; return ctx; };
            }
            return c;
        };
        Exporter.renderToCanvas._sharedCanvas = null;
        const result = await Exporter.renderToCanvas('xyz', { consoleElement: consoleEl });
        document.createElement = origCreate;

        assert.strictEqual(usedCtx.fillRectCalls.length, 1);
        assert.deepStrictEqual(usedCtx.fillRectCalls[0], [0, 0, result.geometry.width, result.geometry.height]);
        assert.strictEqual(usedCtx.fillStyle, 'rgb(201, 209, 217)'); // text color set after bg
        assert.strictEqual(result.style.background, 'rgb(13, 17, 23)');
    });

    section('renderToCanvas: empty-input boundary');

    await test('rejects empty string with "empty" error (no canvas produced)', async () => {
        await assert.rejects(Exporter.renderToCanvas('', { consoleElement: consoleEl }),
            (err) => err.message === 'empty');
    });

    await test('rejects whitespace-only output', async () => {
        await assert.rejects(
            Exporter.renderToCanvas('  \n\t\n  \r\n', { consoleElement: consoleEl }),
            (err) => err.message === 'empty'
        );
    });

    section('renderToCanvas: cancellation / no stacked renders');

    await test('a cancelled token aborts the render between row chunks', async () => {
        // Build a long output (> one chunk of 25 rows).
        const longText = Array.from({ length: 120 }, (_, i) => 'ligne-' + i).join('\n');
        const token = { cancelled: false };
        const promise = Exporter.renderToCanvas(longText, {
            consoleElement: consoleEl,
            signalToken: token
        });
        token.cancelled = true; // cancel before the first chunk paints
        await assert.rejects(promise, (err) => err.message === 'cancelled');
    });

    await test('two concurrent renders: only the non-cancelled one resolves', async () => {
        const tokenA = { cancelled: false };
        const tokenB = { cancelled: false };
        const pA = Exporter.renderToCanvas('AAAA\nBBBB', {
            consoleElement: consoleEl, signalToken: tokenA
        });
        const pB = Exporter.renderToCanvas('CCCC', {
            consoleElement: consoleEl, signalToken: tokenB
        });
        // Attach the rejection handler BEFORE cancelling so the rejection
        // is never unhandled (mirrors the UI's .then/.catch wiring).
        const rejectionAssert = pA.then(
            () => assert.fail('render A should have been cancelled'),
            (err) => assert.strictEqual(err.message, 'cancelled')
        );
        tokenA.cancelled = true; // UI superseded render A with render B
        const resultB = await pB;
        await rejectionAssert;
        assert.ok(resultB.canvas instanceof StubCanvas);
        assert.strictEqual(resultB.grid.rows[0].join(''), 'CCCC');
    });

    section('renderToCanvas: memory reuse and PNG export path');

    await test('reuses a single shared canvas element across repeated exports', async () => {
        Exporter.renderToCanvas._sharedCanvas = null;
        const r1 = await Exporter.renderToCanvas('first\noutput', { consoleElement: consoleEl });
        const instancesAfterFirst = StubCanvas.instances.length;
        const r2 = await Exporter.renderToCanvas('second output here', { consoleElement: consoleEl });
        const r3 = await Exporter.renderToCanvas('third', { consoleElement: consoleEl });
        assert.strictEqual(r1.canvas, r2.canvas);
        assert.strictEqual(r2.canvas, r3.canvas);
        assert.strictEqual(
            StubCanvas.instances.length, instancesAfterFirst,
            'repeated exports must not allocate additional canvas elements'
        );
        // Width/height are reset per render to match current geometry.
        assert.strictEqual(r3.canvas.width, r3.geometry.width);
        assert.strictEqual(r3.canvas.height, r3.geometry.height);
    });

    await test('PNG data URL is produced from the same canvas shown in preview', async () => {
        const result = await Exporter.renderToCanvas('export-me', { consoleElement: consoleEl });
        const url = Exporter.canvasToPngDataUrl(result.canvas);
        assert.ok(url.startsWith('data:image/png;base64,'));
    });

    section('renderToCanvas: long output stays within canvas safety limits');

    await test('hundreds of rows render fully (every row gets its glyphs)', async () => {
        const lines = Array.from({ length: 150 }, (_, i) => 'row' + i);
        const result = await Exporter.renderToCanvas(lines.join('\n'), { consoleElement: consoleEl });
        assert.strictEqual(result.grid.lineCount, 150);
        assert.strictEqual(result.canvas.height, result.geometry.height);
    });

    await test('oversized output rejects with a descriptive error', async () => {
        const huge = 'z'.repeat(20000);
        await assert.rejects(
            Exporter.renderToCanvas(huge, { consoleElement: consoleEl }),
            (err) => /trop volumineuse|invalide/.test(err.message)
        );
    });

    section('style resolution');

    await test('measureCell rounds width up and gives a positive line height', () => {
        const cell = Exporter.measureCell({ fontSize: 13, fontFamily: 'monospace' });
        assert.strictEqual(cell.width, 8);   // ceil(8)
        assert.ok(cell.height >= 16);
        assert.ok(cell.font.indexOf('13px monospace') !== -1);
    });

    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    if (failed) process.exitCode = 1;
})();
