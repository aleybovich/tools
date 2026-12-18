// Non-technical help content for VectoSculpt Studio, written in Markdown.
// Rendered into the Help modal at runtime with the "marked" library.
window.HELP_MARKDOWN = String.raw`
# Welcome to VectoSculpt Studio

VectoSculpt is a friendly editor for **vector drawings** (SVG files). Vector drawings are made of shapes, lines and curves that stay crisp at any size — perfect for logos, icons and illustrations.

---

## Getting started

When you open the app you'll see a welcome card in the middle with three choices:

- **New Image** — start with a fresh, empty canvas.
- **Select SVG Image** — open an SVG file from your computer (you can also just drag a file straight onto the canvas).
- **Load Demo Shapes** — drop in some example shapes to play with.

There's also a **New Image** and **Open SVG** button along the top at any time.

---

## The workspace

The screen has three areas:

- **Left panel — Layers & Shapes.** Every shape in your drawing is listed here. Click a layer to select it. The little eye icon hides or shows a shape. At the top is the **Vector Creator Toolbox**, which drops in ready-made shapes (star, heart, cloud, gear, speech bubble, shield). You can collapse this panel to get more room.
- **Middle — the Canvas.** This is your drawing. You select, move and edit shapes here.
- **Right panel — Properties.** Change the selected shape's colour, outline, transparency and rotation here. It also has a **Raw Code** tab for people who want to edit the underlying SVG directly.

You can hide either side panel with the little arrow button to make the canvas bigger, and bring it back with the floating button that appears.

---

## The tools (top of the canvas)

- **Pointer** — the everyday tool. Select shapes, move them, and resize the whole selection.
- **Node Sculptor** — reshape a shape by dragging its individual points and curves.
- **Draw** (a drop-down menu) — add new shapes: a **Line**, an **Arc**, a **Rectangle**, or a **Circle**.

A green hint ribbon appears at the top when you pick a tool, reminding you what to do. Once you start using the tool it disappears; if you never want to see those hints again, click **Dismiss** on the ribbon.

---

## Everyday things you'll want to do

### Move something
Pick the **Pointer** tool and drag a shape. To move several at once, drag a box around them (or **Shift**-click each one), then drag any of them — they all move together.

### Resize something
Select it, then hold **Alt** and scroll (two fingers on a trackpad). Scroll up to grow, down to shrink. The outline thickness stays the same as it grows.

### Recolour something
Select it and use the **Fill Color** and **Stroke Color** boxes in the Properties panel. You can also make the fill or outline transparent, change how thick the outline is, and set the opacity.

### Rotate something
Select it and drag the **Rotate Angle** slider in Properties.

### Add a ready-made shape
Click any button in the **Vector Creator Toolbox** on the left. The shape appears neatly centred on your canvas.

### Draw your own shape
Open the **Draw** menu and choose one:

- **Rectangle** or **Circle** — just click on the canvas to drop one.
- **Line** — click to place each corner point. To finish an open line, press **Enter** or **Esc**. To make a closed, filled shape, click back on your very first point.
- **Arc** — click once for the start, once for the end, and a smooth curve appears between them.

### Connect shapes together
When you draw a **Line** or **Arc**, moving near an existing point shows a small **square** over it. Click there to snap your new line exactly onto that point. If you begin on one end of an existing line and finish on its other end, the app joins them into a single closed shape you can fill — handy for building a half-circle or any custom outline.

---

## Reshaping with Node Sculptor

Select a shape, then choose **Node Sculptor**. You'll see coloured dots:

- **Red dots** are the shape's corners/points — drag them to move a point.
- **Blue dots** control curves — drag one to bend a line into a smooth curve.
- **Amber diamonds** appear on arcs — drag one to make the arc rounder or flatter (it stays perfectly circular).

**Double-click a line** to add a new point to it (with the Pointer tool). In Node Sculptor, **double-click a segment** (the part between two points) to select just that piece — the Properties panel then lets you switch it between a **straight line**, a **curve**, or an **arc**.

---

## Undo, redo and safety

- Made a mistake? **Undo** with the arrow button or **Ctrl/Cmd + Z**. **Redo** with **Ctrl/Cmd + Shift + Z**.
- If you try to close the tab with unsaved changes, your browser will ask you to confirm, so you won't lose work by accident.

---

## Saving your work

Click **Export SVG** at the top right to download your drawing as an SVG file you can use anywhere.

---

## Moving around the canvas

- **Pan** (slide the view): scroll with two fingers on a trackpad, or hold **Ctrl/Cmd** and drag.
- **Zoom**: pinch on a trackpad, hold **Ctrl** and scroll, or use the **+ / −** buttons. The **fit** button frames your whole drawing.
- **Turbo zoom**: hold **Shift** while you pinch (or **Shift + Ctrl** and scroll) to zoom much faster — and it speeds up further the deeper you're already zoomed, so reaching extreme magnifications like 10,000% takes only a few flicks.

---

## Want the quick version?

Click **Cheat Sheet** at the top for a compact table of every shortcut and mouse action. Happy sculpting!
`;
