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
