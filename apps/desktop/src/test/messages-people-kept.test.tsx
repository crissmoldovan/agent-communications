/**
 * Messages and People keep what they read for this run of the app (the owner, 2026-11-16: "Other pages, such as
 * Messages, People, and so on, take a very long time to load"): opened again, each shows at once what it showed last and
 * reads again behind it; a read the preloading already has out is joined, not made twice; People's indexer runs after
 * its list, not in front of it; and Show older messages reads on from the page the new read brings. Against the fake
 * bridge and the fixtures: nothing runs, and nothing reaches a CLI, Gmail or Slack.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { COPY } from '../copy.ts';
import { keptKey, keptReading } from '../hooks/use-call.ts';
import type { Call, CliResult, Installation } from '../ipc.ts';
import { preload, preloadCalls } from '../preload.ts';
import {
  activityRead,
  MESSAGES_LIMIT,
  MESSAGES_LIMIT_MAX,
  MESSAGES_WINDOW_MS,
  messagesRead,
  SEARCH_PEOPLE,
  SEARCH_STATUS,
  TAKES_LIST,
} from '../screen-reads.ts';
import { MESSAGES_COPY } from '../screens/Messages.tsx';
import { PEOPLE_COPY } from '../screens/search/copy.ts';
import { OPEN_INDEX_BUDGET } from '../screens/search/parts.tsx';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, ok } from './fake-bridge.ts';
import activityItems from './fixtures/activity-items.json';
import messageShow from './fixtures/message-show.json';
import messagesList from './fixtures/messages-list.json';
import searchPeople from './fixtures/search-people.json';
import statusOn from './fixtures/search-status.on.json';
import { renderApp } from './render.tsx';

/** A screen that reads under a loaded machine: each test is given room. */
const SLOW = { timeout: 30_000 };

const main = (): HTMLElement => screen.getByRole('main');

type Answer = (call: Call) => CliResult | Promise<CliResult>;

/**
 * Core and the event service at `version`, answering from `answers` (else the fake's own fixtures); a read `held` names
 * waits until `release`. `hold` changes what is held from then on.
 */
function gatedBridge(
  version: string,
  answers: Partial<Record<Call['kind'], Answer>>,
): { bridge: FakeBridge; hold: (held: (call: Call) => boolean) => void; release: () => void } {
  const installation: Installation = { ...EXAMPLE_INSTALLATION, version };
  // Every product at `version`, the event service's too.
  const base = createFakeBridge({ installation: async () => installation }, { version });
  let held: (call: Call) => boolean = () => false;
  let waiting: (() => void)[] = [];
  const bridge = createFakeBridge({
    installation: async () => installation,
    cli: async (call) => {
      if (held(call)) await new Promise<void>((resolve) => waiting.push(resolve));
      return (await answers[call.kind]?.(call)) ?? base.cli(call);
    },
  });
  return {
    bridge,
    hold: (next) => {
      held = next;
    },
    release: () => {
      held = () => false;
      const out = waiting;
      waiting = [];
      for (const resolve of out) resolve();
    },
  };
}

/** The calls of one kind made, in order. */
function asked<K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] {
  return bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
    .map((call) => call.args as Extract<Call, { kind: K }>);
}

/** The indexer runs People made as it opened: Search's upkeep runs its own, for a longer budget, as the app starts. */
const peopleIndexRuns = (bridge: FakeBridge) =>
  asked(bridge, 'searchIndex').filter((call) => call.budget === OPEN_INDEX_BUDGET);

/** Opens `name` from the sidebar, as a person does. */
function go(name: RegExp): void {
  const navigation = screen.getByRole('navigation', { name: 'Sections' });
  fireEvent.click(within(navigation).getByRole('button', { name }));
}

/** Whether the screen says anything is still loading: placeholder rows, or any loading status. */
function loadingShown(): boolean {
  return (
    main().querySelector('[data-slot="loading-rows"]') !== null ||
    within(main()).queryAllByRole('status', { name: COPY.loading }).length > 0
  );
}

const cardKeys = (): (string | undefined)[] =>
  Array.from(main().querySelectorAll<HTMLElement>('[data-message]')).map((each) => each.dataset.message?.slice(0, 8));

const people = (): (string | undefined)[] =>
  Array.from(main().querySelectorAll<HTMLElement>('li[data-person]')).map((row) => row.dataset.person);

/** A moment for effects and joined reads to run. */
const moment = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('what a window read is kept and joined by', () => {
  const at = (day: number, hour: number) => new Date(2026, 9, day, hour, 0).getTime();

  it('a window read by the day its window starts; any other read as it is asked', () => {
    // The same window, asked hours apart on one day: one reading.
    expect(keptKey(messagesRead(at(17, 9), MESSAGES_LIMIT))).toBe(keptKey(messagesRead(at(17, 18), MESSAGES_LIMIT)));
    expect(keptKey(activityRead(at(17, 9)))).toBe(keptKey(activityRead(at(17, 23))));
    // A window that starts on another day, or a page of another size, is another reading.
    expect(keptKey(activityRead(at(17, 9)))).not.toBe(keptKey(activityRead(at(18, 9))));
    expect(keptKey(messagesRead(at(17, 9), MESSAGES_LIMIT))).not.toBe(
      keptKey(messagesRead(at(17, 9), MESSAGES_LIMIT_MAX)),
    );
    // An older page is read on from its cursor: never the first page's reading.
    expect(keptKey({ ...messagesRead(at(17, 9), MESSAGES_LIMIT), before: 'cursor' } as Call)).not.toBe(
      keptKey(messagesRead(at(17, 9), MESSAGES_LIMIT)),
    );
    // Not a window read: kept as it is asked.
    const person: Call = { kind: 'searchPeople', since: at(17, 9) };
    expect(keptKey(person)).toBe(JSON.stringify(person));
  });
});

describe('what Messages and People open with is preloaded', () => {
  const PRESENT = ['core', 'events-daemon', 'gmail', 'slack'] as const;

  it('after the other reads, each part on its own, and never the indexer, a search, a fill or a change', () => {
    const now = Date.now();
    const calls = preloadCalls('0.37.0', '0.37.0', [...PRESENT], now);
    const since = now - MESSAGES_WINDOW_MS;
    const wanted = [
      messagesRead(since, MESSAGES_LIMIT),
      activityRead(since),
      TAKES_LIST,
      SEARCH_STATUS,
      SEARCH_PEOPLE,
      messagesRead(since, MESSAGES_LIMIT_MAX),
    ];
    for (const call of wanted) expect(calls).toContainEqual(call);
    const first = Math.min(...wanted.map((call) => calls.findIndex((each) => keptKey(each) === keptKey(call))));
    expect(calls.slice(first).map(keptKey)).toEqual(wanted.map(keptKey));
    const kinds = calls.map((call) => call.kind);
    for (const kind of ['searchIndex', 'searchQuery', 'searchFill', 'searchFillRun', 'searchPerson'] as const)
      expect(kinds).not.toContain(kind);
    // An older event service: none of its messages; core's reads still are.
    const coreOnly = preloadCalls('0.37.0', '0.36.0', [...PRESENT], now);
    expect(coreOnly.map((call) => call.kind)).not.toContain('eventsMessagesList');
    expect(coreOnly).toContainEqual(SEARCH_PEOPLE);
    // An older core: none of its.
    const eventsOnly = preloadCalls('0.36.0', '0.37.0', [...PRESENT], now);
    expect(eventsOnly).toContainEqual(messagesRead(since, MESSAGES_LIMIT));
    expect(eventsOnly).not.toContainEqual(SEARCH_PEOPLE);
    expect(eventsOnly.map((call) => call.kind)).not.toContain('activityItems');
  });

  it('a call a screen has read already is not read again', async () => {
    const { bridge } = gatedBridge('0.35.0', { searchPeople: () => ok(searchPeople) });
    await preload(bridge, [SEARCH_PEOPLE]);
    expect(keptReading(bridge, SEARCH_PEOPLE)).not.toBeNull();
    await preload(bridge, [SEARCH_PEOPLE]);
    expect(asked(bridge, 'searchPeople')).toHaveLength(1);
  });
});

describe('Messages, opened again', () => {
  const ANSWERS = {
    eventsMessageShow: () => ok(messageShow),
    activityItems: () => ok(activityItems),
    approvalsFinished: () => ok([]),
  } satisfies Partial<Record<Call['kind'], Answer>>;

  it(
    'shows at once the list it showed last, with no loading state, while the new read is out; then the new read',
    SLOW,
    async () => {
      let list: unknown = messagesList;
      const { bridge, hold, release } = gatedBridge('0.32.0', {
        ...ANSWERS,
        eventsMessagesList: () => ok(list),
      });
      renderApp(bridge, { screen: 'messages' });
      await screen.findByRole('heading', { level: 1, name: 'Messages' });
      await waitFor(() => expect(cardKeys()).toHaveLength(6));
      const before = cardKeys();
      await waitFor(() => expect(main().querySelector('[data-slot="message-status"]')).not.toBeNull());

      go(/^People/);
      await screen.findByRole('heading', { level: 1, name: 'People' });
      // From now on the event service's messages and what agents did are slow to come.
      hold((call) => call.kind === 'eventsMessagesList' || call.kind === 'activityItems');
      list = { messages: messagesList.messages.slice(1), next: null };
      go(/^Messages/);
      await screen.findByRole('heading', { level: 1, name: 'Messages' });
      // At once: the list as it was, with how far each got, and nothing says it is loading.
      expect(cardKeys()).toEqual(before);
      expect(main().querySelector('[data-slot="message-status"]')).not.toBeNull();
      expect(loadingShown()).toBe(false);
      // Both reads are asked again, and are still out.
      await waitFor(() => expect(asked(bridge, 'eventsMessagesList')).toHaveLength(2));
      expect(asked(bridge, 'activityItems')).toHaveLength(2);
      await moment();
      expect(cardKeys()).toEqual(before);
      expect(loadingShown()).toBe(false);

      release();
      // The new read's list: e1 is no longer among the event service's messages.
      await waitFor(() => expect(cardKeys()).not.toContain('event:e1'));
      expect(loadingShown()).toBe(false);
    },
  );

  it('Read again reads anew, though a read is already out', SLOW, async () => {
    const { bridge, hold } = gatedBridge('0.32.0', { ...ANSWERS, eventsMessagesList: () => ok(messagesList) });
    renderApp(bridge, { screen: 'messages' });
    await waitFor(() => expect(cardKeys()).toHaveLength(6));
    hold((call) => call.kind === 'eventsMessagesList');
    fireEvent.click(within(main()).getByRole('button', { name: MESSAGES_COPY.refresh }));
    await waitFor(() => expect(asked(bridge, 'eventsMessagesList')).toHaveLength(2));
    fireEvent.click(within(main()).getByRole('button', { name: MESSAGES_COPY.refresh }));
    await waitFor(() => expect(asked(bridge, 'eventsMessagesList')).toHaveLength(3));
    // What it showed stays meanwhile.
    expect(cardKeys()).toHaveLength(6);
  });

  it('one read, when the screen and the preloading ask for the same thing at once', SLOW, async () => {
    const { bridge, hold, release } = gatedBridge('0.32.0', {
      ...ANSWERS,
      eventsMessagesList: () => ok(messagesList),
    });
    hold((call) => call.kind === 'eventsMessagesList' || call.kind === 'activityItems');
    // The very calls the preloading makes of Messages', out before the screen opens.
    const calls = preloadCalls('0.37.0', '0.37.0', ['core', 'events-daemon', 'gmail', 'slack']).filter(
      (call) => (call.kind === 'eventsMessagesList' && call.limit === MESSAGES_LIMIT) || call.kind === 'activityItems',
    );
    expect(calls).toHaveLength(2);
    const preloading = preload(bridge, calls);
    await waitFor(() => expect(asked(bridge, 'eventsMessagesList')).toHaveLength(1));
    renderApp(bridge, { screen: 'messages' });
    // The list's own part is drawn, loading: its reads are asked, and join the preloading's.
    await within(await screen.findByRole('main')).findByRole('button', { name: MESSAGES_COPY.refresh });
    expect(main().querySelector('[data-slot="rows-skeleton"]')).not.toBeNull();
    await moment();
    // The screen joined the reads out: none was made again.
    expect(asked(bridge, 'eventsMessagesList')).toHaveLength(1);
    expect(asked(bridge, 'activityItems')).toHaveLength(1);
    release();
    await waitFor(() => expect(cardKeys()).toHaveLength(6));
    await preloading;
    expect(asked(bridge, 'eventsMessagesList')).toHaveLength(1);
    expect(asked(bridge, 'activityItems')).toHaveLength(1);
  });

  it(
    'Show older messages, pressed while the first page is read again, reads on from the page that read brings',
    SLOW,
    async () => {
      const [first, ...rest] = messagesList.messages;
      // The event service's cursor: where the page ended, `<observedAt ms>:<eventId>`.
      // A minute ago: the screen pages back only inside its window, which ends today, so a fixed date ages out of it.
      const cursor = `${Date.now() - 60_000}:e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1`;
      const { bridge, hold, release } = gatedBridge('0.32.0', {
        ...ANSWERS,
        eventsMessagesList: (call) =>
          ok(
            (call as Extract<Call, { kind: 'eventsMessagesList' }>).before === undefined
              ? { messages: [first], next: cursor }
              : { messages: rest, next: null },
          ),
      });
      renderApp(bridge, { screen: 'messages' });
      await waitFor(() => expect(cardKeys()).toEqual(['event:e1']));
      go(/^People/);
      await screen.findByRole('heading', { level: 1, name: 'People' });
      hold((call) => call.kind === 'eventsMessagesList' && call.before === undefined);
      go(/^Messages/);
      await screen.findByRole('heading', { level: 1, name: 'Messages' });
      expect(cardKeys()).toEqual(['event:e1']);
      await waitFor(() => expect(asked(bridge, 'eventsMessagesList')).toHaveLength(2));
      fireEvent.click(within(main()).getByRole('button', { name: MESSAGES_COPY.older }));
      await moment();
      // It waits for the first page's read.
      expect(asked(bridge, 'eventsMessagesList')).toHaveLength(2);
      release();
      await waitFor(() => expect(cardKeys()).toHaveLength(6));
      const lists = asked(bridge, 'eventsMessagesList');
      expect(lists).toHaveLength(3);
      // On from the new first page's cursor, in its window.
      expect(lists[2]).toEqual({ ...lists[1], before: cursor });
    },
  );
});

describe('People, opened again', () => {
  const INDEXED = { ran: true, busy: false, taken: 0, embedded: 0, pending: 0, pruned: 0, model: null, stopped: false };
  const ANSWERS = {
    searchStatus: () => ok(statusOn),
    searchIndex: () => ok(INDEXED),
    activityItems: () => ok({ items: {} }),
    approvalsFinished: () => ok([]),
  } satisfies Partial<Record<Call['kind'], Answer>>;
  const [david, davidSlack] = searchPeople.people;

  it(
    'shows at once the people it showed last, with no loading state, while the new read is out; then the new read',
    SLOW,
    async () => {
      let listed: unknown = searchPeople;
      const { bridge, hold, release } = gatedBridge('0.35.0', { ...ANSWERS, searchPeople: () => ok(listed) });
      renderApp(bridge, { screen: 'people' });
      await waitFor(() => expect(people()).toHaveLength(3));
      const before = people();
      await waitFor(() => expect(peopleIndexRuns(bridge)).toHaveLength(1));

      go(/^Messages/);
      await screen.findByRole('heading', { level: 1, name: 'Messages' });
      hold((call) => call.kind === 'searchPeople' || call.kind === 'searchStatus');
      listed = { people: [david, davidSlack] };
      go(/^People/);
      await screen.findByRole('heading', { level: 1, name: 'People' });
      // At once: everyone as before, and nothing says it is loading.
      expect(people()).toEqual(before);
      expect(loadingShown()).toBe(false);
      await waitFor(() => expect(asked(bridge, 'searchPeople')).toHaveLength(2));
      expect(asked(bridge, 'searchStatus')).toHaveLength(2);
      await moment();
      expect(people()).toEqual(before);
      expect(loadingShown()).toBe(false);
      // The indexer waits for the list's own read.
      expect(peopleIndexRuns(bridge)).toHaveLength(1);

      release();
      await waitFor(() => expect(people()).toHaveLength(2));
      await waitFor(() => expect(peopleIndexRuns(bridge)).toHaveLength(2));
      // It kept nothing new: the list is not read again for it.
      await moment();
      expect(asked(bridge, 'searchPeople')).toHaveLength(2);
    },
  );

  it('one read, when the screen and the preloading ask for the same thing at once', SLOW, async () => {
    const { bridge, hold, release } = gatedBridge('0.35.0', { ...ANSWERS, searchPeople: () => ok(searchPeople) });
    hold((call) => call.kind === 'searchPeople' || call.kind === 'searchStatus');
    const calls = preloadCalls('0.37.0', '0.37.0', ['core', 'events-daemon', 'gmail', 'slack']).filter(
      (call) => call.kind === 'searchPeople' || call.kind === 'searchStatus',
    );
    expect(calls).toEqual([SEARCH_STATUS, SEARCH_PEOPLE]);
    const preloading = preload(bridge, calls);
    await waitFor(() => expect(asked(bridge, 'searchPeople')).toHaveLength(1));
    renderApp(bridge, { screen: 'people' });
    // The list's own part is drawn: its reads are asked, and join the preloading's.
    await within(await screen.findByRole('main')).findByRole('button', { name: PEOPLE_COPY.find });
    await moment();
    expect(asked(bridge, 'searchPeople')).toHaveLength(1);
    expect(asked(bridge, 'searchStatus')).toHaveLength(1);
    release();
    await waitFor(() => expect(people()).toHaveLength(3));
    await preloading;
    expect(asked(bridge, 'searchPeople')).toHaveLength(1);
    expect(asked(bridge, 'searchStatus')).toHaveLength(1);
  });
});

describe('People’s indexer runs after its list', () => {
  const ANSWERS = {
    searchStatus: () => ok(statusOn),
    activityItems: () => ok({ items: {} }),
    approvalsFinished: () => ok([]),
  } satisfies Partial<Record<Call['kind'], Answer>>;

  it('is not asked until the list is read, and the list shows though it never finishes', SLOW, async () => {
    const { bridge, hold, release } = gatedBridge('0.35.0', {
      ...ANSWERS,
      searchPeople: () => ok(searchPeople),
      // An indexer that never finishes.
      searchIndex: () => new Promise<CliResult>(() => undefined),
    });
    hold((call) => call.kind === 'searchPeople');
    renderApp(bridge, { screen: 'people' });
    await waitFor(() => expect(asked(bridge, 'searchPeople')).toHaveLength(1));
    await moment();
    expect(peopleIndexRuns(bridge)).toEqual([]);
    release();
    await waitFor(() => expect(people()).toHaveLength(3));
    // Then the indexer, as before, once and for its short budget; the list stays while it runs.
    await waitFor(() => expect(peopleIndexRuns(bridge)).toEqual([{ kind: 'searchIndex', budget: OPEN_INDEX_BUDGET }]));
    await moment();
    expect(people()).toHaveLength(3);
    expect(loadingShown()).toBe(false);
  });

  it('reads the people again only when the run kept something new', SLOW, async () => {
    const { bridge } = gatedBridge('0.35.0', {
      ...ANSWERS,
      searchPeople: () => ok(searchPeople),
      searchIndex: () =>
        ok({ ran: true, busy: false, taken: 2, embedded: 0, pending: 0, pruned: 0, model: null, stopped: false }),
    });
    renderApp(bridge, { screen: 'people' });
    await waitFor(() => expect(people()).toHaveLength(3));
    await waitFor(() => expect(peopleIndexRuns(bridge)).toHaveLength(1));
    await waitFor(() => expect(asked(bridge, 'searchPeople')).toHaveLength(2));
    await moment();
    expect(asked(bridge, 'searchPeople')).toHaveLength(2);
    expect(peopleIndexRuns(bridge)).toHaveLength(1);
  });
});
