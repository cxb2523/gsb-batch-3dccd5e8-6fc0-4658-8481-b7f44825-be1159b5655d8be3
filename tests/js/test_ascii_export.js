/*
 * Unit tests for the pure grid/geometry helpers in ascii_image_export.js.
 * Runs under plain Node (no DOM):  node tests/js/test_ascii_export.js
 */
'use strict';

const assert = require('assert');
const path = require('path');
const Exporter = require(
    path.join(__dirname, '..', '..', 'src', 'web', 'static', 'ascii_image_export.js')
);

let passed = 0;
function test(name, fn) {
    try {
        fn();
        passed++;
        console.log('  ok - ' + name);
    } catch (err) {
        console.error('  FAIL - ' + name);
        console.error('    ' + (err && err.stack ? err.stack : err));
        process.exitCode = 1;
    }
}
function section(title) {
    console.log('\n' + title);
}

/* ---------------- textToGrid ---------------- */

section('textToGrid: line splitting and empty lines');

test('splits lines and reports dimensions', () => {
    const r = Exporter.textToGrid('abc\ndefgh', 4);
    assert.strictEqual(r.lineCount, 2);
    assert.strictEqual(r.columns, 5);
    assert.deepStrictEqual(r.rows.map(cells => cells.join('')), ['abc', 'defgh']);
});

test('keeps interior and leading blank lines (they must not be swallowed)', () => {
    const r = Exporter.textToGrid('a\n\n\nb', 4);
    assert.strictEqual(r.lineCount, 4);
    assert.deepStrictEqual(
        r.rows.map(cells => cells.join('')),
        ['a', '', '', 'b']
    );
});

test('a single trailing newline does not create a phantom blank row', () => {
    const r = Exporter.textToGrid('hello\n', 4);
    assert.strictEqual(r.lineCount, 1);
    assert.strictEqual(r.rows[0].join(''), 'hello');
});

test('multiple trailing newlines keep all but one blank row', () => {
    const r = Exporter.textToGrid('hello\n\n\n', 4);
    // "hello\n\n\n" -> drop final \n -> "hello\n\n" -> 3 rows
    assert.strictEqual(r.lineCount, 3);
    assert.deepStrictEqual(
        r.rows.map(cells => cells.join('')),
        ['hello', '', '']
    );
});

test('CRLF and CR line endings are normalized to LF', () => {
    const r = Exporter.textToGrid('a\r\nb\rc', 4);
    assert.strictEqual(r.lineCount, 3);
    assert.deepStrictEqual(r.rows.map(c => c.join('')), ['a', 'b', 'c']);
});

test('empty string yields one empty row, zero columns', () => {
    const r = Exporter.textToGrid('', 4);
    assert.strictEqual(r.lineCount, 1);
    assert.strictEqual(r.columns, 0);
    assert.deepStrictEqual(r.rows[0], []);
});

test('whitespace-only lines preserve spaces as cells', () => {
    const r = Exporter.textToGrid('   \na b', 4);
    assert.strictEqual(r.lineCount, 2);
    assert.strictEqual(r.columns, 3);
    assert.deepStrictEqual(r.rows[0], [' ', ' ', ' ']);
    assert.deepStrictEqual(r.rows[1], ['a', ' ', 'b']);
});

section('textToGrid: tab expansion to fixed columns');

test('tab expands to TAB_SIZE columns from column 0', () => {
    const r = Exporter.textToGrid('\tx', 4);
    assert.strictEqual(r.rows[0].join(''), '    x');
    assert.strictEqual(r.rows[0].length, 5);
});

test('tab aligns to the next tab stop (partial advance)', () => {
    const r = Exporter.textToGrid('ab\tx', 4);
    // 'ab' occupies columns 0,1 -> tab fills cols 2,3 -> 2 spaces
    assert.deepStrictEqual(r.rows[0], ['a', 'b', ' ', ' ', 'x']);
});

test('tab at a tab stop inserts a full tab width', () => {
    const r = Exporter.textToGrid('abcd\tx', 4);
    assert.deepStrictEqual(r.rows[0], ['a', 'b', 'c', 'd', ' ', ' ', ' ', ' ', 'x']);
});

test('consecutive tabs each advance to their own tab stop', () => {
    const r = Exporter.textToGrid('\t\tz', 4);
    assert.strictEqual(r.rows[0].length, 9);
    assert.strictEqual(r.rows[0][8], 'z');
});

test('tab size 8 honors custom stops', () => {
    const r = Exporter.textToGrid('abc\t', 8);
    assert.strictEqual(r.rows[0].length, 8);
});

section('textToGrid: unicode code points');

test('emoji and accented characters stay as single code points', () => {
    const r = Exporter.textToGrid('é★😀', 4);
    assert.strictEqual(r.rows[0].length, 3);
    assert.deepStrictEqual(r.rows[0], ['é', '★', '😀']);
    assert.strictEqual(r.columns, 3);
});

test('non-string input throws a TypeError', () => {
    assert.throws(() => Exporter.textToGrid(null, 4), TypeError);
    assert.throws(() => Exporter.textToGrid(undefined, 4), TypeError);
});

/* ---------------- computeGeometry ---------------- */

section('computeGeometry: fixed grid pixel math');

test('geometry = grid * cell + symmetric padding', () => {
    const grid = { rows: [['a'], ['b']], columns: 5, lineCount: 2 };
    const g = Exporter.computeGeometry(grid, 8, 14, 2, 1);
    assert.strictEqual(g.cellWidth, 8);
    assert.strictEqual(g.cellHeight, 14);
    assert.strictEqual(g.paddingX, 16);
    assert.strictEqual(g.paddingY, 14);
    assert.strictEqual(g.width, 5 * 8 + 2 * 16);   // 72
    assert.strictEqual(g.height, 2 * 14 + 2 * 14);  // 56
});

test('zero-column grid still yields padding width (blank image never blank of background)', () => {
    const grid = { rows: [[]], columns: 0, lineCount: 1 };
    const g = Exporter.computeGeometry(grid, 8, 14);
    assert.strictEqual(g.width, 2 * g.paddingX);
    assert.strictEqual(g.height, 14 + 2 * g.paddingY);
});

test('rejects non-positive cell dimensions', () => {
    const grid = { rows: [], columns: 1, lineCount: 1 };
    assert.throws(() => Exporter.computeGeometry(grid, 0, 14));
    assert.throws(() => Exporter.computeGeometry(grid, 8, -1));
});

test('defaults padding constants when omitted', () => {
    const grid = { rows: [], columns: 1, lineCount: 1 };
    const g = Exporter.computeGeometry(grid, 8, 14);
    assert.strictEqual(g.paddingX, 8 * Exporter.PADDING_CELLS_X);
    assert.strictEqual(g.paddingY, 14 * Exporter.PADDING_CELLS_Y);
});

/* ---------------- validateCanvasSize ---------------- */

section('validateCanvasSize: oversized-output guard');

test('accepts a normal canvas', () => {
    assert.doesNotThrow(() => Exporter.validateCanvasSize(800, 600));
});

test('rejects sides above the safety limit', () => {
    assert.throws(() => Exporter.validateCanvasSize(Exporter.MAX_SIDE + 1, 100));
    assert.throws(() => Exporter.validateCanvasSize(100, Exporter.MAX_SIDE + 1));
});

test('rejects area above the pixel cap', () => {
    assert.throws(() => Exporter.validateCanvasSize(10000, 10000));
});

test('rejects invalid numbers', () => {
    assert.throws(() => Exporter.validateCanvasSize(0, 100));
    assert.throws(() => Exporter.validateCanvasSize(NaN, 100));
    assert.throws(() => Exporter.validateCanvasSize(-5, 100));
});

/* ---------------- hasVisibleContent ---------------- */

section('hasVisibleContent: empty-input boundary');

test('empty and whitespace-only output count as no content', () => {
    assert.strictEqual(Exporter.hasVisibleContent(''), false);
    assert.strictEqual(Exporter.hasVisibleContent('   \n\t  \n'), false);
    assert.strictEqual(Exporter.hasVisibleContent('\r\n'), false);
});

test('any non-whitespace character counts as content', () => {
    assert.strictEqual(Exporter.hasVisibleContent('a'), true);
    assert.strictEqual(Exporter.hasVisibleContent('\n  x\n'), true);
    assert.strictEqual(Exporter.hasVisibleContent('😀'), true);
});

test('non-string input counts as no content', () => {
    assert.strictEqual(Exporter.hasVisibleContent(null), false);
    assert.strictEqual(Exporter.hasVisibleContent(undefined), false);
    assert.strictEqual(Exporter.hasVisibleContent(42), false);
});

/* ---------------- performance-oriented invariants ---------------- */

section('large output scaling');

test('a 100+ line / several-thousand-character output maps linearly', () => {
    const line = 'x'.repeat(60) + '\n';
    const text = line.repeat(120); // 7320 chars, 120 rows (+ trailing \n)
    const r = Exporter.textToGrid(text, 4);
    assert.strictEqual(r.lineCount, 120);
    assert.strictEqual(r.columns, 60);
    assert.strictEqual(r.rows[119].length, 60);

    const g = Exporter.computeGeometry(r, 8, 14);
    assert.doesNotThrow(() => Exporter.validateCanvasSize(g.width, g.height));
    assert.strictEqual(g.width, 60 * 8 + 2 * g.paddingX);
    assert.strictEqual(g.height, 120 * 14 + 2 * g.paddingY);
});

test('extremely wide output trips the canvas guard instead of pretending to work', () => {
    const r = Exporter.textToGrid('y'.repeat(20000), 4);
    const g = Exporter.computeGeometry(r, 8, 14);
    assert.throws(() => Exporter.validateCanvasSize(g.width, g.height));
});

console.log('\n' + passed + ' assertions groups passed');
if (process.exitCode) {
    console.error('TESTS FAILED');
} else {
    console.log('ALL TESTS PASSED');
}
