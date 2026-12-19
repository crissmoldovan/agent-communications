import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WORK_STATE_WORDS } from '../active-work.ts';
import { APPROVE_CARD_COPY } from '../components/ApproveCard.tsx';
import { DRAFT_COPY } from '../components/DraftKit.tsx';
import { TAKING_COPY, TAKING_ROW_COPY } from '../components/TakingSettings.tsx';
import type { Call, CliResult, Installation, TakingSetting } from '../ipc.ts';
import { ACCOUNT_PAGE_COPY, accountHelp } from '../screens/accounts/AccountPage.tsx';
import { OVERVIEW_COPY } from '../screens/Overview.tsx';
import { SETTINGS_COPY } from '../screens/Settings.tsx';
import { TAKE_ACTIONS_COPY } from '../screens/TakeActions.tsx';
import {
  createFakeBridge,
  EVENT_SERVICE,
  EXAMPLE_INSTALLATION,
  type FakeBridge,
  type Fixture,
  ok,
  RECENT_SESSIONS,
} from './fake-bridge.ts';
import activityItems from './fixtures/activity-items.json';
import messageShow from './fixtures/message-show.json';
import messagesList from './fixtures/messages-list.json';
import takesList from './fixtures/takes-list.json';
import taking from './fixtures/taking.json';
import { renderApp } from './render.tsx';

/*
 * Taking messages in the app (design 2026-10-26-taking-messages §9): Messages reads core's takes beside the messages
 * and the activity, with its two filters; a story's Who has it, with Take back, Give to… and I'll handle it, each its
 * `takes` command at once; Active work's Waiting for you, where nobody took it, counted in the badge; and each account's Taking tab, its one home
 * since the screens rework (S2: Settings had a Taking part too), each loosening approved in the app. Against the fake bridge: nothing runs, and nothing reaches
 * a CLI, Gmail or Slack.
 */

// Core takes the app's own approval only where the app is attested (macOS). These tests run as macOS.
const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));
afterEach(() => {
  platform.mac = true;
});

const SLOW = { timeout: 30_000 };
/** A first render reads cold: what it waits for is given room. */
const WAIT = { timeout: 10_000 };
const ID = 'ap_0123456789ABCDEFGHJKMNPQRS';
const main = (): HTMLElement => screen.getByRole('main');

const TAKING_FIXTURES: Partial<Record<Call['kind'], Fixture>> = {
  eventsMessagesList: messagesList,
  eventsMessageShow: messageShow,
  activityItems,
  approvalsFinished: [],
  takesList,
  taking,
  activitySessions: RECENT_SESSIONS,
  takesRelease: { account: 'x', message: 'y', state: 'open', changed: true, take: null },
  takesKeep: { account: 'x', message: 'y', state: 'taken', changed: true, take: null },
  takesGive: { account: 'x', message: 'y', state: 'offered', changed: true, take: null },
};

type Answers = Partial<Record<Call['kind'], (call: Call) => CliResult>>;

/** Core and the events service at `version` (0.35.0 by default), the taking fixtures, and any call answered its way. */
function bridgeAt(
  version = '0.35.0',
  answers: Answers = {},
  handlers: Parameters<typeof createFakeBridge>[0] = {},
): FakeBridge {
  const installation: Installation = { ...EXAMPLE_INSTALLATION, version };
  const base = createFakeBridge({ installation: async () => installation }, { ...TAKING_FIXTURES, version });
  return createFakeBridge({
    installation: async () => installation,
    cli: async (call) => answers[call.kind]?.(call) ?? base.cli(call),
    ...handlers,
  });
}

function asked<K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] {
  return bridge.calls
    .filter((call) => call.command === 'cli' && (call.args as Call).kind === kind)
    .map((call) => call.args as Extract<Call, { kind: K }>);
}

const TAKING_KINDS = ['takesList', 'takesRelease', 'takesGive', 'takesKeep', 'taking', 'takingChange'];
const takingCalls = (bridge: FakeBridge) =>
  bridge.calls
    .filter((call) => call.command === 'cli' && TAKING_KINDS.includes((call.args as Call).kind))
    .map((call) => (call.args as Call).kind);

/** Opens Messages, and the story of the card whose key starts with `key`. */
async function story(bridge: FakeBridge, key: string): Promise<HTMLElement> {
  renderApp(bridge, { screen: 'messages' });
  await screen.findByRole('heading', { level: 1, name: 'Messages' });
  await waitFor(() => expect(main().querySelector(`[data-message^="${key}"]`)).not.toBeNull(), WAIT);
  const card = main().querySelector<HTMLElement>(`[data-message^="${key}"]`) as HTMLElement;
  fireEvent.click(card.closest('button') as HTMLElement);
  return within(main()).findByRole('region', { name: TAKE_ACTIONS_COPY.who });
}

/** Messages' one menu of where and show (L2): its button. */
const menuButton = (): HTMLElement =>
  main().querySelector<HTMLElement>('[data-slot="list-controls"] [data-slot="menu-button"]') as HTMLElement;

/** The words and count of each view Show offers in the menu, "Handed back 1", the menu closed again. */
async function views(): Promise<string[]> {
  fireEvent.click(menuButton());
  const items = (await screen.findAllByRole('menuitemcheckbox')).filter((item) =>
    item.dataset.choice?.startsWith('show:'),
  );
  const words = items.map((item) => {
    const label = item.querySelector('[title]')?.getAttribute('title') ?? '';
    const count = item.querySelector('[data-slot="menu-count"]')?.textContent;
    return count == null ? label : `${label} ${count}`;
  });
  fireEvent.keyDown(screen.getAllByRole('menuitemcheckbox')[0] as HTMLElement, { key: 'Escape' });
  await waitFor(() => expect(screen.queryAllByRole('menuitemcheckbox')).toHaveLength(0));
  return words;
}

describe('Messages, with takes', () => {
  it(
    'reads core’s takes and settings beside the messages, and offers Handed back and Nobody took it when they hold one',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      renderApp(bridge, { screen: 'messages' });
      await waitFor(() => expect(main().querySelector('[data-message]')).not.toBeNull(), WAIT);
      // The screen's own reads, and the shared read Not taken makes, each the same closed call.
      expect(asked(bridge, 'takesList').length).toBeGreaterThan(0);
      for (const call of asked(bridge, 'takesList')) expect(call).toEqual({ kind: 'takesList', since: '30d' });
      for (const call of asked(bridge, 'taking')) expect(call).toEqual({ kind: 'taking' });
      // One message here was handed back, and none waited too long untaken: only a view that holds one is offered
      // (board `Messages`), once who has each is read.
      await waitFor(() => expect(main().querySelector('[data-slot="message-status"]')).not.toBeNull(), WAIT);
      const offered = await views();
      expect(offered).toContain('Handed back 1');
      expect(offered.some((words) => words.startsWith('Nobody took it'))).toBe(false);
      fireEvent.click(menuButton());
      fireEvent.click(await screen.findByRole('menuitemcheckbox', { name: /^Handed back/ }));
      await waitFor(() =>
        expect(
          Array.from(main().querySelectorAll('[data-message]')).map((each) => each.getAttribute('data-message')),
        ).toEqual(['event:e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4']),
      );
      const card = main().querySelector('[data-message]') as HTMLElement;
      expect(card.querySelector('[data-slot="message-status"]')?.textContent).toBe('Handed back');
      // Why it was handed back is its story's, as every step is (screen text T1): the card has its chip alone.
      expect(card.textContent).not.toContain('not mine');
      fireEvent.click(card.closest('button') as HTMLElement);
      await screen.findByRole('region', { name: 'What happened' }, WAIT);
      expect(main().textContent).toContain('not mine');
    },
  );

  it('an older core reads no take, and shows the four views', SLOW, async () => {
    const bridge = bridgeAt('0.34.0');
    renderApp(bridge, { screen: 'messages' });
    await waitFor(() => expect(main().querySelector('[data-message]')).not.toBeNull(), WAIT);
    const offered = await views();
    expect(offered).toHaveLength(4);
    expect(offered.some((words) => words.startsWith('Nobody took it') || words.startsWith('Handed back'))).toBe(false);
    expect(within(main()).queryByRole('region', { name: TAKE_ACTIONS_COPY.who })).toBeNull();
    expect(takingCalls(bridge)).toEqual([]);
  });
});

describe('a story’s Who has it', () => {
  it(
    'a handed-back message: who handed it back and why, its note as an agent’s words, and I’ll handle it',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      const who = await story(bridge, 'event:e4');
      expect(within(who).getByText('Nobody has it')).toBeTruthy();
      const backs = within(who)
        .getAllByText(/handed it back at/)
        .map((each) => each.textContent);
      expect(backs).toHaveLength(2);
      expect(backs[0]).toMatch(/^the agent in ~\/work\/billing handed it back at .+: not mine$/);
      expect(backs[1]).toMatch(/^the agent in ~\/work\/docs handed it back at .+: it needs you$/);
      // The note is the agent's, and may carry a sender's words: boxed From outside, and no element came of it.
      const note = who.querySelector('[data-slot="hand-back-note"]') as HTMLElement;
      expect(note.querySelector('[data-slot="from-outside"]')).not.toBeNull();
      expect(note.textContent).toContain('<img src=x onerror=alert(1)>');
      expect(main().querySelector('img')).toBeNull();
      // Nobody has it: nothing to take back.
      expect(within(who).queryByRole('button', { name: TAKE_ACTIONS_COPY.takeBack })).toBeNull();
      const lists = asked(bridge, 'takesList').length;
      fireEvent.click(within(who).getByRole('button', { name: TAKE_ACTIONS_COPY.handle }));
      expect(await within(who).findByText(TAKE_ACTIONS_COPY.kept)).toBeTruthy();
      expect(asked(bridge, 'takesKeep')).toEqual([
        { kind: 'takesKeep', account: 'example/gmail', message: '18c2f0a1b2c3d400' },
      ]);
      // Read again at once, and nothing went to Terminal.
      await waitFor(() => expect(asked(bridge, 'takesList').length).toBe(lists + 1));
      expect(bridge.calls.map((call) => call.command)).not.toContain('openInTerminal');
    },
  );

  it('a message an agent window has: who, since when, and Take back runs takes release', SLOW, async () => {
    const bridge = bridgeAt();
    const who = await story(bridge, 'event:e2');
    expect(within(who).getByText('The agent in ~/work/acme has it')).toBeTruthy();
    fireEvent.click(within(who).getByRole('button', { name: TAKE_ACTIONS_COPY.takeBack }));
    expect(await within(who).findByText(TAKE_ACTIONS_COPY.released)).toBeTruthy();
    expect(asked(bridge, 'takesRelease')).toEqual([
      { kind: 'takesRelease', account: 'example/slack', message: 'D0EXAMPLE1/1792927860.000100' },
    ]);
  });

  it('Give to… lists the agent windows of the last day and gives the message to the one chosen', SLOW, async () => {
    const bridge = bridgeAt();
    const who = await story(bridge, 'event:e2');
    fireEvent.click(within(who).getByRole('button', { name: TAKE_ACTIONS_COPY.giveTo }));
    const dialog = await screen.findByRole('dialog', { name: TAKE_ACTIONS_COPY.pickerTitle });
    await waitFor(() => expect(dialog.querySelectorAll('[data-window]')).toHaveLength(2));
    expect(asked(bridge, 'activitySessions')).toEqual([{ kind: 'activitySessions', since: '24h' }]);
    // The command and the event service are counted, never offered.
    expect(dialog.querySelector('[data-slot="give-hidden"]')?.textContent).toMatch(/^2 more not listed/);
    const first = dialog.querySelector('[data-window="7c1e5b9a0d2f4e68"]') as HTMLElement;
    fireEvent.click(within(first).getByRole('button', { name: TAKE_ACTIONS_COPY.give }));
    expect(await within(who).findByText(/^Given to the agent in/)).toBeTruthy();
    expect(asked(bridge, 'takesGive')).toEqual([
      {
        kind: 'takesGive',
        account: 'example/slack',
        message: 'D0EXAMPLE1/1792927860.000100',
        window: '7c1e5b9a0d2f4e68',
      },
    ]);
  });
});

/** An event a rule put in a lane two hours ago, which nobody took. */
const LATE = {
  eventId: 'f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7',
  type: 'gmail.message.received',
  channel: 'gmail',
  accountId: 'in_01EXAMPLE0000000000000000',
  occurredAt: Date.now() - 2 * 60 * 60 * 1000,
  observedAt: Date.now() - 2 * 60 * 60 * 1000,
  source: { channel: 'gmail', messageId: '18c2f0a1b2c3d499' },
  decisions: [{ ruleId: 'invoices', ruleVersion: 1, outcome: 'matched', judge: null }],
  deliveries: [{ deliveryId: 'd7', targetKind: 'queue', targetId: 'billing-q', lane: 'billing', state: 'delivered' }],
  queueItem: null,
  kept: {
    from: {
      name: '<untrusted-content boundary="k1" field="from-name">\nPriya Example\n</untrusted-content boundary="k1">',
    },
  },
};

describe('Active work’s Waiting for you: nobody took it (the Queue’s Not taken, folded in)', () => {
  it(
    'lists a message nobody took in time, counts it in the badge, and I’ll handle it from its header',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.35.0', {
        eventsMessagesList: () => ok({ messages: [LATE], next: null }),
        takesList: () => ok({ since: null, takes: [], unreadable: [] }),
      });
      renderApp(bridge, { screen: 'queue' });
      // The queue's five open items, and the one nobody took.
      const navigation = await screen.findByRole('navigation', { name: 'Sections' });
      await waitFor(
        () => expect(navigation.querySelector('[data-slot="queue-badge"]')?.textContent).toBe('6 6 waiting'),
        WAIT,
      );
      const row = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(`li[data-work="event:${LATE.eventId}"]`);
        expect(found).not.toBeNull();
        return found as HTMLElement;
      }, WAIT);
      expect(row.querySelector('[data-slot="status-mark"]')?.textContent).toBe(WORK_STATE_WORDS.nobodyTook);
      // Who it is from stands on its own, unboxed, marked From outside on hover (T5).
      expect(row.querySelector('[data-slot="sender-words"]')).not.toBeNull();
      expect(row.querySelector('[data-slot="from-outside"], [data-slot="from-outside-label"]')).toBeNull();
      fireEvent.click(within(row).getByRole('button'));
      const page = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(`[data-slot="work-page"][data-work="event:${LATE.eventId}"]`);
        expect(found).not.toBeNull();
        return found as HTMLElement;
      }, WAIT);
      fireEvent.click(
        within(page.querySelector('[data-slot="detail-actions"]') as HTMLElement).getByRole('button', {
          name: TAKE_ACTIONS_COPY.handle,
        }),
      );
      await waitFor(() =>
        expect(asked(bridge, 'takesKeep')).toEqual([
          { kind: 'takesKeep', account: 'example/gmail', message: '18c2f0a1b2c3d499' },
        ]),
      );
    },
  );

  it(
    'Overview’s Waiting for you counts what the badge counts: the open items and the one nobody took',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.35.0', {
        eventsMessagesList: () => ok({ messages: [LATE], next: null }),
        takesList: () => ok({ since: null, takes: [], unreadable: [] }),
      });
      renderApp(bridge);
      const navigation = await screen.findByRole('navigation', { name: 'Sections' });
      await waitFor(
        () => expect(navigation.querySelector('[data-slot="queue-badge"] [aria-hidden="true"]')?.textContent).toBe('6'),
        WAIT,
      );
      // One definition, the same number (screen audit 2026-11-16: the badge said 6, the tile 5).
      const tile = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(`[data-tile="${OVERVIEW_COPY.waiting}"]`);
        expect(found?.querySelector('[data-slot="tile-reading"]')?.textContent).toBe('6');
        return found as HTMLElement;
      }, WAIT);
      expect(tile.textContent).toContain('5 open · 1 nobody took');
    },
  );

  it('before core takes messages, nothing of taking is read, and the open items still wait', SLOW, async () => {
    const bridge = bridgeAt('0.34.0');
    renderApp(bridge, { screen: 'queue' });
    await waitFor(() => expect(document.querySelectorAll('li[data-work]').length).toBeGreaterThan(0), WAIT);
    expect(
      Array.from(document.querySelectorAll<HTMLElement>('li[data-work]')).every((each) =>
        each.dataset.work?.startsWith('queue:'),
      ),
    ).toBe(true);
    expect(takingCalls(bridge)).toEqual([]);
  });
});

/**
 * One account's Taking tab, in the workspace's settings (S2: its one home), opened as a person opens it: the account's
 * row, then the tab. Gives back the tab's section, once its settings are read.
 */
async function takingTab(bridge: FakeBridge, account: string): Promise<HTMLElement> {
  renderApp(bridge, { screen: 'workspace' });
  const list = await screen.findByRole('region', { name: 'Accounts' }, WAIT);
  fireEvent.click(
    await waitFor(() => {
      const row = list.querySelector<HTMLElement>(`[data-account="${account}"] button`);
      if (row === null) throw new Error('no row');
      return row;
    }, WAIT),
  );
  const page = await screen.findByRole('region', { name: account }, WAIT);
  const tabs = within(page).getByRole('tablist', { name: ACCOUNT_PAGE_COPY.rail });
  fireEvent.click(await within(tabs).findByRole('tab', { name: /^Taking/ }, WAIT));
  const section = await within(page).findByRole('region', { name: TAKING_COPY.title }, WAIT);
  await within(section).findByRole('switch', { name: TAKING_COPY.must }, WAIT);
  return section;
}

const pending = (preview: string, approvalId = ID): CliResult => ({
  status: 'approvalPending',
  approvalId,
  preview,
  expiresAt: null,
});

/** The page's banner's count, while its draft holds changes. */
const barCount = () => document.querySelector('[data-slot="draft-bar"] [data-slot="draft-count"]')?.textContent ?? null;

/** Review and approve, then Approve. */
async function approveAll(): Promise<void> {
  const bar = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('[data-slot="draft-bar"]');
    if (found === null) throw new Error('no banner');
    return found;
  });
  fireEvent.click(within(bar).getByRole('button', { name: DRAFT_COPY.review }));
  const dialog = await screen.findByRole('dialog', { name: DRAFT_COPY.reviewTitle });
  fireEvent.click(within(dialog).getByRole('button', { name: APPROVE_CARD_COPY.approve }));
}

/** Picks an option of one of a part's selects. */
async function choose(part: HTMLElement, name: string, option: string): Promise<void> {
  fireEvent.click(within(part).getByRole('combobox', { name }));
  const item = await screen.findByRole('option', { name: option });
  fireEvent.pointerMove(item);
  fireEvent.mouseMove(item);
  fireEvent.click(item);
}

describe('an account’s Taking tab: its settings and their flow (S2: their one home)', () => {
  it(
    'a Slack account: its switch, what a take says, what follows when nobody takes one, and How it works',
    SLOW,
    async () => {
      const bridge = bridgeAt('0.35.0', {}, { eventServiceState: async () => EVENT_SERVICE.stopped });
      const slack = await takingTab(bridge, 'example/slack');
      expect(within(slack).getByRole('switch', { name: TAKING_COPY.must }).getAttribute('aria-checked')).toBe('true');
      expect(
        within(slack)
          .getByRole('radio', { name: /^Say so to the sender with 👀/ })
          .getAttribute('aria-checked'),
      ).toBe('true');
      // The settings stand alone: what each means is in How it works.
      expect(slack.textContent).not.toContain(TAKING_COPY.eyesHint);
      expect(slack.textContent).not.toContain(TAKING_COPY.nobodyHint);
      // No reply approved in advance holds a 👀 here: nothing would be posted, and it says so.
      await waitFor(() =>
        expect(slack.querySelector('[data-slot="eyes-approval"]')?.textContent).toBe(TAKING_COPY.noEyesApproval),
      );
      // What taking is, what sessions can do and what each setting means are behind the button beside the part's name.
      fireEvent.click(within(slack).getByRole('button', { name: TAKING_ROW_COPY.help }));
      const help = await screen.findByRole('dialog', { name: TAKING_COPY.howItWorks });
      expect(within(help).getByText(TAKING_COPY.intro)).toBeTruthy();
      expect(within(help).getByText('Hand it back')).toBeTruthy();
      for (const meaning of [
        TAKING_COPY.mustMeans,
        TAKING_COPY.gives,
        TAKING_COPY.eyesHint,
        TAKING_COPY.mailSaysHint,
        TAKING_COPY.nobodyHint,
        TAKING_COPY.onlyWhenMust,
      ]) {
        expect(within(help).getByText(meaning)).toBeTruthy();
      }
      expect(asked(bridge, 'takingChange')).toEqual([]);
    },
  );

  it('mail has no 👀, and its reminder needs the event service', SLOW, async () => {
    const bridge = bridgeAt('0.35.0', {}, { eventServiceState: async () => EVENT_SERVICE.stopped });
    const gmail = await takingTab(bridge, 'example/gmail');
    expect(within(gmail).queryByRole('radio')).toBeNull();
    expect(within(gmail).getByText(TAKING_COPY.mailSays)).toBeTruthy();
    expect(gmail.textContent).not.toContain(TAKING_COPY.mailSaysHint);
    // The reminder needs the event service, which is switched off here.
    expect(gmail.querySelector('[data-slot="needs-service"]')?.textContent).toContain(TAKING_COPY.serviceOff);
  });

  it('each setting changes the page’s draft: nothing is sent, and the banner counts it', SLOW, async () => {
    const bridge = bridgeAt('0.35.0');
    const gmail = await takingTab(bridge, 'example/gmail');
    fireEvent.click(within(gmail).getByRole('switch', { name: TAKING_COPY.must }));
    expect(within(gmail).getByRole('switch', { name: TAKING_COPY.must }).getAttribute('aria-checked')).toBe('false');
    await choose(gmail, 'How long, in example/gmail', '1 hour');
    await choose(gmail, 'Then, in example/gmail', TAKING_COPY.queue);
    await waitFor(() => expect(barCount()).toBe(DRAFT_COPY.notApplied(3)));
    expect(gmail.querySelectorAll('[data-slot="draft-changed"]')).toHaveLength(2);
    expect(asked(bridge, 'takingChange')).toEqual([]);
  });

  it('requiring a take applies at once, and asks nobody', SLOW, async () => {
    const bridge = bridgeAt('0.35.0', {
      takingChange: () => ok({ ...taking, change: 'required', changed: true, note: null }),
    });
    const resend = await takingTab(bridge, 'example/resend');
    fireEvent.click(within(resend).getByRole('switch', { name: TAKING_COPY.must }));
    await approveAll();
    expect(await screen.findByText(DRAFT_COPY.applied)).toBeTruthy();
    expect(asked(bridge, 'takingChange')).toEqual([
      { kind: 'takingChange', account: 'example/resend', change: { setting: 'require', on: true } },
    ]);
    expect(asked(bridge, 'approvalSetAnswer')).toEqual([]);
  });

  it(
    'acting without taking, a longer wait and no reminder are approved together; a shorter wait applies at once',
    SLOW,
    async () => {
      // Security review of 0.35.0 (LOW): each quieted the person's oversight of messages nobody took, at once.
      let next = 0;
      const bridge = bridgeAt('0.35.0', {
        takingChange: (call) => {
          const { change, appApproval } = call as Extract<Call, { kind: 'takingChange' }>;
          const loosens =
            (change.setting === 'require' && !change.on) ||
            (change.setting === 'unclaimed' && change.minutes > 15) ||
            (change.setting === 'notify' && !change.on);
          if (!loosens || appApproval !== undefined)
            return ok({ ...taking, change: change.setting, changed: true, note: null });
          next += 1;
          return pending(`In example/gmail, change ${next}`, `ap_0123456789ABCDEFGHJKMNPQR${next}`);
        },
      });
      const gmail = await takingTab(bridge, 'example/gmail');
      fireEvent.click(within(gmail).getByRole('switch', { name: TAKING_COPY.must }));
      await choose(gmail, 'How long, in example/gmail', '1 hour');
      await choose(gmail, 'Then, in example/gmail', TAKING_COPY.queue);
      await approveAll();
      expect(await screen.findByText(DRAFT_COPY.applied)).toBeTruthy();
      const change = (setting: TakingSetting, appApproval?: string) => ({
        kind: 'takingChange',
        account: 'example/gmail',
        change: setting,
        ...(appApproval === undefined ? {} : { appApproval }),
      });
      expect(asked(bridge, 'approvalSetAnswer')).toEqual([
        {
          kind: 'approvalSetAnswer',
          answers: [
            change({ setting: 'require', on: false }, 'ap_0123456789ABCDEFGHJKMNPQR1'),
            change({ setting: 'unclaimed', minutes: 60 }, 'ap_0123456789ABCDEFGHJKMNPQR2'),
            change({ setting: 'notify', on: false }, 'ap_0123456789ABCDEFGHJKMNPQR3'),
          ],
        },
      ]);
      // A shorter wait only takes away: it applies as it is sent.
      await choose(gmail, 'How long, in example/gmail', '5 minutes');
      await approveAll();
      await waitFor(() =>
        expect(asked(bridge, 'takingChange').at(-1)).toEqual(change({ setting: 'unclaimed', minutes: 5 })),
      );
      expect(asked(bridge, 'approvalSetAnswer')).toHaveLength(1);
      expect(bridge.calls.map((call) => call.command)).not.toContain('openInTerminal');
    },
  );

  it('Settings has no Taking messages part, and an older core reads nothing of taking', SLOW, async () => {
    const bridge = bridgeAt('0.34.0');
    renderApp(bridge, { screen: 'settings' });
    const parts = await screen.findByRole('navigation', { name: SETTINGS_COPY.rail });
    expect(parts.querySelector('[data-part="taking"]')).toBeNull();
    expect(screen.queryByRole('region', { name: TAKING_COPY.title })).toBeNull();
    expect(takingCalls(bridge)).toEqual([]);
  });
});

describe('an account’s Agents here', () => {
  it('has the account’s Taking messages, once core takes messages', SLOW, async () => {
    const bridge = bridgeAt();
    renderApp(bridge, { screen: 'workspace' });
    const list = await screen.findByRole('region', { name: 'Accounts' });
    fireEvent.click(
      await waitFor(() => {
        const row = list.querySelector<HTMLElement>('[data-account="example/slack"] button');
        if (row === null) throw new Error('no row');
        return row;
      }),
    );
    const page = await screen.findByRole('region', { name: 'example/slack' });
    // A part of its own among the page's tabs (sub-navigation design, board `Account`; N14).
    const rail = within(page).getByRole('tablist', { name: ACCOUNT_PAGE_COPY.rail });
    fireEvent.click(within(rail).getByRole('tab', { name: /^Taking/ }));
    const section = await within(page).findByRole('region', { name: TAKING_COPY.title });
    const must = await within(section).findByRole('switch', { name: TAKING_COPY.must });
    // Its tab is its name alone (L3): the switch says whether it is required.
    expect(must.getAttribute('aria-checked')).not.toBeNull();
    // That it is set here, for this account alone, is the page's help, not a line beside the heading (T3).
    expect(within(section).queryByText(ACCOUNT_PAGE_COPY.takingHere)).toBeNull();
    expect(accountHelp('slack').steps.join(' ')).toContain(ACCOUNT_PAGE_COPY.takingHere);
  });

  it('offers no Taking messages tab for an account core has no line for, as it would be blank', SLOW, async () => {
    const without = { ...taking, accounts: taking.accounts.filter((each) => each.account !== 'example/slack') };
    const bridge = bridgeAt('0.35.0', { taking: () => ok(without) });
    renderApp(bridge, { screen: 'workspace' });
    const list = await screen.findByRole('region', { name: 'Accounts' });
    fireEvent.click(
      await waitFor(() => {
        const row = list.querySelector<HTMLElement>('[data-account="example/slack"] button');
        if (row === null) throw new Error('no row');
        return row;
      }),
    );
    const page = await screen.findByRole('region', { name: 'example/slack' });
    const rail = within(page).getByRole('tablist', { name: ACCOUNT_PAGE_COPY.rail });
    // Once the page's one read of taking has answered (screen audit 2026-11-16: the tab was there, and blank).
    await waitFor(() => expect(asked(bridge, 'taking').length).toBeGreaterThan(0));
    await waitFor(() => expect(within(rail).queryByRole('tab', { name: /^Taking/ })).toBeNull());
    // The rest of its tabs stay.
    expect(within(rail).getByRole('tab', { name: new RegExp(`^${ACCOUNT_PAGE_COPY.lookTab}`) })).toBeTruthy();
  });
});
