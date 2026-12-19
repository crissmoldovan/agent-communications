import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LIST_DETAIL_COPY } from '../components/ListDetail.tsx';
import { COPY } from '../copy.ts';
import type { Call, Installation } from '../ipc.ts';
import { MESSAGES_COPY, MESSAGES_HELP, MESSAGES_LIMIT, MESSAGES_WINDOW_MS } from '../screens/Messages.tsx';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, type Fixture, failed } from './fake-bridge.ts';
import activityItems from './fixtures/activity-items.json';
import messageShow from './fixtures/message-show.json';
import messagesList from './fixtures/messages-list.json';
import { renderApp } from './render.tsx';

/*
 * The Messages screen (spec 2026-10-26-owner-feedback-0320 §3.6, prototype row 4): each message that came in, with
 * how far it got, from the event service's `messages list` and core's `activity items` joined in the app. Against the
 * fake bridge and fixtures written to the spec's shapes: nothing runs, and nothing reaches a CLI, Gmail or Slack.
 */

/** A screen that reads under a loaded machine: each test is given room. */
const SLOW = { timeout: 30_000 };

const main = (): HTMLElement => screen.getByRole('main');

/** Every product at `version`: core's, and each `--version`. */
const at = (version: string): Installation => ({ ...EXAMPLE_INSTALLATION, version });

const MESSAGES_FIXTURES: Partial<Record<Call['kind'], Fixture>> = {
  eventsMessagesList: messagesList,
  eventsMessageShow: messageShow,
  activityItems,
  approvalsFinished: [],
};

/**
 * A bridge with core and the events service at `version` (0.32.0 by default, the first with Messages), answering from
 * the Messages fixtures over `fixtures`, with any command replaced by `handlers`.
 */
function bridgeAt(
  version = '0.32.0',
  fixtures: Partial<Record<Call['kind'], Fixture>> = {},
  handlers: Parameters<typeof createFakeBridge>[0] = {},
): FakeBridge {
  return createFakeBridge(
    { installation: async () => at(version), ...handlers },
    { ...MESSAGES_FIXTURES, version, ...fixtures },
  );
}

const MESSAGE_KINDS: readonly string[] = ['eventsMessagesList', 'eventsMessageShow', 'activityItems'];

/** Every Messages call made, in order. */
const messageCalls = (bridge: FakeBridge): Call[] =>
  bridge.calls
    .filter((call) => call.command === 'cli')
    .map((call) => call.args as Call)
    .filter((call) => MESSAGE_KINDS.includes(call.kind));

/** The cards shown, once there are any. */
async function cards(): Promise<HTMLElement[]> {
  await waitFor(() => expect(main().querySelector('[data-message]')).not.toBeNull());
  return Array.from(main().querySelectorAll<HTMLElement>('[data-message]'));
}

function card(key: string): HTMLElement {
  const found = main().querySelector<HTMLElement>(`[data-message^="${key}"]`);
  if (found === null) throw new Error(`no card for ${key}`);
  return found;
}

/** The Messages screen, opened, once its cards are there. */
async function opened(bridge: FakeBridge): Promise<HTMLElement[]> {
  renderApp(bridge, { screen: 'messages' });
  await screen.findByRole('heading', { level: 1, name: 'Messages' });
  return cards();
}

/** The list's one menu of where and show (screens rework design L2, board `Messages`). */
const menuButton = (): HTMLElement =>
  main().querySelector<HTMLElement>('[data-slot="list-controls"] [data-slot="menu-button"]') as HTMLElement;

/** A menu choice's words and count, as it says them: "Waiting for you 1", or its words alone. */
function choiceWords(item: HTMLElement): string {
  const words = item.querySelector('[title]')?.getAttribute('title') ?? '';
  const count = item.querySelector('[data-slot="menu-count"]')?.textContent;
  return count == null ? words : `${words} ${count}`;
}

/** The menu's choices, opened, read and closed again: where's, and show's with whether each is chosen. */
async function menu(): Promise<{ where: string[]; show: (string | null)[][]; items: HTMLElement[] }> {
  fireEvent.click(menuButton());
  const items = await screen.findAllByRole('menuitemcheckbox');
  const found = {
    where: items.filter((item) => item.dataset.choice?.startsWith('where:')).map(choiceWords),
    show: items
      .filter((item) => item.dataset.choice?.startsWith('show:'))
      .map((item) => [choiceWords(item), item.getAttribute('aria-checked')]),
    items: [],
  };
  fireEvent.keyDown(items[0] as HTMLElement, { key: 'Escape' });
  await waitFor(() => expect(screen.queryAllByRole('menuitemcheckbox')).toHaveLength(0));
  return found;
}

/** Picks the menu's choice of `kind` (where or show) whose words are `name`, as a pointer does. */
async function choose(kind: 'where' | 'show', name: string): Promise<void> {
  fireEvent.click(menuButton());
  const items = await screen.findAllByRole('menuitemcheckbox');
  const item = items.find(
    (each) =>
      each.dataset.choice?.startsWith(`${kind}:`) && each.querySelector('[title]')?.getAttribute('title') === name,
  );
  if (item === undefined) throw new Error(`no ${kind} choice ${name}`);
  fireEvent.click(item);
  await waitFor(() => expect(screen.queryAllByRole('menuitemcheckbox')).toHaveLength(0));
}

/** Picks where messages came from: a channel, an account, or All messages. */
const pick = (name: string): Promise<void> => choose('where', name);

/** Chooses Show's view named `name`. */
const showView = (name: string): Promise<void> => choose('show', name);

/** Show's views as the menu offers them, each with its words and whether it is chosen. */
async function views(): Promise<(string | null)[][]> {
  return (await menu()).show;
}

const keys = (list: HTMLElement[]) => list.map((each) => each.dataset.message?.slice(0, 8));

/** The list's tree item for `key`: a thread, an exchange, a workflow's dry runs or a message (`ListTree`). */
function item(key: string): HTMLElement {
  const found = main().querySelector<HTMLElement>(`[role="treeitem"][data-tree-key="${key}"]`);
  if (found === null) throw new Error(`no tree item ${key}`);
  return found;
}

/** The button that shows or hides what a tree item holds. */
const fold = (treeItem: HTMLElement): HTMLElement =>
  treeItem.querySelector<HTMLElement>(':scope > div > button[aria-label]') as HTMLElement;

describe('Messages', () => {
  it(
    'sits first in Conversations, after Today, with a New tag, and an older core gets the update line and none of its calls',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.31.0');
      renderApp(bridge);
      const navigation = await screen.findByRole('navigation', { name: 'Sections' });
      const labels = Array.from(navigation.querySelectorAll('[data-slot="sidebar-item-label"]')).map(
        (label) => label.textContent,
      );
      const today = labels.indexOf('Overview');
      expect(labels.slice(today, today + 4)).toEqual(['Overview', 'Active work', 'Approvals', 'Messages']);
      const entry = within(navigation).getByRole('button', { name: /^Messages/ });
      expect(entry.querySelector('[data-slot="new-tag"]')?.textContent?.trim()).toBe('New');
      expect(entry.textContent).toBe('Messages New');
      fireEvent.click(entry);
      expect(await screen.findByRole('heading', { level: 1, name: 'Messages' })).toBeTruthy();
      expect(entry.getAttribute('aria-current')).toBe('page');
      expect(await within(main()).findByText(COPY.updateToUse)).toBeTruthy();
      expect(within(main()).getByText('Needs 0.32.0 or later; this machine has 0.31.0.')).toBeTruthy();
      expect(messageCalls(bridge)).toEqual([]);
    },
  );

  it('reads the event service’s messages and core’s activity for the same 30 days', SLOW, async () => {
    const bridge = bridgeAt();
    const before = Date.now();
    await opened(bridge);
    const calls = messageCalls(bridge);
    expect(calls.map((call) => call.kind)).toEqual(['eventsMessagesList', 'activityItems']);
    const [list, activity] = calls as [
      Extract<Call, { kind: 'eventsMessagesList' }>,
      Extract<Call, { kind: 'activityItems' }>,
    ];
    expect(list).toEqual({ kind: 'eventsMessagesList', since: activity.since, limit: MESSAGES_LIMIT });
    expect(activity).toEqual({ kind: 'activityItems', since: list.since });
    expect(list.since).toBeGreaterThanOrEqual(before - MESSAGES_WINDOW_MS);
    expect(list.since).toBeLessThanOrEqual(Date.now() - MESSAGES_WINDOW_MS);
    expect(MESSAGES_WINDOW_MS).toBe(30 * 24 * 60 * 60 * 1000);
    // Read again asks both once more.
    fireEvent.click(within(main()).getByRole('button', { name: MESSAGES_COPY.refresh }));
    await waitFor(() => expect(messageCalls(bridge)).toHaveLength(4));
  });

  it(
    'each message newest first, with its channel and account, its status and its sender in their own words; no steps, no notes',
    SLOW,
    async () => {
      const shown = await opened(bridgeAt());
      // e6, a dry run that kept nothing, is in its workflow's quiet row, closed.
      expect(keys(shown)).toEqual(['event:e1', 'event:e2', 'item:18c', 'event:e4', 'event:e5', 'event:e3']);
      expect(shown.map((each) => each.dataset.status)).toEqual([
        'replied',
        'acknowledged',
        'read',
        'not-seen',
        'replied',
        'waiting',
      ]);
      expect(main().querySelector('[data-group="dry-run:gmail:newsletter-test"]')).not.toBeNull();
      const invoice = card('event:e1');
      expect(within(invoice).getByText('Gmail · example/gmail')).toBeTruthy();
      expect(invoice.querySelector('[data-slot="message-status"]')?.textContent).toBe('Replied');
      // What it is about, then who it is from, are the sender's, as text and no box (the owner, 2026-11-13): the subject,
      // then the name, not the address beside it, each marked From outside for a screen reader and on hover only.
      const words = Array.from(invoice.querySelectorAll('[data-slot="sender-words"]'));
      expect(words.map((each) => each.textContent)).toEqual([
        'From outside: Can you send the March invoice?',
        'From outside: David Example',
      ]);
      // A row is two lines in one shape (`RowLines`): its subject and when; who and where, quiet, with its status.
      expect(invoice.querySelector('[data-slot="row-title"] [data-slot="message-subject"]')).not.toBeNull();
      expect(invoice.querySelector('[data-slot="row-meta"] [data-slot="message-from"]')).not.toBeNull();
      expect(invoice.querySelector('[data-slot="message-status"] [data-slot="status-mark"]')).not.toBeNull();
      expect(words.every((each) => each.getAttribute('title') === COPY.fromOutside)).toBe(true);
      expect(invoice.querySelector('[data-slot="from-outside"]')).toBeNull();
      expect(within(invoice).queryByText(COPY.fromOutside)).toBeNull();
      // What happened to it, step by step, is its story's, not the card's.
      expect(invoice.querySelector('[data-slot="message-step"]')).toBeNull();
      // A Slack direct message says so; an account with no name the app read is its channel, never its id (W1).
      expect(within(card('event:e2')).getByText('Slack · example/slack · direct message')).toBeTruthy();
      expect(within(card('event:e3')).getByText('WhatsApp')).toBeTruthy();
      expect(card('event:e3').textContent).not.toContain('wa_01EXAMPLE');
      // Nothing kept its sender: what it is, in two words, with no From outside mark.
      const unseen = card('event:e4');
      expect(within(unseen).getByText('Gmail message')).toBeTruthy();
      expect(unseen.querySelector('[data-slot="sender-words"]')).toBeNull();
      expect(within(unseen).queryByText(COPY.fromOutside)).toBeNull();
      // A sender's markup is text: nothing of it is read as markup.
      expect(within(card('event:e5')).getByText('<img src=x onerror=alert(1)> Is the deploy done?')).toBeTruthy();
      expect(main().querySelector('img')).toBeNull();
      // What the screen shows, and what it cannot, is the help's: no note under the list.
      expect(within(main()).queryByText(/Kept 30 days|newest first/)).toBeNull();
      expect(MESSAGES_HELP.sections?.map((section) => section.heading)).toContain('What is shown');
    },
  );

  it(
    'the filters: all, waiting for you, handled by an agent, no agent has seen, each with its count; and the account',
    SLOW,
    async () => {
      await opened(bridgeAt());
      await waitFor(() => expect(main().querySelector('[data-slot="message-status"]')).not.toBeNull());
      // All's count is every message here, the dry runs' too, on the menu's button and its first choice (board `Messages`).
      expect((await menu()).where[0]).toBe('All messages 7');
      expect(menuButton().querySelector('[data-slot="menu-button-count"]')?.textContent).toBe('7');
      expect(await views()).toEqual([
        ['Everything', 'true'],
        ['Waiting for you 1', 'false'],
        ['Handled by an agent 4', 'false'],
        ['No agent has seen 2', 'false'],
      ]);
      await showView('Waiting for you');
      await waitFor(async () => expect(keys(await cards())).toEqual(['event:e3']));
      await showView('Handled by an agent');
      await waitFor(async () => expect(keys(await cards())).toEqual(['event:e1', 'event:e2', 'item:18c', 'event:e5']));
      await showView('No agent has seen');
      await waitFor(async () => expect(keys(await cards())).toEqual(['event:e4', 'event:e3']));
      await showView('Everything');
      await pick('example/slack');
      await waitFor(async () => expect(keys(await cards())).toEqual(['event:e2', 'event:e5']));
      // Nothing waits in that account, and an agent has seen both: only the views that hold a message are offered.
      expect(await views()).toEqual([
        ['Everything', 'true'],
        ['Handled by an agent 2', 'false'],
      ]);
      // The view chosen stays, though nothing is in it here, and the list says so; the button says both.
      await pick('All messages');
      await showView('Waiting for you');
      await waitFor(async () => expect(keys(await cards())).toEqual(['event:e3']));
      await pick('example/slack');
      expect(await within(main()).findByText(MESSAGES_COPY.noMatch)).toBeTruthy();
      expect(menuButton().querySelector('[data-slot="menu-button-label"]')?.textContent).toBe(
        'example/slack · Waiting for you',
      );
      expect(await views()).toEqual([
        ['Everything', 'false'],
        ['Waiting for you 0', 'true'],
        ['Handled by an agent 2', 'false'],
      ]);
    },
  );

  it('older events page by the cursor, and a message only an agent read waits for its page', SLOW, async () => {
    const [first, ...rest] = messagesList.messages;
    // The event service's cursor: where the page ended, `<observedAt ms>:<eventId>`.
    // A minute ago: the screen pages back only inside its window, which ends today, so a fixed date ages out of it.
    const cursor = `${Date.now() - 60_000}:e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1`;
    const bridge = bridgeAt('0.32.0', {
      eventsMessagesList: (call: Call) =>
        (call as Extract<Call, { kind: 'eventsMessagesList' }>).before === undefined
          ? { messages: [first], next: cursor }
          : { messages: rest, next: null },
    });
    const shown = await opened(bridge);
    // Only the first page's event: the agent-only receipt (10:55) is older than its last event (11:40), so it waits.
    expect(keys(shown)).toEqual(['event:e1']);
    fireEvent.click(within(main()).getByRole('button', { name: MESSAGES_COPY.older }));
    // Every event and the agent-only receipt, with e6 in its workflow's quiet row.
    await waitFor(async () => expect(keys(await cards())).toHaveLength(6));
    const lists = messageCalls(bridge).filter((call) => call.kind === 'eventsMessagesList');
    expect(lists).toHaveLength(2);
    expect(lists[1]).toEqual({ ...lists[0], before: cursor });
    expect(within(main()).queryByRole('button', { name: MESSAGES_COPY.older })).toBeNull();
  });

  it('with no event service, only what an agent read is shown, and the screen says why', SLOW, async () => {
    const bridge = bridgeAt(
      '0.32.0',
      {},
      {
        installation: async () => ({ ...at('0.32.0'), present: ['core', 'gmail', 'slack'] }),
      },
    );
    const shown = await opened(bridge);
    expect(within(main()).getByText(MESSAGES_COPY.noEventService)).toBeTruthy();
    expect(messageCalls(bridge).map((call) => call.kind)).toEqual(['activityItems']);
    expect(shown.every((each) => each.dataset.message?.startsWith('item:'))).toBe(true);
    expect(shown.map((each) => each.dataset.message)).toContain('item:18c2f0a1b2c3e000');
  });

  it('an event service older than 0.32.0 is not asked, and the screen says to update it', SLOW, async () => {
    const bridge = bridgeAt('0.32.0', {
      version: (call: Call) =>
        (call as Extract<Call, { kind: 'version' }>).product === 'events-daemon' ? '0.31.0' : '0.32.0',
    });
    await opened(bridge);
    expect(within(main()).getByText(MESSAGES_COPY.olderEventService)).toBeTruthy();
    expect(messageCalls(bridge).map((call) => call.kind)).toEqual(['activityItems']);
  });

  /**
   * A bridge answering from the Messages fixtures, whose reads `held` names wait until `release` is called (owner
   * feedback 2026-11-08: Messages waited for its slowest read before drawing anything).
   */
  function holding(held: (call: Call) => boolean): { bridge: FakeBridge; release: () => void } {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answers = bridgeAt();
    const bridge = bridgeAt(
      '0.32.0',
      {},
      {
        cli: async (call) => {
          if (held(call)) await gate;
          return answers.cli(call);
        },
      },
    );
    return { bridge, release: () => release() };
  }

  const loading = () => within(main()).queryAllByRole('status', { name: COPY.loading });

  it('says it is loading, never that there are none, until the messages are read', SLOW, async () => {
    const { bridge, release } = holding((call) => call.kind === 'eventsMessagesList');
    renderApp(bridge, { screen: 'messages' });
    await screen.findByRole('heading', { level: 1, name: 'Messages' });
    await waitFor(() => expect(messageCalls(bridge).map((call) => call.kind)).toContain('activityItems'));
    // Every other read answered meanwhile: still placeholder rows, and no empty state.
    await waitFor(() => expect(loading().length).toBeGreaterThan(0));
    expect(main().querySelector('[data-slot="rows-skeleton"]')).not.toBeNull();
    expect(within(main()).queryByText(MESSAGES_COPY.nothing)).toBeNull();
    expect(within(main()).queryByText(MESSAGES_COPY.noMatch)).toBeNull();
    expect(main().querySelector('[data-message]')).toBeNull();
    release();
    expect(await cards()).toHaveLength(6);
    expect(main().querySelector('[data-slot="rows-skeleton"]')).toBeNull();
  });

  it(
    'draws the list once the messages are read, before the names and what agents did, which fill in without reordering it',
    SLOW,
    async () => {
      const { bridge, release } = holding((call) => call.kind === 'activityItems' || call.kind === 'accounts');
      renderApp(bridge, { screen: 'messages' });
      await screen.findByRole('heading', { level: 1, name: 'Messages' });
      // The events are there; what agents did, and the accounts' names, are not yet.
      const early = await cards();
      expect(keys(early)).toEqual(['event:e1', 'event:e2', 'event:e4', 'event:e5', 'event:e3']);
      expect(messageCalls(bridge).map((call) => call.kind)).toContain('activityItems');
      // How far each got waits for what agents did: no card says Not seen, nor that no agent has read it, meanwhile.
      expect(main().querySelector('[data-slot="message-status"]')).toBeNull();
      expect(within(main()).queryByText('No agent has read it')).toBeNull();
      // Nor are the filters counted from half of what they need.
      expect((await views()).find(([words]) => words?.startsWith('No agent has seen'))?.[0]).toBe('No agent has seen');
      // The account's name is still out: its place says loading, not its id.
      expect(within(card('event:e1')).queryByText(/in_01EXAMPLE/u)).toBeNull();
      expect(within(card('event:e1')).queryAllByRole('status', { name: COPY.loading }).length).toBeGreaterThan(0);
      release();
      await waitFor(() =>
        expect(card('event:e1').querySelector('[data-slot="message-status"]')?.textContent).toBe('Replied'),
      );
      expect(within(card('event:e1')).getByText('Gmail · example/gmail')).toBeTruthy();
      // The events kept their order; the message only an agent read joined in its place.
      const late = await cards();
      expect(keys(late)).toEqual(['event:e1', 'event:e2', 'item:18c', 'event:e4', 'event:e5', 'event:e3']);
      expect(loading()).toEqual([]);
    },
  );

  it('a newer read is never overwritten by an older one that answers later, read by read', SLOW, async () => {
    // The first read of what agents did answers last, after Read again's: the list keeps Read again's.
    let first = true;
    let releaseFirst: () => void = () => undefined;
    const late = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const answers = bridgeAt();
    const bridge = bridgeAt(
      '0.32.0',
      {},
      {
        cli: async (call) => {
          if (call.kind === 'activityItems' && first) {
            first = false;
            await late;
            return answers.cli({ ...call });
          }
          if (call.kind === 'activityItems') return { status: 'ok', exit: 0, data: { items: {} } };
          return answers.cli(call);
        },
      },
    );
    renderApp(bridge, { screen: 'messages' });
    await screen.findByRole('heading', { level: 1, name: 'Messages' });
    await cards();
    fireEvent.click(within(main()).getByRole('button', { name: MESSAGES_COPY.refresh }));
    // Read again's activity says no agent did anything: e1 is only marked done, with no reply sent.
    await waitFor(() => expect(card('event:e1').dataset.status).toBe('done'));
    releaseFirst();
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The first read's answer, which has the reply, came last: it is dropped.
    expect(card('event:e1').dataset.status).toBe('done');
    expect(main().querySelector('[data-message^="item:18c"]')).toBeNull();
  });

  describe('dry runs that kept nothing (owner feedback 2026-11-08)', () => {
    const template = messagesList.messages[5] as (typeof messagesList.messages)[number];
    const DAY = 24 * 60 * 60 * 1000;
    const newest = template.occurredAt;
    /** A dry run of mail-subjects `daysBack` days before e6, that kept nothing. */
    const caught = (id: string, daysBack: number) => ({
      ...template,
      eventId: id.repeat(32 / id.length),
      occurredAt: newest - daysBack * DAY,
      observedAt: newest - daysBack * DAY + 2000,
      source: { channel: 'gmail', messageId: `18c2f0a1b2c3d4${id}` },
      decisions: [{ ruleId: 'mail-subjects', ruleVersion: 3, outcome: 'matched', judge: null }],
      deliveries: [
        {
          deliveryId: `dl_${id}`,
          targetKind: 'dry-run',
          targetId: 'log',
          lane: null,
          state: daysBack > 10 ? 'retention-expired' : 'delivered',
        },
      ],
    });
    const list = {
      messages: [...messagesList.messages, caught('a1', 1), caught('b2', 9), caught('c3', 16)],
      next: null,
    };
    // mail-subjects is gone from the list; newsletter-test still runs.
    const rules = [{ rule_id: 'newsletter-test', version: 1, state: 'active', digest: 'd'.repeat(64) }];
    const days = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

    it(
      'draw one quiet row per workflow, saying how many, where, when and what caught them, and open on demand',
      SLOW,
      async () => {
        const bridge = bridgeAt('0.32.0', { eventsMessagesList: list, eventsRules: rules });
        await opened(bridge);
        const row = await waitFor(() => item('dry-run:gmail:mail-subjects'));
        const range = days.formatRange(new Date(newest - 16 * DAY), new Date(newest - DAY));
        await waitFor(() =>
          expect(row.querySelector('[data-slot="dry-run-words"]')?.textContent).toBe(
            `3 Gmail messages in example/gmail, ${range}: caught by mail-subjects (removed) in a dry run, which kept no sender or subject.`,
          ),
        );
        // A workflow that still runs is not said to be removed.
        const newsletter = item('dry-run:gmail:newsletter-test');
        expect(newsletter?.querySelector('[data-slot="dry-run-words"]')?.textContent).toBe(
          `1 Gmail message in example/gmail, ${days.format(new Date(newest))}: caught by newsletter-test in a dry run, which kept no sender or subject.`,
        );
        // Folded, none of its messages is drawn; unfolded, each is the row it always was; folded again, none.
        expect(row.querySelectorAll('[data-message]')).toHaveLength(0);
        expect(row.getAttribute('aria-expanded')).toBe('false');
        fireEvent.click(
          within(row).getByRole('button', { name: LIST_DETAIL_COPY.expand(MESSAGES_COPY.dryRunName('gmail')) }),
        );
        await waitFor(() => expect(row.querySelectorAll('[data-message]')).toHaveLength(3));
        const inside = Array.from(row.querySelectorAll<HTMLElement>('[data-message]'));
        expect(inside.map((each) => each.dataset.status)).toEqual(['dry-run', 'dry-run', 'dry-run']);
        expect(within(inside[0] as HTMLElement).getByText('Dry run only')).toBeTruthy();
        expect(within(row).queryByText('Not seen')).toBeNull();
        expect(within(row).queryByText('No agent has read it')).toBeNull();
        expect(row.getAttribute('aria-expanded')).toBe('true');
        // Its row folds it too, and opens nothing beside the list.
        fireEvent.click(row.querySelector('[data-group]')?.closest('button') as HTMLElement);
        await waitFor(() => expect(row.querySelectorAll('[data-message]')).toHaveLength(0));
        expect(within(main()).getByText(MESSAGES_COPY.nothingOpen)).toBeTruthy();
      },
    );

    it('No agent has seen leaves them out, All still counts them, and the other counts stay', SLOW, async () => {
      await opened(bridgeAt('0.32.0', { eventsMessagesList: list, eventsRules: rules }));
      await waitFor(() => expect(main().querySelector('[data-slot="message-status"]')).not.toBeNull());
      expect((await views()).map(([words]) => words)).toEqual([
        'Everything',
        'Waiting for you 1',
        'Handled by an agent 4',
        'No agent has seen 2',
      ]);
      await showView('No agent has seen');
      await waitFor(async () => expect(keys(await cards())).toEqual(['event:e4', 'event:e3']));
      expect(main().querySelector('[data-group]')).toBeNull();
    });

    /** The words of mail-subjects' row, once the workflows read has answered. */
    const mailSubjectsWords = async (eventsRules: unknown) => {
      await opened(bridgeAt('0.32.0', { eventsMessagesList: list, eventsRules }));
      const row = await waitFor(() => {
        const found = main().querySelector<HTMLElement>('[data-group="dry-run:gmail:mail-subjects"]');
        if (found === null) throw new Error('no row for mail-subjects');
        return found;
      });
      const range = days.formatRange(new Date(newest - 16 * DAY), new Date(newest - DAY));
      return { row, prefix: `3 Gmail messages in example/gmail, ${range}: caught by mail-subjects` };
    };

    it.each([
      ['every version revoked', ['revoked', 'revoked']],
      ['an older version superseded, the last revoked', ['superseded', 'revoked']],
    ])('a workflow switched off, still listed with %s, is (off), never (removed)', SLOW, async (_, states) => {
      // Switching a workflow off revokes its live version; `rules list` still lists it. Only a removed one is left out.
      const { row, prefix } = await mailSubjectsWords([
        ...rules,
        ...states.map((state, index) => ({
          rule_id: 'mail-subjects',
          version: index + 2,
          state,
          digest: String(index).repeat(64),
        })),
      ]);
      await waitFor(() =>
        expect(row.querySelector('[data-slot="dry-run-words"]')?.textContent).toBe(
          `${prefix} (off) in a dry run, which kept no sender or subject.`,
        ),
      );
      expect(row.textContent).not.toContain('(removed)');
    });

    it('a workflow with a live version is neither (off) nor (removed)', SLOW, async () => {
      const { row, prefix } = await mailSubjectsWords([
        ...rules,
        { rule_id: 'mail-subjects', version: 2, state: 'revoked', digest: 'a'.repeat(64) },
        { rule_id: 'mail-subjects', version: 3, state: 'active', digest: 'b'.repeat(64) },
      ]);
      await waitFor(() =>
        expect(row.querySelector('[data-slot="dry-run-words"]')?.textContent).toBe(
          `${prefix} in a dry run, which kept no sender or subject.`,
        ),
      );
    });

    it('with no list of workflows to read, says neither removed nor off', SLOW, async () => {
      await opened(bridgeAt('0.32.0', { eventsMessagesList: list }));
      const row = await waitFor(() => {
        const found = main().querySelector<HTMLElement>('[data-group="dry-run:gmail:mail-subjects"]');
        if (found === null) throw new Error('no row for mail-subjects');
        return found;
      });
      await waitFor(() => expect(row.querySelector('[data-slot="dry-run-words"]')?.textContent).toContain('3 Gmail'));
      expect(row.textContent).not.toContain('(removed)');
      expect(row.textContent).not.toContain('(off)');
    });
  });

  it('a read that fails says what went wrong, and shows no list half-joined', SLOW, async () => {
    const bridge = bridgeAt(
      '0.32.0',
      {},
      {
        cli: async (call) =>
          // A failure other than the service not running, which reads as none under the banner (0.37 test round 3).
          call.kind === 'eventsMessagesList'
            ? failed('CLI_FAILED', 'The messages could not be listed.')
            : createFakeBridge({}, { ...MESSAGES_FIXTURES, version: '0.32.0' }).cli(call),
      },
    );
    renderApp(bridge, { screen: 'messages' });
    await screen.findByRole('heading', { level: 1, name: 'Messages' });
    expect(await within(main()).findByText('The messages could not be listed.')).toBeTruthy();
    expect(main().querySelector('[data-message]')).toBeNull();
    // The page's one error state (L6): what could not be read, and Try again, which reads again.
    const error = main().querySelector<HTMLElement>('[data-slot="page-error"]') as HTMLElement;
    expect(within(error).getByRole('heading', { name: MESSAGES_COPY.unreadableTitle })).toBeTruthy();
    const before = messageCalls(bridge).filter((call) => call.kind === 'eventsMessagesList').length;
    fireEvent.click(within(error).getByRole('button', { name: COPY.tryAgain }));
    await waitFor(() =>
      expect(messageCalls(bridge).filter((call) => call.kind === 'eventsMessagesList').length).toBe(before + 1),
    );
  });

  it(
    'nothing in 30 days is the page’s one empty state, with what starts things, and no list column',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.32.0', {
        eventsMessagesList: { messages: [], next: null },
        activityItems: { items: {} },
      });
      renderApp(bridge, { screen: 'messages' });
      const empty = await screen.findByRole('heading', { name: MESSAGES_COPY.nothing }, { timeout: 15_000 });
      const page = empty.closest('[data-slot="page-empty"]') as HTMLElement;
      expect(within(page).getByRole('button', { name: MESSAGES_COPY.watchAccount })).toBeTruthy();
      expect(within(page).getByRole('button', { name: MESSAGES_COPY.makeWorkflow })).toBeTruthy();
      // No list beside it, and no "nothing open": the page says it once.
      expect(document.querySelector('[data-slot="screen-list"] [data-slot="list-detail-list"]')).toBeNull();
      expect(within(main()).queryByText(MESSAGES_COPY.nothingOpen)).toBeNull();
      // The title's row stays, with the way to Ask about past messages.
      expect(within(main()).getByRole('button', { name: MESSAGES_COPY.askPast })).toBeTruthy();
      // Watch an account… leaves for the workspace's accounts.
      fireEvent.click(within(page).getByRole('button', { name: MESSAGES_COPY.watchAccount }));
      await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Messages' })).toBeNull());
    },
  );
});

describe('Messages’ list header, search and threads (board `Messages`, screens rework design 2026-11-16)', () => {
  /** The messages drawn at the list's top level, not inside a thread or a workflow's dry runs. */
  const topCards = () =>
    keys(Array.from(main().querySelectorAll<HTMLElement>('[role="treeitem"][aria-level="1"] > div [data-message]')));

  /** The fixture with e1 and e4, two Gmail messages in example/gmail, in one thread, as the event service keeps it. */
  const THREADED = {
    messages: messagesList.messages.map((message) =>
      message.eventId.startsWith('e1') || message.eventId.startsWith('e4')
        ? { ...message, thread: '18c2f0a1b2c3d000' }
        : message,
    ),
    next: null,
  };

  /** The thread's tree item, and its row. */
  const thread = (): HTMLElement => {
    const found = main().querySelector<HTMLElement>('[role="treeitem"][data-tree-key^="thread:"]');
    if (found === null) throw new Error('no thread');
    return found;
  };
  const threadRow = (): HTMLElement => thread().querySelector<HTMLElement>(':scope > div [data-thread]') as HTMLElement;

  it(
    'one row of fixed controls (L2): the search icon, one menu for where and show, threads and Read again, none shrinking',
    SLOW,
    async () => {
      await opened(bridgeAt());
      const row = main().querySelector<HTMLElement>('[data-slot="list-controls"]') as HTMLElement;
      expect(row.className).toContain('flex-nowrap');
      // The search's icon, Group into threads and Read again: icons that never shrink; one menu that gives way.
      const icons = Array.from(row.querySelectorAll<HTMLElement>('[data-slot="list-icon"]'));
      expect(icons.map((icon) => icon.getAttribute('aria-label'))).toEqual([
        MESSAGES_COPY.search,
        MESSAGES_COPY.threads,
        MESSAGES_COPY.refresh,
      ]);
      for (const icon of icons) expect(icon.className).toContain('shrink-0');
      expect(row.querySelectorAll('[data-slot="menu-button"]')).toHaveLength(1);
      // No rail beside the list, no Show of its own, no Account dropdown: the one menu says them all.
      expect(within(main()).queryByRole('navigation', { name: 'Where messages came from' })).toBeNull();
      expect(document.querySelector('[data-screen-parts-rail]')).toBeNull();
      expect(within(main()).queryByRole('combobox')).toBeNull();
      // The title's row: Messages, its help, and the Ask icon.
      const head = document.querySelector<HTMLElement>('[data-slot="list-detail-head"]') as HTMLElement;
      expect(within(head).getByRole('heading', { level: 1, name: 'Messages' })).toBeTruthy();
      expect(within(head).getByRole('button', { name: MESSAGES_COPY.askPast }).getAttribute('aria-pressed')).toBe(
        'false',
      );
    },
  );

  it(
    'the menu: All messages, each channel, then each account, with counts; an account’s count tinted while one of its messages waits',
    SLOW,
    async () => {
      await opened(bridgeAt());
      await waitFor(() => expect(main().querySelector('[data-slot="message-status"]')).not.toBeNull());
      // An account whose name isn't read is said by its channel, never its id (W1).
      expect((await menu()).where).toEqual([
        'All messages 7',
        'Gmail 4',
        'Slack 2',
        'WhatsApp 1',
        'example/gmail 3',
        'example/slack 2',
        'WhatsApp account 1',
      ]);
      fireEvent.click(menuButton());
      const items = await screen.findAllByRole('menuitemcheckbox');
      const byWords = (words: string) =>
        items.find((item) => item.querySelector('[title]')?.getAttribute('title') === words) as HTMLElement;
      expect(byWords('All messages').getAttribute('aria-checked')).toBe('true');
      // e3 waits for you, in the WhatsApp account: its count says so; the others' do not.
      expect(byWords('WhatsApp account').querySelector('[data-slot="menu-count"]')?.className).toContain('text-warn');
      expect(byWords('example/slack').querySelector('[data-slot="menu-count"]')?.className).not.toContain('text-warn');
      fireEvent.keyDown(items[0] as HTMLElement, { key: 'Escape' });
    },
  );

  it(
    'picking a channel or an account narrows the list, said on the menu’s button alone; All messages shows everything again',
    SLOW,
    async () => {
      await opened(bridgeAt());
      await pick('Slack');
      await waitFor(async () => expect(keys(await cards())).toEqual(['event:e2', 'event:e5']));
      expect(menuButton().querySelector('[data-slot="menu-button-label"]')?.textContent).toBe('Slack');
      // The button says where; no line above the list says it again (the owner, 2026-11-13).
      expect(main().querySelector('[data-slot="filter-words"]')).toBeNull();
      await pick('example/gmail');
      await waitFor(async () => expect(keys(await cards()).slice(0, 2)).toEqual(['event:e1', 'event:e4']));
      await pick('All messages');
      await waitFor(async () => expect(keys(await cards())).toHaveLength(6));
      expect(menuButton().querySelector('[data-slot="menu-button-label"]')?.textContent).toBe(MESSAGES_COPY.all);
    },
  );

  /** How many messages the list shows: its rows' own, and those folded in each workflow's dry runs. */
  const messagesShown = (): number =>
    main().querySelectorAll('[data-message]').length +
    Array.from(main().querySelectorAll<HTMLElement>('[data-group]')).reduce(
      (sum, group) => sum + Number(group.dataset.count ?? 0),
      0,
    );

  it(
    'counts agree (W4): each choice’s count is what picking it shows, and the button’s is the list’s',
    SLOW,
    async () => {
      await opened(bridgeAt());
      await waitFor(() => expect(main().querySelector('[data-slot="message-status"]')).not.toBeNull());
      // One message to a row, so every message shown is a row.
      fireEvent.click(within(main()).getByRole('button', { name: MESSAGES_COPY.threads }));
      const buttonCount = () => Number(menuButton().querySelector('[data-slot="menu-button-count"]')?.textContent);
      for (const said of (await menu()).where) {
        const [, words = '', count = ''] = /^(.*) (\d+)$/u.exec(said) ?? [];
        await pick(words);
        await waitFor(() => expect(messagesShown()).toBe(Number(count)));
        expect(buttonCount()).toBe(Number(count));
      }
      await pick('All messages');
      for (const [said] of (await menu()).show) {
        const [, words = '', count = ''] = /^(.*) (\d+)$/u.exec(said ?? '') ?? [];
        if (words === '') continue;
        await showView(words);
        await waitFor(() => expect(messagesShown()).toBe(Number(count)));
        expect(buttonCount()).toBe(Number(count));
      }
    },
  );

  it(
    'no raw id on any row (W1): no Slack user, channel or workspace id, no event id, no account id',
    SLOW,
    async () => {
      await opened(bridgeAt('0.32.0', { eventsMessagesList: CONVERSATION }));
      await waitFor(() => expect(main().querySelector('[data-slot="message-status"]')).not.toBeNull());
      const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="screen-list"] [role="treeitem"]'));
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        const text = row.textContent ?? '';
        expect(text).not.toMatch(/\b[UCDTWBG]0[A-Z0-9]{6,}\b/u);
        expect(text).not.toMatch(/\b[0-9a-f]{32}\b/u);
        expect(text).not.toMatch(/\b(?:acc|in|wa|ibx)_[0-9A-Z]{10,}/u);
      }
      // Nor on the menu's choices.
      for (const said of (await menu()).where) expect(said).not.toMatch(/_[0-9A-Z]{10,}/u);
    },
  );

  it(
    'search these messages: its icon opens a field over the row; Return asks with the words, which match a sender’s name, address or subject; emptied, all again',
    SLOW,
    async () => {
      await opened(bridgeAt());
      fireEvent.click(within(main()).getByRole('button', { name: MESSAGES_COPY.search }));
      const field = within(main()).getByRole('searchbox', { name: MESSAGES_COPY.search });
      expect(field.getAttribute('placeholder')).toBe(MESSAGES_COPY.searchPlaceholder);
      // Open, it covers the row: the menu and the icons wait behind it.
      expect(main().querySelector('[data-slot="list-controls"] [data-slot="menu-button"]')).toBeNull();
      fireEvent.change(field, { target: { value: 'March INVOICE' } });
      // Typing alone asks nothing: Return does.
      expect(keys(await cards())).toHaveLength(6);
      fireEvent.submit(field.closest('form') as HTMLFormElement);
      await waitFor(async () => expect(keys(await cards())).toEqual(['event:e1']));
      // The field keeps the words: no line above the list says them again.
      expect(main().querySelector('[data-slot="filter-words"]')).toBeNull();
      fireEvent.change(field, { target: { value: 'david@example.com' } });
      fireEvent.submit(field.closest('form') as HTMLFormElement);
      await waitFor(async () => expect(keys(await cards())).toEqual(['event:e1']));
      fireEvent.change(field, { target: { value: 'nobody at all' } });
      fireEvent.submit(field.closest('form') as HTMLFormElement);
      expect(await within(main()).findByText(MESSAGES_COPY.noWordsMatch('nobody at all'))).toBeTruthy();
      fireEvent.change(field, { target: { value: '' } });
      await waitFor(async () => expect(keys(await cards())).toHaveLength(6));
      // Its × closes it: the row's controls are back.
      fireEvent.change(field, { target: { value: 'invoice' } });
      fireEvent.click(within(main()).getByRole('button', { name: 'Clear the search' }));
      await waitFor(() => expect(menuButton()).not.toBeNull());
      // Nothing matches once more: Show has only Everything, so the menu offers where alone.
      fireEvent.click(within(main()).getByRole('button', { name: MESSAGES_COPY.search }));
      const again = within(main()).getByRole('searchbox', { name: MESSAGES_COPY.search });
      fireEvent.change(again, { target: { value: 'nobody at all' } });
      fireEvent.submit(again.closest('form') as HTMLFormElement);
      expect(await within(main()).findByText(MESSAGES_COPY.noWordsMatch('nobody at all'))).toBeTruthy();
      fireEvent.click(within(main()).getByRole('button', { name: 'Clear the search' }));
      await waitFor(async () => expect(keys(await cards())).toHaveLength(6));
    },
  );

  /** The transcript open beside the list: a conversation, or one of its exchanges. */
  const transcript = (): HTMLElement => {
    const found = main().querySelector<HTMLElement>('[data-slot="conversation"]');
    if (found === null) throw new Error('no conversation');
    return found;
  };
  /** The messages of the transcript, in its order, by the start of their keys. */
  const said = (): (string | undefined)[] =>
    Array.from(transcript().querySelectorAll<HTMLElement>('[data-conversation-message]')).map((each) =>
      each.dataset.conversationMessage?.slice(0, 8),
    );

  it(
    'with Group into threads on, as it starts, one thread’s messages are one row that opens its transcript beside the list; off, each is its own',
    SLOW,
    async () => {
      await opened(bridgeAt('0.32.0', { eventsMessagesList: THREADED }));
      // Group into threads is a toggle icon in the list's one row of choices (the owner, 2026-11-14).
      const toggle = within(main()).getByRole('button', { name: MESSAGES_COPY.threads });
      expect(toggle.getAttribute('aria-pressed')).toBe('true');
      await waitFor(() => expect(threadRow().querySelector('[data-slot="message-status"]')).not.toBeNull());
      const row = threadRow();
      expect(row.dataset.count).toBe('2');
      // Its name is the subject a workflow kept, the sender's words From outside; who wrote, and where.
      expect(row.querySelector('[data-slot="thread-title"]')?.textContent).toBe(
        'From outside: Can you send the March invoice?',
      );
      expect(row.querySelector('[data-slot="thread-where"]')?.textContent).toBe(
        'From outside: David Example · Gmail · example/gmail',
      );
      expect(row.querySelector('[data-slot="row-count"]')?.textContent).toBe(`${MESSAGES_COPY.inThread}: 2`);
      // What most needs you: neither waits, so its newest's status.
      expect(row.querySelector('[data-slot="message-status"]')?.textContent).toBe('Replied');
      // One exchange: nothing to unfold. Its messages are never rows of the list; the others stand on their own.
      expect(thread().hasAttribute('aria-expanded')).toBe(false);
      expect(thread().querySelector(':scope > div > button[aria-label]')).toBeNull();
      expect(thread().querySelectorAll('[data-message]')).toHaveLength(0);
      expect(topCards()).toEqual(['event:e2', 'item:18c', 'event:e5', 'event:e3']);
      expect(main().querySelector('[data-slot="list-note"]')).toBeNull();
      // Nothing is open: the place beside the list says so, in a few words.
      expect(within(main()).getByText(MESSAGES_COPY.nothingOpen)).toBeTruthy();
      // Opening the thread shows its transcript beside the list: its name, then its messages in time order, with no
      // exchange's line (it has one).
      fireEvent.click(row.closest('button') as HTMLElement);
      await waitFor(() => expect(said()).toEqual(['event:e4', 'event:e1']));
      expect(thread().getAttribute('aria-selected')).toBe('true');
      expect(within(transcript()).getByRole('heading', { level: 2 }).textContent).toBe(
        'From outside: Can you send the March invoice?',
      );
      expect(within(transcript()).queryAllByRole('heading', { level: 3 })).toEqual([]);
      // The list stays beside it: its own column, not the page.
      const column = document.querySelector('[data-slot="screen-list"]') as HTMLElement;
      expect(column.contains(thread())).toBe(true);
      expect(column.contains(transcript())).toBe(false);
      // A message in the transcript opens its story beside the list, the thread still marked, with a way back to it.
      fireEvent.click(
        transcript().querySelector<HTMLElement>('[data-conversation-message^="event:e4"] button') as HTMLElement,
      );
      expect(await screen.findByRole('region', { name: 'What happened' })).toBeTruthy();
      expect(main().querySelector('[data-slot="conversation"]')).toBeNull();
      expect(thread().getAttribute('aria-selected')).toBe('true');
      expect(column.contains(thread())).toBe(true);
      const up = main().querySelector<HTMLElement>('[data-slot="story-up"]') as HTMLElement;
      expect(up.textContent).toBe('From outside: Can you send the March invoice?');
      fireEvent.click(up);
      await waitFor(() => expect(said()).toEqual(['event:e4', 'event:e1']));
      // Off: no thread, each message its own again.
      fireEvent.click(within(main()).getByRole('button', { name: MESSAGES_COPY.threads }));
      await waitFor(() => expect(main().querySelector('[data-tree-key^="thread:"]')).toBeNull());
      expect(topCards()).toEqual(['event:e1', 'event:e2', 'item:18c', 'event:e4', 'event:e5', 'event:e3']);
      expect(main().querySelector('[data-slot="list-note"]')).toBeNull();
    },
  );

  it('a thread counts every message of it in the list, and stays while Show shows one of them', SLOW, async () => {
    await opened(bridgeAt('0.32.0', { eventsMessagesList: THREADED }));
    await waitFor(() => expect(threadRow().querySelector('[data-slot="message-status"]')).not.toBeNull());
    // e4, which no agent has seen, is in the thread with e1, which was replied to.
    await showView('No agent has seen');
    await waitFor(() => expect(topCards()).toEqual(['event:e3']));
    expect(threadRow().dataset.count).toBe('2');
    // Its transcript is the whole conversation, as it was.
    fireEvent.click(threadRow().closest('button') as HTMLElement);
    await waitFor(() => expect(said()).toEqual(['event:e4', 'event:e1']));
    // A place in the menu where the thread has no message leaves it out.
    await pick('example/slack');
    await waitFor(() => expect(main().querySelector('[data-tree-key^="thread:"]')).toBeNull());
  });

  /** A direct message conversation in example/slack: e2, and four more before it, as `hoursBefore` e2 says. */
  const e2 = messagesList.messages[1] as (typeof messagesList.messages)[number];
  const HOUR = 60 * 60 * 1000;
  const tsOf = (hoursBefore: number) => `${Math.floor((e2.occurredAt - hoursBefore * HOUR) / 1000)}.000100`;
  const dm = (id: string, hoursBefore: number, text: string, thread: string | null = null) => ({
    ...e2,
    eventId: id.repeat(32 / id.length),
    occurredAt: e2.occurredAt - hoursBefore * HOUR,
    observedAt: e2.occurredAt - hoursBefore * HOUR + 2000,
    source: { channel: 'slack', channelId: 'D0EXAMPLE1', ts: tsOf(hoursBefore) },
    thread,
    decisions: [],
    deliveries: [],
    queueItem: null,
    kept: {
      from: e2.kept?.from ?? null,
      subject: `<untrusted-content boundary="m5gT2kQa" field="text">\n${text}\n</untrusted-content boundary="m5gT2kQa">`,
    },
  });
  const CONVERSATION = {
    messages: [
      ...messagesList.messages,
      dm('d1', 50, 'Could you put the proposal online?'),
      dm('d2', 49.8, 'Perfect, thanks.'),
      dm('d3', 26, 'Where does it rank in October?'),
      // A reply in d3's Slack thread, a day later: it stays with d3.
      dm('d4', 5, 'The top ten is enough.', `D0EXAMPLE1/${tsOf(26)}`),
    ],
    next: null,
  };
  const ex = (id: string) => `exchange:event:${id.repeat(32 / id.length)}`;

  it(
    'a direct message conversation is named by who wrote, split into its exchanges, newest first; an exchange or the conversation opens beside the list',
    SLOW,
    async () => {
      await opened(bridgeAt('0.32.0', { eventsMessagesList: CONVERSATION }));
      await waitFor(() => expect(threadRow().querySelector('[data-slot="message-status"]')).not.toBeNull());
      expect(threadRow().dataset.count).toBe('5');
      // Named by who wrote, as Slack names one, and not again under it.
      expect(threadRow().querySelector('[data-slot="thread-title"]')?.textContent).toBe('From outside: David Example');
      expect(threadRow().querySelector('[data-slot="thread-where"]')?.textContent).toBe(
        'Slack · example/slack · direct message',
      );
      fireEvent.click(fold(thread()));
      // Three hours with no message start a new exchange; d4 answers d3 a day later, and stays with it.
      await waitFor(() => expect(thread().querySelectorAll('[data-exchange]')).toHaveLength(3));
      const exchanges = Array.from(thread().querySelectorAll<HTMLElement>('[data-exchange]'));
      expect(exchanges.map((each) => each.dataset.exchange)).toEqual([
        'exchange:event:e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2',
        ex('d3'),
        ex('d1'),
      ]);
      expect(exchanges.map((each) => each.dataset.count)).toEqual(['1', '2', '2']);
      // Each starts with its first request's words, the sender's own; who wrote is under it.
      expect(exchanges.map((each) => each.querySelector('[data-slot="exchange-title"]')?.textContent)).toEqual([
        'From outside: Can you look at the deploy before 5? It fails on the second step.',
        'From outside: Where does it rank in October?',
        'From outside: Could you put the proposal online?',
      ]);
      expect(exchanges[1]?.querySelector('[data-slot="exchange-who"]')?.textContent).toBe(
        'From outside: David Example',
      );
      // Two levels at most: an exchange holds no rows, and folds nothing.
      expect(item(ex('d3')).hasAttribute('aria-expanded')).toBe(false);
      expect(item(ex('d3')).querySelectorAll('[data-message]')).toHaveLength(0);
      // An exchange opens beside the list: its messages, under its line, each opening its story.
      fireEvent.click(item(ex('d1')).querySelector('[data-exchange]')?.closest('button') as HTMLElement);
      await waitFor(() => expect(said()).toEqual(['event:d1', 'event:d2']));
      expect(item(ex('d1')).getAttribute('aria-selected')).toBe('true');
      expect(within(transcript()).getByRole('heading', { level: 2 }).textContent).toBe('From outside: David Example');
      expect(within(transcript()).getAllByRole('heading', { level: 3 })).toHaveLength(1);
      // The conversation opens to all of it in time order, under its exchanges' lines, oldest first.
      fireEvent.click(threadRow().closest('button') as HTMLElement);
      await waitFor(() => expect(main().querySelectorAll('[data-slot="conversation"] section')).toHaveLength(3));
      expect(said()).toEqual(['event:d1', 'event:d2', 'event:d3', 'event:d4', 'event:e2']);
      expect(
        Array.from(transcript().querySelectorAll<HTMLElement>('section')).map((each) => each.dataset.exchange),
      ).toEqual([ex('d1'), ex('d3'), 'exchange:event:e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2']);
      // The exchange that most needs you is marked.
      expect(transcript().querySelector('section[data-highlighted]')?.getAttribute('data-exchange')).toBe(
        'exchange:event:e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2',
      );
      // A message in it opens its story; the conversation it came from stays marked, and the story leads back to it.
      fireEvent.click(
        transcript().querySelector<HTMLElement>('[data-conversation-message^="event:d2"] button') as HTMLElement,
      );
      expect(await screen.findByRole('region', { name: 'What happened' })).toBeTruthy();
      expect(thread().getAttribute('aria-selected')).toBe('true');
      fireEvent.click(main().querySelector('[data-slot="story-up"]') as HTMLElement);
      await waitFor(() => expect(said()).toHaveLength(5));
      // A sender's markup stays text everywhere it showed.
      expect(main().querySelector('img')).toBeNull();
    },
  );

  it(
    'the info sheet says what the board says, Threads among it, and Ask about past messages… opens Search',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      await opened(bridge);
      fireEvent.click(within(main()).getByRole('button', { name: 'About this page' }));
      const sheet = await screen.findByRole('dialog', { name: 'Messages' });
      expect(within(sheet).getByText(MESSAGES_COPY.about)).toBeTruthy();
      const threads = within(sheet).getByRole('region', { name: 'Threads' });
      expect(threads.textContent).toContain('A message it saw before shows on its own');
      fireEvent.keyDown(sheet, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(within(main()).queryByRole('navigation', { name: 'Messages' })).toBeNull();
      expect(within(main()).getByRole('button', { name: MESSAGES_COPY.askPast })).toBeTruthy();
    },
  );
});
