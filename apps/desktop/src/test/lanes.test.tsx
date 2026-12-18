import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readSessions } from '../activity.ts';
import { APPROVE_CARD_COPY } from '../components/ApproveCard.tsx';
import { IN_APP_COPY } from '../components/ApproveInApp.tsx';
import { JOURNEY_COPY } from '../components/Journey.tsx';
import { COPY } from '../copy.ts';
import type { Call, PersonAct, TerminalCommand } from '../ipc.ts';
import {
  filterLanes,
  folderWords,
  freeLanes,
  HOME_FOLDER,
  itemLane,
  type LaneView,
  narrowingRule,
  readLaneList,
  readUnbound,
  sessionRows,
  sessionTitle,
  shownFolder,
} from '../lanes.ts';
import { askFor } from '../navigation.tsx';
import { readQueueList } from '../queue.ts';
import { lastPart } from '../screens/projects/standing.ts';
import { callsWords, SESSIONS_COPY, shortAgo } from '../screens/SessionsPart.tsx';
import { SETTINGS_COPY } from '../screens/Settings.tsx';
import { YOUR_AGENTS_COPY, YOUR_AGENTS_HELP } from '../screens/YourAgents.tsx';
import {
  createFakeBridge,
  type FakeBridge,
  type Fixture,
  failed,
  fakeLanes,
  fakeQueue,
  LANE_LIST,
  LANES_INSTALLATION,
  ok,
  QUEUE_LISTS,
  RECENT_SESSIONS,
} from './fake-bridge.ts';
import { renderApp } from './render.tsx';

// Binding in the app is a Mac's (screens rework §8, B1's note): jsdom is none, so a test is one only where it says so.
const platform = vi.hoisted(() => ({ mac: false }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = false;
});

/** A screen that reads under a loaded machine: each test is given room. */
const SLOW = { timeout: 30_000 };

/** The open item David's rule sent to his lane. */
const DAVID_ITEM = QUEUE_LISTS.open.items.find(
  (item) => item.rule.id === 'david-on-slack',
) as (typeof QUEUE_LISTS.open.items)[number];

/** Another item of David's rule, which it also sent to a plain queue: the event service says it is in no lane. */
const PLAIN_DAVID = 'qi_01JBH7Z3K9000000000000000P';

/** The open items as an events service older than 0.31.0 lists them: with no `lane` at all. */
const OLDER_OPEN = QUEUE_LISTS.open.items.map(({ lane: _lane, ...rest }) => rest);

/**
 * A bridge with core and the events service at `events` (0.31.0 by default, the first with lanes), answering from the
 * queue's and the lanes' fixtures over `fixtures`, with any command replaced by `handlers`.
 */
function bridgeAt(
  events = '0.31.0',
  fixtures: Partial<Record<Call['kind'] | PersonAct['kind'], Fixture>> = {},
  handlers: Parameters<typeof createFakeBridge>[0] = {},
): FakeBridge {
  return createFakeBridge(
    { installation: async () => LANES_INSTALLATION, ...handlers },
    {
      ...fakeQueue(),
      ...fakeLanes(),
      activitySessions: RECENT_SESSIONS,
      version: (call: Call) =>
        (call as Extract<Call, { kind: 'version' }>).product === 'events-daemon' ? events : '0.31.0',
      ...fixtures,
    },
  );
}

/** Every `cli` call made, in order. */
const cliCalls = (bridge: FakeBridge): Call[] =>
  bridge.calls.filter((call) => call.command === 'cli').map((call) => call.args as Call);

const laneCalls = (bridge: FakeBridge): Call[] => cliCalls(bridge).filter((call) => call.kind.startsWith('lane'));

const terminals = (bridge: FakeBridge): TerminalCommand[] =>
  bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args as TerminalCommand);

/**
 * Settings → Your agents → Sessions, where the lanes moved when the Queue folded into Active work (screens rework design
 * §6), once its sessions are read: the list of sessions.
 */
async function openSessions(bridge: FakeBridge): Promise<HTMLElement> {
  askFor({ screen: 'agent', part: 'sessions' });
  renderApp(bridge, { screen: 'agent' });
  return screen.findByRole('list', { name: SESSIONS_COPY.label }, SLOW);
}

/** A session's row in the list, by its activity key. */
async function sessionRow(key: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`li[data-session="${key}"]`);
    if (found === null) throw new Error(`no session ${key}`);
    return found;
  });
}

/** Opens a session from its row: its page beside the list. */
async function openSession(key: string): Promise<HTMLElement> {
  fireEvent.click(within(await sessionRow(key)).getByRole('button'));
  return waitFor(() => {
    const page = document.querySelector<HTMLElement>('[data-slot="session-page"]');
    if (page === null) throw new Error('no session page');
    return page;
  });
}

/** The approve card in a dialog. */
async function cardIn(dialog: HTMLElement): Promise<HTMLElement> {
  return waitFor(() => {
    const found = dialog.querySelector<HTMLElement>('[data-slot="approve-card"]');
    if (found === null) throw new Error('no card');
    return found;
  });
}

/** The window David's lane is bound to, and the one no lane is: their activity keys. */
const BOUND = '3f9a1c2e7b4d5a60';
const FREE = '7c1e5b9a0d2f4e68';

const lanes = (): LaneView[] => readLaneList(LANE_LIST, '/example/home') ?? [];

describe('Lanes: what the app reads', () => {
  it("reads `lane list` to the contract: names, rules, channels, open counts and each binding's window", () => {
    const read = readLaneList(LANE_LIST, '/example/home');
    expect(read).toEqual([
      {
        name: 'david',
        actionable: true,
        rules: ['david-on-slack'],
        channels: ['slack'],
        open: 1,
        binding: {
          window: {
            sessionId: '0f8b5c3e-2d41-4a7e-9c11-5b2e8d7f6a90',
            activityKey: '3f9a1c2e7b4d5a60',
            folder: '~/work/acme-site',
            client: { name: 'claude-code', version: '2.1.0' },
          },
          since: '2026-10-25T09:12:03.000Z',
        },
      },
      {
        name: 'billing',
        actionable: true,
        rules: ['invoices', 'receipts'],
        channels: ['gmail', 'resend'],
        open: 2,
        binding: null,
      },
    ]);
    // Not that answer at all.
    expect(readLaneList(null)).toBeNull();
    expect(readLaneList({ items: [] })).toBeNull();
    expect(readLaneList([])).toBeNull();
    // A lane with no name is left out; one outside the grammar is shown, and named in no call.
    expect(readLaneList({ lanes: [{ open: 1 }, { name: 'Has Spaces', rules: [], channels: [], open: 0 }] })).toEqual([
      { name: 'Has Spaces', actionable: false, rules: [], channels: [], open: 0, binding: null },
    ]);
    // A window id outside its grammar is not kept; core's own folderShown, when given, is taken as it is.
    const odd = readLaneList({
      lanes: [
        {
          name: 'odd',
          rules: [],
          channels: [],
          open: 0,
          binding: {
            window: { sessionId: 'NOT A UUID', activityKey: '3F9A', folder: '/x', folderShown: '~/y', client: null },
            since: null,
          },
        },
      ],
    });
    expect(odd?.[0]?.binding?.window).toEqual({ sessionId: null, activityKey: null, folder: '~/y', client: null });
  });

  it('shows a folder with the home as ~, and every other folder as it is', () => {
    expect(shownFolder('/example/home/work/acme-site', '/example/home')).toBe('~/work/acme-site');
    expect(shownFolder('/example/home', '/example/home')).toBe('~');
    expect(shownFolder('/example/home/work', '/example/home/')).toBe('~/work');
    // Another folder that only starts with the same letters is not inside the home.
    expect(shownFolder('/example/homework/x', '/example/home')).toBe('/example/homework/x');
    expect(shownFolder('/srv/work', '/example/home')).toBe('/srv/work');
    expect(shownFolder('C:\\Users\\example\\work', 'C:\\Users\\example')).toBe('~\\work');
    // Already shown, or no home to show it with: as it is.
    expect(shownFolder('~/work', '/example/home')).toBe('~/work');
    expect(shownFolder('/example/home/work', null)).toBe('/example/home/work');
    expect(shownFolder('/example/home/work', undefined)).toBe('/example/home/work');
    expect(shownFolder('/example/home/work', '')).toBe('/example/home/work');
  });

  it("reads `lane unbind`'s answer: the lane it unbound", () => {
    expect(readUnbound({ lane: 'david', unbound: true })).toBe('david');
    expect(readUnbound({ lane: 'david', unbound: false })).toBeNull();
    expect(readUnbound({ lane: 'david' })).toBeNull();
    expect(readUnbound(null)).toBeNull();
  });

  it("an item's lane is the event service's word: a lane's name, or null for a plain queue's, never guessed", () => {
    const items = readQueueList(QUEUE_LISTS.open)?.items ?? [];
    expect(items.map((item) => [item.rule.id, item.lane])).toEqual([
      ['mail-asks', null],
      ['david-on-slack', 'david'],
      ['invoices', 'billing'],
      ['family-chat', null],
      ['receipts', 'billing'],
    ]);
    for (const item of items) expect(itemLane(item, lanes()), item.rule.id).toBe(item.lane);
    // A plain queue's item from a rule that sends to a lane too: null says it is in no lane, whatever its rule.
    const plain = readQueueList({ items: [{ ...DAVID_ITEM, id: PLAIN_DAVID, lane: null }] })?.items[0];
    expect(plain?.lane).toBeNull();
    expect(itemLane(plain as never, lanes())).toBeNull();
    // A lane's name, bare or as `{ name }`; a word that is no lane's name is no lane.
    const named = readQueueList({ items: [{ ...DAVID_ITEM, lane: { name: 'billing' } }] })?.items[0];
    expect(itemLane(named as never, lanes())).toBe('billing');
    const bad = readQueueList({ items: [{ ...DAVID_ITEM, lane: 'Not A Lane' }] })?.items[0];
    expect(bad?.lane).toBeNull();
    expect(itemLane(bad as never, lanes())).toBeNull();
  });

  it("an older service's item, which says nothing of a lane, is told from the one lane its rule sends to, never a guess between two", () => {
    const items = readQueueList({ items: OLDER_OPEN })?.items ?? [];
    expect(items.every((item) => item.lane === undefined)).toBe(true);
    const byRule = (rule: string) => items.find((item) => item.rule.id === rule);
    expect(itemLane(byRule('david-on-slack') as never, lanes())).toBe('david');
    expect(itemLane(byRule('invoices') as never, lanes())).toBe('billing');
    expect(itemLane(byRule('receipts') as never, lanes())).toBe('billing');
    expect(itemLane(byRule('mail-asks') as never, lanes())).toBeNull();
    // Two lanes that a rule sends to: which one an item is in cannot be told from the rule.
    const both = [...lanes(), { ...(lanes()[0] as LaneView), name: 'david-too' }];
    expect(itemLane(byRule('david-on-slack') as never, both)).toBeNull();
  });

  it('a lane narrows the list by its one rule; a lane of two rules narrows nothing', () => {
    const [david, billing] = lanes() as [LaneView, LaneView];
    expect(narrowingRule(david)).toBe('david-on-slack');
    expect(narrowingRule(billing)).toBeNull();
    expect(narrowingRule({ ...david, rules: ['rule 1'] })).toBeNull();
    expect(
      filterLanes([...lanes(), { ...billing, name: 'Bad Name', actionable: false }]).map((lane) => lane.name),
    ).toEqual(['david', 'billing']);
  });

  it('Sessions lists each grouped window seen, with its lane, then each bound window not seen; never a command', () => {
    const sessions = readSessions(RECENT_SESSIONS)?.sessions ?? [];
    const rows = sessionRows(sessions, lanes());
    expect(rows.map((row) => [row.key, row.lane?.name ?? null, row.bindable])).toEqual([
      ['7c1e5b9a0d2f4e68', null, true],
      ['3f9a1c2e7b4d5a60', 'david', false],
    ]);
    expect(rows[1]?.calls).toEqual({ read: 7, write: 3, approval: 0 });
    // A window a lane is bound to that was not seen in the range still shows, from its binding: bound, so not bindable.
    const unseen = sessionRows([], lanes());
    expect(unseen.map((row) => [row.key, row.lane?.name, row.bindable, row.calls])).toEqual([
      ['3f9a1c2e7b4d5a60', 'david', false, null],
    ]);
    expect(unseen[0]?.firstSeen).toBe('2026-10-25T09:12:03.000Z');
    expect(freeLanes(lanes()).map((lane) => lane.name)).toEqual(['billing']);
    expect(freeLanes([...lanes(), { ...(lanes()[1] as LaneView), name: 'Odd Lane', actionable: false }])).toHaveLength(
      1,
    );
  });

  it('a session is named by its folder: a worktree by its project and its own name', () => {
    expect(sessionTitle('~/work/acme-site')).toBe('acme-site');
    expect(sessionTitle('~/work/acme-site-wt/ac-acme-123')).toBe('acme-site · ac-acme-123');
    expect(sessionTitle('/srv/code/billing-tool/')).toBe('billing-tool');
    expect(sessionTitle('C:\\Users\\example\\notes')).toBe('notes');
    expect(sessionTitle(null)).toBeNull();
    // The home itself is Home wherever a folder names something (owner, 2026-11-17); a path in it stays `~/…`.
    expect(sessionTitle('~')).toBe(HOME_FOLDER);
    expect(lastPart('~')).toBe(HOME_FOLDER);
    expect(lastPart('~/work/acme-site')).toBe('acme-site');
    expect([folderWords('~'), folderWords('~/work/acme-site'), folderWords('/srv/code')]).toEqual([
      'Home',
      '~/work/acme-site',
      '/srv/code',
    ]);
    expect(shortAgo('2026-10-25T09:40:12.000Z', Date.parse('2026-10-25T09:43:30.000Z'))).toBe('3 min');
    expect(shortAgo('2026-10-25T06:40:12.000Z', Date.parse('2026-10-25T09:43:30.000Z'))).toBe('3 h');
    expect(shortAgo('2026-10-22T06:40:12.000Z', Date.parse('2026-10-25T09:43:30.000Z'))).toBe('3 d');
    expect(callsWords({ read: 14, write: 2, approval: 1 })).toBe('Read 14 · Wrote 2 · 1 approval asked');
    expect(callsWords({ read: 0, write: 0, approval: 0 })).toBe(SESSIONS_COPY.noCalls);
  });
});

describe('Sessions: the gate', () => {
  it('an events service older than 0.31.0 asks for an update, and makes no lane call', SLOW, async () => {
    const bridge = bridgeAt('0.30.0');
    askFor({ screen: 'agent', part: 'sessions' });
    renderApp(bridge, { screen: 'agent' });
    expect(await screen.findByText('Needs 0.31.0 or later; this machine has 0.30.0.', {}, SLOW)).toBeTruthy();
    expect(laneCalls(bridge)).toEqual([]);
  });

  it("before core's activity log, it asks for an update and reads no sessions", SLOW, async () => {
    const bridge = bridgeAt('0.31.0', {}, { installation: async () => ({ ...LANES_INSTALLATION, version: '0.28.0' }) });
    askFor({ screen: 'agent', part: 'sessions' });
    renderApp(bridge, { screen: 'agent' });
    expect(await screen.findByText('Needs 0.29.0 or later; this machine has 0.28.0.', {}, SLOW)).toBeTruthy();
    expect(cliCalls(bridge).map((call) => call.kind)).not.toContain('activitySessions');
  });
});

describe('Sessions: the list beside the session', () => {
  it(
    'lists the agent sessions of the last day with their lanes, and the lane no session has above them',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      const list = await openSessions(bridge);
      await waitFor(() => expect(list.querySelectorAll('li[data-session]')).toHaveLength(2));
      // Grouped windows only, newest first: the event service's and a command's are not agent sessions.
      expect(
        Array.from(list.querySelectorAll<HTMLElement>('li[data-session]')).map((each) => each.dataset.session),
      ).toEqual([FREE, BOUND]);
      const bound = await sessionRow(BOUND);
      expect(bound.querySelector('[data-slot="row-title"]')?.textContent).toBe('acme-site');
      expect(bound.querySelector('[data-slot="row-meta"]')?.textContent).toBe('Claude Code');
      expect(bound.querySelector('[data-slot="status-mark"]')?.textContent).toBe(SESSIONS_COPY.laneOf('david'));
      expect((await sessionRow(FREE)).querySelector('[data-slot="status-mark"]')?.textContent).toBe(
        SESSIONS_COPY.noLane,
      );
      // billing has no session: said above the rows, with Bind….
      const unbound = document.querySelector('[data-slot="sessions-unbound"]') as HTMLElement;
      expect(unbound.textContent).toContain(`billing ${SESSIONS_COPY.hasNoSession}`);
      expect(within(unbound).getByRole('button', { name: SESSIONS_COPY.bind })).toBeTruthy();
      // The switch counts the sessions listed (W4).
      await waitFor(() => expect(document.querySelector('[data-slot="sessions-count"]')?.textContent).toBe('2'));
      // Reading changes nothing: no unbind, no terminal.
      expect(laneCalls(bridge).filter((call) => call.kind !== 'laneList')).toEqual([]);
      expect(cliCalls(bridge)).toContainEqual({ kind: 'activitySessions', since: '24h' });
      expect(terminals(bridge)).toEqual([]);
    },
  );

  it('a session’s page: its app and folder, its lane with Unbind…, its calls; no raw ids on it', SLOW, async () => {
    await openSessions(bridgeAt());
    const page = await openSession(BOUND);
    expect(page.querySelector('[data-slot="detail-title"]')?.textContent).toBe('acme-site');
    const meta = page.querySelector('[data-slot="detail-meta"]')?.textContent ?? '';
    expect(meta).toContain('Claude Code');
    expect(meta).toContain('~/work/acme-site');
    const lane = page.querySelector('[data-slot="session-lane"]') as HTMLElement;
    expect(lane.textContent).toContain('david');
    expect(lane.textContent).toContain(SESSIONS_COPY.openWords(1));
    // The lane's workflow by its name, as the queue's counts give it; never its id.
    expect(lane.textContent).toContain('David on Slack');
    expect(within(lane).getByRole('button', { name: SESSIONS_COPY.unbind })).toBeTruthy();
    expect(page.querySelector('[data-slot="session-calls"]')?.textContent).toContain('Read 7 · Wrote 3');
    // What a lane is, in its ⓘ (I1), not a line on the page.
    expect(within(page).getByRole('button', { name: 'About Lane' })).toBeTruthy();
    for (const id of [BOUND, '0f8b5c3e']) expect(page.textContent).not.toContain(id);
    // A session no lane wakes: Bind a lane….
    const free = await openSession(FREE);
    expect(free.querySelector('[data-slot="session-lane"]')?.textContent).toContain(SESSIONS_COPY.noLaneWakes);
    expect(within(free).getByRole('button', { name: SESSIONS_COPY.bindALane })).toBeTruthy();
  });

  it('no agent session in the last day: one empty state', SLOW, async () => {
    const lone = { ...RECENT_SESSIONS, sessions: RECENT_SESSIONS.sessions.filter((each) => !each.grouped) };
    askFor({ screen: 'agent', part: 'sessions' });
    renderApp(bridgeAt('0.31.0', { activitySessions: lone, laneList: { lanes: [] } }), { screen: 'agent' });
    expect(await screen.findByText(SESSIONS_COPY.noSessions, {}, SLOW)).toBeTruthy();
    expect(document.querySelector('[data-slot="page-empty"]')).not.toBeNull();
  });

  it('a lane list that cannot be read: one error state, with Try again', SLOW, async () => {
    const bridge = bridgeAt();
    const cli = bridge.cli;
    let reads = 0;
    bridge.cli = async (call) => {
      if (call.kind !== 'laneList') return cli(call);
      reads += 1;
      return failed('CLI_FAILED', 'The lanes could not be listed.');
    };
    askFor({ screen: 'agent', part: 'sessions' });
    renderApp(bridge, { screen: 'agent' });
    expect(await screen.findByText(SESSIONS_COPY.couldNotRead, {}, SLOW)).toBeTruthy();
    expect(screen.getByText('The lanes could not be listed.')).toBeTruthy();
    const before = reads;
    fireEvent.click(screen.getByRole('button', { name: COPY.tryAgain }));
    await waitFor(() => expect(reads).toBeGreaterThan(before));
  });

  it('what a lane is, and why binding is at the terminal, are the help’s, in their words', () => {
    expect(YOUR_AGENTS_HELP.steps).toContain(SESSIONS_COPY.about);
    expect(SESSIONS_COPY.about).toContain('Other agent sessions never see its items');
    expect(YOUR_AGENTS_HELP.steps).toContain(SESSIONS_COPY.bindHint);
    expect(SESSIONS_COPY.bindHint).toBe(
      'You bind it yourself, in the app or at the terminal, so an agent can never bind itself.',
    );
  });
});

describe('Sessions: Unbind', () => {
  it(
    'its approve card says what stops; Cancel runs nothing; Unbind runs exactly `lane unbind <lane>`, once',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      await openSessions(bridge);
      let page = await openSession(BOUND);
      fireEvent.click(within(page).getByRole('button', { name: SESSIONS_COPY.unbind }));
      let dialog = await screen.findByRole('dialog', { name: SESSIONS_COPY.unbindTitle('david') });
      let card = await cardIn(dialog);
      expect(within(card).getByRole('heading').textContent).toBe(
        APPROVE_CARD_COPY.heading(SESSIONS_COPY.stopsWaking('david', 'acme-site')),
      );
      expect(card.textContent).toContain(SESSIONS_COPY.noLongerWoken('david'));
      expect(card.textContent).toContain(SESSIONS_COPY.itemsStay(1));
      fireEvent.click(within(card).getByRole('button', { name: COPY.cancel }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(laneCalls(bridge).filter((call) => call.kind === 'laneUnbind')).toEqual([]);
      page = await openSession(BOUND);
      fireEvent.click(within(page).getByRole('button', { name: SESSIONS_COPY.unbind }));
      dialog = await screen.findByRole('dialog', { name: SESSIONS_COPY.unbindTitle('david') });
      card = await cardIn(dialog);
      fireEvent.click(within(card).getByRole('button', { name: SESSIONS_COPY.unbindAction }));
      expect(await screen.findByText(SESSIONS_COPY.unbound('david'))).toBeTruthy();
      expect(laneCalls(bridge).filter((call) => call.kind === 'laneUnbind')).toEqual([
        { kind: 'laneUnbind', lane: 'david' },
      ]);
      // Read again: the session has no lane now, and david has no session.
      await waitFor(async () =>
        expect((await sessionRow(BOUND)).querySelector('[data-slot="status-mark"]')?.textContent).toBe(
          SESSIONS_COPY.noLane,
        ),
      );
      // A tightening, applied by the app: no terminal, no approval.
      expect(terminals(bridge)).toEqual([]);
      for (const call of laneCalls(bridge)) expect(JSON.stringify(call)).not.toMatch(/approv/i);
    },
  );

  it('a lane that is no longer there says so, and the lanes are read again', SLOW, async () => {
    const bridge = bridgeAt();
    const cli = bridge.cli;
    bridge.cli = async (call) =>
      call.kind === 'laneUnbind' ? failed('NOT_FOUND', 'no lane david', null, 66) : cli(call);
    await openSessions(bridge);
    const page = await openSession(BOUND);
    const reads = laneCalls(bridge).filter((call) => call.kind === 'laneList').length;
    fireEvent.click(within(page).getByRole('button', { name: SESSIONS_COPY.unbind }));
    const card = await cardIn(await screen.findByRole('dialog'));
    fireEvent.click(within(card).getByRole('button', { name: SESSIONS_COPY.unbindAction }));
    expect(await screen.findByText(SESSIONS_COPY.gone)).toBeTruthy();
    await waitFor(() =>
      expect(laneCalls(bridge).filter((call) => call.kind === 'laneList').length).toBeGreaterThan(reads),
    );
  });

  it('a refusal says what the event service said, in the card', SLOW, async () => {
    const bridge = bridgeAt();
    const cli = bridge.cli;
    bridge.cli = async (call) =>
      call.kind === 'laneUnbind' ? failed('INTERNAL', 'the event service could not unbind it', null, 1) : cli(call);
    await openSessions(bridge);
    const page = await openSession(BOUND);
    fireEvent.click(within(page).getByRole('button', { name: SESSIONS_COPY.unbind }));
    const card = await cardIn(await screen.findByRole('dialog'));
    fireEvent.click(within(card).getByRole('button', { name: SESSIONS_COPY.unbindAction }));
    expect((await within(card).findByRole('alert')).textContent).toBe('the event service could not unbind it');
  });
});

describe('Sessions: binding a lane, as a journey', () => {
  it(
    'from the lane: which session (one with a lane already is not offered), the card, Bind in Terminal opens the bind command; done once it is bound',
    SLOW,
    async () => {
      let bound = false;
      const lanesNow = () => {
        const list = structuredClone(LANE_LIST);
        const billing = list.lanes.find((lane) => lane.name === 'billing') as { binding: unknown };
        if (bound) {
          billing.binding = {
            window: {
              sessionId: null,
              activityKey: FREE,
              folder: '/example/home/work/billing-tool',
              folderShown: '~/work/billing-tool',
              client: { name: 'cursor', version: '1.9.2' },
            },
            since: '2026-10-25T11:05:00.000Z',
          };
        }
        return list;
      };
      const bridge = bridgeAt('0.31.0', { laneList: () => lanesNow() });
      await openSessions(bridge);
      fireEvent.click(
        within(document.querySelector('[data-slot="sessions-unbound"]') as HTMLElement).getByRole('button', {
          name: SESSIONS_COPY.bind,
        }),
      );
      const journey = await screen.findByRole('dialog', { name: SESSIONS_COPY.bindTitle('billing') });
      expect(within(journey).getByText(JOURNEY_COPY.step(1, 3))).toBeTruthy();
      const choices = within(journey).getAllByRole('radio');
      expect(choices.map((each) => each.dataset.choice)).toEqual([FREE, BOUND]);
      // The session bound to david already: shown with its lane, not offered.
      const taken = choices[1] as HTMLElement;
      expect(taken.getAttribute('aria-disabled')).toBe('true');
      expect(taken.textContent).toContain(SESSIONS_COPY.laneOf('david'));
      fireEvent.click(taken);
      const next = within(journey).getByRole('button', { name: SESSIONS_COPY.continue }) as HTMLButtonElement;
      expect(next.disabled).toBe(true);
      fireEvent.click(choices[0] as HTMLElement);
      expect(next.disabled).toBe(false);
      fireEvent.click(next);
      const card = await cardIn(journey);
      expect(within(journey).getByText(JOURNEY_COPY.step(2, 3))).toBeTruthy();
      expect(within(card).getByRole('heading').textContent).toBe(
        APPROVE_CARD_COPY.heading(SESSIONS_COPY.wakes('billing', 'billing-tool')),
      );
      expect(card.textContent).toContain(SESSIONS_COPY.woken('billing', 2));
      // Bind in Terminal opens the bind command for that window's activity key, and nothing else.
      fireEvent.click(within(card).getByRole('button', { name: SESSIONS_COPY.bindInTerminal }));
      expect(await within(journey).findByText('Opened in Terminal.')).toBeTruthy();
      expect(within(journey).getByText(SESSIONS_COPY.afterTerminal('billing'))).toBeTruthy();
      expect(terminals(bridge)).toEqual([{ kind: 'laneBind', lane: 'billing', window: FREE }]);
      // The app never binds: no call does, and nothing is approved.
      expect(cliCalls(bridge).map((call) => call.kind)).not.toContain('laneBind');
      for (const call of laneCalls(bridge)) expect(JSON.stringify(call)).not.toMatch(/approv/i);
      // The person confirms it in Terminal and comes back: the lanes are read again, and the journey is done.
      bound = true;
      act(() => {
        window.dispatchEvent(new Event('focus'));
      });
      expect(await within(journey).findByText(/billing wakes billing-tool/)).toBeTruthy();
      fireEvent.click(within(journey).getByRole('button', { name: SESSIONS_COPY.openSession }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(await screen.findByText(SESSIONS_COPY.bound('billing'))).toBeTruthy();
      expect((await sessionRow(FREE)).querySelector('[data-slot="status-mark"]')?.textContent).toBe(
        SESSIONS_COPY.laneOf('billing'),
      );
    },
  );

  /** The lanes as `lane list` answers once `billing` is bound to the free session, or before. */
  const lanesWith = (bound: boolean) => {
    const list = structuredClone(LANE_LIST);
    const billing = list.lanes.find((lane) => lane.name === 'billing') as { binding: unknown };
    if (bound)
      billing.binding = {
        window: {
          sessionId: null,
          activityKey: FREE,
          folder: '/example/home/work/billing-tool',
          folderShown: '~/work/billing-tool',
          client: { name: 'cursor', version: '1.9.2' },
        },
        since: '2026-10-25T11:05:00.000Z',
      };
    return list;
  };

  /** Every `laneBind` the window asked Rust for: the lane and the session, and nothing typed. */
  const binds = (bridge: FakeBridge) =>
    bridge.calls.filter((call) => call.command === 'laneBind').map((call) => call.args);

  it(
    'on a Mac, with the events service’s 0.37.0: Bind has macOS confirm it’s you, then binds in the app, nothing typed',
    SLOW,
    async () => {
      platform.mac = true;
      let bound = false;
      let confirm: (() => void) | null = null;
      const bridge = bridgeAt(
        '0.37.0',
        { laneList: () => lanesWith(bound) },
        {
          // Rust waits for macOS before it answers: the test holds the answer until it says yes.
          laneBind: (lane: string) =>
            new Promise((resolve) => {
              confirm = () => {
                bound = true;
                resolve(ok({ lane, binding: lanesWith(true).lanes.find((each) => each.name === lane)?.binding }));
              };
            }),
        },
      );
      await openSessions(bridge);
      const page = await openSession(FREE);
      fireEvent.click(within(page).getByRole('button', { name: SESSIONS_COPY.bindALane }));
      const journey = await screen.findByRole('dialog');
      const card = await cardIn(journey);
      expect(within(card).queryByRole('button', { name: SESSIONS_COPY.bindInTerminal })).toBeNull();
      // Nothing to type: the proof is macOS's, and Rust hands the CLI the lane's name.
      expect(within(card).queryByRole('textbox')).toBeNull();
      const bind = within(card).getByRole('button', { name: SESSIONS_COPY.bindHere }) as HTMLButtonElement;
      expect(bind.disabled).toBe(false);
      fireEvent.click(bind);
      // While macOS asks, the card says so.
      expect((await within(card).findByRole('status')).textContent).toBe(IN_APP_COPY.confirming);
      expect(binds(bridge)).toEqual([['billing', FREE]]);
      (confirm as unknown as () => void)();
      expect(await within(journey).findByText(/billing wakes billing-tool/)).toBeTruthy();
      // In the app, nothing opens a terminal, nothing goes through `cli`, and nothing is approved.
      expect(terminals(bridge)).toEqual([]);
      expect(laneCalls(bridge).map((call) => call.kind)).not.toContain('laneBind');
      for (const call of bridge.calls.filter((each) => each.command === 'laneBind'))
        expect(JSON.stringify(call)).not.toMatch(/approv|typed/i);
    },
  );

  it('on a Mac, a cancelled macOS prompt binds nothing, and the card says so in one line', SLOW, async () => {
    platform.mac = true;
    const bridge = bridgeAt(
      '0.37.0',
      { laneList: () => lanesWith(false) },
      {
        laneBind: async () => failed('APP_NOT_CONFIRMED', 'Not done: macOS didn’t confirm it was you.', null, -1),
      },
    );
    await openSessions(bridge);
    const page = await openSession(FREE);
    fireEvent.click(within(page).getByRole('button', { name: SESSIONS_COPY.bindALane }));
    const journey = await screen.findByRole('dialog');
    const card = await cardIn(journey);
    fireEvent.click(within(card).getByRole('button', { name: SESSIONS_COPY.bindHere }));
    expect((await within(card).findByRole('alert')).textContent).toBe('Not done: macOS didn’t confirm it was you.');
    // Still the card, Bind there to try again; nothing bound, no terminal.
    expect(within(card).getByRole('button', { name: SESSIONS_COPY.bindHere })).toBeTruthy();
    expect(journey.querySelector('[data-slot="bind-done"]')).toBeNull();
    expect(terminals(bridge)).toEqual([]);
  });

  it(
    'on a Mac where the event service refuses the app as unattested, the card falls back to Bind in Terminal',
    SLOW,
    async () => {
      platform.mac = true;
      const bridge = bridgeAt(
        '0.37.0',
        {},
        {
          laneBind: async () =>
            failed(
              'APPROVAL_REQUIRED',
              'nothing on this platform attests that the Agent Comms app started this',
              null,
              10,
            ),
        },
      );
      await openSessions(bridge);
      const page = await openSession(FREE);
      fireEvent.click(within(page).getByRole('button', { name: SESSIONS_COPY.bindALane }));
      const card = await cardIn(await screen.findByRole('dialog'));
      fireEvent.click(within(card).getByRole('button', { name: SESSIONS_COPY.bindHere }));
      fireEvent.click(await within(card).findByRole('button', { name: SESSIONS_COPY.bindInTerminal }));
      await waitFor(() => expect(terminals(bridge)).toEqual([{ kind: 'laneBind', lane: 'billing', window: FREE }]));
    },
  );

  it('on a Mac with an events service before 0.37.0, binding stays at the terminal', SLOW, async () => {
    platform.mac = true;
    const bridge = bridgeAt('0.36.0');
    await openSessions(bridge);
    const page = await openSession(FREE);
    fireEvent.click(within(page).getByRole('button', { name: SESSIONS_COPY.bindALane }));
    const card = await cardIn(await screen.findByRole('dialog'));
    expect(within(card).getByRole('button', { name: SESSIONS_COPY.bindInTerminal })).toBeTruthy();
    expect(within(card).queryByRole('button', { name: SESSIONS_COPY.bindHere })).toBeNull();
  });

  it('from a session, with one lane free: the journey opens at its card, the lane said', SLOW, async () => {
    const bridge = bridgeAt();
    await openSessions(bridge);
    const page = await openSession(FREE);
    fireEvent.click(within(page).getByRole('button', { name: SESSIONS_COPY.bindALane }));
    const journey = await screen.findByRole('dialog', { name: SESSIONS_COPY.bindForTitle('billing-tool') });
    expect(within(journey).getByText(JOURNEY_COPY.step(2, 3))).toBeTruthy();
    expect(journey.querySelector('[data-done="lane"]')?.textContent).toContain('billing');
    expect(await cardIn(journey)).toBeTruthy();
  });

  it('with no terminal, the bind command is copied, and the card says so', SLOW, async () => {
    const bridge = bridgeAt(
      '0.31.0',
      {},
      { openInTerminal: async () => ({ outcome: 'copied', reason: 'noTerminal', revoked: null }) },
    );
    await openSessions(bridge);
    const page = await openSession(FREE);
    fireEvent.click(within(page).getByRole('button', { name: SESSIONS_COPY.bindALane }));
    const card = await cardIn(await screen.findByRole('dialog'));
    fireEvent.click(within(card).getByRole('button', { name: SESSIONS_COPY.bindInTerminal }));
    expect(await within(card).findByText(COPY.noTerminal)).toBeTruthy();
  });

  it('every session has a lane already: it says so, with Unbind for the least recent one’s', SLOW, async () => {
    const all = structuredClone(LANE_LIST);
    all.lanes.push({
      name: 'receipts',
      rules: [{ id: 'receipts' }],
      channels: ['gmail'],
      open: 0,
      binding: {
        window: {
          sessionId: '0f8b5c3e-2d41-4a7e-9c11-5b2e8d7f6a91',
          activityKey: FREE,
          folder: '/example/home/work/billing-tool',
          folderShown: '~/work/billing-tool',
          client: { name: 'cursor', version: '1.9.2' },
        },
        since: '2026-10-25T11:00:00.000Z',
      },
    } as never);
    await openSessions(bridgeAt('0.31.0', { laneList: all }));
    fireEvent.click(
      within(await waitFor(() => document.querySelector('[data-slot="sessions-unbound"]') as HTMLElement)).getByRole(
        'button',
        { name: SESSIONS_COPY.bind },
      ),
    );
    const journey = await screen.findByRole('dialog', { name: SESSIONS_COPY.bindTitle('billing') });
    const stuck = journey.querySelector('[data-slot="sessions-all-bound"]') as HTMLElement;
    expect(stuck.textContent).toContain(SESSIONS_COPY.allBound);
    fireEvent.click(within(stuck).getByRole('button', { name: SESSIONS_COPY.unbindLane('david') }));
    expect(await screen.findByRole('dialog', { name: SESSIONS_COPY.unbindTitle('david') })).toBeTruthy();
  });

  it('opens from Your agents’ switch too', SLOW, async () => {
    renderApp(bridgeAt(), { screen: 'agent' });
    const parts = await screen.findByRole('group', { name: YOUR_AGENTS_COPY.parts }, SLOW);
    fireEvent.click(within(parts).getByRole('button', { name: /^Sessions/ }));
    expect(await screen.findByRole('list', { name: SESSIONS_COPY.label }, SLOW)).toBeTruthy();
  });
});

/*
 * The frame stays put (the owner, 2026-11-18: opening Sessions folded Settings' parts into a "Your agents ▾" menu and
 * moved the switch under it, "the layout is not consistent"): main sidebar, Settings' rail, then the part, whose heading
 * keeps its switch at its right whichever part is shown, and whose list and session split the content under it.
 */
describe('Your agents in Settings: one frame for both its parts', () => {
  const settingsRail = () => screen.getByRole('navigation', { name: SETTINGS_COPY.rail });

  it('keeps Settings’ rail a column of its own while Sessions shows its list beside the session', SLOW, async () => {
    await openSessions(bridgeAt());
    const page = await openSession(BOUND);
    // The rail is where it always is, never a menu.
    expect(settingsRail().closest('[data-slot="screen-rail"]')).not.toBeNull();
    expect(document.querySelector('[data-section-menu]')).toBeNull();
    expect(
      within(settingsRail())
        .getByRole('button', { name: /Your agents/ })
        .getAttribute('aria-current'),
    ).toBe('page');
    // The list and the session split the content to the rail's right, under the part's heading.
    const split = document.querySelector('[data-slot="list-detail-split"]') as HTMLElement;
    expect(split.querySelector('[data-slot="list-detail-list"]')).not.toBeNull();
    expect(split.contains(page)).toBe(true);
    expect(document.querySelector('[data-slot="screen-rail"]')?.contains(split)).toBe(false);
    expect(document.querySelector('[data-slot="screen-list"]')?.childElementCount).toBe(0);
    const part = split.closest('[data-slot="screen-part"]') as HTMLElement;
    const heading = part.querySelector('[data-slot="part-heading"]') as HTMLElement;
    expect(heading.compareDocumentPosition(split) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it(
    'keeps the switch at the right of the part’s heading on both tabs, and nothing before it moves',
    SLOW,
    async () => {
      renderApp(bridgeAt(), { screen: 'agent' });
      const parts = await screen.findByRole('group', { name: YOUR_AGENTS_COPY.parts }, SLOW);
      const placeOf = (switcher: HTMLElement) => {
        const heading = switcher.closest('[data-slot="part-heading"]') as HTMLElement;
        return {
          heading,
          title: heading.querySelector('h2'),
          // The switch is the heading's last thing, at its far end.
          last: heading.lastElementChild?.contains(switcher) === true,
          rail: settingsRail().closest('[data-slot="screen-rail"]'),
        };
      };
      const before = placeOf(parts);
      expect(before.title?.textContent).toBe(YOUR_AGENTS_COPY.title);
      expect(before.last).toBe(true);
      fireEvent.click(within(parts).getByRole('button', { name: /^Sessions/ }));
      expect(await screen.findByRole('list', { name: SESSIONS_COPY.label }, SLOW)).toBeTruthy();
      const after = screen.getByRole('group', { name: YOUR_AGENTS_COPY.parts });
      // The same switch, in the same heading, with the same title before it: none of it drawn again elsewhere.
      expect(after).toBe(parts);
      const now = placeOf(after);
      expect(now.heading).toBe(before.heading);
      expect(now.title).toBe(before.title);
      expect(now.last).toBe(true);
      expect(now.rail).toBe(before.rail);
      // And back: How agents sign under the same heading.
      fireEvent.click(within(after).getByRole('button', { name: YOUR_AGENTS_COPY.sign }));
      await waitFor(() => expect(screen.queryByRole('list', { name: SESSIONS_COPY.label })).toBeNull());
      expect(screen.getByRole('group', { name: YOUR_AGENTS_COPY.parts })).toBe(parts);
      expect(placeOf(parts).heading).toBe(before.heading);
    },
  );
});
