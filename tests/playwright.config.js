// @ts-check
const { defineConfig, devices } = require('@playwright/test');
const { VIEWPORT } = require('./helpers/fixtures');

// The suite loads the editor straight from the local HTML file (file://) — no server.
// Everything is driven through real browser gestures and verified by reading the DOM.
//
// HEADED=1 flips the suite into "watch" mode: a single visible browser window that
// runs the tests one at a time (no parallel window storm), slowed down so the
// gestures are actually visible. `make test-headed` sets this for you.
// SLOWMO=<ms> overrides the per-action delay (default 350ms in headed mode).
const HEADED = !!process.env.HEADED;
// Shared-page mode (one window / one worker). On for watch mode, or REUSE=1 for
// debugging it headlessly.
const SERIAL = HEADED || !!process.env.REUSE;

module.exports = defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.js',
  // Serial + single worker when reusing one window; parallel otherwise for speed.
  fullyParallel: !SERIAL,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // One worker (one window) when watching; many when running headless.
  workers: SERIAL ? 1 : process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],
  use: {
    headless: !HEADED,
    launchOptions: {
      // Only slow down when watching; 0 keeps headless runs fast.
      slowMo: HEADED ? Number(process.env.SLOWMO || 350) : 0,
    },
    trace: 'on-first-retry',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    // Explicit viewport (shared with the watch-mode context in helpers/fixtures.js)
    // so the artboard renders at the same zoom in every mode — the app rounds drawn
    // coordinates to whole units only at zoom <= 1, which keeps assertions exact.
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: VIEWPORT } },
  ],
});
