// @ts-check
const { test, expect } = require('./helpers/fixtures');
const H = require('./helpers/editor');

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

test('entering node mode reveals one anchor per path point', async ({ page }) => {
  await H.drawPath(page, [[150, 200], [250, 150], [350, 220]], { close: false });
  await H.nodeMode(page);
  await expect(page.locator('#tool-nodes')).toHaveClass(/bg-emerald-500/);
  await expect(page.locator('#handles-overlay [data-kind="anchor"]')).toHaveCount(3);
});

test('dragging an anchor rewrites the path geometry', async ({ page }) => {
  await H.drawPath(page, [[150, 200], [350, 200]], { close: false });
  await H.nodeMode(page);
  // Anchor 0 is the M (start) point; move it to (200, 300).
  await H.dragAnchor(page, 0, 200, 300);
  const d = await H.shapesOf(page, 'path').first().getAttribute('d');
  expect(d).toMatch(/^M\s*200\s+300/);
});

test('double-click on a straight segment inserts a node', async ({ page }) => {
  await H.drawPath(page, [[150, 200], [350, 200]], { close: false }); // horizontal line
  // In select mode (auto after draw), double-click the segment midpoint.
  await H.dblclickAt(page, 250, 200);
  await H.nodeMode(page);
  await expect(page.locator('#handles-overlay [data-kind="anchor"]')).toHaveCount(3);
});

test('deleting a selected node removes it (neighbours reconnect)', async ({ page }) => {
  await H.drawPath(page, [[150, 200], [250, 150], [350, 200]], { close: false });
  await H.nodeMode(page);
  await expect(page.locator('#handles-overlay [data-kind="anchor"]')).toHaveCount(3);
  // Select the middle anchor, then delete it.
  await H.anchorHandle(page, 1).click();
  await page.keyboard.press('Delete');
  await expect(page.locator('#handles-overlay [data-kind="anchor"]')).toHaveCount(2);
});

test('deleting a node on a 2-point path removes the whole path', async ({ page }) => {
  await H.drawPath(page, [[150, 200], [350, 200]], { close: false }); // only 2 nodes
  await H.nodeMode(page);
  await H.anchorHandle(page, 0).click();
  await page.keyboard.press('Delete');
  // A path needs 2+ points, so removing one leaves nothing meaningful → the element is deleted.
  await expect(H.shapes(page)).toHaveCount(0);
  await expect(page.locator('#selection-placeholder')).toBeVisible();
});

test('dragging a virtual control promotes a straight segment to a curve', async ({ page }) => {
  await H.drawPath(page, [[150, 250], [350, 250]], { close: false });
  await H.nodeMode(page);
  const before = await H.shapesOf(page, 'path').first().getAttribute('d');
  expect(before).not.toContain('C');
  // Control 0 is the first virtual control on the single L segment.
  await H.dragHandleTo(page, H.controlHandle(page, 0), 250, 150);
  const after = await H.shapesOf(page, 'path').first().getAttribute('d');
  expect(after).toContain('C');
});

test('arc radius handle resizes an arc while keeping it an arc', async ({ page }) => {
  await H.drawArc(page, [[150, 250], [350, 250]], { close: false });
  await H.nodeMode(page);
  await expect(page.locator('#handles-overlay [data-kind="arc"]')).toHaveCount(1);
  const before = await H.shapesOf(page, 'path').first().getAttribute('d');
  await H.dragHandleTo(page, H.arcHandleEl(page, 0), 250, 180);
  const after = await H.shapesOf(page, 'path').first().getAttribute('d');
  expect(after).toContain('A');
  expect(after).not.toBe(before);
});

test('deleting the start node of a closed path removes that corner', async ({ page }) => {
  // A square whose last segment returns to the start point before Z (very common in exports).
  await H.importSvg(page, H.svgDoc('<path id="sq" d="M 100 100 L 300 100 L 300 300 L 100 300 L 100 100 Z" fill="#ff0000"/>'));
  await H.clickShapeAt(page, 200, 200);
  await H.nodeMode(page);
  await expect(page.locator('#handles-overlay [data-kind="anchor"]')).toHaveCount(4);
  await H.anchorHandle(page, 0).click();          // the start node at (100,100)
  await page.keyboard.press('Delete');
  await expect(page.locator('#handles-overlay [data-kind="anchor"]')).toHaveCount(3);
  const d = await H.getD(page.locator('#svg-sandbox svg #sq'));
  expect(d).not.toMatch(/\b100 100\b/);           // the deleted corner is gone
  for (const corner of ['300 100', '300 300', '100 300']) expect(d).toContain(corner);
  expect(d).toMatch(/Z$/);                        // still a closed shape
  // The remaining three corners form a triangle: its box is unchanged, its area halved.
  const filledAtOldCorner = await page.evaluate(() => {
    const p = document.querySelector('#svg-sandbox svg #sq');
    const pt = p.ownerSVGElement.createSVGPoint(); pt.x = 120; pt.y = 120;
    return p.isPointInFill(pt);
  });
  expect(filledAtOldCorner).toBe(false);
});

test('deleting the top node of the heart preset removes it and keeps the shape closed', async ({ page }) => {
  await H.preset(page, 'heart');
  await H.nodeMode(page);
  await expect(page.locator('#handles-overlay [data-kind="anchor"]')).toHaveCount(4);
  await H.anchorHandle(page, 0).click();
  await page.keyboard.press('Delete');
  await expect(page.locator('#handles-overlay [data-kind="anchor"]')).toHaveCount(3);
  const d = await H.getD(H.shapesOf(page, 'path').first());
  expect(d).not.toMatch(/\b250 200\b/);           // the top node's coordinate is gone
  expect(d).toMatch(/Z$/);
});

test('the arc handle stays centred on its point while it is dragged', async ({ page }) => {
  await H.drawArc(page, [[150, 300], [350, 300]], { close: false });
  await H.nodeMode(page);
  const handle = H.arcHandleEl(page, 0);
  const box = await handle.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y - 20, { steps: 4 });
  await page.mouse.move(box.x + box.width / 2, box.y - 40, { steps: 4 });
  // Mid-drag: the diamond's own centre must equal the point it is rotated about.
  const geo = await handle.evaluate((r) => {
    const m = /rotate\(45 ([-\d.e]+) ([-\d.e]+)\)/.exec(r.getAttribute('transform'));
    return {
      cx: +r.getAttribute('x') + +r.getAttribute('width') / 2,
      cy: +r.getAttribute('y') + +r.getAttribute('height') / 2,
      px: +m[1], py: +m[2],
    };
  });
  await page.mouse.up();
  expect(geo.cx).toBeCloseTo(geo.px, 6);
  expect(geo.cy).toBeCloseTo(geo.py, 6);
});
