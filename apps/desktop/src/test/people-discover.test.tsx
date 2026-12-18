/*
 * Discover people, on People (design 2026-11-20-discover-people; board `people-discover.html`): the board's states from
 * mocked IPC — choose, reading, stopped, asking, results, Same person?, a row's menu, Join with…, a row opened, a source
 * that couldn't be read, no AI account, couldn't ask, adding, done and nobody new. Every answer is made up here; nothing
 * reads a mailbox, Slack, Linear, the record or a model.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Bridge, Call, CliResult, Installation } from '../ipc.ts';
import { EMAILS_COPY } from '../screens/accounts/SlackEmailsSheet.tsx';
import { DISCOVER_PEOPLE_COPY } from '../screens/search/DiscoverPeople.tsx';
import { PROFILE_COPY } from '../screens/search/ProfileParts.tsx';
import { TENANT_VIEW_KEY, type TenantViewV1 } from '../tenants.ts';
import { createFakeBridge, EVENT_SERVICE, EXAMPLE_INSTALLATION, type FakeBridge, failed, ok } from './fake-bridge.ts';
import searchQuery from './fixtures/search-query.json';
import statusOn from './fixtures/search-status.on.json';
import { renderApp } from './render.tsx';

const SLOW = { timeout: 60_000 };
const AT_037: Installation = { ...EXAMPLE_INSTALLATION, version: '0.37.0' };

const MAILBOX = 'ibx_ACMEMAIL00000001';
const SLACK_ACCOUNT = 'acc_ACMESLACK0000001';
const LINEAR_ID = 'lnc_acmelinear000001';
const ORG = '0e1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b';
const DANA_LINEAR = '11111111-2222-4333-8444-555555555555';
const KOFI_LINEAR = '66666666-7777-4888-9999-aaaaaaaaaaaa';
const JONAS_LINEAR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const JONAS = 'p_0J0NAS00000000000000000000';
const JONAS_B = 'p_0J0NASB0000000000000000000';
const IDS = /U0DANA|U0MIRA|T0ACME|0e1f2a3b|11111111-|66666666-|aaaaaaaa-|lnc_|ibx_|acc_|p_0/;

const TENANTS: TenantViewV1[] = [
  {
    word: 'acme',
    label: 'Acme Studio',
    implied: false,
    hasProfile: false,
    accounts: [
      { name: 'acme/gmail', id: MAILBOX, platform: 'gmail' },
      { name: 'acme/slack', id: SLACK_ACCOUNT, platform: 'slack' },
    ],
    jobs: { analyse: 'claude' },
  },
  {
    word: 'northwind',
    label: 'Northwind',
    implied: false,
    hasProfile: false,
    accounts: [{ name: 'northwind/gmail', id: 'ibx_NORTHWIND000001', platform: 'gmail' }],
    jobs: {},
  },
];

let boundary = 0;
/** A name as a read envelopes it: each with its own boundary. */
const env = (text: string) => {
  boundary += 1;
  return `<untrusted-content boundary="D${boundary}" field="from-name">\n${text}\n</untrusted-content boundary="D${boundary}">`;
};

const INBOXES = [
  { alias: 'acme/gmail', id: MAILBOX, email: 'ana@acme.example' },
  { alias: 'northwind/gmail', id: 'ibx_NORTHWIND000001', email: 'ops@northwind.example' },
];
const workspaces = (emails: boolean, organisation = false) => [
  {
    alias: 'acme/slack',
    accountId: SLACK_ACCOUNT,
    workspaceId: 'T0ACME',
    workspaceName: 'Acme',
    userId: 'U0ANA',
    mode: 'read',
    grantedScopes: [],
    emails,
    ...(organisation ? { organisation: 'acme' } : {}),
    createdAt: '2026-10-02T09:00:00.000Z',
  },
];

const MAIL_FIRST = {
  inbox: 'acme/gmail',
  since: '30d',
  threads: 50,
  estimate: 80,
  cursor: 'eyJtIjoxfQ',
  people: [
    { address: 'dana.reyes@harbor.example', name: env('Dana Reyes'), messages: 9, lastAt: '2026-11-18T10:00:00.000Z' },
    { address: 'mira@lumen.example', name: env('Mira Okafor'), messages: 11, lastAt: '2026-11-17T10:00:00.000Z' },
  ],
  leftOut: { own: 1, lists: 2, odd: 0 },
};
const MAIL_SECOND = {
  ...MAIL_FIRST,
  threads: 30,
  cursor: null,
  people: [
    { address: 'jonas@harbor.example', name: env('Jonas Berg'), messages: 5, lastAt: '2026-11-16T10:00:00.000Z' },
    {
      address: 'dana.reyes@pinemail.example',
      name: env('Dana Reyes'),
      messages: 2,
      lastAt: '2026-11-14T10:00:00.000Z',
    },
  ],
};
const slackRead = (emails: boolean) => ({
  workspace: 'acme/slack',
  teamId: 'T0ACME',
  emails,
  conversations: 20,
  of: 20,
  cursor: null,
  people: [
    {
      userId: 'U0DANA',
      teamId: 'T0ACME',
      displayName: env('Dana'),
      realName: null,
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
  leftOut: { bots: 1, deleted: 0, strangers: 1, self: 1, bigChannels: 0, quiet: 0 },
});
const LINEAR_READ = {
  connection: LINEAR_ID,
  organization: { id: ORG, name: env('Acme') },
  issuesRead: 40,
  cursor: null,
  people: [
    {
      userId: DANA_LINEAR,
      name: env('Dana Reyes'),
      displayName: null,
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
      userId: JONAS_LINEAR,
      name: env('Jonas Berg'),
      displayName: null,
      email: 'jonas@harbor.example',
      member: true,
      issues: 3,
      lastAt: null,
    },
  ],
  leftOut: { apps: 1, inactive: 0, self: 1 },
};
const SESSIONS_READ = {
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
      accounts: [{ id: MAILBOX, messages: 2 }],
    },
  ],
  leftOut: { own: 0, noHandle: 0, otherWorkspace: 3 },
};
const KEPT = {
  people: [
    {
      id: JONAS,
      linked: false,
      label: 'Jonas Berg',
      name: null,
      handles: [{ handle: 'email:jonas@harbor.example', name: null }],
      count: 4,
      lastAt: 1792928400000,
      accounts: [MAILBOX],
      places: [MAILBOX],
      aka: [],
      sourceIds: [],
    },
  ],
};

/** Someone else kept: Linear's Jonas, whom Slack's Jonas joins to Jonas Berg by his address. */
const KEPT_SECOND = {
  id: JONAS_B,
  linked: false,
  label: 'Jonas B.',
  name: null,
  handles: [{ handle: `linear:${ORG}/${JONAS_LINEAR}`, name: null }],
  count: 0,
  lastAt: null,
  accounts: [],
  places: [LINEAR_ID],
  aka: [],
  sourceIds: [],
};
const SLACK_JONAS = {
  userId: 'U0J0NAS',
  teamId: 'T0ACME',
  displayName: env('Jonas'),
  realName: null,
  email: 'jonas@harbor.example',
  conversations: 4,
  lastAt: null,
};

type Kind = Call['kind'];

/** A promise that settles when the test says. */
function held(): { promise: Promise<void>; release: () => void } {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** The agent's answer: Dana ≈ Dana Reyes, Kofi M. ≈ Kofi Mensah, found by the names it was sent. */
function matched(call: Call) {
  const rows = (call as Extract<Call, { kind: 'peopleMatch' }>).request.rows;
  const id = (name: string) => rows.find((row) => row.names.includes(name))?.id;
  return {
    kind: 'groups',
    provider: 'claude',
    groups: [
      { rows: [id('Dana'), id('Dana Reyes')], reason: 'first-name-only', confidence: 0.9 },
      { rows: [id('Kofi M.'), id('Kofi Mensah')], reason: 'initial', confidence: 0.8 },
    ].filter((group) => group.rows.every((each) => each !== undefined)),
  };
}

interface Options {
  emails?: boolean;
  organisation?: boolean;
  holds?: Partial<Record<Kind, Promise<void>>>;
  /** Holds the mailbox's second batch: Stop is pressed between its calls. */
  mailSecondHeld?: Promise<void>;
  answers?: Partial<Record<Kind, (call: Call) => CliResult | Promise<CliResult>>>;
  ai?: unknown;
  /** No one is found anywhere. */
  nobody?: boolean;
  /** The pairs `search apart --list` answers when Discover starts. */
  keptApart?: { a: string; b: string; why: 'not-them' | 'separated'; at: number }[];
  /** Linear's Jonas kept too, and Slack's Jonas giving Jonas Berg's address: one row meets them both. */
  secondJonas?: boolean;
  /** Jonas Berg holds Linear's Jonas too, and Slack's Jonas gives his address: one row, two of his, one new. */
  jonasHoldsLinear?: boolean;
  /** Pairs core keeps apart that its list did not give the app: `search link` still refuses across them. */
  coreApart?: [string, string][];
  /** Past sessions read a Slack user under a mailbox: core takes no Slack handle there. */
  misplacedSlack?: boolean;
  /** The app's own commands, over the fake's: the event service's supervisor, say. */
  handlers?: Partial<Bridge>;
}

function discoverBridge({
  emails = false,
  organisation = false,
  holds = {},
  mailSecondHeld,
  answers = {},
  ai,
  nobody = false,
  keptApart = [],
  secondJonas = false,
  jonasHoldsLinear = false,
  coreApart = [],
  misplacedSlack = false,
  handlers = {},
}: Options = {}): FakeBridge {
  let mailRead = 0;
  const empty = (data: Record<string, unknown>) => ({ ...data, people: [], cursor: null });
  // Core's store, as far as Add meets it: who holds each handle, and the pairs kept apart.
  const keptPeople = [
    jonasHoldsLinear
      ? {
          ...KEPT.people[0],
          handles: [...(KEPT.people[0]?.handles ?? []), { handle: `linear:${ORG}/${JONAS_LINEAR}`, name: null }],
        }
      : KEPT.people[0],
    ...(secondJonas ? [KEPT_SECOND] : []),
  ].filter((each) => each !== undefined) as (typeof KEPT.people)[number][];
  const holds_ = new Map<string, Set<string>>(
    keptPeople.map((person) => [person.id, new Set(person.handles.map((each) => each.handle))]),
  );
  const coreKeptApart = new Set([
    ...keptApart.map((pair) => [pair.a, pair.b].sort().join('\u0000')),
    ...coreApart.map((pair) => [...pair].sort().join('\u0000')),
  ]);
  const holderOf = (handle: string) => [...holds_.entries()].find(([, handles]) => handles.has(handle))?.[0] ?? null;
  // Where each handle was seen, as core records it: Jonas's address so far only in another workspace's mailbox.
  const seen = new Map<string, Map<string, number>>([
    ['email:jonas@harbor.example', new Map([['ibx_NORTHWIND000001', 4]])],
  ]);
  /** `search person`, as core answers it from this store: every handle the person holds, and where it was seen. */
  const profileOf = (id: string) => {
    const listed = keptPeople.find((each) => each.id === id) ?? { ...KEPT.people[0], id };
    const handles = [...(holds_.get(id) ?? new Set<string>())].sort();
    return {
      person: {
        ...listed,
        handles: handles.map((handle) => ({ handle, name: null })),
        identities: handles.map((handle) => ({
          handle,
          key: handle,
          provider: handle.startsWith('email:') ? 'mail' : handle.startsWith('slack:') ? 'slack' : 'linear',
          workspace: null,
          name: null,
          seenIn: [...(seen.get(handle) ?? new Map<string, number>()).entries()]
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([place, count]) => ({ place, count, lastAt: null })),
        })),
        aka: [],
        apart: [],
      },
      messages: [],
      more: false,
    };
  };
  const own = async (call: Call): Promise<CliResult | null> => {
    const given = answers[call.kind];
    if (given !== undefined) return given(call);
    const hold = holds[call.kind];
    if (hold !== undefined) await hold;
    switch (call.kind) {
      case 'mailPeople': {
        mailRead += 1;
        if (nobody) return ok(empty(MAIL_SECOND));
        if (call.cursor === undefined) return ok(MAIL_FIRST);
        // Held, the second batch leaves a third to read: Stop, pressed meanwhile, takes effect before it.
        if (call.cursor === 'eyJtIjoxfQ' && mailSecondHeld !== undefined) {
          await mailSecondHeld;
          return ok({ ...MAIL_SECOND, people: [], threads: 10, cursor: 'eyJtIjoyfQ' });
        }
        return ok(MAIL_SECOND);
      }
      case 'slackConversationPeople': {
        const read = slackRead(emails);
        return ok(
          nobody
            ? empty(read)
            : secondJonas || jonasHoldsLinear
              ? { ...read, people: [...read.people, SLACK_JONAS] }
              : read,
        );
      }
      case 'linearPeople':
        return ok(nobody ? empty(LINEAR_READ) : LINEAR_READ);
      case 'activityPeople': {
        const lone = {
          handle: 'slack:T0ACME/U0LONE',
          channel: 'slack',
          name: env('Lee Lone'),
          address: null,
          messages: 2,
          sessions: 1,
          lastSeen: '2026-11-12T10:00:00.000Z',
          accounts: [{ id: MAILBOX, messages: 2 }],
        };
        return ok(
          nobody
            ? empty(SESSIONS_READ)
            : misplacedSlack
              ? { ...SESSIONS_READ, people: [...SESSIONS_READ.people, lone] }
              : SESSIONS_READ,
        );
      }
      case 'peopleMatch':
        return ok(matched(call));
      case 'searchApart':
        return ok({ pairs: 'list' in call ? keptApart : [] });
      case 'searchAdd': {
        // As core: a handle someone else holds is refused whole (CONFLICT), and `added` names what was new.
        const request = (call as Extract<Call, { kind: 'searchAdd' }>).request;
        const first = request.identities[0]?.handle ?? '';
        const person = request.to ?? `p_0NEW${first.length.toString().padStart(22, '0')}`;
        const taken = request.identities.find((each) => {
          const holder = holderOf(each.handle);
          return holder !== null && holder !== person;
        });
        if (taken !== undefined) return failed('CONFLICT', 'that address or Slack user is someone else’s already');
        // A handle the person holds already is taken too: its place here is recorded, and it is `already`.
        const mine = holds_.get(person) ?? new Set<string>();
        const handles = [...new Set(request.identities.map((each) => each.handle))];
        const added = handles.filter((handle) => !mine.has(handle));
        const already = handles.filter((handle) => mine.has(handle));
        for (const handle of added) mine.add(handle);
        holds_.set(person, mine);
        for (const each of request.identities) {
          const places = seen.get(each.handle) ?? new Map<string, number>();
          places.set(each.place, Math.max(places.get(each.place) ?? 0, each.count));
          seen.set(each.handle, places);
        }
        return ok({ person, created: request.to === undefined, added, already });
      }
      case 'searchPerson':
        return ok(profileOf(call.personId));
      case 'searchLink': {
        // As core: two people kept apart are refused (KEPT_APART), unless forgetApart, which the app never sends here.
        const a = holds_.get(call.personId) ?? new Set<string>();
        const b = holds_.get(call.otherId) ?? new Set<string>();
        const apart = [...a].some((x) => [...b].some((y) => coreKeptApart.has([x, y].sort().join('\u0000'))));
        if (apart && call.forgetApart !== true) return failed('KEPT_APART', 'These two have 1 pair kept apart.');
        for (const handle of b) a.add(handle);
        holds_.set(call.personId, a);
        holds_.delete(call.otherId);
        return ok({ person: call.personId, joined: call.otherId, handles: [] });
      }
      default:
        return null;
    }
  };
  void mailRead;
  const fixtures = {
    version: '0.37.0',
    tenantsList: TENANTS,
    searchStatus: statusOn,
    searchQuery,
    searchPeople: { people: keptPeople },
    searchIndex: { ran: true, busy: false, taken: 0, embedded: 0, pending: 0, pruned: 0, model: null, stopped: false },
    approvalsFinished: [],
    eventsLinearList: {
      connections: [
        { id: LINEAR_ID, name: 'Acme', tenant: 'acme', organization: 'Acme', organizationId: ORG },
        {
          id: 'lnc_northlinear0001',
          name: 'Northwind',
          tenant: 'northwind',
          organization: 'Northwind',
          organizationId: null,
        },
      ],
    },
    eventsAiList: ai ?? {
      accounts: [
        { id: 'claude', kind: 'subscription', hasCredential: true, in: 'all' },
        { id: 'codex', kind: 'subscription', hasCredential: true, in: ['acme'] },
        { id: 'openrouter', kind: 'key', hasCredential: true, in: ['northwind'] },
      ],
    },
    accounts: (call: Call) =>
      (call as Extract<Call, { kind: 'accounts' }>).product === 'gmail'
        ? INBOXES
        : (call as Extract<Call, { kind: 'accounts' }>).product === 'slack'
          ? workspaces(emails, organisation)
          : [],
  };
  const base = createFakeBridge({ installation: async () => AT_037 }, fixtures);
  return createFakeBridge(
    { installation: async () => AT_037, cli: async (call: Call) => (await own(call)) ?? base.cli(call), ...handlers },
    fixtures,
  );
}

const cliCalls = (bridge: FakeBridge): Call[] =>
  bridge.calls.filter((call) => call.command === 'cli').map((call) => call.args as Call);
const callsOf = <K extends Kind>(bridge: FakeBridge, kind: K): Extract<Call, { kind: K }>[] =>
  cliCalls(bridge).filter((call): call is Extract<Call, { kind: K }> => call.kind === kind);

const pane = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('[data-slot="discover-people"]');
  if (found === null) throw new Error('Discover people is not open');
  return found;
};

/** People, with Discover people pressed: its Choose. */
async function openDiscover(bridge: FakeBridge): Promise<HTMLElement> {
  renderApp(bridge, { screen: 'people' });
  const button = await screen.findByRole('button', { name: DISCOVER_PEOPLE_COPY.open });
  // Nothing is read until the person presses it.
  expect(cliCalls(bridge).some((call) => call.kind === 'mailPeople' || call.kind === 'activityPeople')).toBe(false);
  fireEvent.click(button);
  const found = await waitFor(pane);
  await waitFor(() => expect(found.querySelectorAll('[data-source]').length).toBe(4));
  return found;
}

/** Discover pressed, and every source read: the results, with the agent answered. */
async function discovered(bridge: FakeBridge): Promise<HTMLElement> {
  const found = await openDiscover(bridge);
  fireEvent.click(within(found).getByRole('button', { name: DISCOVER_PEOPLE_COPY.discover }));
  await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'));
  await waitFor(() => expect(callsOf(bridge, 'peopleMatch')).toHaveLength(1));
  return pane();
}

const rowsOf = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('li[data-slot="found-row"]')];
const rowWith = (root: HTMLElement, text: string): HTMLElement => {
  const row = rowsOf(root).find((each) => each.textContent?.includes(text));
  if (row === undefined) throw new Error(`no row with ${text}`);
  return row;
};

beforeEach(() => {
  localStorage.setItem(TENANT_VIEW_KEY, 'acme');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('Discover people, on People', () => {
  it('is an icon at the end of People’s title row, pressed while open (the owner, 2026-11-20)', SLOW, async () => {
    const bridge = discoverBridge();
    renderApp(bridge, { screen: 'people' });
    const icon = await screen.findByRole('button', { name: DISCOVER_PEOPLE_COPY.open });
    expect(icon.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(icon);
    await waitFor(pane);
    expect(screen.getByRole('button', { name: DISCOVER_PEOPLE_COPY.open }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(pane()).getByRole('button', { name: DISCOVER_PEOPLE_COPY.close }));
    await waitFor(() => expect(document.querySelector('[data-slot="discover-people"]')).toBeNull());
  });

  it('an older core offers none', SLOW, async () => {
    const at036: Installation = { ...EXAMPLE_INSTALLATION, version: '0.36.0' };
    const bridge = createFakeBridge(
      { installation: async () => at036 },
      { version: '0.36.0', searchStatus: statusOn, searchPeople: KEPT },
    );
    renderApp(bridge, { screen: 'people' });
    await screen.findByRole('heading', { name: 'People' });
    expect(screen.queryByRole('button', { name: DISCOVER_PEOPLE_COPY.open })).toBeNull();
  });

  it(
    'choose (`#choose`): only this workspace’s sources, each ticked; From 30 days; Run on; Slack’s No emails',
    SLOW,
    async () => {
      const bridge = discoverBridge();
      const found = await openDiscover(bridge);
      const sources = [...found.querySelectorAll<HTMLElement>('[data-source]')];
      expect(sources.map((each) => each.getAttribute('data-source'))).toEqual([
        `mail:${MAILBOX}`,
        `slack:${SLACK_ACCOUNT}`,
        `linear:${LINEAR_ID}`,
        'sessions',
      ]);
      expect(found.textContent).toContain('ana@acme.example');
      // Another workspace's accounts are never offered here.
      expect(found.textContent).not.toMatch(/northwind|Northwind/);
      for (const source of sources)
        expect(within(source).getByRole('checkbox').getAttribute('aria-checked')).toBe('true');
      // Slack, not signed in again since the manifest asked for emails: No emails, with Sign in again….
      const slack = sources[1] as HTMLElement;
      expect(slack.textContent).toContain(DISCOVER_PEOPLE_COPY.noEmails);
      expect(within(slack).getByRole('button', { name: DISCOVER_PEOPLE_COPY.signInAgain })).toBeTruthy();
      expect(within(found).getByRole('combobox', { name: DISCOVER_PEOPLE_COPY.from }).textContent).toContain(
        DISCOVER_PEOPLE_COPY.lastDays(30),
      );
      // Run on (`#runon`): the AI accounts enabled here, the workspace's Analyse choice first.
      const runOn = within(found).getByRole('button', { name: DISCOVER_PEOPLE_COPY.runOn });
      expect(runOn.textContent).toContain('Claude · this Mac');
      fireEvent.click(runOn);
      const items = await screen.findAllByRole('menuitemcheckbox');
      expect(items.map((item) => item.textContent)).toEqual(['Claude · this Mac', 'Codex · this Mac']);
      fireEvent.click(items[1] as HTMLElement);
      await waitFor(() =>
        expect(within(found).getByRole('button', { name: DISCOVER_PEOPLE_COPY.runOn }).textContent).toContain('Codex'),
      );
      // What it is sent is behind an ⓘ, never on the page.
      expect(found.textContent).not.toContain(DISCOVER_PEOPLE_COPY.agentInfo[0]);
      fireEvent.click(within(found).getByRole('button', { name: DISCOVER_PEOPLE_COPY.whatSent }));
      expect(await screen.findByText(DISCOVER_PEOPLE_COPY.agentInfo[0])).toBeTruthy();
      // Nothing ticked: Discover is off.
      for (const source of sources) fireEvent.click(within(source).getByRole('checkbox'));
      expect(within(found).getByRole('button', { name: DISCOVER_PEOPLE_COPY.discover }).hasAttribute('disabled')).toBe(
        true,
      );
    },
  );

  it(
    'reading (`#reading`, `#stopped`): each source in batches with its own progress; Stop between calls; Go on',
    SLOW,
    async () => {
      const second = held();
      const bridge = discoverBridge({ mailSecondHeld: second.promise });
      const found = await openDiscover(bridge);
      fireEvent.click(within(found).getByRole('button', { name: DISCOVER_PEOPLE_COPY.discover }));
      const banner = await waitFor(() => {
        const shown = pane().querySelector<HTMLElement>('[data-slot="discover-banner"]');
        if (shown === null) throw new Error('no banner');
        return shown;
      });
      // The mailbox is on its second batch: its progress says how far, in threads of Gmail's estimate.
      await waitFor(() =>
        expect(banner.querySelector(`[data-source="mail:${MAILBOX}"]`)?.textContent).toContain('50 of 80 threads'),
      );
      await waitFor(() =>
        expect(banner.querySelector('[data-source="sessions"]')?.getAttribute('data-state')).toBe('done'),
      );
      expect(callsOf(bridge, 'mailPeople')).toEqual([
        { kind: 'mailPeople', inbox: 'acme/gmail', since: '30d' },
        { kind: 'mailPeople', inbox: 'acme/gmail', since: '30d', cursor: 'eyJtIjoxfQ' },
      ]);
      // Rows come in as each source finishes; skeletons hold the rest.
      expect(pane().querySelector('[data-slot="found-skeleton"]')).not.toBeNull();
      fireEvent.click(within(banner).getByRole('button', { name: DISCOVER_PEOPLE_COPY.stop }));
      second.release();
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'));
      // Stopped: the bar says how many sources were read, with Go on; the agent is asked on the rows so far.
      expect(pane().querySelector('[data-slot="discover-progress"]')?.textContent).toBe(
        DISCOVER_PEOPLE_COPY.sourcesRead(3, 4),
      );
      await waitFor(() => expect(callsOf(bridge, 'peopleMatch')).toHaveLength(1));
      fireEvent.click(within(pane()).getByRole('button', { name: DISCOVER_PEOPLE_COPY.goOn }));
      await waitFor(() => expect(pane().querySelector('[data-slot="discover-progress"]')).toBeNull());
      // Go on carried on from the cursor it stood at.
      expect(callsOf(bridge, 'mailPeople').at(-1)).toEqual({
        kind: 'mailPeople',
        inbox: 'acme/gmail',
        since: '30d',
        cursor: 'eyJtIjoyfQ',
      });
      await waitFor(() => expect(rowWith(pane(), 'dana.reyes@pinemail.example')).toBeTruthy());
    },
  );

  it(
    'results (`#results-no-email`): exact joins, names as a sender’s words, no id on screen, and Same person? cards',
    SLOW,
    async () => {
      const asked = held();
      const bridge = discoverBridge({ holds: { peopleMatch: asked.promise } });
      const found = await openDiscover(bridge);
      fireEvent.click(within(found).getByRole('button', { name: DISCOVER_PEOPLE_COPY.discover }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'));
      // Asking (`#asking`): once every source is read.
      expect((await within(pane()).findByRole('status')).textContent).toContain(DISCOVER_PEOPLE_COPY.asking('Claude'));
      asked.release();
      await waitFor(() => expect(pane().querySelectorAll('[data-slot="same-card"]').length).toBe(2));
      const root = pane();
      // Nothing is ticked at first.
      expect(
        within(root)
          .getByRole('button', { name: DISCOVER_PEOPLE_COPY.add(0) })
          .hasAttribute('disabled'),
      ).toBe(true);
      // Mail and Linear give the same address: one row, its details say why.
      const dana = rowWith(root, 'dana.reyes@harbor.example');
      expect(dana.querySelectorAll('[data-slot="handle-chip"]')).toHaveLength(2);
      fireEvent.click(within(dana).getByRole('button', { name: /9 messages · 2 Linear issues/ }));
      expect(dana.querySelector('[data-slot="row-details"]')?.textContent).toContain(
        DISCOVER_PEOPLE_COPY.joinedBy.linear,
      );
      // Slack gave no emails: its people stand apart, with the line that says so, and Sign in again… opens the sheet.
      const noEmails = root.querySelector<HTMLElement>('[data-slot="source-no-emails"]') as HTMLElement;
      expect(noEmails.textContent).toContain(DISCOVER_PEOPLE_COPY.noEmailsLine('Acme'));
      fireEvent.click(within(noEmails).getByRole('button', { name: DISCOVER_PEOPLE_COPY.signInAgain }));
      const sheet = await screen.findByRole('dialog');
      expect(sheet.textContent).toContain(EMAILS_COPY.title('Acme'));
      fireEvent.click(within(sheet).getByRole('button', { name: EMAILS_COPY.cancel }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // Someone kept: Adds 1 to Jonas Berg, the address he has dashed.
      const jonas = rowWith(root, 'Jonas Berg');
      expect(jonas.querySelector('[data-slot="row-adds"]')?.textContent).toBe('Adds 1 to Jonas Berg');
      expect(jonas.querySelector('[data-slot="handle-chip"][data-known]')?.textContent).toContain(
        'jonas@harbor.example',
      );
      // A name a provider gave is a sender's words, and holds only text; no Slack or Linear id is ever drawn.
      const words = root.querySelectorAll('[data-slot="sender-words"]');
      expect(words.length).toBeGreaterThan(0);
      for (const each of words) expect(each.querySelector('b, img, script, a')).toBeNull();
      expect(root.textContent).not.toMatch(IDS);
      expect(root.textContent).not.toContain('untrusted-content');
      // The agent was sent names and words, never an id.
      expect(JSON.stringify(callsOf(bridge, 'peopleMatch')[0]?.request)).not.toMatch(IDS);
      // The cards, most sure first, each reason in the app's words.
      const cards = [...root.querySelectorAll<HTMLElement>('[data-slot="same-card"]')];
      expect(cards.map((card) => card.querySelector('[data-slot="same-why"]')?.textContent)).toEqual([
        'Short name',
        'Initial',
      ]);
      expect(rowsOf(root).length).toBe(8);
    },
  );

  it(
    'Not them keeps the two apart at once, before anything else; Join them joins the rows (`#joined`)',
    SLOW,
    async () => {
      const bridge = discoverBridge();
      const root = await discovered(bridge);
      await waitFor(() => expect(root.querySelectorAll('[data-slot="same-card"]').length).toBe(2));
      const before = cliCalls(bridge).length;
      const [danaCard, kofiCard] = [...root.querySelectorAll<HTMLElement>('[data-slot="same-card"]')];
      fireEvent.click(within(kofiCard as HTMLElement).getByRole('button', { name: DISCOVER_PEOPLE_COPY.notThem }));
      await waitFor(() => expect(cliCalls(bridge).length).toBeGreaterThan(before));
      expect(cliCalls(bridge)[before]).toEqual({
        kind: 'searchApart',
        a: 'email:kofi.mensah@lumen.example',
        b: 'email:kofi@pinemail.example',
        why: 'not-them',
      });
      expect(callsOf(bridge, 'searchApart').filter((call) => 'why' in call)).toHaveLength(2);
      await waitFor(() => expect(root.querySelectorAll('[data-slot="same-card"]').length).toBe(1));
      const rowsBefore = rowsOf(root).length;
      fireEvent.click(within(danaCard as HTMLElement).getByRole('button', { name: DISCOVER_PEOPLE_COPY.joinThem }));
      await waitFor(() => expect(rowsOf(root).length).toBe(rowsBefore - 1));
      // Joined: one row holds the address, Slack's Dana and Linear's.
      expect(rowWith(root, 'dana.reyes@harbor.example').querySelectorAll('[data-slot="handle-chip"]')).toHaveLength(3);
      expect(root.querySelectorAll('[data-slot="same-card"]')).toHaveLength(0);
    },
  );

  it(
    'a row’s ⋯ (`#split`, `#join`): Separate keeps a handle apart at once; Join with… joins two rows',
    SLOW,
    async () => {
      const bridge = discoverBridge();
      const root = await discovered(bridge);
      const dana = rowWith(root, 'dana.reyes@harbor.example');
      fireEvent.click(within(dana).getByRole('button', { name: DISCOVER_PEOPLE_COPY.moreFor('Dana Reyes') }));
      // One Separate for each handle, each in words; the name a provider gave is a sender's words.
      const items = await screen.findAllByRole('menuitem');
      expect(items.map((each) => each.textContent)).toEqual([
        DISCOVER_PEOPLE_COPY.joinWith,
        'Separate dana.reyes@harbor.example',
        'Separate From outside: Dana Reyes',
      ]);
      const separate = items[2] as HTMLElement;
      const before = cliCalls(bridge).length;
      fireEvent.click(separate);
      await waitFor(() => expect(cliCalls(bridge).length).toBeGreaterThan(before));
      expect(cliCalls(bridge)[before]).toEqual({
        kind: 'searchApart',
        a: 'email:dana.reyes@harbor.example',
        b: `linear:${ORG}/${DANA_LINEAR}`,
        why: 'separated',
      });
      await waitFor(() =>
        expect(rowWith(root, 'dana.reyes@harbor.example').querySelectorAll('[data-slot="handle-chip"]')).toHaveLength(
          1,
        ),
      );
      // Join with… by hand: a searchable list of the other rows.
      const pine = rowWith(root, 'dana.reyes@pinemail.example');
      fireEvent.click(within(pine).getByRole('button', { name: DISCOVER_PEOPLE_COPY.moreFor('Dana Reyes') }));
      fireEvent.click(await screen.findByRole('menuitem', { name: DISCOVER_PEOPLE_COPY.joinWith }));
      const dialog = await screen.findByRole('dialog');
      fireEvent.change(within(dialog).getByRole('textbox', { name: 'Search people' }), { target: { value: 'harbor' } });
      const options = within(dialog).getAllByRole('option');
      expect(options).toHaveLength(2);
      fireEvent.click(options.find((each) => each.textContent?.includes('dana.reyes@harbor.example')) as HTMLElement);
      await waitFor(() =>
        expect(rowWith(root, 'dana.reyes@pinemail.example').textContent).toContain('dana.reyes@harbor.example'),
      );
      // Joining by hand writes nothing.
      expect(callsOf(bridge, 'searchAdd')).toEqual([]);
    },
  );

  it('Join with… across a pair kept apart asks first, then forgets the pair (§5.4)', SLOW, async () => {
    const harbor = 'email:dana.reyes@harbor.example';
    const pine = 'email:dana.reyes@pinemail.example';
    const forgetting = held();
    const bridge = discoverBridge({
      answers: {
        searchApart: async (call) => {
          if ('forget' in call) await forgetting.promise;
          // Shown as an answer shows an odd handle, enveloped; matched by the keys core stores.
          return ok({
            pairs:
              'list' in call
                ? [{ a: env(harbor), b: pine, aKey: harbor, bKey: pine, why: 'not-them', at: 1792928400000 }]
                : [],
          });
        },
      },
    });
    const root = await discovered(bridge);
    // Kept apart, the agent is never asked to put them together.
    const asked = callsOf(bridge, 'peopleMatch')[0]?.request;
    const idOf = (address: string) => asked?.rows.find((row) => row.handles.some((each) => each.words === address))?.id;
    expect(asked?.apart).toContainEqual([idOf('dana.reyes@harbor.example'), idOf('dana.reyes@pinemail.example')]);
    const pineRow = rowWith(root, 'dana.reyes@pinemail.example');
    fireEvent.click(within(pineRow).getByRole('button', { name: DISCOVER_PEOPLE_COPY.moreFor('Dana Reyes') }));
    fireEvent.click(await screen.findByRole('menuitem', { name: DISCOVER_PEOPLE_COPY.joinWith }));
    const picker = await screen.findByRole('dialog');
    fireEvent.click(
      within(picker)
        .getAllByRole('option')
        .find((each) => each.textContent?.includes('dana.reyes@harbor.example')) as HTMLElement,
    );
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm.textContent).toContain(DISCOVER_PEOPLE_COPY.joinApartBody);
    fireEvent.click(within(confirm).getByRole('button', { name: DISCOVER_PEOPLE_COPY.join }));
    // While it forgets, its button stays busy with its spinner, and Cancel is off.
    const busy = within(confirm).getByRole('button', { name: DISCOVER_PEOPLE_COPY.join });
    await waitFor(() => expect(busy.getAttribute('aria-busy')).toBe('true'));
    expect(busy.querySelector('[data-slot="button-spinner"]')).not.toBeNull();
    expect(within(confirm).getByRole('button', { name: 'Cancel' }).hasAttribute('disabled')).toBe(true);
    forgetting.release();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(callsOf(bridge, 'searchApart').filter((call) => 'forget' in call)).toEqual([
      { kind: 'searchApart', a: harbor, b: pine, forget: true },
    ]);
    await waitFor(() =>
      expect(rowWith(pane(), 'dana.reyes@pinemail.example').textContent).toContain('dana.reyes@harbor.example'),
    );
  });

  it('a row opened (`#row-profile`): its identities marked New, Add as its tick, and ‹ Found back', SLOW, async () => {
    const bridge = discoverBridge();
    const root = await discovered(bridge);
    fireEvent.click(
      within(rowWith(root, 'dana.reyes@harbor.example')).getByRole('button', {
        name: DISCOVER_PEOPLE_COPY.openRow('Dana Reyes'),
      }),
    );
    const profile = await waitFor(() => {
      const found = pane().querySelector<HTMLElement>('[data-slot="row-profile"]');
      if (found === null) throw new Error('no profile');
      return found;
    });
    const identities = [...profile.querySelectorAll<HTMLElement>('li[data-identity]')];
    expect(identities.map((each) => each.getAttribute('data-identity'))).toEqual(['mail', 'linear']);
    for (const each of identities) expect(each.querySelector('[data-slot="identity-new"]')?.textContent).toBe('New');
    expect(profile.textContent).toContain(PROFILE_COPY.aka);
    expect(profile.textContent).not.toMatch(IDS);
    fireEvent.click(within(profile).getByRole('checkbox', { name: DISCOVER_PEOPLE_COPY.addTick }));
    fireEvent.click(within(profile).getByRole('button', { name: 'Found' }));
    await waitFor(() => expect(pane().querySelector('[data-slot="row-profile"]')).toBeNull());
    expect(
      within(pane())
        .getByRole('button', { name: DISCOVER_PEOPLE_COPY.add(1) })
        .hasAttribute('disabled'),
    ).toBe(false);
  });

  it(
    'a source that couldn’t be read (`#source-failed`) shows its line with Try again; the others go on',
    SLOW,
    async () => {
      let tries = 0;
      const bridge = discoverBridge({
        answers: {
          linearPeople: () => {
            tries += 1;
            return tries === 1 ? failed('LINEAR_REFUSED', 'its key was refused') : ok(LINEAR_READ);
          },
        },
      });
      const root = await discovered(bridge);
      const line = root.querySelector<HTMLElement>('[data-slot="source-failed"]');
      expect(line?.textContent).toContain('Couldn’t read Acme Linear: its key was refused');
      // The others' rows are there.
      expect(rowWith(root, 'mira@lumen.example')).toBeTruthy();
      fireEvent.click(within(line as HTMLElement).getByRole('button', { name: DISCOVER_PEOPLE_COPY.tryAgain }));
      await waitFor(() => expect(pane().querySelector('[data-slot="source-failed"]')).toBeNull());
      await waitFor(() => expect(rowWith(pane(), 'kofi.mensah@lumen.example')).toBeTruthy());
    },
  );

  it(
    'no AI account (`#no-agent`), and couldn’t ask (`#agent-failed`) with Try again; rows and Add work as before',
    SLOW,
    async () => {
      const none = discoverBridge({ ai: { accounts: [] } });
      const root = await openDiscover(none);
      expect(root.querySelector('[data-slot="no-agent"]')?.textContent).toContain(DISCOVER_PEOPLE_COPY.noAgent);
      fireEvent.click(within(root).getByRole('button', { name: DISCOVER_PEOPLE_COPY.discover }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'));
      await waitFor(() =>
        expect(pane().querySelector('[data-slot="same-person"] [data-slot="no-agent"]')).not.toBeNull(),
      );
      expect(callsOf(none, 'peopleMatch')).toEqual([]);
      expect(rowsOf(pane()).length).toBe(8);
      cleanup();

      let asks = 0;
      const failing = discoverBridge({
        answers: {
          peopleMatch: (call) => {
            asks += 1;
            return ok(asks === 1 ? { kind: 'failed', code: 'TIMEOUT' } : matched(call));
          },
        },
      });
      const again = await openDiscover(failing);
      fireEvent.click(within(again).getByRole('button', { name: DISCOVER_PEOPLE_COPY.discover }));
      const failure = await waitFor(() => {
        const found = pane().querySelector<HTMLElement>('[data-slot="agent-failed"]');
        if (found === null) throw new Error('not failed');
        return found;
      });
      expect(failure.textContent).toContain(DISCOVER_PEOPLE_COPY.couldntAsk('Claude'));
      fireEvent.click(within(failure).getByRole('button', { name: DISCOVER_PEOPLE_COPY.tryAgain }));
      await waitFor(() => expect(pane().querySelectorAll('[data-slot="same-card"]').length).toBe(2));
    },
  );

  it(
    'the event service off mid-task is no dead end: one Start the event service, busy until it runs; then each Try again goes on from what was read',
    SLOW,
    async () => {
      // What the event service reads fails while it is off, as the runner reports it; mail and Slack don't need it.
      let down = false;
      const off = () => failed('EVENTS_NOT_RUNNING', 'the local event service is not running');
      const starting = held();
      const bridge = discoverBridge({
        answers: {
          linearPeople: () => (down ? off() : ok(LINEAR_READ)),
          activityPeople: () => (down ? off() : ok(SESSIONS_READ)),
          peopleMatch: (call) => (down ? off() : ok(matched(call))),
        },
        handlers: {
          eventServiceState: async () => (down ? EVENT_SERVICE.stopped : EVENT_SERVICE.running),
          async setEventService(on) {
            await starting.promise;
            down = !on;
            return on ? EVENT_SERVICE.running : EVENT_SERVICE.stopped;
          },
        },
      });
      const root = await openDiscover(bridge);
      // It stops while the pane is open.
      down = true;
      await act(async () => bridge.emit('event-service:changed', EVENT_SERVICE.stopped));
      fireEvent.click(within(root).getByRole('button', { name: DISCOVER_PEOPLE_COPY.discover }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'));
      await waitFor(() => expect(pane().querySelector('[data-slot="agent-failed"]')).not.toBeNull());
      const live = pane();
      // One action for all of it, however many parts needed the service.
      const lines = live.querySelectorAll<HTMLElement>('[data-slot="service-off"]');
      expect(lines).toHaveLength(1);
      expect(lines[0]?.textContent).toContain(DISCOVER_PEOPLE_COPY.serviceOff);
      const failedLines = [...live.querySelectorAll<HTMLElement>('[data-slot="source-failed"]')];
      expect(failedLines.map((line) => line.getAttribute('data-down'))).toEqual(['true', 'true']);
      // The CLI's own words are never shown.
      expect(live.textContent).not.toContain('the local event service is not running');
      expect(live.querySelector('[data-slot="agent-failed"]')?.getAttribute('data-down')).toBe('true');
      expect(live.querySelector('[data-slot="no-agent"]')).toBeNull();
      // What mail and Slack found is there.
      expect(rowWith(live, 'mira@lumen.example')).toBeTruthy();
      const mailReads = callsOf(bridge, 'mailPeople').length;

      // Start the event service: the switch's own start, busy with its spinner — never off — until it runs.
      const start = within(lines[0] as HTMLElement).getByRole('button', { name: DISCOVER_PEOPLE_COPY.startService });
      fireEvent.click(start);
      await waitFor(() => expect(start.getAttribute('aria-busy')).toBe('true'));
      expect(start.hasAttribute('disabled')).toBe(false);
      expect(bridge.calls.filter((call) => call.command === 'setEventService')).toEqual([
        { command: 'setEventService', args: true },
      ]);
      starting.release();
      await waitFor(() => expect(pane().querySelector('[data-slot="service-off"]')).toBeNull());

      // Running: each Try again goes on, and nothing read before is read again. Same person? first…
      const ask = pane().querySelector<HTMLElement>('[data-slot="agent-failed"]');
      fireEvent.click(within(ask as HTMLElement).getByRole('button', { name: DISCOVER_PEOPLE_COPY.tryAgain }));
      await waitFor(() => expect(pane().querySelectorAll('[data-slot="same-card"]').length).toBeGreaterThan(0));
      // …then Linear, whose people join the rows already found.
      const linear = pane().querySelector<HTMLElement>(
        `[data-slot="source-failed"][data-source="linear:${LINEAR_ID}"]`,
      );
      fireEvent.click(within(linear as HTMLElement).getByRole('button', { name: DISCOVER_PEOPLE_COPY.tryAgain }));
      await waitFor(() => expect(rowWith(pane(), 'kofi.mensah@lumen.example')).toBeTruthy());
      expect(rowWith(pane(), 'mira@lumen.example')).toBeTruthy();
      expect(callsOf(bridge, 'mailPeople')).toHaveLength(mailReads);
      expect(callsOf(bridge, 'slackConversationPeople')).toHaveLength(1);
    },
  );

  it(
    'no AI account only because the event service is off: Same person? says so with Start the event service, before Discover and after; once it runs, Try again asks',
    SLOW,
    async () => {
      let down = true;
      const off = () => failed('EVENTS_NOT_RUNNING', 'the local event service is not running');
      const bridge = discoverBridge({
        answers: {
          // The AI accounts are read through the event service.
          eventsAiList: () =>
            down ? off() : ok({ accounts: [{ id: 'claude', kind: 'subscription', hasCredential: true, in: 'all' }] }),
          linearPeople: () => (down ? off() : ok(LINEAR_READ)),
          activityPeople: () => (down ? off() : ok(SESSIONS_READ)),
        },
        handlers: {
          eventServiceState: async () => (down ? EVENT_SERVICE.stopped : EVENT_SERVICE.running),
          async setEventService(on) {
            down = !on;
            return on ? EVENT_SERVICE.running : EVENT_SERVICE.stopped;
          },
        },
      });
      const root = await openDiscover(bridge);
      const same = within(root).getByRole('region', { name: DISCOVER_PEOPLE_COPY.samePerson });
      await waitFor(() => expect(same.querySelector('[data-slot="service-off"]')).not.toBeNull());
      // Not "No AI account", and not Set up…: that isn't what is wrong.
      expect(same.querySelector('[data-slot="no-agent"]')).toBeNull();
      expect(within(same).queryByRole('button', { name: DISCOVER_PEOPLE_COPY.setUp })).toBeNull();

      // Discover anyway: what mail and Slack found shows; Same person? couldn't ask, and the one action is offered once.
      fireEvent.click(within(root).getByRole('button', { name: DISCOVER_PEOPLE_COPY.discover }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'));
      const failure = await waitFor(() => {
        const found = pane().querySelector<HTMLElement>('[data-slot="agent-failed"][data-down="true"]');
        if (found === null) throw new Error('not yet');
        return found;
      });
      expect(failure.textContent).toContain(DISCOVER_PEOPLE_COPY.couldntAskAny);
      expect(pane().querySelector('[data-slot="no-agent"]')).toBeNull();
      expect(callsOf(bridge, 'peopleMatch')).toEqual([]);
      const lines = pane().querySelectorAll<HTMLElement>('[data-slot="service-off"]');
      expect(lines).toHaveLength(1);
      expect(rowWith(pane(), 'mira@lumen.example')).toBeTruthy();
      fireEvent.click(within(lines[0] as HTMLElement).getByRole('button', { name: DISCOVER_PEOPLE_COPY.startService }));
      await waitFor(() => expect(pane().querySelector('[data-slot="service-off"]')).toBeNull());

      // Running: Try again reads the AI accounts it couldn't, and asks.
      fireEvent.click(
        within(pane().querySelector('[data-slot="agent-failed"]') as HTMLElement).getByRole('button', {
          name: DISCOVER_PEOPLE_COPY.tryAgain,
        }),
      );
      await waitFor(() => expect(callsOf(bridge, 'peopleMatch')).toHaveLength(1));
      await waitFor(() => expect(pane().querySelectorAll('[data-slot="same-card"]').length).toBeGreaterThan(0));
    },
  );

  it(
    'adding (`#adding`): Add stays busy with its spinner and everything is off until the last row; then Done (`#done`)',
    SLOW,
    async () => {
      const first = held();
      let adds = 0;
      const bridge = discoverBridge({
        answers: {
          searchAdd: async (call) => {
            adds += 1;
            if (adds === 1) await first.promise;
            const request = (call as Extract<Call, { kind: 'searchAdd' }>).request;
            if (request.identities.some((each) => each.handle === 'email:mira@lumen.example'))
              return failed('CONFLICT', 'that address is someone else’s already');
            return ok({
              person: request.to ?? 'p_0DANA000000000000000000000',
              created: request.to === undefined,
              added: request.identities.map((each) => each.handle),
              already: [],
            });
          },
        },
      });
      const root = await discovered(bridge);
      for (const text of ['dana.reyes@harbor.example', 'Jonas Berg', 'mira@lumen.example']) {
        fireEvent.click(within(rowWith(root, text)).getByRole('checkbox'));
      }
      fireEvent.change(within(rowWith(root, 'dana.reyes@harbor.example')).getByRole('textbox'), {
        target: { value: 'Dana R.' },
      });
      fireEvent.click(within(root).getByRole('button', { name: DISCOVER_PEOPLE_COPY.add(3) }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('adding'));
      const busy = within(pane()).getByRole('button', { name: DISCOVER_PEOPLE_COPY.add(3) });
      expect(busy.getAttribute('aria-busy')).toBe('true');
      expect(busy.querySelector('[data-slot="button-spinner"]')).not.toBeNull();
      // Pressed again while it works, it does nothing.
      fireEvent.click(busy);
      // Every other control is off: ticks, names, menus, opens, Select all; the cards are put away; only the ticked rows show.
      const live = pane();
      expect(rowsOf(live)).toHaveLength(3);
      for (const control of live.querySelectorAll<HTMLElement>(
        '[role="checkbox"], input[type="text"], input:not([type]), [data-slot="row-menu"], [data-slot="row-open"]',
      ))
        expect(
          control.hasAttribute('disabled') ||
            control.getAttribute('aria-disabled') === 'true' ||
            control.hasAttribute('data-disabled'),
        ).toBe(true);
      expect(live.querySelector('[data-slot="same-person"]')).toBeNull();
      expect(live.textContent).toContain(DISCOVER_PEOPLE_COPY.adding);
      first.release();
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('done'));
      // What each row sent: a new person named as the person typed it, with every identity, its place and count; a row
      // that meets someone kept adds to them.
      const sent = callsOf(bridge, 'searchAdd').map((call) => call.request);
      // Each names the workspace in view, which core holds every place to.
      expect(callsOf(bridge, 'searchAdd').map((call) => call.workspace)).toEqual(sent.map(() => 'acme'));
      expect(sent[0]).toMatchObject({ label: 'Dana R.' });
      expect(sent[0]?.identities).toEqual(
        expect.arrayContaining([
          { handle: 'email:dana.reyes@harbor.example', place: MAILBOX, count: 9, name: 'Dana Reyes' },
          { handle: `linear:${ORG}/${DANA_LINEAR}`, place: LINEAR_ID, count: 2, name: 'Dana Reyes' },
        ]),
      );
      expect(sent.find((request) => request.to === JONAS)?.identities.map((each) => each.handle)).toEqual(
        expect.arrayContaining([`linear:${ORG}/${JONAS_LINEAR}`]),
      );
      const done = pane().querySelector<HTMLElement>('[data-slot="discover-done"]') as HTMLElement;
      expect(within(done).getByRole('status').textContent).toBe(DISCOVER_PEOPLE_COPY.addedN(2));
      const outcomes = [...done.querySelectorAll<HTMLElement>('[data-slot="discover-outcome"]')];
      // In the rows' order, most seen first: Dana, Mira, Jonas.
      expect(outcomes.map((each) => each.getAttribute('data-outcome'))).toEqual(['added', 'refused', 'added']);
      expect(outcomes[1]?.textContent).toContain('that address is someone else’s already');
      expect(within(done).getAllByRole('button', { name: /^Open / })).toHaveLength(2);
      // Show the other N: the rows not added, back.
      fireEvent.click(within(done).getByRole('button', { name: DISCOVER_PEOPLE_COPY.showOthers(6) }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'));
      expect(rowsOf(pane())).toHaveLength(6);
    },
  );

  it('nobody new (`#nothing`): one quiet page with Done', SLOW, async () => {
    const bridge = discoverBridge({ nobody: true });
    const found = await openDiscover(bridge);
    fireEvent.click(within(found).getByRole('button', { name: DISCOVER_PEOPLE_COPY.discover }));
    expect(await within(found).findByRole('heading', { name: DISCOVER_PEOPLE_COPY.nobody })).toBeTruthy();
    expect(found.textContent).toContain(DISCOVER_PEOPLE_COPY.lastDays(30));
  });

  it(
    'Slack signed in again with emails (`#choose-ready`): its people join mail by address, with no agent',
    SLOW,
    async () => {
      const bridge = discoverBridge({ emails: true });
      const choose = await openDiscover(bridge);
      expect(choose.querySelector('[data-slot="source-no-emails"]')).toBeNull();
      fireEvent.click(within(choose).getByRole('button', { name: DISCOVER_PEOPLE_COPY.discover }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'));
      await waitFor(() => expect(callsOf(bridge, 'peopleMatch')).toHaveLength(1));
      const root = pane();
      expect(root.querySelector('[data-slot="source-no-emails"]')).toBeNull();
      expect(rowWith(root, 'dana.reyes@harbor.example').querySelectorAll('[data-slot="handle-chip"]')).toHaveLength(3);
      expect(rowWith(root, 'mira@lumen.example').querySelectorAll('[data-slot="handle-chip"]')).toHaveLength(2);
    },
  );

  it('Not them is written first: busy while it writes; refused, the card stays with what was said', SLOW, async () => {
    const writing = held();
    const bridge = discoverBridge({
      answers: {
        searchApart: async (call) => {
          if ('why' in call) {
            await writing.promise;
            return failed('UNEXPECTED', 'Search on this Mac is busy');
          }
          return ok({ pairs: [] });
        },
      },
    });
    const root = await discovered(bridge);
    await waitFor(() => expect(root.querySelectorAll('[data-slot="same-card"]').length).toBe(2));
    const card = root.querySelectorAll<HTMLElement>('[data-slot="same-card"]')[1] as HTMLElement;
    const rowsBefore = rowsOf(root).length;
    fireEvent.click(within(card).getByRole('button', { name: DISCOVER_PEOPLE_COPY.notThem }));
    const busy = within(card).getByRole('button', { name: DISCOVER_PEOPLE_COPY.notThem });
    await waitFor(() => expect(busy.getAttribute('aria-busy')).toBe('true'));
    expect(busy.querySelector('[data-slot="button-spinner"]')).not.toBeNull();
    expect(within(card).getByRole('button', { name: DISCOVER_PEOPLE_COPY.joinThem }).hasAttribute('disabled')).toBe(
      true,
    );
    writing.release();
    await waitFor(() =>
      expect(card.querySelector('[data-slot="same-card-problem"]')?.textContent).toBe('Search on this Mac is busy'),
    );
    // Nothing is marked: both cards stay, and the rows are as they were.
    expect(root.querySelectorAll('[data-slot="same-card"]')).toHaveLength(2);
    expect(rowsOf(root)).toHaveLength(rowsBefore);
  });

  it('Separate is written first; refused, the row says so and stays whole', SLOW, async () => {
    const bridge = discoverBridge({
      answers: {
        searchApart: (call) => ('why' in call ? failed('UNEXPECTED', 'Search on this Mac is busy') : ok({ pairs: [] })),
      },
    });
    const root = await discovered(bridge);
    const dana = rowWith(root, 'dana.reyes@harbor.example');
    fireEvent.click(within(dana).getByRole('button', { name: DISCOVER_PEOPLE_COPY.moreFor('Dana Reyes') }));
    const items = await screen.findAllByRole('menuitem');
    fireEvent.click(items[2] as HTMLElement);
    await waitFor(() =>
      expect(rowWith(root, 'dana.reyes@harbor.example').querySelector('[data-slot="row-problem"]')?.textContent).toBe(
        'Search on this Mac is busy',
      ),
    );
    expect(rowWith(root, 'dana.reyes@harbor.example').querySelectorAll('[data-slot="handle-chip"]')).toHaveLength(2);
  });

  it(
    'a row that meets two people kept: joined first, then only what no one holds is added, and core’s count is said',
    SLOW,
    async () => {
      const bridge = discoverBridge({ emails: true, secondJonas: true });
      const root = await discovered(bridge);
      const row = rowWith(root, 'Joins 2 people');
      fireEvent.click(within(row).getByRole('checkbox'));
      fireEvent.click(within(root).getByRole('button', { name: DISCOVER_PEOPLE_COPY.add(1) }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('done'));
      const writes = cliCalls(bridge).filter((call) => call.kind === 'searchAdd' || call.kind === 'searchLink');
      // The join first, never forgetting a pair; then the add, to the person they are now.
      expect(writes.map((call) => call.kind)).toEqual(['searchLink', 'searchAdd']);
      const link = writes[0] as Extract<Call, { kind: 'searchLink' }>;
      const add = writes[1] as Extract<Call, { kind: 'searchAdd' }>;
      expect([JONAS, JONAS_B]).toContain(link.personId);
      expect([JONAS, JONAS_B].filter((id) => id !== link.personId)).toEqual([link.otherId]);
      expect(link).not.toHaveProperty('forgetApart');
      expect(add.request.to).toBe(link.personId);
      // After the join every handle of theirs is the one person's: those seen here go to them, with their places, and
      // the stand-in refuses, as core does, any handle someone else holds.
      const sent = add.request.identities.map((each) => each.handle);
      expect(sent).toContain('slack:T0ACME/U0J0NAS');
      expect(sent).toEqual(expect.arrayContaining(['email:jonas@harbor.example', `linear:${ORG}/${JONAS_LINEAR}`]));
      const outcome = pane().querySelector<HTMLElement>('[data-slot="discover-outcome"]') as HTMLElement;
      expect(outcome.getAttribute('data-outcome')).toBe('added');
      // How many, as core counted them.
      expect(outcome.textContent).toContain(DISCOVER_PEOPLE_COPY.identitiesAdded(1));
    },
  );

  it('a join core refuses as kept apart: Not joined: kept apart, and nothing is added', SLOW, async () => {
    const bridge = discoverBridge({
      emails: true,
      secondJonas: true,
      coreApart: [['email:jonas@harbor.example', `linear:${ORG}/${JONAS_LINEAR}`]],
    });
    const root = await discovered(bridge);
    fireEvent.click(within(rowWith(root, 'Joins 2 people')).getByRole('checkbox'));
    fireEvent.click(within(root).getByRole('button', { name: DISCOVER_PEOPLE_COPY.add(1) }));
    await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('done'));
    expect(callsOf(bridge, 'searchLink')).toHaveLength(1);
    expect(callsOf(bridge, 'searchAdd')).toEqual([]);
    const outcome = pane().querySelector<HTMLElement>('[data-slot="discover-outcome"]') as HTMLElement;
    expect(outcome.getAttribute('data-outcome')).toBe('refused');
    expect(outcome.textContent).toContain(DISCOVER_PEOPLE_COPY.notJoinedApart);
    expect(outcome.textContent).toContain('These two have 1 pair kept apart.');
    expect(within(outcome).queryByRole('button', { name: /^Open / })).toBeNull();
  });

  it('an add core refuses after a good join: Joined, not added, with core’s words', SLOW, async () => {
    const bridge = discoverBridge({
      emails: true,
      secondJonas: true,
      answers: { searchAdd: () => failed('CONFLICT', 'that Slack user is someone else’s already') },
    });
    const root = await discovered(bridge);
    fireEvent.click(within(rowWith(root, 'Joins 2 people')).getByRole('checkbox'));
    fireEvent.click(within(root).getByRole('button', { name: DISCOVER_PEOPLE_COPY.add(1) }));
    await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('done'));
    const outcome = pane().querySelector<HTMLElement>('[data-slot="discover-outcome"]') as HTMLElement;
    expect(outcome.getAttribute('data-outcome')).toBe('partial');
    expect(outcome.textContent).toContain(DISCOVER_PEOPLE_COPY.joinedNotAdded);
    expect(outcome.textContent).toContain('that Slack user is someone else’s already');
    expect(outcome.textContent).not.toContain(DISCOVER_PEOPLE_COPY.notAdded);
    expect(within(outcome).getByRole('button', { name: /^Open / })).toBeTruthy();
  });

  it(
    'nothing is dropped silently: a Slack user seen only under a mailbox says Nothing to add, 1 not added',
    SLOW,
    async () => {
      const bridge = discoverBridge({ misplacedSlack: true });
      const root = await discovered(bridge);
      fireEvent.click(within(rowWith(root, 'Lee Lone')).getByRole('checkbox'));
      fireEvent.click(within(root).getByRole('button', { name: DISCOVER_PEOPLE_COPY.add(1) }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('done'));
      expect(callsOf(bridge, 'searchAdd')).toEqual([]);
      const outcome = pane().querySelector<HTMLElement>('[data-slot="discover-outcome"]') as HTMLElement;
      expect(outcome.getAttribute('data-outcome')).toBe('nothing');
      expect(outcome.textContent).toContain(DISCOVER_PEOPLE_COPY.nothingToAdd);
      expect(outcome.textContent).toContain(DISCOVER_PEOPLE_COPY.notAddedCount(1));
      expect(outcome.textContent).not.toContain(DISCOVER_PEOPLE_COPY.unreadable);
    },
  );

  it('Separate is offered only across people: never between two handles one person kept holds', SLOW, async () => {
    const bridge = discoverBridge({ emails: true, jonasHoldsLinear: true });
    const root = await discovered(bridge);
    const jonas = rowWith(root, 'Adds 1 to Jonas Berg');
    expect(jonas.querySelectorAll('[data-slot="handle-chip"]')).toHaveLength(3);
    fireEvent.click(within(jonas).getByRole('button', { name: DISCOVER_PEOPLE_COPY.moreFor('Jonas Berg') }));
    const items = await screen.findAllByRole('menuitem');
    const mail = items.find((each) => each.textContent === 'Separate jonas@harbor.example') as HTMLElement;
    fireEvent.click(mail);
    await waitFor(() =>
      expect(callsOf(bridge, 'searchApart').filter((call) => 'why' in call).length).toBeGreaterThan(0),
    );
    // Only against the new Slack handle: his Linear one is his already, and parting them is his profile's.
    expect(callsOf(bridge, 'searchApart').filter((call) => 'why' in call)).toEqual([
      { kind: 'searchApart', a: 'email:jonas@harbor.example', b: 'slack:T0ACME/U0J0NAS', why: 'separated' },
    ]);
  });

  it('Try again after the reads shows the banner with Stop, and Add waits for it', SLOW, async () => {
    const again = held();
    let tries = 0;
    const bridge = discoverBridge({
      answers: {
        linearPeople: async () => {
          tries += 1;
          if (tries === 1) return failed('LINEAR_REFUSED', 'its key was refused');
          await again.promise;
          return ok(LINEAR_READ);
        },
      },
    });
    const root = await discovered(bridge);
    const line = root.querySelector<HTMLElement>('[data-slot="source-failed"]') as HTMLElement;
    fireEvent.click(within(line).getByRole('button', { name: DISCOVER_PEOPLE_COPY.tryAgain }));
    const banner = await waitFor(() => {
      const found = pane().querySelector<HTMLElement>('[data-slot="discover-banner"]');
      if (found === null) throw new Error('no banner');
      return found;
    });
    expect(within(banner).getByRole('button', { name: DISCOVER_PEOPLE_COPY.stop })).toBeTruthy();
    expect(pane().querySelector('[data-slot="discover-add"]')).toBeNull();
    again.release();
    await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'));
    await waitFor(() => expect(rowWith(pane(), 'kofi.mensah@lumen.example')).toBeTruthy());
    await waitFor(() => expect(callsOf(bridge, 'peopleMatch')).toHaveLength(2));
  });

  it(
    'a source tried again while the others are read joins their run: the agent is asked once, with its rows',
    SLOW,
    async () => {
      const sessions = held();
      let tries = 0;
      const bridge = discoverBridge({
        holds: { activityPeople: sessions.promise },
        answers: {
          linearPeople: () => {
            tries += 1;
            return tries === 1 ? failed('LINEAR_REFUSED', 'its key was refused') : ok(LINEAR_READ);
          },
        },
      });
      const found = await openDiscover(bridge);
      fireEvent.click(within(found).getByRole('button', { name: DISCOVER_PEOPLE_COPY.discover }));
      const line = await waitFor(() => {
        const shown = pane().querySelector<HTMLElement>('[data-slot="source-failed"]');
        if (shown === null) throw new Error('not failed yet');
        return shown;
      });
      expect(pane().getAttribute('data-phase')).toBe('reading');
      fireEvent.click(within(line).getByRole('button', { name: DISCOVER_PEOPLE_COPY.tryAgain }));
      await waitFor(() => expect(pane().querySelector('[data-slot="source-failed"]')).toBeNull());
      sessions.release();
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'));
      await waitFor(() => expect(callsOf(bridge, 'peopleMatch')).toHaveLength(1));
      const names = callsOf(bridge, 'peopleMatch')[0]?.request.rows.flatMap((row) => row.names);
      expect(names).toContain('Kofi Mensah');
    },
  );

  it('Sign in again… waits for Slack’s list, so the sheet never guesses the app or the mode', SLOW, async () => {
    const list = held();
    const bridge = discoverBridge({
      answers: {
        accounts: async (call) => {
          const product = (call as Extract<Call, { kind: 'accounts' }>).product;
          if (product !== 'slack') return ok(product === 'gmail' ? INBOXES : []);
          await list.promise;
          return ok(workspaces(false, true));
        },
      },
    });
    const root = await discovered(bridge);
    const line = root.querySelector<HTMLElement>('[data-slot="source-no-emails"]') as HTMLElement;
    const button = within(line).getByRole('button', { name: DISCOVER_PEOPLE_COPY.signInAgain });
    expect(button.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(button);
    expect(screen.queryByRole('dialog')).toBeNull();
    list.release();
    await waitFor(() => expect(button.getAttribute('aria-busy')).not.toBe('true'));
    fireEvent.click(button);
    const sheet = await screen.findByRole('dialog');
    // The organisation's app: one step, as its list said.
    expect(sheet.querySelector('[data-app]')?.getAttribute('data-app')).toBe('organisation');
  });

  it('a known identity’s place here is recorded: its profile is seen in this workspace too (NEW-D)', SLOW, async () => {
    const bridge = discoverBridge();
    const root = await discovered(bridge);
    fireEvent.click(within(rowWith(root, 'Adds 1 to Jonas Berg')).getByRole('checkbox'));
    fireEvent.click(within(root).getByRole('button', { name: DISCOVER_PEOPLE_COPY.add(1) }));
    await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('done'));
    const add = callsOf(bridge, 'searchAdd')[0];
    // His address went to him, with where it was seen here; the Linear one is new to him.
    expect(add?.request.to).toBe(JONAS);
    expect(add?.request.identities).toEqual(
      expect.arrayContaining([{ handle: 'email:jonas@harbor.example', place: MAILBOX, count: 5, name: 'Jonas Berg' }]),
    );
    const outcome = pane().querySelector<HTMLElement>('[data-slot="discover-outcome"]') as HTMLElement;
    expect(outcome.textContent).toContain(DISCOVER_PEOPLE_COPY.identitiesAdded(1));
    fireEvent.click(within(outcome).getByRole('button', { name: /^Open / }));
    const mail = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="person-page"] li[data-identity="mail"]');
      if (found === null) throw new Error('no profile');
      return found;
    });
    expect(mail.textContent).toContain('ana@acme.example · 5 messages');
    expect(mail.textContent).toContain('ops@northwind.example · 4 messages');
  });

  it(
    'a row core has nothing new for says Nothing to add, never Added, and Done counts no one (NEW-C)',
    SLOW,
    async () => {
      const bridge = discoverBridge({
        answers: {
          searchAdd: (call) => {
            const request = (call as Extract<Call, { kind: 'searchAdd' }>).request;
            return ok({
              person: request.to,
              created: false,
              added: [],
              already: request.identities.map((each) => each.handle),
            });
          },
        },
      });
      const root = await discovered(bridge);
      fireEvent.click(within(rowWith(root, 'Adds 1 to Jonas Berg')).getByRole('checkbox'));
      fireEvent.click(within(root).getByRole('button', { name: DISCOVER_PEOPLE_COPY.add(1) }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('done'));
      const done = pane().querySelector<HTMLElement>('[data-slot="discover-done"]') as HTMLElement;
      expect(within(done).getByRole('status').textContent).toBe(DISCOVER_PEOPLE_COPY.addedN(0));
      const outcome = done.querySelector<HTMLElement>('[data-slot="discover-outcome"]') as HTMLElement;
      expect(outcome.getAttribute('data-outcome')).toBe('nothing');
      expect(outcome.textContent).toContain(DISCOVER_PEOPLE_COPY.nothingToAdd);
      expect(outcome.textContent).toContain(DISCOVER_PEOPLE_COPY.alreadyTheirs);
      expect(outcome.textContent).not.toContain(DISCOVER_PEOPLE_COPY.added);
    },
  );

  it(
    'a link that throws: Not joined or added; one that throws after a join went: Joined in part, not added (NEW-B)',
    SLOW,
    async () => {
      const JONAS_C = 'p_0J0NASC0000000000000000000';
      const third = {
        ...KEPT.people[0],
        id: JONAS_C,
        label: 'Jonas',
        handles: [{ handle: 'email:jonas@elsewhere.example', name: null }],
        places: [MAILBOX],
      };
      let links = 0;
      const bridge = discoverBridge({
        emails: true,
        secondJonas: true,
        answers: {
          searchPeople: () => ok({ people: [...KEPT.people, KEPT_SECOND, third] }),
          // The agent: the Jonas row and the third Jonas kept, by their ids as sent.
          peopleMatch: (call) => {
            const rows = (call as Extract<Call, { kind: 'peopleMatch' }>).request.rows;
            const row = rows.find((each) => each.id.startsWith('r') && each.names.includes('Jonas Berg'))?.id;
            const kept = rows.find((each) => each.id.startsWith('k') && each.names.includes('Jonas'))?.id;
            return ok({
              kind: 'groups',
              provider: 'claude',
              groups:
                row === undefined || kept === undefined
                  ? []
                  : [{ rows: [row, kept], reason: 'same-name', confidence: 0.9 }],
            });
          },
          searchLink: (call) => {
            links += 1;
            if (links === 2) throw { code: 'APP_IO', message: 'the CLI stopped' };
            const link = call as Extract<Call, { kind: 'searchLink' }>;
            return ok({ person: link.personId, joined: link.otherId, handles: [] });
          },
        },
      });
      const root = await discovered(bridge);
      const card = await waitFor(() => {
        const found = root.querySelector<HTMLElement>('[data-slot="same-card"][data-reason="same-name"]');
        if (found === null) throw new Error('no card');
        return found;
      });
      fireEvent.click(within(card).getByRole('button', { name: DISCOVER_PEOPLE_COPY.joinThem }));
      const row = await waitFor(() => rowWith(pane(), 'Joins 3 people'));
      fireEvent.click(within(row).getByRole('checkbox'));
      fireEvent.click(within(pane()).getByRole('button', { name: DISCOVER_PEOPLE_COPY.add(1) }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('done'));
      expect(callsOf(bridge, 'searchLink')).toHaveLength(2);
      expect(callsOf(bridge, 'searchAdd')).toEqual([]);
      const outcome = pane().querySelector<HTMLElement>('[data-slot="discover-outcome"]') as HTMLElement;
      expect(outcome.getAttribute('data-outcome')).toBe('partial');
      expect(outcome.textContent).toContain(DISCOVER_PEOPLE_COPY.joinedInPart);
      expect(outcome.textContent).not.toContain(DISCOVER_PEOPLE_COPY.joinedNotAdded);
      expect(outcome.textContent).toContain('the CLI stopped');
      cleanup();

      // Thrown before any join went: nothing joined, nothing added.
      const first = discoverBridge({
        emails: true,
        secondJonas: true,
        answers: {
          searchLink: () => {
            throw { code: 'APP_IO', message: 'the CLI stopped' };
          },
        },
      });
      const again = await discovered(first);
      fireEvent.click(within(rowWith(again, 'Joins 2 people')).getByRole('checkbox'));
      fireEvent.click(within(again).getByRole('button', { name: DISCOVER_PEOPLE_COPY.add(1) }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('done'));
      const refused = pane().querySelector<HTMLElement>('[data-slot="discover-outcome"]') as HTMLElement;
      expect(refused.getAttribute('data-outcome')).toBe('refused');
      expect(refused.textContent).toContain(DISCOVER_PEOPLE_COPY.notJoined);
    },
  );
});
