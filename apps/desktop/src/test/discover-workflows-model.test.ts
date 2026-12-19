/*
 * Discover workflows' model (design 2026-11-22-discover-workflows §5–§7, plan Track A): the reads read at the edge, the
 * groups (Slack by conversation, mail by correspondent, Past sessions' facts joined by `placeKey`, at least 3, the
 * busiest 12), each group's request — ids minted per run, keys that hold across runs, texts cut and on one line, the
 * oldest trimmed under 60 KiB — and what an answer's findings become. Every answer is made up here; nothing is read.
 */
import { describe, expect, it } from 'vitest';
import type { ActivityWritesV1, MailYourThreadsV1, SlackYourThreadsV1, WorkflowDiscoverFindingV1 } from '../ipc.ts';
import {
  type FindingView,
  findingViews,
  GROUPS_MOST,
  type Group,
  groupAsk,
  groupsOf,
  hitOf,
  mailItems,
  REF_BOUNDS,
  REQUEST_MOST_BYTES,
  type ReadFact,
  type ReadItem,
  readActivityWrites,
  readFacts,
  readMailYourThreads,
  readSlackYourThreads,
  readWorkflowDiscover,
  readWorkflowWriteup,
  refOf,
  requestBytes,
  seedOf,
  seedWords,
  sha256Hex,
  shownFindings,
  slackItems,
  type WorkflowSource,
  withWriteup,
  workflowSourceCall,
  writeupRequest,
} from '../screens/workflows/discover/discover-workflows-model.ts';
import type { WorkflowWriteupResultV1, WorkflowWriteupV1 } from '../workflows/discover-writeup-types.ts';

const SLACK_ACCOUNT = 'acc_ACMESLACK0000001';
const MAILBOX = 'ibx_ACMEMAIL00000001';
const SLACK: WorkflowSource = {
  id: `slack:${SLACK_ACCOUNT}`,
  kind: 'slack',
  ask: 'acme/slack',
  account: SLACK_ACCOUNT,
  name: 'Acme',
};
const MAIL: WorkflowSource = {
  id: `mail:${MAILBOX}`,
  kind: 'mail',
  ask: 'acme/gmail',
  account: MAILBOX,
  name: 'ana@acme.example',
};
const SESSIONS: WorkflowSource = {
  id: 'sessions',
  kind: 'sessions',
  ask: 'acme',
  account: null,
  name: 'Past sessions',
};

let boundary = 0;
const env = (text: string) => {
  boundary += 1;
  return `<untrusted-content boundary="W${boundary}" field="text">\n${text}\n</untrusted-content boundary="W${boundary}">`;
};

/** The ts of `day` November 2026 at `hour`:00, as Slack writes one. */
const ts = (day: number, hour: number) => `${Date.UTC(2026, 10, day, hour) / 1000}.000100`;
const iso = (day: number, hour: number) => new Date(Date.UTC(2026, 10, day, hour)).toISOString();

/** A Slack item: Mira (or `who`) in `channel`, answered by you. */
function slackItem(
  day: number,
  channel = 'C0SUPPORT',
  name: string | null = 'support',
  who = 'U0MIRA',
  text = 'The checkout button does nothing',
) {
  return {
    conversation: { id: channel, name: name === null ? null : env(name), kind: name === null ? 'dm' : 'channel' },
    thread: false,
    answered: {
      ts: ts(day, 10),
      author: { id: who, name: env(who === 'U0MIRA' ? 'Mira Okafor' : 'Dana Reyes'), bot: false },
      text: env(text),
      files: [env('screenshot.png')],
    },
    yours: { ts: ts(day, 11), text: env(`Made WEB-${200 + day} for it`) },
  };
}

function slackRead(items: unknown[]): SlackYourThreadsV1 {
  const read = readSlackYourThreads({
    workspace: 'acme/slack',
    teamId: 'T0ACME',
    items,
    conversations: 2,
    total: items.length,
    read: items.length,
    cursor: null,
    complete: true,
  });
  if (read === null) throw new Error('not read');
  return read;
}

const READ_SESSIONS: ActivityWritesV1 = {
  since: iso(1, 0),
  until: iso(22, 0),
  recording: true,
  keptDays: 30,
  writes: [],
  complete: true,
};

describe('the reads, at the edge', () => {
  it('asks each source a batch at a time: Slack 50, mail 25, Past sessions in one', () => {
    expect(workflowSourceCall(SLACK, '30d', null)).toEqual({
      kind: 'slackYourThreads',
      workspace: 'acme/slack',
      since: '30d',
      limit: 50,
    });
    expect(workflowSourceCall(MAIL, '90d', 'eyJ2IjoxfQ')).toEqual({
      kind: 'mailYourThreads',
      inbox: 'acme/gmail',
      since: '90d',
      cursor: 'eyJ2IjoxfQ',
      limit: 25,
    });
    expect(workflowSourceCall(SESSIONS, '7d', 'eyJ2IjoxfQ')).toEqual({
      kind: 'activityWrites',
      workspace: 'acme',
      since: '7d',
    });
  });

  it('leaves out an item of another shape: no conversation, a bad ts, an author that is not a Slack id', () => {
    const read = slackRead([
      slackItem(18),
      { ...slackItem(17), conversation: null },
      { ...slackItem(16), yours: { ts: 'yesterday', text: 'x' } },
      { ...slackItem(15), answered: { ...slackItem(15).answered, author: { id: 'mira', name: null, bot: false } } },
    ]);
    expect(read.items).toHaveLength(2);
    // An answered message whose author is no Slack id is not paired: the item stays, answering nothing.
    expect(read.items[1]?.answered).toBeNull();
    expect(readSlackYourThreads({ items: 'x' })).toBeNull();
    expect(readMailYourThreads(null)).toBeNull();
    expect(readActivityWrites({ writes: {} })).toBeNull();
  });

  it('a Slack item: its place by name, a DM by the person, its real key the answered message’s, its texts plain', () => {
    const read = slackRead([slackItem(18), slackItem(17, 'D0MIRA', null)]);
    const [channel, dm] = slackItems(SLACK, read);
    expect(channel?.place).toBe('#support');
    expect(dm?.place).toBe('DM with Mira Okafor');
    expect(channel?.realKey).toBe(`C0SUPPORT/${ts(18, 10)}`);
    expect(channel?.author).toEqual({ handle: 'slack:T0ACME/U0MIRA', name: 'Mira Okafor', bot: false });
    expect(channel?.answered).toEqual({
      at: iso(18, 10),
      text: 'The checkout button does nothing',
      files: ['screenshot.png'],
    });
    expect(channel?.yours.text).toBe('Made WEB-218 for it');
  });

  it('a bot is kept as an author', () => {
    const bot = {
      ...slackItem(18, 'C0ALERTS', 'alerts'),
      answered: { ...slackItem(18).answered, author: { id: 'B0ACMECI', name: env('Acme CI'), bot: true } },
    };
    const [item] = slackItems(SLACK, slackRead([bot]));
    expect(item?.author).toEqual({ handle: 'slack:T0ACME/B0ACMECI', name: 'Acme CI', bot: true });
  });

  it('mail: by the correspondent you answered; a thread with nothing before yours names none, and is left out', () => {
    const read = readMailYourThreads({
      inbox: 'acme/gmail',
      items: [
        {
          threadId: '18c0aa01',
          subject: env('Invoice for October'),
          answered: {
            messageId: '18c0aa01b2c3',
            from: { address: 'Billing@Harbor.example', name: env('Harbor Billing') },
            at: iso(12, 9),
            text: env('Please find the invoice'),
            files: [],
          },
          yours: { at: iso(12, 10), text: env('Paid, thank you') },
        },
        { threadId: '18c0aa02', subject: env('Hello'), answered: null, yours: { at: iso(11, 10), text: env('Hi') } },
      ],
      threads: 2,
      read: 2,
      cursor: null,
      complete: true,
    }) as MailYourThreadsV1;
    const items = mailItems(MAIL, read);
    expect(items).toHaveLength(1);
    expect(items[0]?.conversation).toBe('billing@harbor.example');
    expect(items[0]?.author?.handle).toBe('email:billing@harbor.example');
    expect(items[0]?.place).toBe('Invoice for October');
    // Its real key is Gmail's id of the message answered.
    expect(items[0]?.realKey).toBe('18c0aa01b2c3');
    expect(hitOf(items[0] as ReadItem)?.source).toMatchObject({ channel: 'gmail', sourceId: '18c0aa01b2c3' });
  });

  it('Past sessions: content-free facts; a place key that is not 64 hex digits names no place', () => {
    const read = readActivityWrites({
      ...READ_SESSIONS,
      writes: [
        {
          at: iso(14, 16),
          kind: 'post',
          channel: 'slack',
          account: SLACK_ACCOUNT,
          project: 'acme-site',
          place: env('#client-acme'),
          placeKey: 'a'.repeat(64),
          poster: null,
        },
        {
          at: iso(13, 16),
          kind: 'post',
          channel: 'slack',
          account: SLACK_ACCOUNT,
          project: null,
          place: null,
          placeKey: 'C0123',
          poster: null,
        },
        { at: iso(13, 16), kind: 'write', channel: 'slack', account: SLACK_ACCOUNT },
      ],
    }) as ActivityWritesV1;
    const facts = readFacts(read);
    expect(facts).toHaveLength(2);
    expect(facts[0]).toMatchObject({
      kind: 'post',
      project: 'acme-site',
      place: '#client-acme',
      placeKey: 'a'.repeat(64),
    });
    expect(facts[1]?.placeKey).toBeNull();
  });

  it('the answer: findings read whole, one of another shape left out, no account and a failure read as words', () => {
    const good = {
      fingerprint: 'f'.repeat(64),
      title: env('Mira reports a bug'),
      you: env('You make an issue'),
      words: env('When Mira reports a bug, make an issue'),
      items: ['i1', 'i2', 'i3'],
      from: ['p1'],
      steps: ['judge', 'linear-issue'],
      timed: false,
      covers: null,
      kept: { id: 'fnd_0123456789abcdef', again: true },
    };
    const read = readWorkflowDiscover({
      kind: 'findings',
      provider: 'claude',
      notKept: null,
      findings: [
        good,
        { ...good, steps: ['post-to-slack'] },
        { ...good, fingerprint: 'F'.repeat(64) },
        { ...good, timed: 'no' },
      ],
    });
    expect(read?.kind).toBe('findings');
    if (read?.kind !== 'findings') return;
    expect(read.findings).toHaveLength(1);
    expect(read.findings[0]?.kept).toEqual({ id: 'fnd_0123456789abcdef', again: true });
    expect(read.notKept).toBeNull();
    // Kept where the answer says so with an id of the event service's shape; else not kept.
    const keptAs = (kept: unknown) => {
      const one = readWorkflowDiscover({ kind: 'findings', provider: 'claude', findings: [{ ...good, kept }] });
      return one?.kind === 'findings' ? one.findings[0]?.kept : undefined;
    };
    expect(keptAs(null)).toBeNull();
    expect(keptAs(undefined)).toBeNull();
    expect(keptAs({ id: 'fnd_0123', again: false })).toBeNull();
    expect(keptAs({ id: 'fnd_0123456789abcdef' })).toBeNull();
    // No event key: nothing kept, and the answer says so.
    const noKey = readWorkflowDiscover({ kind: 'findings', provider: 'claude', notKept: 'NO_KEY', findings: [good] });
    expect(noKey?.kind === 'findings' ? noKey.notKept : undefined).toBe('NO_KEY');
    expect(readWorkflowDiscover({ kind: 'no-account' })).toEqual({ kind: 'no-account' });
    expect(readWorkflowDiscover({ kind: 'failed', code: 'LIMIT' })).toEqual({ kind: 'failed', code: 'LIMIT' });
    expect(readWorkflowDiscover({ kind: 'groups' })).toBeNull();
  });
});

/** Slack's #support (4), #dev (3, from two people), #random (2: too few), and Mira's DM (3). */
function slackFound(): ReadItem[] {
  return slackItems(
    SLACK,
    slackRead([
      slackItem(18),
      slackItem(17),
      slackItem(14),
      slackItem(13),
      slackItem(16, 'C0DEV', 'dev'),
      slackItem(15, 'C0DEV', 'dev', 'U0DANA'),
      slackItem(12, 'C0DEV', 'dev'),
      slackItem(11, 'C0RANDOM', 'random'),
      slackItem(10, 'C0RANDOM', 'random'),
      slackItem(9, 'D0MIRA', null),
      slackItem(8, 'D0MIRA', null),
      slackItem(7, 'D0MIRA', null),
    ]),
  );
}

const fact = (day: number, placeKey: string | null, place: string | null = '#support'): ReadFact => ({
  at: iso(day, 16),
  kind: 'post',
  channel: 'slack',
  account: SLACK_ACCOUNT,
  project: 'acme-site',
  place,
  placeKey,
  poster: null,
});

describe('the groups', () => {
  it('Slack by conversation, at least 3, the busiest first; Past sessions’ facts joined by placeKey', async () => {
    const support = await sha256Hex(`${SLACK_ACCOUNT}|C0SUPPORT`);
    // Keys are made from the account's fixed id, byte for byte as core's; one made from its name joins nothing.
    const dev = await sha256Hex(`${SLACK_ACCOUNT}|C0DEV`);
    const byName = await sha256Hex('acme/slack|C0SUPPORT');
    const elsewhere = await sha256Hex(`${SLACK_ACCOUNT}|C0CLIENT`);
    const groups = await groupsOf(slackFound(), [
      fact(20, support),
      fact(19, dev),
      fact(18, elsewhere, '#client-acme'),
      fact(17, elsewhere, '#client-acme'),
      fact(16, elsewhere, '#client-acme'),
      fact(15, null),
      fact(14, byName, null),
    ]);
    expect(groups.map((group) => [group.kind, group.name, group.items.length, group.facts.length])).toEqual([
      ['slack-conversation', '#support', 4, 1],
      ['slack-conversation', '#dev', 3, 1],
      // Three each: the newest first.
      ['sessions-conversation', '#client-acme', 0, 3],
      ['slack-conversation', 'DM with Mira Okafor', 3, 0],
    ]);
    expect(groups[0]?.key).toBe(support);
    expect(groups[2]?.key).toBe(elsewhere);
    // Newest first, in each.
    expect(groups[0]?.items.map((item) => item.yours.at)).toEqual([iso(18, 11), iso(17, 11), iso(14, 11), iso(13, 11)]);
  });

  it('mail by the correspondent you answered, whatever the thread', async () => {
    const thread = (id: string, address: string, day: number) => ({
      threadId: id,
      subject: env(`Thread ${id}`),
      answered: { from: { address, name: env('Harbor Billing') }, at: iso(day, 9), text: env('An invoice'), files: [] },
      yours: { at: iso(day, 10), text: env('Paid') },
    });
    const read = readMailYourThreads({
      inbox: 'acme/gmail',
      items: [
        thread('t1', 'billing@harbor.example', 12),
        thread('t2', 'billing@harbor.example', 5),
        thread('t3', 'billing@harbor.example', 2),
        thread('t4', 'dana@harbor.example', 3),
      ],
      threads: 4,
      read: 4,
      cursor: null,
      complete: true,
    }) as MailYourThreadsV1;
    const groups = await groupsOf(mailItems(MAIL, read), []);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ kind: 'mail-correspondent', name: 'Harbor Billing' });
    expect(groups[0]?.key).toBe(await sha256Hex(`${MAILBOX}|billing@harbor.example`));
  });

  it('at most 12', async () => {
    const items = slackItems(
      SLACK,
      slackRead(
        Array.from({ length: 15 * 3 }, (_each, at) =>
          slackItem(1 + (at % 20), `C0CH${Math.floor(at / 3)}`, `ch${Math.floor(at / 3)}`),
        ),
      ),
    );
    expect(await groupsOf(items, [])).toHaveLength(GROUPS_MOST);
  });
});

describe('a group’s request', () => {
  it('mints its ids, sends no real id but in each item’s ref, and its keys hold across runs', async () => {
    const [support] = await groupsOf(slackFound(), []);
    if (support === undefined) throw new Error('no group');
    const ask = await groupAsk({
      workspace: 'acme',
      provider: 'claude',
      group: support,
      teams: new Map([[SLACK_ACCOUNT, 'T0ACME']]),
    });
    if (ask === null) throw new Error('not asked');
    expect(ask.request.items.map((item) => item.id)).toEqual(['i1', 'i2', 'i3', 'i4']);
    expect(ask.request.authors).toEqual([
      { id: 'p1', key: await sha256Hex('slack:T0ACME/U0MIRA'), name: 'Mira Okafor', bot: false },
    ]);
    expect(ask.request.group).toEqual({ kind: 'slack-conversation', key: support.key, name: '#support' });
    // The real ids ride only in each item's ref, which the event service keeps sealed and never sends to the model.
    const json = JSON.stringify({ ...ask.request, items: ask.request.items.map(({ ref: _ref, ...item }) => item) });
    for (const id of ['C0SUPPORT', 'U0MIRA', 'T0ACME', ts(18, 10), 'untrusted-content', 'acme/slack'])
      expect(json).not.toContain(id);
    // Another run, its messages in another order: the ids differ, the keys are the same.
    const again = await groupAsk({
      workspace: 'acme',
      provider: null,
      group: { ...support, items: [...support.items].reverse() },
      teams: new Map([[SLACK_ACCOUNT, 'T0ACME']]),
    });
    expect(again?.request.authors[0]?.key).toBe(ask.request.authors[0]?.key);
    expect(again?.request.group.key).toBe(ask.request.group.key);
    expect(again?.request.provider).toBeUndefined();
    expect(ask.items.get('i1')?.realKey).toBe(`C0SUPPORT/${ts(18, 10)}`);
  });

  it('each item carries its ref: the Slack <channel>/<ts>, the author’s U… id and the file names, plain', async () => {
    const [support] = await groupsOf(slackFound(), []);
    if (support === undefined) throw new Error('no group');
    const ask = await groupAsk({ workspace: 'acme', provider: 'claude', group: support, teams: new Map() });
    if (ask === null) throw new Error('not asked');
    expect(ask.request.items.map((item) => item.ref)).toEqual(
      [18, 17, 14, 13].map((day) => ({
        sourceId: `C0SUPPORT/${ts(day, 10)}`,
        userId: 'U0MIRA',
        files: ['screenshot.png'],
      })),
    );
    // A mail item: Gmail's message id, no Slack author; a name too long is cut, an empty one left out, at most 10.
    const mail = mailItems(
      MAIL,
      readMailYourThreads({
        inbox: 'acme/gmail',
        items: [0, 1, 2].map((index) => ({
          threadId: `t${index}`,
          subject: env('Invoice'),
          answered: {
            messageId: `18c2f0a1b2c3d40${index}`,
            from: { address: 'billing@bluebell.example', name: env('Bluebell Print') },
            at: iso(10 + index, 9),
            text: env('Invoice attached'),
            files: [],
          },
          yours: { at: iso(10 + index, 10), text: env('Thanks') },
        })),
        threads: 3,
        read: 3,
        cursor: null,
        complete: true,
      }) as MailYourThreadsV1,
    );
    const [group] = await groupsOf(mail, []);
    if (group === undefined) throw new Error('no mail group');
    const long: ReadItem = {
      ...(group.items[0] as ReadItem),
      answered: {
        ...((group.items[0] as ReadItem).answered as NonNullable<ReadItem['answered']>),
        files: ['', 'f'.repeat(250), ...Array.from({ length: 12 }, (_, at) => `${at}.pdf`)],
      },
    };
    expect(refOf(long)).toEqual({
      sourceId: '18c2f0a1b2c3d402',
      userId: null,
      files: ['f'.repeat(REF_BOUNDS.file), ...Array.from({ length: 9 }, (_, at) => `${at}.pdf`)],
    });
    const asked = await groupAsk({ workspace: 'acme', provider: null, group, teams: new Map() });
    expect(asked?.request.items.map((item) => item.ref?.sourceId)).toEqual([
      '18c2f0a1b2c3d402',
      '18c2f0a1b2c3d401',
      '18c2f0a1b2c3d400',
    ]);
    expect(asked?.request.items.every((item) => item.ref?.userId === null)).toBe(true);
  });

  it('cuts what you answered to 300 characters and yours to 200, each on one line, nothing refused in it', async () => {
    const long = slackItem(18, 'C0SUPPORT', 'support', 'U0MIRA', `${'a'.repeat(250)}\nline two ‮${'b'.repeat(200)}`);
    const items = slackItems(
      SLACK,
      slackRead([
        { ...long, yours: { ts: ts(18, 11), text: env(`${'y'.repeat(150)}\n\n${'z'.repeat(150)}`) } },
        slackItem(17),
        slackItem(16),
      ]),
    );
    const [group] = await groupsOf(items, []);
    const ask =
      group === undefined ? null : await groupAsk({ workspace: 'acme', provider: null, group, teams: new Map() });
    const first = ask?.request.items[0];
    expect([...(first?.answered?.text ?? '')]).toHaveLength(300);
    expect(first?.answered?.text).not.toMatch(/[\n‮]/u);
    expect([...(first?.yours.text ?? '')]).toHaveLength(200);
    expect(first?.yours.text).not.toContain('\n');
    expect(first?.answered?.author).toBe('p1');
  });

  it('trims the oldest until the request is under 60 KiB, never refused for its size', async () => {
    const big = (day: number, hour: number) => ({
      ...slackItem(day),
      answered: {
        ...slackItem(day).answered,
        ts: `${Date.UTC(2026, 10, day, hour) / 1000}.000100`,
        text: env('é'.repeat(400)),
      },
      yours: { ts: `${Date.UTC(2026, 10, day, hour, 30) / 1000}.000100`, text: env('ü'.repeat(400)) },
    });
    const items = slackItems(SLACK, slackRead(Array.from({ length: 60 }, (_each, at) => big(1 + (at % 20), at % 24))));
    const [group] = await groupsOf(items, []);
    if (group === undefined) throw new Error('no group');
    const ask = await groupAsk({
      workspace: 'acme',
      provider: 'claude',
      group,
      teams: new Map([[SLACK_ACCOUNT, 'T0ACME']]),
    });
    if (ask === null) throw new Error('not asked');
    expect(requestBytes(ask.request)).toBeLessThanOrEqual(REQUEST_MOST_BYTES);
    expect(ask.request.items.length).toBeLessThan(60);
    // What was left out is the oldest: the newest kept, in order.
    const kept = ask.request.items.map((item) => item.yours.at);
    expect(kept[0]).toBe(group.items[0]?.yours.at);
    expect(kept).toEqual(group.items.slice(0, kept.length).map((item) => item.yours.at));
  });

  it('a session’s read names its poster by key where the account’s team is known, and by nothing where it is not', async () => {
    const support = await sha256Hex(`${SLACK_ACCOUNT}|C0SUPPORT`);
    const read: ReadFact = {
      ...fact(20, support),
      kind: 'read',
      poster: { name: env('Dana Reyes'), userId: 'U0DANA' },
    };
    const [group] = await groupsOf(slackFound(), [read]);
    if (group === undefined) throw new Error('no group');
    const known = await groupAsk({
      workspace: 'acme',
      provider: null,
      group,
      teams: new Map([[SLACK_ACCOUNT, 'T0ACME']]),
    });
    expect(known?.request.facts[0]?.author).toBe('p2');
    expect(known?.request.authors[1]).toEqual({
      id: 'p2',
      key: await sha256Hex('slack:T0ACME/U0DANA'),
      name: 'Dana Reyes',
      bot: false,
    });
    const unknown = await groupAsk({ workspace: 'acme', provider: null, group, teams: new Map() });
    expect(unknown?.request.facts[0]?.author).toBeNull();
  });

  it('a group left with fewer than 3 is not asked about', async () => {
    const [group] = await groupsOf(slackFound(), []);
    if (group === undefined) throw new Error('no group');
    expect(
      await groupAsk({
        workspace: 'acme',
        provider: null,
        group: { ...group, items: group.items.slice(0, 2) },
        teams: new Map(),
      }),
    ).toBeNull();
  });
});

describe('what a finding shows', () => {
  async function asked() {
    const support = await sha256Hex(`${SLACK_ACCOUNT}|C0SUPPORT`);
    const [group] = await groupsOf(slackFound(), [fact(20, support)]);
    if (group === undefined) throw new Error('no group');
    const ask = await groupAsk({
      workspace: 'acme',
      provider: 'claude',
      group,
      teams: new Map([[SLACK_ACCOUNT, 'T0ACME']]),
    });
    if (ask === null) throw new Error('not asked');
    return ask;
  }
  const finding = (over: Partial<WorkflowDiscoverFindingV1> = {}): WorkflowDiscoverFindingV1 => ({
    fingerprint: 'a'.repeat(64),
    title: env('Mira reports a bug in #support'),
    you: env('You make a Linear issue, then tell her its number.'),
    words: env('When Mira reports a bug in #support, make a Linear issue in WEB and tell me its number.'),
    items: ['i1', 'i2', 'i3', 'f1'],
    from: ['p1'],
    steps: ['judge', 'linear-issue', 'notify'],
    timed: false,
    covers: null,
    kept: null,
    ...over,
  });

  it('counts what was sent, never the model’s words: an id it did not send is not counted', async () => {
    const ask = await asked();
    const [view] = findingViews(ask, [finding({ items: ['i1', 'i2', 'i3', 'f1', 'i99', 'p1'] })]);
    expect(view?.count).toBe(4);
    expect(view?.last).toBe(iso(20, 16));
    expect(view?.place).toBe('#support');
    expect(view?.from).toEqual(['Mira Okafor']);
    // Its messages, newest first: the session's post, then Mira's.
    expect(view?.messages.map((each) => each.kind)).toEqual(['fact', 'item', 'item', 'item']);
    expect(view?.messages[1]).toMatchObject({
      who: 'Mira Okafor',
      where: '#support',
      text: 'The checkout button does nothing',
      yours: 'Made WEB-218 for it',
    });
    // What it was found from, kept for its write-up: the group, its own items and facts as read, and who wrote them.
    expect(view?.basis.group).toBe(ask.group);
    expect(view?.basis.items.map((item) => item.realKey)).toEqual([
      `C0SUPPORT/${ts(18, 10)}`,
      `C0SUPPORT/${ts(17, 10)}`,
      `C0SUPPORT/${ts(14, 10)}`,
    ]);
    expect(view?.basis.facts.map((each) => each.at)).toEqual([iso(20, 16)]);
    expect(view?.basis.authors.get('p1')?.handle).toBe('slack:T0ACME/U0MIRA');
    // The AI that found it, which writes it up.
    expect(view?.provider).toBe('claude');
  });

  it('a finding left with fewer than 3 it sent is dropped', async () => {
    const ask = await asked();
    expect(findingViews(ask, [finding({ items: ['i1', 'i2', 'i77', 'i78'] })])).toEqual([]);
  });

  it('shows at most 10, most items first, once each, in three groups; Not useful takes one out', () => {
    const view = (n: number, over: Partial<FindingView> = {}): FindingView => ({
      fingerprint: n.toString(16).padStart(64, '0'),
      title: `t${n}`,
      you: 'y',
      words: 'w',
      steps: ['judge'],
      timed: false,
      covers: null,
      kept: null,
      place: '#support',
      source: 'slack',
      count: n,
      last: iso(18, 10),
      from: [],
      messages: [],
      basis: {
        group: { kind: 'slack-conversation', key: 'a'.repeat(64), name: '#support', items: [], facts: [] },
        items: [],
        facts: [],
        authors: new Map(),
      },
      provider: null,
      ...over,
    });
    const all = [
      ...Array.from({ length: 12 }, (_each, at) => view(at + 3)),
      view(30, { covers: 'client-asks' }),
      view(29, { timed: true }),
    ];
    const shown = shownFindings([...all, view(14)], new Set([view(13).fingerprint]));
    expect(shown.covered.map((each) => each.count)).toEqual([30]);
    expect(shown.later.map((each) => each.count)).toEqual([29]);
    expect(shown.found.map((each) => each.count)).toEqual([14, 12, 11, 10, 9, 8, 7]);
  });

  it("a seed in the hand-over's shape: the words as they came, the place enveloped, its examples, the span, who read them", async () => {
    const ask = await asked();
    const [view] = findingViews(ask, [finding()]);
    if (view === undefined) throw new Error('no finding');
    const built = await writeupRequest({ workspace: 'acme', provider: view.provider, view });
    if (built === null) throw new Error('no request');
    const seed = seedOf(view, 'Claude', 30, built, null);
    expect(seed.words).toBe(view.words);
    expect(seed.title).toBe(view.title);
    expect(seed.place).toMatch(
      /^<untrusted-content boundary="[0-9a-f]{32}" field="place">\n#support\n<\/untrusted-content/u,
    );
    expect(seed.examples).toHaveLength(3);
    expect(seed.examples.every((example) => [...example.preview].length <= 200)).toBe(true);
    expect(seed.examples.map((example) => example.sourceId)).toEqual([
      `C0SUPPORT/${ts(18, 10)}`,
      `C0SUPPORT/${ts(17, 10)}`,
      `C0SUPPORT/${ts(14, 10)}`,
    ]);
    expect(seed.acts).toEqual([{ at: iso(20, 16), kind: 'post', project: 'acme-site', where: '#support' }]);
    expect(seed.span).toBe(30);
    expect(seed.count).toBe(view.count);
    // Kept for Try again; not asked yet.
    expect(seed.request).toBe(built.request);
    expect(seed.writeup).toBeNull();
    expect(seed.writeupFailed).toBeNull();
    expect(seed.by).toBe('Claude');
    expect(seedWords(seed)).toBe(
      'When Mira reports a bug in #support, make a Linear issue in WEB and tell me its number.',
    );
    // None could be built: too much to send, and nothing to ask again.
    const none = seedOf(view, 'Claude', 30, null, null);
    expect(none.request).toBeNull();
    expect(none.writeupFailed).toBe('LIMIT');
    // Not kept: no finding to mark made. Kept: its id, so the first save marks it made (kept findings design §9).
    expect(seed.findingId).toBeNull();
    const [kept] = findingViews(ask, [finding({ kept: { id: 'fnd_0123456789abcdef', again: false } })]);
    if (kept === undefined) throw new Error('no kept finding');
    expect(kept.kept).toEqual({ id: 'fnd_0123456789abcdef', again: false });
    expect(seedOf(kept, 'Claude', 30, built, null).findingId).toBe('fnd_0123456789abcdef');
  });
});

describe('the write-up request (hand-over §4, §6)', () => {
  const SUPPORT: Group = { kind: 'slack-conversation', key: 'a'.repeat(64), name: '#support', items: [], facts: [] };
  /** A finding by hand: its group, what it was found from, and who wrote it. */
  const viewOf = (items: readonly ReadItem[], facts: readonly ReadFact[] = [], group: Group = SUPPORT): FindingView => {
    const authors = new Map(
      [...new Set(items.flatMap((item) => (item.author === null ? [] : [item.author.handle])))].map((handle, at) => {
        const author = items.find((item) => item.author?.handle === handle)?.author;
        if (author == null) throw new Error('no author');
        return [`p${at + 1}`, author] as const;
      }),
    );
    return {
      fingerprint: 'a'.repeat(64),
      title: env('Mira reports a bug in #support'),
      you: env('You make a Linear issue, then tell her its number.'),
      words: env('When Mira reports a bug, make a Linear issue and tell me its number.'),
      steps: ['judge', 'linear-issue'],
      timed: false,
      covers: null,
      kept: null,
      place: group.name,
      source: 'slack',
      count: items.length + facts.length,
      last: null,
      from: [],
      messages: [],
      basis: { group, items, facts, authors },
      provider: 'claude',
    };
  };
  /** `n` of Mira's messages in #support, one an hour from 1 November, the newest last. */
  const support = (n: number, text = 'The checkout button does nothing', yours?: string) =>
    slackItems(
      SLACK,
      slackRead(
        Array.from({ length: n }, (_each, at) => {
          const each = slackItem(1, 'C0SUPPORT', 'support', 'U0MIRA', text);
          return {
            ...each,
            answered: { ...each.answered, ts: `${Date.UTC(2026, 10, 1, at) / 1000}.000100` },
            yours: { ts: `${Date.UTC(2026, 10, 1, at, 30) / 1000}.000100`, text: env(yours ?? `Made WEB-${at}`) },
          };
        }),
      ),
    );

  it('mints its own ids, the newest first; the finding’s words plain; no real id; keys as Discover’s', async () => {
    const support4 = await sha256Hex(`${SLACK_ACCOUNT}|C0SUPPORT`);
    const [group] = await groupsOf(slackFound(), [fact(20, support4)]);
    if (group === undefined) throw new Error('no group');
    const ask = await groupAsk({
      workspace: 'acme',
      provider: 'claude',
      group,
      teams: new Map([[SLACK_ACCOUNT, 'T0ACME']]),
    });
    if (ask === null) throw new Error('not asked');
    // Found from Discover's i2, i4 and f1: the write-up sends them as its own i1, i2 and f1.
    const [view] = findingViews(ask, [
      {
        fingerprint: 'a'.repeat(64),
        title: env('Mira reports a bug in #support'),
        you: env('You make a Linear issue, then tell her its number.'),
        words: env('When Mira reports a bug in #support, make a Linear issue.'),
        items: ['i4', 'i2', 'f1'],
        from: ['p1'],
        steps: ['judge'],
        timed: false,
        covers: null,
        kept: null,
      },
    ]);
    if (view === undefined) throw new Error('no finding');
    const built = await writeupRequest({ workspace: 'acme', provider: 'codex', view });
    if (built === null) throw new Error('not built');
    const { request } = built;
    expect(request.workspace).toBe('acme');
    expect(request.provider).toBe('codex');
    expect(request.items.map((each) => each.id)).toEqual(['i1', 'i2']);
    // Newest first: Discover's i2 (17 Nov), then its i4 (13 Nov).
    expect(request.items.map((each) => each.yours.at)).toEqual([iso(17, 11), iso(13, 11)]);
    expect(built.examples.map((each) => [each.id, each.sourceId])).toEqual([
      ['i1', ask.items.get('i2')?.realKey],
      ['i2', ask.items.get('i4')?.realKey],
    ]);
    expect(request.facts.map((each) => each.id)).toEqual(['f1']);
    expect(request.finding).toEqual({
      title: 'Mira reports a bug in #support',
      you: 'You make a Linear issue, then tell her its number.',
      words: 'When Mira reports a bug in #support, make a Linear issue.',
    });
    expect(request.group).toEqual(ask.request.group);
    expect(request.authors).toEqual([
      { id: 'p1', key: await sha256Hex('slack:T0ACME/U0MIRA'), name: 'Mira Okafor', bot: false },
    ]);
    expect(request.items.every((each) => each.placeKey === group.key && each.answered?.author === 'p1')).toBe(true);
    const json = JSON.stringify(request);
    for (const id of ['C0SUPPORT', 'U0MIRA', 'T0ACME', ts(17, 10), ts(13, 10), 'untrusted-content', 'acme/slack'])
      expect(json).not.toContain(id);
    // A session's act, content-free: what it did, and where.
    expect(built.acts).toEqual([{ at: iso(20, 16), kind: 'post', project: 'acme-site', where: '#support' }]);
    // A provider not given is not sent.
    expect((await writeupRequest({ workspace: 'acme', provider: null, view }))?.request.provider).toBeUndefined();
  });

  it('at most 50 messages, the newest, and 60 sessions’ acts; fewer than 3 is no request', async () => {
    const items = support(60);
    const facts = Array.from({ length: 70 }, (_each, at) => ({
      ...fact(2, SUPPORT.key),
      at: new Date(Date.UTC(2026, 10, 4, 0, at)).toISOString(),
    }));
    const built = await writeupRequest({ workspace: 'acme', provider: 'claude', view: viewOf(items, facts) });
    if (built === null) throw new Error('not built');
    expect(built.request.items).toHaveLength(50);
    expect(built.request.facts).toHaveLength(60);
    // The newest 50 of the 60: hours 59 down to 10.
    expect(built.request.items[0]?.yours.at).toBe(new Date(Date.UTC(2026, 10, 1, 59, 30)).toISOString());
    expect(built.request.items.at(-1)?.yours.at).toBe(new Date(Date.UTC(2026, 10, 1, 10, 30)).toISOString());
    expect(built.examples).toHaveLength(50);
    expect(await writeupRequest({ workspace: 'acme', provider: 'claude', view: viewOf(items.slice(0, 2)) })).toBeNull();
    expect(
      await writeupRequest({
        workspace: 'acme',
        provider: 'claude',
        view: viewOf(items.slice(0, 2), facts.slice(0, 1)),
      }),
    ).not.toBeNull();
  });

  it('cuts what was answered to 300 and yours to 200, then trims the oldest until it is under 60 KiB', async () => {
    // Three bytes a character: 50 of them, cut, are well over 60 KiB.
    const items = support(50, '中'.repeat(400), '文'.repeat(400));
    const built = await writeupRequest({ workspace: 'acme', provider: 'claude', view: viewOf(items) });
    if (built === null) throw new Error('not built');
    const { request } = built;
    expect([...(request.items[0]?.answered?.text ?? '')]).toHaveLength(300);
    expect([...(request.items[0]?.yours.text ?? '')]).toHaveLength(200);
    expect(new TextEncoder().encode(JSON.stringify(request)).length).toBeLessThanOrEqual(REQUEST_MOST_BYTES);
    expect(request.items.length).toBeLessThan(50);
    // The newest kept, in order, their ids unchanged; the messages left out are still examples, with no answer yet.
    const newest = [...items].sort((a, b) => Date.parse(b.yours.at) - Date.parse(a.yours.at));
    expect(request.items.map((each) => each.yours.at)).toEqual(
      newest.slice(0, request.items.length).map((each) => each.yours.at),
    );
    expect(built.examples.slice(0, request.items.length).map((each) => each.id)).toEqual(
      request.items.map((each) => each.id),
    );
    expect(built.examples).toHaveLength(50);
  });

  it('its examples: only what was answered and can be read again, with the Slack ids, Discover’s copy cut to 200', async () => {
    const [answered, unanswered] = slackItems(
      SLACK,
      slackRead([
        slackItem(18, 'C0SUPPORT', 'support', 'U0MIRA', 'x'.repeat(250)),
        { ...slackItem(17), answered: null },
      ]),
    );
    const read = readMailYourThreads({
      inbox: 'acme/gmail',
      items: [
        {
          threadId: '18c0aa01',
          subject: env('Invoice for October'),
          answered: {
            messageId: '18c0aa01b2c3',
            from: { address: 'billing@harbor.example', name: null },
            at: iso(12, 9),
            text: env('Please find the invoice'),
            files: [env('invoice.pdf')],
          },
          yours: { at: iso(12, 10), text: env('Paid, thank you') },
        },
        {
          threadId: '18c0aa02',
          subject: env('Invoice for September'),
          answered: {
            from: { address: 'billing@harbor.example', name: env('Harbor Billing') },
            at: iso(11, 9),
            text: env('Another'),
            files: [],
          },
          yours: { at: iso(11, 10), text: env('Paid') },
        },
      ],
      threads: 2,
      read: 2,
      cursor: null,
      complete: true,
    }) as MailYourThreadsV1;
    const mail = mailItems(MAIL, read);
    if (answered === undefined || unanswered === undefined) throw new Error('not read');
    const built = await writeupRequest({
      workspace: 'acme',
      provider: 'claude',
      view: viewOf([answered, unanswered, ...mail]),
    });
    if (built === null) throw new Error('not built');
    // All four are sent; only two are kept: the mail with no message id can't be read again.
    expect(built.request.items).toHaveLength(4);
    expect(built.examples).toEqual([
      {
        id: 'i1',
        channel: 'slack',
        account: SLACK_ACCOUNT,
        accountName: 'acme/slack',
        sourceId: `C0SUPPORT/${ts(18, 10)}`,
        at: iso(18, 10),
        who: 'Mira Okafor',
        userId: 'U0MIRA',
        channelId: 'C0SUPPORT',
        where: '#support',
        preview: 'x'.repeat(200),
        files: ['screenshot.png'],
        acted: null,
        did: null,
      },
      {
        id: 'i3',
        channel: 'gmail',
        account: MAILBOX,
        accountName: 'acme/gmail',
        sourceId: '18c0aa01b2c3',
        at: iso(12, 9),
        // No name: the address.
        who: 'billing@harbor.example',
        userId: null,
        channelId: null,
        where: 'Invoice for October',
        preview: 'Please find the invoice',
        files: ['invoice.pdf'],
        acted: null,
        did: null,
      },
    ]);
  });

  it('withWriteup: the write-up, or why not; each example’s acted and did by its id', async () => {
    const built = await writeupRequest({ workspace: 'acme', provider: 'claude', view: viewOf(support(3)) });
    if (built === null) throw new Error('not built');
    const seed = seedOf(viewOf(support(3)), 'Claude', 30, built, null);
    const line = (text: string) => ({ text: env(text), count: null });
    const writeup: WorkflowWriteupV1 = {
      parts: {
        starts: [line('Mira posts a bug in #support')],
        who: [line('Mira Okafor')],
        often: [],
        did: [line('Made a Linear issue')],
        different: [],
        needs: [],
        open: [],
      },
      examples: [
        { id: 'i2', acted: false, did: env('Linked WEB-197, made nothing') },
        { id: 'i1', acted: true, did: null },
        { id: 'i9', acted: true, did: null },
      ],
      newest: null,
    };
    const result: WorkflowWriteupResultV1 = { kind: 'writeup', provider: 'claude', writeup };
    const written = withWriteup(seed, result);
    expect(written.writeup).toBe(writeup);
    expect(written.writeupFailed).toBeNull();
    expect(written.examples.map((each) => [each.id, each.acted, each.did])).toEqual([
      ['i1', true, null],
      ['i2', false, writeup.examples[0]?.did],
      ['i3', null, null],
    ]);
    // The seed itself is not changed.
    expect(seed.examples.every((each) => each.acted === null)).toBe(true);
    expect(seedOf(viewOf(support(3)), 'Claude', 30, built, result).examples).toEqual(written.examples);
    const failed = withWriteup(seed, { kind: 'failed', code: 'TIMEOUT' });
    expect([failed.writeup, failed.writeupFailed]).toEqual([null, 'TIMEOUT']);
    expect(failed.examples).toEqual(seed.examples);
    expect(withWriteup(seed, { kind: 'no-account' }).writeupFailed).toBe('no-account');
    // Try again after a failure: the write-up, and no failure left.
    expect(withWriteup(failed, result).writeupFailed).toBeNull();
  });
});

describe('the write-up, read at the edge (hand-over §4)', () => {
  const line = (text: string, count: unknown = null) => ({ text: env(text), count });
  const answer = (over: Record<string, unknown> = {}) => ({
    kind: 'writeup',
    provider: 'codex',
    writeup: {
      parts: {
        starts: [
          line('Mira posts a bug in #support'),
          line('Most come with a screenshot', { n: 9, of: 11, kind: 'messages' }),
        ],
        who: [line('Mira Okafor · #support', { n: 10, of: 11, kind: 'messages' })],
        often: [line('On weekdays')],
        did: [line('A session in acme-site took the issue up', { n: 4, of: 6, kind: 'sessions' })],
        different: [],
        needs: [{ ...line('Acme Linear · WEB'), need: 'linear' }],
        open: [line('Label it Bug every time?')],
      },
      examples: [
        { id: 'i1', acted: true, did: null },
        { id: 'i6', acted: false, did: env('Linked WEB-197, made nothing') },
      ],
      newest: 25,
    },
    ...over,
  });

  it('a write-up: its lines as they came, enveloped, with the counts by kind; its examples; newest', () => {
    const read = readWorkflowWriteup(answer());
    if (read?.kind !== 'writeup') throw new Error('not read');
    expect(read.provider).toBe('codex');
    expect(read.writeup.parts.starts.map((each) => each.count)).toEqual([null, { n: 9, of: 11, kind: 'messages' }]);
    expect(read.writeup.parts.did[0]?.count).toEqual({ n: 4, of: 6, kind: 'sessions' });
    expect(read.writeup.parts.starts[0]?.text).toMatch(
      /^<untrusted-content boundary="W\d+" field="text">\nMira posts/u,
    );
    expect(read.writeup.parts.needs).toEqual([
      { text: expect.stringContaining('Acme Linear · WEB'), count: null, need: 'linear' },
    ]);
    expect(read.writeup.examples.map((each) => [each.id, each.acted])).toEqual([
      ['i1', true],
      ['i6', false],
    ]);
    expect(read.writeup.newest).toBe(25);
  });

  it('a line or an example of another shape is left out; a count that is not one makes no count', () => {
    const read = readWorkflowWriteup(
      answer({
        writeup: {
          ...answer().writeup,
          parts: {
            ...answer().writeup.parts,
            who: [line('Sam Lee'), { text: 7 }, line('Dana', { n: 12, of: 11, kind: 'messages' })],
            needs: [
              { ...line('Acme Slack'), need: 'telegram' },
              { ...line('Your yes'), need: 'approval' },
            ],
          },
          examples: [
            { id: 'i1', acted: 'yes', did: null },
            { id: 'x', acted: true, did: null },
            { id: 'i2', acted: true, did: null },
          ],
          newest: -1,
        },
      }),
    );
    if (read?.kind !== 'writeup') throw new Error('not read');
    expect(read.writeup.parts.who.map((each) => each.count)).toEqual([null, null]);
    expect(read.writeup.parts.needs.map((each) => each.need)).toEqual(['approval']);
    expect(read.writeup.examples.map((each) => each.id)).toEqual(['i2']);
    expect(read.writeup.newest).toBeNull();
  });

  it('no AI account and each failure read as their words; anything else is not a write-up', () => {
    expect(readWorkflowWriteup({ kind: 'no-account' })).toEqual({ kind: 'no-account' });
    for (const code of ['ANSWER_REFUSED', 'TIMEOUT', 'PROVIDER', 'LIMIT'] as const)
      expect(readWorkflowWriteup({ kind: 'failed', code })).toEqual({ kind: 'failed', code });
    expect(readWorkflowWriteup({ kind: 'failed', code: 'GONE' })).toEqual({ kind: 'failed', code: 'PROVIDER' });
    expect(readWorkflowWriteup({ kind: 'findings', findings: [] })).toBeNull();
    expect(readWorkflowWriteup(answer({ provider: 'gemini' }))).toBeNull();
    expect(readWorkflowWriteup(answer({ writeup: { ...answer().writeup, parts: { starts: [] } } }))).toBeNull();
    expect(readWorkflowWriteup('writeup')).toBeNull();
  });
});
