/*
 * ascii_image_ui.js
 *
 * UI layer for the ASCII-art image export feature:
 *  - keeps a dedicated plain-text buffer of program stdout (independent of
 *    the colored DOM spans, so error annotations never leak into the image),
 *  - drives the preview modal with a strict idle/rendering state machine,
 *  - guarantees a single in-flight render (generation token): repeated clicks
 *    cancel the previous render instead of stacking images, and stale
 *    previews are always removed before a new one is painted.
 */
(function () {
    'use strict';

    var Exporter = window.AsciiImageExporter;

    var state = {
        rendering: false,
        token: null,          // { cancelled: boolean }
        lastResult: null,     // { canvas, grid, geometry, style }
        rawOutput: ''
    };

    var elements = {};

    function cacheElements() {
        elements.modal = document.getElementById('ascii-image-modal');
        elements.backdrop = document.getElementById('ascii-image-backdrop');
        elements.spinner = document.getElementById('ascii-image-spinner');
        elements.progress = document.getElementById('ascii-image-progress');
        elements.progressBar = document.getElementById('ascii-image-progress-bar');
        elements.preview = document.getElementById('ascii-image-preview');
        elements.message = document.getElementById('ascii-image-message');
        elements.downloadBtn = document.getElementById('ascii-image-download-btn');
        elements.closeBtn = document.getElementById('ascii-image-close-btn');
        elements.xBtn = document.getElementById('ascii-image-x-btn');
        elements.meta = document.getElementById('ascii-image-meta');
        elements.exportBtn = document.getElementById('export-as-image-btn');
    }

    /* ---------------------------------------------------------------- */
    /* Raw stdout buffer — the single source of text for the image       */
    /* ---------------------------------------------------------------- */

    function recordOutput(text) {
        if (typeof text === 'string' && text.length > 0) {
            state.rawOutput += text;
        }
    }

    function resetOutput() {
        state.rawOutput = '';
    }

    function getOutput() {
        return state.rawOutput;
    }

    /* ---------------------------------------------------------------- */
    /* Modal state machine                                               */
    /* ---------------------------------------------------------------- */

    function showModal() {
        if (elements.modal) elements.modal.classList.add('open');
        if (elements.backdrop) elements.backdrop.classList.add('open');
    }

    function hideModal() {
        if (elements.modal) elements.modal.classList.remove('open');
        if (elements.backdrop) elements.backdrop.classList.remove('open');
    }

    function isModalOpen() {
        return !!elements.modal && elements.modal.classList.contains('open');
    }

    function setView(view) {
        // view: 'spinner' | 'preview' | 'message'
        if (elements.spinner) elements.spinner.style.display = (view === 'spinner') ? 'flex' : 'none';
        if (elements.preview) elements.preview.style.display = (view === 'preview') ? 'block' : 'none';
        if (elements.message) elements.message.style.display = (view === 'message') ? 'block' : 'none';
    }

    function setProgress(ratio) {
        if (!elements.progressBar) return;
        var pct = Math.max(0, Math.min(1, ratio)) * 100;
        elements.progressBar.style.width = pct + '%';
    }

    function cancelCurrentRender() {
        if (state.token) {
            state.token.cancelled = true;
            state.token = null;
        }
        state.rendering = false;
    }

    function notifyEmpty() {
        // No blank image is ever produced for empty / whitespace output.
        if (window.Swal) {
            window.Swal.fire({
                icon: 'info',
                title: 'Aucune sortie à exporter',
                text: 'Exécutez un algorithme produisant du texte pour pouvoir générer une image.',
                confirmButtonText: 'OK'
            });
        } else {
            window.alert('Aucune sortie à exporter. Lancez d’abord un programme avec du texte.');
        }
    }

    function notifyError(message) {
        if (isModalOpen()) {
            if (elements.message) {
                elements.message.textContent = message;
            }
            setView('message');
            if (elements.downloadBtn) elements.downloadBtn.disabled = true;
        } else if (window.Swal) {
            window.Swal.fire({
                icon: 'error',
                title: 'Export impossible',
                text: message
            });
        } else {
            window.alert('Export impossible: ' + message);
        }
    }

    function startRender() {
        if (!Exporter) {
            notifyError('Le module d’export d’image n’est pas chargé.');
            return;
        }

        var text = state.rawOutput;
        if (!Exporter.hasVisibleContent(text)) {
            notifyEmpty();
            return;
        }

        // Cancel any render still in flight so rapid clicks never stack
        // canvases, and drop the previous preview immediately so no stale
        // image can remain on screen.
        cancelCurrentRender();
        state.lastResult = null;
        if (elements.preview) {
            elements.preview.replaceChildren();
        }
        if (elements.meta) elements.meta.textContent = '';
        if (elements.downloadBtn) elements.downloadBtn.disabled = true;

        setProgress(0);
        if (elements.progress) elements.progress.style.display = 'block';
        setView('spinner');
        showModal();

        var token = { cancelled: false };
        state.token = token;
        state.rendering = true;

        Exporter.renderToCanvas(text, {
            signalToken: token,
            onProgress: function (ratio) {
                if (!token.cancelled) setProgress(ratio);
            }
        }).then(function (result) {
            if (token.cancelled) {
                return; // A newer render (or close) superseded this one.
            }
            state.rendering = false;
            state.token = null;
            state.lastResult = result;

            if (elements.progress) elements.progress.style.display = 'none';
            // The canvas shown IS the canvas that will be exported, so the
            // download is pixel-identical to this preview.
            if (elements.preview) {
                elements.preview.replaceChildren(result.canvas);
            }
            if (elements.meta) {
                elements.meta.textContent =
                    result.grid.lineCount + ' ligne(s) · ' +
                    result.grid.columns + ' colonne(s) · ' +
                    result.geometry.width + '×' + result.geometry.height + ' px';
            }
            if (elements.downloadBtn) elements.downloadBtn.disabled = false;
            setView('preview');
        }).catch(function (err) {
            if (token.cancelled || (err && err.message === 'cancelled')) {
                return;
            }
            state.rendering = false;
            state.token = null;
            if (err && err.message === 'empty') {
                if (elements.message) {
                    elements.message.textContent =
                        'La sortie ne contient aucun caractère visible : aucune image n’a été générée.';
                }
                setView('message');
            } else {
                notifyError((err && err.message) ? err.message : 'Erreur inconnue lors du rendu.');
            }
        });
    }

    function downloadPng() {
        if (!state.lastResult || !Exporter) return;
        var filename = 'sortie-algorithme.png';
        var nameInput = document.getElementById('filename-input');
        if (nameInput && nameInput.value) {
            var base = String(nameInput.value).replace(/\.[^.]*$/, '').trim();
            if (base) filename = base + '.png';
        }
        // toDataURL on the exact same canvas element shown in the preview.
        var dataUrl = Exporter.canvasToPngDataUrl(state.lastResult.canvas);
        Exporter.downloadDataUrl(dataUrl, filename);
    }

    function closeModal() {
        cancelCurrentRender();
        state.lastResult = null;
        if (elements.preview) elements.preview.replaceChildren();
        hideModal();
    }

    /* ---------------------------------------------------------------- */
    /* Wiring                                                            */
    /* ---------------------------------------------------------------- */

    function init() {
        if (!document.getElementById('ascii-image-modal')) {
            return; // Page without the export markup (e.g. challenge page).
        }
        cacheElements();

        if (elements.exportBtn) {
            elements.exportBtn.addEventListener('click', function () {
                // Works both from a closed modal and while a previous
                // render is running: startRender() cancels/supersedes it.
                startRender();
            });
        }
        if (elements.downloadBtn) {
            elements.downloadBtn.addEventListener('click', downloadPng);
        }
        if (elements.closeBtn) {
            elements.closeBtn.addEventListener('click', closeModal);
        }
        if (elements.xBtn) {
            elements.xBtn.addEventListener('click', closeModal);
        }
        if (elements.backdrop) {
            elements.backdrop.addEventListener('click', closeModal);
        }
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && isModalOpen()) {
                closeModal();
            }
        });

        // After a window resize the backing canvas is untouched, and every
        // new export re-renders from the text buffer with live metrics —
        // invalidate any cached preview so a stale one can never be reused.
        window.addEventListener('resize', function () {
            if (state.lastResult) {
                state.lastResult = null;
                if (elements.downloadBtn) elements.downloadBtn.disabled = true;
                if (isModalOpen() && !state.rendering) {
                    startRender();
                }
            }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    // API consumed by script.js (stdout capture + lifecycle).
    window.AsciiImageUI = {
        recordOutput: recordOutput,
        resetOutput: resetOutput,
        getOutput: getOutput,
        startRender: startRender,
        closeModal: closeModal
    };
})();
