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
- `version.js` - version shown in the UI
- `CHANGELIST.md` - the changelog (source); `changelog.js` is generated from it so
  the in-app Changelog also opens from `file://`
- `sync-version.js` - run after a version bump (see below)
- `tests/` - Playwright e2e suite (see `tests/tests.md`); `make test` runs it
- `perf/` - ad-hoc profiling scripts against `testdata/street_market.svg`

## Releasing a version

1. Bump `window.VS_VERSION` in `version.js`.
2. Add the entry at the top of `CHANGELIST.md`.
3. Run `make sync` (or `node sync-version.js`). It regenerates `changelog.js` and
   rewrites the `?v=<version>` cache tokens on the local assets in `index.html`.

The e2e suite fails if step 3 was skipped.
