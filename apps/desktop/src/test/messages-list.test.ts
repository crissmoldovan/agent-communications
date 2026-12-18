import { describe, expect, it } from 'vitest';
import { NO_ACCOUNTS } from '../messages/accounts.ts';
import type { JoinedMessage, Status } from '../messages/join.ts';
import {
  accountPlace,
  conversations,
  inPlace,
  listEntries,
  matchesWords,
  placeOf,
  railAccounts,
  railChannels,
  threadKeyOf,
  threadLead,
} from '../messages/list.ts';
import type { MessageText } from '../messages/text.ts';

/*
 * What the Messages list shows and in what shape (board `Messages`, sub-navigation design 2026-11-11), pure: the rail's
 * places and accounts, the person's words, and one thread's messages as one row. Every name and address is made up.
 */

const GMAIL = 'in_01EXAMPLE0000000000000000';
const SLACK = 'acc_01EXAMPLE000000000000001';

/** A message as the join gives one, with only what a test says. */
function message(
  key: string,
  over: {
    thread?: string | null;
    status?: Status['kind'];
    channel?: string;
    accountId?: string | null;
    accountAlias?: string | null;
    sender?: JoinedMessage['sender'];
    ruleId?: string;
  } = {},
): JoinedMessage {
  const kind = over.status ?? 'not-seen';
  const status = (kind === 'dry-run' ? { kind, ruleId: over.ruleId ?? 'mail-subjects' } : { kind }) as Status;
  return {
    key,
    event: over.thread === undefined ? null : ({ thread: over.thread } as JoinedMessage['event']),
    sourceId: null,
    channel: over.channel ?? 'gmail',
    accountId: over.accountId === undefined ? GMAIL : over.accountId,
    accountAlias: over.accountAlias === undefined ? 'acme/gmail' : over.accountAlias,
    at: 0,
    sender: over.sender ?? null,
    touches: [],
    status,
    agentSeen: false,
    takeId: null,
    take: null,
    notTaken: null,
  };
}

const enveloped = (field: string, text: string) =>
  `<untrusted-content boundary="B1" field="${field}">\n${text}\n</untrusted-content boundary="B1">`;

describe('threads', () => {
  it('two or more messages of one thread are one entry where its newest stands; one alone, or none, is a card', () => {
    const list = [
      message('event:a', { thread: 't-1' }),
      message('event:b', { thread: null }),
      message('event:c', { thread: 't-1' }),
      message('event:d', { thread: 't-2' }),
      message('item:e'),
    ];
    const entries = listEntries(list, { threads: true });
    expect(
      entries.map((entry) => (entry.kind === 'message' ? entry.message.key : `${entry.kind}:${entry.group.key}`)),
    ).toEqual([`thread:thread:${GMAIL}:t-1`, 'event:b', 'event:d', 'item:e']);
    const first = entries[0];
    expect(first?.kind === 'thread' ? first.group.messages.map((each) => each.key) : null).toEqual([
      'event:a',
      'event:c',
    ]);
    // Off, every message is its own.
    expect(listEntries(list, { threads: false }).map((entry) => entry.kind)).toEqual(Array(5).fill('message'));
  });

  it('a Slack direct message is one thread for its whole conversation, from its own id or its event, old ones too', () => {
    // Made-up ids: D… is a direct message, C… a channel. Only an agent read these, so no event kept a thread.
    const slack = (key: string, sourceId: string, thread?: string) => ({
      ...message(key, {
        channel: 'slack',
        accountId: SLACK,
        accountAlias: 'acme/slack',
        ...(thread === undefined ? {} : { thread }),
      }),
      sourceId,
    });
    const list = [
      slack('item:a', 'D0EXAMPLE1/1700000001.000100'),
      slack('item:b', 'C0EXAMPLE2/1700000002.000100'),
      slack('item:c', 'D0EXAMPLE1/1700000003.000100'),
      // One the event service saw, its thread the message's own: in a direct message, the conversation wins.
      {
        ...slack('event:d', 'D0EXAMPLE1/1700000004.000100', 'D0EXAMPLE1/1700000004.000100'),
        event: {
          thread: 'D0EXAMPLE1/1700000004.000100',
          source: { channelId: 'D0EXAMPLE1' },
        } as JoinedMessage['event'],
      },
      slack('item:e', 'D0EXAMPLE9/1700000005.000100'),
    ];
    expect(new Set(list.filter((each) => each.sourceId.startsWith('D0EXAMPLE1')).map(threadKeyOf))).toEqual(
      new Set([`thread:${SLACK}:D0EXAMPLE1`]),
    );
    // A channel's message with no kept thread stands alone; another direct message is its own conversation.
    expect(threadKeyOf(list[1] as JoinedMessage)).toBeNull();
    expect(threadKeyOf(list[4] as JoinedMessage)).toBe(`thread:${SLACK}:D0EXAMPLE9`);
    const entries = listEntries(list as JoinedMessage[], { threads: true });
    expect(
      entries.map((entry) =>
        entry.kind === 'message'
          ? entry.message.key
          : entry.kind === 'thread'
            ? `thread:${entry.group.members.length}`
            : entry.kind,
      ),
    ).toEqual(['thread:3', 'item:b', 'item:e']);
  });

  it('a thread is within one account: the same id in two accounts is two threads', () => {
    const list = [
      message('event:a', { thread: 't-1' }),
      message('event:b', { thread: 't-1', accountId: SLACK, accountAlias: 'acme/slack', channel: 'slack' }),
    ];
    expect(threadKeyOf(list[0] as JoinedMessage)).not.toBe(threadKeyOf(list[1] as JoinedMessage));
    expect(listEntries(list, { threads: true }).map((entry) => entry.kind)).toEqual(['message', 'message']);
    expect(conversations(list)).toBe(2);
  });

  it('counts what the list holds, opens to what Show shows, and leaves dry runs in their own row', () => {
    const members = [
      message('event:a', { thread: 't-1', status: 'replied' }),
      message('event:b', { thread: 't-1', status: 'not-seen' }),
      message('event:c', { thread: 't-1', status: 'dry-run' }),
    ];
    const shown = [members[1] as JoinedMessage, members[2] as JoinedMessage];
    const entries = listEntries(shown, { threads: true, members });
    expect(entries.map((entry) => entry.kind)).toEqual(['thread', 'dry-run']);
    const group = entries[0];
    expect(group?.kind === 'thread' ? group.group.members.map((each) => each.key) : null).toEqual([
      'event:a',
      'event:b',
    ]);
    expect(group?.kind === 'thread' ? group.group.messages.map((each) => each.key) : null).toEqual(['event:b']);
  });

  it('a thread’s row says what most needs you: one that waits, else one nobody took, else its newest', () => {
    const lead = (...kinds: Status['kind'][]) =>
      threadLead({
        key: 't',
        members: kinds.map((kind, index) => message(`event:${index}`, { thread: 't', status: kind })),
        messages: [],
      }).key;
    expect(lead('replied', 'not-taken', 'waiting')).toBe('event:2');
    expect(lead('replied', 'not-taken', 'read')).toBe('event:1');
    expect(lead('replied', 'read')).toBe('event:0');
    // What the mailbox sent has no status of its own: the newest that came in speaks for the thread.
    const sent = message('event:s', { thread: 't', status: 'not-seen' });
    if (sent.event !== null) sent.event = { ...sent.event, type: 'gmail.message.sent' };
    const received = message('event:r', { thread: 't', status: 'done' });
    expect(threadLead({ key: 't', members: [sent, received], messages: [] }).key).toBe('event:r');
  });

  it('counts conversations: each thread once, each message with none on its own', () => {
    expect(
      conversations([
        message('event:a', { thread: 't-1' }),
        message('event:b', { thread: 't-1' }),
        message('event:c', { thread: null }),
        message('item:d'),
      ]),
    ).toBe(3);
  });
});

describe('the person’s words', () => {
  const kept = message('event:a', {
    sender: {
      name: enveloped('from-name', 'Mira Stone'),
      address: enveloped('from-address', 'mira@stone.example'),
      subject: enveloped('subject', 'Invoice 2291 for October'),
    },
  });

  it('match a sender’s name, address or subject inside its envelope, whatever their case or accents', () => {
    for (const words of ['mira', 'STONE.example', 'invoice 2291', '  october ', 'Mirá'])
      expect(matchesWords(kept, words), words).toBe(true);
    for (const words of ['boundary', 'untrusted-content', 'from-name', 'Tom'])
      expect(matchesWords(kept, words), words).toBe(false);
    expect(matchesWords(kept, '   ')).toBe(true);
  });

  it('match what the screen has read of a message with nothing kept, and nothing else', () => {
    const bare = message('event:b');
    const text: MessageText = {
      channel: 'slack',
      name: 'Jo Park',
      address: null,
      subject: null,
      text: enveloped('text', 'The login page is slow today'),
      cut: false,
    };
    expect(matchesWords(bare, 'login')).toBe(false);
    expect(matchesWords(bare, 'login', text)).toBe(true);
    expect(matchesWords(bare, 'jo park', text)).toBe(true);
  });
});

describe('where messages came from', () => {
  const tenants = [
    {
      word: 'acme',
      label: 'acme',
      implied: false,
      hasProfile: false,
      jobs: {},
      accounts: [
        { id: SLACK, name: 'acme/slack', platform: 'slack' },
        { id: GMAIL, name: 'acme/gmail', platform: 'gmail' },
        { id: 'lin_01EXAMPLE', name: 'acme/linear', platform: 'linear' },
      ],
    },
    {
      word: 'northwind',
      label: 'Northwind',
      implied: false,
      hasProfile: false,
      jobs: {},
      accounts: [{ id: 'in_02EXAMPLE', name: 'northwind/gmail', platform: 'gmail' }],
    },
  ];

  it('offers the workspace’s accounts, by channel then name; only channels messages come in on', () => {
    const accounts = railAccounts({ inView: tenants[0]?.accounts ?? [], tenants, accounts: NO_ACCOUNTS, messages: [] });
    expect(accounts.map((account) => account.name)).toEqual(['acme/gmail', 'acme/slack']);
    expect(railChannels(accounts)).toEqual(['gmail', 'slack']);
  });

  it('in All, every workspace’s; with none to read, the accounts the app read; and any a message names besides', () => {
    expect(
      railAccounts({ inView: null, tenants, accounts: NO_ACCOUNTS, messages: [] }).map((account) => account.name),
    ).toEqual(['acme/gmail', 'northwind/gmail', 'acme/slack']);
    const read = {
      aliases: new Map([
        [GMAIL, 'acme/gmail'],
        [SLACK, 'acme/slack'],
      ]),
      gmailAddresses: new Map([[GMAIL, 'team@acme.example']]),
      slackTeams: new Map([[SLACK, 'T0EXAMPLE']]),
      slackWorkspaces: new Map(),
    };
    const whatsapp = message('event:w', { channel: 'whatsapp', accountId: 'wa_01EXAMPLE', accountAlias: null });
    expect(
      railAccounts({ inView: null, tenants: [], accounts: read, messages: [whatsapp] }).map((account) => [
        account.name,
        account.channel,
      ]),
    ).toEqual([
      ['acme/gmail', 'gmail'],
      ['acme/slack', 'slack'],
      ['wa_01EXAMPLE', 'whatsapp'],
    ]);
  });

  it('a place is All, a channel or an account; one no longer offered is none', () => {
    const accounts = railAccounts({ inView: tenants[0]?.accounts ?? [], tenants, accounts: NO_ACCOUNTS, messages: [] });
    const gmail = message('event:a');
    const onlyAgent = message('item:b', { accountId: null, accountAlias: 'acme/gmail' });
    expect(placeOf('ch:whatsapp', accounts)).toBeNull();
    expect(placeOf(accountPlace('in_02EXAMPLE'), accounts)).toBeNull();
    const place = placeOf(accountPlace(GMAIL), accounts);
    expect(place === null ? null : [inPlace(gmail, place), inPlace(onlyAgent, place)]).toEqual([true, true]);
    const slack = placeOf('ch:slack', accounts);
    expect(slack === null ? null : inPlace(gmail, slack)).toBe(false);
  });
});
