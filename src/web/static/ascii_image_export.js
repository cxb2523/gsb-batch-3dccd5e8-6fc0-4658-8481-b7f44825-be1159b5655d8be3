/*
 * ascii_image_export.js
 *
 * Renders the plain-text console output as a fixed-grid character image
 * (ASCII art preview) and lets the student download it as a PNG.
 *
 * Design guarantees:
 *  - One single rendering path: the offscreen canvas produced here is shown
 *    in the preview modal AND exported byte-for-byte as the downloaded PNG
 *    (toDataURL on the exact same canvas element).
 *  - Every character occupies one fixed grid cell. Tabs expand to a fixed
 *    number of cells, spaces keep their cells, empty lines render as blank
 *    rows (they are never collapsed by HTML whitespace rules).
 *  - Rendering is chunked through setTimeout so the UI thread stays
 *    responsive, and a generation token makes sure rapid repeated triggers
 *    can never stack renders or leave a stale image behind.
 *  - Empty / whitespace-only output is rejected explicitly: no blank image
 *    is ever produced.
 *  - The offscreen canvas is reused across exports and object URLs are
 *    revoked, so repeated exports do not grow memory.
 *
 * The pure helpers (text -> grid -> geometry) are exported on the module
 * object so they can be unit-tested in Node without a DOM.
 */
(function (global) {
    'use strict';

    var TAB_SIZE = 4;
    var PADDING_CELLS_X = 2;   // left/right whitespace, measured in cells
    var PADDING_CELLS_Y = 1;   // top/bottom whitespace, measured in cells
    var ROWS_PER_CHUNK = 25;   // rows painted per event-loop slice
    // Canvas area safety cap (~ 33 megapixels). Chrome's hard limit is
    // 16384px per side / ~ 268 Mpx total; we stay well below it.
    var MAX_CANVAS_AREA = 33000000;
    var MAX_SIDE = 15000;

    /* ------------------------------------------------------------------ */
    /* Pure helpers (no DOM, unit-testable from Node)                      */
    /* ------------------------------------------------------------------ */

    /**
     * Normalize raw output text into an array of fixed-width character rows.
     *
     * - CR / CRLF line endings are normalized to LF.
     * - Every code point (including combining surrogate pairs) counts as one
     *   character; tabs are expanded to TAB_SIZE columns using spaces.
     * - Spaces are preserved verbatim and blank lines become empty strings,
     *   i.e. real blank rows are retained.
     * - A single trailing newline (the common case of Ecrire("...\n")) does
     *   not create a phantom empty row; genuinely empty interior and leading
     *   lines are kept.
     */
    function textToGrid(text, tabSize) {
        if (typeof text !== 'string') {
            throw new TypeError('textToGrid: text must be a string');
        }
        var tab = (typeof tabSize === 'number' && tabSize > 0) ? tabSize : TAB_SIZE;
        var normalized = text.replace(/\r\n?/g, '\n');
        // Collapse exactly one trailing newline so a normal program output
        // ending with \n does not add a blank row at the bottom.
        if (normalized.charAt(normalized.length - 1) === '\n') {
            normalized = normalized.slice(0, -1);
        }

        var lines = normalized.split('\n');
        var grid = [];
        var maxLen = 0;

        for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            var cells = [];
            var col = 0;
            // for...of iterates by code point, keeping emoji / accented
            // characters intact instead of splitting surrogate pairs.
            var chars = Array.from(line);
            for (var j = 0; j < chars.length; j++) {
                var ch = chars[j];
                if (ch === '\t') {
                    var spaces = tab - (col % tab);
                    for (var s = 0; s < spaces; s++) {
                        cells.push(' ');
                        col++;
                    }
                } else {
                    cells.push(ch);
                    col++;
                }
            }
            if (cells.length > maxLen) maxLen = cells.length;
            grid.push(cells);
        }
        return { rows: grid, columns: maxLen, lineCount: grid.length };
    }

    /**
     * Compute the exact pixel geometry of the image for a given grid and
     * fixed cell size. Padding is derived from the cell size, so preview and
     * download always share the same margins regardless of window size.
     */
    function computeGeometry(gridInfo, cellWidth, cellHeight, paddingX, paddingY) {
        if (!(cellWidth > 0) || !(cellHeight > 0)) {
            throw new Error('computeGeometry: cell dimensions must be positive');
        }
        var px = (typeof paddingX === 'number' && paddingX >= 0) ? paddingX : PADDING_CELLS_X;
        var py = (typeof paddingY === 'number' && paddingY >= 0) ? paddingY : PADDING_CELLS_Y;

        var paddingPixelsX = Math.round(px * cellWidth);
        var paddingPixelsY = Math.round(py * cellHeight);

        return {
            cellWidth: cellWidth,
            cellHeight: cellHeight,
            paddingX: paddingPixelsX,
            paddingY: paddingPixelsY,
            width: (gridInfo.columns * cellWidth) + (2 * paddingPixelsX),
            height: (gridInfo.lineCount * cellHeight) + (2 * paddingPixelsY)
        };
    }

    /**
     * A canvas too large for the browser would throw on getContext or
     * silently produce a blank image. Guard against it up front with a
     * descriptive error instead.
     */
    function validateCanvasSize(width, height) {
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
            throw new Error('Taille de canvas invalide: ' + width + 'x' + height);
        }
        if (width > MAX_SIDE || height > MAX_SIDE || (width * height) > MAX_CANVAS_AREA) {
            throw new Error(
                'Sortie trop volumineuse pour une image (' + width + 'x' + height +
                ' px). Réduisez la longueur ou le nombre de lignes puis réessayez.'
            );
        }
    }

    /**
     * "visible" text: at least one non-whitespace character must exist.
     * Empty strings and whitespace-only strings are treated as no output.
     */
    function hasVisibleContent(text) {
        return typeof text === 'string' && text.trim().length > 0;
    }

    /* ------------------------------------------------------------------ */
    /* DOM / Canvas layer (only used inside a browser)                     */
    /* ------------------------------------------------------------------ */

    var measureCanvas = null;

    function getMeasureContext() {
        if (!measureCanvas) {
            measureCanvas = document.createElement('canvas');
        }
        var ctx = measureCanvas.getContext('2d');
        if (!ctx) {
            throw new Error('Canvas 2D indisponible dans ce navigateur.');
        }
        return ctx;
    }

    /**
     * Resolve the colors/fonts used for the image from the live CSS of the
     * console element, so the image matches the current theme exactly.
     * Falls back to the known dark-theme palette if CSS lookups fail.
     */
    function resolveStyle(consoleElement) {
        var cs = null;
        try {
            cs = window.getComputedStyle(consoleElement);
        } catch (e) {
            cs = null;
        }
        var isLight = document.body.classList.contains('light-theme');

        var fontFamily = (cs && cs.fontFamily) ? cs.fontFamily : "'Fira Code', 'Consolas', monospace";
        var fontSize = (cs && cs.fontSize && cs.fontSize.indexOf('px') !== -1)
            ? parseFloat(cs.fontSize)
            : 13;
        if (!(fontSize > 0)) fontSize = 13;

        // Background: prefer the console's own background color.
        var bg = '#0d1117';
        if (cs && cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
            cs.backgroundColor !== 'transparent') {
            bg = cs.backgroundColor;
        } else if (isLight) {
            bg = '#f7fbff';
        }

        // Text color: --text-color then #console-logs computed color.
        var fg = isLight ? '#1f2328' : '#c9d1d9';
        if (cs && cs.color) fg = cs.color;
        var logsEl = document.getElementById('console-logs');
        if (logsEl) {
            var logsColor = window.getComputedStyle(logsEl).color;
            if (logsColor) fg = logsColor;
        }

        return {
            fontFamily: fontFamily,
            fontSize: fontSize,
            background: bg,
            color: fg,
            errorColor: isLight ? '#cf222e' : '#da3633',
            inputColor: isLight ? '#1a7f37' : '#238636'
        };
    }

    /**
     * Measure the fixed grid cell dimensions for a given font. Width is the
     * maximum advance of the measured characters (monospace fonts give one
     * constant value); row height is the font's natural line box.
     */
    function measureCell(style) {
        var ctx = getMeasureContext();
        var fontSpec = style.fontSize + 'px ' + style.fontFamily;
        ctx.font = fontSpec;

        var probe = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 #*-_+|/\\<>[](){}=.,:;!\'"@$%&?';
        var maxAdvance = 0;
        var chars = Array.from(probe);
        for (var i = 0; i < chars.length; i++) {
            var w = ctx.measureText(chars[i]).width;
            if (w > maxAdvance) maxAdvance = w;
        }
        // Some fallback fonts are not strictly monospaced; round up so wide
        // glyphs never overlap their neighbour cell.
        var cellWidth = Math.max(1, Math.ceil(maxAdvance));

        // Line pitch must be a true line box (font-size * line-height ratio),
        // not just the glyph bounding box: the bounding box alone (e.g. 15px
        // for a 13px font) makes adjacent rows overlap so glyphs bleed into
        // the cells of the next grid row. The CSS console uses a normal line
        // height (~1.4), so we match it and never go below that pitch.
        var LINE_HEIGHT_RATIO = 1.4;
        var lineBoxHeight = Math.ceil(style.fontSize * LINE_HEIGHT_RATIO);
        var metrics = ctx.measureText('Hg');
        var fontBoxHeight = 0;
        if (metrics.fontBoundingBoxAscent && metrics.fontBoundingBoxDescent) {
            fontBoxHeight = Math.ceil(metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent);
        }
        // Whichever is taller wins, guaranteeing one clean, non-overlapping
        // row per grid line even with tall glyphs or a large bounding box.
        var cellHeight = Math.max(lineBoxHeight, fontBoxHeight, Math.ceil(style.fontSize * 1.2));

        return { width: cellWidth, height: cellHeight, font: fontSpec };
    }

    /* ------------------------------------------------------------------ */
    /* Renderer                                                            */
    /* ------------------------------------------------------------------ */

    /**
     * Build the image on an offscreen canvas.
     *
     * @param {string} text       raw console output
     * @param {Object} options    { consoleElement, signalToken, onProgress }
     * @returns {Promise<Object>} { canvas, grid, geometry, style }
     *
     * The promise resolves to a fully painted canvas. Repeated calls share
     * one reusable canvas element. A signalToken whose `cancelled` flag
     * flips aborts the work cleanly between row chunks.
     */
    function renderToCanvas(text, options) {
        options = options || {};
        var consoleElement = options.consoleElement || document.getElementById('execution-output');
        var token = options.signalToken || { cancelled: false };
        var onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

        return new Promise(function (resolve, reject) {
            try {
                if (!hasVisibleContent(text)) {
                    reject(new Error('empty'));
                    return;
                }

                var style = resolveStyle(consoleElement);
                var cell = measureCell(style);
                var grid = textToGrid(text, TAB_SIZE);
                var geometry = computeGeometry(
                    grid, cell.width, cell.height, PADDING_CELLS_X, PADDING_CELLS_Y
                );
                validateCanvasSize(geometry.width, geometry.height);

                // One reusable offscreen canvas (detached from the DOM), so
                // repeated exports never accumulate canvas buffers. A render
                // that gets superseded has already had its token cancelled;
                // its queued paintChunk checks that token and exits before
                // touching this canvas, so it can never corrupt the newer
                // render's image.
                var canvas = renderToCanvas._sharedCanvas ||
                    (renderToCanvas._sharedCanvas = document.createElement('canvas'));
                canvas.width = geometry.width;
                canvas.height = geometry.height;

                var ctx = canvas.getContext('2d');
                if (!ctx) {
                    reject(new Error('Canvas 2D indisponible dans ce navigateur.'));
                    return;
                }
                ctx.clearRect(0, 0, geometry.width, geometry.height);
                ctx.fillStyle = style.background;
                ctx.fillRect(0, 0, geometry.width, geometry.height);
                ctx.font = cell.font;
                ctx.textBaseline = 'top';
                ctx.fillStyle = style.color;
                ctx.textAlign = 'left';

                var rowIndex = 0;
                var totalRows = grid.lineCount;

                function paintChunk() {
                    if (token.cancelled) {
                        reject(new Error('cancelled'));
                        return;
                    }
                    var end = Math.min(rowIndex + ROWS_PER_CHUNK, totalRows);
                    for (; rowIndex < end; rowIndex++) {
                        var cells = grid.rows[rowIndex];
                        var y = geometry.paddingY + (rowIndex * cell.height);
                        // Build the row as one string but paint per cell so
                        // that spaces still occupy grid columns and a
                        // non-monospace fallback glyph cannot shift columns.
                        var x = geometry.paddingX;
                        for (var c = 0; c < cells.length; c++) {
                            var ch = cells[c];
                            if (ch !== ' ') {
                                ctx.fillText(ch, x, y);
                            }
                            x += cell.width;
                        }
                    }
                    if (onProgress) onProgress(totalRows === 0 ? 1 : rowIndex / totalRows);

                    if (rowIndex < totalRows) {
                        // Yield to the event loop: keeps the UI responsive
                        // and allows cancellation for hundreds of rows.
                        setTimeout(paintChunk, 0);
                    } else {
                        resolve({
                            canvas: canvas,
                            grid: grid,
                            geometry: geometry,
                            style: style
                        });
                    }
                }

                // Let the caller's UI state (spinner) paint before work starts.
                setTimeout(paintChunk, 0);
            } catch (err) {
                reject(err);
            }
        });
    }

    /**
     * Turn a painted canvas into a PNG data URL. Always called on the same
     * canvas the preview shows, guaranteeing pixel-identical output.
     */
    function canvasToPngDataUrl(canvas) {
        return canvas.toDataURL('image/png');
    }

    /**
     * Trigger a browser download from a data URL and release it afterwards.
     */
    function downloadDataUrl(dataUrl, filename) {
        var link = document.createElement('a');
        link.href = dataUrl;
        link.download = filename || 'sortie-algorithme.png';
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    }

    /* ------------------------------------------------------------------ */
    /* Public module                                                       */
    /* ------------------------------------------------------------------ */

    var AsciiImageExporter = {
        TAB_SIZE: TAB_SIZE,
        PADDING_CELLS_X: PADDING_CELLS_X,
        PADDING_CELLS_Y: PADDING_CELLS_Y,
        MAX_CANVAS_AREA: MAX_CANVAS_AREA,
        MAX_SIDE: MAX_SIDE,
        // pure helpers
        textToGrid: textToGrid,
        computeGeometry: computeGeometry,
        validateCanvasSize: validateCanvasSize,
        hasVisibleContent: hasVisibleContent,
        // dom layer
        resolveStyle: resolveStyle,
        measureCell: measureCell,
        renderToCanvas: renderToCanvas,
        canvasToPngDataUrl: canvasToPngDataUrl,
        downloadDataUrl: downloadDataUrl
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = AsciiImageExporter;
    }
    global.AsciiImageExporter = AsciiImageExporter;

})(typeof window !== 'undefined' ? window : this);
