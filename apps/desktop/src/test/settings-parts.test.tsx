import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Installation } from '../ipc.ts';
import { askFor } from '../navigation.tsx';
import { FIRST_RUN_COPY } from '../screens/FirstRun.tsx';
import { SETTINGS_COPY, SETTINGS_HELP } from '../screens/Settings.tsx';
import { SEARCH_KIDS } from '../screens/search/SearchSettings.tsx';
import { APPEARANCE_COPY, APPEARANCE_HELP } from '../screens/settings/AppearancePart.tsx';
import { LOOKS, STORAGE_KEY } from '../theme.ts';
import { createFakeBridge, EVENT_SERVICE, EXAMPLE_INSTALLATION, ok } from './fake-bridge.ts';
import statusOn from './fixtures/search-status.on.json';
import taking from './fixtures/taking.json';
import { renderApp } from './render.tsx';

/*
 * Settings, one part at a time (sub-navigation design 2026-11-11, board `Settings`): the new Appearance part, which picks
 * with the sidebar menu's own setters; what the rail says of each part; and Search on this Mac's own sections, listed
 * under it while it is open. Against the fake bridge, with made-up names only.
 */

const SLOW = { timeout: 30_000 };

const html = document.documentElement;
/** What the provider has stamped for an axis: on its own element, or on `<html>`, where the font pairing lives. */
const stamped = (axis: string): string | null =>
  document.querySelector('[data-cue-root]')?.getAttribute(axis) ?? html.getAttribute(axis);

async function rail(): Promise<HTMLElement> {
  return screen.findByRole('navigation', { name: SETTINGS_COPY.rail });
}

async function appearance(): Promise<HTMLElement> {
  askFor({ screen: 'settings', section: 'appearance' });
  renderApp(createFakeBridge(), { screen: 'settings' });
  return screen.findByRole('region', { name: APPEARANCE_COPY.title });
}

afterEach(() => {
  for (const axis of ['data-theme', 'data-density', 'data-mode', 'data-font', 'data-style', 'data-paint']) {
    html.removeAttribute(axis);
  }
});

describe('Settings → Appearance', () => {
  it('each choice changes the look at once', SLOW, async () => {
    const part = await appearance();
    // The part is its choices: no note beside its name, no line under a theme, a density or the panel (screen text
    // design T1, T3). What they said is in Settings' help, under Appearance.
    expect(part.querySelector('[data-slot="part-heading"]')?.textContent).toBe(APPEARANCE_COPY.title);
    expect(within(part).queryByText(/On this Mac only/u)).toBeNull();
    expect(within(part).queryByText(/Appearance menu at the foot/u)).toBeNull();
    expect(SETTINGS_HELP.sections).toContain(APPEARANCE_HELP);
    expect(APPEARANCE_HELP.lines.join(' ')).toContain('On this Mac only');
    const soft = within(part).getByRole('button', { name: /^Soft/ });
    expect(soft.textContent).toBe('Soft');
    expect(soft.getAttribute('aria-pressed')).toBe('true');

    // A theme brings its look: cue, named Black and white (the owner, 2026-11-13), its own pairing, set and pack.
    fireEvent.click(within(part).getByRole('button', { name: /^Black and white/ }));
    await waitFor(() => expect(stamped('data-theme')).toBe('cue'));
    expect(stamped('data-paint')).toBe(LOOKS.cue.paint);
    expect(html.getAttribute('data-font')).toBe(LOOKS.cue.font);
    expect(
      within(part)
        .getByRole('button', { name: /^Black and white/ })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    // The typeface is soft's alone.
    expect(within(part).queryByRole('group', { name: APPEARANCE_COPY.typeface })).toBeNull();
    // The rail says the theme worn.
    expect(within(await rail()).getByRole('button', { name: /^Appearance\s*Black and white$/ })).toBeTruthy();

    // Light or dark.
    fireEvent.click(
      within(within(part).getByRole('group', { name: APPEARANCE_COPY.mode })).getByRole('button', { name: 'Dark' }),
    );
    await waitFor(() => expect(stamped('data-mode')).toBe('dark'));

    // Density: the rung chosen, with nothing beneath it.
    fireEvent.click(
      within(within(part).getByRole('group', { name: APPEARANCE_COPY.density })).getByRole('button', {
        name: 'Largest',
      }),
    );
    await waitFor(() => expect(stamped('data-density')).toBe('ultra-large'));
    expect(part.querySelector('[data-slot="density-say"]')).toBeNull();

    // Soft again, then SF Pro: remembered for soft, as the menu remembers it.
    fireEvent.click(within(part).getByRole('button', { name: /^Soft/ }));
    await waitFor(() => expect(stamped('data-theme')).toBe('soft'));
    const faces = await within(part).findByRole('group', { name: APPEARANCE_COPY.typeface });
    fireEvent.click(within(faces).getByRole('button', { name: 'SF Pro' }));
    await waitFor(() => expect(html.getAttribute('data-font')).toBe('apple'));
    fireEvent.click(within(part).getByRole('button', { name: /^Terminal/ }));
    await waitFor(() => expect(stamped('data-theme')).toBe('terminal'));
    fireEvent.click(within(part).getByRole('button', { name: /^Soft/ }));
    await waitFor(() => expect(html.getAttribute('data-font')).toBe('apple'));

    // Kept by the provider, under the one key the pre-paint script reads.
    const kept = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    expect(kept).toMatchObject({ theme: 'soft', mode: 'dark', density: 'ultra-large', font: 'apple' });
  });

  it('is the one place for the look: the sidebar has no Appearance menu', SLOW, async () => {
    const part = await appearance();
    fireEvent.click(within(part).getByRole('button', { name: /^Terminal/ }));
    await waitFor(() => expect(stamped('data-theme')).toBe('terminal'));
    expect(
      within(screen.getByRole('navigation', { name: 'Sections' })).queryByRole('button', { name: 'Appearance' }),
    ).toBeNull();
  });

  it('its sample is made up and not a control', SLOW, async () => {
    const part = await appearance();
    const sample = part.querySelector<HTMLElement>('[data-slot="appearance-sample"]');
    expect(sample?.textContent).toContain('acme/gmail');
    expect(sample?.hasAttribute('inert')).toBe(true);
  });
});

describe('Settings’ rail says how each part stands', () => {
  it('the event service On, and Search; no Taking messages, which lives on each account (S2)', SLOW, async () => {
    const installation: Installation = { ...EXAMPLE_INSTALLATION, version: '0.35.0' };
    const base = createFakeBridge({ installation: async () => installation }, { version: '0.35.0', taking });
    const bridge = createFakeBridge({
      installation: async () => installation,
      eventServiceState: async () => EVENT_SERVICE.running,
      cli: async (call) =>
        call.kind === 'eventsStatus'
          ? ok({ owner: 'running', enabled: true, paused: false })
          : call.kind === 'searchStatus'
            ? ok(statusOn)
            : base.cli(call),
    });
    renderApp(bridge, { screen: 'settings' });
    const parts = await rail();
    await waitFor(() => expect(within(parts).getByRole('button', { name: /^Event service\s*On$/ })).toBeTruthy());
    await waitFor(() => expect(within(parts).getByRole('button', { name: /^Search on this Mac\s*On$/ })).toBeTruthy());
    expect(within(parts).queryByRole('button', { name: /^Taking messages/ })).toBeNull();
    expect(parts.querySelector('[data-part="event-service"] .bg-ok')).not.toBeNull();
  });

  it('the event service Stopped, with a red dot, when it does not run', SLOW, async () => {
    renderApp(createFakeBridge({ eventServiceState: async () => EVENT_SERVICE.stopped }), { screen: 'settings' });
    const parts = await rail();
    await waitFor(() => expect(within(parts).getByRole('button', { name: /^Event service\s*Stopped$/ })).toBeTruthy());
    expect(parts.querySelector('[data-part="event-service"] .bg-danger')).not.toBeNull();
  });

  it('before anything is installed: General, Appearance and Folders, and no CLI call', SLOW, async () => {
    const bridge = createFakeBridge({
      installation: async () => ({ ...EXAMPLE_INSTALLATION, installed: false, version: null, present: [] }),
    });
    renderApp(bridge);
    fireEvent.click(await screen.findByRole('button', { name: FIRST_RUN_COPY.folders }));
    const parts = await rail();
    expect(Array.from(parts.querySelectorAll('[data-part]')).map((item) => item.getAttribute('data-part'))).toEqual([
      'general',
      'appearance',
      'folders',
    ]);
    expect(bridge.calls.filter((call) => call.command === 'cli')).toEqual([]);
  });
});

describe('Settings → Search on this Mac, its own sections', () => {
  const scrollIntoView = vi.fn();
  beforeEach(() => {
    scrollIntoView.mockClear();
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  afterEach(() => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('are listed under it while it is open, in the board’s order, and each goes to its section', SLOW, async () => {
    const installation: Installation = { ...EXAMPLE_INSTALLATION, version: '0.35.0' };
    const base = createFakeBridge({ installation: async () => installation });
    const bridge = createFakeBridge({
      installation: async () => installation,
      cli: async (call) => (call.kind === 'searchStatus' ? ok(statusOn) : base.cli(call)),
    });
    renderApp(bridge, { screen: 'settings' });
    const parts = await rail();
    expect(within(parts).queryByRole('button', { name: 'Accounts it keeps' })).toBeNull();
    // A link from Search or People opens the part, while Settings is open too.
    act(() => askFor({ screen: 'settings', section: 'search' }));
    const search = await screen.findByRole('region', { name: 'Search on this Mac' });
    await within(search).findByRole('switch', { name: 'Search on this Mac' });
    const kids = Array.from(parts.querySelectorAll<HTMLElement>('[data-part-kid]'));
    expect(kids.map((kid) => kid.textContent)).toEqual(SEARCH_KIDS.map((kid) => kid.name));
    // The sections, in the same order on the page; Delete everything is last.
    const sections = SEARCH_KIDS.map((kid) => document.getElementById(kid.id));
    for (const [index, section] of sections.entries()) {
      expect(section, SEARCH_KIDS[index]?.id).not.toBeNull();
      if (index > 0) {
        expect(
          (sections[index - 1] as HTMLElement).compareDocumentPosition(section as HTMLElement) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
    }
    expect(within(sections.at(-1) as HTMLElement).getByRole('button', { name: 'Delete everything…' })).toBeTruthy();
    fireEvent.click(within(parts).getByRole('button', { name: 'Where it’s kept' }));
    expect(scrollIntoView.mock.contexts).toContain(document.getElementById('s-where'));
    expect(document.activeElement).toBe(document.getElementById('s-where'));
  });
});

describe('the rails carry their title (boards `settings.html`, `workspace-settings.html`)', () => {
  it('Settings’ rail has “Settings” and its ⓘ at its top, and the page only the part’s title', SLOW, async () => {
    renderApp(createFakeBridge(), { screen: 'settings' });
    const parts = await rail();
    const head = parts.querySelector<HTMLElement>('[data-slot="rail-head"]');
    expect(head).not.toBeNull();
    expect(within(head as HTMLElement).getByRole('heading', { level: 1 }).textContent).toBe('Settings');
    expect(within(head as HTMLElement).getByRole('button', { name: 'About this page' })).toBeTruthy();
    // One title for the screen: the page shows no “Settings” above the part's own.
    expect(screen.getAllByRole('heading', { level: 1, name: 'Settings' })).toHaveLength(1);
    const page = document.querySelector<HTMLElement>('[data-slot="page-shell"]');
    expect(page?.querySelector('[data-slot="page-shell-header"] h1')).toBeFalsy();
    expect(await screen.findByRole('heading', { level: 2, name: SETTINGS_COPY.general })).toBeTruthy();
  });
});
