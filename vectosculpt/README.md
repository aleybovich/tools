# VectoSculpt

SVG vector editor that runs entirely in the browser: open or paste an SVG, edit
its paths node by node, draw new shapes, transform, snap and weld, then export
SVG or PNG. Saved images live in the browser's IndexedDB; nothing is uploaded.

It is a static page: open `index.html` (directly, or from any static server).
Vendored libraries live under `assets/` (Tailwind, marked, Font Awesome, Fira Code).

## Files

- `index.html` - the page
- `vs.js`, `vs.css` - the editor
- `help.js` - in-app help text
- `version.js` - version shown in the UI; bump it with `CHANGELIST.md`
- `tests/` - Playwright e2e suite (see `tests/tests.md`); `make test` runs it
- `perf/` - ad-hoc profiling scripts against `testdata/street_market.svg`
