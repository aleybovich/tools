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
   objects, in the source's own fonts (see below).

So deleted or covered text is really gone from the file rather than hidden
under a rectangle. The cost is that everything that is not text becomes a
144 dpi image; see the limitations below.

An "edit map" (JSON) is attached to the exported PDF so Paperwork can reopen
it with paragraphs and styles intact. A `.paperwork` project file stores the
original PDF plus all objects, for continuing later without exporting.

## Fonts

Text keeps the font it has in the source PDF. The exporter copies each font
of the source into the output unchanged and writes text with the same
character codes the source used, so untouched text comes out glyph for glyph
as it went in, for the usual kinds of fonts (see the limitations for the
exceptions). This works the same for
Cyrillic, Vietnamese, or any other script the PDF already contains.

The catch is on the PDF side: a PDF normally embeds only the letters it
actually uses. Edited text stays in the original font as long as it only
needs letters that occur somewhere in the document in that font. When you
type a letter the document never used in that font, the exporter looks for
it, per text block, in this order:

1. the embedded font file itself, if the PDF embedded the complete font;
2. the font of the same name installed on your computer. This needs a
   Chromium browser (Chrome, Edge) and a one-time permission prompt, shown on
   the first export that contains edited text. It is the same typeface, so
   the result is seamless;
3. a standard PDF font of the same kind (Helvetica, Times, Courier), for
   plain Western text;
4. a bundled Noto Sans or Noto Serif in the matching weight and slant.

A text block is always drawn in one font, so a single missing letter moves
the whole block. Cases 3 and 4 change its typeface, and the status message
after export says which font was replaced by which. The editor shows such a
block the way it will be exported: in the installed font if the browser can
read installed fonts, otherwise in the bundled Noto face. Substitute fonts are
embedded whole, so an export that needs them grows by roughly 0.1-1 MB per
font.

A new text box takes the font, size, and colour of the text around it: text
on the same line if there is any, otherwise the nearest text, and far from
any text the body text of the page. The Font list in the properties panel
changes the font of any text, existing or added. It offers the fonts found in
the PDF, most used first, plus Helvetica, Times, and Courier. Bold and italic
are separate fonts in a PDF, so they appear as separate entries. When the
text needs a letter the PDF's copy of the chosen font does not contain, a
note under the list names the letters, since that block will fall back as
described above.

## Layout

```
index.html, editor.css   the page
src/main.js              entry point: wires state changes to the views
src/state.js             the single state object and its change bus
src/history.js           undo/redo over snapshots
src/commands.js          every mutation of an object goes through here
src/document-fonts.js    fonts of the open PDF: the Font list, style of new text
src/preview-fonts.js     editor fonts for text the export has to move to another font
src/pdf/                 loading and detection (text, images, vectors, scans)
src/ui/                  rendering, pointer handling, panels, dialogs
src/project*.js          .paperwork files (validated on load)
src/export.js            glue between the editor and lib/
lib/                     framework-free core: paragraph grouping, text
                         layout, font reuse, and the PDF exporter (no DOM
                         globals except a canvas factory, which is injectable)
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
| `vendor/fonts/NotoSans-*.ttf`, `NotoSerif-*.ttf` | Noto Sans / Noto Serif (SIL OFL 1.1, see `OFL.txt`), subsetted |

The libraries are byte-identical to the published packages. To upgrade,
replace the files; the app relies on PDF.js's `recordOperations`,
`recordImages`, and `operationsFilter` render options, so check those still
exist. Text detection also works around a PDF.js quirk: its text content
gives no width to a glyph whose text holds a combining mark, even a whole
letter written decomposed (see `takenForDiacritic` in
`src/pdf/text-extraction.js`). If a new version fixes that, remove the
workaround.

The Noto fonts are cut down to Latin (including Vietnamese), Cyrillic, Greek,
punctuation, and common symbols, about 250 KB each, and are only downloaded
when an export needs one. They were produced from the files in
[notofonts.github.io](https://github.com/notofonts/notofonts.github.io) with:

```bash
pyftsubset NotoSans-Regular.ttf --output-file=vendor/fonts/NotoSans-Regular.ttf --layout-features='*' --notdef-outline --name-IDs='*' --no-hinting --unicodes="U+0020-007E,U+00A0-024F,U+0259,U+02B0-02FF,U+0300-036F,U+0370-03FF,U+0400-052F,U+1E00-1EFF,U+2000-206F,U+2070-209F,U+20A0-20BF,U+2100-214F,U+2150-218F,U+2190-21FF,U+2200-22FF,U+25A0-25FF,U+2600-2610,U+2713-2718,U+FB00-FB06,U+FFFD"
```

To support another script in the fallback, add its range and re-run this for
each of the eight files.

## Known limitations

- **Everything except text is rasterised on export.** Vector artwork loses its
  sharpness, and links, bookmarks, and accessibility tags are not carried
  over. Form fields and annotations stay visible as part of the page image,
  with their text, but can no longer be filled in or selected.
- **Scanned pages cannot be exported as editable PDFs.** A page that is just
  an image is detected and its regions can be moved or removed, but there is
  no OCR, so export refuses rather than produce a misleading file.
- **Text partly under a cover is dropped whole.** If an opaque object overlaps
  more than 5% of a text object, that text is omitted from the export.
- **Password-protected PDFs are not supported.**
- **New letters can change the font of a text block.** See "Fonts" above:
  letters the PDF's font subset lacks come from the installed font (Chromium
  only) or a Noto substitute. The editor shows the block in that font, with
  two exceptions it cannot know about: a font the PDF embeds completely (the
  export keeps it), and an installed font the export refuses (a font
  collection file, or a licence that forbids embedding).
- **Some fonts cannot be reused as they are.** Type 3 fonts, composite fonts
  with an encoding other than Identity-H, and fonts that share one name
  within a document are not copied over. Text in them, edited or not, is
  drawn from the embedded font file where that can be addressed by Unicode,
  otherwise in a substitute as for new letters, and the export says so.
- **Letter spacing is evened out.** Text is redrawn with the font's natural
  spacing and fitted to the original line width: a line that was wider (a
  justified one) gets the difference between its words, a narrower one is
  condensed slightly. Individual letters of hand-kerned or justified lines
  can shift by a fraction of a point.
- **Letter-spaced text is only approximated in the editor.** Uniform letter
  spacing (an expanded heading, say) is detected and exported as letter
  spacing, but the editor shows such text with wider letters instead. Text
  spaced so far apart that PDF.js reads every letter as a word of its own
  (roughly a tenth of the font size and up) arrives as separate letters and
  loses the wider gaps between its words.
- **Accents a PDF draws on top of their letter are kept, not understood.**
  Some producers (LibreOffice falling back to another font for Vietnamese,
  say) paint a letter as a base glyph with an accent moved back over it, or
  give accents text that is not an accent at all (a comma, say). Untouched
  text is redrawn the same way: detection puts an invisible mark (U+034F)
  before each such accent, so it is not taken for a real comma. Edited text
  that moves to another font draws such an accent as the text it was given.
  Copying such text out of the exported PDF gives the text of the glyphs
  (a comma, say): the letter the source may have attached with `/ActualText`
  is not carried over. Exporting an export of such a file again can shift
  words of those lines by a point or two.
- **Removing a table row relies on the table's rules.** Where they are not
  recognised (tables printed from a browser, tables without rules) the row
  is guessed from the spacing of the text and can come out too tall or too
  short, in particular next to rows of a different height.
- **Scripts outside the bundled fallback** (CJK, Arabic, Hebrew, Indic, ...)
  can only be typed if the PDF's font or an installed font has the letters;
  otherwise they are replaced with `?` and reported. Right-to-left and
  complex-script shaping are not supported.
- **Some PDFs render incompletely** because PDF.js's optional CMap, standard
  font, and image-decoder (JBIG2, JPEG 2000) assets are not bundled.
- The page preview is rendered at a fixed resolution, so it looks soft on
  high-density displays and when zoomed in.
