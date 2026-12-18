# Paperwork

A PDF editor that runs entirely in the browser. Nothing is uploaded: the file
is parsed, edited, and exported on the page.

Open a PDF and its text, images, and vector shapes become selectable objects.
You can edit or delete text, move things around, cover areas, and add your own
text, images, and tables. Export produces a new PDF whose visible text is real,
selectable PDF text.

## Running it

There is no build step. Serve this directory with any static file server and
open it:

```bash
npm start
```

That runs `python3 -m http.server 8080`; then open http://localhost:8080. It
has to be served over HTTP because browsers do not load ES modules or workers
from `file://`.

For development:

```bash
npm install
```

```bash
npm run lint
```

```bash
npm test
```

## How export works

Export does not patch the original PDF. It builds a new one, page by page:

1. The source page is rendered to a bitmap with its text-painting operators
   filtered out, so the background contains no text at all.
2. Edits that affect the background (removed table rows, moved or deleted
   images and shapes) are painted onto that bitmap.
3. The text, added images, covers, and tables are drawn on top as native PDF
   objects, reusing the source's embedded fonts where they cover the text.

So deleted or covered text is really gone from the file rather than hidden
under a rectangle. The cost is that everything that is not text becomes a
144 dpi image; see the limitations below.

An "edit map" (JSON) is attached to the exported PDF so Paperwork can reopen
it with paragraphs and styles intact. A `.paperwork` project file stores the
original PDF plus all objects, for continuing later without exporting.

## Layout

```
index.html, editor.css   the page
src/main.js              entry point: wires state changes to the views
src/state.js             the single state object and its change bus
src/history.js           undo/redo over snapshots
src/commands.js          every mutation of an object goes through here
src/pdf/                 loading and detection (text, images, vectors, scans)
src/ui/                  rendering, pointer handling, panels, dialogs
src/project*.js          .paperwork files (validated on load)
src/export.js            glue between the editor and lib/
lib/                     framework-free core: paragraph grouping, text
                         layout, and the PDF exporter (no DOM globals except
                         a canvas factory, which is injectable)
tests/                   unit tests for the pure modules (node --test)
vendor/                  PDF.js, pdf-lib, fontkit, Noto Sans (unmodified)
```

State flows one way: UI code changes `state` through `commands.js` or
`history.js`, which call `notify()`; `main.js` is the only subscriber and
re-renders the affected views.

Coordinates of objects are in "editor pixels": PDF points × `RENDER_SCALE`
(1.35), origin at the top-left of the page. The properties panel shows points.

## Vendored libraries

| File | Package |
| --- | --- |
| `vendor/pdf.min.mjs`, `vendor/pdf.worker.min.mjs` | pdfjs-dist 6.2.108 |
| `vendor/pdf-lib.min.js` | pdf-lib 1.17.1 |
| `vendor/fontkit.umd.min.js` | @pdf-lib/fontkit 1.1.1 |
| `vendor/fonts/NotoSans-*.ttf` | Noto Sans (SIL OFL 1.1, see `OFL.txt`) |

These are byte-identical to the published packages. To upgrade, replace the
files; the app relies on PDF.js's `recordOperations`, `recordImages`, and
`operationsFilter` render options, so check those still exist.

## Known limitations

- **Everything except text is rasterised on export.** Vector artwork loses its
  sharpness, and links, form fields, bookmarks, annotations, and accessibility
  tags are not carried over.
- **Scanned pages cannot be exported as editable PDFs.** A page that is just
  an image is detected and its regions can be moved or removed, but there is
  no OCR, so export refuses rather than produce a misleading file.
- **Text partly under a cover is dropped whole.** If an opaque object overlaps
  more than 5% of a text object, that text is omitted from the export.
- **Password-protected PDFs are not supported.**
- **Fonts.** Edited text reuses the source's embedded font when it contains
  the needed glyphs, then falls back to Helvetica, then to Noto Sans. There is
  no italic fallback, and scripts Noto Sans lacks (CJK, Arabic, ...) are
  replaced with `?` and reported after export.
- **Some PDFs render incompletely** because PDF.js's optional CMap, standard
  font, and image-decoder (JBIG2, JPEG 2000) assets are not bundled.
- The page preview is rendered at a fixed resolution, so it looks soft on
  high-density displays and when zoomed in.
