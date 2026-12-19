import { expect, test } from '@playwright/test';
import updateStatus from '../src/test/fixtures/update-status.json' with { type: 'json' };
import { installMockIpc } from './support/mock-ipc.ts';
import { openSection, openSettings } from './support/sections.ts';

/*
 * Every screen opens at its top, below the window's top edge (owner feedback 2026-10-30). The screens share one scroller,
 * and Settings scrolled to its event service: the next screen opened with its title hidden above the band. A short
 * window makes Settings' Updates and Overview taller than the view, as a workflow's page is, so a scroll left over would
 * show.
 */
test.use({
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  viewport: { width: 1200, height: 320 },
});

const BUILDS = {
  dev: {
    identifier: 'com.cueplusplus.agentcomms',
    isTest: false,
    isDev: true,
    commit: 'a1b2c3d feat/x',
    builtAt: null,
  },
  release: { identifier: 'com.cueplusplus.agentcomms', isTest: false, isDev: false, commit: null, builtAt: null },
} as const;

for (const [name, build] of Object.entries(BUILDS)) {
  test(`a ${name} build: a screen opened after a scrolled one starts at its top, under the window's top edge`, async ({
    page,
  }) => {
    await installMockIpc(page, {
      installation: {
        installed: true,
        version: '0.37.0',
        present: ['core', 'gmail', 'slack', 'events-daemon'],
        folders: {
          configDir: '/example/home/.config/agent-communications',
          stateDir: '/example/home/.config/agent-communications/state',
          dataDir: '/example/home/.local/share/agent-communications',
          secretsDir: '/example/home/.config/agent-communications/secrets',
        },
        problem: null,
      },
      take_deep_link: null,
      app_build: build,
      // Core's `update status` as it answers (the contract's fixture): Settings' rail reads it for Updates' mark, and a
      // status of null, which core never answers, takes the whole window down there.
      cli: { approvalsPending: [], updateStatus, eventsStatus: { owner: 'not-running' } },
    });
    await page.goto('/');
    await page.getByRole('heading', { level: 1, name: 'Overview' }).waitFor();
    // Settings at Updates, a part taller than this window: Settings' parts share the screens' one scroller, and its
    // General part now fits a short window, as the event service it scrolled to before is a part of its own.
    await openSettings(page, /^Updates/);
    await page.getByRole('heading', { level: 1, name: 'Settings' }).waitFor();
    const scroller = page.locator('[data-slot="app-shell-scroller"]');
    const taller = () => scroller.evaluate((element) => element.scrollHeight > element.clientHeight);
    await expect.poll(taller).toBe(true);
    await scroller.evaluate((element) => {
      element.scrollTop = 400;
    });
    expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await openSection(page, /^Overview/);
    const title = page.getByRole('heading', { level: 1, name: 'Overview' });
    await title.waitFor();
    await expect.poll(taller).toBe(true);
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(0);
    // The window's top — the dev band, or a release's strip on macOS — ends where the scroller starts, above the title.
    const top = page.locator(name === 'dev' ? '[data-slot="dev-build-band"]' : '[data-slot="window-strip"]');
    const edge = await top.boundingBox();
    const titleBox = await title.boundingBox();
    expect(edge).not.toBeNull();
    expect(titleBox?.y ?? 0).toBeGreaterThan((edge?.y ?? 0) + (edge?.height ?? 0));
  });
}
