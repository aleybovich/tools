// @ts-check
const { test, expect } = require('./helpers/fixtures');
const H = require('./helpers/editor');

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

// Double-clicking a segment in node mode selects it and opens the segment panel,
// where its type can be converted between straight line / curve / arc.
async function selectMiddleSegment(page) {
  await H.drawPath(page, [[150, 200], [350, 200]], { close: false }); // one L segment
  await H.nodeMode(page);
  await H.dblclickAt(page, 250, 200); // midpoint of the segment
  await expect(page.locator('#segment-props')).toBeVisible();
}

test('double-clicking a segment opens the segment panel', async ({ page }) => {
  await selectMiddleSegment(page);
  await expect(page.locator('#segment-type')).toBeVisible();
  // A freshly drawn pen segment is a straight line.
  await expect(page.locator('#segment-type')).toHaveValue('L');
});

test('convert a segment to a curve (C)', async ({ page }) => {
  await selectMiddleSegment(page);
  await page.locator('#segment-type').selectOption('C');
  const d = await H.shapesOf(page, 'path').first().getAttribute('d');
  expect(d).toContain('C');
});

test('convert a segment to an arc (A)', async ({ page }) => {
  await selectMiddleSegment(page);
  await page.locator('#segment-type').selectOption('A');
  const d = await H.shapesOf(page, 'path').first().getAttribute('d');
  expect(d).toContain('A');
});

test('convert a curve back to a straight line (L)', async ({ page }) => {
  await selectMiddleSegment(page);
  await page.locator('#segment-type').selectOption('C');
  expect(await H.shapesOf(page, 'path').first().getAttribute('d')).toContain('C');
  await page.locator('#segment-type').selectOption('L');
  const d = await H.shapesOf(page, 'path').first().getAttribute('d');
  expect(d).not.toContain('C');
  expect(d).toContain('L');
});
