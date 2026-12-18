// @ts-check
const { test, expect } = require('./helpers/fixtures');
const H = require('./helpers/editor');

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

// Right-click a shape at an artboard coordinate to open the context menu on it.
async function contextClickAt(page, ux, uy) {
  await H.selectMode(page);
  const p = await H.userToClient(page, ux, uy);
  await page.mouse.click(p.x, p.y, { button: 'right' });
  await expect(page.locator('#context-menu')).toBeVisible();
}

test('Delete key removes the selected element', async ({ page }) => {
  await H.drawRect(page, 180, 180, 280, 260);
  await expect(H.shapes(page)).toHaveCount(1);
  await page.keyboard.press('Delete');
  await expect(H.shapes(page)).toHaveCount(0);
  await expect(page.locator('#selection-placeholder')).toBeVisible();
});

test('context-menu delete removes the element', async ({ page }) => {
  await H.drawRect(page, 180, 180, 280, 260);
  await contextClickAt(page, 230, 220);
  await page.locator('#ctx-delete-element').click();
  await expect(H.shapes(page)).toHaveCount(0);
});

test('duplicate creates an offset copy', async ({ page }) => {
  await H.drawRect(page, 180, 180, 280, 260);
  await contextClickAt(page, 230, 220);
  await page.locator('#ctx-duplicate-element').click();
  await expect(H.shapesOf(page, 'rect')).toHaveCount(2);
  // The clone is nudged by +15,+15 via a transform.
  await expect(H.shapesOf(page, 'rect').last()).toHaveAttribute('transform', /translate\(\s*15[ ,]+15/);
});

test('bring to front / send to back reorders siblings', async ({ page }) => {
  await H.drawRect(page, 150, 150, 260, 260); // rect 1
  await H.drawCircle(page, 250, 250, 250, 330); // circle, drawn last → currently on top
  // Bring the rectangle to the front.
  await contextClickAt(page, 170, 170); // over the rect (its corner region)
  await page.locator('#ctx-bring-front').click();
  // Rect is now the last child (topmost) in the SVG.
  const lastTag = await page.locator('#svg-sandbox svg > *').last().evaluate((el) => el.tagName.toLowerCase());
  expect(lastTag).toBe('rect');

  // Send it back → first child again.
  await contextClickAt(page, 170, 170);
  await page.locator('#ctx-send-back').click();
  const firstTag = await page.locator('#svg-sandbox svg > *').first().evaluate((el) => el.tagName.toLowerCase());
  expect(firstTag).toBe('rect');
});
