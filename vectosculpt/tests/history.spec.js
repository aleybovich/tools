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
