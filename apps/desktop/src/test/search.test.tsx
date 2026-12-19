import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APPROVE_CARD_COPY } from '../components/ApproveCard.tsx';
import { DRAFT_COPY } from '../components/DraftKit.tsx';
import { PAGE_HELP_COPY } from '../components/PageHelp.tsx';
import type { Call, CliResult, Installation } from '../ipc.ts';
import { askFor } from '../navigation.tsx';
import { MESSAGES_COPY } from '../screens/Messages.tsx';
import { PEOPLE_COPY, SEARCH_COPY, SEARCH_SETTINGS_COPY } from '../screens/search/copy.ts';
import { PEOPLE_HELP, PEOPLE_LIST_COPY } from '../screens/search/People.tsx';
import { PROFILE_COPY } from '../screens/search/ProfileParts.tsx';
import { SOMEONE_ON_SLACK } from '../screens/search/parts.tsx';
import { ASK_COPY, SEARCH_HELP } from '../screens/search/Search.tsx';
import { SEARCH_SETTINGS_HELP } from '../screens/search/SearchSettings.tsx';
import { STORY_HELP_SECTION } from '../screens/story-help.ts';
import { TAKE_ACTIONS_COPY } from '../screens/TakeActions.tsx';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, failed, ok } from './fake-bridge.ts';
import activityItems from './fixtures/activity-items.json';
import messagesList from './fixtures/messages-list.json';
import searchPeople from './fixtures/search-people.json';
import searchPerson from './fixtures/search-person.json';
import searchQuery from './fixtures/search-query.json';
import statusNever from './fixtures/search-status.never.json';
import statusOn from './fixtures/search-status.on.json';
import takesList from './fixtures/takes-list.json';
import taking from './fixtures/taking.json';
import { renderApp } from './render.tsx';

/*
 * Search on this machine in the app (0.35.0, design 2026-10-26-local-search §8; boards `Search`, `Person` and
 * `SettingsSearch`): People, Ask about past messages, and Settings → Search on this Mac, against the fake bridge and
 * fixtures in core's own shapes. Nothing runs, and nothing reaches a CLI, Gmail, Slack or a model.
 */

// Core takes the app's own approval only where the app is attested (macOS). These tests run as macOS unless one says
// otherwise.
const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});

const SLOW = { timeout: 30_000 };
const ID = 'ap_0123456789ABCDEFGHJKMNPQRS';
const DAVID = 'p_K19FVJ41QS08HPWN3XC3RQ2K7B';
const DAVID_SLACK = 'p_8GE1HWF42A0071A07VARPJWX1D';

const main = (): HTMLElement => screen.getByRole('main');

type Answers = Partial<Record<Call['kind'], (call: Call) => CliResult | Promise<CliResult>>>;

/** `activity items --ids`, answered from the Messages fixture: only the ids asked for. */
function activityFor(call: Call): CliResult {
  const ids = new Set((call as Extract<Call, { kind: 'activityItems' }>).ids ?? []);
  return ok({ items: Object.fromEntries(Object.entries(activityItems.items).filter(([id]) => ids.has(id))) });
}

const SEARCH_ANSWERS: Answers = {
  searchStatus: () => ok(statusOn),
  searchQuery: () => ok(searchQuery),
  searchPeople: () => ok(searchPeople),
  searchPerson: () => ok(searchPerson),
  searchIndex: () =>
    ok({ ran: true, busy: false, taken: 0, embedded: 0, pending: 0, pruned: 0, model: null, stopped: false }),
  activityItems: activityFor,
  approvalsFinished: () => ok([]),
};

/** Core at `version` (0.35.0 by default, the first with Search), answering Search's calls from the fixtures. */
function bridgeAt(version = '0.35.0', answers: Answers = {}): FakeBridge {
  const installation: Installation = { ...EXAMPLE_INSTALLATION, version };
  const base = createFakeBridge({ installation: async () => installation });
  const given = { ...SEARCH_ANSWERS, ...answers };
  return createFakeBridge({
    installation: async () => installation,
    cli: async (call) => (await given[call.kind]?.(call)) ?? base.cli(call),
  });
}

/** The calls of one kind made, in order. */
function asked<K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] {
  return bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
    .map((call) => call.args as Extract<Call, { kind: K }>);
}

const searchKinds = (bridge: FakeBridge): string[] =>
  bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind.startsWith('search'))
    .map((call) => (call.args as Call).kind);

/**
 * Each part a sender wrote — standing on its own (`SenderWords`), or boxed From outside in a line of the app's words —
 * holds only text: no element came from their words.
 */
function onlyText(root: HTMLElement): void {
  const boxes = root.querySelectorAll('[data-slot="from-outside"], [data-slot="sender-words"]');
  expect(boxes.length).toBeGreaterThan(0);
  for (const box of Array.from(boxes)) {
    expect(box.querySelector('b, img, script, a')).toBeNull();
  }
}

/** Chooses `option` in the select named `name`, as a pointer does. */
async function choose(root: HTMLElement, name: string, option: string | RegExp): Promise<void> {
  fireEvent.click(within(root).getByRole('combobox', { name }));
  const item = await screen.findByRole('option', { name: option });
  fireEvent.pointerMove(item);
  fireEvent.mouseMove(item);
  fireEvent.click(item);
}

/** People's sort, behind its icon: the menu's item named `name`. */
async function sortBy(name: string): Promise<void> {
  fireEvent.click(within(main()).getByRole('button', { name: PEOPLE_COPY.sort }));
  fireEvent.click(await screen.findByRole('menuitemcheckbox', { name }));
}

/** People's one menu of where and show (L2), at the list's top. */
const choiceMenu = (): HTMLElement => within(main()).getByRole('button', { name: /^Where and what to show:/ });

/** The menu's choices, as it says them, counts included, under `caption` (Where's first group, Account, Show). */
async function menuChoices(caption?: string): Promise<string[]> {
  fireEvent.click(choiceMenu());
  const items = await screen.findAllByRole('menuitemcheckbox');
  const inGroup = (item: HTMLElement) =>
    caption === undefined || item.closest('[role="group"]')?.textContent?.startsWith(caption) === true;
  const texts = items.filter(inGroup).map((item) => (item.textContent ?? '').trim());
  fireEvent.keyDown(items[0] as HTMLElement, { key: 'Escape' });
  await waitFor(() => expect(screen.queryAllByRole('menuitemcheckbox')).toHaveLength(0));
  return texts;
}

/** People's Show choices, as its menu says them, counts included. */
const showChoices = (): Promise<string[]> => menuChoices(PEOPLE_COPY.show);

/** Picks the menu's choice whose words start `name`, as a pointer does. */
async function pick(name: string | RegExp): Promise<void> {
  fireEvent.click(choiceMenu());
  fireEvent.click(
    await screen.findByRole('menuitemcheckbox', {
      name: typeof name === 'string' ? new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\d*$`) : name,
    }),
  );
}

/** Finds `words` among the people: the icon opens the field over the row, and Return asks. */
async function findPeople(words: string): Promise<void> {
  const open = within(main()).queryByRole('button', { name: PEOPLE_COPY.find });
  if (open !== null) fireEvent.click(open);
  const field = await within(main()).findByRole('searchbox', { name: PEOPLE_COPY.find });
  fireEvent.change(field, { target: { value: words } });
  fireEvent.submit(field.closest('form') as HTMLFormElement);
}

/** Asks `text` on the Search screen. */
async function ask(text: string): Promise<void> {
  const field = await screen.findByRole('searchbox', { name: SEARCH_COPY.field });
  fireEvent.change(field, { target: { value: text } });
  fireEvent.click(within(main()).getByRole('button', { name: SEARCH_COPY.ask }));
}

describe('People', () => {
  it('sits after Messages with a New tag; an older core gets the update line and no Search call', SLOW, async () => {
    const bridge = bridgeAt('0.34.0');
    renderApp(bridge);
    const navigation = await screen.findByRole('navigation', { name: 'Sections' });
    const labels = Array.from(navigation.querySelectorAll('[data-slot="sidebar-item-label"]')).map(
      (label) => label.textContent,
    );
    // Conversations' group (0.37 test round 3, spec §5.1): Messages, then People, after Today's three.
    const today = labels.indexOf('Overview');
    expect(labels.slice(today, today + 5)).toEqual(['Overview', 'Active work', 'Approvals', 'Messages', 'People']);
    const entry = within(navigation).getByRole('button', { name: /^People/ });
    expect(entry.querySelector('[data-slot="new-tag"]')?.textContent?.trim()).toBe('New');
    fireEvent.click(entry);
    expect(await screen.findByRole('heading', { level: 1, name: PEOPLE_COPY.title })).toBeTruthy();
    expect(within(main()).getByText('Needs 0.35.0 or later; this machine has 0.34.0.')).toBeTruthy();
    expect(searchKinds(bridge)).toEqual([]);
  });

  it(
    'lists everyone a message is kept from, each name a sender gave in their own words, and runs the indexer once',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      renderApp(bridge, { screen: 'people' });
      await waitFor(() => expect(main().querySelectorAll('li[data-person]')).toHaveLength(3));
      const rows = Array.from(main().querySelectorAll<HTMLElement>('li[data-person]'));
      expect(rows.map((row) => row.dataset.person)).toEqual([DAVID, DAVID_SLACK, 'p_0B6F0RV3TG2X85D5K95WQFESA3']);
      // A hostile name is text, unboxed; its closing tag, defused by core, closes nothing.
      const mallory = rows[2] as HTMLElement;
      onlyText(mallory);
      expect(mallory.textContent).toContain('<b>bold</b>');
      expect(within(rows[0] as HTMLElement).getByText('david@example.com')).toBeTruthy();
      // A Slack handle by the name they wrote under and the workspace's name, not its ids (screen audit 2026-11-16).
      expect(within(rows[1] as HTMLElement).getByText('@David Example · Example')).toBeTruthy();
      expect((rows[1] as HTMLElement).textContent).not.toContain('U0DAVID');
      // S10: the indexer runs as People opens, for a short budget.
      expect(asked(bridge, 'searchIndex')).toContainEqual({ kind: 'searchIndex', budget: 10 });
    },
  );

  it(
    'one person: their handles, what they asked with what was done, and only the person joins, parts or names them',
    SLOW,
    async () => {
      const linked: Call[] = [];
      const bridge = bridgeAt('0.35.0', {
        searchLink: (call) => {
          linked.push(call);
          return ok({ person: DAVID, joined: DAVID_SLACK, handles: ['email:david@example.com'] });
        },
        searchLabel: (call) => {
          linked.push(call);
          return ok({ person: DAVID, label: 'David' });
        },
      });
      renderApp(bridge, { screen: 'people' });
      fireEvent.click(await screen.findByRole('button', { name: /david@example\.com/ }));
      const asks = await screen.findByRole('region', { name: PEOPLE_COPY.asked });
      // What he asked, and the join's state for it: replied, from the send listed under its draft.
      const row = await waitFor(() => {
        const found = asks.querySelector<HTMLElement>('li[data-asked="18c2f0a1b2c3d4e5"]');
        expect(found?.textContent).toContain('Replied');
        return found as HTMLElement;
      });
      onlyText(row);
      expect(asked(bridge, 'searchPerson')).toEqual([{ kind: 'searchPerson', personId: DAVID, limit: 50 }]);
      expect(asked(bridge, 'activityItems').map((call) => call.ids)).toEqual([
        ['18c2f0a1b2c3d4e5'],
        ['r-2000000000000000001'],
      ]);
      // One handle: nothing to separate.
      expect(within(main()).queryByRole('button', { name: PEOPLE_COPY.separate })).toBeNull();
      // The Slack David gave the same name: a question card, joined only when the person says so (L5). Why a name
      // proves nothing is the help's (screen text T3), as are the lines that explained joining and the name.
      const same = main().querySelector<HTMLElement>('[data-slot="same-name"]') as HTMLElement;
      expect(same.textContent).toContain(PEOPLE_LIST_COPY.gaveSame);
      for (const line of [PEOPLE_COPY.sameName, PEOPLE_COPY.sameAsWhy, PEOPLE_COPY.nameWhy, PEOPLE_COPY.joinedAuto]) {
        expect(within(main()).queryByText(line)).toBeNull();
        expect(PEOPLE_HELP.sections?.flatMap((section) => section.lines)).toContain(line);
      }
      // The person's page has the help beside its title too.
      expect(within(main()).getByRole('button', { name: PAGE_HELP_COPY.open })).toBeTruthy();
      expect(linked).toEqual([]);
      fireEvent.click(within(same).getByRole('button', { name: PEOPLE_LIST_COPY.joinThem }));
      await waitFor(() => expect(linked).toEqual([{ kind: 'searchLink', personId: DAVID, otherId: DAVID_SLACK }]));
      expect(await within(main()).findByText(PEOPLE_COPY.joined)).toBeTruthy();
      // Their name, as the person knows them: renamed in place, from the pencil beside it.
      fireEvent.click(within(main()).getByRole('button', { name: PEOPLE_LIST_COPY.rename }));
      const name = within(main()).getByRole('textbox', { name: PEOPLE_COPY.name });
      fireEvent.change(name, { target: { value: '  David  ' } });
      fireEvent.click(within(main()).getByRole('button', { name: PEOPLE_COPY.save }));
      await waitFor(() => expect(linked.at(-1)).toEqual({ kind: 'searchLabel', personId: DAVID, label: 'David' }));
      // A name core would refuse is never sent.
      fireEvent.click(await within(main()).findByRole('button', { name: PEOPLE_LIST_COPY.rename }));
      fireEvent.change(within(main()).getByRole('textbox', { name: PEOPLE_COPY.name }), {
        target: { value: 'Da‮vid' },
      });
      fireEvent.click(within(main()).getByRole('button', { name: PEOPLE_COPY.save }));
      expect(await within(main()).findByText(PEOPLE_COPY.nameRefused)).toBeTruthy();
      expect(asked(bridge, 'searchLabel')).toHaveLength(1);
    },
  );

  it('a Slack user nobody named shows in words, never by the ids in their handle (W1)', SLOW, async () => {
    const unnamed = {
      id: 'p_0SLACKONLY000000000000000000',
      linked: false,
      label: null,
      name: null,
      handles: [{ handle: 'slack:T0NORTHWIND/U0NOORHALE', name: null }],
      count: 1,
      lastAt: 1792700000000,
    };
    const bridge = bridgeAt('0.35.0', {
      searchPeople: () => ok({ people: [unnamed] }),
      searchPerson: () => ok({ person: unnamed, messages: [], more: false }),
    });
    renderApp(bridge, { screen: 'people' });
    const row = await waitFor(() => {
      const found = main().querySelector<HTMLElement>('li[data-person]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(row.textContent).toContain(SOMEONE_ON_SLACK);
    expect(row.textContent).not.toMatch(/U0NOORHALE|T0NORTHWIND/);
    fireEvent.click(within(row).getByRole('button'));
    const header = await waitFor(() => {
      const found = main().querySelector<HTMLElement>('[data-slot="person-page"] [data-slot="detail-header"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(header.textContent).toContain(SOMEONE_ON_SLACK);
    expect(header.textContent).not.toMatch(/U0NOORHALE|T0NORTHWIND/);
    // The id is behind ⋯ → Copy the person's id, never on the screen.
    fireEvent.click(within(header).getByRole('button', { name: PEOPLE_LIST_COPY.more }));
    fireEvent.click(await screen.findByRole('menuitem', { name: PEOPLE_LIST_COPY.copyId }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'copyText').map((call) => call.args)).toEqual([
        'p_0SLACKONLY000000000000000000',
      ]),
    );
    expect(main().textContent).not.toMatch(/U0NOORHALE|T0NORTHWIND|p_0SLACKONLY/);
  });

  it('a person with two handles may be parted, handle by handle, at once', SLOW, async () => {
    const both = {
      ...searchPerson,
      person: {
        ...searchPerson.person,
        linked: true,
        handles: [
          ...searchPerson.person.handles,
          { handle: 'slack:T0EXAMPLE/U0DAVID', name: searchPerson.person.handles[0]?.name },
        ],
      },
    };
    const bridge = bridgeAt('0.35.0', {
      searchPerson: () => ok(both),
      searchUnlink: () => ok({ handle: 'slack:T0EXAMPLE/U0DAVID', person: DAVID_SLACK, from: DAVID }),
    });
    renderApp(bridge, { screen: 'people' });
    fireEvent.click(await screen.findByRole('button', { name: /david@example\.com/ }));
    // The profile (discover people design §7): Identities by provider, the Slack one in words, never by its ids (W1).
    const identities = await waitFor(() => {
      const found = main().querySelector<HTMLElement>('[data-slot="person-page"] [data-slot="profile-identities"]');
      expect(found?.querySelectorAll('li[data-identity]')).toHaveLength(2);
      return found as HTMLElement;
    });
    const header = main().querySelector<HTMLElement>('[data-slot="person-page"] [data-slot="detail-header"]');
    // Joined by you is a fact on the quiet line, not a chip.
    expect(header?.querySelector('[data-slot="detail-meta"]')?.textContent).toContain(PEOPLE_COPY.joinedByYou);
    expect(main().textContent).not.toMatch(/U0DAVID|T0EXAMPLE/);
    // Separating is each identity's ⋯ (board `#profile-separate`).
    fireEvent.click(within(identities).getByRole('button', { name: /^More for @David Example/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: PROFILE_COPY.separate }));
    await waitFor(() =>
      expect(asked(bridge, 'searchUnlink')).toEqual([{ kind: 'searchUnlink', handle: 'slack:T0EXAMPLE/U0DAVID' }]),
    );
    expect(await within(main()).findByText(PEOPLE_COPY.separated)).toBeTruthy();
  });
});

describe('People’s one row: find, where and show, sort (board `People`, screens rework design L2)', () => {
  const GMAIL = 'in_01EXAMPLE0000000000000000';
  const SLACK = 'acc_01EXAMPLE000000000000001';
  const [david, davidSlack, mallory] = searchPeople.people as [
    (typeof searchPeople.people)[number],
    (typeof searchPeople.people)[number],
    (typeof searchPeople.people)[number],
  ];
  const NOOR = 'p_0NOOR0000000000000000000000';
  /** The fixture's three, each with the account they wrote to, and Noor, who wrote most, longest ago. */
  const PEOPLE = {
    people: [
      { ...david, accounts: [GMAIL] },
      { ...davidSlack, accounts: [SLACK] },
      { ...mallory, accounts: [GMAIL] },
      {
        id: NOOR,
        linked: false,
        label: 'Noor Hale',
        name: null,
        handles: [{ handle: 'email:noor@hale.example', name: null }],
        count: 5,
        lastAt: 1792700000000,
        accounts: [GMAIL],
      },
    ],
  };
  const people = () =>
    Array.from(main().querySelectorAll<HTMLElement>('li[data-person]')).map((row) => row.dataset.person);

  async function openPeople(): Promise<FakeBridge> {
    const bridge = bridgeAt('0.35.0', { searchPeople: () => ok(PEOPLE) });
    renderApp(bridge, { screen: 'people' });
    await waitFor(() => expect(people()).toHaveLength(4));
    return bridge;
  }

  it('one menu: Everyone, each channel, each account, with counts; picking one narrows the list', SLOW, async () => {
    await openPeople();
    // No rail column: where is a choice of the list's one menu (L2).
    expect(within(main()).queryByRole('navigation', { name: PEOPLE_COPY.rail })).toBeNull();
    await waitFor(async () =>
      expect((await menuChoices()).slice(0, 5)).toEqual([
        'Everyone4',
        'Gmail3',
        'Slack1',
        'example/gmail3',
        'example/slack1',
      ]),
    );
    const label = () => choiceMenu().querySelector('[data-slot="menu-button-label"]')?.textContent;
    const count = () => choiceMenu().querySelector('[data-slot="menu-button-count"]')?.textContent;
    expect([label(), count()]).toEqual([PEOPLE_COPY.everyone, '4']);
    await pick('Slack');
    await waitFor(() => expect(people()).toEqual([DAVID_SLACK]));
    // Labelled by its choice, with how many it shows: the count it said in the menu (W4).
    expect([label(), count()]).toEqual(['Slack', '1']);
    await pick('example/gmail');
    await waitFor(() => expect(people()).toEqual([DAVID, 'p_0B6F0RV3TG2X85D5K95WQFESA3', NOOR]));
    expect(count()).toBe('3');
    await pick('Everyone');
    await waitFor(() => expect(people()).toHaveLength(4));
  });

  it('is one row of controls that never wrap, the icons never shrinking (L2)', SLOW, async () => {
    await openPeople();
    const row = main().querySelector<HTMLElement>('[data-slot="list-controls"]') as HTMLElement;
    expect(row.className).toContain('flex-nowrap');
    expect(within(row).getByRole('button', { name: PEOPLE_COPY.find }).className).toContain('shrink-0');
    expect(within(row).getByRole('button', { name: PEOPLE_COPY.sort }).className).toContain('shrink-0');
    expect(within(row).getByRole('button', { name: /^Where and what to show:/ }).className).toContain('min-w-0');
    expect(row.querySelectorAll('button')).toHaveLength(3);
  });

  it('Why so few? opens the help at why the list is short; no line says the rail’s count again', SLOW, async () => {
    await openPeople();
    const kept = main().querySelector<HTMLElement>('[data-slot="people-kept"]') as HTMLElement;
    // How many is the rail's count (screen text T4): no line above the list says it, nor which workspace.
    expect(main().textContent).not.toMatch(/4 people|Search has kept|Every workspace/);
    fireEvent.click(within(kept).getByRole('button', { name: PEOPLE_COPY.whyFew }));
    const sheet = await screen.findByRole('dialog', { name: PEOPLE_COPY.title });
    const why = within(sheet).getByRole('region', { name: PEOPLE_COPY.whyShort });
    expect(why.textContent).toContain(PEOPLE_COPY.whyShortLine);
    expect(why.textContent).toContain(PEOPLE_COPY.onlyWorkspace);
    expect(
      within(sheet)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual([
      'What this page is for',
      PEOPLE_COPY.whyShort,
      'How to use it',
      PEOPLE_COPY.personPage,
      SEARCH_COPY.whenOff,
      // A message's story, opened from a person, says what it is here: it has no info button of its own.
      STORY_HELP_SECTION.heading,
    ]);
    fireEvent.keyDown(sheet, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Closed, it opens again from the same button.
    fireEvent.click(within(kept).getByRole('button', { name: PEOPLE_COPY.whyFew }));
    expect(await screen.findByRole('dialog', { name: PEOPLE_COPY.title })).toBeTruthy();
  });

  it('find on Return by a name, an address or a Slack user; none says so; emptied, everyone again', SLOW, async () => {
    await openPeople();
    // An icon until it is wanted, then a field over the row, with a short hint that fits it.
    expect(within(main()).queryByRole('searchbox', { name: PEOPLE_COPY.find })).toBeNull();
    fireEvent.click(within(main()).getByRole('button', { name: PEOPLE_COPY.find }));
    const field = within(main()).getByRole('searchbox', { name: PEOPLE_COPY.find });
    expect(field.getAttribute('placeholder')).toBe(PEOPLE_LIST_COPY.find);
    fireEvent.change(field, { target: { value: 'hale.EXAMPLE' } });
    expect(people()).toHaveLength(4);
    fireEvent.submit(field.closest('form') as HTMLFormElement);
    await waitFor(() => expect(people()).toEqual([NOOR]));
    await findPeople('U0DAVID');
    await waitFor(() => expect(people()).toEqual([DAVID_SLACK]));
    await findPeople('david example');
    await waitFor(() => expect(people()).toEqual([DAVID, DAVID_SLACK]));
    await findPeople('nobody');
    expect(await within(main()).findByText(PEOPLE_COPY.nobodyMatches('nobody'))).toBeTruthy();
    fireEvent.change(within(main()).getByRole('searchbox', { name: PEOPLE_COPY.find }), { target: { value: '' } });
    await waitFor(() => expect(people()).toHaveLength(4));
  });

  it('sorts by who wrote last, who wrote most, or by name', SLOW, async () => {
    await openPeople();
    expect(people()).toEqual([DAVID, DAVID_SLACK, 'p_0B6F0RV3TG2X85D5K95WQFESA3', NOOR]);
    await sortBy(PEOPLE_COPY.sorts.most);
    await waitFor(() => expect(people()[0]).toBe(NOOR));
    await sortBy(PEOPLE_COPY.sorts.name);
    // By the name each is called: David Example twice (in the list's order), Mallory's, then Noor Hale.
    await waitFor(() => expect(people()).toEqual([DAVID, DAVID_SLACK, 'p_0B6F0RV3TG2X85D5K95WQFESA3', NOOR]));
    // A row is the name and when they last wrote, then their handles (the owner, 2026-11-14); how many messages and the
    // accounts they wrote to are their page's.
    const row = main().querySelector<HTMLElement>(`li[data-person="${NOOR}"]`) as HTMLElement;
    expect(row.querySelector('[data-slot="row-when"]')?.textContent).not.toBe('');
    expect(row.querySelector('[data-slot="row-meta"] [data-handle]')).not.toBeNull();
    expect(row.querySelector('[data-slot="person-accounts"]')).toBeNull();
  });

  it('Show: From outside is everyone whose address or Slack workspace is not one of yours', SLOW, async () => {
    const bridge = await openPeople();
    // jo@example.com is yours, and T0EXAMPLE your Slack: both Davids are inside; example.net and hale.example are not.
    await waitFor(async () => expect(await showChoices()).toEqual(['All', 'From outside2']));
    await pick(/^From outside/);
    await waitFor(() => expect(people()).toEqual(['p_0B6F0RV3TG2X85D5K95WQFESA3', NOOR]));
    expect(choiceMenu().querySelector('[data-slot="menu-button-label"]')?.textContent).toBe(
      `${PEOPLE_COPY.everyone} · ${PEOPLE_COPY.fromOutside}`,
    );
    for (const row of Array.from(main().querySelectorAll<HTMLElement>('li[data-person]')))
      expect(row.querySelector('[data-slot="person-outside"]')?.textContent).toBe(PEOPLE_COPY.fromOutside);
    await pick('Slack');
    expect(await within(main()).findByText(PEOPLE_COPY.nobodyHere)).toBeTruthy();
    // A core that names nobody's messages can't say who waits for you: that view is not offered, and nothing is read
    // to decide it.
    expect((await showChoices()).some((choice) => choice.startsWith('Waiting for you'))).toBe(false);
    expect(asked(bridge, 'eventsMessagesList')).toEqual([]);
  });

  describe('Show: Waiting for you', () => {
    // e4, a Gmail message Mallory sent, waits in a lane, and nothing has read it; David's two were read and answered.
    const [e1, e2, e3, e4, ...older] = messagesList.messages;
    const WAITING_LIST = {
      messages: [
        e1,
        e2,
        e3,
        {
          ...e4,
          queueItem: { ...e2?.queueItem, itemId: 'qi_01J9Z8QF0000000000000000AD', lane: 'billing', history: [] },
        },
        ...older,
      ],
      next: null,
    };
    const NAMED = {
      people: PEOPLE.people.map((each) => ({
        ...each,
        sourceIds:
          each.id === DAVID
            ? ['18c2f0a1b2c3d4e5']
            : each.id === DAVID_SLACK
              ? ['D0EXAMPLE1/1792927860.000100']
              : each.id === NOOR
                ? []
                : ['18c2f0a1b2c3d400'],
      })),
    };
    const MALLORY = 'p_0B6F0RV3TG2X85D5K95WQFESA3';
    /** The event service's messages People's Waiting for you read: one page of the most it gives. */
    const peoplePages = (bridge: FakeBridge) =>
      asked(bridge, 'eventsMessagesList').filter((call) => call.limit === 500);
    /** Core and the event service at 0.37.0, answering the waiting read from the fixtures; `held` waits for `release`. */
    function waitingBridge(held: (call: Call) => boolean = () => false): { bridge: FakeBridge; release: () => void } {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const bridge = bridgeAt('0.37.0', {
        searchPeople: () => ok(NAMED),
        version: () => ({ status: 'version', version: '0.37.0' }),
        eventsMessagesList: async (call) => {
          if (held(call)) await gate;
          return ok(WAITING_LIST);
        },
        // The whole window's activity when no ids are named, as the waiting read asks it; a story's ids otherwise.
        activityItems: (call) =>
          (call as Extract<Call, { kind: 'activityItems' }>).ids === undefined ? ok(activityItems) : activityFor(call),
      });
      return { bridge, release: () => release() };
    }

    it('counts everyone with a kept message waiting for you, and lists them, from one read for all', SLOW, async () => {
      const { bridge } = waitingBridge();
      renderApp(bridge, { screen: 'people' });
      await waitFor(() => expect(people()).toHaveLength(4));
      await waitFor(async () => expect(await showChoices()).toEqual(['All', 'Waiting for you1', 'From outside2']));
      await pick(/^Waiting for you/);
      await waitFor(() => expect(people()).toEqual([MALLORY]));
      // The menu's count is the rows shown, and the row says it as a dot and a word (W4).
      expect(choiceMenu().querySelector('[data-slot="menu-button-count"]')?.textContent).toBe('1');
      expect(main().querySelector(`li[data-person="${MALLORY}"] [data-slot="person-waiting"]`)?.textContent).toBe(
        PEOPLE_COPY.shows.waiting,
      );
      // Where Mallory never wrote, nobody waits, and the view chosen stays.
      await pick('Slack');
      expect(await within(main()).findByText(PEOPLE_COPY.nobodyHere)).toBeTruthy();
      expect(await showChoices()).toEqual(['All', 'Waiting for you0', 'From outside0']);
      // One read of the event service's messages and one of what agents did, whoever is listed: none a person. The
      // app's preloading (0.37.0) may read Messages' own first page meanwhile: People's is the page of 500.
      expect(peoplePages(bridge)).toHaveLength(1);
      expect(asked(bridge, 'activityItems').filter((call) => call.ids === undefined)).toHaveLength(1);
      expect(asked(bridge, 'searchPerson')).toEqual([]);
      expect(asked(bridge, 'eventsMessageShow')).toEqual([]);
    });

    it('while what waits is read, it says no count, not 0, and lists nobody yet', SLOW, async () => {
      const { bridge, release } = waitingBridge((call) => call.kind === 'eventsMessagesList');
      renderApp(bridge, { screen: 'people' });
      await waitFor(() => expect(people()).toHaveLength(4));
      await waitFor(() => expect(peoplePages(bridge)).toHaveLength(1));
      expect(await showChoices()).toEqual(['All', 'Waiting for you', 'From outside2']);
      await pick(/^Waiting for you/);
      await waitFor(() => expect(people()).toEqual([]));
      expect(main().querySelector('[data-slot="rows-skeleton"]')).not.toBeNull();
      expect(within(main()).queryByText(PEOPLE_COPY.nobodyHere)).toBeNull();
      release();
      await waitFor(() => expect(people()).toEqual([MALLORY]));
      expect(await showChoices()).toEqual(['All', 'Waiting for you1', 'From outside2']);
    });

    it('with no event service, nothing waits, and nothing is read to say so', SLOW, async () => {
      const { bridge } = waitingBridge();
      const none = createFakeBridge({
        installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0', present: ['core', 'gmail', 'slack'] }),
        cli: (call) => bridge.cli(call),
      });
      renderApp(none, { screen: 'people' });
      await waitFor(() => expect(people()).toHaveLength(4));
      await waitFor(async () => expect(await showChoices()).toEqual(['All', 'Waiting for you0', 'From outside2']));
      expect(asked(bridge, 'eventsMessagesList')).toEqual([]);
    });
  });
});

describe('Ask about past messages', () => {
  it(
    'is Messages’ second part: its button on Messages opens it, and the sidebar still lights Messages',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.35.0', {
        eventsMessagesList: () => ok({ messages: [], next: null }),
        activityItems: () => ok({ items: {} }),
      });
      renderApp(bridge, { screen: 'messages' });
      // Messages draws its button over a spinner first, and again once it knows the event service: the first one is gone
      // by then, and a click on it is lost. Under load that is what kept this test from ever seeing Search; take the
      // button the settled screen draws (board `Messages`: Ask about past messages… beside the title).
      await screen.findByText(MESSAGES_COPY.nothing, {}, { timeout: 15_000 });
      fireEvent.click(screen.getByRole('button', { name: MESSAGES_COPY.askPast }));
      // The whole app renders Search for the first time here: it is given room on a loaded machine.
      expect(await screen.findByRole('searchbox', { name: SEARCH_COPY.field }, { timeout: 15_000 })).toBeTruthy();
      const navigation = screen.getByRole('navigation', { name: 'Sections' });
      expect(
        within(navigation)
          .getByRole('button', { name: /^Messages/ })
          .getAttribute('aria-current'),
      ).toBe('page');
    },
  );

  it(
    'finds what people asked, each sender’s words their own, with its state joined in and its story a press away',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      renderApp(bridge, { screen: 'search' });
      await screen.findByRole('searchbox', { name: SEARCH_COPY.field });
      await ask('invoices');
      await waitFor(() => expect(main().querySelectorAll('li[data-hit]')).toHaveLength(3));
      expect(asked(bridge, 'searchQuery')).toEqual([{ kind: 'searchQuery', text: 'invoices', limit: 50 }]);
      const hits = Array.from(main().querySelectorAll<HTMLElement>('li[data-hit]'));
      for (const hit of hits) onlyText(hit);
      const [slack, gmail, hostile] = hits as [HTMLElement, HTMLElement, HTMLElement];
      // Its state, from the join (S4): reacted to, replied to, read by an agent. The steps are its story's, not the
      // card's (screen text §3).
      await waitFor(() => expect(gmail.querySelector('[data-slot="message-status"]')?.textContent).toBe('Replied'));
      expect(slack.textContent).toContain('Acknowledged');
      expect(hostile.textContent).toContain('Read by an agent');
      expect(main().querySelector('[data-slot="search-done"], [data-slot="search-step"]')).toBeNull();
      // Slack's mismatch; a partial read and one found by meaning alone, each a chip whose hover says why (T2).
      expect(within(slack).getByText(SEARCH_COPY.mismatch)).toBeTruthy();
      const chip = (hit: HTMLElement, slot: string) => hit.querySelector<HTMLElement>(`[data-slot="${slot}"]`);
      expect(chip(hostile, 'hit-partial')?.textContent).toContain(SEARCH_COPY.partialChip);
      expect(chip(hostile, 'hit-partial')?.querySelector('[data-slot="meaning"]')?.textContent).toBe(
        SEARCH_COPY.partial,
      );
      expect(chip(hostile, 'hit-by-meaning')?.querySelector('[data-slot="meaning"]')?.textContent).toBe(
        SEARCH_COPY.byMeaning,
      );
      // Found by its words too: no chip.
      expect(chip(slack, 'hit-by-meaning')).toBeNull();
      expect(hostile.textContent).toContain('<b>bold</b>');
      // How many are not searchable by meaning yet: a chip by the count, the sentence its hover.
      expect(main().querySelector('[data-slot="search-pending"] [data-slot="meaning"]')?.textContent).toBe(
        SEARCH_COPY.pending(2),
      );
      // What Ask covers, that nothing leaves this Mac and what is not encrypted (S11) are the help's (T3), with the
      // accounts Search keeps.
      for (const line of [SEARCH_COPY.notEncrypted, SEARCH_COPY.local]) {
        expect(within(main()).queryByText(line, { exact: false })).toBeNull();
      }
      fireEvent.click(within(main()).getByRole('button', { name: PAGE_HELP_COPY.open }));
      const sheet = await screen.findByRole('dialog', { name: SEARCH_COPY.heading });
      expect(within(sheet).getByText(SEARCH_COPY.notEncrypted)).toBeTruthy();
      expect(
        within(sheet).getByText(/^Ask looks through what Agent Comms saw: the messages agents read in .+/),
      ).toBeTruthy();
      fireEvent.keyDown(sheet, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // Its story, as Messages tells it, beside what was found, which stays, the hit marked.
      fireEvent.click(gmail.querySelector('[data-slot="hit-open"]') as HTMLElement);
      expect(await screen.findByRole('region', { name: 'What happened' })).toBeTruthy();
      expect(main().querySelectorAll('li[data-hit]')).toHaveLength(3);
      expect(gmail.querySelector('[data-slot="hit-open"]')?.getAttribute('aria-current')).toBe('true');
      // Nothing an agent could reach: no other Search call ran but the reads and the indexer.
      expect(new Set(searchKinds(bridge))).toEqual(
        new Set(['searchStatus', 'searchPeople', 'searchIndex', 'searchQuery']),
      );
    },
  );

  it(
    'a found message’s story says who has it, read as Messages reads it, and Take back reads it again (0.35.0)',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.35.0', {
        takesList: () => ok(takesList),
        taking: () => ok(taking),
        takesRelease: () => ok({ account: 'x', message: 'y', state: 'open', changed: true, take: null }),
      });
      renderApp(bridge, { screen: 'search' });
      await ask('invoices');
      await waitFor(() => expect(main().querySelectorAll('li[data-hit]')).toHaveLength(3));
      // Nothing of taking is read until a story opens.
      expect(asked(bridge, 'takesList')).toEqual([]);
      const slack = main().querySelector<HTMLElement>('li[data-hit]') as HTMLElement;
      // Its story is a press away once what was done is joined in.
      await waitFor(() => expect(slack.textContent).toContain('Acknowledged'));
      fireEvent.click(slack.querySelector('[data-slot="hit-open"]') as HTMLElement);
      const who = await within(main()).findByRole('region', { name: TAKE_ACTIONS_COPY.who });
      await waitFor(() => expect(who.textContent).toContain('The agent in ~/work/acme has it'));
      // The same closed reads Messages makes, and Resend's accounts with them, as Messages reads them.
      expect(asked(bridge, 'takesList')).toEqual([{ kind: 'takesList', since: '30d' }]);
      expect(asked(bridge, 'taking')).toEqual([{ kind: 'taking' }]);
      expect(asked(bridge, 'accounts').map((call) => call.product)).toContain('resend');
      fireEvent.click(within(who).getByRole('button', { name: TAKE_ACTIONS_COPY.takeBack }));
      expect(await within(who).findByText(TAKE_ACTIONS_COPY.released)).toBeTruthy();
      expect(asked(bridge, 'takesRelease')).toEqual([
        { kind: 'takesRelease', account: 'example/slack', message: 'D0EXAMPLE1/1792927860.000100' },
      ]);
      await waitFor(() => expect(asked(bridge, 'takesList')).toHaveLength(2));
    },
  );

  it('a question core would refuse is never sent; From, When and a state narrow what is found', SLOW, async () => {
    const bridge = bridgeAt();
    renderApp(bridge, { screen: 'search' });
    await ask('a‮b');
    expect(await within(main()).findByText(SEARCH_COPY.refusedCharacter)).toBeTruthy();
    expect(asked(bridge, 'searchQuery')).toEqual([]);
    await ask('-draft');
    await waitFor(() => expect(asked(bridge, 'searchQuery')).toHaveLength(1));
    await waitFor(() => expect(main().querySelectorAll('li[data-hit]')).toHaveLength(3));
    // From, When and a state are the filter menu's (board `Ask`, L2).
    fireEvent.click(within(main()).getByRole('button', { name: /^Filters/ }));
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: SEARCH_COPY.windows.week }));
    await waitFor(() => expect(asked(bridge, 'searchQuery')).toHaveLength(2));
    const week = asked(bridge, 'searchQuery')[1];
    expect(week?.text).toBe('-draft');
    expect(week?.since).toBeLessThanOrEqual(Date.now() - 7 * 24 * 60 * 60 * 1000 + 60_000);
    await waitFor(() => expect(main().querySelector('li[data-hit] [data-slot="message-status"]')).not.toBeNull());
    await waitFor(() => expect(screen.queryAllByRole('menuitemcheckbox')).toHaveLength(0));
    fireEvent.click(within(main()).getByRole('button', { name: /^Filters/ }));
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /^Replied/ }));
    await waitFor(() => expect(main().querySelectorAll('li[data-hit]')).toHaveLength(1));
    // That a state narrows the closest 50 is the help's, not a line beside the choice (screen text T1).
    expect(within(main()).queryByText(/best 50/)).toBeNull();
    expect(SEARCH_HELP.steps.join(' ')).toContain('closest 50');
  });

  it(
    'a name in the question is offered as a suggestion, and choosing it asks again from that person only',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      renderApp(bridge, { screen: 'search' });
      await waitFor(() => expect(asked(bridge, 'searchPeople')).toHaveLength(1));
      await ask('what did David Example ask about invoices');
      const suggestion = await waitFor(() => {
        const found = main().querySelector<HTMLElement>('[data-slot="search-suggestion"]');
        expect(found).not.toBeNull();
        return found as HTMLElement;
      });
      // That a name proves nothing is the help's: the offers stand alone (screen text T1).
      expect(suggestion.textContent).not.toContain('Names prove nothing');
      expect(SEARCH_HELP.steps.join(' ')).toContain('Names prove nothing');
      const offers = within(suggestion).getAllByRole('button', { name: /^Only from/ });
      expect(offers).toHaveLength(2);
      fireEvent.click(offers[0] as HTMLElement);
      await waitFor(() => expect(asked(bridge, 'searchQuery')).toHaveLength(2));
      expect(asked(bridge, 'searchQuery')[1]).toEqual({
        kind: 'searchQuery',
        text: 'what did David Example ask about invoices',
        person: DAVID,
        limit: 50,
      });
    },
  );

  it(
    'by words only, a chip says so, and why on hover; switched off with nothing kept, it says so with the way to switch it on',
    SLOW,
    async () => {
      const words = {
        ...searchQuery,
        mode: 'words',
        pending: 0,
        model: null,
        modelNote: 'Ollama isn’t answering at http://127.0.0.1:11434',
      };
      const bridge = bridgeAt('0.35.0', { searchQuery: () => ok(words) });
      renderApp(bridge, { screen: 'search' });
      await ask('invoices');
      const line = await waitFor(() => {
        const found = main().querySelector<HTMLElement>('[data-slot="search-words-only"]');
        expect(found).not.toBeNull();
        return found as HTMLElement;
      });
      expect(within(line).getByText(SEARCH_COPY.wordsOnly)).toBeTruthy();
      expect(line.querySelector('[data-slot="meaning"]')?.textContent).toContain('Ollama isn’t answering');
      // Off, and nothing kept: nothing to ask about. The page's empty state says so, and offers to turn it on in
      // Settings; what off means is the help's.
      const off = bridgeAt('0.35.0', { searchStatus: () => ok(statusNever) });
      renderApp(off, { screen: 'search' });
      expect(await screen.findByText(ASK_COPY.off)).toBeTruthy();
      expect(screen.getByRole('button', { name: ASK_COPY.turnOn })).toBeTruthy();
      expect(SEARCH_HELP.sections?.flatMap((section) => section.lines)).toContain(SEARCH_COPY.offWhy);
      expect(asked(off, 'searchQuery')).toEqual([]);
    },
  );
});

describe('Settings → Search on this Mac', () => {
  /** The part, opened as Search's and People's links open it, once its status is read. */
  async function section(bridge: FakeBridge): Promise<HTMLElement> {
    askFor({ screen: 'settings', section: 'search' });
    renderApp(bridge, { screen: 'settings' });
    const found = await screen.findByRole('region', { name: SEARCH_SETTINGS_COPY.title });
    await within(found).findByRole('switch', { name: SEARCH_SETTINGS_COPY.switchLabel });
    return found;
  }

  /** Search on, keeping only `aliases` of the fixture's accounts. */
  function statusKeeping(aliases: readonly string[]): typeof statusOn {
    return { ...statusOn, accounts: statusOn.accounts.filter((account) => aliases.includes(account.alias)) };
  }

  /** The row of `alias` under From these accounts. */
  function rowOf(found: HTMLElement, alias: string): HTMLElement {
    const row = found.querySelector<HTMLElement>(`[data-account="${alias}"]`);
    expect(row).not.toBeNull();
    return row as HTMLElement;
  }

  /** The switch of `alias`'s row, once the accounts are read. */
  function findSwitch(found: HTMLElement, alias: string): Promise<HTMLElement> {
    return within(found).findByRole('switch', { name: SEARCH_SETTINGS_COPY.accountSwitch(alias) });
  }

  /** The part's banner's count, while its draft holds changes. */
  const barCount = () =>
    document.querySelector('[data-slot="draft-bar"] [data-slot="draft-count"]')?.textContent ?? null;

  /** Review and approve: the dialog, once open. */
  async function review(): Promise<HTMLElement> {
    const bar = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="draft-bar"]');
      if (found === null) throw new Error('no banner');
      return found;
    });
    fireEvent.click(within(bar).getByRole('button', { name: DRAFT_COPY.review }));
    return screen.findByRole('dialog', { name: DRAFT_COPY.reviewTitle });
  }

  /** What the review lists: each change's title, Now, After and whether it waits. */
  function reviewed(dialog: HTMLElement): (string | null | undefined | boolean)[][] {
    return Array.from(dialog.querySelectorAll<HTMLElement>('[data-slot="review-change"]')).map((each) => [
      each.querySelector('[data-slot="review-title"]')?.textContent,
      each.querySelector('[data-slot="review-now"]')?.textContent,
      each.querySelector('[data-slot="review-after"]')?.textContent,
      each.hasAttribute('data-waits'),
    ]);
  }

  it('an older core gets the update line, and no Search call', SLOW, async () => {
    const bridge = bridgeAt('0.34.0');
    askFor({ screen: 'settings', section: 'search' });
    renderApp(bridge, { screen: 'settings' });
    const found = await screen.findByRole('region', { name: SEARCH_SETTINGS_COPY.title });
    expect(within(found).getByText('Needs 0.35.0 or later; this machine has 0.34.0.')).toBeTruthy();
    expect(searchKinds(bridge)).toEqual([]);
  });

  it(
    'is off by default; switching it on waits in the draft, and is approved in the app with the set',
    SLOW,
    async () => {
      let on = false;
      const bridge = bridgeAt('0.35.0', {
        searchStatus: () => ok(on ? statusOn : statusNever),
        searchOn: (call) => {
          if ((call as Extract<Call, { kind: 'searchOn' }>).appApproval === undefined) {
            return { status: 'approvalPending', approvalId: ID, preview: 'Keep the words', expiresAt: null };
          }
          on = true;
          return ok({ changed: true, on: true, accounts: [], model: null, deleted: 0, next: null });
        },
      });
      const found = await section(bridge);
      const toggle = within(found).getByRole('switch', { name: SEARCH_SETTINGS_COPY.switchLabel });
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      // That nothing leaves this Mac is in Settings' help, not a box under the switch (screen text design T3).
      expect(within(found).queryByText(SEARCH_SETTINGS_COPY.local)).toBeNull();
      expect(found.querySelector('[data-slot="search-local"]')).toBeNull();
      expect(SEARCH_SETTINGS_HELP.lines.join(' ')).toContain(SEARCH_SETTINGS_COPY.local);
      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-checked')).toBe('true');
      await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(1)));
      expect(asked(bridge, 'searchOn')).toEqual([]);
      const dialog = await review();
      expect(reviewed(dialog)).toEqual([[SEARCH_SETTINGS_COPY.switchLabel, 'Off', 'On', true]]);
      fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
      expect(await screen.findByText(DRAFT_COPY.applied)).toBeTruthy();
      expect(asked(bridge, 'searchOn')).toEqual([{ kind: 'searchOn' }, { kind: 'searchOn', appApproval: ID }]);
      expect(asked(bridge, 'approvalSetAnswer')).toEqual([
        { kind: 'approvalSetAnswer', answers: [{ kind: 'searchOn', appApproval: ID }] },
      ]);
      await waitFor(() => expect(barCount()).toBeNull());
      expect(bridge.calls.filter((call) => call.command === 'openInTerminal')).toEqual([]);
    },
  );

  it('where nothing attests the app, switching on is approved in Terminal instead', SLOW, async () => {
    platform.mac = false;
    const bridge = bridgeAt('0.35.0', {
      searchStatus: () => ok(statusNever),
      searchOn: () => ({ status: 'approvalPending', approvalId: ID, preview: 'Keep the words', expiresAt: null }),
      // Rust refuses a set where nothing attests the app.
      approvalSetAnswer: () => {
        throw { code: 'APP_REFUSED', message: 'on Windows and Linux each change is approved in Terminal' };
      },
    });
    const found = await section(bridge);
    fireEvent.click(within(found).getByRole('switch', { name: SEARCH_SETTINGS_COPY.switchLabel }));
    const dialog = await review();
    fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
    fireEvent.click(await within(dialog).findByRole('button', { name: DRAFT_COPY.approveInTerminal }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args)).toEqual([
        { kind: 'change', call: { kind: 'searchOn' }, revoke: ID },
      ]),
    );
    expect(asked(bridge, 'searchOn')).toEqual([{ kind: 'searchOn' }]);
  });

  it(
    'off and an account taken out apply as they are sent and ask nobody; words only applies at once',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.35.0', {
        searchOff: () => ok({ changed: true, on: false, accounts: [], model: null, deleted: 0, next: null }),
        searchAccountsRemove: () => ok({ changed: true, on: true, accounts: [], model: null, deleted: 3, next: null }),
        searchModelNone: () => ok({ changed: true, on: true, accounts: [], model: null, deleted: 0, next: null }),
      });
      const found = await section(bridge);
      fireEvent.click(await findSwitch(found, 'example/gmail'));
      expect(rowOf(found, 'example/gmail').querySelector('[data-slot="draft-changed"]')).not.toBeNull();
      fireEvent.click(within(found).getByRole('switch', { name: SEARCH_SETTINGS_COPY.switchLabel }));
      await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(2)));
      expect(asked(bridge, 'searchAccountsRemove')).toEqual([]);
      // Words only is not part of the draft: it applies at once.
      fireEvent.click(within(found).getByRole('button', { name: SEARCH_SETTINGS_COPY.wordsOnly }));
      expect(await within(found).findByText(SEARCH_SETTINGS_COPY.wordsOnlyApplied)).toBeTruthy();
      const dialog = await review();
      expect(reviewed(dialog).map((each) => each[3])).toEqual([false, false]);
      fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
      expect(await screen.findByText(DRAFT_COPY.applied)).toBeTruthy();
      expect(asked(bridge, 'searchAccountsRemove')).toEqual([
        { kind: 'searchAccountsRemove', account: 'example/gmail' },
      ]);
      expect(asked(bridge, 'searchOff')).toEqual([{ kind: 'searchOff' }]);
      expect(asked(bridge, 'approvalSetAnswer')).toEqual([]);
      expect(bridge.calls.filter((call) => call.command === 'openInTerminal')).toEqual([]);
    },
  );

  it(
    'switching accounts on chooses them; Search switched on and every account chosen are approved in one set',
    SLOW,
    async () => {
      let kept: string[] = [];
      let on = false;
      const OTHER = 'ap_0123456789ABCDEFGHJKMNPQR2';
      const bridge = bridgeAt('0.37.0', {
        searchStatus: () => ok({ ...statusKeeping(kept), on }),
        searchOn: (call) => {
          if ((call as Extract<Call, { kind: 'searchOn' }>).appApproval === undefined)
            return { status: 'approvalPending', approvalId: ID, preview: 'Keep the words', expiresAt: null };
          on = true;
          return ok({ changed: true, on: true, accounts: [], model: null, deleted: 0, next: null });
        },
        searchAccountsAdd: (call) => {
          const add = call as Extract<Call, { kind: 'searchAccountsAdd' }>;
          if (add.appApproval === undefined)
            return { status: 'approvalPending', approvalId: OTHER, preview: 'Keep more', expiresAt: null };
          kept = [...add.accounts];
          return ok({ changed: true, on: true, accounts: [], model: null, deleted: 0, next: null });
        },
      });
      on = false;
      const found = await section(bridge);
      fireEvent.click(within(found).getByRole('switch', { name: SEARCH_SETTINGS_COPY.switchLabel }));
      const gmail = await findSwitch(found, 'example/gmail');
      const slack = await findSwitch(found, 'example/slack');
      expect(gmail.getAttribute('aria-checked')).toBe('false');
      fireEvent.click(gmail);
      fireEvent.click(slack);
      expect(gmail.getAttribute('aria-checked')).toBe('true');
      await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(3)));
      expect(asked(bridge, 'searchAccountsAdd')).toEqual([]);
      const dialog = await review();
      expect(reviewed(dialog)).toEqual([
        [SEARCH_SETTINGS_COPY.switchLabel, 'Off', 'On', true],
        ['example/gmail', SEARCH_SETTINGS_COPY.notKeptChip, SEARCH_SETTINGS_COPY.keptChip, true],
        ['example/slack', SEARCH_SETTINGS_COPY.notKeptChip, SEARCH_SETTINGS_COPY.keptChip, true],
      ]);
      fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
      expect(await screen.findByText(DRAFT_COPY.applied)).toBeTruthy();
      // One prompt for both: Search switched on and the accounts kept, in one set.
      expect(asked(bridge, 'approvalSetAnswer')).toEqual([
        {
          kind: 'approvalSetAnswer',
          answers: [
            { kind: 'searchOn', appApproval: ID },
            { kind: 'searchAccountsAdd', accounts: ['example/gmail', 'example/slack'], appApproval: OTHER },
          ],
        },
      ]);
      await waitFor(() => expect(barCount()).toBeNull());
      expect(gmail.getAttribute('aria-checked')).toBe('true');
      expect(slack.getAttribute('aria-checked')).toBe('true');
      expect(bridge.calls.filter((call) => call.command === 'revokePreview')).toEqual([]);
    },
  );

  it('the review’s Cancel sends nothing; Discard empties the draft', SLOW, async () => {
    const bridge = bridgeAt('0.37.0', { searchStatus: () => ok(statusKeeping([])) });
    const found = await section(bridge);
    const gmail = await findSwitch(found, 'example/gmail');
    fireEvent.click(gmail);
    const dialog = await review();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
    fireEvent.click(
      within(document.querySelector('[data-slot="draft-bar"]') as HTMLElement).getByRole('button', {
        name: DRAFT_COPY.discard,
      }),
    );
    await waitFor(() => expect(barCount()).toBeNull());
    expect(gmail.getAttribute('aria-checked')).toBe('false');
    expect(asked(bridge, 'searchAccountsAdd')).toEqual([]);
  });

  it('changes not applied hold the way out of the part: leaving asks first', SLOW, async () => {
    const bridge = bridgeAt('0.37.0', { searchStatus: () => ok(statusKeeping([])) });
    const found = await section(bridge);
    fireEvent.click(await findSwitch(found, 'example/gmail'));
    await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(1)));
    const navigation = screen.getByRole('navigation', { name: 'Sections' });
    fireEvent.click(within(navigation).getByRole('button', { name: 'Overview' }));
    const question = await screen.findByRole('alertdialog');
    expect(question.textContent).toContain(DRAFT_COPY.leaveTitle(1));
    fireEvent.click(within(question).getByRole('button', { name: DRAFT_COPY.stay }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
    expect(asked(bridge, 'searchAccountsAdd')).toEqual([]);
  });

  it('on a core before 0.37.0, one account is kept per change', SLOW, async () => {
    const bridge = bridgeAt('0.36.0', { searchStatus: () => ok(statusKeeping([])) });
    const found = await section(bridge);
    const gmail = await findSwitch(found, 'example/gmail');
    const slack = await findSwitch(found, 'example/slack');
    fireEvent.click(gmail);
    fireEvent.click(slack);
    // Choosing another replaces the choice.
    expect(gmail.getAttribute('aria-checked')).toBe('false');
    expect(slack.getAttribute('aria-checked')).toBe('true');
    // Why only one is in Settings' help, not a line under the list (screen text design T1).
    expect(found.textContent).not.toContain(SEARCH_SETTINGS_COPY.oneAtATime);
    expect(SEARCH_SETTINGS_HELP.lines.join(' ')).toContain(SEARCH_SETTINGS_COPY.oneAtATime);
    const dialog = await review();
    expect(reviewed(dialog).map((each) => each[0])).toEqual(['example/slack']);
  });

  it('the model is one of the reviewed list at an address on this Mac, approved in the app', SLOW, async () => {
    const bridge = bridgeAt('0.35.0', {
      searchModelSet: (call) =>
        (call as Extract<Call, { kind: 'searchModelSet' }>).appApproval === undefined
          ? { status: 'approvalPending', approvalId: ID, preview: 'Make kept messages searchable', expiresAt: null }
          : ok({ changed: true, on: true, accounts: [], model: null, deleted: 0, next: 'ollama pull bge-m3:latest' }),
    });
    const found = await section(bridge);
    const model = within(found).getByRole('region', { name: SEARCH_SETTINGS_COPY.model });
    expect(within(model).getByText(SEARCH_SETTINGS_COPY.states.running)).toBeTruthy();
    expect(within(model).getByText(SEARCH_SETTINGS_COPY.localOnlyOff)).toBeTruthy();
    // An address off this Mac is never sent.
    const address = within(model).getByRole('textbox', { name: SEARCH_SETTINGS_COPY.address });
    fireEvent.change(address, { target: { value: 'http://example.com:11434' } });
    fireEvent.click(within(model).getByRole('button', { name: SEARCH_SETTINGS_COPY.use }));
    expect(await within(model).findByText(SEARCH_SETTINGS_COPY.addressRefused)).toBeTruthy();
    expect(asked(bridge, 'searchModelSet')).toEqual([]);
    fireEvent.change(address, { target: { value: 'http://[::1]:11434' } });
    await choose(model, SEARCH_SETTINGS_COPY.choose, /^bge-m3:latest/);
    fireEvent.click(within(model).getByRole('button', { name: SEARCH_SETTINGS_COPY.use }));
    const title = SEARCH_SETTINGS_COPY.askModel('bge-m3:latest', 'http://[::1]:11434').title;
    const asking = await within(model).findByRole('region', { name: title });
    fireEvent.click(within(asking).getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(asked(bridge, 'searchModelSet')).toEqual([
        { kind: 'searchModelSet', address: 'http://[::1]:11434', model: 'bge-m3:latest' },
        { kind: 'searchModelSet', address: 'http://[::1]:11434', model: 'bge-m3:latest', appApproval: ID },
      ]),
    );
  });

  it('Rebuild makes vectors again step by step; Delete everything asks first, then deletes at once', SLOW, async () => {
    let left = 3;
    const bridge = bridgeAt('0.35.0', {
      searchRebuild: () => {
        left = 2;
        return ok({ ran: true, busy: false, taken: 0, embedded: 2, pending: left, pruned: 0, model: null });
      },
      searchIndex: () => {
        left = Math.max(0, left - 2);
        return ok({ ran: true, busy: false, taken: 0, embedded: 2, pending: left, pruned: 0, model: null });
      },
      searchDeleteAll: () => ok({ folder: '/example/home/state/search', files: 4, keyDeleted: true }),
    });
    const found = await section(bridge);
    const again = within(found).getByRole('region', { name: SEARCH_SETTINGS_COPY.again });
    fireEvent.click(within(again).getByRole('button', { name: SEARCH_SETTINGS_COPY.rebuild }));
    expect(await within(again).findByText(SEARCH_SETTINGS_COPY.rebuilt)).toBeTruthy();
    expect(asked(bridge, 'searchRebuild')).toEqual([{ kind: 'searchRebuild', budget: 20 }]);
    expect(asked(bridge, 'searchIndex')).toContainEqual({ kind: 'searchIndex', budget: 20 });
    fireEvent.click(within(again).getByRole('button', { name: SEARCH_SETTINGS_COPY.deleteAll }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(SEARCH_SETTINGS_COPY.deleteBody(4))).toBeTruthy();
    expect(asked(bridge, 'searchDeleteAll')).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: SEARCH_SETTINGS_COPY.deleteAction }));
    expect(await within(again).findByText(SEARCH_SETTINGS_COPY.deleted(4, true))).toBeTruthy();
    expect(asked(bridge, 'searchDeleteAll')).toEqual([{ kind: 'searchDeleteAll' }]);
  });

  it('says what is kept, for how long, and what is and is not protected', SLOW, async () => {
    const found = await section(bridgeAt());
    // What is kept, and only from what, is behind "What it keeps" beside the part's name.
    expect(within(found).queryByText(SEARCH_SETTINGS_COPY.coverage)).toBeNull();
    fireEvent.click(within(found).getByRole('button', { name: SEARCH_SETTINGS_COPY.whatItKeeps }));
    const keeps = await screen.findByRole('dialog', { name: SEARCH_SETTINGS_COPY.kept });
    expect(within(keeps).getByText(SEARCH_SETTINGS_COPY.coverage)).toBeTruthy();
    expect(within(keeps).getByText(SEARCH_SETTINGS_COPY.about)).toBeTruthy();
    fireEvent.keyDown(keeps, { key: 'Escape' });
    // Each account says whether it is kept.
    expect(within(found).getByRole('region', { name: SEARCH_SETTINGS_COPY.keptAccounts })).toBeTruthy();
    expect(within(found).getByText(SEARCH_SETTINGS_COPY.howLongLine(30))).toBeTruthy();
    // How to change it, what a model does, and what Rebuild and Delete everything do, are in Settings' help.
    for (const moved of [
      SEARCH_SETTINGS_COPY.howLongChange,
      SEARCH_SETTINGS_COPY.modelAbout,
      SEARCH_SETTINGS_COPY.rebuildWhy,
      SEARCH_SETTINGS_COPY.deleteWhy,
    ]) {
      expect(within(found).queryByText(moved)).toBeNull();
      expect(SEARCH_SETTINGS_HELP.lines.join(' ')).toContain(moved);
    }
    const where = within(found).getByRole('region', { name: SEARCH_SETTINGS_COPY.whereKept });
    expect(within(where).getByText(SEARCH_SETTINGS_COPY.backupStates.excluded)).toBeTruthy();
    expect(within(where).getByText(SEARCH_SETTINGS_COPY.diskStates.on)).toBeTruthy();
    expect(within(where).getByText(/^Treat this folder like your mail/)).toBeTruthy();
    expect(found.querySelector('[data-slot="search-kept"]')?.textContent).toContain('4 messages from 3 people');
  });

  it('a failure core gives is said, and changes nothing', SLOW, async () => {
    const bridge = bridgeAt('0.35.0', {
      searchStatus: () => ok(statusNever),
      searchOn: () => failed('APPROVAL_REQUIRED', 'only a person can let Search on this machine keep more'),
    });
    const found = await section(bridge);
    fireEvent.click(within(found).getByRole('switch', { name: SEARCH_SETTINGS_COPY.switchLabel }));
    const dialog = await review();
    fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
    expect(await within(dialog).findByText(/only a person can let Search/)).toBeTruthy();
    expect(barCount()).toBe(DRAFT_COPY.notApplied(1));
  });
});
