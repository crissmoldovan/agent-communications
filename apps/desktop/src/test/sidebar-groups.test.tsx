import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SECTION_GROUPS, SECTIONS } from '../copy.ts';
import { COG_COPY } from '../screens/tenant/WorkspaceCog.tsx';
import { createFakeBridge } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

/*
 * The sidebar (screens rework design 2026-11-16, §4 and S3): the sections in five groups, each a `Sidebar.Section` under
 * its caption, Settings last in This Mac. No Workspace row: the workspace's settings are behind the cog beside the
 * switcher. Your agents, Updates and Doctor are Settings' parts; the Queue is Active work's; Judges is the workspace's
 * AI part. A section new in this release says New until its screen has been opened.
 */

const SLOW = { timeout: 30_000 };

/** The groups the spec's §4 names, each with its screens' labels in order. */
const GROUPS: readonly { label: string; items: readonly string[] }[] = [
  { label: 'Today', items: ['Overview', 'Active work', 'Approvals'] },
  { label: 'Conversations', items: ['Messages', 'People'] },
  { label: 'Automations', items: ['Workflows', 'Deliveries'] },
  { label: 'Agents', items: ['Projects', 'Tools for agents', 'Activity'] },
  { label: 'This Mac', items: ['AI accounts', 'Settings'] },
];

/** Each section of the sidebar: its caption, and its items' names as their labels hold them (not a badge beside). */
function drawnGroups(navigation: HTMLElement): { label: string | null; items: string[] }[] {
  return Array.from(navigation.querySelectorAll<HTMLElement>('[data-slot="sidebar-section"]')).map((section) => ({
    label: section.querySelector('[data-slot="sidebar-section-label"]')?.textContent?.trim() ?? null,
    items: Array.from(section.querySelectorAll('[data-slot="sidebar-item-label"]')).map(
      (label) => label.textContent?.trim() ?? '',
    ),
  }));
}

/** A section's row, by its name, with or without the New beside it. */
function row(navigation: HTMLElement, name: string): HTMLElement {
  return within(navigation).getByRole('button', { name: new RegExp(`^${name}( ?New)?$`) });
}

const isNew = (element: HTMLElement): boolean => element.querySelector('[data-slot="new-tag"]') !== null;

describe('The grouped sidebar', () => {
  it('SECTION_GROUPS holds the groups in order, and SECTIONS is them flattened', () => {
    expect(SECTION_GROUPS.map((group) => ({ label: group.label, items: group.sections.map((s) => s.label) }))).toEqual(
      GROUPS,
    );
    expect(SECTIONS).toEqual(SECTION_GROUPS.flatMap((group) => group.sections));
    // Every screen is in one group only, and none of the screens that moved has a row.
    const screens = SECTIONS.map((section) => section.screen);
    expect(new Set(screens).size).toBe(screens.length);
    for (const moved of ['workspace', 'accounts', 'agent', 'updates', 'doctor', 'search'])
      expect(screens).not.toContain(moved);
  });

  it('draws Today, Conversations, Automations, Agents and This Mac, in order, under the cog', SLOW, async () => {
    renderApp(createFakeBridge());
    const navigation = await screen.findByRole('navigation', { name: 'Sections' });
    // The fold is a round button on the sidebar's edge, not a row in it (the owner, 2026-11-14). No foot: Appearance is
    // Settings' alone. The cog sits at the top, in the switcher's row, before every group.
    expect(drawnGroups(navigation)).toEqual(GROUPS.map((group) => ({ label: group.label, items: [...group.items] })));
    const cog = within(navigation).getByRole('button', { name: COG_COPY.noWorkspaces });
    expect(cog.closest('[data-slot="switcher-row"]')).not.toBeNull();
    // No section row for the workspace: the cog is its way in.
    const rows = Array.from(navigation.querySelectorAll('[data-slot="sidebar-item-label"]')).map((label) =>
      label.textContent?.trim(),
    );
    expect(rows.filter((name) => name?.startsWith('Workspace'))).toEqual([]);
  });

  it('Accounts, the screen older links name, opens the workspace’s settings and lights the cog', SLOW, async () => {
    renderApp(createFakeBridge(), { screen: 'accounts' });
    const navigation = await screen.findByRole('navigation', { name: 'Sections' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Workspace' })).toBeTruthy();
    expect(within(navigation).getByRole('button', { name: COG_COPY.noWorkspaces }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(navigation.querySelector('[data-slot="sidebar-item"][aria-current="page"]')).toBeNull();
  });

  it('each item opens its screen and is marked current; Search lights Messages', SLOW, async () => {
    renderApp(createFakeBridge(), { screen: 'search' });
    const navigation = await screen.findByRole('navigation', { name: 'Sections' });
    expect(row(navigation, 'Messages').getAttribute('aria-current')).toBe('page');
    fireEvent.click(within(navigation).getByRole('button', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
    expect(within(navigation).getByRole('button', { name: 'Settings' }).getAttribute('aria-current')).toBe('page');
    expect(row(navigation, 'Messages').getAttribute('aria-current')).toBeNull();
  });
});

describe('"New" beside a section (S3)', () => {
  it('clears once its screen has been opened, and stays cleared the next time the app opens', SLOW, async () => {
    const first = renderApp(createFakeBridge());
    const navigation = await screen.findByRole('navigation', { name: 'Sections' });
    const news = SECTIONS.filter((section) => section.isNew === true).map((section) => section.label);
    expect(news.length).toBeGreaterThan(1);
    for (const label of news) expect(isNew(row(navigation, label))).toBe(true);
    // A section that is not new never says it.
    expect(isNew(row(navigation, 'Approvals'))).toBe(false);
    fireEvent.click(row(navigation, 'People'));
    await waitFor(() => expect(isNew(row(navigation, 'People'))).toBe(false));
    // The others still say New.
    expect(isNew(row(navigation, 'Messages'))).toBe(true);
    first.unmount();
    renderApp(createFakeBridge());
    const again = await screen.findByRole('navigation', { name: 'Sections' });
    expect(isNew(row(again, 'People'))).toBe(false);
    expect(isNew(row(again, 'Messages'))).toBe(true);
  });

  it('a screen opened through a link that names it clears its New too: Search is Messages’', SLOW, async () => {
    renderApp(createFakeBridge(), { screen: 'search' });
    const navigation = await screen.findByRole('navigation', { name: 'Sections' });
    await waitFor(() => expect(isNew(row(navigation, 'Messages'))).toBe(false));
  });

  it('the icon rail shows none', SLOW, async () => {
    window.localStorage.setItem('agent-comms.nav-rail', 'icons');
    renderApp(createFakeBridge());
    const navigation = await screen.findByRole('navigation', { name: 'Sections' });
    await waitFor(() =>
      expect(navigation.closest('[data-collapsed]') ?? navigation.hasAttribute('data-collapsed')).toBeTruthy(),
    );
    expect(navigation.querySelector('[data-slot="new-tag"]')).toBeNull();
  });

  it('works without storage: the tags show, and opening a screen still clears its own', SLOW, async () => {
    const original = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    Storage.prototype.getItem = () => {
      throw new Error('refused');
    };
    Storage.prototype.setItem = () => {
      throw new Error('refused');
    };
    try {
      renderApp(createFakeBridge());
      const navigation = await screen.findByRole('navigation', { name: 'Sections' });
      expect(isNew(row(navigation, 'People'))).toBe(true);
      fireEvent.click(row(navigation, 'People'));
      await waitFor(() => expect(isNew(row(navigation, 'People'))).toBe(false));
    } finally {
      Storage.prototype.getItem = original;
      Storage.prototype.setItem = set;
    }
  });
});
