# VectoSculpt E2E Tests

Black-box Playwright regression suite. Every test drives the editor through **real
browser gestures** (mouse clicks/drags, keyboard, real UI controls) and verifies by
**reading the rendered DOM** (element counts, SVG attributes, CSS classes, panel
visibility). No internal app functions or state are called — so the tests keep catching
regressions in actual use even as the code changes underneath.

The editor is loaded directly from the local `index.html` via `file://`
— **no server is started**.

## Running

```bash
make test-setup   # once: install deps + Chromium
make test         # run the suite headless
make test-headed  # watch it drive a real browser
make test-ui      # Playwright UI runner
make test-report  # open the last HTML report
```

(Or from inside `tests/`: `npx playwright test`.)

## How it stays reliable

- **Coordinate mapping** (`helpers/editor.js`): artboard coords (0–500) are mapped to
  screen pixels via the inner `<svg>`'s own `getScreenCTM` and rounded to whole pixels,
  so integer clicks land on exact artboard coordinates.
- **Scale ≥ 1**: the viewport is sized so the board renders at scale ≥ 1 (lossless
  pixel↔user round-trip) — assertions use exact integers, no tolerances.
- **Clean start**: each test boots a fresh blank 500×500 canvas; a fresh browser context
  means empty IndexedDB (no autosave carry-over); mode-hint overlays are suppressed.

---

## Test inventory

### draw.spec.js — shape creation
- **rectangle: two clicks create a sized `<rect>`, auto-selected** — corner→corner drag-free clicks produce an exactly-sized rect that is auto-selected.
- **circle: center then radius point** — first click sets center, second sets the radius.
- **ellipse: center then radii** — first click center, second sets rx/ry independently.
- **line tool: two clicks create a standalone `<line>`** — start→end clicks yield a `<line>` with the expected endpoints.
- **path (pen): open polyline finished with Enter** — multi-click then Enter makes an open, unfilled `<path>` (M/L, no Z).
- **path (pen): closing on the first point yields a filled shape** — clicking back on the first point closes the path (adds `Z`, fills it).
- **arc tool: chained arc committed as a path with A commands** — clicking points then Enter produces a `<path>` containing arc (`A`) commands.
- **presets: each preset button adds one path** — each preset (star, heart, …) inserts exactly one new `<path>`.

### select.spec.js — selection
- **single select: clicking a shape selects it and shows properties** — clicking a shape adds `.canvas-selected` and shows the properties card.
- **deselect: Escape clears selection** — Escape removes the selection and restores the placeholder.
- **shift-click adds a second shape to the selection** — shift-clicking a second shape yields a 2-item multi-selection with the multi panel.
- **marquee selects shapes it encloses** — dragging a marquee over two shapes selects both.
- **clicking empty artboard selects the canvas** — a click on empty canvas selects the artboard (canvas properties panel).
- **a plain click on a shape next to another does not move it** — clicking a rect 4 units from its neighbour adds no transform and no undo step.
- **a plain click on an open path does not merge it into a nearby path** — two paths whose ends nearly touch stay two paths.
- **a plain click on a node does not weld it to a nearby node** — clicking (not dragging) an end node leaves both paths intact.
- **dragging a shape moves it as one undoable step; a tiny wobble does not** — a 2px press-wobble-release is a click; a real drag translates and undoes in one step.
- **marquee selection on an 11,000-shape drawing completes promptly** — a strip marquee on `testdata/street_market.svg` resolves in under 5 s (it took ~25 s before).
- **a shape whose id matches one of the editor's own elements is still selectable** — ids clashing with page ids are renamed with their references; selection and layer rows work.
- **with duplicate ids in a file, clicking the second shape selects the second shape** — duplicates are made unique; canvas click and layer eye act on the right shape.

### transform.spec.js — resize / rotate / nudge
- **resizing a rectangle by its corner handle changes its size** — dragging the corner handle updates width/height.
- **resizing a circle by its radius handle changes r** — dragging the radius handle updates `r`.
- **rotating via the rotate slider adds a rotate transform** — setting the rotate slider applies a `rotate(...)` transform.
- **arrow key nudges the selected element** — Shift+Arrow moves the selection by a `translate(...)` offset.

### nodes.spec.js — node sculpting
- **entering node mode reveals one anchor per path point** — switching to node mode shows an anchor handle for every path point.
- **dragging an anchor rewrites the path geometry** — dragging an anchor updates the path's `d` to the new coordinate.
- **double-click on a straight segment inserts a node** — double-clicking a segment adds a node (anchor count increases).
- **deleting a selected node removes it (neighbours reconnect)** — deleting a mid node drops it and reconnects its neighbours.
- **deleting a node on a 2-point path removes the whole path** — removing a node when only two remain deletes the element.
- **dragging a virtual control promotes a straight segment to a curve** — dragging an L's virtual control converts it to a `C`.
- **arc radius handle resizes an arc while keeping it an arc** — dragging the arc handle changes the arc but keeps it an `A` command.
- **deleting the start node of a closed path removes that corner** — on `M … L start Z` the start corner disappears and the other three remain, still closed.
- **deleting the top node of the heart preset removes it and keeps the shape closed** — 4 anchors become 3 and the path still ends in `Z`.
- **the arc handle stays centred on its point while it is dragged** — mid-drag the diamond's centre equals its rotation centre.

### segments.spec.js — segment (line) type conversion
- **double-clicking a segment opens the segment panel** — selecting a segment shows the segment-type panel reflecting its current type.
- **convert a segment to a curve (C)** — choosing "Curve" rewrites the segment as a cubic (`C`).
- **convert a segment to an arc (A)** — choosing "Arc" rewrites the segment as an arc (`A`).
- **convert a curve back to a straight line (L)** — choosing "Straight line" restores an `L` segment.

### snapping.spec.js — snapping / welding (isolated; evolves with the engine)
- **line tool: snapping a new line onto an existing line joins them into a path** — a second line snapped onto the first fuses both into a single `<path>`.
- **node-drag weld: dragging one path end onto another merges the two paths** — dragging one path's open end onto another's welds them into one element.
- **node-drag close: dragging one open end onto the other closes the path** — dragging a path's start onto its own end closes it (adds `Z`).

### delete-dup-zorder.spec.js — delete / duplicate / z-order
- **Delete key removes the selected element** — pressing Delete removes the selected shape.
- **context-menu delete removes the element** — right-click → Delete element removes it.
- **duplicate creates an offset copy** — right-click → Duplicate adds a copy nudged by +15,+15.
- **bring to front / send to back reorders siblings** — the context-menu z-order actions move the element to last/first sibling.

### history.spec.js — undo / redo
- **undo/redo are disabled on a fresh canvas** — both buttons start disabled with no history.
- **undo removes the last drawn shape; redo restores it** — undo/redo buttons revert and re-apply a draw.
- **keyboard undo (Ctrl/Cmd+Z) reverts an edit** — the keyboard shortcut undoes the last action.
- **undo does not leave a stale selection mark on a previously selected shape** — undoing an edit of A while B is selected leaves only B marked; Escape then clears every mark.
- **dragging the "Fill all" colour picker makes one undo step** — 30 `input` events then `change` (replayed, since the native picker can't be driven) undo in a single step.
- **undo pressed in the middle of a drag is ignored** — Ctrl/Cmd+Z during a shape drag changes nothing; history afterwards is intact.
- **Ctrl/Cmd+Z while typing in a text field does not undo the drawing** — typing in Raw Code and undoing leaves the shapes alone.
- **Escape closes the export dialog even when one of its fields has focus**
- **Delete with a dialog open does not delete the shape behind it** — Delete/Backspace/undo are inert under the export dialog.
- **undo and redo across mixed edits bring back the exact drawing each time** — on a file with nested groups, text entities, a comment and a gradient: drag, delete, nudge; every undo/redo step exports byte-identical to the state it returns to, including after branching off with a new edit.

### file.spec.js — import / export / saved images
- **importing an SVG loads its shapes onto the canvas** — importing the fixture places its rect/circle/path (by id) on the artboard.
- **the export dialog opens** — the Export button opens the export modal.
- **export keeps class and style attributes and drops only the editor's selection mark** — the downloaded SVG still has `<style>`, `class` and `style`, has no `canvas-selected`, and the live selection is untouched.
- **a layer hidden with the eye icon stays hidden in the export** — the downloaded SVG keeps `display:none` on the hidden layer.
- **toggling outline mode on and off leaves the drawing untouched** — outline view restyles shapes on screen but the SVG markup is byte-identical before, during and after.
- **opening another file keeps the latest edits of the current drawing** — draw, import another file immediately; both drawings are in Saved Images and the first still has the new shape.
- **a resumed saved image has nothing marked as selected** — reopening a save made while a shape was selected shows no selection.
- **closing Saved Images empties the thumbnail grid** — the panel leaves no thumbnails in the DOM once closed.
- **a failed autosave is reported instead of showing "Saved"** — with database writes failing (stubbed), the indicator reads "Not saved".
- **a file that is not an SVG leaves the current drawing in place** — importing garbage shows the error dialog and the canvas keeps its shapes.
- **editor leftovers in files saved by older versions are cleaned on load** — a stale `canvas-selected` class, `data-_of` and stuck outline styles are removed; the author's own classes survive.
- **shapes inside `<defs>` or `<clipPath>` are not listed as layers** — only the drawn shape is a layer; definition shapes get no id and no row.
- **physical units on the root width/height survive a round trip** — `width="100mm"` comes back out of the SVG export.

### security.spec.js — untrusted SVG content
Each payload sets `data-xss` on `<html>` if it ever runs; every test asserts it never appears.
- **importing an SVG never runs its event handlers or scripts** — `onload`, `<script>`, `<image onerror>`, `<foreignObject>` HTML, `onmousedown`/`onclick`, SMIL `onbegin` and `javascript:` links are all inert; harmless shapes survive.
- **a sloppy (non-XML) SVG is still imported, and still sanitised** — unquoted attributes fall back to lenient parsing with the same cleaning.
- **markup in an element id or colour is shown as text in the layer list, not rendered** — ids/fills/strokes containing HTML appear as literal text.
- **a saved image cannot run script when Saved Images is opened** — thumbnails are `<img>` elements; an edit + undo round trip (history snapshot) is covered too.
- **event handlers typed into Raw Code are dropped when applied** — an `onmousedown` pasted into Raw Code is removed on Apply.

### pathdata.spec.js — path data fidelity
- **selecting a path leaves its data exactly as it was in the file** — on a 1-unit drawing, selecting and entering node mode leave `d` byte-identical, with no undo step.
- **editing one node keeps the precision of the others on a small-unit drawing** — after a node drag on a 10-unit drawing, untouched 3-decimal coordinates are intact.
- **compact arc flags (minified SVG) are read correctly and survive an edit** — `a5 5 0 0110 0…` shows 2 nodes + 2 arc handles; after an edit both arcs still have 7 numbers and their flags.
- **other compact number forms still parse** — `1.5.5`, `4-1-1`, exponents, implicit linetos and relative moves after `z`.

### static.spec.js — static hosting / release bookkeeping
- **the changelog opens and leads with the current version** — works from `file://`; the first heading equals `version.js`.
- **changelog.js is generated from the current CHANGELIST.md** — the shipped copy equals the source (run `make sync`).
- **every local asset in index.html carries the current version as its cache token** — `?v=<version>` on vs.css, version.js, help.js, changelog.js, vs.js.

### large.spec.js — large drawings / responsiveness
Timing limits are loose (several times what the code needs, a fraction of what it used to take).
- **the selection outline stands still (no endless animation repainting the drawing)** — the outline has no running animation and is still dashed.
- **holding an arrow key is one undo step; separate presses are separate steps**
- **snapping follows a shape that has been moved** — after B is dragged away, A snaps corner-to-corner onto B's new position and is not pulled to where B used to be.
- **node handles keep their size when zooming and stay on their nodes when panning** — handle size on screen is unchanged across zoom in/out and pan; the handle is still draggable.
- **a path with thousands of nodes only gets handles for the part on screen** — a 1,000-node path zoomed in gets a subset of handles; scrolling brings in the handles for the new stretch, and they drag.
- **dragging hundreds of selected shapes in a large drawing keeps up, and undoes in one step** — street_market.svg, 300+ shapes selected by marquee, eight drag steps inside the time limit, one Undo restores them.
- **undo history of a large drawing does not keep a full copy per step** — 40 nudges on street_market.svg grow the JS heap by well under 40 MB (Chromium heap measurement), and all 41 steps undo.

### imported-transforms.spec.js — shapes with their own transform, shapes inside transformed groups
- **dragging and nudging a shape with … only moves it** (5 tests: a matrix, a skew, a non-uniform scale after a translate, a rotation about a far point, several steps) — after a drag and an arrow key the shape has the same size, shape and orientation on screen, has moved by exactly the pointer distance, and Undo returns the attribute to what was imported.
- **rotating a shape that has its own transform turns it about its centre and keeps the transform** — the centre stays put and the imported stretch survives.
- **a duplicate of a transformed shape looks the same, offset** — at the top level and inside a scaled group; the copy stays in the group and lands 15 units away.
- **a drawing saved by an earlier version keeps its rotation and scale when edited** — the old `translate() rotate() scale()` form about the centre is read, moved and re-rotated without the shape shifting.
- **moving a rotated shape after editing its nodes does not make it jump** — rotate 45°, drag a node outward, ArrowRight moves every corner by exactly one step.
- **a shape inside a scaled group is outlined, handled and moved where it is drawn** — outline and node handles coincide with the shape on screen; drag, nudge and resize match the pointer; handles keep their size on zoom.
- **a shape inside a rotated group moves the way it is dragged**
- **a multi-selection across groups moves together** — shapes from different groups and the top level all shift by the same screen distance, outlines included.
- **welding two paths inside a transformed group leaves the result where they were** — the joined path's coordinates are in the group's own units.

---

_Total: 100 tests across 14 spec files._
