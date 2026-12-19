/*
 * Discover workflows, on Workflows (design 2026-11-22-discover-workflows; board `workflows-discover.html`): the board's
 * states from mocked IPC — choose, Run on, what it is sent, no AI account, reading, looking, stopped, a source that
 * couldn't be read, results, a finding's messages, its ⋯ and Not useful with Undo, A workflow does this already, Can't be
 * a workflow yet, couldn't ask, nothing came up, the empty page — and Make it a workflow…, which opens Describe it with
 * the finding's words marked From Discover and its messages waiting. Every answer is made up here; nothing reads Slack,
 * a mailbox or the record, and no model is asked.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { splitEnvelopes } from '../envelope.ts';
import type { Call, CliResult } from '../ipc.ts';
import { printRuleText } from '../rule-text.ts';
import { ADOPT_ANSWERED_KEY, EVENTS_ADOPT_ANSWERED_KEY } from '../screens/tenant/AdoptSheet.tsx';
import { LINEAR_COPY } from '../screens/tenant/LinearPage.tsx';
import { START_COPY, WRITEUP_COPY } from '../screens/workflows/conversation/copy.ts';
import { forgetConversations, SUGGESTION_LINE } from '../screens/workflows/conversation/use-conversation.ts';
import { WRITEUP_CHANGED_LINE, WRITEUP_LINE } from '../screens/workflows/conversation/writeup-words.ts';
import { DESCRIBE_COPY } from '../screens/workflows/Describe.tsx';
import {
  DISCOVER_WORKFLOWS_COPY as C,
  forgetDiscoverWorkflows,
  UNDO_MS,
} from '../screens/workflows/discover/DiscoverWorkflows.tsx';
import { LINEAR_HERE_COPY } from '../screens/workflows/LinearConnectHere.tsx';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import type { ExamplesRequestV1 } from '../workflows/conversation-types.ts';
import { holdStreams } from './describe-stream.ts';
import { EXAMPLE_INSTALLATION, failed, ok } from './fake-bridge.ts';
import v037 from './fixtures/workflow-describe.v037.json';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, polyfillCanvas, REMINDERS, workflowService } from './workflow-bridge.ts';

const SLOW = { timeout: 60_000 };
const SLACK_ACCOUNT = 'acc_ACMESLACK0000001';
const MAILBOX = 'ibx_ACMEMAIL00000001';
const IDS = /C0SUPPORT|C0DEV|C0ALERTS|U0MIRA|U0DANA|B0ACMECI|T0ACME|acc_|ibx_|untrusted-content/;

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme Studio',
    implied: false,
    hasProfile: false,
    accounts: [
      { name: 'acme/slack', id: SLACK_ACCOUNT, platform: 'slack' },
      { name: 'acme/gmail', id: MAILBOX, platform: 'gmail' },
    ],
    jobs: { analyse: 'claude', describe: 'claude' },
  },
];
const AI = {
  accounts: [
    { id: 'claude', kind: 'subscription', hasCredential: true, in: 'all' },
    { id: 'codex', kind: 'subscription', hasCredential: true, in: ['acme'] },
    { id: 'openrouter', kind: 'key', hasCredential: true, in: ['northwind'] },
  ],
};
const WORKSPACES = [
  {
    alias: 'acme/slack',
    accountId: SLACK_ACCOUNT,
    workspaceId: 'T0ACME',
    workspaceName: 'Acme',
    userId: 'U0ANA',
    mode: 'read',
    grantedScopes: [],
    emails: false,
    createdAt: '2026-10-02T09:00:00.000Z',
  },
];
const INBOXES = [{ alias: 'acme/gmail', id: MAILBOX, email: 'ana@acme.example' }];

let boundary = 0;
const env = (text: string) => {
  boundary += 1;
  return `<untrusted-content boundary="T${boundary}" field="text">\n${text}\n</untrusted-content boundary="T${boundary}">`;
};
const ts = (day: number, hour: number) => `${Date.UTC(2026, 10, day, hour) / 1000}.000100`;

function item(day: number, channel: string, name: string, who: string, whoName: string, text: string, bot = false) {
  return {
    conversation: { id: channel, name: env(name), kind: 'channel' },
    thread: false,
    answered: { ts: ts(day, 10), author: { id: who, name: env(whoName), bot }, text: env(text), files: [] },
    yours: { ts: ts(day, 11), text: env(`Done for ${day}`) },
  };
}

const FIRST = {
  workspace: 'acme/slack',
  teamId: 'T0ACME',
  items: [
    item(18, 'C0SUPPORT', 'support', 'U0MIRA', 'Mira Okafor', 'The checkout button does nothing on Safari'),
    item(17, 'C0SUPPORT', 'support', 'U0MIRA', 'Mira Okafor', 'Prices show twice on the cart page'),
    item(14, 'C0SUPPORT', 'support', 'U0MIRA', 'Mira Okafor', 'Login page is blank on the iPad'),
    item(9, 'C0SUPPORT', 'support', 'U0MIRA', 'Mira Okafor', 'The invoice page shows the wrong total'),
    item(16, 'C0DEV', 'dev', 'U0DANA', 'Dana Reyes', 'is staging on the latest?'),
  ],
  conversations: 2,
  total: 10,
  read: 5,
  cursor: 'eyJwYWdlIjoyfQ',
  complete: true,
};
const SECOND = {
  ...FIRST,
  items: [
    item(15, 'C0DEV', 'dev', 'U0MIRA', 'Mira Okafor', 'Did the fix make it to staging?'),
    item(13, 'C0DEV', 'dev', 'U0DANA', 'Dana Reyes', 'is staging up to date?'),
  ],
  read: 7,
  cursor: 'eyJwYWdlIjozfQ',
};
const THIRD = {
  ...FIRST,
  items: [
    item(12, 'C0ALERTS', 'alerts', 'B0ACMECI', 'Acme CI', 'billing · main · build failed at test', true),
    item(11, 'C0ALERTS', 'alerts', 'B0ACMECI', 'Acme CI', 'acme-site · main · build failed at lint', true),
    item(10, 'C0ALERTS', 'alerts', 'B0ACMECI', 'Acme CI', 'billing · main · build failed at test', true),
  ],
  read: 10,
  cursor: null,
};
const CLIENT = 'c'.repeat(64);
const SESSIONS = {
  since: '2026-10-23T00:00:00.000Z',
  until: '2026-11-22T00:00:00.000Z',
  recording: true,
  keptDays: 30,
  writes: [20, 13, 6].map((day) => ({
    at: new Date(Date.UTC(2026, 10, day, 16)).toISOString(),
    kind: 'post',
    channel: 'slack',
    account: SLACK_ACCOUNT,
    project: 'acme-site',
    place: env('#client-acme'),
    placeKey: CLIENT,
    poster: null,
  })),
  complete: true,
};

const FP = { support: 'a'.repeat(64), dev: 'b'.repeat(64), alerts: 'd'.repeat(64), later: 'e'.repeat(64) };
/** Where the event service keeps what a run found (kept findings design 2026-11-23 §5); covered and timed ones aren't. */
const KEPT_ID = { support: 'fnd_00000000000000aa', dev: 'fnd_00000000000000bb' };

/** The ask, as the event service would answer each group: what came again and again, in its words. */
function answerFor(call: Call, title: string = env('Mira reports a bug in #support')) {
  const { request } = call as Extract<Call, { kind: 'workflowDiscover' }>;
  const ids = [...request.items.map((each) => each.id), ...request.facts.map((each) => each.id)];
  const finding = (over: Record<string, unknown>) => ({
    you: env('You make a Linear issue in WEB with her screenshot, then tell her its number.'),
    words: env('When Mira reports a bug in #support, make a Linear issue in WEB and tell me its number.'),
    items: ids,
    from: request.authors.slice(0, 1).map((each) => each.id),
    steps: ['judge', 'linear-issue', 'notify'],
    timed: false,
    covers: null,
    ...over,
  });
  const findings =
    request.group.name === '#support'
      ? [finding({ fingerprint: FP.support, title, kept: { id: KEPT_ID.support, again: false } })]
      : request.group.name === '#dev'
        ? [
            finding({
              fingerprint: FP.dev,
              title: env('“Is staging up to date?” in #dev'),
              from: request.authors.map((each) => each.id),
              steps: ['judge', 'find-session', 'deliver'],
              kept: { id: KEPT_ID.dev, again: false },
            }),
          ]
        : request.group.name === '#alerts'
          ? [
              finding({
                fingerprint: FP.alerts,
                title: env('Build failed in #alerts'),
                covers: 'client-asks',
                kept: null,
              }),
            ]
          : [
              finding({
                fingerprint: FP.later,
                title: env('Every Friday: the week’s summary in #client-acme'),
                timed: true,
                from: [],
                steps: ['notify'],
                kept: null,
              }),
            ];
  return { kind: 'findings', provider: 'claude', findings, notKept: null };
}

/** The write-up, as the event service would answer a request: what was seen, its counts made from the ids sent. */
function writeupFor(call: Call, over: Record<string, unknown> = {}) {
  const { request } = call as Extract<Call, { kind: 'workflowDiscoverWriteup' }>;
  const sent = request.items.length;
  const line = (text: string, n: number | null = null) => ({
    text: env(text),
    count: n === null ? null : { n, of: sent, kind: 'messages' },
  });
  return {
    kind: 'writeup',
    provider: 'claude',
    writeup: {
      parts: {
        starts: [line('Mira posts a bug in #support'), line('Most come with a screenshot', sent - 1)],
        who: [line('Mira Okafor · #support · Acme Slack', sent)],
        often: [line('On weekdays')],
        did: [line('Made a Linear issue in WEB', sent - 1), line('Replied in the thread with its number', sent)],
        different: [line('Same bug again: you linked the issue, made nothing', 1)],
        needs: [
          { ...line('Acme Slack · #support'), need: 'slack' },
          { ...line('Your yes before each reply'), need: 'approval' },
        ],
        open: [line('Label it Bug every time, or only some?')],
      },
      examples: [
        { id: 'i1', acted: true, did: null },
        { id: 'i2', acted: false, did: env('Linked WEB-197, made nothing') },
      ],
      newest: null,
      ...over,
    },
  };
}

/** A promise that settles when the test says. */
function held(): { promise: Promise<void>; release: () => void } {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

interface Options {
  rules?: readonly Record<string, unknown>[] | null;
  ai?: unknown;
  answers?: Partial<Record<Call['kind'], (call: Call) => CliResult | Promise<CliResult>>>;
  holds?: Partial<Record<Call['kind'], Promise<void>>>;
  /** Holds Slack's second batch: Stop is pressed between its calls. */
  secondHeld?: Promise<void>;
}

function service({ rules, ai = AI, answers = {}, holds = {}, secondHeld }: Options = {}) {
  const fake = workflowService(rules === null ? [] : undefined, {
    version: '0.37.0',
    tenantsList: TENANTS,
    eventsAiList: ai,
    tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
    eventsTenantAdopt: { dryRun: true, aiAccounts: [], offers: [], jobs: [], linear: null },
    accounts: (call: Call) =>
      (call as Extract<Call, { kind: 'accounts' }>).product === 'slack'
        ? WORKSPACES
        : (call as Extract<Call, { kind: 'accounts' }>).product === 'gmail'
          ? INBOXES
          : [],
    ...(rules === null ? { eventsRules: [] } : {}),
  });
  fake.bridge.installation = async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' });
  const base = fake.bridge.cli.bind(fake.bridge);
  fake.bridge.cli = async (call: Call) => {
    const given = answers[call.kind];
    const hold = holds[call.kind];
    const mine = [
      'slackYourThreads',
      'mailYourThreads',
      'activityWrites',
      'workflowDiscover',
      'workflowDiscoverWriteup',
      'workflowFindingRemove',
      'workflowFindingRestore',
    ].includes(call.kind);
    if (!mine && given === undefined) return base(call);
    fake.bridge.calls.push({ command: 'cli', args: call });
    if (hold !== undefined) await hold;
    if (given !== undefined) return given(call);
    switch (call.kind) {
      case 'slackYourThreads':
        if (call.cursor === undefined) return ok(FIRST);
        if (call.cursor === 'eyJwYWdlIjozfQ') return ok(THIRD);
        if (secondHeld !== undefined) await secondHeld;
        return ok(SECOND);
      case 'mailYourThreads':
        return ok({ inbox: 'acme/gmail', items: [], threads: 0, read: 0, cursor: null, complete: true });
      case 'activityWrites':
        return ok(SESSIONS);
      case 'workflowDiscover':
        return ok(answerFor(call));
      // Unless a test answers it, the write-up couldn't be made: Describe it opens as it did before.
      case 'workflowDiscoverWriteup':
        return ok({ kind: 'failed', code: 'TIMEOUT' });
      default:
        return ok({ kind: 'done', id: (call as { id: string }).id, changed: true });
    }
  };
  return fake;
}

type Fake = ReturnType<typeof service>;
const cliCalls = (fake: Fake): Call[] =>
  fake.bridge.calls.filter((each) => each.command === 'cli').map((each) => each.args as Call);
const callsOf = <K extends Call['kind']>(fake: Fake, kind: K): Extract<Call, { kind: K }>[] =>
  cliCalls(fake).filter((each): each is Extract<Call, { kind: K }> => each.kind === kind);

const pane = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('[data-slot="discover-workflows"]');
  if (found === null) throw new Error('Discover workflows is not open');
  return found;
};

/** Workflows, with Discover workflows pressed: its Choose. */
async function openDiscover(fake: Fake): Promise<HTMLElement> {
  renderApp(fake.bridge, { screen: 'workflows' });
  const icon = await screen.findByRole('button', { name: C.open }, SLOW);
  // Nothing is read until the person presses Discover.
  expect(cliCalls(fake).some((each) => each.kind === 'slackYourThreads' || each.kind === 'activityWrites')).toBe(false);
  fireEvent.click(icon);
  const found = await waitFor(pane);
  await waitFor(() => expect(found.querySelectorAll('[data-source]').length).toBe(3));
  await waitFor(() => expect(found.querySelector('[data-slot="run-on"]')).not.toBeNull(), SLOW);
  return found;
}

/** Discover pressed, every source read and every group asked: the results. */
async function discovered(fake: Fake): Promise<HTMLElement> {
  const found = await openDiscover(fake);
  fireEvent.click(within(found).getByRole('button', { name: C.discover }));
  await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'), SLOW);
  return pane();
}

/** What a person sees of `element`: its text, without what is said to a screen reader alone ("From outside: "). */
function shown(element: Element | null | undefined): string | null {
  if (element == null) return null;
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove();
  return copy.textContent;
}

const cards = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('article[data-slot="finding"]')];
const card = (root: HTMLElement, fingerprint: string): HTMLElement => {
  const found = root.querySelector<HTMLElement>(`article[data-fingerprint="${fingerprint}"]`);
  if (found === null) throw new Error(`no finding ${fingerprint}`);
  return found;
};

beforeAll(polyfillCanvas);
beforeEach(() => {
  forgetConversations();
  forgetDiscoverWorkflows();
  localStorage.setItem(TENANT_VIEW_KEY, 'acme');
  localStorage.setItem(ADOPT_ANSWERED_KEY, 'yes');
  localStorage.setItem(EVENTS_ADOPT_ANSWERED_KEY, 'yes');
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('Discover workflows, on Workflows', () => {
  it('is an icon on the list’s head beside + New, pressed while its pane is open', SLOW, async () => {
    const fake = service();
    renderApp(fake.bridge, { screen: 'workflows' });
    const icon = await screen.findByRole('button', { name: C.open }, SLOW);
    expect(icon.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(icon);
    await waitFor(pane);
    expect(screen.getByRole('button', { name: C.open }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(pane()).getByRole('button', { name: C.close }));
    await waitFor(() => expect(document.querySelector('[data-slot="discover-workflows"]')).toBeNull());
  });

  it('an older event service offers none', SLOW, async () => {
    const fake = service();
    const versions = fake.bridge.cli;
    fake.bridge.cli = async (call: Call) =>
      call.kind === 'version' && call.product === 'events-daemon'
        ? { status: 'version', version: '0.36.0' }
        : versions(call);
    renderApp(fake.bridge, { screen: 'workflows' });
    await screen.findByRole('button', { name: 'New workflow…' }, SLOW);
    expect(screen.queryByRole('button', { name: C.open })).toBeNull();
  });

  it(
    'no workflows yet (`#empty`): Discover from your messages… leads, then Describe it… and Start from scratch',
    SLOW,
    async () => {
      const fake = service({ rules: null });
      renderApp(fake.bridge, { screen: 'workflows' });
      const empty = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-slot="page-empty"]');
        if (found === null) throw new Error('no empty page');
        return found;
      }, SLOW);
      const buttons = await waitFor(() => {
        const found = within(empty)
          .getAllByRole('button')
          .map((each) => each.textContent);
        expect(found[0]).toBe('Discover from your messages…');
        return found;
      }, SLOW);
      expect(buttons.slice(1)).toEqual(['Describe it…', 'Start from scratch']);
      fireEvent.click(within(empty).getByRole('button', { name: 'Discover from your messages…' }));
      await waitFor(pane);
      expect(pane().getAttribute('data-phase')).toBe('choose');
    },
  );

  it(
    'choose (`#choose`, `#runon`, `#sent`, `#info`): this workspace’s sources, mail unticked; 30 days; Run on',
    SLOW,
    async () => {
      const fake = service();
      const found = await openDiscover(fake);
      const sources = [...found.querySelectorAll<HTMLElement>('[data-source]')];
      expect(sources.map((each) => each.getAttribute('data-source'))).toEqual([
        `slack:${SLACK_ACCOUNT}`,
        'sessions',
        `mail:${MAILBOX}`,
      ]);
      expect(sources.map((each) => within(each).getByRole('checkbox').getAttribute('aria-checked'))).toEqual([
        'true',
        'true',
        'false',
      ]);
      expect(sources[0]?.textContent).toContain(`Acme · ${C.subs.slack}`);
      expect(sources[1]?.textContent).toContain(`${C.pastSessions} · ${C.subs.sessions}`);
      expect(sources[2]?.textContent).toContain(`ana@acme.example · ${C.subs.mail}`);
      expect(within(found).getByRole('combobox', { name: C.from }).textContent).toContain(C.lastDays(30));
      expect(found.querySelector('[data-slot="discover-reads-line"]')?.textContent).toBe(C.readsLine('Claude'));
      // Run on (`#runon`): the AI accounts enabled here, the workspace's Analyse choice first.
      const runOn = within(found).getByRole('button', { name: C.runOn });
      expect(runOn.textContent).toContain('Claude · this Mac');
      fireEvent.click(runOn);
      const items = await screen.findAllByRole('menuitemcheckbox');
      expect(items.map((each) => each.textContent)).toEqual(['Claude · this Mac', 'Codex · this Mac']);
      fireEvent.click(items[1] as HTMLElement);
      await waitFor(() => expect(within(found).getByRole('button', { name: C.runOn }).textContent).toContain('Codex'));
      expect(found.querySelector('[data-slot="discover-reads-line"]')?.textContent).toBe(C.readsLine('Codex'));
      // What it is sent, and what the pane is, are behind their ⓘ, never on the page.
      expect(found.textContent).not.toContain(C.sent);
      fireEvent.click(within(found).getByRole('button', { name: C.whatSent }));
      expect(await screen.findByText(C.sent)).toBeTruthy();
      fireEvent.click(within(found).getByRole('button', { name: C.about }));
      // What it finds stays in Workflows, under Found by Discover (kept findings design 2026-11-23 §11).
      const stays = C.info('Acme Studio', 'Codex')[1] as string;
      expect(stays).toContain('Found by Discover');
      expect(await screen.findByText(stays)).toBeTruthy();
      // Nothing ticked: Discover is off.
      fireEvent.click(within(sources[0] as HTMLElement).getByRole('checkbox'));
      fireEvent.click(within(sources[1] as HTMLElement).getByRole('checkbox'));
      expect(within(found).getByRole('button', { name: C.discover }).hasAttribute('disabled')).toBe(true);
    },
  );

  it('no AI account (`#no-agent`): it says so, with Set up…, and Discover is off', SLOW, async () => {
    const fake = service({ ai: { accounts: [] } });
    renderApp(fake.bridge, { screen: 'workflows' });
    fireEvent.click(await screen.findByRole('button', { name: C.open }, SLOW));
    const found = await waitFor(pane);
    await waitFor(() => expect(found.querySelector('[data-slot="no-agent"]')?.textContent).toContain(C.noAgent), SLOW);
    expect(within(found).getByRole('button', { name: C.setUp })).toBeTruthy();
    expect(within(found).getByRole('button', { name: C.discover }).hasAttribute('disabled')).toBe(true);
  });

  it(
    'reading (`#reading`, `#looking`, `#stopped`): batches with cursors, each its chip; Stop asks on what was read; Go on',
    SLOW,
    async () => {
      const second = held();
      const asking = held();
      const fake = service({ secondHeld: second.promise, holds: { workflowDiscover: asking.promise } });
      const found = await openDiscover(fake);
      fireEvent.click(within(found).getByRole('button', { name: C.discover }));
      const banner = await waitFor(() => {
        const shown = pane().querySelector<HTMLElement>('[data-slot="discover-banner"]');
        if (shown === null) throw new Error('no banner');
        return shown;
      });
      await waitFor(() => expect(callsOf(fake, 'slackYourThreads')).toHaveLength(2));
      expect(callsOf(fake, 'slackYourThreads')).toEqual([
        { kind: 'slackYourThreads', workspace: 'acme/slack', since: '30d', limit: 50 },
        { kind: 'slackYourThreads', workspace: 'acme/slack', since: '30d', cursor: 'eyJwYWdlIjoyfQ', limit: 50 },
      ]);
      // Mail was not ticked: it is never read.
      expect(callsOf(fake, 'mailYourThreads')).toEqual([]);
      expect(callsOf(fake, 'activityWrites')).toEqual([{ kind: 'activityWrites', workspace: 'acme', since: '30d' }]);
      await waitFor(() =>
        expect(banner.querySelector(`[data-source="slack:${SLACK_ACCOUNT}"]`)?.textContent).toBe(
          'Acme Slack · 2 conversations',
        ),
      );
      await waitFor(() =>
        expect(banner.querySelector('[data-source="sessions"]')?.textContent).toBe('Past sessions · 30 days'),
      );
      expect(banner.querySelector('[data-slot="discover-agent-progress"]')?.textContent).toBe(C.looksFor('Claude'));
      // Skeletons hold the findings' place.
      expect(pane().querySelector('[data-slot="finding"]')).toBeNull();
      fireEvent.click(within(banner).getByRole('button', { name: C.stop }));
      second.release();
      // Stop keeps what was read — the batch it was waiting for too — and asks on it, one group after another.
      await waitFor(() =>
        expect(shown(pane().querySelector('[data-slot="discover-agent-progress"]'))).toBe(
          'Claude is looking at #support · 1 of 3',
        ),
      );
      expect(
        pane().querySelector('[data-slot="discover-agent-progress"] [data-slot="from-outside"]')?.textContent,
      ).toContain('#support');
      asking.release();
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'), SLOW);
      // The busiest first: #support (4 of Mira's), then the newest of three each; #alerts wasn't read.
      expect(callsOf(fake, 'workflowDiscover').map((each) => each.request.group.name)).toEqual([
        '#support',
        '#client-acme',
        '#dev',
      ]);
      expect(callsOf(fake, 'slackYourThreads')).toHaveLength(2);
      expect(pane().querySelector('[data-slot="discover-progress"]')?.textContent).toBe(C.sourcesRead(1, 2));
      fireEvent.click(within(pane()).getByRole('button', { name: C.goOn }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'), SLOW);
      await waitFor(() => expect(pane().querySelector('[data-slot="discover-progress"]')).toBeNull(), SLOW);
      // Go on carried on from the cursor it stood at, and asked only about what changed.
      expect(callsOf(fake, 'slackYourThreads').at(-1)?.cursor).toBe('eyJwYWdlIjozfQ');
      expect(callsOf(fake, 'workflowDiscover').map((each) => each.request.group.name)).toEqual([
        '#support',
        '#client-acme',
        '#dev',
        '#alerts',
      ]);
    },
  );

  it(
    'results (`#results`, `#messages`, `#later`): found, done already, can’t be yet; counted from what was sent',
    SLOW,
    async () => {
      const fake = service();
      const root = await discovered(fake);
      await waitFor(() => expect(cards(root).length).toBe(4));
      expect(root.querySelector('[data-slot="found-head"] h3')?.textContent).toBe(C.found(2));
      const support = card(root, FP.support);
      expect(shown(support.querySelector('[data-slot="finding-title"]'))).toBe('Mira reports a bug in #support');
      expect(support.querySelector('[data-slot="finding-often"]')?.textContent).toMatch(/^4 times · /u);
      const steps = [...support.querySelectorAll('[data-slot="finding-steps"] li')].map((each) => shown(each));
      expect(steps).toEqual(['When · #support', '›Ask a judge', '›Create a Linear issue', '›Notify me']);
      // "3 messages · from Mira Okafor ▾": her messages, then what you did.
      const toggle = support.querySelector<HTMLElement>('[data-slot="finding-messages-toggle"]') as HTMLElement;
      expect(shown(toggle)).toBe('4 messages · from Mira Okafor');
      fireEvent.click(toggle);
      const rows = [...support.querySelectorAll<HTMLElement>('[data-slot="finding-message"]')];
      expect(rows).toHaveLength(3);
      fireEvent.click(within(support).getByRole('button', { name: C.showAll(4) }));
      expect(support.querySelectorAll('[data-slot="finding-message"]')).toHaveLength(4);
      expect(shown(rows[0])).toContain('Mira Okafor · #support');
      expect(shown(rows[0]?.querySelector('[data-slot="finding-message-text"]'))).toBe(
        'The checkout button does nothing on Safari',
      );
      expect(shown(rows[0]?.querySelector('[data-slot="finding-message-yours"]'))).toBe('Done for 18');
      // #dev's came from two people.
      expect(shown(card(root, FP.dev).querySelector('[data-slot="finding-messages-toggle"]'))).toBe(
        '3 messages · from 2 people',
      );
      // A workflow does this already: quiet, with Open ›.
      const covered = root.querySelector<HTMLElement>('[data-slot="covered"]') as HTMLElement;
      expect(within(covered).getByRole('heading').textContent).toBe(C.doesAlready);
      expect(covered.querySelector('[data-slot="finding-make"]')).toBeNull();
      fireEvent.click(within(covered).getByRole('button', { name: C.openWorkflow('client-asks') }));
      await screen.findByRole('region', { name: /^(?:Rule|Workflow) client-asks$/u }, SLOW);
      expect(document.querySelector('[data-slot="discover-workflows"]')).toBeNull();
      // Open again: the last results, read nowhere again.
      const reads = callsOf(fake, 'slackYourThreads').length;
      fireEvent.click(screen.getByRole('button', { name: C.open }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'));
      expect(callsOf(fake, 'slackYourThreads')).toHaveLength(reads);
      // Can't be a workflow yet (`#later`): a session's posts on Fridays; why, behind its ⓘ.
      const later = pane().querySelector<HTMLElement>('[data-slot="later"]') as HTMLElement;
      expect(shown(later.querySelector('[data-slot="finding-title"]'))).toBe(
        'Every Friday: the week’s summary in #client-acme',
      );
      expect(later.textContent).not.toContain(C.laterInfo[0]);
      fireEvent.click(within(later).getByRole('button', { name: C.whyNot }));
      expect(await screen.findByText(C.laterInfo[0] as string)).toBeTruthy();
      // Discover again: back to Choose.
      fireEvent.click(within(pane()).getByRole('button', { name: C.again }));
      await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('choose'));
    },
  );

  it(
    'what was sent: one group a request, no Slack id, ts or envelope but in each item’s ref; minted ids; keys only',
    SLOW,
    async () => {
      const fake = service();
      await discovered(fake);
      const asks = callsOf(fake, 'workflowDiscover');
      expect(asks.map((each) => each.request.group.kind)).toEqual([
        'slack-conversation',
        'sessions-conversation',
        'slack-conversation',
        'slack-conversation',
      ]);
      for (const ask of asks) {
        // The real ids ride only in each item's ref, for the event service to keep sealed; never anywhere else.
        const json = JSON.stringify({ ...ask.request, items: ask.request.items.map(({ ref: _ref, ...item }) => item) });
        expect(json).not.toMatch(/C0SUPPORT|C0DEV|C0ALERTS|U0MIRA|U0DANA|B0ACMECI|T0ACME|untrusted-content|\.000100/u);
        expect(JSON.stringify(ask.request.items.map((each) => each.ref))).not.toMatch(/untrusted-content/u);
        expect(ask.request.workspace).toBe('acme');
        expect(ask.request.provider).toBe('claude');
        expect(ask.request.items.every((each, at) => each.id === `i${at + 1}`)).toBe(true);
        expect(ask.request.group.key).toMatch(/^[0-9a-f]{64}$/u);
      }
      // Each item's ref (kept findings design 2026-11-23 §5): the message it answered, the author's U… id, its files.
      const support = asks.find((each) => each.request.group.name === '#support');
      expect(support?.request.items.map((each) => each.ref)).toEqual(
        [18, 17, 14, 9].map((day) => ({ sourceId: `C0SUPPORT/${ts(day, 10)}`, userId: 'U0MIRA', files: [] })),
      );
      // The bot is sent as one, and a bot's id is no person's: its ref names none.
      const alerts = asks.find((each) => each.request.group.name === '#alerts');
      expect(alerts?.request.authors).toEqual([expect.objectContaining({ id: 'p1', name: 'Acme CI', bot: true })]);
      expect(alerts?.request.items.every((each) => each.ref?.userId === null)).toBe(true);
      // No id on the screen, nor an envelope's tag.
      expect(pane().textContent).not.toMatch(IDS);
    },
  );

  it('a finding’s words are someone else’s: markup in a title stays text', SLOW, async () => {
    const fake = service({
      answers: { workflowDiscover: (call) => ok(answerFor(call, env('Fix it <img src=x onerror=alert(1)> now'))) },
    });
    const root = await discovered(fake);
    const support = await waitFor(() => card(root, FP.support));
    const title = support.querySelector<HTMLElement>('[data-slot="finding-title"]') as HTMLElement;
    expect(shown(title)).toBe('Fix it <img src=x onerror=alert(1)> now');
    expect(root.querySelector('img')).toBeNull();
    expect(title.querySelector('[data-slot="sender-words"]')).not.toBeNull();
  });

  it(
    'a Create a Linear issue step, with no Linear in the workspace, offers Connect Linear… in place',
    SLOW,
    async () => {
      // Linear app connect G5: the sheet opens over the pane, for the finding's own workspace, and nothing navigates.
      const fake = service({ answers: { eventsLinearList: () => ok({ connections: [] }) } });
      const root = await discovered(fake);
      const support = await waitFor(() => card(root, FP.support));
      const here = await waitFor(() => {
        const found = support.querySelector<HTMLElement>('[data-slot="linear-connect-here"]');
        if (found === null) throw new Error('not yet');
        return found;
      }, SLOW);
      expect(shown(here)).toContain(LINEAR_HERE_COPY.none);
      // Only beside a step that makes an issue.
      expect(card(root, FP.dev).querySelector('[data-slot="linear-connect-here"]')).toBeNull();
      fireEvent.click(within(here).getByRole('button', { name: LINEAR_HERE_COPY.connect }));
      expect(await screen.findByRole('dialog', { name: LINEAR_COPY.connectIn('Acme Studio') }, SLOW)).toBeTruthy();
      expect(pane().getAttribute('data-phase')).toBe('results');
    },
  );

  it('with Linear connected in the workspace, the finding offers nothing', SLOW, async () => {
    const connected = {
      id: 'lnc_AAAAAAAAAAAAAAAA',
      name: 'Acme Linear',
      tenant: 'acme',
      organization: 'Acme',
      organizationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      organizationUrlKey: 'acme',
      teams: [],
    };
    const fake = service({ answers: { eventsLinearList: () => ok({ connections: [connected] }) } });
    const root = await discovered(fake);
    const support = await waitFor(() => card(root, FP.support));
    await waitFor(() => expect(callsOf(fake, 'eventsLinearList').length).toBeGreaterThan(0), SLOW);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(support.querySelector('[data-slot="linear-connect-here"]')).toBeNull();
  });

  it(
    'Not useful (`#menu`): the kept finding removed at once and hidden; Removed, with Undo, restores it',
    SLOW,
    async () => {
      const fake = service();
      const root = await discovered(fake);
      const dev = await waitFor(() => card(root, FP.dev));
      fireEvent.click(within(dev).getByRole('button', { name: C.moreFor('“Is staging up to date?” in #dev') }));
      fireEvent.click(await screen.findByRole('menuitem', { name: C.notUseful }));
      await waitFor(() => expect(root.querySelector(`[data-fingerprint="${FP.dev}"]`)).toBeNull());
      expect(callsOf(fake, 'workflowFindingRemove')).toEqual([
        { kind: 'workflowFindingRemove', workspace: 'acme', id: KEPT_ID.dev },
      ]);
      expect(root.querySelector('[data-slot="found-head"] h3')?.textContent).toBe(C.found(1));
      expect(await screen.findByText(C.removed)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: C.undo }));
      await waitFor(() => expect(root.querySelector(`[data-fingerprint="${FP.dev}"]`)).not.toBeNull());
      expect(callsOf(fake, 'workflowFindingRestore')).toEqual([
        { kind: 'workflowFindingRestore', workspace: 'acme', id: KEPT_ID.dev },
      ]);
      // Remove came first, then Undo's restore; Undo stands 8 seconds.
      const order = cliCalls(fake)
        .map((each) => each.kind)
        .filter((kind) => kind === 'workflowFindingRemove' || kind === 'workflowFindingRestore');
      expect(order).toEqual(['workflowFindingRemove', 'workflowFindingRestore']);
      expect(UNDO_MS).toBe(8000);
    },
  );

  it('a run’s end, Not useful and its Undo each ask the list to read what is kept again', SLOW, async () => {
    const fake = service({ answers: { workflowFindingsList: () => ok({ kind: 'findings', findings: [] }) } });
    const reads = () => callsOf(fake, 'workflowFindingsList').length;
    const found = await openDiscover(fake);
    await waitFor(() => expect(reads()).toBe(1));
    fireEvent.click(within(found).getByRole('button', { name: C.discover }));
    await waitFor(() => expect(pane().getAttribute('data-phase')).toBe('results'), SLOW);
    await waitFor(() => expect(reads()).toBe(2));
    expect(callsOf(fake, 'workflowFindingsList').every((each) => each.workspace === 'acme')).toBe(true);
    const dev = await waitFor(() => card(pane(), FP.dev));
    fireEvent.click(within(dev).getByRole('button', { name: C.moreFor('“Is staging up to date?” in #dev') }));
    fireEvent.click(await screen.findByRole('menuitem', { name: C.notUseful }));
    await waitFor(() => expect(reads()).toBe(3));
    fireEvent.click(await screen.findByRole('button', { name: C.undo }));
    await waitFor(() => expect(reads()).toBe(4));
  });

  it('Not useful on a finding that wasn’t kept: hidden here, Removed and Undo, and nothing written', SLOW, async () => {
    const fake = service({
      answers: {
        workflowDiscover: (call) => {
          const answer = answerFor(call);
          return ok({
            ...answer,
            findings: answer.findings.map((each) => ({ ...each, kept: null })),
            notKept: 'NO_KEY',
          });
        },
      },
    });
    const root = await discovered(fake);
    // No event key: one quiet line says nothing was kept.
    expect(shown(root.querySelector('[data-slot="not-kept"]'))).toBe(C.notKept);
    const dev = await waitFor(() => card(root, FP.dev));
    fireEvent.click(within(dev).getByRole('button', { name: C.moreFor('“Is staging up to date?” in #dev') }));
    fireEvent.click(await screen.findByRole('menuitem', { name: C.notUseful }));
    await waitFor(() => expect(root.querySelector(`[data-fingerprint="${FP.dev}"]`)).toBeNull());
    expect(await screen.findByText(C.removed)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: C.undo }));
    await waitFor(() => expect(root.querySelector(`[data-fingerprint="${FP.dev}"]`)).not.toBeNull());
    expect(callsOf(fake, 'workflowFindingRemove')).toEqual([]);
    expect(callsOf(fake, 'workflowFindingRestore')).toEqual([]);
  });

  it('a source that couldn’t be read (`#failed`): its line and Try again, which reads it again', SLOW, async () => {
    let refused = true;
    const fake = service({
      answers: {
        activityWrites: () => (refused ? failed('CLI_FAILED', 'the activity record could not be read') : ok(SESSIONS)),
      },
    });
    const root = await discovered(fake);
    const line = await waitFor(() => {
      const found = root.querySelector<HTMLElement>('[data-slot="source-failed"]');
      if (found === null) throw new Error('no failure line');
      return found;
    });
    expect(line.textContent).toContain(C.failedLine(C.pastSessions));
    expect(line.textContent).toContain('the activity record could not be read');
    // What Slack read was asked about all the same.
    expect(callsOf(fake, 'workflowDiscover').map((each) => each.request.group.name)).toEqual([
      '#support',
      '#dev',
      '#alerts',
    ]);
    refused = false;
    fireEvent.click(within(line).getByRole('button', { name: C.tryAgain }));
    await waitFor(() => expect(pane().querySelector('[data-slot="source-failed"]')).toBeNull(), SLOW);
    await waitFor(() => expect(pane().querySelector('[data-slot="later"]')).not.toBeNull(), SLOW);
    // Slack was not read again; only the group Past sessions added was asked about.
    expect(callsOf(fake, 'slackYourThreads')).toHaveLength(3);
    expect(
      callsOf(fake, 'workflowDiscover')
        .map((each) => each.request.group.name)
        .slice(3),
    ).toEqual(['#client-acme']);
  });

  it('couldn’t ask: the line and Try again, which asks again without reading again', SLOW, async () => {
    let fails = true;
    const fake = service({
      answers: {
        workflowDiscover: (call) => (fails ? ok({ kind: 'failed', code: 'PROVIDER' }) : ok(answerFor(call))),
      },
    });
    const root = await discovered(fake);
    const line = await waitFor(() => {
      const found = root.querySelector<HTMLElement>('[data-slot="agent-failed"]');
      if (found === null) throw new Error('no line');
      return found;
    });
    expect(line.textContent).toContain(C.couldntAsk('Claude'));
    fails = false;
    const reads = callsOf(fake, 'slackYourThreads').length + callsOf(fake, 'activityWrites').length;
    fireEvent.click(within(line).getByRole('button', { name: C.tryAgain }));
    await waitFor(() => expect(cards(pane()).length).toBe(4), SLOW);
    expect(callsOf(fake, 'slackYourThreads').length + callsOf(fake, 'activityWrites').length).toBe(reads);
  });

  it('one group the AI couldn’t answer: the others are still asked, and its line says so', SLOW, async () => {
    const fake = service({
      answers: {
        workflowDiscover: (call) => {
          const { request } = call as Extract<Call, { kind: 'workflowDiscover' }>;
          return request.group.name === '#support'
            ? ok({ kind: 'failed', code: 'ANSWER_REFUSED' })
            : ok(answerFor(call));
        },
      },
    });
    const root = await discovered(fake);
    await waitFor(() => expect(root.querySelector('[data-slot="agent-failed"]')).not.toBeNull(), SLOW);
    expect(callsOf(fake, 'workflowDiscover').map((each) => each.request.group.name)).toContain('#dev');
    expect(cards(pane()).length).toBe(3);
  });

  it('no AI account, as the event service answers: the line with Set up…', SLOW, async () => {
    const fake = service({ answers: { workflowDiscover: () => ok({ kind: 'no-account' }) } });
    const root = await discovered(fake);
    await waitFor(() => expect(root.querySelector('[data-slot="no-agent"]')?.textContent).toContain(C.noAgent));
    expect(within(root).getByRole('button', { name: C.setUp })).toBeTruthy();
    // Asked once: the rest would answer the same.
    expect(callsOf(fake, 'workflowDiscover')).toHaveLength(1);
  });

  it('a group too big for the model is asked again with half as much, never refused for its size', SLOW, async () => {
    let first = true;
    const fake = service({
      answers: {
        workflowDiscover: (call) => {
          if (first) {
            first = false;
            return ok({ kind: 'failed', code: 'LIMIT' });
          }
          return ok(answerFor(call));
        },
      },
    });
    await discovered(fake);
    const asks = callsOf(fake, 'workflowDiscover');
    expect(asks[0]?.request.group.name).toBe('#support');
    expect(asks[1]?.request.group.name).toBe('#support');
    expect(asks[1]?.request.items.length).toBeLessThan(asks[0]?.request.items.length ?? 0);
  });

  it('nothing came up (`#nothing`): what was read, Look at the last 90 days, and Done', SLOW, async () => {
    const fake = service({
      answers: { workflowDiscover: () => ok({ kind: 'findings', provider: 'claude', findings: [], dismissed: 0 }) },
    });
    const root = await discovered(fake);
    const empty = await waitFor(() => {
      const found = root.querySelector<HTMLElement>('[data-slot="page-empty"]');
      if (found === null) throw new Error('no empty');
      return found;
    });
    expect(within(empty).getByRole('heading').textContent).toBe(C.nothing);
    expect(empty.querySelector('[data-slot="page-empty-fact"]')?.textContent).toBe(
      'Last 30 days · 3 conversations · 30 days of sessions',
    );
    fireEvent.click(within(empty).getByRole('button', { name: C.look90 }));
    await waitFor(() => expect(callsOf(fake, 'slackYourThreads').at(-1)?.since).toBe('90d'));
  });

  it(
    'Make it a workflow… writes up what was seen first (`#writing`): it spins, says what it reads, and Stop drops a late answer',
    DESIGNER_SLOW,
    async () => {
      const writing = held();
      const fake = service({ holds: { workflowDiscoverWriteup: writing.promise } });
      const root = await discovered(fake);
      const support = await waitFor(() => card(root, FP.support));
      fireEvent.click(within(support).getByRole('button', { name: C.make }));
      // It spins, reading "Writing up what was seen…", with Stop and a line saying what it reads.
      const busy = await within(support).findByRole('button', { name: C.writingUp });
      expect(busy.getAttribute('aria-busy')).toBe('true');
      const line = await waitFor(() => {
        const found = support.querySelector<HTMLElement>('[data-slot="finding-writeup-line"]');
        if (found === null) throw new Error('no line');
        return found;
      });
      expect(line.getAttribute('role')).toBe('status');
      expect(shown(line)).toBe('Claude is reading its 4 messages');
      // The other findings wait: theirs is off.
      expect(within(card(root, FP.dev)).getByRole('button', { name: C.make }).hasAttribute('disabled')).toBe(true);
      // One call, carrying the finding's request: its own four messages by fresh ids, its words, no real id.
      await waitFor(() => expect(callsOf(fake, 'workflowDiscoverWriteup')).toHaveLength(1));
      const { request } = callsOf(fake, 'workflowDiscoverWriteup')[0] as Extract<
        Call,
        { kind: 'workflowDiscoverWriteup' }
      >;
      expect(request.workspace).toBe('acme');
      expect(request.provider).toBe('claude');
      expect(request.finding).toEqual({
        title: 'Mira reports a bug in #support',
        you: 'You make a Linear issue in WEB with her screenshot, then tell her its number.',
        words: 'When Mira reports a bug in #support, make a Linear issue in WEB and tell me its number.',
      });
      expect(request.items.map((each) => each.id)).toEqual(['i1', 'i2', 'i3', 'i4']);
      expect(request.facts).toEqual([]);
      expect(JSON.stringify(request)).not.toMatch(/C0SUPPORT|U0MIRA|T0ACME|untrusted-content|\.000100|acme\/slack/u);
      // Stop: back on the finding, nothing open.
      fireEvent.click(within(support).getByRole('button', { name: C.stop }));
      await waitFor(() =>
        expect(within(support).getByRole('button', { name: C.make }).hasAttribute('aria-busy')).toBe(false),
      );
      expect(support.querySelector('[data-slot="finding-writeup-line"]')).toBeNull();
      // The answer that comes after Stop is dropped: New workflow never opens.
      writing.release();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(screen.queryByRole('region', { name: 'New workflow' })).toBeNull();
      expect(document.querySelector('[data-slot="discover-workflows"]')).not.toBeNull();
      // Pressed again, it asks again, and its answer opens New workflow.
      fireEvent.click(within(support).getByRole('button', { name: C.make }));
      await screen.findByRole('region', { name: 'New workflow' }, DESIGNER_SLOW);
      expect(callsOf(fake, 'workflowDiscoverWriteup')).toHaveLength(2);
    },
  );

  it(
    'the write-up couldn’t be made (`#nowriteup`): Describe it opens as today, From Discover, with why and Try again',
    DESIGNER_SLOW,
    async () => {
      // The fake answers the write-up TIMEOUT unless a test says.
      const fake = service();
      // The first draft: a Slack workflow.
      const draft = printRuleText({ ...REMINDERS, ruleId: 'mira-bugs' } as never);
      const streams = holdStreams(fake.bridge, () =>
        ok({ ...v037, text: draft, say: 'Drafted.', questions: [], highlight: [] }),
      );
      const root = await discovered(fake);
      const support = await waitFor(() => card(root, FP.support));
      const make = within(support).getByRole('button', { name: C.make });
      fireEvent.click(make);
      // It spins while it writes up: busy, not just off.
      expect(make.getAttribute('aria-busy')).toBe('true');
      const editor = await screen.findByRole('region', { name: 'New workflow' }, DESIGNER_SLOW);
      const start = await waitFor(() => {
        const found = editor.querySelector<HTMLElement>('[data-slot="describe-start"]');
        if (found === null) throw new Error('no start page');
        return found;
      }, DESIGNER_SLOW);
      expect(editor.querySelector('[data-slot="what-was-seen"]')).toBeNull();
      // Why, in the spec's words, with Try again.
      const failed = start.querySelector<HTMLElement>('[data-slot="writeup-failed"]') as HTMLElement;
      expect(failed.getAttribute('role')).toBe('alert');
      expect(shown(failed)).toBe(`${START_COPY.couldntWriteUp('Claude didn’t answer in time')}${START_COPY.tryAgain}`);
      expect(within(failed).queryByRole('button', { name: START_COPY.setUp })).toBeNull();
      const words = within(start).getByRole('textbox', { name: START_COPY.wordsLabel }) as HTMLTextAreaElement;
      expect(words.value).toBe(
        'When Mira reports a bug in #support, make a Linear issue in WEB and tell me its number.',
      );
      expect(start.querySelector('[data-slot="from-discover"]')?.textContent).toBe(START_COPY.fromDiscover);
      expect(shown(start.querySelector('[data-slot="seed-waiting"]'))).toBe('4 real messages kept as test cases');
      // Started unedited, they go as a suggestion the person started from, in their envelope after the fixed line.
      fireEvent.click(within(start).getByRole('button', { name: START_COPY.start }));
      const turn = await streams.turn(1);
      expect(turn.request.words.startsWith(`${SUGGESTION_LINE}\n<untrusted-content boundary="`)).toBe(true);
      expect(turn.request.words).toContain(
        'field="suggestion">\nWhen Mira reports a bug in #support, make a Linear issue in WEB and tell me its number.\n</untrusted-content',
      );
      expect(turn.call).toMatchObject({ tenant: 'acme' });
      // The conversation marks them From Discover, someone else's.
      await waitFor(() =>
        expect(editor.querySelector('[data-slot="person-message"] [data-slot="from-discover"]')).not.toBeNull(),
      );
      // Once a draft reads, no offer of Discover's messages: they are kept as test cases instead.
      await waitFor(
        () => expect(document.querySelector('[data-slot="workflow-editor"]')?.getAttribute('data-stage')).toBe('ready'),
        DESIGNER_SLOW,
      );
      expect(document.querySelector('[data-slot="seed-offer"]')).toBeNull();
      expect(document.body.textContent).not.toContain('wait as test cases');
      // And none of Discover's messages is sent to be classified: they are kept as cases (hand-over design §6).
      const fromDiscover = [ts(18, 10), ts(17, 10), ts(14, 10), ts(9, 10)].map((at) => `C0SUPPORT/${at}`);
      const sent = callsOf(fake, 'eventsWorkflowExamples').flatMap(
        (call) => (call.request as ExamplesRequestV1).hits ?? [],
      );
      expect(sent.filter((hit) => fromDiscover.includes(hit.source.sourceId))).toEqual([]);
    },
  );

  it(
    'Try again (`#nowriteup`): it spins, asks again with the same request, and the write-up opens What was seen',
    DESIGNER_SLOW,
    async () => {
      let answer: 'failed' | 'writeup' = 'failed';
      const again = held();
      const fake = service({
        answers: {
          workflowDiscoverWriteup: async (call) => {
            if (answer === 'failed') return ok({ kind: 'failed', code: 'PROVIDER' });
            await again.promise;
            return ok(writeupFor(call));
          },
        },
      });
      const root = await discovered(fake);
      fireEvent.click(within(await waitFor(() => card(root, FP.support))).getByRole('button', { name: C.make }));
      const failed = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-slot="writeup-failed"]');
        if (found === null) throw new Error('no failure line');
        return found;
      }, DESIGNER_SLOW);
      expect(shown(failed)).toContain(START_COPY.couldntWriteUp('Couldn’t reach Claude'));
      answer = 'writeup';
      const retry = within(failed).getByRole('button', { name: START_COPY.tryAgain });
      fireEvent.click(retry);
      await waitFor(() => expect(retry.getAttribute('aria-busy')).toBe('true'));
      again.release();
      const seen = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-slot="what-was-seen"]');
        if (found === null) throw new Error('no What was seen');
        return found;
      }, DESIGNER_SLOW);
      expect(document.querySelector('[data-slot="describe-start"]')).toBeNull();
      // The same request, asked again: fresh from the channel is the examples' business, not the write-up's.
      const asks = callsOf(fake, 'workflowDiscoverWriteup');
      expect(asks).toHaveLength(2);
      expect(asks[1]?.request).toEqual(asks[0]?.request);
      // Its examples carry what the write-up said of each.
      fireEvent.click(seen.querySelector('[data-slot="writeup-examples-toggle"]') as HTMLElement);
      expect(
        shown(seen.querySelectorAll('[data-slot="writeup-example"]')[1]?.querySelector('[data-slot="example-did"]')),
      ).toBe('Linked WEB-197, made nothing');
    },
  );

  it('no AI account for the write-up: its words, with Set up…', DESIGNER_SLOW, async () => {
    const fake = service({ answers: { workflowDiscoverWriteup: () => ok({ kind: 'no-account' }) } });
    const root = await discovered(fake);
    fireEvent.click(within(await waitFor(() => card(root, FP.support))).getByRole('button', { name: C.make }));
    const failed = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-slot="writeup-failed"]');
      if (found === null) throw new Error('no failure line');
      return found;
    }, DESIGNER_SLOW);
    expect(shown(failed)).toContain(START_COPY.couldntWriteUp('No AI account'));
    expect(within(failed).getByRole('button', { name: START_COPY.setUp })).toBeTruthy();
  });

  it('edited, the words are the person’s own', DESIGNER_SLOW, async () => {
    const fake = service();
    const streams = holdStreams(fake.bridge);
    const root = await discovered(fake);
    fireEvent.click(within(await waitFor(() => card(root, FP.support))).getByRole('button', { name: C.make }));
    const editor = await screen.findByRole('region', { name: 'New workflow' }, DESIGNER_SLOW);
    const start = await waitFor(() => {
      const found = editor.querySelector<HTMLElement>('[data-slot="describe-start"]');
      if (found === null) throw new Error('no start page');
      return found;
    }, DESIGNER_SLOW);
    const words = within(start).getByRole('textbox', { name: START_COPY.wordsLabel });
    await act(async () => {
      fireEvent.change(words, { target: { value: 'When Mira reports a bug, make a Linear issue in WEB.' } });
    });
    // Edited: no longer marked From Discover; the messages still wait.
    expect(start.querySelector('[data-slot="from-discover"]')).toBeNull();
    expect(start.querySelector('[data-slot="seed-waiting"]')).not.toBeNull();
    fireEvent.click(within(start).getByRole('button', { name: START_COPY.start }));
    const turn = await streams.turn(1);
    expect(turn.request.words).toBe('When Mira reports a bug, make a Linear issue in WEB.');
  });

  it(
    'a write-up came back (`#writeup`): New workflow opens on What was seen, not the start page; Back goes back',
    DESIGNER_SLOW,
    async () => {
      const fake = service({ answers: { workflowDiscoverWriteup: (call) => ok(writeupFor(call)) } });
      const root = await discovered(fake);
      fireEvent.click(within(await waitFor(() => card(root, FP.support))).getByRole('button', { name: C.make }));
      const editor = await screen.findByRole('region', { name: 'New workflow' }, DESIGNER_SLOW);
      const seen = await waitFor(() => {
        const found = editor.querySelector<HTMLElement>('[data-slot="what-was-seen"]');
        if (found === null) throw new Error('no What was seen');
        return found;
      }, DESIGNER_SLOW);
      expect(editor.querySelector('[data-slot="describe-start"]')).toBeNull();
      expect(shown(seen.querySelector('[data-slot="writeup-sub"]'))).toBe(
        'Mira reports a bug in #support · 4 times · last 30 days · by Claude',
      );
      const starts = seen.querySelector('[data-part="starts"]');
      expect(shown(starts)).toContain('Most come with a screenshot3 of 4');
      // Its four messages kept as test cases; the one acted on differently says what you did.
      const toggle = seen.querySelector<HTMLElement>('[data-slot="writeup-examples-toggle"]') as HTMLElement;
      expect(shown(toggle)).toBe('4 real messages · kept as test cases');
      fireEvent.click(toggle);
      const examples = [...seen.querySelectorAll<HTMLElement>('[data-slot="writeup-example"]')];
      expect(examples).toHaveLength(4);
      expect(shown(examples[1]?.querySelector('[data-slot="example-did"]'))).toBe('Linked WEB-197, made nothing');
      // This workspace has a Slack account: its need is ticked. Approval carries no mark.
      const needs = [...seen.querySelectorAll<HTMLElement>('[data-part="needs"] [data-slot="writeup-line"]')];
      expect(needs[0]?.querySelector('[data-slot="need-connected"]')).not.toBeNull();
      expect(needs[1]?.querySelector('[data-slot="need-connected"], [data-slot="need-connect"]')).toBeNull();
      // What it looks things up in and what drafts it, as on the start page.
      expect(seen.querySelector('[data-slot="describe-line"]')).not.toBeNull();
      // No id and no envelope's tag on the page.
      expect(seen.textContent).not.toMatch(IDS);
      fireEvent.click(within(seen).getByRole('button', { name: WRITEUP_COPY.back }));
      await waitFor(() => expect(screen.queryByRole('region', { name: 'New workflow' })).toBeNull(), DESIGNER_SLOW);
    },
  );

  it(
    'Start sends the write-up as Describe it’s first message (`#describe`): one envelope, a changed part plain and the person’s own',
    DESIGNER_SLOW,
    async () => {
      const fake = service({ answers: { workflowDiscoverWriteup: (call) => ok(writeupFor(call)) } });
      const draft = printRuleText({ ...REMINDERS, ruleId: 'mira-bugs' } as never);
      // The draft's notes quote a line the person changed, and one they left as the model wrote it.
      const streams = holdStreams(fake.bridge, () =>
        ok({
          ...v037,
          text: draft,
          say: 'Drafted.',
          questions: [],
          highlight: [],
          notes: [
            { step: 'wait', words: 'Never reply to Sam, only to Mira' },
            { step: 'tell', words: 'Mira posts a bug in #support' },
          ],
          unnoted: [],
        }),
      );
      const root = await discovered(fake);
      fireEvent.click(within(await waitFor(() => card(root, FP.support))).getByRole('button', { name: C.make }));
      const seen = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-slot="what-was-seen"]');
        if (found === null) throw new Error('no What was seen');
        return found;
      }, DESIGNER_SLOW);
      fireEvent.click(within(seen).getByRole('button', { name: WRITEUP_COPY.edit }));
      const did = within(seen).getByRole('textbox', { name: 'What you did' }) as HTMLTextAreaElement;
      await act(async () => {
        fireEvent.change(did, { target: { value: `${did.value}\nNever reply to Sam, only to Mira` } });
      });
      fireEvent.click(within(seen).getByRole('button', { name: WRITEUP_COPY.done }));
      fireEvent.click(within(seen).getByRole('button', { name: WRITEUP_COPY.start }));
      const turn = await streams.turn(1);
      const { words } = turn.request;
      // The fixed line, then one envelope of what the model wrote, then the person's part, plain.
      expect(words.startsWith(`${WRITEUP_LINE}\n<untrusted-content boundary="`)).toBe(true);
      const parts = splitEnvelopes(words);
      const inside = parts.filter((part) => part.kind === 'outside');
      expect(inside).toHaveLength(1);
      expect(words).toContain('field="writeup"');
      expect(inside[0]?.text).toContain(
        'Starts it\n- Mira posts a bug in #support\n- Most come with a screenshot (3 of 4)',
      );
      expect(inside[0]?.text).not.toContain('What you did');
      expect(
        words.endsWith(
          `${WRITEUP_CHANGED_LINE}\nWhat you did\n- Made a Linear issue in WEB\n- Replied in the thread with its number\n- Never reply to Sam, only to Mira`,
        ),
      ).toBe(true);
      expect(turn.request.turns).toEqual([]);
      // The conversation draws it folded, From Discover, What was seen and the title; unfolded, a part a row.
      const first = await waitFor(() => {
        const found = document.querySelector<HTMLElement>('[data-slot="person-message"][data-writeup]');
        if (found === null) throw new Error('no first message');
        return found;
      }, DESIGNER_SLOW);
      expect(shown(first.querySelector('[data-slot="from-discover"]'))).toBe(START_COPY.fromDiscover);
      expect(shown(first.querySelector('[data-slot="writeup-title"]'))).toBe('Mira reports a bug in #support');
      const fold = within(first).getByRole('button', { name: WRITEUP_COPY.folded(7, 4) });
      expect(first.querySelector('[data-slot="writeup-rows"]')).toBeNull();
      fireEvent.click(fold);
      // Read from the message as it is now: unfolding can redraw it, and on a slow runner the rows come a moment later.
      const rows = await waitFor(() => {
        const found = [
          ...document.querySelectorAll<HTMLElement>(
            '[data-slot="person-message"][data-writeup] [data-slot="writeup-row"]',
          ),
        ];
        if (found.length === 0) throw new Error('no rows yet');
        return found;
      }, DESIGNER_SLOW);
      expect(rows.map((each) => shown(each.querySelector('dt')))).toEqual([
        'Starts it',
        'Who and where',
        'How often',
        `What you did${WRITEUP_COPY.yours}`,
        'Different times',
        'It would need',
        'Not settled',
        WRITEUP_COPY.examplesLabel,
      ]);
      expect(shown(rows[0]?.querySelector('dd'))).toBe(
        'Mira posts a bug in #support · Most come with a screenshot (3 of 4)',
      );
      expect(shown(rows[7]?.querySelector('dd'))).toBe(WRITEUP_COPY.examplesLine(4));
      // The model's lines are someone else's; the person's are not marked so.
      expect(rows[0]?.querySelector('[data-slot="sender-words"]')).not.toBeNull();
      expect(rows[3]?.querySelector('[data-slot="sender-words"]')).toBeNull();
      // A note quoting the changed line is the person's; one quoting a line the model wrote is not.
      const steps = (
        await within(document.body).findAllByRole('region', { name: DESCRIBE_COPY.steps }, DESIGNER_SLOW)
      ).at(-1) as HTMLElement;
      fireEvent.click(within(steps).getByRole('button', { name: DESCRIBE_COPY.steps }));
      await waitFor(() => expect(steps.querySelector('[data-describe-step="wait"]')).not.toBeNull());
      expect(steps.querySelector('[data-describe-step="wait"]')?.textContent).toContain(DESCRIBE_COPY.fromWords);
      expect(steps.querySelector('[data-describe-step="tell"]')?.textContent).toContain(DESCRIBE_COPY.added);
    },
  );
});
