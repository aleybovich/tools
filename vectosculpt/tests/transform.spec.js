// @ts-check
const { test, expect } = require('./helpers/fixtures');
const H = require('./helpers/editor');

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

test('resizing a rectangle by its corner handle changes its size', async ({ page }) => {
  const rect = await H.drawRect(page, 150, 150, 300, 250); // w=150 h=100
  // Selected after draw → the bottom-right corner handle (r-br) is at (300,250).
  await H.dragHandleTo(page, H.anchorHandle(page, 1), 360, 320);
  await expect(rect).toHaveAttribute('width', '210');
  await expect(rect).toHaveAttribute('height', '170');
});

test('resizing a circle by its radius handle changes r', async ({ page }) => {
  const circle = await H.drawCircle(page, 250, 250, 250, 320); // r=70, radius handle at (250,320)
  await H.dragHandleTo(page, H.anchorHandle(page, 1), 250, 350); // extend to r=100
  await expect(circle).toHaveAttribute('r', '100');
});

test('rotating via the rotate slider adds a rotate transform', async ({ page }) => {
  const rect = await H.drawRect(page, 200, 200, 300, 280);
  const slider = page.locator('#prop-rotate');
  await slider.fill('45');
  await slider.dispatchEvent('input');
  await slider.dispatchEvent('change');
  await expect(rect).toHaveAttribute('transform', /rotate\(\s*45/);
});

test('arrow key nudges the selected element', async ({ page }) => {
  const rect = await H.drawRect(page, 200, 200, 260, 260);
  // Shift+Arrow nudges by 10 units via a translate transform.
  await page.keyboard.press('Shift+ArrowRight');
  await expect(rect).toHaveAttribute('transform', /translate\(\s*10/);
  await page.keyboard.press('Shift+ArrowDown');
  await expect(rect).toHaveAttribute('transform', /translate\(\s*10[ ,]+10/);
});
