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
  await page.evaluate(async (svgText) => {
    injectSvgData(svgText);
    await new Promise(r => setTimeout(r, 2000));
  }, SVG);

  const r = await page.evaluate(async (maxId) => {
    const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const res = {};
    const frame = async (label, fn) => {
      const t0 = performance.now(); fn && fn(); await raf2();
      res[label] = Math.round(performance.now() - t0);
    };
    // find biggest path
    let maxCmds = 0, big = null;
    document.querySelectorAll('#svg-sandbox svg path').forEach(p => {
      const n = (p.getAttribute('d').match(/[A-Za-z]/g) || []).length;
      if (n > maxCmds) { maxCmds = n; big = p; }
    });

    await frame('baseline rAF (no change)', null);
    await frame('baseline rAF again', null);

    // 1. change d of biggest path only
    const d = big.getAttribute('d');
    await frame('setAttribute d (big path)', () => big.setAttribute('d', d + ' '));
    await frame('setAttribute d again', () => big.setAttribute('d', d));

    // 2. change d of a SMALL path
    let small = null;
    document.querySelectorAll('#svg-sandbox svg path').forEach(p => {
      const n = (p.getAttribute('d').match(/[A-Za-z]/g) || []).length;
      if (!small && n < 10) small = p;
    });
    const sd = small.getAttribute('d');
    await frame('setAttribute d (small path)', () => small.setAttribute('d', sd + ' '));

    // 3. overlay rebuild only (node mode, big path selected)
    switchCurrentEditorMode('node');
    selectElementById(big.id);
    await raf2();
    await frame('drawHandles only', () => drawHandles());
    await frame('drawHandles again', () => drawHandles());

    // 4. clear overlay
    await frame('clearHandlesOverlay', () => clearHandlesOverlay());

    // 5. transform change on wrapper (pan/zoom path)
    await frame('wrapper transform (zoom)', () => { canvasWrapper.style.transform = 'scale(1.01) translate(0px, 0px)'; });
    await frame('wrapper transform back', () => { canvasWrapper.style.transform = 'scale(1.0) translate(0px, 0px)'; });

    // 6. layer list hidden?
    const list = document.getElementById('layer-items-container') || layerItemsContainer;
    res.layerItems = list.children.length;
    await frame('toggle class on one layer item', () => { list.firstElementChild.classList.add('bg-zinc-800'); });

    // 7. syncLiveCode with big path selected (textarea set)
    await frame('syncLiveCode (big path)', () => syncLiveCode());
    return res;
  });
  console.log(JSON.stringify(r, null, 1));
  await browser.close();
})();
