/*
 * Describe it offers the closest kept finding (kept findings design 2026-11-23 §10; board `workflows-kept-findings.html`
 * `describe-suggest`): while the person writes — 600 ms after they stop, at least 3 words — the start page asks
 * `workflow find` and offers the top finding at near 0.6 or more, by meaning only, as one card under the text box. Not
 * this hides that one for this Describe it. Use what was seen reads the finding — writing what was seen the first time —
 * and gives the editor its seed with the person's words. Every name, address and finding here is made up; nothing is
 * sent anywhere.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import type { Bridge, Call, CliResult, KeptFindingRowV1, KeptFindingV1 } from '../ipc.ts';
import { printRuleText } from '../rule-text.ts';
import { ADOPT_ANSWERED_KEY, EVENTS_ADOPT_ANSWERED_KEY } from '../screens/tenant/AdoptSheet.tsx';
import { START_COPY, SUGGEST_CARD_COPY, WRITEUP_COPY } from '../screens/workflows/conversation/copy.ts';
import { DescribeStart } from '../screens/workflows/conversation/Start.tsx';
import { type Conversation, forgetConversations } from '../screens/workflows/conversation/use-conversation.ts';
import { SUGGEST_NEAR } from '../screens/workflows/conversation/use-suggestion.ts';
import { WRITEUP_LINE } from '../screens/workflows/conversation/writeup-words.ts';
import { TENANT_VIEW_KEY } from '../tenants.ts';
import type { DiscoverSeedV1, WorkflowWriteupV1 } from '../workflows/discover-writeup-types.ts';
import { holdStreams } from './describe-stream.ts';
import { EXAMPLE_INSTALLATION, type Fixture } from './fake-bridge.ts';
import v037 from './fixtures/workflow-describe.v037.json';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, nameIt, newWorkflow, polyfillCanvas, REMINDERS, workflowService } from './workflow-bridge.ts';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-23T12:00:00.000Z');

let boundary = 0;
const env = (text: string, field = 'finding-title') => {
  boundary += 1;
  return `<untrusted-content boundary="K${boundary}" field="${field}">\n${text}\n</untrusted-content boundary="K${boundary}">`;
};

function row(id: string, title: string, fields: Partial<KeptFindingRowV1> = {}): KeptFindingRowV1 {
  return {
    id,
    title: env(title),
    source: 'mail',
    place: env('ana@acme.example', 'place'),
    count: 7,
    last: new Date(NOW - 3 * DAY).toISOString(),
    firstFoundAt: new Date(NOW - 11 * DAY).toISOString(),
    foundAt: new Date(NOW - 11 * DAY).toISOString(),
    mark: null,
    made: null,
    ...fields,
  };
}

const INVOICES = row('fnd_00000000000000a1', 'A supplier invoice comes by mail');
const RECEIPTS = row('fnd_00000000000000b2', 'A client asks for a receipt in #billing', {
  source: 'slack',
  place: env('#billing', 'place'),
  count: 5,
});
const BUGS = row('fnd_00000000000000c3', 'Mira reports a bug in #support', { source: 'slack', count: 11 });

const TYPED = 'When an invoice comes in by mail, make a Linear issue in Finance';

const line = (words: string, n: number | null = null) => ({
  text: env(words, 'writeup-line'),
  count: n === null ? null : { n, of: 7, kind: 'messages' as const },
});

/** What was seen of the invoices, as the event service writes it. */
const WRITEUP: WorkflowWriteupV1 = {
  parts: {
    starts: [line('A supplier emails an invoice'), line('A PDF is attached', 6)],
    who: [line('3 suppliers · ana@acme.example', 7)],
    often: [line('Mostly in the first week of the month')],
    did: [line('Made a Linear issue in Finance', 6)],
    different: [],
    needs: [{ ...line('Acme Linear · Finance'), need: 'linear' }],
    open: [line('Assign it to someone?')],
  },
  examples: [],
  newest: null,
};

/** The invoices finding, opened: its kept example, and its write-up once written. */
const OPENED: KeptFindingV1 = {
  ...INVOICES,
  you: env('You made a Linear issue in Finance', 'finding-you'),
  words: env('When a supplier emails an invoice, make a Linear issue in Finance.', 'finding-words'),
  steps: ['linear-issue'],
  from: [{ name: env('Bluebell Print', 'author'), bot: false }],
  provider: 'claude',
  writeup: null,
  examples: [
    {
      channel: 'mail',
      account: 'acme/gmail',
      ref: { sourceId: '18c2f0a1b2c3d4e5', userId: null, files: ['INV-2041.pdf'] },
      place: env('ana@acme.example', 'place'),
      author: env('Bluebell Print', 'author'),
      at: new Date(NOW - 3 * DAY).toISOString(),
      answered: env('Invoice INV-2041 for October', 'answered'),
      did: '',
    },
  ],
};

const ok = (data: unknown): CliResult => ({ status: 'ok', exit: 0, data });
const found = (findings: { id: string; near: number | null }[], mode: 'meaning' | 'words' = 'meaning') =>
  ok({ kind: 'found', mode, note: mode === 'words' ? 'not-running' : null, workflows: [], findings });

/** What a test's fake event service is asked, and how it answers `workflow find`. */
interface Fake {
  readonly asked: Call[];
  readonly onSeed: ReturnType<typeof vi.fn>;
}

/** The parts of a conversation the start page reads: nothing runs, and Start sends nowhere. */
function talk(tenant: string | null = 'acme'): Conversation {
  return {
    provider: 'claude-cli',
    setProvider: () => undefined,
    lookupsOff: [],
    setLookup: () => undefined,
    offered: null,
    tenant,
    running: false,
    send: () => undefined,
  } as unknown as Conversation;
}

/** The start page on a fake event service: `workflow find` answers by `find`, the list holds the three findings. */
function start(
  find: (call: Extract<Call, { kind: 'workflowFind' }>) => CliResult | Promise<CliResult>,
  props: { seed?: DiscoverSeedV1 | null; tenant?: string | null; others?: (call: Call) => CliResult | null } = {},
): Fake {
  const asked: Call[] = [];
  const bridge = {
    cli: async (call: Call) => {
      asked.push(call);
      const other = props.others?.(call) ?? null;
      if (other !== null) return other;
      if (call.kind === 'workflowFind') return find(call);
      if (call.kind === 'workflowFindingsList') return ok({ kind: 'findings', findings: [INVOICES, RECEIPTS, BUGS] });
      return { status: 'failed', exit: 1, code: 'APP_NOT_BUILT', message: `nothing answers ${call.kind}`, hint: null };
    },
  } as unknown as Bridge;
  const onSeed = vi.fn();
  render(
    <BridgeProvider bridge={bridge}>
      <DescribeStart
        talk={talk(props.tenant === undefined ? 'acme' : props.tenant)}
        accounts={[]}
        onScratch={() => undefined}
        workspace="Acme"
        seed={props.seed ?? null}
        onSeed={onSeed}
        findings
      />
    </BridgeProvider>,
  );
  return { asked, onSeed };
}

const finds = (fake: Fake) =>
  fake.asked.filter((call): call is Extract<Call, { kind: 'workflowFind' }> => call.kind === 'workflowFind');

function type(words: string): void {
  fireEvent.change(screen.getByRole('textbox', { name: START_COPY.wordsLabel }), { target: { value: words } });
}

/** Lets `ms` pass, and what it started settle. */
async function pass(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const cards = () => [...document.querySelectorAll<HTMLElement>('[data-slot="describe-suggest"]')];
const titleOf = (card: HTMLElement | undefined) =>
  card?.querySelector('[data-slot="suggest-title"]')?.textContent?.replace(/^From outside: /u, '') ?? null;

/** The start page's tests run on a clock of their own, from `NOW`. */
function onTheirClock(): void {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });
}

describe('Describe it offers what Discover found', () => {
  onTheirClock();

  it('after 600 ms and 3 words it calls workflowFind', async () => {
    const fake = start(() => found([]));
    type('invoice');
    await pass(1000);
    type('an invoice');
    await pass(1000);
    // Fewer than 3 words: nothing asked.
    expect(finds(fake)).toEqual([]);
    type(TYPED);
    await pass(599);
    expect(finds(fake)).toEqual([]);
    await pass(1);
    expect(finds(fake)).toEqual([{ kind: 'workflowFind', workspace: 'acme', words: TYPED }]);
    // Typing again waits again, and asks once for the words as they are when it stops.
    type(`${TYPED}.`);
    await pass(300);
    type(`${TYPED}, then tell me.`);
    await pass(600);
    expect(finds(fake).map((call) => call.words)).toEqual([TYPED, `${TYPED}, then tell me.`]);
  });

  it('find is sent at most 500 characters of the words', async () => {
    const fake = start(() => found([]));
    type(`${TYPED} ${'and more '.repeat(80)}`);
    await pass(600);
    expect([...(finds(fake)[0]?.words ?? '')].length).toBe(500);
  });

  it('offers the top finding at near ≥ 0.6, one card', async () => {
    start(() =>
      found([
        { id: INVOICES.id, near: 0.71 },
        { id: RECEIPTS.id, near: 0.66 },
      ]),
    );
    type(TYPED);
    await pass(600);
    expect(cards()).toHaveLength(1);
    expect(titleOf(cards()[0])).toBe('A supplier invoice comes by mail');
    expect(SUGGEST_NEAR).toBe(0.6);
  });

  it('nothing at 0.59; nothing in words mode', async () => {
    const fake = start((call) =>
      call.words.includes('words')
        ? found([{ id: INVOICES.id, near: null }], 'words')
        : found([{ id: INVOICES.id, near: 0.59 }]),
    );
    type(TYPED);
    await pass(600);
    expect(finds(fake)).toHaveLength(1);
    expect(cards()).toHaveLength(0);
    type(`${TYPED} by words`);
    await pass(600);
    expect(finds(fake)).toHaveLength(2);
    expect(cards()).toHaveLength(0);
  });

  it('Not this hides that finding for this Describe; another may show', async () => {
    const fake = start(() =>
      found([
        { id: INVOICES.id, near: 0.8 },
        { id: RECEIPTS.id, near: 0.7 },
      ]),
    );
    type(TYPED);
    await pass(600);
    expect(titleOf(cards()[0])).toBe('A supplier invoice comes by mail');
    fireEvent.click(within(cards()[0] as HTMLElement).getByRole('button', { name: SUGGEST_CARD_COPY.notThis }));
    // The next closest, from the same answer: nothing is asked again.
    expect(cards()).toHaveLength(1);
    expect(titleOf(cards()[0])).toBe('A client asks for a receipt in #billing');
    expect(finds(fake)).toHaveLength(1);
    // Found again by later words, the hidden one stays hidden.
    type(`${TYPED} please`);
    await pass(600);
    expect(finds(fake)).toHaveLength(2);
    expect(titleOf(cards()[0])).toBe('A client asks for a receipt in #billing');
    fireEvent.click(within(cards()[0] as HTMLElement).getByRole('button', { name: SUGGEST_CARD_COPY.notThis }));
    expect(cards()).toHaveLength(0);
    // Nothing was changed anywhere: Not this is for this Describe it only.
    expect(fake.asked.filter((call) => call.kind !== 'workflowFind' && call.kind !== 'workflowFindingsList')).toEqual(
      [],
    );
  });

  it('not shown when the Describe came from a finding', async () => {
    const seed: DiscoverSeedV1 = {
      title: env('A supplier invoice comes by mail'),
      words: env(TYPED, 'discover-words'),
      place: env('ana@acme.example', 'place'),
      by: 'Claude',
      count: 7,
      span: 30,
      last: null,
      request: null,
      writeup: null,
      writeupFailed: 'TIMEOUT',
      examples: [],
      acts: [],
    };
    const fake = start(() => found([{ id: INVOICES.id, near: 0.9 }]), { seed });
    type(`${TYPED} and tell me`);
    await pass(2000);
    expect(finds(fake)).toEqual([]);
    expect(cards()).toHaveLength(0);
  });

  it('not asked without a workspace', async () => {
    const fake = start(() => found([{ id: INVOICES.id, near: 0.9 }]), { tenant: null });
    type(TYPED);
    await pass(2000);
    expect(finds(fake)).toEqual([]);
  });

  it('a stale suggestion answer is dropped', async () => {
    let first: (result: CliResult) => void = () => undefined;
    const fake = start((call) =>
      call.words === TYPED
        ? new Promise<CliResult>((resolve) => {
            first = resolve;
          })
        : found([{ id: RECEIPTS.id, near: 0.75 }]),
    );
    type(TYPED);
    await pass(600);
    expect(finds(fake)).toHaveLength(1);
    type(`${TYPED} and a receipt`);
    await pass(600);
    expect(titleOf(cards()[0])).toBe('A client asks for a receipt in #billing');
    // The first answer, come late, changes nothing.
    await act(async () => {
      first(found([{ id: INVOICES.id, near: 0.95 }]));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(cards()).toHaveLength(1);
    expect(titleOf(cards()[0])).toBe('A client asks for a receipt in #billing');
  });

  it('fewer than 3 words takes the card away', async () => {
    start(() => found([{ id: INVOICES.id, near: 0.8 }]));
    type(TYPED);
    await pass(600);
    expect(cards()).toHaveLength(1);
    type('an invoice');
    expect(cards()).toHaveLength(0);
  });

  it('the card shows title and facts, ⓘ, Use what was seen (primary) and Not this', async () => {
    start(() => found([{ id: INVOICES.id, near: 0.8 }]));
    type(TYPED);
    await pass(600);
    const card = cards()[0] as HTMLElement;
    // Under the text box, before the line that says what it looks things up in.
    const box = screen.getByRole('textbox', { name: START_COPY.wordsLabel });
    expect(box.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.getAttribute('aria-label')).toBe(SUGGEST_CARD_COPY.heading);
    expect(card.querySelector('[data-slot="suggest-heading"]')?.textContent).toBe(SUGGEST_CARD_COPY.heading);
    expect(titleOf(card)).toBe('A supplier invoice comes by mail');
    expect(card.querySelector('[data-slot="suggest-facts"]')?.textContent).toBe('Mail · 7 times · last 3 days ago');
    // The finding's title is someone else's words: never markup, and no tag of the envelope shows.
    expect(card.querySelector('[data-slot="suggest-title"] [data-slot="sender-words"]')).not.toBeNull();
    expect(card.textContent).not.toContain('untrusted-content');
    const buttons = [...card.querySelectorAll<HTMLButtonElement>('[data-slot="suggest-actions"] button')];
    expect(buttons.map((each) => each.textContent)).toEqual([SUGGEST_CARD_COPY.use, SUGGEST_CARD_COPY.notThis]);
    expect(buttons[0]?.className).toContain('bg-accent-fill');
    expect(buttons[1]?.className).not.toContain('bg-accent-fill');
    // Why it is offered is behind the ⓘ only.
    expect(card.textContent).not.toContain('Close to what you wrote');
    fireEvent.click(within(card).getByRole('button', { name: SUGGEST_CARD_COPY.about }));
    await pass(50);
    expect(screen.getByText(SUGGEST_CARD_COPY.info(7)[0] as string)).toBeTruthy();
    expect(screen.getByText(SUGGEST_CARD_COPY.info(7)[1] as string)).toBeTruthy();
  });

  it('a finding’s title that holds markup stays words', async () => {
    const tricky = row('fnd_00000000000000d4', 'Invoices <img src=x onerror=alert(1)> by mail');
    start(() => found([{ id: tricky.id, near: 0.8 }]), {
      others: (call) => (call.kind === 'workflowFindingsList' ? ok({ kind: 'findings', findings: [tricky] }) : null),
    });
    type(TYPED);
    await pass(600);
    expect(cards()[0]?.querySelector('img')).toBeNull();
    expect(titleOf(cards()[0])).toBe('Invoices <img src=x onerror=alert(1)> by mail');
  });

  it('a made finding, or one not in the list, is not offered', async () => {
    const made = row('fnd_00000000000000e5', 'Invoices, made already', { made: 'supplier-invoices' });
    start(
      () =>
        found([
          { id: 'fnd_00000000000000ff', near: 0.9 },
          { id: made.id, near: 0.85 },
        ]),
      { others: (call) => (call.kind === 'workflowFindingsList' ? ok({ kind: 'findings', findings: [made] }) : null) },
    );
    type(TYPED);
    await pass(600);
    expect(cards()).toHaveLength(0);
  });
});

describe('Use what was seen', () => {
  onTheirClock();

  /** The start page with the invoices offered; `opened` answers show and the write-up. */
  async function offered(others: (call: Call) => CliResult | Promise<CliResult> | null): Promise<Fake> {
    const fake = start(() => found([{ id: INVOICES.id, near: 0.8 }]), {
      others: others as (call: Call) => CliResult | null,
    });
    type(TYPED);
    await pass(600);
    expect(cards()).toHaveLength(1);
    return fake;
  }
  const use = () => within(cards()[0] as HTMLElement).getByRole('button', { name: SUGGEST_CARD_COPY.use });
  const kinds = (fake: Fake) =>
    fake.asked.filter((call) => call.kind !== 'workflowFind' && call.kind !== 'workflowFindingsList');

  it('reads show, then writes what was seen when none is kept, and gives the seed with findingId and typed', async () => {
    let shown: (result: CliResult) => void = () => undefined;
    const fake = await offered((call) =>
      call.kind === 'workflowFindingShow'
        ? new Promise<CliResult>((resolve) => {
            shown = resolve;
          })
        : call.kind === 'workflowFindingWriteup'
          ? ok({ kind: 'writeup', provider: 'claude', writeup: WRITEUP })
          : null,
    );
    fireEvent.click(use());
    await pass(10);
    // It spins while it reads, and stays a button the person sees: busy, never off.
    expect(use().getAttribute('aria-busy')).toBe('true');
    expect(use().hasAttribute('disabled')).toBe(false);
    expect(fake.onSeed).not.toHaveBeenCalled();
    await act(async () => {
      shown(ok({ kind: 'finding', finding: OPENED }));
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(kinds(fake)).toEqual([
      { kind: 'workflowFindingShow', workspace: 'acme', id: INVOICES.id },
      { kind: 'workflowFindingWriteup', workspace: 'acme', id: INVOICES.id },
    ]);
    expect(fake.onSeed).toHaveBeenCalledTimes(1);
    const [seed, workspace] = fake.onSeed.mock.calls[0] as [DiscoverSeedV1, string];
    expect(workspace).toBe('acme');
    expect(seed.findingId).toBe(INVOICES.id);
    expect(seed.typed).toBe(TYPED);
    expect(seed.writeup).toEqual(WRITEUP);
    expect(seed.title).toBe(INVOICES.title);
    // Its examples are the kept ones, by their refs; nothing to ask again with.
    expect(seed.request).toBeNull();
    expect(seed.examples.map((example) => [example.channel, example.sourceId])).toEqual([
      ['gmail', '18c2f0a1b2c3d4e5'],
    ]);
  });

  it('a kept write-up is used as it is: nothing is written again', async () => {
    const fake = await offered((call) =>
      call.kind === 'workflowFindingShow' ? ok({ kind: 'finding', finding: { ...OPENED, writeup: WRITEUP } }) : null,
    );
    fireEvent.click(use());
    await pass(10);
    expect(kinds(fake).map((call) => call.kind)).toEqual(['workflowFindingShow']);
    expect((fake.onSeed.mock.calls[0]?.[0] as DiscoverSeedV1 | undefined)?.writeup).toEqual(WRITEUP);
  });

  it('a write-up that couldn’t be made says so on the card, and Try again asks again', async () => {
    let fail = true;
    const fake = await offered((call) =>
      call.kind === 'workflowFindingShow'
        ? ok({ kind: 'finding', finding: OPENED })
        : call.kind === 'workflowFindingWriteup'
          ? ok(fail ? { kind: 'failed', code: 'TIMEOUT' } : { kind: 'writeup', provider: 'claude', writeup: WRITEUP })
          : null,
    );
    fireEvent.click(use());
    await pass(10);
    expect(fake.onSeed).not.toHaveBeenCalled();
    const card = cards()[0] as HTMLElement;
    expect(card.querySelector('[data-slot="suggest-failed"]')?.textContent).toBe(SUGGEST_CARD_COPY.couldntWrite);
    fail = false;
    fireEvent.click(within(card).getByRole('button', { name: SUGGEST_CARD_COPY.tryAgain }));
    await pass(10);
    expect(kinds(fake).filter((call) => call.kind === 'workflowFindingWriteup')).toHaveLength(2);
    expect(fake.onSeed).toHaveBeenCalledTimes(1);
  });

  it('a finding gone meanwhile leaves the card, and gives nothing', async () => {
    const fake = await offered((call) => (call.kind === 'workflowFindingShow' ? ok({ kind: 'missing' }) : null));
    fireEvent.click(use());
    await pass(10);
    expect(cards()).toHaveLength(0);
    expect(fake.onSeed).not.toHaveBeenCalled();
  });
});

describe('in the editor', () => {
  beforeAll(polyfillCanvas);
  beforeEach(() => {
    forgetConversations();
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    localStorage.setItem(ADOPT_ANSWERED_KEY, 'yes');
    localStorage.setItem(EVENTS_ADOPT_ANSWERED_KEY, 'yes');
  });
  afterEach(() => {
    cleanup();
    try {
      globalThis.localStorage?.clear();
    } catch {
      // A storage the test's window refuses has nothing to clear.
    }
  });

  /** One workspace, Acme, whose Describe it drafts with your Claude. */
  const TENANTS = [
    {
      word: 'acme',
      label: 'Acme',
      implied: false,
      hasProfile: false,
      accounts: [
        { name: 'acme/slack', id: 'acme/slack', platform: 'slack' },
        { name: 'acme/gmail', id: 'ibx_ACME', platform: 'gmail' },
      ],
      jobs: { describe: 'claude' },
    },
  ];

  /** The designer's fake service with an event service that keeps findings: the invoices one, written up. */
  function keptService(fixtures: Partial<Record<Call['kind'], Fixture>> = {}) {
    const fake = workflowService(undefined, {
      version: (call: Call) => (call.kind === 'version' && call.product === 'events-daemon' ? '0.37.0' : '0.33.0'),
      tenantsList: TENANTS,
      eventsAiList: { accounts: [{ id: 'claude', kind: 'subscription', hasCredential: null, in: ['acme'] }] },
      tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
      eventsTenantAdopt: { dryRun: true, aiAccounts: [], offers: [], jobs: [], linear: null },
      workflowFind: {
        kind: 'found',
        mode: 'meaning',
        note: null,
        workflows: [],
        findings: [{ id: INVOICES.id, near: 0.8 }],
      },
      workflowFindingsList: { kind: 'findings', findings: [INVOICES] },
      workflowFindingShow: { kind: 'finding', finding: { ...OPENED, writeup: WRITEUP } },
      workflowFindingMade: (call: Call) => ({
        kind: 'done',
        id: (call as Extract<Call, { kind: 'workflowFindingMade' }>).id,
        changed: true,
      }),
      workflowFindingRemove: (call: Call) => ({
        kind: 'done',
        id: (call as Extract<Call, { kind: 'workflowFindingRemove' }>).id,
        changed: true,
      }),
      eventsWorkflowCasesList: (call: Call) => ({
        ruleId: (call as Extract<Call, { kind: 'eventsWorkflowCasesList' }>).ruleId,
        cases: [],
      }),
      ...fixtures,
    });
    fake.bridge.installation = async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' });
    return fake;
  }

  const LONG = { timeout: 15_000 };

  async function cardIn(editor: HTMLElement): Promise<HTMLElement> {
    return waitFor(() => {
      const found = editor.querySelector<HTMLElement>('[data-slot="describe-suggest"]');
      if (found === null) throw new Error('no card yet');
      return found;
    }, LONG);
  }

  async function seenIn(editor: HTMLElement): Promise<HTMLElement> {
    return waitFor(() => {
      const found = editor.querySelector<HTMLElement>('[data-slot="what-was-seen"]');
      if (found === null) throw new Error('no What was seen yet');
      return found;
    }, LONG);
  }

  it(
    'Use what was seen opens What was seen with You wrote; Back keeps the words; Start sends them first',
    DESIGNER_SLOW,
    async () => {
      const fake = keptService();
      const streams = holdStreams(fake.bridge);
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await newWorkflow();
      fireEvent.change(within(editor).getByRole('textbox', { name: START_COPY.wordsLabel }), {
        target: { value: TYPED },
      });
      fireEvent.click(within(await cardIn(editor)).getByRole('button', { name: SUGGEST_CARD_COPY.use }));
      let seen = await seenIn(editor);
      expect(seen.querySelector('[data-slot="writeup-typed"]')?.textContent).toBe(TYPED);
      expect(fake.calls('workflowFindingShow')).toEqual([
        { kind: 'workflowFindingShow', workspace: 'acme', id: INVOICES.id },
      ]);
      // Back: the start page, with the person's words in the box.
      fireEvent.click(within(seen).getByRole('button', { name: WRITEUP_COPY.back }));
      const box = await within(editor).findByRole('textbox', { name: START_COPY.wordsLabel }, LONG);
      expect((box as HTMLTextAreaElement).value).toBe(TYPED);
      // Again, then Start: their words first, then the write-up.
      fireEvent.click(within(await cardIn(editor)).getByRole('button', { name: SUGGEST_CARD_COPY.use }));
      seen = await seenIn(editor);
      fireEvent.click(within(seen).getByRole('button', { name: WRITEUP_COPY.start }));
      const turn = await streams.turn(1);
      expect(turn.request.words.startsWith(`${TYPED}\n\n${WRITEUP_LINE}\n`)).toBe(true);
      expect(turn.call).toMatchObject({ kind: 'eventsWorkflowDescribe', tenant: 'acme' });
      // Nothing is made of the finding until the workflow is saved.
      expect(fake.calls('workflowFindingMade')).toEqual([]);
      const draft = { ...REMINDERS, ruleId: 'supplier-invoices' };
      await turn.answer({
        status: 'ok',
        exit: 0,
        data: { ...v037, text: printRuleText(draft), say: 'Drafted.', questions: [], highlight: [] },
      });
      // Its first save, a draft, makes it: once, in the workspace it is kept in, naming the workflow.
      const save = (await within(editor).findByRole('button', { name: 'Save draft' }, LONG)) as HTMLButtonElement;
      await waitFor(() => expect(save.disabled).toBe(false), LONG);
      fireEvent.click(save);
      await nameIt('supplier-invoices');
      await waitFor(() => expect(fake.calls('workflowFindingMade')).toHaveLength(1), LONG);
      expect(fake.calls('workflowFindingMade')).toEqual([
        { kind: 'workflowFindingMade', workspace: 'acme', id: INVOICES.id, ruleId: 'supplier-invoices' },
      ]);
      // Its one message is mail, and the draft watches Slack: nothing of it waits, so its record goes, after made.
      await waitFor(() => expect(fake.calls('workflowFindingRemove')).toHaveLength(1), LONG);
      expect(fake.calls('workflowFindingRemove')).toEqual([
        { kind: 'workflowFindingRemove', workspace: 'acme', id: INVOICES.id },
      ]);
      const kinds = fake.bridge.calls.map((call) => (call.args as { kind?: string } | null)?.kind);
      expect(kinds.indexOf('workflowFindingMade')).toBeLessThan(kinds.indexOf('workflowFindingRemove'));
    },
  );

  it('a Describe it cancelled after Use what was seen makes nothing', DESIGNER_SLOW, async () => {
    const fake = keptService();
    holdStreams(fake.bridge);
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await newWorkflow();
    fireEvent.change(within(editor).getByRole('textbox', { name: START_COPY.wordsLabel }), {
      target: { value: TYPED },
    });
    fireEvent.click(within(await cardIn(editor)).getByRole('button', { name: SUGGEST_CARD_COPY.use }));
    await seenIn(editor);
    fireEvent.click(within(editor).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'New workflow' })).toBeNull(), LONG);
    expect(fake.calls('workflowFindingMade')).toEqual([]);
    expect(fake.calls('workflowFindingRemove')).toEqual([]);
  });
});
