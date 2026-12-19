// @ts-check
// Large drawings and responsiveness. Timing limits here are deliberately loose: each one
// is several times what the fixed code needs and a small fraction of what the old code took.
const { test, expect } = require('./helpers/fixtures');
const H = require('./helpers/editor');
const path = require('path');

const STREET_MARKET = path.resolve(__dirname, '..', 'testdata', 'street_market.svg');
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

async function openStreetMarket(page) {
  await page.setInputFiles('#svg-import', STREET_MARKET);
  await expect(page.locator('#layer-count')).toHaveText('11023', { timeout: 60_000 });
  await H.selectMode(page);
}

/** Screen-pixel centre and size of a handle. */
async function handleBox(locator) {
  const b = await locator.boundingBox();
  if (!b) throw new Error('handle not visible');
  return { cx: b.x + b.width / 2, cy: b.y + b.height / 2, w: b.width };
}

test('a single selection gets stepped marching ants, not a smooth animation', async ({ page }) => {
  await H.drawRect(page, 150, 150, 300, 250);
  const outline = page.locator('#handles-overlay .selection-outline');
  await expect(outline).toHaveCount(1);
  // Stepped, so the dashes jump a few times a second instead of repainting every frame.
  expect(await outline.evaluate((el) => el.getAnimations().length)).toBe(1);
  expect(await outline.evaluate((el) => getComputedStyle(el).animationTimingFunction)).toMatch(/^steps\(/);
  // And the dashes really move.
  const offsets = new Set();
  for (let i = 0; i < 6; i++) {
    offsets.add(await outline.evaluate((el) => getComputedStyle(el).strokeDashoffset));
    await page.waitForTimeout(150);
  }
  expect(offsets.size).toBeGreaterThan(1);
  expect(await outline.evaluate((el) => getComputedStyle(el).strokeDasharray)).not.toBe('none');
});

test('small multi-selections march; large ones stand still', async ({ page }) => {
  // 13 small squares: one more than the marching limit.
  const cells = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 5; c++) if (cells.length < 13) cells.push([60 + c * 80, 60 + r * 80]);
  for (const [x, y] of cells) await H.drawRect(page, x, y, x + 40, y + 40);
  await H.clickAt(page, 480, 480); // empty artboard: deselect
  const outlines = page.locator('#handles-overlay .selection-outline');
  const animated = () => page.$$eval('#handles-overlay .selection-outline', (els) => els.filter((el) => el.getAnimations().length).length);

  // Two of them: both march.
  await H.marquee(page, 50, 50, 190, 110);
  await expect(outlines).toHaveCount(2);
  expect(await animated()).toBe(2);

  // All 13: none march.
  await H.marquee(page, 50, 50, 470, 290);
  await expect(outlines).toHaveCount(13);
  expect(await animated()).toBe(0);
});

test('marching ants respect reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await H.drawRect(page, 150, 150, 300, 250);
  const outline = page.locator('#handles-overlay .selection-outline');
  await expect(outline).toHaveCount(1);
  expect(await outline.evaluate((el) => el.getAnimations().length)).toBe(0);
});

test('holding an arrow key is one undo step; separate presses are separate steps', async ({ page }) => {
  const rect = await H.drawRect(page, 150, 150, 300, 250);
  await H.clickShapeAt(page, 200, 200);

  // Held: the first keydown plus auto-repeats, then one keyup.
  for (let i = 0; i < 6; i++) await page.keyboard.down('ArrowRight');
  await page.keyboard.up('ArrowRight');
  expect((await H.translateOf(rect)).x).toBe(6);
  await page.keyboard.press(`${mod}+z`);
  await expect(rect).not.toHaveAttribute('transform', /.*/);   // the whole hold came back in one step
  await page.keyboard.press(`${mod}+Shift+z`);
  expect((await H.translateOf(rect)).x).toBe(6);

  // Two separate presses: two steps.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  expect(await H.translateOf(rect)).toEqual({ x: 6, y: 2 });
  await page.keyboard.press(`${mod}+z`);
  expect(await H.translateOf(rect)).toEqual({ x: 6, y: 1 });
  await page.keyboard.press(`${mod}+z`);
  expect(await H.translateOf(rect)).toEqual({ x: 6, y: 0 });
});

test('snapping follows a shape that has been moved', async ({ page }) => {
  // B is dragged away first; A must then snap to where B IS, not to where it was.
  await H.drawRect(page, 100, 100, 150, 150);
  await H.drawRect(page, 300, 100, 350, 150);
  const a = H.shapesOf(page, 'rect').nth(0), b = H.shapesOf(page, 'rect').nth(1);
  await page.keyboard.press('Escape');
  await H.selectMode(page);
  const drag = async (fx, fy, tx, ty) => {
    const from = await H.userToClient(page, fx, fy), to = await H.userToClient(page, tx, ty);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    await page.mouse.up();
  };
  await drag(325, 125, 325, 245);                 // B: 120 down, nothing near to snap to
  const bt = await H.translateOf(b);
  expect(Math.abs(bt.y - 120)).toBeLessThan(1);

  // A: bring its bottom-right corner (150,150) to within a few units of B's new top-left.
  await drag(125, 125, 125 + 146, 125 + 73);
  const at = await H.translateOf(a);
  // Released exactly corner-on-corner: A.BR (150+ax, 150+ay) == B.TL (300+bx, 100+by).
  expect(Math.abs(at.x - (150 + bt.x))).toBeLessThan(0.02);
  expect(Math.abs(at.y - (bt.y - 50))).toBeLessThan(0.02);

  // Undo puts A back; dragging it to where B USED to be finds nothing to snap to there.
  await page.keyboard.press(`${mod}+z`);
  await expect(a).not.toHaveAttribute('transform', /.*/);
  await drag(125, 125, 125 + 146, 125 - 47);      // top-right corner lands 4 left / 3 above B's old top-left
  const at2 = await H.translateOf(a);
  expect(Math.abs(at2.x - 146)).toBeLessThan(1);
  expect(Math.abs(at2.y + 47)).toBeLessThan(1);
  expect(Math.abs(at2.x - 150) + Math.abs(at2.y + 50)).toBeGreaterThan(1);   // not pulled onto the old corner
});

test('node handles keep their size when zooming and stay on their nodes when panning', async ({ page }) => {
  await H.drawPath(page, [[150, 150], [300, 150], [300, 300]]);
  await H.clickShapeAt(page, 225, 150);
  await H.nodeMode(page);
  const anchor = H.anchorHandle(page, 1), control = H.controlHandle(page, 0);
  const a0 = await handleBox(anchor), c0 = await handleBox(control);

  const onNode = async () => {
    const want = await H.userToClient(page, 300, 150);
    const got = await handleBox(anchor);
    expect(Math.abs(got.cx - want.x)).toBeLessThan(1.5);
    expect(Math.abs(got.cy - want.y)).toBeLessThan(1.5);
    return got;
  };
  const vp = await page.locator('#viewport-area').boundingBox();
  await page.mouse.move(vp.x + vp.width / 2, vp.y + vp.height / 2);

  // Zoom in ~2.7x, then out again past the start.
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -660);
  await page.keyboard.up('Control');
  await expect(page.locator('#zoom-text')).not.toHaveText(/^1\d\d%$|^\d\d%$/);
  let a = await onNode();
  expect(Math.abs(a.w - a0.w)).toBeLessThan(1);
  expect(Math.abs((await handleBox(control)).w - c0.w)).toBeLessThan(1);

  // Pan: the handle travels with its node.
  await page.mouse.wheel(60, 40);
  a = await onNode();
  expect(Math.abs(a.w - a0.w)).toBeLessThan(1);

  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 1200);
  await page.keyboard.up('Control');
  a = await onNode();
  expect(Math.abs(a.w - a0.w)).toBeLessThan(1);

  // And it is still the thing you grab: drag it and the node moves.
  await H.dragAnchor(page, 1, 320, 120);
  const m = /L (\S+) (\S+) L/.exec(await H.shapesOf(page, 'path').first().getAttribute('d'));
  expect(Math.abs(+m[1] - 320)).toBeLessThan(2.5);   // zoomed out: a screen pixel is more than a unit
  expect(Math.abs(+m[2] - 120)).toBeLessThan(2.5);
});

test('a path with thousands of nodes only gets handles for the part on screen', async ({ page }) => {
  // A 1,000-node zigzag across a wide artboard.
  const pts = [];
  for (let i = 0; i < 1000; i++) pts.push(`${10 + i * 4} ${i % 2 ? 300 : 100}`);
  await H.importSvg(page, H.svgDoc(
    `<path id="zig" d="M ${pts.join(' L ')}" fill="none" stroke="#38bdf8" stroke-width="6"/>`,
    'viewBox="0 0 4020 400" width="4020" height="400"'));
  await H.selectMode(page);
  const vp = await page.locator('#viewport-area').boundingBox();
  const centre = { x: vp.x + vp.width / 2, y: vp.y + vp.height / 2 };
  await page.mouse.move(centre.x, centre.y);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -1000);
  await page.mouse.wheel(0, -600);
  await page.keyboard.up('Control');

  // Select it by pressing on its stroke at the middle of the screen (segment 502→503 region).
  const onScreen = () => page.evaluate(() => {
    const vp = document.getElementById('viewport-area').getBoundingClientRect();
    return [...document.querySelectorAll('#handles-overlay [data-kind="anchor"]')].filter((h) => {
      const r = h.getBoundingClientRect();
      return r.left > vp.left + 20 && r.right < vp.right - 20 && r.top > vp.top + 20 && r.bottom < vp.bottom - 20;
    }).map((h) => +h.getAttribute('data-idx'));
  });
  const mid = await H.userToClient(page, 10 + 500 * 4 + 2, 200);
  await page.mouse.click(mid.x, mid.y);
  await expect(page.locator('#properties-card')).toBeVisible();
  await H.nodeMode(page);

  const total = 1000;
  const built = await H.anchorCount(page);
  expect(built).toBeGreaterThan(0);
  expect(built).toBeLessThan(total * 0.75);          // not the whole path
  const visible = await onScreen();
  expect(visible.length).toBeGreaterThan(3);         // everything you can see has its handle

  // Scroll a long way along the path: the handles for the new stretch are there.
  await page.mouse.move(centre.x, centre.y);
  for (let i = 0; i < 2; i++) await page.mouse.wheel(900, 0);
  await expect.poll(async () => (await onScreen()).filter((i) => !visible.includes(i)).length).toBeGreaterThan(3);
  const now = await onScreen();
  expect(await H.anchorCount(page)).toBeLessThan(total * 0.75);

  // And they work: drag one of them.
  const idx = now[Math.floor(now.length / 2)];
  const before = await page.locator('#zig').getAttribute('d');
  const hb = await handleBox(H.anchorHandle(page, idx));
  await page.mouse.move(hb.cx, hb.cy);
  await page.mouse.down();
  await page.mouse.move(hb.cx + 10, hb.cy + 25, { steps: 5 });
  await page.mouse.up();
  const after = await page.locator('#zig').getAttribute('d');
  expect(after).not.toBe(before);
  expect(after.split('L').length).toBe(before.split('L').length);   // same nodes, one moved
  // After the drag the selected node keeps its handle.
  await expect(page.locator('#handles-overlay .selected-node')).toHaveCount(1);
});

test('dragging hundreds of selected shapes in a large drawing keeps up, and undoes in one step', async ({ page }) => {
  test.setTimeout(240_000);
  await openStreetMarket(page);
  const box = await H.svgBox(page);
  // Marquee a strip about a fifth of the picture wide.
  const x1 = box.x + box.width * 0.4, y1 = box.y - 20;
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move(x1 + 40, y1 + 60, { steps: 3 });
  await page.mouse.move(x1 + box.width * 0.2, box.y + box.height * 0.6, { steps: 3 });
  await page.mouse.up();
  await expect(page.locator('#multi-props')).toBeVisible({ timeout: 120_000 });
  const n = await page.locator('#svg-sandbox .canvas-selected').count();
  expect(n).toBeGreaterThan(300);

  // A selected shape that is on top at its own centre, so pressing there grabs the group.
  const grab = await page.evaluate(() => {
    for (const el of document.querySelectorAll('#svg-sandbox .canvas-selected')) {
      const r = el.getBoundingClientRect();
      const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2);
      if (r.width > 6 && r.height > 6 && document.elementFromPoint(x, y) === el) return { x, y, id: el.id, had: el.getAttribute('transform') };
    }
    return null;
  });
  expect(grab).not.toBeNull();
  const probe = page.locator(`[id="${grab.id}"]`);

  const t0 = Date.now();
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(grab.x + i * 6, grab.y + i * 4);
  await page.mouse.up();
  await expect.poll(async () => (await H.translateOf(probe)).x, { timeout: 120_000 }).toBeGreaterThan(10);
  await expect(page.locator('#action-undo')).toBeEnabled({ timeout: 120_000 });   // the move has been committed
  const elapsed = Date.now() - t0;
  expect(await page.locator('#svg-sandbox .canvas-selected').count()).toBe(n);
  expect(elapsed).toBeLessThan(12_000);            // was ~3 s per mouse step with 500 shapes selected

  // One undo step for the whole move.
  await page.locator('#action-undo').click();
  if (grab.had == null) await expect(probe).not.toHaveAttribute('transform', /.*/);
  else await expect(probe).toHaveAttribute('transform', grab.had);
  await expect(page.locator('#action-undo')).toBeDisabled();
});

test('undo history of a large drawing does not keep a full copy per step', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'heap measurement uses the Chromium DevTools protocol');
  test.setTimeout(240_000);
  await openStreetMarket(page);
  const cdp = await page.context().newCDPSession(page);
  const heapMB = async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    return (await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576;
  };
  const box = await H.svgBox(page);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('#properties-card')).toBeVisible();

  await page.keyboard.press('ArrowRight');           // first step: the one-off baseline snapshot
  const before = await heapMB();
  for (let i = 0; i < 40; i++) await page.keyboard.press(i % 2 ? 'ArrowDown' : 'ArrowRight');
  const grew = (await heapMB()) - before;
  // The drawing is ~5 MB of markup: 40 full copies would be ~200 MB.
  expect(grew).toBeLessThan(40);

  // The steps are all there and all undoable.
  const id = await page.locator('#prop-id').innerText();
  const el = page.locator(`[id="${id}"]`);
  expect(await H.translateOf(el)).toEqual({ x: 21, y: 20 });
  for (let i = 0; i < 41; i++) await page.keyboard.press(`${mod}+z`);
  await expect(el).not.toHaveAttribute('transform', /.*/);
  await expect(page.locator('#action-undo')).toBeDisabled();
});
