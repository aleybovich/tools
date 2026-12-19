// @ts-check
const { test, expect } = require('./helpers/fixtures');
const path = require('path');
const H = require('./helpers/editor');

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

test('importing an SVG loads its shapes onto the canvas', async ({ page }) => {
  await page.setInputFiles('#svg-import', path.resolve(__dirname, 'fixtures', 'sample.svg'));
  // The fixture has a rect, a circle and a path.
  await expect(page.locator('#svg-sandbox svg #imp-rect')).toHaveCount(1);
  await expect(page.locator('#svg-sandbox svg #imp-circle')).toHaveCount(1);
  await expect(page.locator('#svg-sandbox svg #imp-path')).toHaveCount(1);
  await expect(page.locator('#landing-splash')).toBeHidden();
});

test('the export dialog opens', async ({ page }) => {
  await H.drawRect(page, 180, 180, 280, 260);
  await page.locator('#btn-export').click();
  await expect(page.locator('#export-modal')).toBeVisible();
});

// ---------------------------------------------------------------------------
// Export fidelity
// ---------------------------------------------------------------------------

const STYLED = H.svgDoc(
  `<style>.cls-1{fill:#00ff00}</style>
   <rect id="by-class" class="cls-1 extra" x="20" y="20" width="100" height="100"/>
   <rect id="by-style" style="fill:#ff0000;stroke:#000000;stroke-width:3px" x="200" y="20" width="100" height="100"/>
   <rect id="to-hide" x="20" y="300" width="100" height="100" fill="#0000ff"/>`
);

test('export keeps class and style attributes and drops only the editor\'s selection mark', async ({ page }) => {
  await H.importSvg(page, STYLED);
  await H.clickShapeAt(page, 70, 70);            // select the class-styled rect
  const out = await H.exportSvgText(page);
  expect(out).toContain('<style>.cls-1{fill:#00ff00}</style>');
  expect(out).toMatch(/id="by-class" class="cls-1 extra"/);
  expect(out).toMatch(/style="fill:\s*#ff0000;\s*stroke:\s*#000000;\s*stroke-width:\s*3px;?"/);
  expect(out).not.toContain('canvas-selected');
  // Exporting must not disturb the live selection.
  await expect(page.locator('#svg-sandbox svg #by-class')).toHaveClass(/canvas-selected/);
});

test('a layer hidden with the eye icon stays hidden in the export', async ({ page }) => {
  await H.importSvg(page, STYLED);
  await page.locator('#layer-items-container .layer-item', { hasText: 'to-hide' }).locator('[data-role="toggle"]').click();
  await expect(page.locator('#svg-sandbox svg #to-hide')).toBeHidden();
  const out = await H.exportSvgText(page);
  expect(out).toMatch(/id="to-hide"[^>]*style="display:\s*none;?"/);
});

test('toggling outline mode on and off leaves the drawing untouched', async ({ page }) => {
  await H.importSvg(page, STYLED);
  const before = await page.locator('#svg-sandbox svg').innerHTML();
  await page.locator('#outline-toggle').check();
  // Outline mode is visible on screen...
  await expect(page.locator('#svg-sandbox svg #by-style')).toHaveCSS('stroke', 'rgb(16, 185, 129)');
  await expect(page.locator('#svg-sandbox svg #by-class')).toHaveCSS('fill-opacity', '0.25');
  // ...but changes nothing in the document itself, so exports and saves stay clean.
  expect(await page.locator('#svg-sandbox svg').innerHTML()).toBe(before);
  await page.locator('#outline-toggle').uncheck();
  await expect(page.locator('#svg-sandbox svg #by-style')).toHaveCSS('stroke', 'rgb(0, 0, 0)');
  expect(await page.locator('#svg-sandbox svg').innerHTML()).toBe(before);
  const out = await H.exportSvgText(page);
  expect(out).not.toContain('data-_of');
  expect(out).toMatch(/stroke-width:\s*3px/);
});

// ---------------------------------------------------------------------------
// Saved Images / switching documents
// ---------------------------------------------------------------------------

test('opening another file keeps the latest edits of the current drawing', async ({ page }) => {
  await H.drawRect(page, 180, 180, 280, 260);
  // Import immediately — well inside the autosave debounce window.
  await H.importSvg(page, H.svgDoc('<circle id="second-doc" cx="250" cy="250" r="80" fill="#00ff00"/>'));
  await expect(page.locator('#svg-sandbox svg #second-doc')).toHaveCount(1);
  await page.waitForTimeout(1200);
  await page.locator('#btn-open-saved-top').click();
  // Both the drawing we left and the newly opened file are in Saved Images.
  await expect(page.locator('#saved-grid .saved-card')).toHaveCount(2);
  // Re-open the first drawing: the rect drawn just before switching is there.
  await page.locator('#saved-grid .saved-card').nth(1).click();
  await expect(H.shapesOf(page, 'rect')).toHaveCount(1);
  await expect(page.locator('#svg-sandbox svg #second-doc')).toHaveCount(0);
});

test('a resumed saved image has nothing marked as selected', async ({ page }) => {
  await H.drawRect(page, 180, 180, 280, 260);     // auto-selected after drawing
  await expect(page.locator('#svg-sandbox .canvas-selected')).toHaveCount(1);
  await page.waitForTimeout(1200);               // autosave debounce
  await page.locator('#btn-open-saved-top').click();
  await page.locator('#saved-grid .saved-card').first().click();
  await expect(H.shapesOf(page, 'rect')).toHaveCount(1);
  await expect(page.locator('#svg-sandbox .canvas-selected')).toHaveCount(0);
  await expect(page.locator('#selection-placeholder')).toBeVisible();
});

test('closing Saved Images empties the thumbnail grid', async ({ page }) => {
  await H.drawRect(page, 180, 180, 280, 260);
  await page.waitForTimeout(1200);
  await page.locator('#btn-open-saved-top').click();
  await expect(page.locator('#saved-grid .saved-card')).toHaveCount(1);
  await page.locator('#saved-panel-close').click();
  await expect(page.locator('#saved-panel')).toBeHidden();
  await expect(page.locator('#saved-grid > *')).toHaveCount(0);
});

test('a failed autosave is reported instead of showing "Saved"', async ({ page }) => {
  // Simulate a full disk: every write to the browser database fails.
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
  });
  await H.drawRect(page, 180, 180, 280, 260);
  await expect(page.locator('#autosave-indicator')).toContainText(/not saved/i, { timeout: 5000 });
  await expect(page.locator('#autosave-indicator')).toBeVisible();
});

test('a file that is not an SVG leaves the current drawing in place', async ({ page }) => {
  await H.drawRect(page, 180, 180, 280, 260);
  await page.setInputFiles('#svg-import', { name: 'notes.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('this is not an svg') });
  await expect(page.locator('#app-dialog')).toBeVisible();
  await expect(page.locator('#app-dialog-title')).toHaveText('Parsing Error');
  await expect(H.shapesOf(page, 'rect')).toHaveCount(1);
});

test('editor leftovers in files saved by older versions are cleaned on load', async ({ page }) => {
  // What v2.2.0 and earlier could write into a save: a stale selection class, the outline
  // toggle's data-_of marker, and (if saved while outline view was on) its inline styles.
  await H.importSvg(page, H.svgDoc(
    `<rect id="old-a" class="canvas-selected" data-_of="#ff0000" style="stroke: rgb(16, 185, 129); stroke-width: 1px; fill-opacity: 0.25;" x="50" y="50" width="100" height="100" fill="#ff0000"/>
     <rect id="old-b" class="mine canvas-selected" data-_of="#0000ff" x="300" y="300" width="100" height="100" fill="#0000ff"/>`
  ));
  await expect(page.locator('#svg-sandbox .canvas-selected')).toHaveCount(0);
  await expect(page.locator('#svg-sandbox svg #old-a')).not.toHaveAttribute('data-_of', /.*/);
  await expect(page.locator('#svg-sandbox svg #old-a')).not.toHaveAttribute('style', /.*/);
  await expect(page.locator('#svg-sandbox svg #old-a')).not.toHaveAttribute('class', /.*/);
  await expect(page.locator('#svg-sandbox svg #old-b')).toHaveAttribute('class', 'mine');
});

test('shapes inside <defs> or <clipPath> are not listed as layers', async ({ page }) => {
  await H.importSvg(page, H.svgDoc(
    `<defs><clipPath id="cp"><rect x="0" y="0" width="250" height="500"/></clipPath>
       <pattern id="pat" width="10" height="10" patternUnits="userSpaceOnUse"><circle cx="5" cy="5" r="3" fill="#000000"/></pattern></defs>
     <circle id="clipped" cx="250" cy="250" r="200" clip-path="url(#cp)" fill="#ff0000"/>`
  ));
  await expect(page.locator('#layer-count')).toHaveText('1');
  await expect(page.locator('#layer-items-container .layer-item')).toHaveCount(1);
  // Selecting everything picks up only the real shape, and clearing the canvas keeps the clip.
  await H.clickShapeAt(page, 150, 250);
  await expect(page.locator('#svg-sandbox .canvas-selected')).toHaveCount(1);
  await expect(page.locator('#svg-sandbox svg clipPath rect')).not.toHaveAttribute('id', /.*/);
});

test('physical units on the root width/height survive a round trip', async ({ page }) => {
  await H.importSvg(page, '<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 200 100"><rect x="10" y="10" width="50" height="50" fill="#ff0000"/></svg>');
  const out = await H.exportSvgText(page);
  expect(out).toMatch(/<svg[^>]*\swidth="100mm"/);
  expect(out).toMatch(/<svg[^>]*\sheight="50mm"/);
  expect(out).toMatch(/<svg[^>]*\sviewBox="0 0 200 100"/);
  expect(out).not.toContain('data-vs-');
});
