# Tools

Small tools that run entirely in the browser. The landing page (`index.html`)
lists them all.

- [Paperwork](paperwork/) - PDF editor: edit a PDF's text in its own fonts, add
  text, images and tables, export a clean PDF. Nothing is uploaded.
- [VectoSculpt](vectosculpt/) - SVG editor: reshape paths node by node, draw
  shapes, snap and weld, export SVG or PNG. Nothing is uploaded.
- [Never overstay](day-bracket/) - date range picker: slide the calendar under a
  fixed bracket of 90 (or any number of) days and see the first and last day.
  Optional trips out of the country inside the range are left out of the count.

To add a tool: put it in its own folder (static files, opened at
`<folder>/index.html`), add a `cover.jpg` (1280×720) and `cover-640.jpg`, and add
an entry to `TOOLS` in `index.html` (and to the static fallback card list there).
