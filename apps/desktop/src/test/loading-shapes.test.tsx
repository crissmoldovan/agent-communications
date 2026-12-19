import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LoadingApp, LoadingBlock, LoadingCards, LoadingPanelRows, LoadingSections } from '../components/Loading.tsx';
import { ScreenState } from '../components/ScreenState.tsx';
import { COPY } from '../copy.ts';
import type { Loadable } from '../data.tsx';
import type { AppSettings, Call, Installation } from '../ipc.ts';
import { askFor } from '../navigation.tsx';
import { Runs, type WorkflowRuns } from '../screens/workflows/Runs.tsx';
import { scenarioBridge } from './active-work-bridge.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, type Fixture } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

/*
 * Skeletons (the owner, 2026-11-13: "we need skeletons everywhere things are being loaded, so it's much smoother"): while
 * a read is out, a placeholder in the shape of what comes stands where it will show, said once to a screen reader as
 * loading; when the read answers, it goes. Each screen test holds one read back, looks, lets it answer, and looks again.
 * All made up.
 */

const SLOW = { timeout: 30_000 };

/** The skeletons a container holds, by their slot. */
const skeletons = (container: ParentNode, slot: string): Element[] =>
  Array.from(container.querySelectorAll(`[data-slot="${slot}"]`));

/** Every placeholder said as loading, in `element`. */
const loadingIn = (element: HTMLElement) => within(element).queryAllByRole('status', { name: COPY.loading });

/** A bridge whose reads `held` names wait until `release` is called; every other read answers at once from `fixtures`. */
function holding(
  held: (call: Call) => boolean,
  fixtures: Partial<Record<Call['kind'], Fixture>> = {},
  installation: Installation = EXAMPLE_INSTALLATION,
  /** What answers every read, where not `fixtures`: a bridge of the test's own. */
  inner?: FakeBridge,
): { bridge: FakeBridge; release: () => void } {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const answers = inner ?? createFakeBridge({ installation: async () => installation }, fixtures);
  const bridge = createFakeBridge(
    {
      installation: async () => installation,
      cli: async (call) => {
        if (held(call)) await gate;
        return answers.cli(call);
      },
    },
    fixtures,
  );
  return { bridge, release: () => release() };
}

describe('The placeholders', () => {
  it('a block is lines of text, said once as loading, its shapes hidden from a screen reader', () => {
    const { container } = render(<LoadingBlock lines={4} />);
    const said = screen.getAllByRole('status');
    expect(said).toHaveLength(1);
    expect(said[0]?.getAttribute('aria-label')).toBe(COPY.loading);
    expect(said[0]?.getAttribute('data-slot')).toBe('loading-block');
    const shapes = container.querySelectorAll('[aria-hidden="true"]');
    expect(shapes).toHaveLength(4);
    // Nothing to read aloud but that it is loading.
    expect(said[0]?.textContent).toBe('');
  });

  it('a framed block stands in a panel of its own', () => {
    const { container } = render(<LoadingBlock framed />);
    const panel = container.querySelector('[data-slot="panel"]');
    expect(panel).not.toBeNull();
    expect(panel?.querySelector('[data-slot="loading-block"]')).not.toBeNull();
  });

  it("a panel's rows are its own rows, each ending as the rows that come do", () => {
    const { container, rerender } = render(<LoadingPanelRows rows={3} detail end="switch" />);
    const said = screen.getByRole('status', { name: COPY.loading });
    expect(said.getAttribute('data-slot')).toBe('loading-panel-rows');
    expect(skeletons(said, 'row')).toHaveLength(3);
    // A name and a line under it, and the switch: three shapes a row.
    expect(said.querySelectorAll('[aria-hidden="true"]')).toHaveLength(9);
    expect(said.querySelectorAll('.rounded-full')).toHaveLength(3);

    rerender(<LoadingPanelRows rows={2} end="none" padded={false} />);
    const bare = screen.getByRole('status', { name: COPY.loading });
    expect(skeletons(bare, 'row')).toEqual([]);
    expect(bare.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
  });

  it('cards are panels in a card’s shape, and a page of sections a heading over a panel each, each said once', () => {
    const cards = render(<LoadingCards cards={3} />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(skeletons(screen.getByRole('status'), 'panel')).toHaveLength(3);
    cards.unmount();

    render(<LoadingSections sections={4} lines={2} label="Reading the updates" />);
    const said = screen.getByRole('status', { name: 'Reading the updates' });
    expect(said.getAttribute('data-slot')).toBe('loading-sections');
    expect(skeletons(said, 'panel')).toHaveLength(4);
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('ScreenState shows the skeleton it is given while the read is out, a few lines when it is given none', () => {
    const loading: Loadable<string> = { state: 'loading' };
    const { container, rerender } = render(
      <ScreenState value={loading} loading={<LoadingCards />}>
        {(value: string) => <p>{value}</p>}
      </ScreenState>,
    );
    expect(skeletons(container, 'loading-cards')).toHaveLength(1);

    rerender(<ScreenState value={loading}>{(value: string) => <p>{value}</p>}</ScreenState>);
    expect(skeletons(container, 'loading-block')).toHaveLength(1);
    expect(screen.getByRole('status', { name: COPY.loading })).toBeTruthy();

    rerender(
      <ScreenState value={{ state: 'ready', value: 'acme' }} loading={<LoadingCards />}>
        {(value: string) => <p>{value}</p>}
      </ScreenState>,
    );
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('acme')).toBeTruthy();

    rerender(
      <ScreenState value={{ state: 'error', message: 'no answer' }} loading={<LoadingCards />}>
        {(value: string) => <p>{value}</p>}
      </ScreenState>,
    );
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('no answer');
  });
});

describe('The app starting', () => {
  it('draws the shell’s outline while it reads this Mac’s install, said once as loading', async () => {
    let answer: (installation: Installation) => void = () => {};
    const held = new Promise<Installation>((resolve) => {
      answer = resolve;
    });
    renderApp(createFakeBridge({ installation: () => held }));
    const outline = screen.getByRole('status', { name: COPY.loading });
    expect(outline.getAttribute('data-slot')).toBe('loading-app');
    // Its two columns, the sidebar's and the page's, are shapes only: a screen reader hears the status once.
    expect(Array.from(outline.children).map((column) => column.getAttribute('aria-hidden'))).toEqual(['true', 'true']);
    answer(EXAMPLE_INSTALLATION);
    await screen.findByRole('navigation', { name: 'Sections' });
    expect(document.querySelector('[data-slot="loading-app"]')).toBeNull();
  });

  it('is a placeholder on its own too', () => {
    render(<LoadingApp />);
    expect(screen.getByRole('status', { name: COPY.loading }).getAttribute('data-slot')).toBe('loading-app');
  });
});

describe('Overview', () => {
  it('a tile’s reading shows as a placeholder while read, and goes when the read answers', SLOW, async () => {
    const { bridge, release } = holding((call) => call.kind === 'approvalsPending');
    renderApp(bridge);
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    const tile = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-tile="Approvals waiting"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    await waitFor(() => expect(loadingIn(tile)).toHaveLength(1));
    // No reading yet, and no count of 0.
    expect(tile.querySelector('[data-slot="tile-reading"]')).toBeNull();
    release();
    await waitFor(() => expect(tile.querySelector('[data-slot="tile-reading"]')?.textContent).toBe('3'));
    expect(loadingIn(tile)).toEqual([]);
  });
});

describe('Active work', () => {
  it('its rows show in placeholder while the work is read, and the rows come in their place', SLOW, async () => {
    const scenario = scenarioBridge();
    const held = holding(
      (call) => call.kind === 'eventsMessagesList',
      {},
      { ...EXAMPLE_INSTALLATION, version: '0.37.0' },
      scenario,
    );
    renderApp(held.bridge, { screen: 'active-work' });
    await screen.findByRole('heading', { level: 1, name: 'Active work' });
    await waitFor(() => expect(skeletons(document, 'rows-skeleton').length).toBeGreaterThan(0));
    expect(document.querySelector('li[data-work]')).toBeNull();
    held.release();
    await waitFor(() => expect(document.querySelector('li[data-work]')).not.toBeNull());
    expect(skeletons(document, 'rows-skeleton')).toEqual([]);
  });
});

describe('Approvals', () => {
  it('waiting approvals show as rows in placeholder until the list answers', SLOW, async () => {
    const { bridge, release } = holding((call) => call.kind === 'approvalsPending');
    renderApp(bridge, { screen: 'approvals' });
    await screen.findByRole('heading', { level: 1, name: 'Approvals' });
    const main = screen.getByRole('main');
    await waitFor(() => expect(skeletons(main, 'rows-skeleton')).toHaveLength(1));
    release();
    await waitFor(() => expect(skeletons(main, 'rows-skeleton')).toEqual([]));
    expect(within(main).getByRole('list', { name: 'Waiting' })).toBeTruthy();
    expect(loadingIn(main)).toEqual([]);
  });
});

describe('Your agents', () => {
  it('its part shows as a titled panel in placeholder while the label is read', SLOW, async () => {
    const { bridge, release } = holding(
      (call) => call.kind === 'label',
      {},
      { ...EXAMPLE_INSTALLATION, version: '0.34.0' },
    );
    askFor({ screen: 'agent', part: 'people' });
    renderApp(bridge, { screen: 'agent' });
    const main = await screen.findByRole('main');
    await waitFor(() => expect(skeletons(main, 'loading-sections')).toHaveLength(1));
    release();
    await waitFor(() => expect(skeletons(main, 'loading-sections')).toEqual([]));
    expect(loadingIn(main)).toEqual([]);
  });
});

describe('Updates', () => {
  it('its sections show as headings over panels in placeholder while the status is read', SLOW, async () => {
    const { bridge, release } = holding((call) => call.kind === 'updateStatus');
    renderApp(bridge, { screen: 'updates' });
    // Settings' Updates part (screens rework design §4).
    await screen.findByRole('heading', { level: 2, name: 'Updates' });
    const main = screen.getByRole('main');
    await waitFor(() => expect(skeletons(main, 'loading-sections')).toHaveLength(1));
    expect(skeletons(main, 'loading-sections')[0]?.querySelectorAll('[data-slot="panel"]')).toHaveLength(4);
    release();
    expect(await within(main).findByRole('region', { name: 'Versions' })).toBeTruthy();
    expect(skeletons(main, 'loading-sections')).toEqual([]);
    expect(loadingIn(main)).toEqual([]);
  });
});

describe('Doctor', () => {
  it('a product’s checks show as rows in placeholder while its doctor runs, then its checks', SLOW, async () => {
    const { bridge, release } = holding((call) => call.kind === 'doctor' && call.product === 'slack');
    askFor({ screen: 'doctor', part: 'slack' });
    renderApp(bridge, { screen: 'doctor' });
    const part = await screen.findByRole('region', { name: 'Slack' }, SLOW);
    await waitFor(() => expect(skeletons(part, 'loading-panel-rows')).toHaveLength(1));
    release();
    await waitFor(() => expect(skeletons(part, 'loading-panel-rows')).toEqual([]));
    expect(loadingIn(part)).toEqual([]);
  });
});

describe('Settings', () => {
  it(
    'General shows Start at login as a row in placeholder until the settings are read, then its switch',
    SLOW,
    async () => {
      let openSettings: () => void = () => undefined;
      const settingsRead = new Promise<void>((resolve) => {
        openSettings = resolve;
      });
      const answers = createFakeBridge();
      const bridge = createFakeBridge({
        getSettings: async (): Promise<AppSettings> => {
          await settingsRead;
          return answers.getSettings();
        },
      });
      askFor({ screen: 'settings', section: 'general' });
      renderApp(bridge, { screen: 'settings' });
      await screen.findByRole('heading', { level: 1, name: 'Settings' });
      const general = await screen.findByRole('region', { name: 'General' });
      expect(skeletons(general, 'loading-panel-rows')).toHaveLength(1);
      expect(within(general).queryByRole('switch')).toBeNull();
      openSettings();
      await waitFor(() => expect(skeletons(general, 'loading-panel-rows')).toEqual([]));
      expect(within(general).getByRole('switch')).toBeTruthy();
    },
  );
});

describe('A workflow’s runs', () => {
  it('show as rows in placeholder while they are read, then the runs', () => {
    const loading: WorkflowRuns = { state: 'loading' };
    const { container, rerender } = render(<Runs runs={loading} onOpen={() => undefined} />);
    expect(skeletons(container, 'loading-panel-rows')).toHaveLength(1);
    expect(within(container as HTMLElement).getByRole('status', { name: COPY.loading })).toBeTruthy();
    rerender(<Runs runs={{ state: 'ready', runs: [] }} onOpen={() => undefined} />);
    expect(skeletons(container, 'loading-panel-rows')).toEqual([]);
    expect(within(container as HTMLElement).queryByRole('status', { name: COPY.loading })).toBeNull();
  });
});
