import { describe, expect, it } from 'vitest';
import { EXCHANGE_GAP_MS, exchangesOf, knownReplies, repliesOf } from '../messages/exchanges.ts';
import type { JoinedMessage } from '../messages/join.ts';
import { firstLine } from '../messages/list.ts';
import type { ActivityItems, ItemLine, MessageEvent } from '../messages/read.ts';

/*
 * A conversation's exchanges (the owner, 2026-11-13; sub-navigation design N13), pure: a new exchange after three hours
 * with no message, and a known reply staying with what it answers, however late. Every id and word is made up.
 */

const HOUR = 60 * 60 * 1000;
const T0 = Date.UTC(2026, 10, 9, 9, 0);

/** A message of one conversation at `hours` after T0, by its id; `sent` for one the mailbox sent. */
function message(
  id: string,
  hours: number,
  over: { channel?: string; thread?: string | null; sent?: boolean } = {},
): JoinedMessage {
  const channel = over.channel ?? 'slack';
  const event =
    over.thread === undefined && over.sent === undefined
      ? null
      : ({
          thread: over.thread ?? null,
          type: over.sent === true ? 'gmail.message.sent' : `${channel}.message.received`,
        } as MessageEvent);
  return {
    key: `event:${id}`,
    event,
    sourceId: id,
    channel,
    accountId: 'acc_01EXAMPLE000000000000001',
    accountAlias: 'acme/slack',
    at: T0 + hours * HOUR,
    sender: null,
    touches: [],
    status: { kind: 'not-seen' },
    agentSeen: false,
    takeId: null,
    take: null,
    notTaken: null,
  };
}

/** Each exchange as its messages' ids, newest exchange first. */
const shape = (exchanges: ReturnType<typeof exchangesOf>) =>
  exchanges.map((exchange) => exchange.messages.map((each) => each.sourceId));

/** An activity line, with only what a test says. */
function line(itemId: string, over: Partial<ItemLine>): ItemLine {
  return {
    itemId,
    session: { key: 'sess_example', folder: null, client: null },
    operation: 'slack.read',
    channel: 'slack',
    at: T0,
    outcome: 'ok',
    kind: null,
    subject: null,
    from: null,
    replyTo: null,
    thread: null,
    draftId: null,
    threadId: null,
    channelId: null,
    act: null,
    account: null,
    ...over,
  };
}

const DM = 'D0EXAMPLE1';
const ts = (n: number) => `${DM}/179292${String(n).padStart(4, '0')}.000100`;

describe('exchanges', () => {
  it('one exchange while no three hours pass between messages; its messages oldest first', () => {
    const list = [message(ts(3), 2.5), message(ts(1), 0), message(ts(2), 0.5)];
    const exchanges = exchangesOf(list);
    expect(shape(exchanges)).toEqual([[ts(1), ts(2), ts(3)]]);
    const [only] = exchanges;
    expect(only?.key).toBe(`exchange:event:${ts(1)}`);
    expect(only?.from).toBe(T0);
    expect(only?.to).toBe(T0 + 2.5 * HOUR);
    expect(only?.latest.sourceId).toBe(ts(3));
  });

  it('three hours or more with no message starts a new exchange; the newest exchange comes first', () => {
    const list = [message(ts(1), 0), message(ts(2), 1), message(ts(3), 4), message(ts(4), 48)];
    expect(shape(exchangesOf(list))).toEqual([[ts(4)], [ts(3)], [ts(1), ts(2)]]);
    // Exactly three hours is a new one.
    expect(shape(exchangesOf([message(ts(1), 0), message(ts(2), 3)]))).toEqual([[ts(2)], [ts(1)]]);
    expect(EXCHANGE_GAP_MS).toBe(3 * HOUR);
  });

  it('a known reply stays with what it answers across a gap, and the next message follows it', () => {
    // A question, then a reply in its Slack thread a day later, then a follow-up a few minutes after the reply.
    const list = [message(ts(1), 0), message(ts(2), 0.2), message(ts(3), 24, { thread: ts(1) }), message(ts(4), 24.1)];
    expect(shape(exchangesOf(list, (each) => repliesOf(each)))).toEqual([[ts(1), ts(2), ts(3), ts(4)]]);
    // Without the reply known, the day's gap splits them.
    expect(shape(exchangesOf(list))).toEqual([
      [ts(3), ts(4)],
      [ts(1), ts(2)],
    ]);
  });

  it('interleaved questions: a late answer joins the earlier question’s exchange, not the newer one', () => {
    // Q1 on Monday morning; Q2 that afternoon, its own exchange; then the answer to Q1, known, while Q2 is open.
    const list = [
      message(ts(1), 0),
      message(ts(2), 5),
      message(ts(3), 5.5, { thread: ts(1) }),
      message(ts(4), 5.6, { thread: ts(2) }),
    ];
    const exchanges = exchangesOf(list, (each) => repliesOf(each));
    expect(shape(exchanges)).toEqual([
      [ts(2), ts(4)],
      [ts(1), ts(3)],
    ]);
    // The older exchange's newest is now its answer.
    expect(exchanges[1]?.latest.sourceId).toBe(ts(3));
  });

  it('a reply to a message outside the list goes by the times', () => {
    const list = [message(ts(1), 0), message(ts(2), 10, { thread: ts(9) })];
    expect(shape(exchangesOf(list, (each) => repliesOf(each)))).toEqual([[ts(2)], [ts(1)]]);
  });

  it('a Gmail thread: an agent’s sent reply is known by its draft, and the exchange starts with what came in', () => {
    const asked = { ...message('18c0000000000a01', 0, { channel: 'gmail' }) };
    const sent = message('18c0000000000a02', 6, { channel: 'gmail', sent: true });
    const later = message('18c0000000000a03', 30, { channel: 'gmail' });
    const activity: ActivityItems = new Map([
      [
        'r-1000000000000000001',
        [
          line('r-1000000000000000001', {
            operation: 'gmail.draft.reply',
            channel: 'gmail',
            replyTo: { messageId: '18c0000000000a01', threadId: null },
            draftId: 'r-1000000000000000001',
          }),
        ],
      ],
      [
        '18c0000000000a02',
        [
          line('18c0000000000a02', {
            operation: 'gmail.send.execute',
            channel: 'gmail',
            draftId: 'r-1000000000000000001',
          }),
        ],
      ],
    ]);
    const replies = knownReplies(activity);
    expect(repliesOf(sent, replies)).toEqual(['18c0000000000a01']);
    const exchanges = exchangesOf([later, sent, asked], (each) => repliesOf(each, replies));
    expect(shape(exchanges)).toEqual([['18c0000000000a03'], ['18c0000000000a01', '18c0000000000a02']]);
    expect(exchanges[1]?.first.sourceId).toBe('18c0000000000a01');
    // An exchange the mailbox started is started by its first message.
    const own = exchangesOf([message('18c0000000000b01', 0, { channel: 'gmail', sent: true })]);
    expect(own[0]?.first.sourceId).toBe('18c0000000000b01');
  });

  it('Slack: an agent’s post in a thread, and an acknowledgement that replied, are known replies', () => {
    const activity: ActivityItems = new Map([
      [ts(5), [line(ts(5), { operation: 'slack.post.send', thread: ts(1) })]],
      [ts(1), [line(ts(1), { operation: 'slack.post.send', thread: ts(1) })]],
      [ts(2), [line(ts(2), { operation: 'slack.ack', act: 'reply', at: T0 + 1 })]],
      [ts(6), [line(ts(6), { operation: 'slack.ack', act: 'reply', at: T0 + 1 })]],
      [ts(3), [line(ts(3), { operation: 'slack.ack', act: 'reaction', at: T0 + 2 })]],
      [ts(7), [line(ts(7), { operation: 'slack.ack', act: 'reaction', at: T0 + 2 })]],
      [ts(8), [line(ts(8), { operation: 'slack.post.send', thread: ts(1), outcome: 'failed' })]],
    ]);
    const replies = knownReplies(activity);
    expect(replies.get(ts(5))).toEqual([ts(1)]);
    // The parent is listed under the post too: it answers nothing.
    expect(replies.has(ts(1))).toBe(false);
    expect(replies.get(ts(6))).toEqual([ts(2)]);
    // A reaction answers nothing; nor does a post that failed.
    expect(replies.has(ts(7))).toBe(false);
    expect(replies.has(ts(8))).toBe(false);
  });

  it('a message with no id, or one that starts its own Slack thread, is a reply to nothing', () => {
    expect(repliesOf({ ...message(ts(1), 0, { thread: ts(1) }) })).toEqual([]);
    expect(repliesOf({ ...message(ts(1), 0, { thread: ts(2) }), sourceId: null })).toEqual([]);
    // A Gmail thread id names no message.
    expect(repliesOf(message('18c0000000000c01', 0, { channel: 'gmail', thread: '18c0000000000c00' }))).toEqual([]);
  });

  it('none is no exchange', () => {
    expect(exchangesOf([])).toEqual([]);
  });
});

describe('a row’s start of a message', () => {
  it('is the first line with words, its envelope’s tags left out', () => {
    expect(
      firstLine(
        '<untrusted-content boundary="B1" field="text">\n\n  Can you look at the deploy?\nIt fails.\n</untrusted-content boundary="B1">',
      ),
    ).toBe('Can you look at the deploy?');
    expect(firstLine('')).toBe('');
  });
});
