// @ts-check
// Custom test fixtures.
//
// In watch mode (HEADED=1) we reuse a SINGLE browser window for the whole run:
// one worker-scoped context + page shared by every test, reloaded between tests
// (bootBlankCanvas calls page.goto). This avoids the "new window per test" flicker
// of Chromium headed, where each fresh context opens its own window.
//
// Headless runs (the default, incl. CI) keep Playwright's normal per-test isolation:
// a fresh context per test, run in parallel, with per-test trace/video. So import
// `test`/`expect` from here in every spec and both modes just work.

const base = require('@playwright/test');

// Watch mode (HEADED) always reuses one window. REUSE=1 turns the same shared-page
// behavior on in headless mode too — handy for debugging cross-test state bleed
// without spawning browser windows.
const REUSE = !!process.env.HEADED || !!process.env.REUSE;

// The single source of truth for the browser viewport, used by BOTH the config's
// chromium project and the hand-built watch-mode context below. At this size the
// 500x500 artboard fits at zoom <= 1, where the app rounds drawn coordinates to
// whole units — so drawn shapes have exact integer coords in every mode.
const VIEWPORT = { width: 1280, height: 720 };

const test = REUSE
  ? base.test.extend({
      // One context for the whole worker (→ one window with workers:1 in headed mode).
      sharedContext: [
        async ({ browser }, use) => {
          const context = await browser.newContext({ viewport: VIEWPORT });
          await use(context);
          await context.close();
        },
        { scope: 'worker' },
      ],
      // One page, reused across every test in the worker.
      sharedPage: [
        async ({ sharedContext }, use) => {
          const page = await sharedContext.newPage();
          await use(page);
        },
        { scope: 'worker' },
      ],
      // Hand each test the shared page as its `page`, so specs are written the
      // normal way. Test-scoped fixtures may depend on worker-scoped ones.
      page: async ({ sharedPage }, use) => {
        await use(sharedPage);
      },
    })
  : base.test;

module.exports = { test, expect: base.expect, VIEWPORT };
