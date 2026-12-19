import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Call } from '../ipc.ts';
import { ACTIVE_WORK_COPY } from '../screens/ActiveWork.tsx';
import { OVERVIEW_COPY } from '../screens/Overview.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import { scenarioBridge } from './active-work-bridge.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, FIXTURES } from './fake-bridge.ts';
import approvalsPending from './fixtures/approvals-pending.populated.json';
import { renderApp } from './render.tsx';

/*
 * Overview (screens rework design 2026-11-16, §6; board `overview.html`): tiles that open their lists, each saying its
 * list's own number (W4); the set-up strip while something is left; Needs a look only when something is wrong. Against
 * the fake bridge and made-up work: nothing runs, and nothing reaches a CLI, Gmail or Slack.
 */

const SLOW = { timeout: 30_000 };

afterEach(() => {
  localStorage.clear();
});

/** A tile, once it says its number. */
async function tile(label: string, reading?: string): Promise<HTMLElement> {
  return await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-tile="${label}"]`);
    expect(found).not.toBeNull();
    if (reading !== undefined) expect(found?.querySelector('[data-slot="tile-reading"]')?.textContent).toBe(reading);
    return found as HTMLElement;
  }, SLOW);
}

const sub = (element: HTMLElement) => element.querySelector('[data-slot="tile-sub"]')?.textContent ?? null;

const cliKinds = (bridge: FakeBridge): Call['kind'][] =>
  bridge.calls.filter((call) => call.command === 'cli').map((call) => (call.args as Call).kind);

describe('Overview’s tiles', () => {
  it('Approvals waiting, Waiting for you and In progress, each its list’s own number', SLOW, async () => {
    renderApp(scenarioBridge({ approvalsPending }));
    await screen.findByRole('heading', { level: 1, name: OVERVIEW_COPY.title });
    const tiles = await waitFor(() => {
      const found = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="overview-tile"]'));
      expect(found).toHaveLength(3);
      return found;
    });
    expect(tiles.map((each) => each.dataset.tile)).toEqual([
      OVERVIEW_COPY.approvals,
      OVERVIEW_COPY.waiting,
      OVERVIEW_COPY.progress,
    ]);
    await tile(OVERVIEW_COPY.approvals, String(approvalsPending.length));
    expect(sub(await tile(OVERVIEW_COPY.waiting, '5'))).toBe('4 open · 1 nobody took');
    expect(sub(await tile(OVERVIEW_COPY.progress, '6'))).toBe(OVERVIEW_COPY.working(1));
    // No Queue tile, no version tile, no event service tile: the board's three.
    expect(screen.queryByText('Queue')).toBeNull();
  });

  it('nothing waiting: each tile says 0 and what that means', SLOW, async () => {
    renderApp(
      scenarioBridge({
        approvalsPending: [],
        eventsMessagesList: { messages: [], next: null },
        activityItems: { items: {} },
        takesList: { since: null, takes: [] },
        queueList: { items: [], more: false },
        queueCounts: { open: 0, done: 0, dismissed: 0, byRule: [] },
      }),
    );
    expect(sub(await tile(OVERVIEW_COPY.approvals, '0'))).toBe(OVERVIEW_COPY.nothingYes);
    expect(sub(await tile(OVERVIEW_COPY.waiting, '0'))).toBe(OVERVIEW_COPY.nothingWaits);
    expect(sub(await tile(OVERVIEW_COPY.progress, '0'))).toBe(OVERVIEW_COPY.nothingRunning);
  });

  it('each tile opens its list: Approvals, and Active work at Waiting for you and at In progress', SLOW, async () => {
    renderApp(scenarioBridge());
    fireEvent.click(await tile(OVERVIEW_COPY.approvals, '0'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Approvals' })).toBeTruthy();
    const navigation = screen.getByRole('navigation', { name: 'Sections' });
    const label = () =>
      document.querySelector('[data-slot="list-controls"] [data-slot="menu-button-label"]')?.textContent ?? null;
    for (const [name, shows] of [
      [OVERVIEW_COPY.waiting, 'Waiting for you'],
      [OVERVIEW_COPY.progress, 'In progress · 24 hours'],
    ] as const) {
      fireEvent.click(within(navigation).getByRole('button', { name: 'Overview' }));
      fireEvent.click(await tile(name));
      expect(await screen.findByRole('heading', { level: 1, name: ACTIVE_WORK_COPY.title })).toBeTruthy();
      await waitFor(() => expect(label()).toBe(shows), SLOW);
    }
  });

  it('without the event service: Approvals alone, and nothing of the event service is asked', SLOW, async () => {
    const bridge = createFakeBridge({
      installation: async () => ({ ...EXAMPLE_INSTALLATION, present: ['core', 'gmail', 'slack'] }),
    });
    renderApp(bridge);
    await tile(OVERVIEW_COPY.approvals);
    expect(document.querySelectorAll('[data-slot="overview-tile"]')).toHaveLength(1);
    expect(cliKinds(bridge)).not.toContain('queueCounts');
    expect(cliKinds(bridge)).not.toContain('eventsMessagesList');
  });

  it('an older event service: Waiting for you says what it needs, and no In progress', SLOW, async () => {
    renderApp(
      createFakeBridge(
        { installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.29.0' }) },
        { version: '0.29.0' },
      ),
    );
    const waiting = await tile(OVERVIEW_COPY.waiting);
    await waitFor(() =>
      expect(within(waiting).getByRole('alert').textContent).toBe('Needs 0.30.0 or later; this machine has 0.29.0.'),
    );
    expect(document.querySelector(`[data-tile="${OVERVIEW_COPY.progress}"]`)).toBeNull();
  });
});

describe('the set-up strip', () => {
  it('while something is left in the workspace: how far it is, its next step, and Open settings', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    renderApp(
      scenarioBridge({
        eventsAiList: { accounts: [] },
        judgeRoutes: { routes: [] },
        eventsLinearList: { connections: [] },
      }),
    );
    const strip = await screen.findByRole('region', { name: OVERVIEW_COPY.setUp('Acme Studio', 1, 3) }, SLOW);
    expect(within(strip).getByRole('button', { name: OVERVIEW_COPY.setUpJudging })).toBeTruthy();
    fireEvent.click(within(strip).getByRole('button', { name: OVERVIEW_COPY.openSettings }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Acme Studio' }, SLOW)).toBeTruthy();
  });

  it('an older core, with no workspaces, has none', SLOW, async () => {
    renderApp(createFakeBridge());
    await screen.findByRole('heading', { level: 1, name: OVERVIEW_COPY.title });
    await tile(OVERVIEW_COPY.approvals);
    expect(document.querySelector('[data-slot="set-up-strip"]')).toBeNull();
  });
});

describe('Needs a look', () => {
  it(
    'shows only what is wrong: a part with a warning, and a release to install, each opening its Settings part',
    SLOW,
    async () => {
      renderApp(createFakeBridge());
      const look = await screen.findByRole('region', { name: OVERVIEW_COPY.needsLook }, SLOW);
      await waitFor(() =>
        expect(within(look).getByText(OVERVIEW_COPY.warnings('agent-communications', 1))).toBeTruthy(),
      );
      expect(within(look).getByText(OVERVIEW_COPY.ready('0.24.1'))).toBeTruthy();
      // A part whose checks pass says nothing.
      expect(within(look).queryByText(/^Slack/)).toBeNull();
      fireEvent.click(within(look).getByText(OVERVIEW_COPY.warnings('agent-communications', 1)));
      expect(await screen.findByRole('heading', { level: 1, name: 'Settings' }, SLOW)).toBeTruthy();
    },
  );

  it('an update status that answered with nothing leaves the page whole and says nothing', SLOW, async () => {
    const bridge = createFakeBridge(
      {},
      {
        doctor: (call: Call) =>
          (call as Extract<Call, { kind: 'doctor' }>).product === 'core'
            ? { ok: true, checks: [] }
            : (FIXTURES.doctor as (call: Call) => unknown)(call),
        updateStatus: null,
      },
    );
    renderApp(bridge);
    await tile(OVERVIEW_COPY.approvals);
    await waitFor(() => expect(cliKinds(bridge)).toContain('updateStatus'));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole('region', { name: OVERVIEW_COPY.needsLook })).toBeNull();
    expect(await screen.findByRole('heading', { level: 1 }, SLOW)).toBeTruthy();
  });

  it('is not there at all when nothing is wrong', SLOW, async () => {
    const bridge = createFakeBridge(
      {},
      {
        // Every part's checks as the fixtures have them, but core's without its warning.
        doctor: (call: Call) =>
          (call as Extract<Call, { kind: 'doctor' }>).product === 'core'
            ? { ok: true, checks: [] }
            : (FIXTURES.doctor as (call: Call) => unknown)(call),
        updateStatus: {
          level: 'auto',
          set: 'auto',
          by: 'you',
          cap: null,
          pausedUntil: null,
          lastChecked: null,
          latest: '0.24.0',
          running: '0.24.0',
          security: null,
          lastError: null,
          job: { state: 'not-set-up', where: null, installedAt: null, lastRun: null, working: null },
        },
      },
    );
    renderApp(bridge);
    await tile(OVERVIEW_COPY.approvals);
    await waitFor(() => expect(cliKinds(bridge).filter((kind) => kind === 'doctor').length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByRole('region', { name: OVERVIEW_COPY.needsLook })).toBeNull();
  });
});
