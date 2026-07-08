# Changelog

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
