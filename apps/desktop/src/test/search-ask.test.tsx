import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Call, CliResult, Installation } from '../ipc.ts';
import { MESSAGES_COPY } from '../screens/Messages.tsx';
import { SEARCH_COPY } from '../screens/search/copy.ts';
import { FILL_COPY } from '../screens/search/FillOffer.tsx';
import { ASK_COPY } from '../screens/search/Search.tsx';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, ok } from './fake-bridge.ts';
import activityItems from './fixtures/activity-items.json';
import searchPeople from './fixtures/search-people.json';
import searchQuery from './fixtures/search-query.json';
import statusNever from './fixtures/search-status.never.json';
import statusOn from './fixtures/search-status.on.json';
import { renderApp } from './render.tsx';

/*
 * Ask about past messages as a mode of Messages' list header (screens rework design 2026-11-16, board `Ask`): the Ask
 * icon pressed beside the title; one row with the question, Ask and the filter icon (L2); the page alone before asking
 * and when nothing is found (L6), Fill from the past 30 days in that empty state; what was found as calm rows in the
 * list's column, a hit's story beside it. Against the fake bridge: nothing runs, and nothing reaches a CLI, Gmail, Slack
 * or a model. Names are made up.
 */

const SLOW = { timeout: 30_000 };

const main = (): HTMLElement => screen.getByRole('main');
const column = (): HTMLElement => document.querySelector('[data-slot="screen-list"]') as HTMLElement;

type Answers = Partial<Record<Call['kind'], (call: Call) => CliResult | Promise<CliResult>>>;

/** `activity items --ids`, answered from the Messages fixture: only the ids asked for. */
function activityFor(call: Call): CliResult {
  const ids = new Set((call as Extract<Call, { kind: 'activityItems' }>).ids ?? []);
  return ok({ items: Object.fromEntries(Object.entries(activityItems.items).filter(([id]) => ids.has(id))) });
}

/** `search fill`, as core answers it: content-free, counts and the person's own account names. */
function fillAnswer(state: 'ready' | 'filled', over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    state,
    since: 1_790_000_000_000,
    days: 30,
    filledAt: null,
    accounts:
      state === 'ready' ? [{ id: 'ibx_AAAAAAAAAAAAAAAA', alias: 'example/gmail', channel: 'gmail', messages: 4 }] : [],
    messages: state === 'ready' ? 4 : 0,
    run: null,
    ...over,
  };
}

function bridgeAt(version: string, answers: Answers = {}): FakeBridge {
  const installation: Installation = { ...EXAMPLE_INSTALLATION, version };
  const base = createFakeBridge({ installation: async () => installation });
  const given: Answers = {
    searchStatus: () => ok(statusOn),
    searchQuery: () => ok(searchQuery),
    searchPeople: () => ok(searchPeople),
    searchIndex: () =>
      ok({ ran: true, busy: false, taken: 0, embedded: 0, pending: 0, pruned: 0, model: null, stopped: false }),
    activityItems: activityFor,
    approvalsFinished: () => ok([]),
    ...answers,
  };
  return createFakeBridge({
    installation: async () => installation,
    cli: async (call) => (await given[call.kind]?.(call)) ?? base.cli(call),
  });
}

function asked<K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] {
  return bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
    .map((call) => call.args as Extract<Call, { kind: K }>);
}

async function ask(text: string): Promise<void> {
  const field = await screen.findByRole('searchbox', { name: SEARCH_COPY.field });
  fireEvent.change(field, { target: { value: text } });
  fireEvent.click(
    within(field.closest('[data-slot="list-controls"]') as HTMLElement).getByRole('button', { name: SEARCH_COPY.ask }),
  );
}

/** The list's column holds a list: not the page alone. */
const listing = (): boolean => column().querySelector('[data-slot="list-detail-list"]') !== null;

/** Picks the filter menu's choice named `name`. */
async function filterBy(name: string | RegExp): Promise<void> {
  fireEvent.click(within(main()).getByRole('button', { name: /^Filters/ }));
  fireEvent.click(await screen.findByRole('menuitemcheckbox', { name }));
  await waitFor(() => expect(screen.queryAllByRole('menuitemcheckbox')).toHaveLength(0));
}

describe('Ask about past messages, a mode of Messages’ list header', () => {
  it(
    'the Ask icon pressed beside Messages’ title; one row with the question, Ask and the filter icon; the page alone before asking',
    SLOW,
    async () => {
      renderApp(bridgeAt('0.35.0'), { screen: 'search' });
      const field = await screen.findByRole('searchbox', { name: SEARCH_COPY.field });
      expect(screen.getByRole('heading', { level: 1, name: MESSAGES_COPY.title })).toBeTruthy();
      expect(screen.getByRole('button', { name: MESSAGES_COPY.askPast }).getAttribute('aria-pressed')).toBe('true');
      // One row (L2): the question, Ask and the filter icon, which never shrinks; From and When are behind it.
      const row = field.closest('[data-slot="list-controls"]') as HTMLElement;
      expect(row.className).toContain('flex-nowrap');
      expect(within(row).getByRole('button', { name: SEARCH_COPY.ask })).toBeTruthy();
      expect(within(row).getByRole('button', { name: 'Filters' }).className).toContain('shrink-0');
      expect(within(main()).queryByRole('combobox')).toBeNull();
      // Before a question, the page alone offers a few to try: no list column, nothing open beside it.
      expect(await within(main()).findByRole('button', { name: SEARCH_COPY.examples[0] as string })).toBeTruthy();
      expect(listing()).toBe(false);
      expect(within(main()).queryByText(SEARCH_COPY.nothingOpen)).toBeNull();
      await ask('invoices');
      await waitFor(() => expect(column().querySelectorAll('li[data-hit]')).toHaveLength(3));
      // What was found is the list's column now, the question atop it; the whole row opens its story beside it.
      expect(column().contains(screen.getByRole('searchbox', { name: SEARCH_COPY.field }))).toBe(true);
      expect(within(main()).getByText(SEARCH_COPY.nothingOpen)).toBeTruthy();
      const gmail = column().querySelector<HTMLElement>('li[data-hit="18c2f0a1b2c3d4e5"]') as HTMLElement;
      await waitFor(() => expect(gmail.querySelector('[data-slot="message-status"]')).not.toBeNull());
      fireEvent.click(gmail.querySelector('[data-slot="hit-open"]') as HTMLElement);
      const happened = await screen.findByRole('region', { name: 'What happened' });
      expect(column().contains(happened)).toBe(false);
      expect(within(main()).getByRole('heading', { level: 2, name: /David Example/ })).toBeTruthy();
      expect(within(main()).queryByText(SEARCH_COPY.nothingOpen)).toBeNull();
      // Beside the list the story has no Back of its own: the list is there.
      expect(within(main()).queryByRole('button', { name: 'Messages' })).toBeNull();
      expect(column().querySelectorAll('li[data-hit]')).toHaveLength(3);
      // The Ask icon, pressed again, goes back to the list of messages.
      fireEvent.click(screen.getByRole('button', { name: MESSAGES_COPY.askPast }));
      await waitFor(() => expect(screen.queryByRole('searchbox', { name: SEARCH_COPY.field })).toBeNull());
    },
  );

  it('From, When and State are the filter menu’s, its icon dotted while one narrows', SLOW, async () => {
    const bridge = bridgeAt('0.35.0');
    renderApp(bridge, { screen: 'search' });
    await ask('invoices');
    await waitFor(() => expect(column().querySelectorAll('li[data-hit]')).toHaveLength(3));
    expect(within(main()).getByRole('button', { name: 'Filters' })).toBeTruthy();
    await filterBy(SEARCH_COPY.windows.week);
    await waitFor(() => expect(asked(bridge, 'searchQuery')).toHaveLength(2));
    expect(asked(bridge, 'searchQuery')[1]?.since).toBeLessThanOrEqual(Date.now() - 7 * 24 * 60 * 60 * 1000 + 60_000);
    expect(within(main()).getByRole('button', { name: 'Filters, some set' })).toBeTruthy();
    await waitFor(() => expect(column().querySelector('li[data-hit] [data-slot="message-status"]')).not.toBeNull());
    await filterBy(/^Replied/);
    await waitFor(() => expect(column().querySelectorAll('li[data-hit]')).toHaveLength(1));
  });

  it(
    'Fill from the past 30 days sits in the empty state: never above what was found; only the person’s yes runs it',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.37.0', { searchFill: () => ok(fillAnswer('ready')) });
      renderApp(bridge, { screen: 'search' });
      await ask('invoices');
      await waitFor(() => expect(column().querySelectorAll('li[data-hit]')).toHaveLength(3));
      await waitFor(() => expect(asked(bridge, 'searchFill')).toHaveLength(1));
      expect(screen.queryByRole('button', { name: FILL_COPY.offer })).toBeNull();
      expect(asked(bridge, 'searchFillRun')).toEqual([]);
    },
  );

  it(
    'a question that finds nothing, while earlier messages can be filled, says so with the fill; filled, it is asked again',
    SLOW,
    async () => {
      let state: 'ready' | 'filled' = 'ready';
      const bridge = bridgeAt('0.37.0', {
        searchQuery: () => ok({ ...searchQuery, hits: [] }),
        searchFill: () => ok(fillAnswer(state)),
        searchFillRun: () => {
          state = 'filled';
          return ok(fillAnswer('filled', { run: { read: 4, gone: 0, failed: 0, waiting: [] } }));
        },
      });
      renderApp(bridge, { screen: 'search' });
      await screen.findByRole('searchbox', { name: SEARCH_COPY.field });
      await waitFor(() => expect(asked(bridge, 'searchFill')).toHaveLength(1));
      await ask('report');
      // The page's one empty state (L6), the fill its action: said once, with no list column.
      const empty = await screen.findByRole('heading', { name: ASK_COPY.nothingKept });
      const page = empty.closest('[data-slot="page-empty"]') as HTMLElement;
      expect(listing()).toBe(false);
      expect(screen.getAllByRole('button', { name: FILL_COPY.offer })).toHaveLength(1);
      fireEvent.click(within(page).getByRole('button', { name: FILL_COPY.offer }));
      fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: FILL_COPY.yes }));
      await waitFor(() => expect(asked(bridge, 'searchFillRun')).toHaveLength(1));
      // Kept, indexed, and the question asked again.
      await waitFor(() => expect(asked(bridge, 'searchQuery')).toHaveLength(2));
      expect(asked(bridge, 'searchQuery')[1]?.text).toBe('report');
      await screen.findByRole('heading', { name: ASK_COPY.nothing });
      expect(screen.queryByRole('button', { name: FILL_COPY.offer })).toBeNull();
    },
  );

  it('Search off with nothing kept is the page’s empty state, with the way to turn it on', SLOW, async () => {
    const bridge = bridgeAt('0.35.0', { searchStatus: () => ok(statusNever) });
    renderApp(bridge, { screen: 'search' });
    const off = await screen.findByRole('heading', { name: ASK_COPY.off });
    const page = off.closest('[data-slot="page-empty"]') as HTMLElement;
    fireEvent.click(within(page).getByRole('button', { name: ASK_COPY.turnOn }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: ASK_COPY.off })).toBeNull());
    expect(asked(bridge, 'searchQuery')).toEqual([]);
  });

  it(
    'while Search’s status and a question are read, the list shows skeleton rows, never a spinner alone',
    SLOW,
    async () => {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      renderApp(
        bridgeAt('0.35.0', {
          searchQuery: async () => {
            await gate;
            return ok(searchQuery);
          },
        }),
        { screen: 'search' },
      );
      await ask('invoices');
      await waitFor(() => expect(column().querySelector('[data-slot="rows-skeleton"]')).not.toBeNull());
      expect(within(column()).getByRole('status', { name: SEARCH_COPY.searching })).toBeTruthy();
      release();
      await waitFor(() => expect(column().querySelectorAll('li[data-hit]')).toHaveLength(3));
      expect(column().querySelector('[data-slot="rows-skeleton"]')).toBeNull();
    },
  );
});
