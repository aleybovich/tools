// @ts-check
const { test, expect } = require('./helpers/fixtures');
const H = require('./helpers/editor');

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

test('undo/redo are disabled on a fresh canvas', async ({ page }) => {
  await expect(page.locator('#action-undo')).toBeDisabled();
  await expect(page.locator('#action-redo')).toBeDisabled();
});

test('undo removes the last drawn shape; redo restores it', async ({ page }) => {
  await H.drawRect(page, 180, 180, 280, 260);
  await expect(H.shapes(page)).toHaveCount(1);
  await expect(page.locator('#action-undo')).toBeEnabled();

  await page.locator('#action-undo').click();
  await expect(H.shapes(page)).toHaveCount(0);
  await expect(page.locator('#action-redo')).toBeEnabled();

  await page.locator('#action-redo').click();
  await expect(H.shapes(page)).toHaveCount(1);
});

test('keyboard undo (Ctrl/Cmd+Z) reverts an edit', async ({ page }) => {
  await H.drawCircle(page, 250, 250, 250, 320);
  await expect(H.shapes(page)).toHaveCount(1);
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(`${mod}+KeyZ`);
  await expect(H.shapes(page)).toHaveCount(0);
});

test('undo does not leave a stale selection mark on a previously selected shape', async ({ page }) => {
  await H.drawRect(page, 50, 50, 150, 150);       // A (auto-selected)
  await H.drawRect(page, 300, 300, 400, 400);     // B
  await H.clickShapeAt(page, 100, 100);           // select A
  await page.locator('#prop-color-hex').fill('#00FF00');
  await page.locator('#prop-color-hex').press('Enter');
  await expect(H.shapesOf(page, 'rect').first()).toHaveAttribute('fill', '#00FF00');
  await H.clickShapeAt(page, 350, 350);           // select B
  await page.locator('#action-undo').click();     // undo A's recolour while B is selected
  await expect(H.shapesOf(page, 'rect').first()).toHaveAttribute('fill', '#3b82f6');
  await expect(page.locator('#svg-sandbox .canvas-selected')).toHaveCount(1);
  await expect(H.shapesOf(page, 'rect').nth(1)).toHaveClass(/canvas-selected/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#svg-sandbox .canvas-selected')).toHaveCount(0);
});

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

test('dragging the "Fill all" colour picker makes one undo step', async ({ page }) => {
  await H.drawRect(page, 120, 120, 200, 200);
  await H.drawRect(page, 260, 120, 340, 200);
  await page.keyboard.press('Escape');
  await H.marquee(page, 90, 90, 380, 240);
  await expect(page.locator('#multi-props')).toBeVisible();
  // A native colour picker fires a stream of `input` events while the user drags inside
  // it, then one `change` when it closes. The popup itself can't be driven, so replay that.
  await page.locator('#multi-fill').evaluate((input) => {
    for (let k = 0; k < 30; k++) {
      input.value = '#00' + (16 + k).toString(16) + '00';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(H.shapesOf(page, 'rect').first()).toHaveAttribute('fill', '#002d00');
  await page.locator('#action-undo').click();
  await expect(H.shapesOf(page, 'rect').first()).toHaveAttribute('fill', '#3b82f6');
  await expect(H.shapesOf(page, 'rect').nth(1)).toHaveAttribute('fill', '#3b82f6');
});

test('undo pressed in the middle of a drag is ignored', async ({ page }) => {
  await H.drawRect(page, 50, 50, 150, 150);       // A
  await H.drawRect(page, 300, 300, 400, 400);     // B
  await page.keyboard.press('Escape');
  const a = H.shapesOf(page, 'rect').first(), b = H.shapesOf(page, 'rect').nth(1);
  const from = await H.userToClient(page, 350, 350);
  const to = await H.userToClient(page, 400, 350);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, from.y, { steps: 3 });
  await page.keyboard.press(`${MOD}+KeyZ`);       // must not undo "draw B" under the drag
  await page.mouse.move(to.x, to.y, { steps: 3 });
  await page.mouse.up();
  await expect(H.shapes(page)).toHaveCount(2);
  // Pointer positions are whole screen pixels, so allow a pixel of slack in user units.
  const moved = await H.translateOf(b);
  expect(Math.abs(moved.x - 50)).toBeLessThan(1);
  expect(moved.y).toBe(0);
  // History is intact: one undo reverts the move, the next removes B, the next removes A.
  await page.locator('#action-undo').click();
  await expect(b).not.toHaveAttribute('transform', /.*/);
  await page.locator('#action-undo').click();
  await expect(H.shapes(page)).toHaveCount(1);
  await expect(a).toHaveAttribute('x', '50');
});

test('Ctrl/Cmd+Z while typing in a text field does not undo the drawing', async ({ page }) => {
  await H.drawRect(page, 180, 180, 280, 260);
  await page.locator('#tab-btn-code').click();
  await page.locator('#live-code-inspector').click();
  await page.keyboard.type('XYZ');
  await page.keyboard.press(`${MOD}+KeyZ`);
  await expect(H.shapes(page)).toHaveCount(1);    // the rectangle was not undone
  await expect(page.locator('#action-redo')).toBeDisabled();
});

test('Escape closes the export dialog even when one of its fields has focus', async ({ page }) => {
  await H.drawRect(page, 180, 180, 280, 260);
  await page.locator('#btn-export').click();
  await page.locator('.export-fmt-btn[data-fmt="png"]').click();
  await page.locator('.export-scale-btn[data-scale="custom"]').click();
  await page.locator('#export-custom-percent').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#export-modal')).toBeHidden();
  await expect(H.shapes(page)).toHaveCount(1);
});

test('Delete with a dialog open does not delete the shape behind it', async ({ page }) => {
  await H.drawRect(page, 180, 180, 280, 260);     // stays selected
  await page.locator('#btn-export').click();
  await expect(page.locator('#export-modal')).toBeVisible();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await expect(H.shapes(page)).toHaveCount(1);
  await page.keyboard.press(`${MOD}+KeyZ`);       // canvas undo is also off while a dialog is up
  await expect(H.shapes(page)).toHaveCount(1);
  await expect(page.locator('#export-modal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#export-modal')).toBeHidden();
  await expect(H.shapes(page)).toHaveCount(1);
});

test('undo and redo across mixed edits bring back the exact drawing each time', async ({ page }) => {
  // Nested groups, text with entities, a comment and a gradient: everything a snapshot must carry.
  await H.importSvg(page, H.svgDoc(
    `<title>Mixed &amp; matched</title>
     <!-- a comment that must survive -->
     <defs><linearGradient id="grad"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient></defs>
     <rect id="box" x="60" y="60" width="80" height="80" fill="url(#grad)"/>
     <g id="outer" opacity="0.9"><g id="inner"><circle id="dot" cx="300" cy="120" r="40" fill="#22c55e"/></g>
       <text id="label" x="250" y="300" font-size="20">a &amp; b &lt;c&gt;</text></g>
     <path id="tri" d="M 100 300 L 200 300 L 150 400 Z" fill="#f59e0b"/>`));
  await H.selectMode(page);
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const undo = () => page.locator('#action-undo').click();
  const redo = () => page.locator('#action-redo').click();
  const snap = async () => { const t = await H.exportSvgText(page); await page.keyboard.press('Escape'); return t; };

  const e0 = await snap();
  expect(e0).toContain('a &amp; b &lt;c&gt;');
  expect(e0).toContain('a comment that must survive');

  // 1: drag the rect (one shape's attributes change)
  const from = await H.userToClient(page, 100, 100), to = await H.userToClient(page, 100, 200);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
  const e1 = await snap();
  expect(e1).not.toBe(e0);

  // 2: delete the circle inside the nested group (the structure changes)
  await H.clickAt(page, 300, 120);
  await page.keyboard.press('Delete');
  await expect(page.locator('#dot')).toHaveCount(0);
  const e2 = await snap();

  // 3: nudge the triangle
  await H.clickAt(page, 150, 330);
  await page.keyboard.press('Shift+ArrowRight');
  const e3 = await snap();
  expect(new Set([e0, e1, e2, e3]).size).toBe(4);

  await undo(); expect(await snap()).toBe(e2);
  await undo(); expect(await snap()).toBe(e1);
  await expect(page.locator('#dot')).toHaveCount(1);
  await undo(); expect(await snap()).toBe(e0);
  await expect(page.locator('#action-undo')).toBeDisabled();
  await redo(); await redo(); await redo();
  expect(await snap()).toBe(e3);
  await expect(page.locator('#action-redo')).toBeDisabled();

  // Step back once, make a different edit, and step back again: still exactly state 2.
  await undo();
  await H.clickAt(page, 150, 330);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('#action-redo')).toBeDisabled();
  await page.keyboard.press(`${mod}+z`);
  await page.keyboard.press(`${mod}+z`);
  expect(await snap()).toBe(e2);
  await undo(); await undo();
  expect(await snap()).toBe(e0);
});

test('undo and redo of a group move keep the group selected', async ({ page }) => {
  const a = await H.drawRect(page, 100, 100, 160, 160);
  const b = await H.drawRect(page, 220, 100, 280, 160);
  await H.marquee(page, 60, 60, 320, 200);
  const selected = page.locator('#svg-sandbox .canvas-selected');
  const outlines = page.locator('#handles-overlay .selection-outline');
  await expect(selected).toHaveCount(2);
  await expect(page.locator('#multi-props')).toBeVisible();

  // Drag the group by one of its shapes.
  const from = await H.userToClient(page, 130, 130), to = await H.userToClient(page, 190, 250);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
  await expect(a).toHaveAttribute('transform', /translate\(/);
  await expect(b).toHaveAttribute('transform', /translate\(/);

  await page.keyboard.press(`${MOD}+KeyZ`);
  await expect(a).not.toHaveAttribute('transform', /translate\(/);
  await expect(b).not.toHaveAttribute('transform', /translate\(/);
  // Both shapes are still the selection: marked, outlined, and the group panel is showing.
  await expect(selected).toHaveCount(2);
  await expect(outlines).toHaveCount(2);
  await expect(page.locator('#multi-props')).toBeVisible();
  await expect(page.locator('#multi-count')).toHaveText('2 layers selected');

  await page.keyboard.press(`${MOD}+Shift+KeyZ`);
  await expect(a).toHaveAttribute('transform', /translate\(/);
  await expect(selected).toHaveCount(2);
  await expect(outlines).toHaveCount(2);
  await expect(page.locator('#multi-props')).toBeVisible();

  // The restored selection is live: an arrow key moves both shapes.
  const before = await b.getAttribute('transform');
  await page.keyboard.press('Shift+ArrowRight');
  await expect(b).not.toHaveAttribute('transform', before);
});

test('undoing the creation of a selected shape keeps the rest of the group selected', async ({ page }) => {
  await H.drawRect(page, 100, 100, 160, 160);
  await H.drawRect(page, 220, 100, 280, 160);
  await H.drawRect(page, 340, 100, 400, 160);      // the third rect is the last undo step
  await H.marquee(page, 60, 60, 440, 200);
  await expect(page.locator('#svg-sandbox .canvas-selected')).toHaveCount(3);
  await page.keyboard.press(`${MOD}+KeyZ`);
  await expect(H.shapesOf(page, 'rect')).toHaveCount(2);
  await expect(page.locator('#svg-sandbox .canvas-selected')).toHaveCount(2);
  await expect(page.locator('#handles-overlay .selection-outline')).toHaveCount(2);
  await expect(page.locator('#multi-count')).toHaveText('2 layers selected');
});
