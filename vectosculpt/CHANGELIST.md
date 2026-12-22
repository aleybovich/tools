# Changelog

## v2.2.7

### Fixes

- **Undo keeps your group selected.** After moving several shapes together,
  undo (or redo) put them back but dropped the selection, so you had to select
  them all again. The group now stays selected.
- **Hiding a layer is remembered.** Hiding a layer with the eye icon was
  forgotten when the image was reopened from Saved Images unless something else
  was edited afterwards. It is now saved like any other change, and can be
  undone.
- **No more "unsaved changes" warning when everything is saved.** After the
  first edit, closing or reloading the tab always asked whether to leave, even
  with the drawing safely in Saved Images. It now asks only while a change has
  not been saved yet.
- **Drawings started from a starter shape are saved.** Clicking a starter
  shape on the welcome screen, without New Image first, made a drawing that
  never reached Saved Images. It is now saved like any other.
- **Half-typed values survive opening another file.** A dash pattern or
  stroke width still being typed into the properties panel was lost if you then
  dropped another SVG onto the page. It is now kept with the drawing you left.
- **The Rotate slider shows a shape's real angle.** A shape that arrived
  already rotated showed 0°. The slider now shows how far it is actually
  turned, and setting it to 0° lays the shape flat.

## v2.2.6

### Improvements

- **Marching ants are back.** The dashed outline around a selected shape moves
  again, stepping forward a few times a second. It runs for a single shape and
  for selections of up to 12; bigger selections keep a still outline so large
  drawings stay smooth, and it stays still if your system asks for reduced
  motion.

## v2.2.5

### Fixes

- **Shapes that come with their own transform keep it.** A shape imported with
  a skew, a stretch, a mirror or a rotation around some far-off point used to
  lose that the moment it was moved: dragging it, or pressing an arrow key
  once, could squash it, straighten it or throw it across the page. Moving,
  rotating, resizing and duplicating such a shape now changes only what you
  asked for.
- **Shapes inside a transformed group are edited where you see them.** For a
  shape inside a group that is moved, scaled or rotated, the selection outline
  and the node handles used to be drawn in the wrong place, and dragging moved
  the shape further than the pointer (twice as far in a group scaled 2×). The
  outline and handles now sit on the shape, it follows the pointer exactly, and
  a duplicate stays in the same group, next to the original. Joining two paths
  inside such a group keeps them in place as well.
- **A rotated shape no longer jumps after its nodes are edited.** Rotating a
  shape, reshaping it in Node Sculptor and then nudging it used to make it
  leap sideways. It now moves by exactly one step.

Drawings saved by earlier versions open and edit as before.

## v2.2.4

### Improvements

- **Large drawings respond much faster.** On a drawing with thousands of
  shapes, pressing on a shape used to take about a third of a second before
  anything happened; it is now practically instant. Dragging a shape, dragging
  a node of a long path, panning and nudging with the arrow keys are all
  several times quicker.
- **Moving a big selection is smooth.** Dragging a few hundred selected shapes
  used to take seconds per step. It now follows the pointer.
- **A selection no longer keeps the screen busy.** The dashes of the selection
  outline used to crawl ("marching ants"), which made the browser redraw the
  whole drawing continuously for as long as anything was selected. The outline
  is now a still dashed line, and an idle editor is truly idle.
- **Undo uses far less memory.** Each undo step used to keep a full copy of the
  drawing — about 5 MB per step on a large file. A step now keeps only what it
  changed.
- **Very long paths.** A path with thousands of nodes only shows the node
  handles for the part of it you are looking at, so working on a detail stays
  quick. Handles appear as you scroll.

### Fixes

- **Holding an arrow key is one undo step.** Holding an arrow key down to move
  a shape used to record one step per repeat; a single Undo now takes the
  shape back to where the key was pressed. Separate presses are still separate
  steps.

## v2.2.3

### Fixes

- **Minified SVGs with arcs open correctly.** Optimisers such as SVGO write an
  arc's two flags without spaces (`a5 5 0 0110 0`). The editor misread these,
  and merely selecting such a path could scramble it into a broken shape.
  Circles and rounded corners from minified files now load and edit as drawn.
- **Selecting a path no longer changes it.** Clicking a path used to quietly
  rewrite its data rounded to two decimals — with no undo step. Path data is
  now left exactly as it was in the file until you actually edit it.
- **Precision that fits the drawing.** When you do edit a path, its numbers are
  written with a precision matched to the size of the artboard instead of a
  fixed two decimals, so small-unit drawings (icons, 1-unit-wide artwork,
  shapes inside scaled groups) keep their detail. Ordinary drawings are
  written exactly as before.
- **Raw Code keeps what you type.** Applying an edit no longer rewrites the
  path data you entered.

## v2.2.2

### Fixes

- **Marquee selection no longer freezes on big drawings.** Dragging a selection
  box over a drawing with thousands of shapes could lock the tab for tens of
  seconds, or minutes for a large box. It now finishes in a fraction of a second.
- **Clicking a shape just selects it.** A plain click on a shape that sat close
  to another one could nudge it onto its neighbour, or even merge two open
  paths into one, and added an undo step. A press now only becomes a drag once
  the pointer has moved a few pixels; the same goes for nodes and their handles.
- **Deleting the first node of a closed shape removes that node.** On shapes
  whose outline returns to its starting point (the Heart preset, most imported
  polygons) the corner stayed and a different edge vanished instead.
- **Shapes with unlucky names select correctly.** A shape whose id matched part
  of the editor, or two shapes sharing an id, could select the wrong thing.
  Shapes are now tracked directly, duplicate ids are made unique on import, and
  an id that clashes with the editor is renamed along with everything that
  refers to it.
- **Fill all is one undo step.** Dragging inside the colour picker used to add
  an undo step for every shade passed along the way.
- **Undo and the keyboard behave around text fields and dialogs.**
  **Ctrl/Cmd + Z** while typing now undoes your typing rather than your
  drawing; **Esc** closes a dialog even when one of its fields has focus;
  **Delete** no longer removes the shape hidden behind an open dialog; and
  undo is ignored in the middle of a drag instead of scrambling the history.
- **Clip paths, patterns and other definitions stay out of the Layers list.**
  Shapes inside `<defs>`, `<clipPath>`, `<mask>`, `<pattern>`, `<marker>` and
  `<symbol>` are no longer listed, selectable or removed by Clear canvas.
- **Document size keeps its units.** A file sized in `mm`, `in`, `%` and so on
  used to be exported with plain pixel numbers. The original width and height
  now come back out on SVG export, and scale along if you resize the canvas.
- **Arc handle stays put while dragging** at any zoom level.
- **The Changelog opens when the editor is run straight from a file** (without
  a web server).

### Improvements

- **Updates arrive whole.** The editor's files are now versioned in their
  addresses, so after an update your browser can't mix new and old pieces.

## v2.2.1

### Fixes

- **Opening an SVG can no longer run code hidden inside it.** SVG files can carry
  scripts and event handlers. Imported files, saved images and anything pasted
  into Raw Code are now cleaned before they reach the page: scripts, embedded
  HTML, `on…` handlers and `javascript:` links are removed. Thumbnails in Saved
  Images are shown as plain pictures, and layer names and colours taken from a
  file are always treated as text.
- **Exports keep your colours and styles.** Exporting used to strip every
  `class` and `style` attribute, so files from Illustrator or Inkscape — which
  keep their colours there — came out black. SVG and PNG exports now keep them.
- **Hidden layers stay hidden in exports.** A layer switched off with the eye
  icon is no longer exported as visible.
- **Layer Outlines no longer alters the drawing.** Switching outline view on
  and off used to wipe inline stroke and opacity styles and leave editor
  markers in exported and saved files. It is now a pure display mode, and it
  also applies to shapes you add while it is on.
- **Your last edits are saved before another file opens.** Importing a file or
  opening a saved image right after an edit could drop that edit, or never save
  the drawing at all. The current drawing is now written to Saved Images first.
- **Save problems are no longer silent.** "Saved" now appears only once the
  drawing is really stored. If the browser can't store it (for example because
  storage is full), the indicator shows **Not saved** and a message tells you
  to export your work.
- **No more ghost selections.** Undo, redo and reopening a saved image could
  leave a shape marked as selected when it wasn't. The selection mark is no
  longer stored in undo history, saved images, exports or Raw Code.
- **A file that isn't an SVG no longer clears the canvas.** If an import can't
  be read, the current drawing stays as it was.

## v2.2.0

### Improvements

- **Custom PNG export sizing.** PNG export now includes a **Custom** resolution
  option in addition to 1×/2×/3×/4×. Choose either a percentage of the current
  drawing size or enter a custom width and height in pixels, with a live output
  size preview before download.

## v2.1.1

### Fixes

- **Smooth node editing when zoomed way in.** Dragging a node or its control
  point at very high zoom (around 10,000%) no longer jumps in coarse steps as if
  grid-snap were on — points now move smoothly and stay exactly where you drop
  them. The editing precision now scales with the zoom level.
- **Steadier zoom-to-fit.** Fitting the drawing to the view now lands in the
  right place the first time, accounting for the floating toolbar.

### Improvements

- **Turbo zoom.** Hold **Shift** while you pinch (or **Shift + Ctrl** and scroll)
  to zoom much faster, and it ramps up the deeper you're already zoomed — so
  reaching extreme magnifications like 10,000% takes only a few flicks instead of
  dozens. Regular pinch still zooms at the fine, steady rate for precise framing.
- **Keep or discard when starting a new image.** Clicking New now asks whether
  to keep the current drawing in your Saved Images or discard it, instead of a
  plain browser prompt — so you don't lose work by accident.
- **Shift-click layers to multi-select.** Shift-click rows in the Layers list to
  add or remove them from a selection, just like shift-clicking shapes on the
  canvas.
- **Consistent in-app dialogs.** Confirmations and alerts now use the app's own
  styled dialog instead of the browser's, and dismiss with Esc or a click
  outside.

## v2.1.0

### New drawing toolbar and tools

- **Floating draw toolbar.** The drawing tools now live in a compact vertical
  toolbar that floats next to the left edge of your canvas, so they're always a
  short mouse move away. 
- **Hand-drawn tool icons.** Each drawing tool now shows an icon of the actual
  shape it draws — a real ellipse, circle, rectangle, arc, line and path — and
  a label floats in when you hover over it.
- **New Line tool.** Draw a straight segment with two clicks. Snap its end onto
  another line and the two automatically join into a single editable path.
- **New Ellipse tool.** Click to set the centre, move the mouse to size it, then
  click again — just like the Circle tool.
- **Rectangle and Circle now draw the same way as everything else.** Click once
  to start, move to size the shape with a live preview, then click again to
  place it — no more dropping a fixed-size shape you have to resize afterwards.
  Press Esc to cancel mid-draw.
- **Preset shapes tidied up.** The ready-made shapes in the Vector Creator
  Toolbox are now a compact row of icons.

### Zoom & navigation

- **Zoom in as far as you need.** The old 500% limit is gone — you can now
  magnify a drawing enough to see and edit even the tiniest details and their
  nodes. The maximum adapts to the drawing so small artwork zooms further.
- **Smoother zooming.** Each scroll or +/− click now changes zoom by a
  consistent amount whether you're at 50% or 5000%.
- **Selecting a layer scrolls it into view.** Picking a shape on the canvas
  now brings its row into view in the Layers list; selecting the canvas
  scrolls back up to the pinned Canvas row.

### Fixes

- **Selection highlights stay crisp when zoomed in.** The green selection
  outline, the selected-node marker, and the other on-canvas guides no longer
  balloon into thick blobs at high zoom — they stay a constant size like the
  node dots.
- **Scroll the Saved Images panel.** You can now scroll the saved-images list
  with the mouse wheel or touchpad, not just by dragging the scrollbar.

## v2.0.3

### Bug fixes and new features:

- **Close shapes with the Arc tool.** Draw a line, then draw an arc from one of
  its ends to the other, and the two now merge into a single filled shape you
  can select and fill — not just two overlapping strokes.
- **Clearer snapping while closing a shape.** The point you're about to connect
  to now highlights as you approach it, including your own starting point when
  closing a shape such as a triangle.
- **Draw arcs continuously.** The Arc tool now chains arc after arc in one path just like the Line tool. Click the first point to close it into a filled shape, or press Esc or Enter to finish.
- **Snap and join points in any mode.** In both Pointer and Node Sculptor modes, drag a point — or a whole element — so its endpoint meets another point, and it snaps into place when you release. Two open paths joined this way merge into one, and if they enclose an area they become a filled shape. Meeting a rectangle, circle, or ellipse simply aligns the point.
- **Convert a shape to a path.** Right-click a filled rectangle, circle, or ellipse and choose Convert to Path to edit it point by point.
- **Delete a segment.** In Node Sculptor, double-click a segment and press Delete to remove it. Deleting an edge of a filled shape opens it back into a line, drawn in the shape's fill colour so it stays visible.
- **Clearer selection when deleting.** Clicking a shape's body now clears any selected node, so Delete removes the whole object rather than just the point.
- **Simpler node deletion.** Deleting a node no longer leaves behind stray invisible points, and deleting a node from a single-segment line removes the whole line instead of showing a warning.
- **Fixed: Right-click menu closes anywhere.** The context menu now dismisses when you click anywhere on the canvas, like a normal menu.
- **Fixed: Code panel stays in sync.** The Raw Code view now clears the moment you delete the selected element, instead of showing its leftover markup.

## v2.0.2

- **Canvas shows in layers list** In case the SVG image covers the canvas fully, you can select the canvas from the layers list (always the top item)
- **Clearing the canvas** You can now clear the canvas by selecting it and pressing `Delete` button

## v2.0.1

- **Steadier node handles.** Editing points now stay the same size on screen no
  matter how far you zoom in or out.
- **Clearer cursors.** The pointer shows a finger when hovering a node and a
  crosshair while you drag one.

## v2.0.0

### Significant performance improvements

- **Big, detailed drawings are fast now.** Complex SVGs with lots of layers and
  thousands of points open in a fraction of the time they used to.
- **Smooth node editing.** Dragging points and handles no longer stutters, even
  on very detailed shapes.
- **Snappy layers panel.** Scrolling and selecting stays quick with thousands of
  layers.
- **Faster tools.** Switching to the Line and Arc tools and snapping to existing
  points is noticeably quicker.

## v1.1.0

- **Autosave & restore** — your work is now saved automatically to the browser
  (IndexedDB) and can be reopened from **Open Saved**.
- **Light / dark theme toggle** with persistence across sessions.
- Fixed layer selection so clicking a layer reliably selects the right shape.
- Fixed dragging of nodes on restored images.

## v1.0.0

- First public release of VectoSculpt Studio Pro.
- Full SVG path editing with an absolute-coordinate path engine.
- Pointer, Node Sculptor and Draw (Line / Arc / Rectangle / Circle) tools.
- Vector Creator Toolbox with ready-made shapes.
- Properties panel: fill, stroke, dash, opacity and rotation.
- Raw XML code editor for direct SVG editing.
- Full-snapshot undo / redo, pan & zoom, and SVG / PNG export.
