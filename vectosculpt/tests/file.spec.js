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
