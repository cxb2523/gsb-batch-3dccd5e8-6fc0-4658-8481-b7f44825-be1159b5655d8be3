# ASCII Art Image Export — Tests

Tests for the "download console output as a character-grid image" feature.
The production code lives in:

- `src/web/static/ascii_image_export.js` — pure grid/geometry helpers + the
  chunked, cancellable canvas renderer (no framework dependencies).
- `src/web/static/ascii_image_ui.js` — modal state machine, stdout buffer,
  generation-token handling, download wiring.

## Layers

### 1. Node unit tests (no browser, run anywhere Node exists)

```bash
node tests/js/test_ascii_export.js       # 27 tests: textToGrid, tabs, blank
                                         # lines, unicode, geometry, guards
node tests/js/test_ascii_export_dom.js   # 12 tests: real renderToCanvas() path
                                         # with a stub DOM/canvas (cancellation,
                                         # shared canvas, PNG export, long output)
node tests/js/test_ascii_ui.js           #  9 tests: UI state machine (empty
                                         # boundary, no stacked renders, resize,
                                         # memory reuse, modal lifecycle)
```

These cover the functional, empty-input, long-output and repeated-export
requirements deterministically and without any external service.

### 2. Real-browser verification (headless Chrome, optional)

`harness.html` loads the **real** production module and drives the real
Canvas 2D API in Chrome, asserting pixel-level facts (background color, blank
cells/rows contain only background pixels, PNG signature/dimensions, repeated
`toDataURL` byte identity, render time, shared-canvas reuse, oversized guard).

Run with headless Chrome's DOM dump (no debug port needed):

```bash
chrome --headless=new --no-sandbox --disable-gpu \
  --user-data-dir=<an-empty-dir> \
  --virtual-time-budget=8000 --dump-dom \
  tests/js/harness.html
```

The page writes a `JSON:{...}` result block into `<pre id="results">` and sets
the title to `HARNESS_PASS` / `HARNESS_FAIL`.

`live_harness.html` and `ui_shot.html` are the same idea but are meant to be
served by Flask (`/static/...`) so they exercise the deployed asset URLs and
the full modal/DOM wiring respectively. They use only first-party static
assets; `ui_shot.html` stubs `window.Swal` locally so it does not depend on an
external CDN.

## What is guaranteed

- **Fixed grid:** every character is one cell; tabs expand to fixed stops,
  spaces keep their column, blank lines render as real empty rows (verified at
  the pixel level).
- **Preview == download:** the modal displays the exact offscreen canvas and
  the download calls `toDataURL('image/png')` on that same element, so the
  bytes are identical.
- **Empty input:** empty / whitespace-only output is rejected with an explicit
  prompt; no blank image is ever produced.
- **Responsive rendering:** rows paint in `setTimeout` chunks so the UI thread
  stays responsive for hundreds of rows.
- **No stacking / stale images:** a generation token cancels any in-flight
  render and the previous preview is removed before a new render starts.
- **Stable memory:** one reusable offscreen canvas across all exports; no
  object-URL accumulation (data URLs are used).
- **Resize consistency:** geometry derives only from text + font metrics, not
  window size; resizing invalidates the cached preview so the next export
  re-renders and still matches what is shown.
- **Oversized guard:** outputs that would exceed the canvas safety limits fail
  with a descriptive error instead of producing a truncated/blank image.
