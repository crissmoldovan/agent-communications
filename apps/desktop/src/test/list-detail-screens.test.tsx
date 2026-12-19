import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { COPY } from '../copy.ts';
import type { Call, CliResult, Installation } from '../ipc.ts';
import { ACTIVITY_COPY } from '../screens/Activity.tsx';
import { MCP_COPY, ONE_COPY } from '../screens/connections/copy.ts';
import { DELIVERIES_COPY } from '../screens/events/DeliveriesTab.tsx';
import { RULES_COPY } from '../screens/events/RulesTab.tsx';
import { PROJECTS_COPY } from '../screens/projects/shared.tsx';
import { PEOPLE_COPY } from '../screens/search/copy.ts';
import { PEOPLE_LIST_COPY } from '../screens/search/People.tsx';
import {
  ACTIVITY_INSTALLATION,
  createFakeBridge,
  EXAMPLE_INSTALLATION,
  type FakeBridge,
  type Fixture,
  ok,
  RECENT_SESSIONS,
} from './fake-bridge.ts';
import activityItems from './fixtures/activity-items.json';
import channels from './fixtures/channels.connections.json';
import connectionList from './fixtures/connection-list.json';
import connectionShow from './fixtures/connection-show.json';
import deliveries from './fixtures/events-deliveries.v032.json';
import deliveryShows from './fixtures/events-delivery-show.v032.json';
import dryrunShow from './fixtures/events-dryrun-show.v032.json';
import ruleShows from './fixtures/events-rule-show.v032.json';
import rules from './fixtures/events-rules.v032.json';
import labelConnections from './fixtures/label.connections.json';
import projectsFixture from './fixtures/projects-list.v036.json';
import searchPeople from './fixtures/search-people.json';
import searchPerson from './fixtures/search-person.json';
import statusOn from './fixtures/search-status.on.json';
import { renderApp } from './render.tsx';

/*
 * A list and its detail on every screen where a list opens one item (the owner, 2026-11-13: "We need to generalize this
 * main, sub, and sub-sidebars layout throughout the app"): the list is a column of its own, beside the item opened; the
 * list stays, the item open is marked, nothing open shows one quiet line, and each says it is loading while it is read.
 * Made-up names only.
 */

const SLOW = { timeout: 60_000 };

/** The shell's list column, and the page beside it. */
const column = (): HTMLElement => document.querySelector<HTMLElement>('[data-slot="screen-list"]') as HTMLElement;
const page = (): HTMLElement =>
  screen.getByRole('main').querySelector<HTMLElement>('[data-slot="page-shell"]') as HTMLElement;

const loadingIn = (element: HTMLElement) => within(element).queryAllByRole('status', { name: COPY.loading });

/** A bridge whose reads `held` names wait until `release` is called; every other read answers from `answer`. */
function holding(
  answer: (call: Call) => CliResult | undefined,
  held: (call: Call) => boolean,
  version: string,
): { bridge: FakeBridge; release: () => void } {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const installation: Installation = { ...EXAMPLE_INSTALLATION, version };
  const base = createFakeBridge({ installation: async () => installation });
  const bridge = createFakeBridge({
    installation: async () => installation,
    cli: async (call) => {
      if (held(call)) await gate;
      return answer(call) ?? base.cli(call);
    },
  });
  return { bridge, release: () => release() };
}

/** As `holding`, for a screen whose answers are fixtures: the reads `held` names wait until `release`. */
function holdingFixtures(
  fixtures: Partial<Record<Call['kind'], Fixture>>,
  held: (call: Call) => boolean,
  installation: Installation,
): { bridge: FakeBridge; release: () => void } {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const answers = createFakeBridge({ installation: async () => installation }, fixtures);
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

describe('People: the list beside the person', () => {
  const DAVID = 'p_K19FVJ41QS08HPWN3XC3RQ2K7B';
  const answers: Partial<Record<Call['kind'], () => CliResult>> = {
    searchStatus: () => ok(statusOn),
    searchPeople: () => ok(searchPeople),
    searchPerson: () => ok(searchPerson),
    searchIndex: () =>
      ok({ ran: true, busy: false, taken: 0, embedded: 0, pending: 0, pruned: 0, model: null, stopped: false }),
    activityItems: () => ok({ items: activityItems.items }),
    approvalsFinished: () => ok([]),
  };

  it('the list is a column of its own; a person opens beside it, marked, and the list stays', SLOW, async () => {
    const { bridge, release } = holding(
      (call) => answers[call.kind]?.(),
      (call) => call.kind === 'searchPeople' || call.kind === 'searchPerson',
      '0.35.0',
    );
    renderApp(bridge, { screen: 'people' });
    await screen.findByRole('heading', { level: 1, name: PEOPLE_COPY.title });
    // While the list is read: placeholder rows in its column, in the shape of its rows; no rail column (L2).
    const list = await waitFor(() => within(column()).getByRole('region', { name: PEOPLE_COPY.title }));
    expect(list.getAttribute('aria-busy')).toBe('true');
    await waitFor(() => expect(loadingIn(list).length).toBeGreaterThan(0));
    expect(list.querySelector('[data-slot="rows-skeleton"]')).not.toBeNull();
    const rail = document.querySelector<HTMLElement>('[data-slot="screen-rail"]') as HTMLElement;
    expect(rail.childElementCount).toBe(0);
    // Find, where and show, and sort on one row at the list's top (the owner, 2026-11-16; L2).
    const choices = list.querySelector<HTMLElement>('[data-slot="list-controls"]') as HTMLElement;
    expect(within(choices).getByRole('button', { name: PEOPLE_COPY.find })).toBeTruthy();
    expect(within(choices).getByRole('button', { name: /^Where and what to show:/ })).toBeTruthy();
    expect(within(choices).getByRole('button', { name: PEOPLE_COPY.sort })).toBeTruthy();
    // Nothing open: one quiet line beside the list.
    expect(within(page()).getByText(PEOPLE_LIST_COPY.nothingOpen)).toBeTruthy();

    release();
    await waitFor(() => expect(list.querySelectorAll('li[data-person]')).toHaveLength(3));
    expect(list.getAttribute('aria-busy')).toBeNull();
    const david = within(list).getByRole('button', { name: /david@example\.com/ });
    fireEvent.click(david);
    // The person's page, beside the list; the list stays.
    await waitFor(() => expect(page().querySelector('[data-slot="person-page"]')).not.toBeNull());
    expect(within(page()).queryByText(PEOPLE_LIST_COPY.nothingOpen)).toBeNull();
    expect(column().contains(list)).toBe(true);
    expect(list.querySelectorAll('li[data-person]')).toHaveLength(3);
    expect(david.getAttribute('aria-current')).toBe('true');
    expect((list.querySelector(`li[data-person="${DAVID}"]`) as HTMLElement).hasAttribute('data-current')).toBe(true);
    // No Back while both show: the list is the way to another person.
    expect(within(page()).queryByRole('button', { name: PEOPLE_COPY.back })).toBeNull();
    expect(within(page()).getByRole('region', { name: PEOPLE_COPY.asked })).toBeTruthy();
  });

  it("the person's page says it is loading while they are read", SLOW, async () => {
    const { bridge, release } = holding(
      (call) => answers[call.kind]?.(),
      (call) => call.kind === 'searchPerson',
      '0.35.0',
    );
    renderApp(bridge, { screen: 'people' });
    fireEvent.click(await screen.findByRole('button', { name: /david@example\.com/ }));
    const loading = await waitFor(() => {
      const found = page().querySelector<HTMLElement>('[data-slot="detail-loading"]');
      if (found === null) throw new Error('no skeleton');
      return found;
    });
    expect(loadingIn(loading).length).toBeGreaterThan(0);
    release();
    await waitFor(() => expect(page().querySelector('[data-slot="person-page"]')).not.toBeNull());
    expect(page().querySelector('[data-slot="detail-loading"]')).toBeNull();
  });
});

describe('Projects: the list beside the project', () => {
  const installation: Installation = { ...EXAMPLE_INSTALLATION, version: '0.36.0' };
  const fixtures: Partial<Record<Call['kind'], Fixture>> = {
    version: '0.36.0',
    activitySessions: RECENT_SESSIONS,
    eventsProjectsList: projectsFixture,
  };

  it(
    "the projects' column says it is loading, then the first project opens beside it, its parts as tabs (L3)",
    SLOW,
    async () => {
      const { bridge, release } = holdingFixtures(fixtures, (call) => call.kind === 'eventsProjectsList', installation);
      renderApp(bridge, { screen: 'projects' });
      await screen.findByRole('heading', { level: 1, name: PROJECTS_COPY.title });
      const list = await waitFor(() => within(column()).getByRole('region', { name: PROJECTS_COPY.title }));
      expect(list.getAttribute('aria-busy')).toBe('true');
      expect(loadingIn(list).length).toBeGreaterThan(0);
      expect(within(page()).getByText(PROJECTS_COPY.nothingOpen)).toBeTruthy();
      release();
      const row = await waitFor(() => {
        const found = list.querySelector<HTMLElement>('li[data-project="acme-site"]');
        if (found === null) throw new Error('no row yet');
        return found;
      });
      expect(loadingIn(list)).toEqual([]);
      const project = await waitFor(() => {
        const found = page().querySelector<HTMLElement>('[data-slot="project-page"]');
        if (found === null) throw new Error('no page yet');
        return found;
      });
      // Sidebar, list, the project: its parts are tabs under its header, never a third column.
      expect(within(project).getByRole('tablist', { name: PROJECTS_COPY.tabsLabel })).toBeTruthy();
      expect(document.querySelector('[data-slot="screen-detail-rail"] nav')).toBeNull();
      expect(row.hasAttribute('data-current')).toBe(true);
      expect(column().contains(row)).toBe(true);
      expect(within(page()).queryByText(PROJECTS_COPY.nothingOpen)).toBeNull();
      expect(project.querySelector('[data-slot="project-where"]')?.textContent).toBe('GitHub example/acme-site');
    },
  );
});

describe('Tools for agents: the cards beside the connection', () => {
  const answers: Partial<Record<Call['kind'], () => CliResult>> = {
    connectionList: () => ok(structuredClone(connectionList)),
    connectionShow: () => ok(structuredClone(connectionShow)),
    channels: () => ok(structuredClone(channels)),
    label: () => ok(structuredClone(labelConnections)),
  };

  it(
    'the rows say they are loading, then the first connection opens beside them, its parts as tabs (L3)',
    SLOW,
    async () => {
      const { bridge, release } = holding(
        (call) => answers[call.kind]?.(),
        (call) => call.kind === 'connectionList',
        '0.35.0',
      );
      renderApp(bridge, { screen: 'connections' });
      await screen.findByRole('heading', { level: 1, name: MCP_COPY.title });
      const list = await waitFor(() => within(column()).getByRole('region', { name: MCP_COPY.title }));
      expect(list.getAttribute('aria-busy')).toBe('true');
      expect(loadingIn(list).length).toBeGreaterThan(0);
      expect(within(page()).getByText(MCP_COPY.nothingOpen)).toBeTruthy();
      release();
      const name = 'Work — Claude Code';
      const open = await within(list).findByRole('button', { name: MCP_COPY.openLabel(name) });
      // Beside the list, the first is open until another is picked.
      expect(await within(page()).findByRole('heading', { level: 2, name })).toBeTruthy();
      expect(within(page()).getByRole('tablist', { name: ONE_COPY.tabsLabel })).toBeTruthy();
      expect(document.querySelector('[data-slot="screen-detail-rail"] nav')).toBeNull();
      expect(open.getAttribute('aria-current')).toBe('true');
      expect(column().contains(open)).toBe(true);
      expect(within(page()).queryByText(MCP_COPY.nothingOpen)).toBeNull();
      // Another opens in its place; the list is as it was.
      fireEvent.click(within(list).getByRole('button', { name: MCP_COPY.openLabel('Raycast') }));
      expect(await within(page()).findByRole('heading', { level: 2, name: 'Raycast' })).toBeTruthy();
      expect(open.getAttribute('aria-current')).toBeNull();
    },
  );
});

describe('Deliveries: the list beside the delivery', () => {
  const fixtures: Partial<Record<Call['kind'], Fixture>> = {
    version: '0.32.0',
    eventsRules: rules,
    eventsRuleShow: (call: Call) =>
      (ruleShows as Record<string, unknown[]>)[(call as Extract<Call, { kind: 'eventsRuleShow' }>).ruleId] ?? [],
    eventsDeliveries: deliveries,
    eventsDeliveryShow: (call: Call) =>
      (deliveryShows as Record<string, unknown>)[(call as Extract<Call, { kind: 'eventsDeliveryShow' }>).deliveryId],
    eventsDryrunShow: dryrunShow,
  };
  const first = (deliveries as { deliveryId: string }[])[0]?.deliveryId ?? '';

  it('the deliveries say they are loading, then one opens beside them, marked, the list as it was', SLOW, async () => {
    const { bridge, release } = holdingFixtures(
      fixtures,
      (call) => call.kind === 'eventsDeliveries' || call.kind === 'eventsDeliveryShow',
      EXAMPLE_INSTALLATION,
    );
    renderApp(bridge, { screen: 'deliveries' });
    await screen.findByRole('heading', { level: 1, name: 'Deliveries' });
    const list = await waitFor(() => within(column()).getByRole('region', { name: DELIVERIES_COPY.list }));
    expect(list.getAttribute('aria-busy')).toBe('true');
    expect(loadingIn(list).length).toBeGreaterThan(0);
    expect(within(page()).getByText(DELIVERIES_COPY.nothingOpen)).toBeTruthy();
    release();
    const row = await waitFor(() => {
      const found = list.querySelector<HTMLElement>(`[data-delivery="${first}"]`);
      if (found === null) throw new Error('no row yet');
      return found;
    });
    // Show stays at the list's top, on its heading's row (the owner, 2026-11-14; board `deliveries.html`).
    expect(within(list).getByRole('button', { name: /^Show: / })).toBeTruthy();
    const rows = list.querySelectorAll('[data-delivery]').length;
    fireEvent.click(row);
    const delivery = await within(page()).findByRole('region', { name: 'Delivery' });
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(list.querySelectorAll('[data-delivery]')).toHaveLength(rows);
    expect(within(page()).queryByText(DELIVERIES_COPY.nothingOpen)).toBeNull();
    expect(within(delivery).queryByRole('button', { name: 'All deliveries' })).toBeNull();
    // Show stays at the list's top, never in the delivery's page.
    expect(within(delivery).queryByRole('button', { name: /^Show: / })).toBeNull();
  });
});

describe('Workflows: the list beside the workflow', () => {
  const fixtures: Partial<Record<Call['kind'], Fixture>> = {
    version: '0.32.0',
    eventsRules: rules,
    eventsRuleShow: (call: Call) =>
      (ruleShows as Record<string, unknown[]>)[(call as Extract<Call, { kind: 'eventsRuleShow' }>).ruleId] ?? [],
    eventsDeliveries: deliveries,
  };

  it('the workflows say they are loading, then one opens beside them, its tabs under its header', SLOW, async () => {
    const { bridge, release } = holdingFixtures(fixtures, (call) => call.kind === 'eventsRules', EXAMPLE_INSTALLATION);
    renderApp(bridge, { screen: 'workflows' });
    await screen.findByRole('heading', { level: 1, name: 'Workflows' });
    const list = await waitFor(() => within(column()).getByRole('region', { name: RULES_COPY.list }));
    expect(list.getAttribute('aria-busy')).toBe('true');
    expect(loadingIn(list).length).toBeGreaterThan(0);
    expect(within(page()).getByText(RULES_COPY.nothingOpen)).toBeTruthy();
    release();
    const card = await waitFor(() => {
      const found = list.querySelector<HTMLElement>('[data-rule="invoices"]');
      if (found === null) throw new Error('no card yet');
      return found;
    });
    expect(within(list).getByRole('button', { name: /^Show: / })).toBeTruthy();
    fireEvent.click(card);
    const workflow = await within(page()).findByRole('region', { name: 'Workflow invoices' });
    // Its own parts are tabs under its header (L3), never a rail of their own.
    expect(within(workflow).getByRole('tablist', { name: 'Parts of this workflow' })).toBeTruthy();
    const rails = document.querySelector<HTMLElement>('[data-slot="screen-detail-rail"]') as HTMLElement;
    expect(within(rails).queryByRole('navigation', { name: 'Parts of this workflow' })).toBeNull();
    expect(card.getAttribute('aria-current')).toBe('true');
    expect(column().contains(card)).toBe(true);
    expect(within(page()).queryByText(RULES_COPY.nothingOpen)).toBeNull();
  });
});

describe('Activity: the sessions beside the session', () => {
  it('the sessions say they are loading, then one opens beside them, marked', SLOW, async () => {
    const { bridge, release } = holdingFixtures(
      {},
      (call) => call.kind === 'activitySessions' || call.kind === 'activityShow',
      ACTIVITY_INSTALLATION,
    );
    renderApp(bridge, { screen: 'activity' });
    await screen.findByRole('heading', { level: 1, name: ACTIVITY_COPY.title });
    const list = await waitFor(() => within(column()).getByRole('region', { name: ACTIVITY_COPY.sessions }));
    expect(list.getAttribute('aria-busy')).toBe('true');
    expect(loadingIn(list).length).toBeGreaterThan(0);
    // The time range and Read again stay at the list's top.
    expect(within(list).getByRole('button', { name: ACTIVITY_COPY.rangeIs('7 days') })).toBeTruthy();
    expect(within(list).getByRole('button', { name: ACTIVITY_COPY.refresh })).toBeTruthy();
    // While the sessions are read, nothing stands beside them (board: Loading); then Choose a session.
    expect(within(page()).queryByText(ACTIVITY_COPY.nothingOpen)).toBeNull();
    release();
    expect(await within(page()).findByText(ACTIVITY_COPY.nothingOpen)).toBeTruthy();
    const rows = await waitFor(() => {
      const found = [...list.querySelectorAll<HTMLElement>('button[data-session]')];
      if (found.length === 0) throw new Error('no rows yet');
      return found;
    });
    const row = rows[0] as HTMLElement;
    fireEvent.click(row);
    expect(await within(page()).findByRole('region', { name: ACTIVITY_COPY.timeline })).toBeTruthy();
    expect(row.getAttribute('aria-current')).toBe('true');
    expect(list.querySelectorAll('button[data-session]')).toHaveLength(rows.length);
  });
});
