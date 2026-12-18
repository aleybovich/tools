const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT = '/Users/leyboan1/dev/playground/vecto-sculpt';
const HTML = 'file://' + path.join(ROOT, 'vectosculpt_studio_pro.html');
const SVG = fs.readFileSync(path.join(ROOT, 'testdata/street_market.svg'), 'utf8');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on('pageerror', e => console.log('[pageerror]', e.message));
  await page.goto(HTML);
  await page.waitForTimeout(500);

  // ---- LOAD: wall clock to painted frame ----
  const load = await page.evaluate(async (svgText) => {
    const out = {};
    const t0 = performance.now();
    injectSvgData(svgText);
    out.sync = performance.now() - t0;
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    out.toPaintedFrame = performance.now() - t0;
    // doc stats
    let cmds = 0, maxCmds = 0, maxId = null;
    document.querySelectorAll('#svg-sandbox svg path').forEach(p => {
      const n = (p.getAttribute('d').match(/[A-Za-z]/g) || []).length;
      cmds += n; if (n > maxCmds) { maxCmds = n; maxId = p.id; }
    });
    out.totalCommands = cmds; out.maxPathCommands = maxCmds; out.maxPathId = maxId;
    out.svgBytes = document.getElementById('svg-sandbox').innerHTML.length;
    return out;
  }, SVG);
  console.log('LOAD:', JSON.stringify(load, null, 1));

  await page.waitForTimeout(1500); // let autosave fire

  // ---- HistoryManager.snap cost (per-edit snapshot) ----
  const snapMs = await page.evaluate(() => {
    const t0 = performance.now(); HistoryManager.snap(); return performance.now() - t0;
  });
  console.log('HistoryManager.snap():', Math.round(snapMs), 'ms  (runs on EVERY edit)');

  // ---- syncCanvasDataUI cost incl. layout ----
  const syncMs = await page.evaluate(async () => {
    const t0 = performance.now(); syncCanvasDataUI();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return performance.now() - t0;
  });
  console.log('syncCanvasDataUI + paint:', Math.round(syncMs), 'ms  (runs on every drag-end/attr change)');

  // ---- Select the biggest path in node mode ----
  const sel = await page.evaluate(async (id) => {
    switchCurrentEditorMode('node');
    const t0 = performance.now();
    selectElementById(id);
    const sync = performance.now() - t0;
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return { sync, painted: performance.now() - t0,
             handles: activeHandles.length, controls: activeControls.length,
             overlayNodes: document.getElementById('handles-overlay') ? document.getElementById('handles-overlay').querySelectorAll('*').length : -1 };
  }, load.maxPathId);
  console.log('select biggest path (node mode):', JSON.stringify(sel));

  // ---- simulate anchor drag frame: moveAnchor + buildHandles + drawHandles + syncLiveCode ----
  const dragFrame = await page.evaluate(async () => {
    const el = selectedPath;
    const t = {};
    let t0 = performance.now();
    moveAnchor(0, { x: activeHandles[0].x + 1, y: activeHandles[0].y + 1 });
    t.moveAnchor = performance.now() - t0;
    t0 = performance.now(); buildHandles(el); t.buildHandles = performance.now() - t0;
    t0 = performance.now(); drawHandles(); t.drawHandles = performance.now() - t0;
    t0 = performance.now(); syncLiveCode(); t.syncLiveCode = performance.now() - t0;
    const ts = performance.now();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    t.framePaint = performance.now() - ts;
    t.TOTAL_per_mousemove = t.moveAnchor + t.buildHandles + t.drawHandles + t.syncLiveCode + t.framePaint;
    return t;
  });
  console.log('anchor-drag single frame:', JSON.stringify(dragFrame, null, 1));

  // ---- pen mode entry: collectSnapNodes ----
  const pen = await page.evaluate(() => {
    const t0 = performance.now();
    const nodes = collectSnapNodes();
    const build = performance.now() - t0;
    const t1 = performance.now();
    penSnapNodes = nodes; findSnapNode(400, 400);
    const find = performance.now() - t1;
    return { build, find, count: nodes.length };
  });
  console.log('collectSnapNodes (pen entry):', JSON.stringify(pen));

  // ---- AutoSave._doSave ----
  const save = await page.evaluate(async () => {
    const t0 = performance.now(); await AutoSave._doSave(); return performance.now() - t0;
  });
  console.log('AutoSave._doSave:', Math.round(save), 'ms');

  await browser.close();
})();
