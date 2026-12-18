import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext, Page } from '@playwright/test';

const HERE = dirname(fileURLToPath(import.meta.url));
// The reference sits outside every workspace package, so Playwright is the desktop app's install: the copy the run
// command starts (README.md), so this `test` is the running runner's own. Only types are imported by name above.
const APP = resolve(HERE, '../../../../apps/desktop');
const fromApp = createRequire(join(APP, 'package.json'));
const { expect, test } = fromApp('@playwright/test') as typeof import('@playwright/test');

/**
 * Every board of the 2026-11-16 prototype, in every state its State control offers, against the owner-approved images
 * in `reference.spec.ts-snapshots/` (README.md says how to run and update it).
 *
 * The states are read from each board's own control, so a state added to a board is picked up (and fails as a
 * missing image until its baseline is made), and a state taken away leaves an image behind that the run names:
 * - a `<select>` in the top bar's "State" label (the Automations boards' `?state=`, the settings boards' `#hash`):
 *   a state is an option, named by its value;
 * - a button group `[role=group][aria-label="State"]` (the Today and Conversations boards' `#hash`, the Agents boards'
 *   `?s=`, which loads the page again): a state is a button, named by its text, slugified.
 * Each state is opened from a fresh load of the board, as a first visit would see it: storage holds only the dark
 * theme, so no "New" tag is cleared and no fold is kept from another board or state.
 */

const BOARDS_DIR = resolve(HERE, '..');
const SNAPSHOTS = join(HERE, 'reference.spec.ts-snapshots');
// The plan, not a board: it has no State control and no app screen of its own.
const NOT_BOARDS = new Set(['index']);
const BOARDS = readdirSync(BOARDS_DIR)
  .filter((f) => f.endsWith('.html'))
  .map((f) => f.slice(0, -'.html'.length))
  .filter((b) => !NOT_BOARDS.has(b))
  .sort();

/**
 * States a board opens only from its address, which its State control does not list: a later step of a state's
 * dialog (`step`), or the Terminal fallback already waiting (`wait`). Each is named `<that state's name>--<suffix>`.
 * A board whose control changes so that `key` is gone fails, naming the entry here.
 */
const ADDRESS_ONLY: Record<string, { key: string; query: string; suffix: string }[]> = {
  agents: [
    { key: 'name', query: '?s=name&step=2', suffix: 'step-2' },
    { key: 'word', query: '?s=word&step=2', suffix: 'step-2' },
    { key: 'bind', query: '?s=bind&step=2', suffix: 'step-2' },
    { key: 'bind', query: '?s=bind&step=3', suffix: 'step-3' },
  ],
  'approve-card': [{ key: 'terminal', query: '?s=terminal&wait=1', suffix: 'waiting' }],
  projects: [{ key: 'add', query: '?s=add&step=name', suffix: 'step-name' }],
};

// A fixed clock: no live timer runs (Active work's session adds a line every 3.2 s; toasts clear after 3 s), and any
// short timer a board sets while drawing fires the same way on every run.
const CLOCK = new Date('2026-11-16T10:00:00Z');
const SETTLE_MS = 1000;

// Inter, for the boards that ask Google Fonts for it, comes from the app's own copy (`@fontsource-variable/inter` in
// apps/desktop): the same face, offline, and the same bytes on every run. Nothing else leaves the machine.
let fontsource: string | null = null;
try {
  fontsource = dirname(fromApp.resolve('@fontsource-variable/inter/package.json'));
} catch {}
const GSTATIC = 'https://fonts.gstatic.com/fontsource/';
const interCss = () => {
  if (!fontsource) throw new Error('apps/desktop has no @fontsource-variable/inter: install the workspace (README.md)');
  return readFileSync(join(fontsource, 'index.css'), 'utf8')
    .replaceAll("'Inter Variable'", "'Inter'")
    .replaceAll('url(./files/', `url(${GSTATIC}`);
};

type State = { name: string; key: string; kind: 'option' | 'button'; index: number; current: boolean };

const slug = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

async function prepare(context: BrowserContext) {
  await context.clock.install({ time: CLOCK });
  await context.addInitScript(() => {
    try {
      localStorage.clear();
      localStorage.setItem('proto-theme', 'dark');
    } catch {}
  });
  await context.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => {
    const url = route.request().url();
    if (url.startsWith('https://fonts.googleapis.com/css')) {
      return route.fulfill({ contentType: 'text/css; charset=utf-8', body: interCss() });
    }
    if (url.startsWith(GSTATIC) && fontsource) {
      const file = join(fontsource, 'files', url.slice(GSTATIC.length).replace(/[^\w.-]/g, ''));
      if (existsSync(file)) return route.fulfill({ contentType: 'font/woff2', body: readFileSync(file) });
    }
    return route.abort();
  });
}

/** After a load or a state change: dark (the board's own Dark button, if storage did not already set it), every font
 *  loaded, the clock moved on by a fixed beat so any short timer has fired. */
async function settle(page: Page) {
  await page.waitForLoadState('load');
  const dark = page.locator('.top [data-th="dark"]');
  if ((await dark.count()) > 0 && (await dark.getAttribute('aria-pressed')) !== 'true')
    await dark.dispatchEvent('click');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.fonts].filter((f) => f.status === 'loading').map((f) => f.loaded));
  });
  await page.clock.runFor(SETTLE_MS);
}

/** The board in a tab of its own, so nothing carries over from the state before. A load that stalls (seen once on
 *  this Mac, 2026-11-16: a `goto` of a board never finished, until the test's own timeout) is given up after LOAD_MS
 *  and tried once more in a new tab. A picture is never retried. */
const LOAD_MS = 20_000;
async function open(context: BrowserContext, board: string, query = ''): Promise<Page> {
  for (let attempt = 1; ; attempt++) {
    const page = await context.newPage();
    try {
      await page.goto(`/${board}.html${query}`, { timeout: LOAD_MS });
      await settle(page);
      return page;
    } catch (error) {
      await page.close();
      if (attempt >= 2) throw error;
      test.info().annotations.push({ type: 'load retried', description: `${board}.html${query}: ${error}` });
    }
  }
}

const selectControl = (page: Page) => page.locator('.top label:has-text("State") select');
const buttonControl = (page: Page) => page.locator('.top [role="group"][aria-label="State"] button');

/** The board's states, read from its State control as the board drew it. */
async function discover(page: Page): Promise<State[] | null> {
  if ((await selectControl(page).count()) === 1) {
    const options = await selectControl(page).evaluate((el: HTMLSelectElement) =>
      [...el.options].map((o) => ({ value: o.value, current: o.value === el.value })),
    );
    return options.map((o, index) => ({
      name: slug(o.value),
      key: o.value,
      kind: 'option',
      index,
      current: o.current,
    }));
  }
  if ((await buttonControl(page).count()) > 0) {
    const buttons = await buttonControl(page).evaluateAll((els) =>
      els.map((b) => ({
        text: (b.textContent ?? '').trim(),
        key: Object.values((b as HTMLElement).dataset)[0] ?? '',
        pressed: b.getAttribute('aria-pressed'),
      })),
    );
    return buttons.map((b, index) => ({
      name: slug(b.text),
      key: b.key,
      kind: 'button',
      index,
      current: b.pressed === 'true',
    }));
  }
  return null;
}

/** Shows `state` on a freshly loaded board: picks the option, or clicks the button (no pointer moves, so nothing is
 *  left hovered or focused), then waits until the control marks it chosen, on this page or the one it loads. */
async function choose(page: Page, state: State) {
  if (state.current) return;
  if (state.kind === 'option') {
    const select = selectControl(page);
    await select.selectOption(state.key);
    await select.evaluate((el) => el.blur());
    await expect(select).toHaveValue(state.key);
  } else {
    const button = buttonControl(page).nth(state.index);
    await button.dispatchEvent('click');
    await expect(button, `the State button "${state.name}" is not marked aria-pressed once chosen`).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  }
  await settle(page);
}

const unique = (states: State[]) => {
  const seen = new Map<string, number>();
  for (const s of states) {
    const n = (seen.get(s.name) ?? 0) + 1;
    seen.set(s.name, n);
    if (n > 1) s.name = `${s.name}-${n}`;
  }
  return states;
};

for (const board of BOARDS) {
  test(board, async ({ context }, testInfo) => {
    await prepare(context);
    const first = await open(context, board);
    const control = await discover(first);
    await first.close();
    expect(
      control,
      `${board}.html has no State control the reference can read: add it to NOT_BOARDS or handle it`,
    ).not.toBeNull();
    if (!control) return;
    const states = unique(control);
    expect(states.length, `${board}.html's State control lists no states`).toBeGreaterThan(0);
    const names: string[] = [];

    for (const state of states) {
      const name = `${board}--${state.name}.png`;
      await test.step(`${board} — ${state.name}`, async () => {
        const page = await open(context, board);
        await choose(page, state);
        names.push(name);
        await expect.soft(page).toHaveScreenshot(name);
        await page.close();
      });
    }
    for (const extra of ADDRESS_ONLY[board] ?? []) {
      const base = states.find((s) => s.key === extra.key);
      expect.soft(base, `ADDRESS_ONLY["${board}"]: the State control has no "${extra.key}" any more`).toBeDefined();
      if (!base) continue;
      const name = `${board}--${base.name}--${extra.suffix}.png`;
      await test.step(`${board} — ${base.name}--${extra.suffix} (${extra.query})`, async () => {
        const page = await open(context, board, extra.query);
        names.push(name);
        await expect.soft(page).toHaveScreenshot(name);
        await page.close();
      });
    }

    // An image whose state left the board: removed when the baselines are updated, named otherwise.
    const left = existsSync(SNAPSHOTS)
      ? readdirSync(SNAPSHOTS).filter((f) => f.startsWith(`${board}--`) && !names.includes(f))
      : [];
    if (left.length > 0 && ['all', 'changed'].includes(testInfo.config.updateSnapshots)) {
      for (const f of left) rmSync(join(SNAPSHOTS, f));
      testInfo.annotations.push({ type: 'removed', description: left.join(', ') });
    } else {
      expect
        .soft(left, `images for states ${board}.html no longer has: delete them or run --update-snapshots`)
        .toEqual([]);
    }
    testInfo.annotations.push({ type: 'images', description: String(names.length) });
  });
}
