import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGE_HELP_COPY } from '../components/PageHelp.tsx';
import type { Call } from '../ipc.ts';
import { askFor, type Destination, openRunVia } from '../navigation.tsx';
import { DELIVERIES_HELP } from '../screens/Deliveries.tsx';
import { SUBSCRIBERS_COPY } from '../screens/events/SubscribersTab.tsx';
import { WORKFLOWS_HELP } from '../screens/workflows/Workflows.tsx';
import { createFakeBridge, type FakeBridge, type Fixture } from './fake-bridge.ts';
import deliveries from './fixtures/events-deliveries.v032.json';
import deliveryShows from './fixtures/events-delivery-show.v032.json';
import shows from './fixtures/events-rule-show.v032.json';
import rules from './fixtures/events-rules.v032.json';
import { renderApp } from './render.tsx';

/*
 * Events is no longer a page of tabs (0.37 test round 3, spec §5.2): Workflows and Deliveries are screens of
 * their own, each with its own title and help, and Deliveries holds Who gets events, then What was delivered. Every
 * link that opened Events on a tab opens the screen instead.
 */

const SLOW = { timeout: 30_000 };

const INVOICES = '0f8b6c2e-4d1a-4b7e-9c3f-2a5d8e1f6b01';

/** The 0.32.0 rules and deliveries, as Workflows and Deliveries read them. */
function eventsBridge(fixtures: Partial<Record<Call['kind'], Fixture>> = {}): FakeBridge {
  return createFakeBridge(
    {},
    {
      version: '0.32.0',
      eventsRules: rules,
      eventsRuleShow: (call: Call) =>
        (shows as Record<string, unknown[]>)[(call as Extract<Call, { kind: 'eventsRuleShow' }>).ruleId] ?? [],
      eventsDeliveries: deliveries,
      eventsDeliveryShow: (call: Call) =>
        (deliveryShows as Record<string, unknown>)[(call as Extract<Call, { kind: 'eventsDeliveryShow' }>).deliveryId],
      ...fixtures,
    },
  );
}

const navigation = (): HTMLElement => screen.getByRole('navigation', { name: 'Sections' });

/** The screen a sidebar item opens: its heading, once it is there. */
async function openFromSidebar(label: RegExp | string, title: string): Promise<HTMLElement> {
  fireEvent.click(
    within(await screen.findByRole('navigation', { name: 'Sections' })).getByRole('button', { name: label }),
  );
  return screen.findByRole('heading', { level: 1, name: title }, { timeout: 10_000 });
}

describe('Workflows and Deliveries', () => {
  for (const { label, title, help } of [
    { label: /^Workflows( ?New)?$/, title: 'Workflows', help: WORKFLOWS_HELP.readOnly },
    { label: 'Deliveries', title: 'Deliveries', help: DELIVERIES_HELP },
  ] as const) {
    it(
      `${title} opens from the sidebar as a screen of its own, with its own title and help, and no tabs`,
      SLOW,
      async () => {
        renderApp(eventsBridge());
        const heading = await openFromSidebar(label, title);
        expect(within(navigation()).getByRole('button', { name: label }).getAttribute('aria-current')).toBe('page');
        expect(screen.queryByRole('tablist')).toBeNull();
        expect(screen.queryByRole('tab')).toBeNull();
        const header = heading.closest<HTMLElement>(
          '[data-slot="page-shell-header"], [data-slot="list-detail-head"]',
        ) as HTMLElement;
        fireEvent.click(within(header).getByRole('button', { name: PAGE_HELP_COPY.open }));
        const sheet = await screen.findByRole('dialog', { name: help.title ?? title });
        for (const line of help.what) expect(within(sheet).getByText(line)).toBeTruthy();
      },
    );
  }

  it(
    'Deliveries holds only what was delivered: Who gets events is the workspace’s Event subscribers',
    SLOW,
    async () => {
      // An events service with subscribers given events (0.36.0).
      renderApp(eventsBridge({ version: '0.36.0' }), { screen: 'deliveries' });
      expect(await screen.findByRole('region', { name: 'What was delivered' })).toBeTruthy();
      // Its list is a column of its own beside the page (2026-11-13: a list and its detail).
      const column = document.querySelector<HTMLElement>('[data-slot="screen-list"]') as HTMLElement;
      expect(within(column).getByRole('region', { name: 'Deliveries' })).toBeTruthy();
      expect(screen.queryByRole('tab')).toBeNull();
      expect(screen.queryByRole('region', { name: 'Who gets events' })).toBeNull();
    },
  );

  it('a link that asks for Who gets events opens the workspace’s Event subscribers', SLOW, async () => {
    // The link lands on the workspace's settings (`landing`), which open at that part.
    askFor({ screen: 'deliveries', tab: 'who' });
    renderApp(eventsBridge({ version: '0.36.0' }), { screen: 'workspace' });
    const subscribers = await screen.findByRole('region', { name: SUBSCRIBERS_COPY.title });
    expect(await within(subscribers).findByRole('region', { name: 'Subscribers' })).toBeTruthy();
    expect(document.querySelector('[data-part="subscribers"]')?.getAttribute('aria-current')).toBe('page');
    expect(document.querySelector('[data-slot="workspace-cog"]')?.getAttribute('aria-current')).toBe('page');
  });

  it('the Events screen is gone: no sidebar row names it', SLOW, async () => {
    renderApp(eventsBridge());
    await screen.findByRole('navigation', { name: 'Sections' });
    expect(within(navigation()).queryByRole('button', { name: 'Events' })).toBeNull();
  });
});

describe('Every link that opened Events on a tab opens the screen', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-25T12:30:00.000Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a delivery's workflow opens Workflows at that workflow's page", SLOW, async () => {
    renderApp(eventsBridge(), { screen: 'deliveries' });
    const line = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-delivery="${INVOICES}"]`);
      if (found === null) throw new Error('no row yet');
      return found;
    });
    fireEvent.click(line);
    const page = await screen.findByRole('region', { name: 'Delivery' });
    const why = await within(page).findByRole('region', { name: 'Why' });
    fireEvent.click(within(why).getByRole('button', { name: 'invoices' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Workflows' })).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'Workflow invoices' })).toBeTruthy();
    expect(
      within(navigation())
        .getByRole('button', { name: /^Workflows( ?New)?$/ })
        .getAttribute('aria-current'),
    ).toBe('page');
  });

  it("a workflow's problems open Deliveries, narrowed to it", SLOW, async () => {
    // A link may ask for a part that went elsewhere (its Deliveries, before the screens rework): it opens the Overview,
    // whose strip links to its problems in Deliveries.
    askFor({ screen: 'workflows', rule: 'build-alerts', part: 'deliveries' });
    renderApp(eventsBridge(), { screen: 'workflows' });
    const page = await screen.findByRole('region', { name: 'Workflow build-alerts' });
    fireEvent.click(
      await waitFor(
        () => {
          const link = page.querySelector<HTMLElement>('[data-slot="strip-problems-link"] button');
          if (link === null) throw new Error('no problems link yet');
          return link;
        },
        { timeout: 15_000 },
      ),
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Deliveries' })).toBeTruthy();
    const view = await screen.findByRole('region', { name: 'Deliveries' });
    // Narrowed to it: a chip with its name beside Show (board `deliveries.html`).
    await waitFor(() => expect(view.querySelector('[data-slot="workflow-chip"]')?.textContent).toBe('build-alerts'));
  });

  it("a message's run opens Workflows at the run's page", () => {
    const asked: Destination[] = [];
    openRunVia((to) => asked.push(to), 'wfr_0123456789abcdefghjkmnpqrs');
    expect(asked).toEqual([{ screen: 'workflows', run: 'wfr_0123456789abcdefghjkmnpqrs' }]);
  });
});
