// @ts-check
// Black-box helper layer for the VectoSculpt editor.
//
// Principles:
//  - Drive ONLY through real browser gestures (mouse/keyboard) and real UI controls.
//  - Verify ONLY by reading the rendered DOM (element counts, attributes, classes).
//  - Never call the app's internal JS functions or read its internal state.
//
// Coordinate model: on a fresh blank canvas the inner <svg> has viewBox "0 0 500 500".
// Its on-screen bounding box (Playwright's public boundingBox) maps linearly to that
// viewBox regardless of zoom/pan, so userToClient() converts artboard coords -> screen px.

const { pathToFileURL } = require('url');
const path = require('path');
const { expect } = require('@playwright/test');

const APP_URL = pathToFileURL(
  path.resolve(__dirname, '..', '..', 'index.html')
).href;

const VB = 500; // viewBox is 0 0 500 500

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

/** Open the editor on a clean, empty 500x500 artboard in select mode. */
async function bootBlankCanvas(page) {
  // Suppress the mode-notice bar (it can overlay the top of the canvas and eat clicks)
  // and pin a deterministic theme. Pure test setup — set before any app code runs.
  // Registered once per page: in watch mode a single page is reused across every
  // test (see helpers/fixtures.js), so we must not stack duplicate init scripts /
  // dialog handlers on each boot.
  if (!page.__vsInit) {
    page.__vsInit = true;
    await page.addInitScript(() => {
      try {
        localStorage.setItem('vs_hideModeHints', '1');
        localStorage.setItem('vs_theme', 'dark');
      } catch (_) {}
    });
    // The unsaved-changes prompt would otherwise block navigation between tests.
    page.on('dialog', (d) => d.accept().catch(() => {}));
  }

  await page.goto(APP_URL);
  await page.locator('#btn-new-image').click();
  await expect(page.locator('#svg-sandbox svg')).toBeVisible();
  await expect(page.locator('#landing-splash')).toBeHidden();
  // Draw palette becomes available once the artboard exists.
  await expect(page.locator('#draw-toolbar')).toBeVisible();
}

// ---------------------------------------------------------------------------
// Coordinate mapping
// ---------------------------------------------------------------------------

/** Bounding box of the inner artboard <svg> in screen pixels. */
async function svgBox(page) {
  const box = await page.locator('#svg-sandbox svg').boundingBox();
  if (!box) throw new Error('artboard <svg> not visible');
  return box;
}

/**
 * Convert artboard user coords (0..500) to absolute screen coords using the
 * inner <svg>'s own getScreenCTM — the exact forward of the matrix the app
 * inverts to read pointer positions. This makes the click round-trip lossless,
 * so integer coordinates land exactly (no half-pixel drift). Pure DOM geometry.
 */
async function userToClient(page, ux, uy) {
  return await page.evaluate(
    ({ ux, uy }) => {
      const svg = document.querySelector('#svg-sandbox svg');
      const pt = svg.createSVGPoint();
      pt.x = ux;
      pt.y = uy;
      const sp = pt.matrixTransform(svg.getScreenCTM());
      // Round to whole CSS pixels: the browser delivers integer clientX/clientY to
      // the app, so dispatching an integer keeps the reconstructed user coord exact.
      return { x: Math.round(sp.x), y: Math.round(sp.y) };
    },
    { ux, uy }
  );
}

async function moveTo(page, ux, uy) {
  const p = await userToClient(page, ux, uy);
  await page.mouse.move(p.x, p.y);
}

async function clickAt(page, ux, uy) {
  const p = await userToClient(page, ux, uy);
  await page.mouse.click(p.x, p.y);
}

async function dblclickAt(page, ux, uy) {
  const p = await userToClient(page, ux, uy);
  await page.mouse.dblclick(p.x, p.y);
}

// ---------------------------------------------------------------------------
// Mode / tool switching (real toolbar clicks)
// ---------------------------------------------------------------------------

async function selectMode(page) {
  await page.locator('#tool-select').click();
}

async function nodeMode(page) {
  await page.locator('#tool-nodes').click();
}

/** Enter a draw mode via the floating draw palette. kind e.g. 'draw-rect'. */
async function activateDraw(page, kind) {
  await page.locator(`#draw-toolbar button[data-draw="${kind}"]`).click();
}

// ---------------------------------------------------------------------------
// Drawing (all two-click / multi-click, matching the current engine)
// ---------------------------------------------------------------------------

/** Rectangle: click one corner, then the opposite corner. Returns the new <rect> locator. */
async function drawRect(page, x1, y1, x2, y2) {
  await activateDraw(page, 'draw-rect');
  await clickAt(page, x1, y1);
  await moveTo(page, x2, y2);
  await clickAt(page, x2, y2);
  return lastShape(page, 'rect');
}

/** Circle: click center, then a point at the desired radius. */
async function drawCircle(page, cx, cy, edgeX, edgeY) {
  await activateDraw(page, 'draw-circle');
  await clickAt(page, cx, cy);
  await moveTo(page, edgeX, edgeY);
  await clickAt(page, edgeX, edgeY);
  return lastShape(page, 'circle');
}

/** Ellipse: click center, then a corner point setting rx=|dx|, ry=|dy|. */
async function drawEllipse(page, cx, cy, edgeX, edgeY) {
  await activateDraw(page, 'draw-ellipse');
  await clickAt(page, cx, cy);
  await moveTo(page, edgeX, edgeY);
  await clickAt(page, edgeX, edgeY);
  return lastShape(page, 'ellipse');
}

/** Line tool: click start, then end. May produce a <line> or (on snap) a <path>. */
async function drawLine(page, x1, y1, x2, y2) {
  await activateDraw(page, 'draw-line');
  await clickAt(page, x1, y1);
  await moveTo(page, x2, y2);
  await clickAt(page, x2, y2);
}

/**
 * Path (pen): click each point in `points` ([ [x,y], ... ]).
 * close=true clicks back on the first point (needs >=3 points) to make a filled shape;
 * otherwise presses Enter to finish an open path.
 */
async function drawPath(page, points, { close = false } = {}) {
  await activateDraw(page, 'draw-path');
  for (const [x, y] of points) {
    await moveTo(page, x, y);
    await clickAt(page, x, y);
  }
  if (close) {
    await clickAt(page, points[0][0], points[0][1]);
  } else {
    await page.keyboard.press('Enter');
  }
}

/** Arc chain: click each point; Enter (open) or click-first (closed). */
async function drawArc(page, points, { close = false } = {}) {
  await activateDraw(page, 'draw-arc');
  for (const [x, y] of points) {
    await moveTo(page, x, y);
    await clickAt(page, x, y);
  }
  if (close) await clickAt(page, points[0][0], points[0][1]);
  else await page.keyboard.press('Enter');
}

/** Insert a preset shape (star|heart|cloud|gear|speech|shield) via its toolbar button. */
async function preset(page, name) {
  await page.locator(`button[onclick="spawnPreset('${name}')"]`).click();
}

// ---------------------------------------------------------------------------
// Selection (real gestures)
// ---------------------------------------------------------------------------

/** Click a shape at a given artboard point to select it. */
async function clickShapeAt(page, ux, uy) {
  await selectMode(page);
  await clickAt(page, ux, uy);
}

async function shiftClickAt(page, ux, uy) {
  const p = await userToClient(page, ux, uy);
  await page.keyboard.down('Shift');
  await page.mouse.click(p.x, p.y);
  await page.keyboard.up('Shift');
}

/** Marquee-select: press on empty canvas and drag across a region. */
async function marquee(page, x1, y1, x2, y2) {
  await selectMode(page);
  const a = await userToClient(page, x1, y1);
  const b = await userToClient(page, x2, y2);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  // Several intermediate moves so the >4px promotion to a marquee triggers.
  const steps = 6;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
  }
  await page.mouse.up();
}

// ---------------------------------------------------------------------------
// Node handles (target overlay handles directly by data-kind/data-idx)
// ---------------------------------------------------------------------------

function anchorHandle(page, idx) {
  return page.locator(`#handles-overlay [data-kind="anchor"][data-idx="${idx}"]`);
}
function controlHandle(page, idx) {
  return page.locator(`#handles-overlay [data-kind="control"][data-idx="${idx}"]`);
}
function arcHandleEl(page, idx) {
  return page.locator(`#handles-overlay [data-kind="arc"][data-idx="${idx}"]`);
}

/** Drag a handle element to an artboard coordinate. */
async function dragHandleTo(page, handleLocator, toUx, toUy) {
  const box = await handleLocator.boundingBox();
  if (!box) throw new Error('handle not visible');
  const to = await userToClient(page, toUx, toUy);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // Move in steps so mousemove-driven updates fire.
  const steps = 8;
  const fromX = box.x + box.width / 2;
  const fromY = box.y + box.height / 2;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(fromX + ((to.x - fromX) * i) / steps, fromY + ((to.y - fromY) * i) / steps);
  }
  await page.mouse.up();
}

async function dragAnchor(page, idx, toUx, toUy) {
  await dragHandleTo(page, anchorHandle(page, idx), toUx, toUy);
}

// ---------------------------------------------------------------------------
// DOM queries (verification)
// ---------------------------------------------------------------------------

/** Locator for all shape elements inside the artboard. */
function shapes(page) {
  return page.locator('#svg-sandbox svg > :is(path,rect,circle,ellipse,line,polygon,polyline)');
}

function shapesOf(page, tag) {
  return page.locator(`#svg-sandbox svg > ${tag}`);
}

/** Last shape of a given tag (the freshly-created one). */
function lastShape(page, tag) {
  return shapesOf(page, tag).last();
}

async function shapeCount(page) {
  return shapes(page).count();
}

async function getD(locator) {
  return locator.getAttribute('d');
}

/** Count anchor handles currently drawn in the overlay. */
async function anchorCount(page) {
  return page.locator('#handles-overlay [data-kind="anchor"]').count();
}

// ---------------------------------------------------------------------------
// Files (real file-input import, real download export)
// ---------------------------------------------------------------------------

/** Import an SVG given as a string through the real file input. */
async function importSvg(page, svgText, name = 'import.svg') {
  await page.setInputFiles('#svg-import', {
    name,
    mimeType: 'image/svg+xml',
    buffer: Buffer.from(svgText, 'utf8'),
  });
  await expect(page.locator('#svg-sandbox svg')).toBeVisible();
}

/** Wrap inner markup in a 500x500 SVG document (same coordinate model as the blank canvas). */
function svgDoc(inner, attrs = 'viewBox="0 0 500 500" width="500" height="500"') {
  return `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${inner}</svg>`;
}

/** Export through the real dialog and return the downloaded SVG file's text. */
async function exportSvgText(page) {
  await page.locator('#btn-export').click();
  await page.locator('.export-fmt-btn[data-fmt="svg"]').click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('#export-confirm').click(),
  ]);
  const fs = require('fs');
  return fs.readFileSync(await download.path(), 'utf8');
}

/** The (x, y) of an element's leading translate(), or {x:0,y:0} when it has no transform. */
async function translateOf(locator) {
  const t = (await locator.getAttribute('transform')) || '';
  const m = /translate\(\s*(-?[\d.e-]+)(?:[ ,]+(-?[\d.e-]+))?\s*\)/.exec(t);
  return m ? { x: +m[1], y: +(m[2] || 0) } : { x: 0, y: 0 };
}

module.exports = {
  APP_URL,
  translateOf,
  importSvg,
  svgDoc,
  exportSvgText,
  VB,
  bootBlankCanvas,
  svgBox,
  userToClient,
  moveTo,
  clickAt,
  dblclickAt,
  selectMode,
  nodeMode,
  activateDraw,
  drawRect,
  drawCircle,
  drawEllipse,
  drawLine,
  drawPath,
  drawArc,
  preset,
  clickShapeAt,
  shiftClickAt,
  marquee,
  anchorHandle,
  controlHandle,
  arcHandleEl,
  dragHandleTo,
  dragAnchor,
  shapes,
  shapesOf,
  lastShape,
  shapeCount,
  getD,
  anchorCount,
};
