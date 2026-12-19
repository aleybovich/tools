// @ts-check
// Static-hosting checks: the page must work when opened straight from disk (file://)
// and when served by a static host that caches assets.
const { test, expect } = require('./helpers/fixtures');
const H = require('./helpers/editor');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const VERSION = /VS_VERSION\s*=\s*'(v[\d.]+)'/.exec(read('version.js'))[1];

test.beforeEach(async ({ page }) => {
  await H.bootBlankCanvas(page);
});

test('the changelog opens and leads with the current version', async ({ page }) => {
  await expect(page.locator('#footer-version')).toHaveText(VERSION);
  await page.locator('button[onclick="openChangelog()"]').click();
  await expect(page.locator('#changelog-modal')).toBeVisible();
  await expect(page.locator('#changelog-content h2').first()).toHaveText(VERSION);
  await page.keyboard.press('Escape');
  await expect(page.locator('#changelog-modal')).toBeHidden();
});

test('changelog.js is generated from the current CHANGELIST.md', async ({ page }) => {
  // changelog.js is a generated copy (run `make sync`); it must never drift from its source.
  const shipped = await page.evaluate(() => window.CHANGELOG_MARKDOWN);
  expect(shipped).toBe(read('CHANGELIST.md'));
  expect(read('CHANGELIST.md')).toMatch(new RegExp('^# Changelog\\s+## ' + VERSION.replace(/\./g, '\\.') + '\\s'));
});

test('every local asset in index.html carries the current version as its cache token', async () => {
  const html = read('index.html');
  const token = VERSION.slice(1);
  for (const asset of ['vs.css', 'version.js', 'help.js', 'changelog.js', 'vs.js']) {
    expect(html, asset).toContain(`"${asset}?v=${token}"`);
  }
  expect(html).not.toMatch(/(?:src|href)="(?:vs\.css|version\.js|help\.js|changelog\.js|vs\.js)"/);
});
