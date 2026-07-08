// @ts-check
const { test, expect } = require('./helpers/fixtures');
const H = require('./helpers/editor');

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

test('rectangle: two clicks create a sized <rect>, auto-selected', async ({ page }) => {
  const rect = await H.drawRect(page, 150, 150, 300, 250);
  await expect(rect).toHaveAttribute('x', '150');
  await expect(rect).toHaveAttribute('y', '150');
  await expect(rect).toHaveAttribute('width', '150');
  await expect(rect).toHaveAttribute('height', '100');
  // Commit returns to select mode and selects the new shape.
  await expect(rect).toHaveClass(/canvas-selected/);
  await expect(page.locator('#properties-card')).toBeVisible();
  await expect(page.locator('#tool-select')).toHaveClass(/bg-emerald-500/);
});

test('circle: center then radius point', async ({ page }) => {
  const circle = await H.drawCircle(page, 250, 250, 250, 320); // radius 70
  await expect(circle).toHaveAttribute('cx', '250');
  await expect(circle).toHaveAttribute('cy', '250');
  await expect(circle).toHaveAttribute('r', '70');
});

test('ellipse: center then radii', async ({ page }) => {
  const el = await H.drawEllipse(page, 250, 250, 340, 300); // rx 90, ry 50
  await expect(el).toHaveAttribute('cx', '250');
  await expect(el).toHaveAttribute('cy', '250');
  await expect(el).toHaveAttribute('rx', '90');
  await expect(el).toHaveAttribute('ry', '50');
});

test('line tool: two clicks create a standalone <line>', async ({ page }) => {
  await H.drawLine(page, 150, 150, 350, 300);
  const line = H.shapesOf(page, 'line');
  await expect(line).toHaveCount(1);
  await expect(line.first()).toHaveAttribute('x1', '150');
  await expect(line.first()).toHaveAttribute('y1', '150');
  await expect(line.first()).toHaveAttribute('x2', '350');
  await expect(line.first()).toHaveAttribute('y2', '300');
});

test('path (pen): open polyline finished with Enter', async ({ page }) => {
  await H.drawPath(page, [[150, 150], [250, 120], [330, 220]], { close: false });
  const path = H.shapesOf(page, 'path');
  await expect(path).toHaveCount(1);
  const d = await path.first().getAttribute('d');
  expect(d).toMatch(/^M\s/);
  expect(d).toContain('L');
  expect(d).not.toContain('Z');
  await expect(path.first()).toHaveAttribute('fill', 'none');
});

test('path (pen): closing on the first point yields a filled shape', async ({ page }) => {
  await H.drawPath(page, [[180, 180], [320, 180], [250, 300]], { close: true });
  const path = H.shapesOf(page, 'path').first();
  const d = await path.getAttribute('d');
  expect(d).toContain('Z');
  await expect(path).not.toHaveAttribute('fill', 'none');
});

test('arc tool: chained arc committed as a path with A commands', async ({ page }) => {
  await H.drawArc(page, [[150, 250], [250, 180], [350, 250]], { close: false });
  const path = H.shapesOf(page, 'path').first();
  const d = await path.getAttribute('d');
  expect(d).toContain('A');
});

test('presets: each preset button adds one path', async ({ page }) => {
  expect(await H.shapeCount(page)).toBe(0);
  await H.preset(page, 'star');
  await expect(H.shapes(page)).toHaveCount(1);
  await H.preset(page, 'heart');
  await expect(H.shapes(page)).toHaveCount(2);
});
