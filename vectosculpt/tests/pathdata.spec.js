// @ts-check
// Path data fidelity: what a file says must survive being opened, selected and edited.
const { test, expect } = require('./helpers/fixtures');
const H = require('./helpers/editor');

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

const doc = (inner, vb) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${inner}</svg>`;

/** Bounding box of a shape in its own user units, rounded to 3 decimals. */
const bboxOf = (locator) =>
  locator.evaluate((el) => {
    const b = el.getBBox();
    return [b.x, b.y, b.width, b.height].map((n) => Math.round(n * 1000) / 1000);
  });

/** Click the centre of a shape on screen (works whatever the document's units are). */
async function clickShape(page, locator) {
  const b = await locator.boundingBox();
  await H.selectMode(page);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
}

test('selecting a path leaves its data exactly as it was in the file', async ({ page }) => {
  const D = 'M0.123 0.456L0.789 0.999L0.5 0.111Z';
  await H.importSvg(page, doc(`<path id="p" d="${D}" fill="#ff0000"/>`, '0 0 1 1'));
  const p = page.locator('#svg-sandbox svg #p');
  await clickShape(page, p);
  await expect(p).toHaveClass(/canvas-selected/);
  await expect(p).toHaveAttribute('d', D);
  await H.nodeMode(page);                        // showing its nodes must not rewrite it either
  await expect(page.locator('#handles-overlay [data-kind="anchor"]')).toHaveCount(3);
  await expect(p).toHaveAttribute('d', D);
  await expect(page.locator('#action-undo')).toBeDisabled();
});

test('editing one node keeps the precision of the others on a small-unit drawing', async ({ page }) => {
  await H.importSvg(page, doc('<path id="p" d="M1.234 4.567L7.891 9.123L5.001 1.111Z" fill="#ff0000"/>', '0 0 10 10'));
  const p = page.locator('#svg-sandbox svg #p');
  await clickShape(page, p);
  await H.nodeMode(page);
  // Drag the first node a few screen pixels.
  const h = await H.anchorHandle(page, 0).boundingBox();
  const cx = h.x + h.width / 2, cy = h.y + h.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 3, cy, { steps: 3 });
  await page.mouse.move(cx - 6, cy, { steps: 3 });
  await page.mouse.up();
  const d = await H.getD(p);
  expect(d).not.toMatch(/^M\s*1\.234\b/);        // the dragged node moved…
  expect(d).toContain('7.891 9.123');            // …the others kept all their digits
  expect(d).toContain('5.001 1.111');
  await expect(page.locator('#action-undo')).toBeEnabled();
});

test('compact arc flags (minified SVG) are read correctly and survive an edit', async ({ page }) => {
  // "0 0110 0" is rx-rotation 0, large-arc 0, sweep 1, then x=10 y=0 — flags are single digits
  // and need no separator. This is ordinary SVGO output for a circle.
  await H.importSvg(page, doc('<path id="c" d="M10 10a5 5 0 0110 0a5 5 0 01-10 0z" fill="#ff0000"/>', '0 0 30 30'));
  const c = page.locator('#svg-sandbox svg #c');
  expect(await bboxOf(c)).toEqual([10, 5, 10, 10]);
  await clickShape(page, c);
  await H.nodeMode(page);
  // Two arcs: two nodes (the second arc returns to the start) and one radius handle each.
  await expect(page.locator('#handles-overlay [data-kind="anchor"]')).toHaveCount(2);
  await expect(page.locator('#handles-overlay [data-kind="arc"]')).toHaveCount(2);
  expect(await bboxOf(c)).toEqual([10, 5, 10, 10]);

  // Now really edit it (insert a node on nothing… simplest real edit: nudge a node and back).
  const h = await H.anchorHandle(page, 1).boundingBox();
  const cx = h.x + h.width / 2, cy = h.y + h.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 6, cy, { steps: 3 });
  await page.mouse.move(cx + 12, cy, { steps: 3 });
  await page.mouse.up();
  const d = await H.getD(c);
  expect(d).not.toContain('NaN');
  expect((d.match(/A/g) || []).length).toBe(2);
  // Each arc still carries 7 numbers: rx ry rotation large-arc sweep x y, flags intact.
  for (const arc of d.match(/A[^AZMLC]*/g)) {
    const nums = arc.slice(1).trim().split(/\s+/);
    expect(nums.length).toBe(7);
    expect(nums.slice(0, 3)).toEqual(['5', '5', '0']);
    expect(nums[3]).toBe('0');
    expect(nums[4]).toBe('1');
  }
});

test('other compact number forms still parse', async ({ page }) => {
  // No separators before signs or second decimal points, exponents, implicit linetos, relative moves.
  await H.importSvg(page, doc(
    `<path id="a" d="M1.5.5L+3 4-1-1z" fill="#ff0000"/>
     <path id="b" d="M1e1 2e1l5 5 5-5z" fill="#00ff00"/>
     <path id="c" d="m20 20 4 0 0 4zm6 6 2 0 0 2z" fill="#0000ff"/>`, '0 0 40 40'));
  expect(await bboxOf(page.locator('#svg-sandbox svg #a'))).toEqual([-1, -1, 4, 5]);
  expect(await bboxOf(page.locator('#svg-sandbox svg #b'))).toEqual([10, 20, 10, 5]);
  await clickShape(page, page.locator('#svg-sandbox svg #b'));
  await H.nodeMode(page);
  await expect(page.locator('#handles-overlay [data-kind="anchor"]')).toHaveCount(3);
  await H.selectMode(page);
  await page.locator('#layer-items-container .layer-item').nth(2).click();   // path c: two triangles
  await H.nodeMode(page);
  await expect(page.locator('#handles-overlay [data-kind="anchor"]')).toHaveCount(6);
});
