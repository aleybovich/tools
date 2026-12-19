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
