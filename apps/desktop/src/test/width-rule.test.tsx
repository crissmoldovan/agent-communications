import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { type Screen, SECTIONS } from '../copy.ts';
import type { Call, CliResult, Installation } from '../ipc.ts';
import { askFor } from '../navigation.tsx';
import { PEOPLE_COPY } from '../screens/search/copy.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, ok } from './fake-bridge.ts';
import activityItems from './fixtures/activity-items.json';
import searchPeople from './fixtures/search-people.json';
import searchPerson from './fixtures/search-person.json';
import statusOn from './fixtures/search-status.on.json';
import { renderApp } from './render.tsx';

/*
 * One width rule (0.37 test round 3, spec §5.4): every screen is left-aligned and fills the window; text and forms —
 * Updates and a single item's detail — keep the reading measure, from the left. No page's content is centred. Settings
 * fills the window since its parts have a rail beside them (sub-navigation design, 2026-11-11): each part keeps a
 * reading measure of its own.
 */

const SLOW = { timeout: 60_000 };

/** The screens that read: Updates. Every other is full. */
const READING: ReadonlySet<Screen> = new Set(['updates']);

/** The page's frame, and its body, once the page's heading is there. */
async function frameOf(title: string | RegExp): Promise<{ shell: HTMLElement; body: HTMLElement }> {
  await screen.findByRole('heading', { level: 1, name: title }, { timeout: 10_000 });
  // A list's rows are read first: a list that turns out empty, or unread, gives its heading back to the page (L6).
  await waitFor(() => expect(document.querySelector('[data-slot="rows-skeleton"], [aria-busy="true"]')).toBeNull(), {
    timeout: 10_000,
  });
  const heading = await screen.findByRole('heading', { level: 1, name: title }, { timeout: 10_000 });
  // A list beside its detail draws the screen's heading at the list's top (the owner, 2026-11-14): the page is then the
  // frame that gave it up.
  const shell =
    heading.closest<HTMLElement>('[data-slot="page-shell"]') ??
    document.querySelector<HTMLElement>('[data-slot="page-shell"][data-head="list"]');
  const body = shell?.querySelector<HTMLElement>(':scope > [data-slot="page-body"]') ?? null;
  if (shell === null || body === null) throw new Error(`no page frame for ${String(title)}`);
  return { shell, body };
}

/** Whether an element's classes centre it, or cap it, by name. */
const centred = (element: HTMLElement): boolean => element.className.split(/\s+/).includes('mx-auto');
const capped = (element: HTMLElement): boolean => /(?:^|\s)max-w-/.test(element.className);

describe('One width rule', () => {
  for (const { screen: name, label } of SECTIONS) {
    const width = READING.has(name) ? 'reading' : 'full';
    it(`${label}: left-aligned, ${width}`, SLOW, async () => {
      renderApp(createFakeBridge(), { screen: name });
      const { shell, body } = await frameOf(name === 'connections' ? 'Tools for agents' : label);
      expect(shell.getAttribute('data-width')).toBe(width);
      // Never centred: neither the frame nor its body.
      expect(centred(shell), 'frame').toBe(false);
      expect(centred(body), 'body').toBe(false);
      // The frame itself caps nothing; only a reading page's body keeps the measure.
      expect(capped(shell), 'frame').toBe(false);
      expect(capped(body), 'body').toBe(width === 'reading');
      if (width === 'reading') expect(body.className).toContain('max-w-(--cue-measure-narrow)');
    });
  }

  it('Overview, the workspace’s settings, Approvals and Settings fill the window', SLOW, async () => {
    // Your agents and Doctor are Settings' parts (screens rework design §4): Settings fills the window.
    for (const [name, title] of [
      ['overview', 'Overview'],
      ['workspace', 'Workspace'],
      ['approvals', 'Approvals'],
      ['agent', 'Settings'],
      ['doctor', 'Settings'],
    ] as const) {
      const view = renderApp(createFakeBridge(), { screen: name });
      const { shell, body } = await frameOf(title);
      expect(shell.getAttribute('data-width'), name).toBe('full');
      expect(capped(body), name).toBe(false);
      view.unmount();
    }
  });

  it(
    "a single item's detail — one person's page, beside the list — keeps the reading measure, from the left",
    SLOW,
    async () => {
      const installation: Installation = { ...EXAMPLE_INSTALLATION, version: '0.35.0' };
      const base = createFakeBridge({ installation: async () => installation });
      const answers: Partial<Record<Call['kind'], () => CliResult>> = {
        searchStatus: () => ok(statusOn),
        searchPeople: () => ok(searchPeople),
        searchPerson: () => ok(searchPerson),
        activityItems: () => ok({ items: activityItems.items }),
        approvalsFinished: () => ok([]),
      };
      const bridge: FakeBridge = createFakeBridge({
        installation: async () => installation,
        cli: async (call) => answers[call.kind]?.() ?? base.cli(call),
      });
      askFor({ screen: 'people', person: 'p_K19FVJ41QS08HPWN3XC3RQ2K7B' });
      renderApp(bridge, { screen: 'people' });
      // The screen's frame fills the window, with the list beside it; the person's page keeps the reading measure.
      const { shell } = await frameOf(PEOPLE_COPY.title);
      expect(shell.getAttribute('data-width')).toBe('full');
      const page = await waitFor(() => {
        const found = shell.querySelector<HTMLElement>('[data-slot="person-page"]');
        if (found === null) throw new Error('no person page');
        return found;
      });
      expect(page.className).toContain('max-w-(--cue-measure-narrow)');
      expect(centred(page)).toBe(false);
      expect(centred(shell)).toBe(false);
      expect(document.querySelector('[data-slot="screen-list"] li[data-person]')).not.toBeNull();
    },
  );

  it('no page of the app is centred, in the source: PageShell is used only through the frames', async () => {
    const sources = import.meta.glob('../**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<
      string,
      string
    >;
    // The glob reads the app's own pages, the frames among them.
    expect(Object.keys(sources)).toContain('../screens/Screen.tsx');
    expect(/<PageShell\b/.test(sources['../screens/Screen.tsx'] ?? '')).toBe(true);
    // Describe it's start page and its conversation while it is the page are one centred column inside the editor's
    // workspace, not a page's frame (0.37 round 4 §1.1, the owner's words: "a big central 'Describe your workflow'").
    const centredColumns = new Set([
      '../screens/workflows/conversation/Start.tsx',
      '../screens/workflows/conversation/Conversation.tsx',
      // What was seen stands in the start page's place, in its column, before Describe it starts (hand-over design
      // 2026-11-22 §5, board `workflows-discover-handover.html`).
      '../screens/workflows/conversation/WhatWasSeen.tsx',
    ]);
    const offenders = Object.entries(sources)
      .filter(([path]) => !path.includes('/test/') && path !== '../screens/Screen.tsx' && !centredColumns.has(path))
      .filter(([, text]) => /<PageShell\b/.test(text) || /\bmx-auto\b/.test(text))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});
