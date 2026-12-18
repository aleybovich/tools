// @ts-check
// Snapping / welding is a first-class, evolving part of the engine — kept isolated
// so it can be updated in lockstep with the snapping rewrite without touching the
// rest of the suite. All assertions are on observable DOM (element counts + `d`).
const { test, expect } = require('./helpers/fixtures');
const H = require('./helpers/editor');

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

test('line tool: snapping a new line onto an existing line joins them into a path', async ({ page }) => {
  await H.drawLine(page, 150, 200, 250, 200); // line A
  await expect(H.shapesOf(page, 'line')).toHaveCount(1);
  // Second line starts exactly on A's right endpoint (snaps) and extends right.
  await H.drawLine(page, 250, 200, 350, 200);
  // The two lines fuse into a single <path>; no standalone <line> remains.
  await expect(H.shapesOf(page, 'line')).toHaveCount(0);
  await expect(H.shapesOf(page, 'path')).toHaveCount(1);
  const d = await H.shapesOf(page, 'path').first().getAttribute('d');
  expect(d).toMatch(/L/);
});

test('node-drag weld: dragging one path end onto another merges the two paths', async ({ page }) => {
  await H.drawPath(page, [[150, 200], [250, 200]], { close: false }); // path A, ends at 250,200
  await H.drawPath(page, [[250, 300], [350, 300]], { close: false }); // path B, one end at 250,300
  await expect(H.shapesOf(page, 'path')).toHaveCount(2);

  // Path B is selected (just drawn). In node mode, drag B's start node onto A's end node.
  await H.nodeMode(page);
  await H.dragAnchor(page, 0, 250, 200);

  // Open-end onto open-end welds the two paths into one element.
  await expect(H.shapesOf(page, 'path')).toHaveCount(1);
});

test('node-drag close: dragging one open end onto the other closes the path', async ({ page }) => {
  await H.drawPath(page, [[150, 200], [250, 150], [350, 200]], { close: false });
  await H.nodeMode(page);
  // Drag the start node (150,200) onto the end node (350,200) — same path → close.
  await H.dragAnchor(page, 0, 350, 200);
  const d = await H.shapesOf(page, 'path').first().getAttribute('d');
  expect(d).toContain('Z');
});
