import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { prepaintSource } from './src/theme.ts';

/**
 * Puts the pre-paint script first in `<head>`, so the stored theme is stamped before anything paints. It is the only
 * inline script in the bundle, and the content policy names its hash (`tauri.conf.json`).
 */
function prepaint(): Plugin {
  return {
    name: 'agent-comms-prepaint',
    transformIndexHtml: {
      order: 'pre',
      handler: () => [{ tag: 'script', children: prepaintSource(), injectTo: 'head-prepend' }],
    },
  };
}

/**
 * cue-ui's elements barrel imports `ActivityGraph`'s optional peer, `heat-graph`, which the app does not install and
 * never renders: it resolves to a stand-in that draws nothing (`src/stubs/heat-graph.ts`), in the build and the tests.
 */
const HEAT_GRAPH_STUB = fileURLToPath(new URL('./src/stubs/heat-graph.ts', import.meta.url));

export default defineConfig({
  plugins: [react(), tailwindcss(), prepaint()],
  clearScreen: false,
  resolve: { alias: { 'heat-graph': HEAT_GRAPH_STUB } },
  build: {
    target: ['es2022', 'chrome105', 'safari15'],
    // A font is always a file of its own: inlined as a `data:` URI it would be refused, since the content policy has no
    // `font-src` and its `default-src 'self'` allows no `data:`. Anything else keeps Vite's own limit.
    assetsInlineLimit: (file) => (/\.(?:woff2?|ttf|otf)$/i.test(file) ? false : undefined),
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    // Vitest's 5 s is too short on CI's slower macOS Intel runner: a different screen test passed it on each of 0.29.0's
    // dry runs (Settings, Activity, Doctor). 15 s keeps a hang a failure without failing a slow machine.
    testTimeout: 15_000,
    // On CI only, a failed test runs up to twice more: on loaded runners a different screen test lost a race with its
    // own loading on each of 0.38.0's dry runs. A real failure still fails all three times, and the report names every
    // test that needed a retry, so each stays visible to fix. Locally a test runs once.
    retry: process.env.CI ? 2 : 0,
    // The elements barrel is run through Vite rather than Node, so its import of `heat-graph` meets the alias above;
    // the rest of cue-ui is loaded as Node loads it.
    server: { deps: { inline: [/@cueplusplus\/ui\/dist\/elements\//] } },
  },
});
