// @ts-check
const { test, expect } = require('./helpers/fixtures');
const H = require('./helpers/editor');

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

test('single select: clicking a shape selects it and shows properties', async ({ page }) => {
  await H.drawRect(page, 150, 150, 300, 250);
  await page.keyboard.press('Escape'); // clear the auto-selection
  await expect(page.locator('#properties-card')).toBeHidden();

  await H.clickShapeAt(page, 225, 200); // rect center
  await expect(H.shapesOf(page, 'rect').first()).toHaveClass(/canvas-selected/);
  await expect(page.locator('#properties-card')).toBeVisible();
  await expect(page.locator('#selection-placeholder')).toBeHidden();
});

test('deselect: Escape clears selection', async ({ page }) => {
  await H.drawCircle(page, 250, 250, 250, 320);
  await expect(page.locator('#properties-card')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#selection-placeholder')).toBeVisible();
  await expect(page.locator('.canvas-selected')).toHaveCount(0);
});

test('shift-click adds a second shape to the selection', async ({ page }) => {
  await H.drawRect(page, 120, 120, 220, 220);
  await H.drawCircle(page, 350, 350, 350, 400);
  await page.keyboard.press('Escape');

  await H.clickShapeAt(page, 170, 170); // rect
  await H.shiftClickAt(page, 350, 350); // circle center
  await expect(page.locator('.canvas-selected')).toHaveCount(2);
  await expect(page.locator('#multi-props')).toBeVisible();
  await expect(page.locator('#multi-count')).toContainText('2');
});

test('marquee selects shapes it encloses', async ({ page }) => {
  await H.drawRect(page, 120, 120, 200, 200);
  await H.drawRect(page, 260, 120, 340, 200);
  await page.keyboard.press('Escape');

  // Drag a marquee from empty top-left to bottom-right across both shapes.
  await H.marquee(page, 90, 90, 380, 240);
  await expect(page.locator('.canvas-selected')).toHaveCount(2);
});

test('clicking empty artboard selects the canvas', async ({ page }) => {
  await H.drawRect(page, 150, 150, 250, 250);
  await page.keyboard.press('Escape');
  await H.clickAt(page, 430, 430); // empty corner of the artboard
  await expect(page.locator('#canvas-props')).toBeVisible();
});

// ---------------------------------------------------------------------------
// Clicks vs. drags
// ---------------------------------------------------------------------------

test('a plain click on a shape next to another does not move it', async ({ page }) => {
  // The second rect sits 4 units from the first — inside the snap distance.
  await H.importSvg(page, H.svgDoc(
    `<rect id="left" x="100" y="100" width="100" height="100" fill="#ff0000"/>
     <rect id="right" x="204" y="103" width="100" height="100" fill="#0000ff"/>`
  ));
  await H.clickShapeAt(page, 254, 153);
  await expect(page.locator('#svg-sandbox svg #right')).toHaveClass(/canvas-selected/);
  await expect(page.locator('#svg-sandbox svg #right')).not.toHaveAttribute('transform', /.*/);
  await expect(page.locator('#action-undo')).toBeDisabled();
});

test('a plain click on an open path does not merge it into a nearby path', async ({ page }) => {
  await H.importSvg(page, H.svgDoc(
    `<path id="p1" d="M 100 100 L 200 100" stroke="#000000" stroke-width="6" fill="none"/>
     <path id="p2" d="M 204 102 L 300 200" stroke="#ff0000" stroke-width="6" fill="none"/>`
  ));
  await H.clickShapeAt(page, 252, 151);          // on p2
  await expect(page.locator('#svg-sandbox svg #p2')).toHaveClass(/canvas-selected/);
  await expect(H.shapesOf(page, 'path')).toHaveCount(2);
  await expect(page.locator('#action-undo')).toBeDisabled();
});

test('a plain click on a node does not weld it to a nearby node', async ({ page }) => {
  await H.importSvg(page, H.svgDoc(
    `<path id="p1" d="M 100 100 L 200 100" stroke="#000000" stroke-width="6" fill="none"/>
     <path id="p2" d="M 204 102 L 300 200" stroke="#ff0000" stroke-width="6" fill="none"/>`
  ));
  await H.clickShapeAt(page, 252, 151);
  await H.nodeMode(page);
  await H.anchorHandle(page, 0).click();         // p2's start node, 4 units from p1's end
  await expect(H.shapesOf(page, 'path')).toHaveCount(2);
  await expect(page.locator('#svg-sandbox svg #p2')).toHaveAttribute('d', /^M\s*204\s+102\b/);
  await expect(page.locator('#action-undo')).toBeDisabled();
});

test('dragging a shape moves it as one undoable step; a tiny wobble does not', async ({ page }) => {
  await H.drawRect(page, 100, 100, 200, 200);
  await page.keyboard.press('Escape');
  const rect = H.shapesOf(page, 'rect').first();
  const from = await H.userToClient(page, 150, 150);

  // Press, wobble 2px, release: still a click.
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 2, from.y + 1);
  await page.mouse.up();
  await expect(rect).not.toHaveAttribute('transform', /.*/);

  // A real drag of 100 units.
  const to = await H.userToClient(page, 250, 150);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, from.y, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
  // Pointer positions are whole screen pixels, so allow a pixel of slack in user units.
  const moved = await H.translateOf(rect);
  expect(Math.abs(moved.x - 100)).toBeLessThan(1);
  expect(moved.y).toBe(0);
  await page.locator('#action-undo').click();
  await expect(rect).not.toHaveAttribute('transform', /.*/);
  await expect(page.locator('#action-undo')).toBeEnabled();   // the draw itself is still undoable
});

// ---------------------------------------------------------------------------
// Large drawings
// ---------------------------------------------------------------------------

test('marquee selection on an 11,000-shape drawing completes promptly', async ({ page }) => {
  test.setTimeout(180_000);
  const path = require('path');
  await page.setInputFiles('#svg-import', path.resolve(__dirname, '..', 'testdata', 'street_market.svg'));
  await expect(page.locator('#layer-count')).toHaveText('11023', { timeout: 60_000 });
  await H.selectMode(page);
  const box = await H.svgBox(page);
  // Start in the grey area above the artboard and pull a 60px-wide strip into the picture.
  const x1 = box.x + box.width * 0.5, y1 = box.y - 20;
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move(x1 + 30, y1 + 30, { steps: 3 });
  await page.mouse.move(x1 + 60, y1 + 80, { steps: 3 });
  const t0 = Date.now();
  await page.mouse.up();
  await expect(page.locator('#multi-props')).toBeVisible({ timeout: 120_000 });
  const elapsed = Date.now() - t0;
  const n = await page.locator('#svg-sandbox .canvas-selected').count();
  expect(n).toBeGreaterThan(1);
  expect(n).toBeLessThan(2000);                  // a strip, not the whole picture
  expect(elapsed).toBeLessThan(5000);
});

// ---------------------------------------------------------------------------
// Element ids from the file
// ---------------------------------------------------------------------------

test('a shape whose id matches one of the editor\'s own elements is still selectable', async ({ page }) => {
  await H.importSvg(page, H.svgDoc(
    `<linearGradient id="app-dialog"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient>
     <rect id="layer-list" x="100" y="100" width="200" height="200" fill="url(#app-dialog)"/>
     <circle id="snap-toggle" cx="400" cy="400" r="40" fill="#00ff00"/>`
  ));
  await H.clickShapeAt(page, 200, 200);
  await expect(H.shapesOf(page, 'rect').first()).toHaveClass(/canvas-selected/);
  await expect(page.locator('#prop-type')).toHaveText('rect');
  // The editor's own panels are still the only owners of their ids.
  await expect(page.locator('[id="layer-list"]')).toHaveCount(1);
  await expect(page.locator('[id="app-dialog"]')).toHaveCount(1);
  await expect(page.locator('[id="snap-toggle"]')).toHaveCount(1);
  // The gradient was renamed together with the reference to it, so the fill still resolves.
  const fill = await H.shapesOf(page, 'rect').first().getAttribute('fill');
  const m = /^url\(#(.+)\)$/.exec(fill || '');
  expect(m).not.toBeNull();
  await expect(page.locator(`#svg-sandbox svg linearGradient[id="${m[1]}"]`)).toHaveCount(1);
  // Layer rows work for the renamed shapes.
  await page.locator('#layer-items-container .layer-item').nth(1).click();
  await expect(H.shapesOf(page, 'circle').first()).toHaveClass(/canvas-selected/);
  await expect(page.locator('#prop-type')).toHaveText('circle');
});

test('with duplicate ids in a file, clicking the second shape selects the second shape', async ({ page }) => {
  await H.importSvg(page, H.svgDoc(
    `<rect id="dup" x="10" y="10" width="100" height="100" fill="#ff0000"/>
     <rect id="dup" x="300" y="300" width="100" height="100" fill="#0000ff"/>`
  ));
  await H.clickShapeAt(page, 350, 350);
  await expect(H.shapesOf(page, 'rect').nth(1)).toHaveClass(/canvas-selected/);
  await expect(H.shapesOf(page, 'rect').first()).not.toHaveClass(/canvas-selected/);
  await expect(page.locator('#svg-sandbox svg [id="dup"]')).toHaveCount(1);
  // Hiding the second layer from the list hides the second shape, not the first.
  await page.locator('#layer-items-container .layer-item').nth(1).locator('[data-role="toggle"]').click();
  await expect(H.shapesOf(page, 'rect').nth(1)).toBeHidden();
  await expect(H.shapesOf(page, 'rect').first()).toBeVisible();
});
