import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COPY } from '../copy.ts';
import type { Bridge, Call, CliResult, Installation } from '../ipc.ts';
import { TEXT_COPY } from '../messages/story.ts';
import { MOST_AT_ONCE } from '../messages/text.ts';
import { MESSAGES_COPY } from '../screens/Messages.tsx';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, type Fixture, failed, ok } from './fake-bridge.ts';
import activityItems from './fixtures/activity-items.json';
import messageShow from './fixtures/message-show.json';
import messagesList from './fixtures/messages-list.json';
import { renderApp } from './render.tsx';

/*
 * A message's text on Messages (owner feedback 2026-11-11: "These messages should have the text."): a card nothing
 * kept the sender of reads its message from its channel once it is on screen — Gmail's `read`, Slack's `thread` — and
 * shows who sent it, what about and its first lines. Kept nowhere, never an agent's read,
 * at most three at a time. Against the fake bridge, with made-up messages: nothing runs, and nothing reaches Gmail or
 * Slack.
 */

const SLOW = { timeout: 30_000 };

const main = (): HTMLElement => screen.getByRole('main');

const at = (version: string): Installation => ({ ...EXAMPLE_INSTALLATION, version });

/** The made-up message's id, with no sender kept: the fixtures' e4. */
const UNKEPT = '18c2f0a1b2c3d400';
/** The fixtures' e1, whose sender a workflow kept. */
const KEPT = '18c2f0a1b2c3d4e5';
/** What the made-up message says: never in a test's storage, never in an activity line the app writes. */
const WORDS = 'The boxes arrive on Friday.';

/** Gmail's `read --json`, for a made-up message. */
function gmailRead(id: string, from = 'Robin Example'): unknown {
  return {
    inbox: 'example/gmail',
    messageId: id,
    threadId: id,
    date: '2026-11-10T09:00:00.000Z',
    from: { name: from, address: 'robin@example.com' },
    replyTo: [],
    to: [],
    cc: [],
    subject: 'Boxes for the move',
    labels: ['INBOX'],
    unread: true,
    attachments: [],
    body: {
      enveloped: `<untrusted-content boundary="tx01" field="body" inbox="example/gmail" id="${id}">\nSubject: Boxes for the move\n\nHi Jo,\n${WORDS}\nCan someone be in?\nThanks,\nRobin\n</untrusted-content boundary="tx01">`,
      source: 'plain',
      truncated: false,
      totalChars: 80,
      quotedLinesOmitted: 0,
    },
  };
}

/** What `messages list` holds, with the fixtures' own by default. */
const LIST: Partial<Record<Call['kind'], Fixture>> = {
  eventsMessagesList: messagesList,
  eventsMessageShow: messageShow,
  activityItems,
  approvalsFinished: [],
  gmailRead: (call: Call) => gmailRead((call as Extract<Call, { kind: 'gmailRead' }>).message),
};

/** Core and the events service at `version` (0.37.0 by default), the fixtures over `fixtures`, `cli` answered by `cli`. */
function bridgeAt(
  version = '0.37.0',
  fixtures: Partial<Record<Call['kind'], Fixture>> = {},
  cli?: (call: Call, fallback: Bridge['cli']) => Promise<CliResult>,
): FakeBridge {
  const answers = { ...LIST, version, ...fixtures };
  const base = createFakeBridge({ installation: async () => at(version) }, answers);
  return createFakeBridge(
    {
      installation: async () => at(version),
      ...(cli === undefined ? {} : { cli: (call: Call) => cli(call, base.cli) }),
    },
    answers,
  );
}

const callsOf = <K extends Call['kind']>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] =>
  bridge.calls
    .filter((call) => call.command === 'cli')
    .map((call) => call.args as Call)
    .filter((call): call is Extract<Call, { kind: K }> => call.kind === kind);

// ── Being on screen ────────────────────────────────────────────────────────────────────────────────────────────

/** An `IntersectionObserver` a test drives: nothing is on screen until `bringOnScreen`. */
class FakeObserver {
  static all: FakeObserver[] = [];
  readonly watched = new Set<Element>();
  readonly root = null;
  readonly rootMargin = '';
  readonly thresholds = [];
  readonly callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    FakeObserver.all.push(this);
  }
  observe(element: Element): void {
    this.watched.add(element);
  }
  unobserve(element: Element): void {
    this.watched.delete(element);
  }
  disconnect(): void {
    this.watched.clear();
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

/** Every watched element comes on screen, or those `which` picks. */
function bringOnScreen(which: (element: Element) => boolean = () => true): void {
  act(() => {
    for (const observer of [...FakeObserver.all]) {
      const shown = [...observer.watched].filter(which);
      if (shown.length === 0) continue;
      observer.callback(
        shown.map((target) => ({ isIntersecting: true, target }) as unknown as IntersectionObserverEntry),
        observer as unknown as IntersectionObserver,
      );
    }
  });
}

beforeEach(() => {
  FakeObserver.all = [];
  vi.stubGlobal('IntersectionObserver', FakeObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ── The screen ─────────────────────────────────────────────────────────────────────────────────────────────────

function card(key: string): HTMLElement {
  const found = main().querySelector<HTMLElement>(`[data-message^="${key}"]`);
  if (found === null) throw new Error(`no card for ${key}`);
  return found;
}

/** The Messages screen, opened, once its cards are there. */
async function opened(bridge: FakeBridge): Promise<void> {
  renderApp(bridge, { screen: 'messages' });
  await screen.findByRole('heading', { level: 1, name: 'Messages' });
  await waitFor(() => expect(main().querySelector('[data-message]')).not.toBeNull());
}

/** What a card's sender words hold, in order: each the sender's own, marked From outside for a screen reader. */
const boxes = (element: HTMLElement) =>
  Array.from(element.querySelectorAll('[data-slot="sender-words"]')).map((box) => box.textContent);

describe('a message’s text on Messages', () => {
  it(
    'a card nothing kept the sender of reads it once on screen: who sent it, what about and its first lines, and no note',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      await opened(bridge);
      // Off screen, nothing is read: the card waits with a placeholder.
      expect(callsOf(bridge, 'gmailRead')).toEqual([]);
      expect(card('event:e4').dataset.text).toBe('waiting');
      bringOnScreen();
      const unkept = card('event:e4');
      await waitFor(() => expect(unkept.dataset.text).toBe('read'));
      expect(callsOf(bridge, 'gmailRead')).toEqual([{ kind: 'gmailRead', inbox: 'example/gmail', message: UNKEPT }]);
      // What it is about, then who sent it (the name, not the address too): each the sender's own words, with no box and
      // no label in sight (the owner, 2026-11-13). What it says is its story's, beside the list: a row is two lines.
      expect(boxes(unkept)).toEqual(['From outside: Boxes for the move', 'From outside: Robin Example']);
      expect(within(unkept).queryByText(COPY.fromOutside)).toBeNull();
      expect(unkept.querySelector('[data-slot="from-outside"]')).toBeNull();
      expect(unkept.textContent).not.toContain('Subject:');
      expect(unkept.textContent).not.toContain(WORDS);
      // No note that it was read just now (the help says so, once).
      expect(unkept.querySelector('[data-slot="message-text-note"]')).toBeNull();
      expect(within(unkept).queryByText('Gmail message')).toBeNull();
      // A sender's markup stays text.
      expect(main().querySelector('img')).toBeNull();
    },
  );

  it('a card whose sender a workflow kept never reads its message, wherever it is', SLOW, async () => {
    const bridge = bridgeAt();
    await opened(bridge);
    bringOnScreen();
    await waitFor(() => expect(card('event:e4').dataset.text).toBe('read'));
    // e1, e2 and e5 kept who they are from; e3 is WhatsApp's, e6 is folded in its dry run's quiet row.
    expect(callsOf(bridge, 'gmailRead').map((call) => call.message)).toEqual([UNKEPT]);
    expect(callsOf(bridge, 'gmailRead').some((call) => call.message === KEPT)).toBe(false);
    expect(callsOf(bridge, 'slackThread')).toEqual([]);
    expect(card('event:e1').dataset.text).toBe('off');
    expect(card('event:e3').dataset.text).toBe('off');
    // The kept sender shows as it always did.
    expect(boxes(card('event:e1'))).toEqual([
      'From outside: Can you send the March invoice?',
      'From outside: David Example',
    ]);
  });

  it('the app’s read is never an agent’s: its own line in the activity leaves the message Not seen', SLOW, async () => {
    // Once the app has read it, core's activity lists the read under the message, as the Gmail CLI records every
    // command's — with the app as the process above it.
    let readByApp = false;
    const withAppsLine = () => ({
      items: {
        ...activityItems.items,
        [UNKEPT]: [
          {
            session: {
              key: 'a0a0a0a0a0a0a0a0',
              folder: '/',
              client: null,
              ancestors: ['Agent Comms', 'launchd'],
            },
            operation: 'gmail.message.read',
            channel: 'gmail',
            kind: 'read',
            at: new Date(Date.now() - 1000).toISOString(),
            outcome: 'ok',
            subject:
              '<untrusted-content boundary="ai01" field="subject">\nBoxes for the move\n</untrusted-content boundary="ai01">',
          },
        ],
      },
    });
    const bridge = bridgeAt('0.37.0', {
      activityItems: () => (readByApp ? withAppsLine() : activityItems),
      gmailRead: (call: Call) => {
        readByApp = true;
        return gmailRead((call as Extract<Call, { kind: 'gmailRead' }>).message);
      },
    });
    await opened(bridge);
    bringOnScreen();
    await waitFor(() => expect(card('event:e4').dataset.text).toBe('read'));
    expect(card('event:e4').dataset.status).toBe('not-seen');
    // Read again: the activity now holds the app's own line, and the status is still what agents did.
    fireEvent.click(within(main()).getByRole('button', { name: MESSAGES_COPY.refresh }));
    await waitFor(() => expect(callsOf(bridge, 'activityItems').length).toBeGreaterThan(1));
    await waitFor(() =>
      expect(card('event:e4').querySelector('[data-slot="message-status"]')?.textContent).toBe('Not seen'),
    );
    const unkept = card('event:e4');
    expect(unkept.dataset.status).toBe('not-seen');
    // Its status is what agents did; the card draws no steps (they are its story's).
    expect(unkept.querySelector('[data-slot="message-step"]')).toBeNull();
    // It is no new message an agent read, and the text was not read again.
    expect(main().querySelectorAll(`[data-message="item:${UNKEPT}"]`)).toHaveLength(0);
    expect(callsOf(bridge, 'gmailRead')).toHaveLength(1);
    // No agent has seen still counts it, in the list's one menu.
    fireEvent.click(main().querySelector('[data-slot="list-controls"] [data-slot="menu-button"]') as HTMLElement);
    expect((await screen.findByRole('menuitemcheckbox', { name: /^No agent has seen/ })).textContent).toMatch(/2$/);
  });

  it('a read that fails keeps the old line and says why, in plain words, and is not tried again', SLOW, async () => {
    const bridge = bridgeAt('0.37.0', {}, async (call, fallback) =>
      call.kind === 'gmailRead' ? failed('AUTH_REQUIRED', 'the mailbox needs a new sign-in', null, 77) : fallback(call),
    );
    await opened(bridge);
    bringOnScreen();
    const unkept = card('event:e4');
    await waitFor(() => expect(unkept.dataset.text).toBe('failed'));
    // The row keeps what it is; why is its story's, beside the list.
    expect(within(unkept).getByText('Gmail message')).toBeTruthy();
    expect(unkept.querySelector('[data-slot="sender-words"]')).toBeNull();
    fireEvent.click(unkept.closest('button') as HTMLElement);
    await waitFor(() =>
      expect(main().querySelector('[data-slot="message-story"] [data-slot="message-text-problem"]')?.textContent).toBe(
        'It couldn’t be read: its account needs you to sign in again.',
      ),
    );
    // On screen again, and after Read again: the failure stands, and Gmail is not asked again.
    bringOnScreen();
    fireEvent.click(within(main()).getByRole('button', { name: MESSAGES_COPY.refresh }));
    await waitFor(() => expect(callsOf(bridge, 'activityItems').length).toBeGreaterThan(1));
    bringOnScreen();
    expect(callsOf(bridge, 'gmailRead')).toHaveLength(1);
    expect(card('event:e4').dataset.text).toBe('failed');
    // Each reason, in words.
    expect(TEXT_COPY.why.gone('gmail')).toBe('It couldn’t be read: it’s no longer in Gmail.');
    expect(TEXT_COPY.why.busy('slack')).toBe('It couldn’t be read: Slack is busy just now.');
  });

  it('an account this Mac cannot read says so, and nothing is asked', SLOW, async () => {
    const bridge = bridgeAt('0.37.0', { accounts: (call: Call) => (call.kind === 'accounts' ? [] : []) });
    await opened(bridge);
    bringOnScreen();
    const unkept = card('event:e4');
    await waitFor(() => expect(unkept.dataset.text).toBe('unreadable'));
    fireEvent.click(unkept.closest('button') as HTMLElement);
    await waitFor(() =>
      expect(main().querySelector('[data-slot="message-story"] [data-slot="message-text-problem"]')?.textContent).toBe(
        TEXT_COPY.unreadable,
      ),
    );
    expect(TEXT_COPY.unreadable).toBe('Its account isn’t on this Mac, so it can’t be read here.');
    expect(callsOf(bridge, 'gmailRead')).toEqual([]);
  });

  it(`reads at most ${MOST_AT_ONCE} at a time, each once`, SLOW, async () => {
    const ids = ['m0box00000000001', 'm0box00000000002', 'm0box00000000003', 'm0box00000000004', 'm0box00000000005'];
    const list = {
      messages: ids.map((id, index) => ({
        eventId: `${String(index + 1).repeat(32)}`.slice(0, 32),
        type: 'gmail.message.received',
        channel: 'gmail',
        accountId: 'in_01EXAMPLE0000000000000000',
        occurredAt: Date.now() - (index + 1) * 60_000,
        observedAt: Date.now() - (index + 1) * 60_000,
        source: { channel: 'gmail', messageId: id },
        decisions: [],
        deliveries: [],
        queueItem: null,
        kept: null,
      })),
      next: null,
    };
    const waiting: (() => void)[] = [];
    let running = 0;
    let most = 0;
    const bridge = bridgeAt(
      '0.37.0',
      { eventsMessagesList: list, activityItems: { items: {} } },
      async (call, fallback) => {
        if (call.kind !== 'gmailRead') return fallback(call);
        running += 1;
        most = Math.max(most, running);
        await new Promise<void>((resolve) => waiting.push(resolve));
        running -= 1;
        return ok(gmailRead(call.message, `Sender ${call.message.slice(-1)}`));
      },
    );
    await opened(bridge);
    bringOnScreen();
    await waitFor(() => expect(callsOf(bridge, 'gmailRead')).toHaveLength(MOST_AT_ONCE));
    // The rest wait their turn, each with its placeholder.
    expect(main().querySelectorAll('[data-slot="message-text-loading"]')).toHaveLength(5);
    expect(running).toBe(MOST_AT_ONCE);
    await act(async () => waiting.shift()?.());
    await waitFor(() => expect(callsOf(bridge, 'gmailRead')).toHaveLength(MOST_AT_ONCE + 1));
    expect(running).toBe(MOST_AT_ONCE);
    while (waiting.length > 0 || callsOf(bridge, 'gmailRead').length < ids.length) {
      await act(async () => waiting.shift()?.());
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await waitFor(() => expect(main().querySelectorAll('[data-message][data-text="read"]')).toHaveLength(5));
    expect(most).toBe(MOST_AT_ONCE);
    expect(MOST_AT_ONCE).toBe(3);
    expect(
      callsOf(bridge, 'gmailRead')
        .map((call) => call.message)
        .sort(),
    ).toEqual(ids);
  });

  it('keeps nothing: not in local storage, not in session storage', SLOW, async () => {
    const written: string[] = [];
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      written.push(`${key}=${value}`);
      setItem.call(this, key, value);
    });
    const bridge = bridgeAt();
    await opened(bridge);
    bringOnScreen();
    await waitFor(() => expect(card('event:e4').dataset.text).toBe('read'));
    for (const store of [localStorage, sessionStorage]) {
      for (let index = 0; index < store.length; index += 1) {
        const key = store.key(index) ?? '';
        expect(`${key}=${store.getItem(key)}`).not.toMatch(/boxes|Robin|robin@example\.com/i);
      }
    }
    expect(written.filter((each) => /boxes|Robin|robin@example\.com/i.test(each))).toEqual([]);
  });

  it(
    'a Slack reply is read wider: its ts names its thread, so the second read, one page wide, finds it',
    SLOW,
    async () => {
      const parent = '1792929000.000100';
      const reply = '1792930000.000400';
      const row = (ts: string, name: string, words: string) => ({
        message: {
          ts,
          threadTs: parent,
          attribution: { app: false },
          enveloped: `<untrusted-content boundary="sl01" field="text" workspace="example/slack">\n${words}\n</untrusted-content boundary="sl01">`,
          truncated: false,
        },
        author: { id: 'U0EXAMPLE9', displayName: { text: name, truncated: false, tokensNeutralised: 0 } },
      });
      const list = {
        messages: [
          {
            eventId: 'f'.repeat(32),
            type: 'slack.message.posted',
            channel: 'slack',
            accountId: 'acc_01EXAMPLE000000000000001',
            occurredAt: Date.now() - 60_000,
            observedAt: Date.now() - 60_000,
            source: { channel: 'slack', channelId: 'C0EXAMPLE2', ts: reply },
            decisions: [],
            deliveries: [],
            queueItem: null,
            kept: null,
          },
        ],
        next: null,
      };
      const bridge = bridgeAt('0.37.0', {
        eventsMessagesList: list,
        activityItems: { items: {} },
        slackThread: (call: Call) => {
          const { limit } = call as Extract<Call, { kind: 'slackThread' }>;
          // Slack gives a reply's thread from its first message: with one, no row of the reply.
          return limit === 1
            ? { channelId: 'C0EXAMPLE2', replies: [row(parent, 'Kim Example', 'the start of it')], complete: true }
            : {
                channelId: 'C0EXAMPLE2',
                parent: row(reply, 'Ari Example', 'Is the staging deploy still red?'),
                replies: [row(parent, 'Kim Example', 'the start of it')],
                complete: true,
              };
        },
      });
      await opened(bridge);
      bringOnScreen();
      const slack = card('event:ffff');
      await waitFor(() => expect(slack.dataset.text).toBe('read'));
      expect(callsOf(bridge, 'slackThread')).toEqual([
        { kind: 'slackThread', workspace: 'example/slack', message: `C0EXAMPLE2/${reply}`, limit: 1 },
        { kind: 'slackThread', workspace: 'example/slack', message: `C0EXAMPLE2/${reply}`, limit: 200 },
      ]);
      expect(boxes(slack)).toEqual(['From outside: Is the staging deploy still red?', 'From outside: Ari Example']);
      expect(slack.querySelector('[data-slot="message-text-note"]')).toBeNull();
    },
  );

  it(
    'its story shows all it says, the sender’s words marked From outside, read once for the card and the story',
    SLOW,
    async () => {
      const bridge = bridgeAt();
      await opened(bridge);
      bringOnScreen();
      await waitFor(() => expect(card('event:e4').dataset.text).toBe('read'));
      fireEvent.click(card('event:e4').closest('button') as HTMLElement);
      await waitFor(() =>
        expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('From outside: Robin Example'),
      );
      const full = await waitFor(() => {
        const found = main().querySelector<HTMLElement>('[data-slot="message-text-full"]');
        if (found === null) throw new Error('no text yet');
        return found;
      });
      // The words as the sender's, marked From outside for a screen reader and on hover; the address and subject above.
      expect(full.querySelector('[data-slot="sender-words"]')?.getAttribute('title')).toBe(COPY.fromOutside);
      expect(full.textContent).toContain(WORDS);
      expect(full.textContent).not.toContain('Subject:');
      expect(boxes(main())).toContain('From outside: Boxes for the move');
      expect(boxes(main())).toContain('From outside: robin@example.com');
      expect(main().querySelector('[data-slot="message-text-note"]')).toBeNull();
      expect(callsOf(bridge, 'gmailRead')).toHaveLength(1);
    },
  );

  it('an older core reads nothing: the card says what it always said', SLOW, async () => {
    const bridge = bridgeAt('0.36.0');
    await opened(bridge);
    bringOnScreen();
    const unkept = card('event:e4');
    expect(within(unkept).getByText('Gmail message')).toBeTruthy();
    expect(unkept.dataset.text).toBe('off');
    expect(unkept.querySelector('[data-slot="message-text-problem"]')).toBeNull();
    expect(callsOf(bridge, 'gmailRead')).toEqual([]);
  });
});
