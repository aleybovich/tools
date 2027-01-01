# Tools

Small tools that run entirely in the browser. The landing page (`index.html`)
lists them all.

- [Paperwork](paperwork/) - PDF editor: edit a PDF's text in its own fonts, add
  text, images and tables, export a clean PDF. Nothing is uploaded.
- [VectoSculpt](vectosculpt/) - SVG editor: reshape paths node by node, draw
  shapes, snap and weld, export SVG or PNG. Nothing is uploaded.
- [Never overstay](never-overstay/) - stay calculator: plan one or more stays of up
  to 90 (or any number of) days by sliding a calendar, lock either end, add time
  out of the country, and see the days left or overstayed. Save several layouts in
  the browser (IndexedDB); unsaved work is kept as a draft. Import and export by
  QR code or file. Works offline after the first visit and makes no calls to
  other sites. When a file listed in its `sw.js` changes, bump `CACHE` there.

To add a tool: put it in its own folder (static files, opened at
`<folder>/index.html`), add a `cover.jpg` (1280×720) and `cover-640.jpg`, and add
an entry to `TOOLS` in `index.html` (and to the static fallback card list there).
