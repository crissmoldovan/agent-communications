/*
 * Discover people's model (design 2026-11-20-discover-people §5, §6; plan Track E "Rows"), pure: the four reads as finds,
 * the exact joins, kept-apart pairs, someone already in People, the order, what the agent is sent, its cards, and Add.
 * Every name, address and id is made up.
 */
import { describe, expect, it } from 'vitest';
import {
  addPlan,
  buildRows,
  cleanName,
  type DiscoverSource,
  type Find,
  findsOf,
  type KeptPerson,
  liveProposal,
  MATCH_MOST_BYTES,
  matchAsk,
  pairKey,
  pairsBetween,
  placeFitsHandle,
  proposalsOf,
  REASON_WORDS,
  readPeopleMatch,
  separatePairs,
  sourceCall,
  withProfile,
} from '../screens/search/discover-people-model.ts';

const MAIL: DiscoverSource = {
  id: 'mail:ibx_ACMEMAIL00000001',
  kind: 'mail',
  ask: 'acme/gmail',
  place: 'ibx_ACMEMAIL00000001',
  name: 'ana@acme.example',
  emails: null,
};
const SLACK: DiscoverSource = {
  id: 'slack:acc_ACMESLACK0000001',
  kind: 'slack',
  ask: 'acme/slack',
  place: 'acc_ACMESLACK0000001',
  name: 'Acme',
  emails: true,
};
const LINEAR: DiscoverSource = {
  id: 'linear:lnc_acmelinear000001',
  kind: 'linear',
  ask: 'lnc_acmelinear000001',
  place: 'lnc_acmelinear000001',
  name: 'Acme',
  emails: null,
};
const SESSIONS: DiscoverSource = {
  id: 'sessions',
  kind: 'sessions',
  ask: 'acme',
  place: null,
  name: 'Past sessions',
  emails: null,
};

const ORG = '0e1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b';
const DANA_LINEAR = '11111111-2222-4333-8444-555555555555';
const KOFI_LINEAR = '66666666-7777-4888-9999-aaaaaaaaaaaa';
const QUIET_LINEAR = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';

let boundary = 0;
const env = (text: string) => {
  boundary += 1;
  const b = `B${boundary}`;
  return `<untrusted-content boundary="${b}" field="from-name">\n${text}\n</untrusted-content boundary="${b}">`;
};

const mailRead = {
  inbox: 'acme/gmail',
  since: '30d',
  threads: 40,
  estimate: 120,
  cursor: null,
  people: [
    { address: 'dana.reyes@harbor.example', name: env('Dana Reyes'), messages: 9, lastAt: '2026-11-18T10:00:00.000Z' },
    { address: 'mira@lumen.example', name: env('Mira Okafor'), messages: 11, lastAt: '2026-11-17T10:00:00.000Z' },
    { address: 'jonas@harbor.example', name: env('Jonas Berg'), messages: 5, lastAt: '2026-11-16T10:00:00.000Z' },
    { address: 'noor@harbor.example', name: env('Noor Hale'), messages: 3, lastAt: '2026-11-15T10:00:00.000Z' },
    {
      address: 'dana.reyes@pinemail.example',
      name: env('Dana Reyes'),
      messages: 2,
      lastAt: '2026-11-14T10:00:00.000Z',
    },
  ],
  leftOut: { own: 1, lists: 2, odd: 0 },
};

const slackRead = (emails: boolean) => ({
  workspace: 'acme/slack',
  teamId: 'T0ACME',
  emails,
  conversations: 20,
  of: 31,
  cursor: null,
  people: [
    {
      userId: 'U0DANA',
      teamId: 'T0ACME',
      displayName: env('Dana'),
      realName: env('Dana Reyes'),
      email: emails ? 'dana.reyes@harbor.example' : null,
      conversations: 3,
      lastAt: null,
    },
    {
      userId: 'U0MIRA',
      teamId: 'T0ACME',
      displayName: env('Mira Okafor'),
      realName: null,
      email: emails ? 'mira@lumen.example' : null,
      conversations: 5,
      lastAt: null,
    },
  ],
  leftOut: { bots: 1, deleted: 0, strangers: 1, self: 1, bigChannels: 0, quiet: 2 },
});

const linearRead = {
  connection: 'lnc_acmelinear000001',
  organization: { id: ORG, name: env('Acme') },
  issuesRead: 40,
  cursor: 'eyJ2IjoxfQ',
  people: [
    {
      userId: DANA_LINEAR,
      name: env('Dana Reyes'),
      displayName: env('dana'),
      email: 'dana.reyes@harbor.example',
      member: true,
      issues: 2,
      lastAt: null,
    },
    {
      userId: KOFI_LINEAR,
      name: env('Kofi Mensah'),
      displayName: null,
      email: 'kofi.mensah@lumen.example',
      member: true,
      issues: 5,
      lastAt: null,
    },
    {
      userId: QUIET_LINEAR,
      name: env('Lea Fischer'),
      displayName: null,
      email: null,
      member: true,
      issues: 0,
      lastAt: null,
    },
  ],
  leftOut: { apps: 1, inactive: 0, self: 1 },
};

const sessionsRead = {
  since: '2026-10-21T00:00:00.000Z',
  until: '2026-11-20T00:00:00.000Z',
  recording: true,
  keptDays: 30,
  people: [
    {
      handle: 'email:kofi@pinemail.example',
      channel: 'gmail',
      name: env('Kofi M.'),
      address: env('kofi@pinemail.example'),
      messages: 2,
      sessions: 1,
      lastSeen: '2026-11-12T10:00:00.000Z',
      accounts: [{ id: 'ibx_ACMEMAIL00000001', messages: 2 }],
    },
  ],
  leftOut: { own: 0, noHandle: 0, otherWorkspace: 3 },
};

const finds = (source: DiscoverSource, data: unknown): Find[] => findsOf(source, data)?.finds ?? [];

const JONAS: KeptPerson = {
  id: 'p_0J0NAS00000000000000000000',
  label: 'Jonas Berg',
  name: null,
  handles: ['email:jonas@harbor.example'],
  keys: ['email:jonas@harbor.example'],
  aka: [],
  here: null,
};
const NOOR: KeptPerson = {
  id: 'p_0N00R000000000000000000000',
  label: null,
  name: env('Noor Hale'),
  handles: ['email:noor@harbor.example'],
  keys: ['email:noor@harbor.example'],
  aka: [],
  here: null,
};

describe('the reads as finds', () => {
  it('each source asks its own read, a batch at a time from its cursor', () => {
    expect(sourceCall(MAIL, '30d', null)).toEqual({ kind: 'mailPeople', inbox: 'acme/gmail', since: '30d' });
    expect(sourceCall(SLACK, '7d', 'eyJ2IjoxfQ')).toEqual({
      kind: 'slackConversationPeople',
      workspace: 'acme/slack',
      since: '7d',
      cursor: 'eyJ2IjoxfQ',
    });
    expect(sourceCall(LINEAR, '90d', null)).toEqual({
      kind: 'linearPeople',
      connection: 'lnc_acmelinear000001',
      since: '90d',
    });
    expect(sourceCall(SESSIONS, '30d', 'ignored')).toEqual({ kind: 'activityPeople', workspace: 'acme', since: '30d' });
  });

  it('handles are made only of what fits one: a Slack team and user, a Linear organisation and user', () => {
    const slack = finds(SLACK, slackRead(true));
    expect(slack.filter((each) => !each.derived).map((each) => each.handle)).toEqual([
      'slack:T0ACME/U0DANA',
      'slack:T0ACME/U0MIRA',
    ]);
    // Each address Slack gives is a find of its own, made from it, counted once.
    expect(slack.filter((each) => each.derived).map((each) => each.handle)).toEqual([
      'email:dana.reyes@harbor.example',
      'email:mira@lumen.example',
    ]);
    const linear = finds(LINEAR, linearRead);
    expect(linear.filter((each) => each.kind === 'linear').map((each) => each.handle)).toEqual([
      `linear:${ORG}/${DANA_LINEAR}`,
      `linear:${ORG}/${KOFI_LINEAR}`,
      `linear:${ORG}/${QUIET_LINEAR}`,
    ]);
    expect(findsOf(LINEAR, linearRead)?.read.cursor).toBe('eyJ2IjoxfQ');
    // A Slack user that isn't one, and an organisation that isn't a UUID, make nothing.
    expect(
      finds(SLACK, { ...slackRead(true), people: [{ ...slackRead(true).people[0], userId: 'not-a-user' }] }),
    ).toEqual([]);
    expect(findsOf(LINEAR, { ...linearRead, organization: { id: 'ACME', name: 'Acme' } })).toBeNull();
  });

  it('a Slack that gives no emails joins nobody by address', () => {
    expect(finds(SLACK, slackRead(false)).some((each) => each.derived)).toBe(false);
    // Even an address in the answer is left out when the workspace does not grant emails.
    const leaked = {
      ...slackRead(false),
      people: [{ ...slackRead(false).people[0], email: 'dana.reyes@harbor.example' }],
    };
    expect(finds(SLACK, leaked).some((each) => each.handle.startsWith('email:'))).toBe(false);
  });

  it('past sessions are seen in each account their lines name', () => {
    const [kofi] = finds(SESSIONS, sessionsRead);
    expect(kofi).toMatchObject({
      handle: 'email:kofi@pinemail.example',
      place: 'ibx_ACMEMAIL00000001',
      count: 2,
      sourceKind: 'sessions',
    });
  });
});

describe('rows (§5)', () => {
  const all = (emails = true) => [
    ...finds(MAIL, mailRead),
    ...finds(SLACK, slackRead(emails)),
    ...finds(LINEAR, linearRead),
    ...finds(SESSIONS, sessionsRead),
  ];

  it('joins exactly: the same handle, and an address Slack or Linear gives equal to one mail gave', () => {
    const rows = buildRows({ finds: all(), kept: [], apart: new Set(), joins: [] });
    const dana = rows.find((row) => row.handles.some((each) => each.handle === 'email:dana.reyes@harbor.example'));
    expect(dana?.handles.map((each) => each.handle)).toEqual([
      'email:dana.reyes@harbor.example',
      'slack:T0ACME/U0DANA',
      `linear:${ORG}/${DANA_LINEAR}`,
    ]);
    expect(dana?.seen).toEqual({ mail: 9, slack: 3, linear: 2, sessions: 0 });
    expect([...(dana?.joinedBy ?? [])].sort()).toEqual(['linear', 'slack']);
    // The full name names the row before the first name alone.
    expect(dana?.names[0]).toContain('Dana Reyes');
    // Names never join anyone: the other Dana Reyes, at another address, is a row of her own.
    const other = rows.find((row) => row.handles.some((each) => each.handle === 'email:dana.reyes@pinemail.example'));
    expect(other?.handles).toHaveLength(1);
    // A Linear user's address that no mail gave becomes one of its row's mail handles.
    const kofi = rows.find((row) => row.handles.some((each) => each.handle === `linear:${ORG}/${KOFI_LINEAR}`));
    expect(kofi?.handles.map((each) => each.handle)).toEqual([
      'email:kofi.mensah@lumen.example',
      `linear:${ORG}/${KOFI_LINEAR}`,
    ]);
  });

  it('without emails, Slack people stand apart from mail', () => {
    const rows = buildRows({ finds: all(false), kept: [], apart: new Set(), joins: [] });
    const slackDana = rows.find((row) => row.handles.some((each) => each.handle === 'slack:T0ACME/U0DANA'));
    expect(slackDana?.handles.map((each) => each.handle)).toEqual(['slack:T0ACME/U0DANA']);
  });

  it('a pair kept apart is never joined, by address or by the person', () => {
    const apart = new Set([pairKey('email:dana.reyes@harbor.example', 'slack:T0ACME/U0DANA')]);
    const rows = buildRows({
      finds: all(),
      kept: [],
      apart,
      joins: [['slack:T0ACME/U0DANA', 'email:dana.reyes@harbor.example']],
    });
    const slackDana = rows.find((row) => row.handles.some((each) => each.handle === 'slack:T0ACME/U0DANA'));
    expect(slackDana?.handles.some((each) => each.handle === 'email:dana.reyes@harbor.example')).toBe(false);
  });

  it('the person’s own joins hold, where nothing keeps them apart', () => {
    const rows = buildRows({
      finds: all(),
      kept: [],
      apart: new Set(),
      joins: [['email:dana.reyes@pinemail.example', 'email:dana.reyes@harbor.example']],
    });
    const dana = rows.find((row) => row.handles.some((each) => each.handle === 'email:dana.reyes@pinemail.example'));
    expect(dana?.handles).toHaveLength(4);
  });

  it('meets someone kept: adds what is new to them, and a row with nothing new drops', () => {
    const jonasOnLinear: Find = {
      handle: `linear:${ORG}/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee`,
      kind: 'linear',
      names: [env('Jonas Berg')],
      email: 'jonas@harbor.example',
      source: LINEAR.id,
      sourceKind: 'linear',
      place: 'lnc_acmelinear000001',
      count: 3,
      derived: false,
      quiet: false,
    };
    const rows = buildRows({
      finds: [
        ...all(),
        jonasOnLinear,
        { ...jonasOnLinear, handle: 'email:jonas@harbor.example', kind: 'mail', names: [], email: null, derived: true },
      ],
      kept: [JONAS, NOOR],
      apart: new Set(),
      joins: [],
    });
    const jonas = rows.find((row) => row.kept.some((each) => each.id === JONAS.id));
    expect(jonas?.adds).toBe(1);
    expect(jonas?.handles.find((each) => each.handle === 'email:jonas@harbor.example')?.known).toBe(true);
    // Noor has nothing new: no row.
    expect(rows.some((row) => row.kept.some((each) => each.id === NOOR.id))).toBe(false);
  });

  it('a Linear member on no issue makes no row alone', () => {
    const rows = buildRows({ finds: all(), kept: [], apart: new Set(), joins: [] });
    expect(rows.some((row) => row.handles.some((each) => each.handle.endsWith(QUIET_LINEAR)))).toBe(false);
  });

  it('most seen first', () => {
    const rows = buildRows({ finds: all(), kept: [], apart: new Set(), joins: [] });
    const totals = rows.map((row) => row.total);
    expect(totals).toEqual([...totals].sort((a, b) => b - a));
    expect(rows[0]?.handles[0]?.handle).toBe('email:mira@lumen.example');
  });
});

describe('the agent (§6)', () => {
  const rows = () =>
    buildRows({
      finds: [
        ...finds(MAIL, mailRead),
        ...finds(SLACK, slackRead(false)),
        ...finds(LINEAR, linearRead),
        ...finds(SESSIONS, sessionsRead),
      ],
      kept: [],
      apart: new Set(),
      joins: [],
    });

  it('is sent only rows that could be someone else, by names and handle words, never an id', () => {
    const asked = matchAsk({ workspace: 'acme', provider: 'claude', rows: rows(), kept: [], apart: new Set() });
    expect(asked).not.toBeNull();
    const text = JSON.stringify(asked?.request);
    expect(text).not.toMatch(/U0DANA|T0ACME|0e1f2a3b|11111111|lnc_|ibx_|acc_|untrusted-content/);
    expect(asked?.request.provider).toBe('claude');
    expect(asked?.request.workspace).toBe('acme');
    const names = asked?.request.rows.map((row) => row.names[0]);
    expect(names).toEqual(expect.arrayContaining(['Dana Reyes', 'Kofi Mensah', 'Kofi M.']));
    // Jonas shares no word with anyone: he isn't asked about.
    expect(names).not.toContain('Jonas Berg');
    for (const row of asked?.request.rows ?? []) {
      expect(row.id).toMatch(/^[rk][0-9]{1,4}$/);
      for (const handle of row.handles) expect(['mail', 'slack', 'linear']).toContain(handle.kind);
    }
  });

  it('sends the pairs kept apart among its rows, and asks nothing with fewer than two', () => {
    const list = rows();
    const harbor = 'email:dana.reyes@harbor.example';
    const pine = 'email:dana.reyes@pinemail.example';
    const asked = matchAsk({
      workspace: 'acme',
      provider: null,
      rows: list,
      kept: [],
      apart: new Set([pairKey(harbor, pine)]),
    });
    const idOf = (handle: string) =>
      [...(asked?.ids.entries() ?? [])].find(
        ([, ref]) =>
          'row' in ref && list.find((row) => row.key === ref.row)?.handles.some((each) => each.handle === handle),
      )?.[0];
    expect(asked?.request.apart).toContainEqual([idOf(harbor), idOf(pine)].sort());
    expect(asked?.request).not.toHaveProperty('provider');
    expect(
      matchAsk({ workspace: 'acme', provider: null, rows: list.slice(0, 1), kept: [], apart: new Set() }),
    ).toBeNull();
  });

  it('reads the answer as closed words, and makes each group a card that follows its rows', () => {
    expect(readPeopleMatch({ kind: 'no-account' })).toEqual({ kind: 'no-account' });
    expect(readPeopleMatch({ kind: 'failed', code: 'TIMEOUT' })).toEqual({ kind: 'failed', code: 'TIMEOUT' });
    expect(readPeopleMatch({ nonsense: true })).toBeNull();
    const list = rows();
    const asked = matchAsk({ workspace: 'acme', provider: 'claude', rows: list, kept: [], apart: new Set() });
    if (asked === null) throw new Error('nothing asked');
    const idOf = (name: string) => asked.request.rows.find((row) => row.names.includes(name))?.id as string;
    const answer = readPeopleMatch({
      kind: 'groups',
      provider: 'claude',
      groups: [
        { rows: [idOf('Kofi M.'), idOf('Kofi Mensah')], reason: 'initial', confidence: 0.8 },
        { rows: [idOf('Dana'), idOf('Dana Reyes')], reason: 'first-name-only', confidence: 0.9 },
        { rows: ['r999', idOf('Dana Reyes')], reason: 'unknown-reason', confidence: 0.9 },
      ],
    });
    if (answer?.kind !== 'groups') throw new Error('no groups');
    expect(answer.groups).toHaveLength(2);
    const cards = proposalsOf(answer.groups, asked, list);
    // Most sure first; the reason is the app's own words.
    expect(cards.map((card) => card.reason)).toEqual(['first-name-only', 'initial']);
    expect(REASON_WORDS['first-name-only']).toBe('Short name');
    const [first] = cards;
    if (first === undefined) throw new Error('no card');
    expect(liveProposal(first, list, [], new Set())).not.toBeNull();
    // Kept apart, it asks nothing.
    const live = liveProposal(first, list, [], new Set());
    if (live === null || !('row' in live.other)) throw new Error('no rows');
    const pairs = pairsBetween(
      live.row.handles.map((each) => each.handle),
      live.other.row.handles.map((each) => each.handle),
    );
    expect(liveProposal(first, list, [], new Set(pairs.map(([a, b]) => pairKey(a, b))))).toBeNull();
  });
});

describe('people kept, by their profiles (the security review of 2026-11-20)', () => {
  const profile = {
    identities: [
      {
        handle: 'email:jonas@harbor.example',
        key: 'email:jonas@harbor.example',
        provider: 'mail' as const,
        workspace: null,
        name: null,
        seenIn: [{ place: 'ibx_ACMEMAIL00000001', count: 4, lastAt: null }],
      },
      {
        handle: 'email:jonas@northwind.example',
        key: 'email:jonas@northwind.example',
        provider: 'mail' as const,
        workspace: null,
        name: null,
        seenIn: [{ place: 'ibx_NORTHWIND000001', count: 2, lastAt: null }],
      },
      {
        handle: 'slack:T0ACME/U0J0NAS',
        key: 'slack:T0ACME/U0J0NAS',
        provider: 'slack' as const,
        workspace: 'T0ACME',
        name: env('Jonas'),
        seenIn: [{ place: 'acc_ACMESLACK0000001', count: 1, lastAt: null }],
      },
    ],
    aka: [],
    apart: [],
    profiled: true,
  };
  const here = new Set(['ibx_ACMEMAIL00000001', 'acc_ACMESLACK0000001', 'lnc_acmelinear000001']);

  it('every key is matched, and only the handles seen in this workspace may be sent', () => {
    const jonas = withProfile(JONAS, profile, here);
    expect(jonas.keys).toEqual(['email:jonas@harbor.example', 'email:jonas@northwind.example', 'slack:T0ACME/U0J0NAS']);
    expect(jonas.here).toEqual([
      { kind: 'mail', words: 'jonas@harbor.example' },
      { kind: 'slack', words: 'Jonas' },
    ]);
  });

  it('Same person? is sent their label and Also known as, and only their handles seen here', () => {
    const jonas = withProfile({ ...JONAS, aka: ['Jonny'] }, profile, here);
    const rows = buildRows({
      finds: [
        {
          handle: 'email:jonas.berg@pinemail.example',
          kind: 'mail',
          names: [env('Jonas Berg')],
          email: null,
          source: MAIL.id,
          sourceKind: 'mail',
          place: 'ibx_ACMEMAIL00000001',
          count: 3,
          derived: false,
          quiet: false,
        },
      ],
      kept: [jonas],
      apart: new Set(),
      joins: [],
    });
    const asked = matchAsk({ workspace: 'acme', provider: 'claude', rows, kept: [jonas], apart: new Set() });
    const sent = asked?.request.rows.find((row) => row.id.startsWith('k'));
    expect(sent?.names).toEqual(['Jonas Berg', 'Jonny']);
    expect(sent?.handles).toEqual([
      { kind: 'mail', words: 'jonas@harbor.example' },
      { kind: 'slack', words: 'Jonas' },
    ]);
    expect(JSON.stringify(asked?.request)).not.toContain('northwind');
    // Before their profile is read, none of their handles is sent.
    const bare = matchAsk({ workspace: 'acme', provider: 'claude', rows, kept: [JONAS], apart: new Set() });
    expect(bare?.request.rows.find((row) => row.id.startsWith('k'))?.handles).toEqual([]);
  });

  it('a pair kept apart with a handle of theirs not found this run still keeps a row from joining them, and says so', () => {
    const jonas = withProfile(JONAS, profile, here);
    // Slack gives Jonas's address, but Slack's Jonas is kept apart from his Northwind address.
    const slack: Find = {
      handle: 'slack:T0ACME/U0OTHER',
      kind: 'slack',
      names: [env('Jonas')],
      email: 'jonas@harbor.example',
      source: SLACK.id,
      sourceKind: 'slack',
      place: 'acc_ACMESLACK0000001',
      count: 2,
      derived: false,
      quiet: false,
    };
    const finds = [
      slack,
      { ...slack, handle: 'email:jonas@harbor.example', kind: 'mail' as const, names: [], email: null, derived: true },
    ];
    const apart = new Set([pairKey('slack:T0ACME/U0OTHER', 'email:jonas@northwind.example')]);
    const rows = buildRows({ finds, kept: [jonas], apart, joins: [] });
    const other = rows.find((row) => row.handles.some((each) => each.handle === 'slack:T0ACME/U0OTHER'));
    expect(other?.kept).toEqual([]);
    expect(other?.keptApart).toBe(true);
    // Without the profile, only his plain handle is known, and the join is made.
    const joined = buildRows({ finds, kept: [JONAS], apart, joins: [] });
    expect(joined.find((row) => row.handles.some((each) => each.handle === 'slack:T0ACME/U0OTHER'))?.kept).toEqual([
      JONAS,
    ]);
  });
});

describe('Same person?, sized to fit (the security review of 2026-11-20)', () => {
  it('sends the most seen first, as many as fit well inside 64 KiB, and says how many of how many', () => {
    const many: Find[] = Array.from({ length: 400 }, (_, at) => ({
      handle: `email:dana.reyes${at}@many.example`,
      kind: 'mail',
      names: [env(`Dana Reyes ${'x'.repeat(100)} ${at}`)],
      email: null,
      source: MAIL.id,
      sourceKind: 'mail',
      place: 'ibx_ACMEMAIL00000001',
      count: 1000 - at,
      derived: false,
      quiet: false,
    }));
    const rows = buildRows({ finds: many, kept: [], apart: new Set(), joins: [] });
    const asked = matchAsk({ workspace: 'acme', provider: 'claude', rows, kept: [], apart: new Set() });
    if (asked === null) throw new Error('nothing asked');
    expect(new TextEncoder().encode(JSON.stringify(asked.request)).length).toBeLessThanOrEqual(MATCH_MOST_BYTES);
    expect(asked.asked).toBe(asked.request.rows.length);
    expect(asked.asked).toBeLessThan(asked.of);
    expect(asked.of).toBe(400);
    // The most seen first: the first sent is the one seen 1,000 times.
    expect(asked.request.rows[0]?.handles[0]?.words).toBe('dana.reyes0@many.example');
    for (const row of asked.request.rows) expect(row.id).toMatch(/^r[0-9]{1,4}$/);
  });
});

describe('Add (plan "Add")', () => {
  const rows = buildRows({
    finds: [...finds(MAIL, mailRead), ...finds(SLACK, slackRead(true)), ...finds(LINEAR, linearRead)],
    kept: [JONAS],
    apart: new Set(),
    joins: [],
  });
  const dana = rows.find((row) => row.handles.some((each) => each.handle === 'slack:T0ACME/U0DANA'));

  it('a new row is one search add: its name as the person’s own, its identities with places and counts', () => {
    if (dana === undefined) throw new Error('no Dana');
    const plan = addPlan(dana, '  Dana Reyes ');
    expect(plan.link).toEqual([]);
    expect(plan.adds).toHaveLength(1);
    const [add] = plan.adds;
    expect(add?.label).toBe('Dana Reyes');
    expect(add).not.toHaveProperty('to');
    expect(add?.identities).toEqual(
      expect.arrayContaining([
        { handle: 'email:dana.reyes@harbor.example', place: 'ibx_ACMEMAIL00000001', count: 9, name: 'Dana Reyes' },
        { handle: 'slack:T0ACME/U0DANA', place: 'acc_ACMESLACK0000001', count: 3, name: 'Dana' },
        { handle: `linear:${ORG}/${DANA_LINEAR}`, place: 'lnc_acmelinear000001', count: 2, name: 'Dana Reyes' },
      ]),
    );
    // The names go as text, never enveloped.
    expect(JSON.stringify(add)).not.toContain('untrusted-content');
  });

  it('a row that meets two people kept links them into the first, then adds what no one holds, and theirs seen here', () => {
    if (dana === undefined) throw new Error('no Dana');
    // Each of them holds one of the row's handles already: sent, core would refuse the add whole (HANDLE_TAKEN).
    const harbor: KeptPerson = { ...JONAS, keys: ['email:dana.reyes@harbor.example'] };
    const linear: KeptPerson = { ...JONAS, id: 'p_0KAT0000000000000000000000', keys: [`linear:${ORG}/${DANA_LINEAR}`] };
    const met = {
      ...dana,
      kept: [harbor, linear],
      handles: dana.handles.map((each) => ({ ...each, known: each.handle !== 'slack:T0ACME/U0DANA' })),
    };
    const plan = addPlan(met, null);
    expect(plan.link).toEqual([[harbor.id, linear.id]]);
    expect(plan.adds).toHaveLength(1);
    expect(plan.adds[0]?.to).toBe(harbor.id);
    expect(plan.adds[0]).not.toHaveProperty('label');
    // The handle no one kept holds first; then theirs, with each place they were seen here — sent only to the first,
    // once the link has made every one of them the first's, and never a handle anyone else holds.
    const sent = plan.adds.flatMap((add) => add.identities);
    expect(sent[0]?.handle).toBe('slack:T0ACME/U0DANA');
    const held = new Set(met.kept.flatMap((person) => person.keys));
    const known = sent.filter((each) => held.has(each.handle));
    expect(new Set(known.map((each) => each.handle))).toEqual(
      new Set(['email:dana.reyes@harbor.example', `linear:${ORG}/${DANA_LINEAR}`]),
    );
    for (const each of known)
      expect(dana.identities).toContainEqual(expect.objectContaining({ handle: each.handle, place: each.place }));
    for (const add of plan.adds) expect(add.to).toBe(harbor.id);
    expect(plan.dropped).toBe(0);
  });

  it('a row that meets one person kept sends theirs seen here to them, with nothing to link; a new row sends none', () => {
    if (dana === undefined) throw new Error('no Dana');
    const harbor: KeptPerson = { ...JONAS, keys: ['email:dana.reyes@harbor.example'] };
    const met = {
      ...dana,
      kept: [harbor],
      handles: dana.handles.map((each) => ({ ...each, known: each.handle === 'email:dana.reyes@harbor.example' })),
    };
    const plan = addPlan(met, null);
    expect(plan.link).toEqual([]);
    expect(plan.adds.flatMap((add) => add.identities).map((each) => each.handle)).toContain(
      'email:dana.reyes@harbor.example',
    );
    // No one kept: nothing is theirs, and nothing of anyone's is sent.
    const fresh = addPlan(dana, 'Dana Reyes');
    expect(fresh.adds[0]).not.toHaveProperty('to');
  });

  it('Separate is never between two handles one person kept holds', () => {
    if (dana === undefined) throw new Error('no Dana');
    const both: KeptPerson = {
      ...JONAS,
      keys: ['email:dana.reyes@harbor.example', `linear:${ORG}/${DANA_LINEAR}`],
    };
    const row = { ...dana, kept: [both] };
    expect(separatePairs(row, 'email:dana.reyes@harbor.example')).toEqual([
      ['email:dana.reyes@harbor.example', 'slack:T0ACME/U0DANA'],
    ]);
    expect(separatePairs(row, 'slack:T0ACME/U0DANA')).toHaveLength(2);
    // Two people's handles may be parted.
    const other: KeptPerson = { ...JONAS, id: 'p_0KAT0000000000000000000000', keys: [`linear:${ORG}/${DANA_LINEAR}`] };
    const split = { ...dana, kept: [{ ...both, keys: ['email:dana.reyes@harbor.example'] }, other] };
    expect(separatePairs(split, 'email:dana.reyes@harbor.example')).toHaveLength(2);
  });

  it('keeps each identity where core takes it: a Slack handle under a Slack account, a Linear one under a connection', () => {
    if (dana === undefined) throw new Error('no Dana');
    expect(placeFitsHandle('slack:T0ACME/U0DANA', 'acc_ACMESLACK0000001')).toBe(true);
    expect(placeFitsHandle('slack:T0ACME/U0DANA', 'ibx_ACMEMAIL00000001')).toBe(false);
    expect(placeFitsHandle(`linear:${ORG}/${DANA_LINEAR}`, 'acc_ACMESLACK0000001')).toBe(false);
    expect(placeFitsHandle('email:dana.reyes@harbor.example', 'lnc_acmelinear000001')).toBe(true);
    const misplaced = {
      ...dana,
      identities: [
        ...dana.identities,
        { handle: 'slack:T0ACME/U0DANA', place: 'ibx_ACMEMAIL00000001', count: 1 },
        { handle: `linear:${ORG}/${DANA_LINEAR}`, place: 'acc_ACMESLACK0000001', count: 1 },
      ],
    };
    const sent = addPlan(misplaced, 'Dana Reyes').adds.flatMap((add) => add.identities);
    expect(sent.filter((each) => !placeFitsHandle(each.handle, each.place))).toEqual([]);
    // What doesn't fit is counted by handle, never lost: the misplaced two have a place that fits too.
    expect(addPlan(misplaced, 'Dana Reyes').dropped).toBe(0);
    const none = addPlan(misplaced, 'Dana Reyes', () => false);
    expect(none.adds.flatMap((add) => add.identities)).toEqual([]);
    expect(none.dropped).toBe(3);
  });

  it('more than 20 identities go in batches, and a name that isn’t one is left out', () => {
    if (dana === undefined) throw new Error('no Dana');
    const many = {
      ...dana,
      identities: Array.from({ length: 23 }, (_, at) => ({
        handle: `email:someone${at}@many.example`,
        place: 'ibx_ACMEMAIL00000001',
        count: 1,
      })),
    };
    const plan = addPlan(many, '‮Dana');
    expect(plan.adds.map((add) => add.identities.length)).toEqual([20, 3]);
    expect(plan.adds[0]?.label).toBe('Dana');
    expect(cleanName('  ', 80)).toBeNull();
  });
});
