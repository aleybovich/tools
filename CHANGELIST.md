# Changelog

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
