// @ts-check
// Imported SVGs are untrusted: nothing in a file (or in a saved image made from one)
// may run script on the page. Each payload marks <html data-xss="..."> if it executes.
const { test, expect } = require('./helpers/fixtures');
const H = require('./helpers/editor');

const mark = (tag) => `document.documentElement.setAttribute('data-xss','${tag}')`;

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

async function expectNoScriptRan(page) {
  // Failed-image onerror handlers and SMIL onbegin fire asynchronously.
  await page.waitForTimeout(400);
  await expect(page.locator('html')).not.toHaveAttribute('data-xss', /.*/);
}

test('importing an SVG never runs its event handlers or scripts', async ({ page }) => {
  await H.importSvg(page, `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 500 500" onload="${mark('svg-onload')}">
    <script>${mark('script')}</script>
    <image href="missing-file.png" width="10" height="10" onerror="${mark('image-onerror')}"/>
    <foreignObject width="100" height="100"><img xmlns="http://www.w3.org/1999/xhtml" src="missing-file.png" onerror="${mark('img-onerror')}"/></foreignObject>
    <rect id="imp-rect" x="100" y="100" width="200" height="200" fill="#ff0000" onmousedown="${mark('onmousedown')}" onclick="${mark('onclick')}">
      <animate attributeName="x" dur="1s" onbegin="${mark('onbegin')}"/>
    </rect>
    <a xlink:href="javascript:${mark('js-href')}"><circle id="imp-circle" cx="400" cy="400" r="40" fill="#00ff00"/></a>
  </svg>`);
  await expect(page.locator('#svg-sandbox svg #imp-rect')).toHaveCount(1);
  await H.clickShapeAt(page, 200, 200);
  await H.clickShapeAt(page, 400, 400);
  await expectNoScriptRan(page);
  await expect(page.locator('#svg-sandbox svg script')).toHaveCount(0);
  await expect(page.locator('#svg-sandbox svg foreignObject')).toHaveCount(0);
  // The harmless content survives.
  await expect(page.locator('#svg-sandbox svg #imp-circle')).toHaveCount(1);
});

test('a sloppy (non-XML) SVG is still imported, and still sanitised', async ({ page }) => {
  // Unquoted attributes are not well-formed XML; the importer falls back to lenient parsing.
  await H.importSvg(page, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 500">
    <foreignObject><img src=missing-file.png onerror="${mark('img-onerror')}"></foreignObject>
    <rect id=imp-rect x=100 y=100 width=200 height=200 fill=red onmousedown="${mark('onmousedown')}"/>
  </svg>`);
  await expect(page.locator('#svg-sandbox svg #imp-rect')).toHaveCount(1);
  await H.clickShapeAt(page, 200, 200);
  await expectNoScriptRan(page);
});

test('markup in an element id or colour is shown as text in the layer list, not rendered', async ({ page }) => {
  await H.importSvg(page, H.svgDoc(
    `<rect id="&lt;img src=x onerror=${mark('layer-id')}&gt;" x="100" y="100" width="200" height="200" fill="&quot;&gt;&lt;img src=x onerror=${mark('layer-fill')}&gt;" stroke="&quot;&gt;&lt;img src=x onerror=${mark('layer-stroke')}&gt;"/>`
  ));
  await expect(page.locator('#layer-items-container .layer-item')).toHaveCount(1);
  await expectNoScriptRan(page);
  await expect(page.locator('#layer-items-container img')).toHaveCount(0);
  await expect(page.locator('#layer-items-container .layer-item')).toContainText('<img src=x');
});

test('a saved image cannot run script when Saved Images is opened', async ({ page }) => {
  await H.importSvg(page, H.svgDoc(
    `<rect id="imp-rect" x="100" y="100" width="200" height="200" fill="#ff0000"/>
     <style>&lt;/style&gt;&lt;img src=x onerror=${mark('style-breakout')}&gt;</style>
     <foreignObject width="10" height="10"><img xmlns="http://www.w3.org/1999/xhtml" src="missing-file.png" onerror="${mark('gallery')}"/></foreignObject>`
  ));
  // An edit + undo round-trips the document through the history snapshot as well.
  await H.clickShapeAt(page, 200, 200);
  await page.keyboard.press('ArrowRight');
  await page.locator('#action-undo').click();
  await page.waitForTimeout(1200);               // autosave debounce
  await page.locator('#btn-open-saved-top').click();
  await expect(page.locator('#saved-grid .saved-card')).toHaveCount(1);
  await expectNoScriptRan(page);
  // Thumbnails are plain images: no saved markup is parsed into the page.
  await expect(page.locator('#saved-grid .saved-card img')).toHaveCount(1);
  await expect(page.locator('#saved-grid svg')).toHaveCount(0);
  // The thumbnail actually renders.
  await expect
    .poll(() => page.locator('#saved-grid .saved-card img').evaluate((img) => img.naturalWidth))
    .toBeGreaterThan(0);
});

test('event handlers typed into Raw Code are dropped when applied', async ({ page }) => {
  await H.drawRect(page, 100, 100, 300, 300);
  await page.locator('#tab-btn-code').click();
  await page.locator('#live-code-inspector').fill(
    `<rect id="evil" x="100" y="100" width="200" height="200" fill="#ff0000" onmousedown="${mark('rawcode')}"/>`
  );
  await page.locator('#btn-apply-code').click();
  await expect(page.locator('#svg-sandbox svg #evil')).toHaveCount(1);
  await H.clickShapeAt(page, 200, 200);
  await expectNoScriptRan(page);
  await expect(page.locator('#svg-sandbox svg #evil')).not.toHaveAttribute('onmousedown', /.*/);
});
