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

test('hiding a layer can be undone, and is kept in Saved Images', async ({ page }) => {
  await H.importSvg(page, STYLED);
  const row = page.locator('#layer-items-container .layer-item', { hasText: 'to-hide' });
  const eye = row.locator('[data-role="toggle"] i');
  const shape = page.locator('#svg-sandbox svg #to-hide');
  await row.locator('[data-role="toggle"]').click();
  await expect(shape).toBeHidden();
  await expect(eye).toHaveClass(/fa-eye-slash/);

  // It is an undo step of its own.
  await page.locator('#action-undo').click();
  await expect(shape).toBeVisible();
  await expect(eye).not.toHaveClass(/fa-eye-slash/);
  await page.locator('#action-redo').click();
  await expect(shape).toBeHidden();
  await expect(eye).toHaveClass(/fa-eye-slash/);

  // And it is saved: nothing else is edited, yet the reopened image has the layer hidden.
  await expect(page.locator('#autosave-label')).toBeVisible();
  await expect(page.locator('#autosave-label')).toHaveText('Saved');
  await page.locator('#btn-open-saved-top').click();
  await page.locator('#saved-grid .saved-card').first().click();
  await expect(page.locator('#svg-sandbox svg #by-class')).toHaveCount(1);
  await expect(shape).toHaveCount(1);
  await expect(shape).toBeHidden();
  await expect(eye).toHaveClass(/fa-eye-slash/);
});

test('a layer hidden and nothing else is still hidden when the image is reopened', async ({ page }) => {
  await H.importSvg(page, STYLED);
  // Let the import's own save finish first: its indicator shows, then fades out again.
  const indicator = page.locator('#autosave-indicator');
  await expect(indicator).toHaveClass(/opacity-100/);
  await expect(indicator).toHaveClass(/opacity-0/, { timeout: 10_000 });
  await page.locator('#layer-items-container .layer-item', { hasText: 'to-hide' }).locator('[data-role="toggle"]').click();
  await expect(page.locator('#svg-sandbox svg #to-hide')).toBeHidden();
  // The hide alone triggers a save.
  await expect(indicator).toHaveClass(/opacity-100/);
  await page.reload();
  await page.locator('#btn-open-saved-top').click();
  await page.locator('#saved-grid .saved-card').first().click();
  await expect(page.locator('#svg-sandbox svg #to-hide')).toHaveCount(1);
  await expect(page.locator('#svg-sandbox svg #to-hide')).toBeHidden();
});

test('redoing the hide of a selected layer leaves no outline over the hidden shape', async ({ page }) => {
  await H.importSvg(page, STYLED);
  await H.selectMode(page);
  await H.clickShapeAt(page, 70, 350);            // #to-hide
  await expect(page.locator('#svg-sandbox svg #to-hide')).toHaveClass(/canvas-selected/);
  await page.locator('#layer-items-container .layer-item', { hasText: 'to-hide' }).locator('[data-role="toggle"]').click();
  await expect(page.locator('#handles-overlay .selection-outline')).toHaveCount(0);
  await page.locator('#action-undo').click();
  await expect(page.locator('#handles-overlay .selection-outline')).toHaveCount(1);
  await page.locator('#action-redo').click();
  await expect(page.locator('#svg-sandbox svg #to-hide')).toBeHidden();
  await expect(page.locator('#handles-overlay .selection-outline')).toHaveCount(0);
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

// Counts the browser's "Leave site?" prompts. (The boot helper accepts them, so navigation goes on.)
function countLeavePrompts(page) {
  const prompts = [];
  page.on('dialog', (d) => { if (d.type() === 'beforeunload') prompts.push(d.type()); });
  return prompts;
}
async function drawAndWaitForSave(page) {
  const rect = await H.drawRect(page, 180, 180, 280, 260);
  await expect(page.locator('#autosave-label')).toBeVisible();
  await expect(page.locator('#autosave-label')).toHaveText('Saved');
  return rect;
}

test('leaving the page does not ask once the drawing is saved', async ({ page }) => {
  const prompts = countLeavePrompts(page);
  await drawAndWaitForSave(page);
  await page.reload();
  await expect(page.locator('#btn-new-image')).toBeVisible();
  expect(prompts).toHaveLength(0);
});

test('leaving the page asks while an edit is still open in a properties field', async ({ page }) => {
  const prompts = countLeavePrompts(page);
  const rect = await drawAndWaitForSave(page);
  // Typed into the field but not confirmed (no Enter, no click elsewhere): the shape already
  // shows it, and it is not in Saved Images yet.
  await page.locator('#prop-stroke-dash').click();
  await page.keyboard.type('7 3');
  await expect(rect).toHaveAttribute('stroke-dasharray', '7 3');
  await page.reload();
  await expect(page.locator('#btn-new-image')).toBeVisible();
  expect(prompts).toHaveLength(1);
});

test('leaving the page asks while a path is being drawn', async ({ page }) => {
  const prompts = countLeavePrompts(page);
  await drawAndWaitForSave(page);
  await H.activateDraw(page, 'draw-path');
  for (const [x, y] of [[60, 60], [120, 90], [90, 140]]) { await H.moveTo(page, x, y); await H.clickAt(page, x, y); }
  await page.reload();
  await expect(page.locator('#btn-new-image')).toBeVisible();
  expect(prompts).toHaveLength(1);
});

test('leaving the page still asks when an edit was made while a save was being written', async ({ page }) => {
  const prompts = countLeavePrompts(page);
  // Make every write slow (the transaction is kept open for 2.5 s) and count the writes.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const req = put.apply(this, args), store = this, until = Date.now() + 2500;
      const root = document.documentElement;
      root.dataset.puts = String(Number(root.dataset.puts || 0) + 1);
      (function hold() { store.get('hold').onsuccess = () => { if (Date.now() < until) hold(); }; })();
      return req;
    };
  });
  const rect = await H.drawRect(page, 180, 180, 280, 260);
  await expect(page.locator('html')).toHaveAttribute('data-puts', '1');   // write 1 is under way
  await page.waitForTimeout(700);
  await page.keyboard.press('Shift+ArrowRight');                         // an edit write 1 does not contain
  await expect(rect).toHaveAttribute('transform', /translate\(/);
  // Write 1 finishes ("Saved" shows) while the newer edit is still waiting for its own write.
  await expect(page.locator('#autosave-label')).toBeVisible({ timeout: 10_000 });
  await page.reload();
  await expect(page.locator('#btn-new-image')).toBeVisible();
  expect(prompts).toHaveLength(1);
});

test('opening another drawing while a path is being drawn leaves nothing to ask about', async ({ page }) => {
  const prompts = countLeavePrompts(page);
  await drawAndWaitForSave(page);
  await H.activateDraw(page, 'draw-path');
  for (const [x, y] of [[60, 60], [120, 90]]) { await H.moveTo(page, x, y); await H.clickAt(page, x, y); }
  await H.importSvg(page, H.svgDoc('<circle id="second-doc" cx="250" cy="250" r="80" fill="#00ff00"/>'));
  await expect(page.locator('#svg-sandbox svg #second-doc')).toHaveCount(1);
  // The half-drawn path went with the old drawing: the next click starts a new one...
  await H.moveTo(page, 400, 400);
  await H.clickAt(page, 400, 400);
  await page.keyboard.press('Enter');
  await expect(H.shapesOf(page, 'path')).toHaveCount(0);   // one point is not a path
  await page.keyboard.press('Escape');
  // ...and the untouched new drawing has nothing unsaved.
  await page.reload();
  await expect(page.locator('#btn-new-image')).toBeVisible();
  expect(prompts).toHaveLength(0);
});

test('a drawing started from a starter shape on the welcome screen is saved', async ({ page }) => {
  await page.reload();                                   // back to the welcome screen, no New Image
  await expect(page.locator('#landing-splash')).toBeVisible();
  await H.preset(page, 'star');
  await expect(H.shapes(page)).toHaveCount(1);
  await expect(page.locator('#autosave-label')).toBeVisible();
  await expect(page.locator('#autosave-label')).toHaveText('Saved');
  await page.locator('#btn-open-saved-top').click();
  await expect(page.locator('#saved-grid .saved-card')).toHaveCount(1);
});

test('dropping a file keeps an edit still open in a properties field of the drawing being left', async ({ page }) => {
  await drawAndWaitForSave(page);
  await page.locator('#prop-stroke-dash').click();
  await page.keyboard.type('7 3');                       // not confirmed: focus stays in the field
  // A drop does not move the focus. (A file drop cannot be made with real gestures, so the
  // drop event is dispatched with a real File in it.)
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500"><circle id="dropped" cx="250" cy="250" r="80" fill="#00ff00"/></svg>'], 'dropped.svg', { type: 'image/svg+xml' }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await expect(page.locator('#svg-sandbox svg #dropped')).toHaveCount(1);
  await page.waitForTimeout(1200);
  await page.locator('#btn-open-saved-top').click();
  await expect(page.locator('#saved-grid .saved-card')).toHaveCount(2);
  await page.locator('#saved-grid .saved-card').nth(1).click();          // the drawing that was left
  await expect(H.shapesOf(page, 'rect')).toHaveCount(1);
  await expect(H.shapesOf(page, 'rect').first()).toHaveAttribute('stroke-dasharray', '7 3');
});

test('leaving the page asks when the save failed', async ({ page }) => {
  const prompts = countLeavePrompts(page);
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    };
  });
  await H.drawRect(page, 180, 180, 280, 260);
  await expect(page.locator('#autosave-indicator')).toContainText(/not saved/i, { timeout: 5000 });
  await page.reload();
  await expect(page.locator('#btn-new-image')).toBeVisible();
  expect(prompts).toHaveLength(1);
});

test('leaving the page asks after the open drawing is deleted from Saved Images', async ({ page }) => {
  const prompts = countLeavePrompts(page);
  await drawAndWaitForSave(page);
  await page.locator('#btn-open-saved-top').click();
  const card = page.locator('#saved-grid .saved-card');
  await expect(card).toHaveCount(1);
  await card.hover();
  await card.locator('button[title="Delete this save"]').click();
  await expect(card).toHaveCount(0);
  await page.locator('#saved-panel-close').click();
  await expect(H.shapesOf(page, 'rect')).toHaveCount(1);   // still on the canvas, no longer saved
  await page.reload();
  await expect(page.locator('#btn-new-image')).toBeVisible();
  expect(prompts).toHaveLength(1);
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
