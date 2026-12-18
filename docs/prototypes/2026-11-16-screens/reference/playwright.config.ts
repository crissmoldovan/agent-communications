import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PlaywrightTestConfig } from '@playwright/test';

/**
 * The owner's approved prototype (2026-11-16) as a visual reference: every board in every state of its State control,
 * at the owner's window size (1200 × 780) and in dark mode, compared with the images in `reference.spec.ts-snapshots/`.
 * See README.md. The server is the boards folder itself (`serve.mjs`), on this reference's own port. A plain
 * object, so nothing here loads Playwright: the spec loads the desktop app's install itself.
 */
const PORT = Number(process.env.REFERENCE_PORT ?? 4326);
// The headless shell already installed on this Mac, in Playwright's own cache in the home folder; never install a
// browser for this.
const SHELL =
  process.env.REFERENCE_SHELL ??
  join(
    homedir(),
    'Library/Caches/ms-playwright/chromium_headless_shell-1254/chrome-headless-shell-mac-arm64/chrome-headless-shell',
  );

export default {
  testDir: '.',
  testMatch: 'reference.spec.ts',
  // One image per board and state, named `<board>--<state>.png`: no browser or platform suffix, since the reference
  // is one set made on one machine (see README.md, "Where the images were made").
  snapshotPathTemplate: '{testDir}/{testFileName}-snapshots/{arg}{ext}',
  outputDir: 'test-results',
  fullyParallel: true,
  workers: 4,
  retries: 0,
  reporter: 'list',
  timeout: 120_000,
  expect: {
    toHaveScreenshot: { animations: 'disabled', caret: 'hide', scale: 'css' },
  },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 1200, height: 780 },
    deviceScaleFactor: 1,
    colorScheme: 'dark',
    locale: 'en-GB',
    timezoneId: 'Europe/London',
    launchOptions: { executablePath: SHELL },
  },
  webServer: {
    command: 'node serve.mjs',
    url: `http://127.0.0.1:${PORT}/index.html`,
    // Never one already running on the port: it may serve another checkout's boards, or not boards at all.
    reuseExistingServer: false,
    env: { REFERENCE_PORT: String(PORT) },
  },
} satisfies PlaywrightTestConfig;
