import { defineConfig, devices } from '@playwright/test';

/** The preview's port: 4173, or `E2E_PORT` when another session's preview holds that one. */
const PORT = process.env.E2E_PORT ?? '4173';

/**
 * End-to-end tests against the built UI, served by Vite's preview, with Tauri's IPC mocked (`e2e/support/mock-ipc.ts`):
 * nothing reaches Rust, a CLI or the network. Run `pnpm run build` first.
 */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: 'list',
  use: { baseURL: `http://localhost:${PORT}`, viewport: { width: 1200, height: 800 } },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1200, height: 800 } } }],
  webServer: {
    command: `pnpm exec vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    // Never one already running on the port: it may be another build of the app, or not this app at all.
    reuseExistingServer: false,
  },
});
