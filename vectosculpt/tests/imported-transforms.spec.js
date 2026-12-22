// @ts-check
// Shapes that arrive with a transform of their own, or inside a transformed group, and the
// pivot of rotated shapes. What matters is what is on screen, so most checks compare
// on-screen boxes (Playwright's boundingBox) before and after a gesture.
const { test, expect } = require('./helpers/fixtures');
const H = require('./helpers/editor');

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

async function box(locator) {
  const b = await locator.boundingBox();
  if (!b) throw new Error('not visible');
  return { x: b.x, y: b.y, w: b.width, h: b.height, cx: b.x + b.width / 2, cy: b.y + b.height / 2 };
}
/** Screen pixels per artboard unit. */
async function pxPerUnit(page) {
  const a = await H.userToClient(page, 0, 0), b = await H.userToClient(page, 400, 0);
  return (b.x - a.x) / 400;
}
/** Press at a screen point, drag by (dx,dy) pixels, release. */
async function dragBy(page, from, dx, dy) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 4 });
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 4 });
  await page.mouse.up();
}
function expectMoved(after, before, dx, dy, tol = 1.5) {
  expect(Math.abs(after.x - before.x - dx)).toBeLessThan(tol);
  expect(Math.abs(after.y - before.y - dy)).toBeLessThan(tol);
  expect(Math.abs(after.w - before.w)).toBeLessThan(tol);     // same size and shape: only moved
  expect(Math.abs(after.h - before.h)).toBeLessThan(tol);
}
async function setRotation(page, deg) {
  const slider = page.locator('#prop-rotate');
  await slider.fill(String(deg));
  await slider.dispatchEvent('input');
  await slider.dispatchEvent('change');
}

// ---------------------------------------------------------------------------
// A shape's own imported transform
// ---------------------------------------------------------------------------

const IMPORTED = [
  ['a matrix', 'matrix(2 0 0 .5 50 100)', 'matrix(2 0 0 .5 50 100)'],
  ['a skew', 'skewX(20)', 'skewX(20)'],
  ['a non-uniform scale after a translate', 'translate(40 40) scale(2 1)', 'scale(2 1)'],
  ['a rotation about a far point', 'rotate(30 400 400)', 'rotate(30'],
  ['several steps', 'scale(1.5) rotate(10) translate(5 5) skewY(5)', 'scale(1.5) rotate(10) translate(5 5) skewY(5)'],
];
for (const [name, transform, kept] of IMPORTED) {
  test(`dragging and nudging a shape with ${name} only moves it`, async ({ page }) => {
    await H.importSvg(page, H.svgDoc(`<rect id="r" x="60" y="80" width="70" height="90" fill="#22c55e" transform="${transform}"/>`));
    await H.selectMode(page);
    const rect = page.locator('#r');
    const k = await pxPerUnit(page);
    const b0 = await box(rect);

    await dragBy(page, { x: b0.cx, y: b0.cy }, 40, 30);
    const b1 = await box(rect);
    expectMoved(b1, b0, 40, 30);
    expect(await rect.getAttribute('transform')).toContain(kept);      // what the file said is still there

    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Shift+ArrowDown');
    const b2 = await box(rect);
    expectMoved(b2, b1, k, 10 * k);
    expect(await rect.getAttribute('transform')).toContain(kept);

    // The selection outline sits on the shape.
    const o = await box(page.locator('#handles-overlay .selection-outline'));
    expect(Math.abs(o.cx - b2.cx)).toBeLessThan(2);
    expect(Math.abs(o.cy - b2.cy)).toBeLessThan(2);

    // Undo takes every step back to exactly what was imported.
    for (let i = 0; i < 3; i++) await page.keyboard.press(`${mod}+z`);
    await expect(rect).toHaveAttribute('transform', transform);
    expectMoved(await box(rect), b0, 0, 0);
  });
}

test('rotating a shape that has its own transform turns it about its centre and keeps the transform', async ({ page }) => {
  await H.importSvg(page, H.svgDoc(`<rect id="r" x="60" y="80" width="80" height="80" fill="#22c55e" transform="matrix(1.5 0 0 1.5 50 20)"/>`));
  await H.selectMode(page);
  const rect = page.locator('#r');
  const b0 = await box(rect);
  await page.mouse.click(b0.cx, b0.cy);
  await setRotation(page, 90);
  // A square turned a quarter about its centre covers the same box.
  expectMoved(await box(rect), b0, 0, 0);
  const t = await rect.getAttribute('transform');
  expect(t).toContain('rotate(90)');
  expect(t).toContain('matrix(1.5 0 0 1.5 50 20)');
  await setRotation(page, 45);
  const b45 = await box(rect);
  expect(Math.abs(b45.cx - b0.cx)).toBeLessThan(1.5);
  expect(Math.abs(b45.cy - b0.cy)).toBeLessThan(1.5);
  expect(b45.w).toBeGreaterThan(b0.w * 1.3);       // now a diamond
});

test('a duplicate of a transformed shape looks the same, offset', async ({ page }) => {
  await H.importSvg(page, H.svgDoc(
    `<rect id="r" x="60" y="80" width="70" height="90" fill="#22c55e" transform="matrix(2 0 0 .5 50 100)"/>
     <g id="grp" transform="translate(260 240) scale(2)"><circle id="c" cx="40" cy="40" r="25" fill="#38bdf8"/></g>`));
  await H.selectMode(page);
  const k = await pxPerUnit(page);
  const duplicate = async (locator) => {
    const b = await box(locator);
    await page.mouse.click(b.cx, b.cy, { button: 'right' });
    await page.locator('#ctx-duplicate-element').click();
    return b;
  };
  const r0 = await duplicate(page.locator('#r'));
  await expect(H.shapesOf(page, 'rect')).toHaveCount(2);
  expectMoved(await box(H.shapesOf(page, 'rect').last()), r0, 15 * k, 15 * k);

  // Inside a group: the copy stays in the group and is offset by the same distance on screen.
  const c0 = await duplicate(page.locator('#c'));
  await expect(page.locator('#grp > circle')).toHaveCount(2);
  expectMoved(await box(page.locator('#grp > circle').last()), c0, 15 * k, 15 * k);
});

// ---------------------------------------------------------------------------
// Files written by earlier versions of the editor
// ---------------------------------------------------------------------------

test('a drawing saved by an earlier version keeps its rotation and scale when edited', async ({ page }) => {
  // Exactly what v2.2.x wrote for a moved, rotated and scaled shape.
  const old = 'translate(30 40) translate(150 150) rotate(30) scale(1.5) translate(-150 -150)';
  await H.importSvg(page, H.svgDoc(`<rect id="r" x="100" y="100" width="100" height="100" fill="#f59e0b" transform="${old}"/>`));
  await H.selectMode(page);
  const rect = page.locator('#r');
  const b0 = await box(rect);
  const k = await pxPerUnit(page);
  await page.mouse.click(b0.cx, b0.cy);
  await expect(page.locator('#prop-rotate')).toHaveValue('30');      // read back, not lost
  await page.keyboard.press('ArrowRight');
  await expect(rect).toHaveAttribute('transform', 'translate(31 40) translate(150 150) rotate(30) scale(1.5) translate(-150 -150)');
  expectMoved(await box(rect), b0, k, 0);
  await setRotation(page, 60);
  await expect(rect).toHaveAttribute('transform', 'translate(31 40) translate(150 150) rotate(60) scale(1.5) translate(-150 -150)');
});

// ---------------------------------------------------------------------------
// The pivot of a rotated shape
// ---------------------------------------------------------------------------

test('moving a rotated shape after editing its nodes does not make it jump', async ({ page }) => {
  await H.drawPath(page, [[200, 200], [300, 200], [300, 300], [200, 300]], { close: true });
  const shape = H.shapesOf(page, 'path').first();
  await H.clickShapeAt(page, 250, 250);
  await setRotation(page, 45);
  // Pull one node well outward: the shape's box, and so its centre, changes.
  await H.nodeMode(page);
  const h = await box(H.anchorHandle(page, 1));
  await dragBy(page, { x: h.cx, y: h.cy }, 90, -60);
  const k = await pxPerUnit(page);
  const b0 = await box(shape);

  await page.keyboard.press('ArrowRight');
  expectMoved(await box(shape), b0, k, 0);          // one unit to the right, nothing else
  await page.keyboard.press('Shift+ArrowDown');
  expectMoved(await box(shape), b0, k, 10 * k);

  // Dragging it is just as steady.
  await H.selectMode(page);
  const b1 = await box(shape);
  const grab = await H.userToClient(page, 250, 250);
  await dragBy(page, grab, 30, 20);
  expectMoved(await box(shape), b1, 30, 20);

  // Turning it a little more turns it where it is: no leap to a new pivot.
  const b2 = await box(shape);
  await setRotation(page, 47);
  const b3 = await box(shape);
  expect(Math.abs(b3.cx - b2.cx)).toBeLessThan(6);
  expect(Math.abs(b3.cy - b2.cy)).toBeLessThan(6);
});

// ---------------------------------------------------------------------------
// Shapes inside a transformed group
// ---------------------------------------------------------------------------

test('a shape inside a scaled group is outlined, handled and moved where it is drawn', async ({ page }) => {
  await H.importSvg(page, H.svgDoc(
    `<g transform="translate(150 100) scale(2)"><rect id="r" x="10" y="10" width="60" height="40" fill="#38bdf8"/></g>
     <rect id="plain" x="20" y="400" width="60" height="40" fill="#64748b"/>`));
  await H.selectMode(page);
  const rect = page.locator('#r');
  const b0 = await box(rect);
  await page.mouse.click(b0.cx, b0.cy);
  await expect(page.locator('#prop-id')).toHaveText('r');

  // Outline on the shape.
  const o = await box(page.locator('#handles-overlay .selection-outline'));
  expect(Math.abs(o.cx - b0.cx)).toBeLessThan(2);
  expect(Math.abs(o.cy - b0.cy)).toBeLessThan(2);
  expect(Math.abs(o.w - b0.w)).toBeLessThan(6);     // (the outline's own stroke adds a little)

  // Corner handles on the corners, at their normal size.
  const tl = await box(H.anchorHandle(page, 0)), br = await box(H.anchorHandle(page, 1));
  expect(Math.abs(tl.cx - b0.x)).toBeLessThan(2);
  expect(Math.abs(tl.cy - b0.y)).toBeLessThan(2);
  expect(Math.abs(br.cx - (b0.x + b0.w))).toBeLessThan(2);
  expect(Math.abs(br.cy - (b0.y + b0.h))).toBeLessThan(2);
  const plain = await box(page.locator('#plain'));
  await page.mouse.click(plain.cx, plain.cy);
  const usual = await box(H.anchorHandle(page, 0));
  expect(Math.abs(tl.w - usual.w)).toBeLessThan(1.5);

  // A 40 px drag moves it 40 px (it used to move 80).
  await dragBy(page, { x: b0.cx, y: b0.cy }, 40, 24);
  const b1 = await box(rect);
  expectMoved(b1, b0, 40, 24);
  // An arrow key moves it one artboard unit.
  const k = await pxPerUnit(page);
  await page.keyboard.press('Shift+ArrowLeft');
  const b2 = await box(rect);
  expectMoved(b2, b1, -10 * k, 0);

  // Resizing by the corner handle follows the pointer.
  const corner = await box(H.anchorHandle(page, 1));
  await dragBy(page, { x: corner.cx, y: corner.cy }, 30, 20);
  const b3 = await box(rect);
  expect(Math.abs(b3.w - b2.w - 30)).toBeLessThan(3);
  expect(Math.abs(b3.h - b2.h - 20)).toBeLessThan(3);
  expect(Math.abs(b3.x - b2.x)).toBeLessThan(1.5);

  // Zooming keeps its handles the usual size, and on its corners.
  const vp = await page.locator('#viewport-area').boundingBox();
  await page.mouse.move(vp.x + vp.width / 2, vp.y + vp.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -400);
  await page.keyboard.up('Control');
  const b4 = await box(rect), tl2 = await box(H.anchorHandle(page, 0));
  expect(b4.w).toBeGreaterThan(b3.w * 1.3);         // really zoomed
  expect(Math.abs(tl2.w - usual.w)).toBeLessThan(1.5);
  expect(Math.abs(tl2.cx - b4.x)).toBeLessThan(2);
  expect(Math.abs(tl2.cy - b4.y)).toBeLessThan(2);
});

test('a shape inside a rotated group moves the way it is dragged', async ({ page }) => {
  await H.importSvg(page, H.svgDoc(
    `<g transform="rotate(90 250 250)"><g transform="scale(0.5)"><rect id="r" x="300" y="300" width="160" height="80" fill="#a78bfa"/></g></g>`));
  await H.selectMode(page);
  const rect = page.locator('#r');
  const b0 = await box(rect);
  await dragBy(page, { x: b0.cx, y: b0.cy }, 50, 0);          // to the right on screen
  const b1 = await box(rect);
  expectMoved(b1, b0, 50, 0);
  const k = await pxPerUnit(page);
  await page.keyboard.press('Shift+ArrowUp');
  expectMoved(await box(rect), b1, 0, -10 * k);
  // Node handles of a path in there sit on its nodes too.
  const o = await box(page.locator('#handles-overlay .selection-outline'));
  const b2 = await box(rect);
  expect(Math.abs(o.cx - b2.cx)).toBeLessThan(2);
  expect(Math.abs(o.cy - b2.cy)).toBeLessThan(2);
});

test('a multi-selection across groups moves together', async ({ page }) => {
  await H.importSvg(page, H.svgDoc(
    `<g transform="translate(100 50) scale(2)"><rect id="inner" x="10" y="10" width="40" height="30" fill="#38bdf8"/></g>
     <rect id="outer" x="300" y="300" width="80" height="60" fill="#f59e0b" transform="skewX(10)"/>`));
  await H.selectMode(page);
  const inner = page.locator('#inner'), outer = page.locator('#outer');
  const i0 = await box(inner), o0 = await box(outer);
  await page.mouse.click(i0.cx, i0.cy);
  await page.keyboard.down('Shift');
  await page.mouse.click(o0.cx, o0.cy);
  await page.keyboard.up('Shift');
  await expect(page.locator('#multi-props')).toBeVisible();
  // Each outline is on its shape.
  const outlines = page.locator('#handles-overlay .selection-outline');
  await expect(outlines).toHaveCount(2);
  const oi = await box(outlines.first());
  expect(Math.abs(oi.cx - i0.cx)).toBeLessThan(2);
  expect(Math.abs(oi.cy - i0.cy)).toBeLessThan(2);

  await dragBy(page, { x: o0.cx, y: o0.cy }, 36, -28);
  expectMoved(await box(inner), i0, 36, -28);
  expectMoved(await box(outer), o0, 36, -28);
  const k = await pxPerUnit(page);
  await page.keyboard.press('Shift+ArrowRight');
  expectMoved(await box(inner), i0, 36 + 10 * k, -28);
  expectMoved(await box(outer), o0, 36 + 10 * k, -28);
});

test('welding two paths inside a transformed group leaves the result where they were', async ({ page }) => {
  await H.importSvg(page, H.svgDoc(
    `<g transform="translate(100 60) scale(2)">
       <path id="a" d="M 20 40 L 70 40" fill="none" stroke="#000000" stroke-width="3"/>
       <path id="b" d="M 70 90 L 120 90" fill="none" stroke="#ff0000" stroke-width="3"/>
     </g>`));
  await H.selectMode(page);
  const a0 = await box(page.locator('#a')), b0 = await box(page.locator('#b'));
  await page.mouse.click(b0.cx, b0.cy);
  await expect(page.locator('#prop-id')).toHaveText('b');
  await H.nodeMode(page);
  // Drag b's start node onto a's end node.
  const start = await box(H.anchorHandle(page, 0));
  await dragBy(page, { x: start.cx, y: start.cy }, (a0.x + a0.w) - start.cx - 1.5, (a0.cy) - start.cy);
  const paths = page.locator('#svg-sandbox svg path');
  await expect(paths).toHaveCount(1);
  await expect(page.locator('#svg-sandbox svg > g > path')).toHaveCount(1);   // still in its group
  // The same three points, in the group's own coordinates (either direction).
  const nums = (await paths.first().getAttribute('d')).match(/-?[\d.]+/g).map(Number);
  const want = nums[0] > 50 ? [120, 90, 70, 40, 20, 40] : [20, 40, 70, 40, 120, 90];
  expect(nums.length).toBe(6);
  nums.forEach((n, i) => expect(Math.abs(n - want[i])).toBeLessThan(0.6));
  await expect(paths.first()).not.toHaveAttribute('transform', /.*/);
});

// ---------------------------------------------------------------------------
// The Rotate slider and a rotation the shape came with
// ---------------------------------------------------------------------------

const TURNED = [
  ['rotate(30 400 400)', 30],
  ['matrix(0 1 -1 0 300 20)', 90],             // a quarter turn written as a matrix
  ['translate(20 30) rotate(-45)', 315],
  ['scale(-1 -1) translate(-300 -300)', 180],  // flipped both ways = half a turn
  ['translate(40 40) scale(2 1)', 0],          // no turn in it at all
  ['rotate(22.5)', 23],                        // shown to the nearest whole degree
  ['matrix(1 0.0002 -0.0002 1 0 0)', 0],       // rounding noise in a matrix is not a turn
];
for (const [transform, shown] of TURNED) {
  test(`the Rotate slider shows the turn of a shape imported with ${transform}`, async ({ page }) => {
    await H.importSvg(page, H.svgDoc(`<rect id="r" x="60" y="80" width="70" height="90" fill="#22c55e" transform="${transform}"/>`));
    await H.selectMode(page);
    const b = await box(page.locator('#r'));
    await page.mouse.click(b.cx, b.cy);
    await expect(page.locator('#prop-rotate')).toHaveValue(String(shown));
    await expect(page.locator('#rotate-val')).toHaveText(`${shown}°`);
  });
}

test('the Rotate slider turns an imported, already rotated shape to the angle it shows', async ({ page }) => {
  // 30° about the bar's own centre (260,240), written as a matrix so it is kept as it came.
  const CAME_WITH = 'matrix(0.8660254 0.5 -0.5 0.8660254 154.8334 -97.8461)';
  await H.importSvg(page, H.svgDoc(`<rect id="r" x="200" y="220" width="120" height="40" fill="#22c55e" transform="${CAME_WITH}"/>`));
  await H.selectMode(page);
  const rect = page.locator('#r');
  const b0 = await box(rect);
  await page.mouse.click(b0.cx, b0.cy);
  await expect(page.locator('#prop-rotate')).toHaveValue('30');

  // 90° on the slider = upright on screen: the 120×40 bar now stands 40 wide and 120 tall.
  await setRotation(page, 90);
  await expect(page.locator('#rotate-val')).toHaveText('90°');
  const k = await pxPerUnit(page);
  const b1 = await box(rect);
  expect(Math.abs(b1.w - 40 * k)).toBeLessThan(1.5);
  expect(Math.abs(b1.h - 120 * k)).toBeLessThan(1.5);
  expect(Math.abs(b1.cx - b0.cx)).toBeLessThan(1.5);       // turned in place
  expect(Math.abs(b1.cy - b0.cy)).toBeLessThan(1.5);
  expect((await rect.getAttribute('transform')).endsWith(CAME_WITH)).toBe(true);   // what it came with is kept

  // Back to 0° = lying flat, even though it arrived turned by 30°.
  await setRotation(page, 0);
  const b2 = await box(rect);
  expect(Math.abs(b2.w - 120 * k)).toBeLessThan(1.5);
  expect(Math.abs(b2.h - 40 * k)).toBeLessThan(1.5);

  // The slider reads the same after the shape is selected again.
  await setRotation(page, 120);
  await page.keyboard.press('Escape');
  const b3 = await box(rect);
  await page.mouse.click(b3.cx, b3.cy);
  await expect(page.locator('#prop-rotate')).toHaveValue('120');
  await expect(page.locator('#rotate-val')).toHaveText('120°');
});

test('stepping the Rotate slider away and back returns an imported shape to exactly how it came', async ({ page }) => {
  await H.importSvg(page, H.svgDoc('<rect id="r" x="200" y="120" width="120" height="40" fill="#22c55e" transform="rotate(22.5)"/>'));
  await H.selectMode(page);
  const rect = page.locator('#r');
  const b0 = await box(rect);
  await page.mouse.click(b0.cx, b0.cy);
  await expect(page.locator('#prop-rotate')).toHaveValue('23');
  await setRotation(page, 24);                    // one step: exactly one degree
  await expect(rect).toHaveAttribute('transform', /rotate\(1\).*rotate\(22\.5\)$/);
  await setRotation(page, 23);
  await expect(rect).toHaveAttribute('transform', 'rotate(22.5)');
  const b1 = await box(rect);
  expect(Math.abs(b1.cx - b0.cx)).toBeLessThan(0.5);
  expect(Math.abs(b1.cy - b0.cy)).toBeLessThan(0.5);
});
