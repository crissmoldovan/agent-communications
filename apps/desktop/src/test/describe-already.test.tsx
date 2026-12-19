/*
 * Describe it says "You already have this" (board `describe-already.html`, the owner 2026-12-04): while the person
 * writes, a workflow they already have, close to their words, is offered as one card — by meaning when `workflow find`
 * answers by meaning, else by words past a high bar. It wins over Discover's card. Open it sets the words beside it in
 * Is it the same?: Back keeps the words, It's different sets it aside, Make a variation and It's the same leave with
 * them. Every name and workflow here is made up; nothing is sent anywhere.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import type { Bridge, Call, CliResult, KeptFindingRowV1 } from '../ipc.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import {
  type HaveWorkflow,
  haveText,
  sayingWords,
  stepsInOrder,
  variationId,
  WORDS_LEAST,
  WORDS_NEAR,
  wordsNear,
} from '../screens/workflows/conversation/already.ts';
import { ALREADY_COPY, START_COPY, SUGGEST_CARD_COPY } from '../screens/workflows/conversation/copy.ts';
import { type AlreadyHave, DescribeStart } from '../screens/workflows/conversation/Start.tsx';
import { type Conversation, forgetConversations } from '../screens/workflows/conversation/use-conversation.ts';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, newWorkflow, polyfillCanvas, REMINDERS, workflowService } from './workflow-bridge.ts';

const NOW = Date.parse('2026-12-04T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;

/** Supplier invoices, as the board draws it: a mail comes in, a Linear issue is made, the person is told. */
const INVOICES_DOC: JsonObject = {
  ...(REMINDERS as JsonObject),
  ruleId: 'supplier-invoices',
  version: 3,
  flow: {
    flowVersion: 1,
    start: 'check',
    steps: {
      tell: { kind: 'notify', text: 'A supplier invoice came in', next: {} },
      check: { kind: 'condition', when: { path: '/text', op: 'exists' }, next: { yes: 'tell' } },
    },
    limits: (REMINDERS as { flow: { limits: JsonObject } }).flow.limits,
  },
};

const INVOICES: HaveWorkflow = {
  id: 'supplier-invoices',
  status: 'on',
  version: 3,
  document: INVOICES_DOC,
  summary: null,
  lastRun: NOW - 3 * HOUR,
  steps: stepsInOrder(INVOICES_DOC),
};

const TYPED = 'When a supplier invoice came in, tell me on Slack';
/** Close by words to `INVOICES`: every saying word is in its name or its steps. */
const CLOSE_WORDS = 'supplier invoices: tell me a supplier invoice came in';

let boundary = 0;
const env = (text: string, field = 'finding-title') => {
  boundary += 1;
  return `<untrusted-content boundary="A${boundary}" field="${field}">\n${text}\n</untrusted-content boundary="A${boundary}">`;
};

const FINDING: KeptFindingRowV1 = {
  id: 'fnd_00000000000000a1',
  title: env('A supplier invoice came in by mail'),
  source: 'mail',
  place: env('ana@acme.example', 'place'),
  count: 7,
  last: new Date(NOW - 72 * HOUR).toISOString(),
  firstFoundAt: new Date(NOW - 240 * HOUR).toISOString(),
  foundAt: new Date(NOW - 240 * HOUR).toISOString(),
  mark: null,
  made: null,
};

const ok = (data: unknown): CliResult => ({ status: 'ok', exit: 0, data });
const found = (
  workflows: { id: string; near: number | null }[],
  findings: { id: string; near: number | null }[] = [],
  mode: 'meaning' | 'words' = 'meaning',
) => ok({ kind: 'found', mode, note: mode === 'words' ? 'not-running' : null, workflows, findings });

describe('matching by words, past a high bar', () => {
  it('counts only words that say something, three letters or more', () => {
    expect(sayingWords('When a supplier emails the invoice, put it in a queue')).toEqual([
      'supplier',
      'emails',
      'invoice',
      'queue',
    ]);
  });

  it('is close only when most of what was written matches, and at least four words do', () => {
    expect(WORDS_NEAR).toBe(0.8);
    expect(WORDS_LEAST).toBe(4);
    const text = haveText(INVOICES);
    expect(wordsNear(CLOSE_WORDS, text)).toBeGreaterThanOrEqual(WORDS_NEAR);
    // Shares words, but not most of them: not close.
    expect(wordsNear('supplier invoice reminders for the finance team on Linear every Monday', text)).toBeLessThan(
      WORDS_NEAR,
    );
    // All match, but only three: under the least.
    expect(wordsNear('supplier invoice tell', text)).toBe(0);
  });

  it('takes a word and its longer form as the same, but not a short start', () => {
    expect(wordsNear('invoices suppliers telling came', 'invoice supplier tell came')).toBe(1);
    // "car" is under four letters: it doesn't match "card".
    expect(wordsNear('car payment reminder monthly', 'card payment reminder monthly')).toBe(0);
  });
});

describe('the variation and the steps', () => {
  it('names a variation by its workflow, never one taken, and keeps it a name', () => {
    expect(variationId('supplier-invoices', new Set())).toBe('supplier-invoices-variation');
    expect(variationId('supplier-invoices', new Set(['supplier-invoices-variation']))).toBe(
      'supplier-invoices-variation-2',
    );
    const long = 'a'.repeat(128);
    expect(variationId(long, new Set())).toHaveLength(128);
    expect(variationId(long, new Set()).endsWith('-variation')).toBe(true);
  });

  it('lists the steps in the order they run', () => {
    expect(INVOICES.steps.map((step) => step.id)).toEqual(['check', 'tell']);
  });
});

/** The parts of a conversation the start page reads: nothing runs, and Start's send is only counted. */
function talk(send: ReturnType<typeof vi.fn>): Conversation {
  return {
    provider: 'claude-cli',
    setProvider: () => undefined,
    lookupsOff: [],
    setLookup: () => undefined,
    offered: null,
    tenant: 'acme',
    running: false,
    send,
  } as unknown as Conversation;
}

interface Fake {
  readonly asked: Call[];
  readonly send: ReturnType<typeof vi.fn>;
  readonly onSame: ReturnType<typeof vi.fn>;
  readonly onVariation: ReturnType<typeof vi.fn>;
}

/** The start page with `INVOICES` had; `find` answers `workflow find`, or none is asked when null. */
function start(find: ((call: Call) => CliResult) | null): Fake {
  const asked: Call[] = [];
  const bridge = {
    cli: async (call: Call) => {
      asked.push(call);
      if (call.kind === 'workflowFind' && find !== null) return find(call);
      if (call.kind === 'workflowFindingsList') return ok({ kind: 'findings', findings: [FINDING] });
      return { status: 'failed', exit: 1, code: 'APP_NOT_BUILT', message: `nothing answers ${call.kind}`, hint: null };
    },
  } as unknown as Bridge;
  const send = vi.fn();
  const onSame = vi.fn();
  const onVariation = vi.fn();
  const already: AlreadyHave = { workflows: [INVOICES], names: new Map(), onSame, onVariation };
  render(
    <BridgeProvider bridge={bridge}>
      <DescribeStart
        talk={talk(send)}
        accounts={[]}
        onScratch={() => undefined}
        workspace="Acme"
        onSeed={() => undefined}
        findings={find !== null}
        already={already}
      />
    </BridgeProvider>,
  );
  return { asked, send, onSame, onVariation };
}

function type(words: string): void {
  fireEvent.change(screen.getByRole('textbox', { name: START_COPY.wordsLabel }), { target: { value: words } });
}

async function pass(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Presses Start and lets its check answer. */
async function pressStart(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: START_COPY.start }));
  await pass(0);
}

const peekPage = () => document.querySelector<HTMLElement>('[data-slot="describe-peek"]');
const foundCards = () => [...document.querySelectorAll<HTMLElement>('[data-slot="describe-suggest"]')];

describe('You already have this, when Start is pressed', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('nothing is offered while typing; Start finds it by meaning and sets the words beside it', async () => {
    const fake = start(() => found([{ id: INVOICES.id, near: 0.72 }]));
    type(TYPED);
    await pass(600);
    expect(peekPage()).toBeNull();
    expect(document.querySelector('[data-slot="describe-already"]')).toBeNull();
    await pressStart();
    expect(fake.send).not.toHaveBeenCalled();
    const peek = peekPage() as HTMLElement;
    expect(within(peek).getByRole('heading', { name: ALREADY_COPY.heading })).toBeTruthy();
    expect(within(peek).getByRole('region', { name: ALREADY_COPY.youWrote }).textContent).toContain(TYPED);
    const have = within(peek).getByRole('region', { name: ALREADY_COPY.youHave });
    expect(have.textContent).toContain('supplier-invoices');
    expect(have.textContent).toContain('version 3');
    expect(have.textContent).toContain('On');
    expect([...have.querySelectorAll('[data-step]')].map((each) => each.getAttribute('data-step'))).toEqual([
      'check',
      'tell',
    ]);
    // The choices, at the top right, Use this one the main one.
    const actions = peek.querySelector('[data-slot="peek-actions"]') as HTMLElement;
    expect(
      within(actions)
        .getAllByRole('button')
        .map((each) => each.textContent),
    ).toEqual([ALREADY_COPY.back, ALREADY_COPY.different, ALREADY_COPY.variation, ALREADY_COPY.same]);
  });

  it('by meaning, nothing under 0.6: Start goes on', async () => {
    const fake = start(() => found([{ id: INVOICES.id, near: 0.59 }]));
    type(TYPED);
    await pressStart();
    expect(peekPage()).toBeNull();
    expect(fake.send).toHaveBeenCalledTimes(1);
  });

  it('by words when find answers by words: close words find it, others don’t', async () => {
    const fake = start(() => found([], [], 'words'));
    // The same idea in other words: words alone can't tell, so Start goes on.
    type('When a vendor emails a bill, open a ticket for the finance team');
    await pressStart();
    expect(fake.asked.some((call) => call.kind === 'workflowFind')).toBe(true);
    expect(peekPage()).toBeNull();
    expect(fake.send).toHaveBeenCalledTimes(1);
  });

  it('by words with no find to ask (no kept findings): still found past the bar', async () => {
    const fake = start(null);
    type(CLOSE_WORDS);
    await pressStart();
    expect(fake.send).not.toHaveBeenCalled();
    expect(peekPage()).not.toBeNull();
  });

  it('a finding whose title holds the words is still offered while typing', async () => {
    const fake = start(() => found([], [], 'words'));
    type('a supplier invoice came in by mail');
    await pass(600);
    // "supplier invoice came mail": the finding's title holds all four.
    expect(fake.asked.filter((call) => call.kind === 'workflowFindingsList')).toHaveLength(1);
    expect(foundCards()).toHaveLength(1);
    expect(within(foundCards()[0] as HTMLElement).getByRole('button', { name: SUGGEST_CARD_COPY.use })).toBeTruthy();
  });

  it('Back keeps the words; Start checks again', async () => {
    const fake = start(() => found([{ id: INVOICES.id, near: 0.72 }]));
    type(TYPED);
    await pressStart();
    fireEvent.click(screen.getByRole('button', { name: ALREADY_COPY.back }));
    expect((screen.getByRole('textbox', { name: START_COPY.wordsLabel }) as HTMLTextAreaElement).value).toBe(TYPED);
    await pressStart();
    expect(peekPage()).not.toBeNull();
    expect(fake.send).not.toHaveBeenCalled();
  });

  it('Build a new one goes on with Start, and the workflow isn’t offered again here', async () => {
    const fake = start(() => found([{ id: INVOICES.id, near: 0.72 }]));
    type(TYPED);
    await pressStart();
    fireEvent.click(screen.getByRole('button', { name: ALREADY_COPY.different }));
    expect(fake.send).toHaveBeenCalledTimes(1);
    expect(fake.send.mock.calls[0]?.[0]).toMatchObject({ kind: 'message', text: TYPED });
  });

  it('Make a variation and Use this one leave with the workflow and the words', async () => {
    const fake = start(() => found([{ id: INVOICES.id, near: 0.72 }]));
    type(TYPED);
    await pressStart();
    fireEvent.click(screen.getByRole('button', { name: ALREADY_COPY.variation }));
    expect(fake.onVariation).toHaveBeenCalledWith('supplier-invoices', TYPED);
    fireEvent.click(screen.getByRole('button', { name: ALREADY_COPY.same }));
    expect(fake.onSame).toHaveBeenCalledWith('supplier-invoices', TYPED);
    expect(fake.send).not.toHaveBeenCalled();
  });
});

describe('You already have this, in Workflows', () => {
  beforeAll(() => {
    polyfillCanvas();
  });
  beforeEach(() => {
    forgetConversations();
  });
  afterEach(() => {
    cleanup();
    try {
      globalThis.localStorage?.clear();
    } catch {
      // A storage the test's window refuses has nothing to clear.
    }
  });

  const LONG = { timeout: 15_000 };
  // The reminders workflow's own words: its name and its step that tells you "Time to look at it again".
  const LIKE_REMINDERS = 'reminders: time to look at it again';

  /** Presses Start and waits for You already have this. */
  async function haveIn(editor: HTMLElement): Promise<HTMLElement> {
    fireEvent.click(within(editor).getByRole('button', { name: START_COPY.start }));
    return waitFor(() => {
      const page = editor.querySelector<HTMLElement>('[data-slot="describe-peek"]');
      if (page === null) throw new Error('not yet');
      return page;
    }, LONG);
  }

  it('Use this one opens the workflow; Undo brings Describe it back with the words', DESIGNER_SLOW, async () => {
    const fake = workflowService();
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await newWorkflow();
    fireEvent.change(within(editor).getByRole('textbox', { name: START_COPY.wordsLabel }), {
      target: { value: LIKE_REMINDERS },
    });
    const page = await haveIn(editor);
    expect(within(page).getByRole('region', { name: ALREADY_COPY.youHave }).textContent).toContain('reminders');
    fireEvent.click(within(page).getByRole('button', { name: ALREADY_COPY.same }));
    // The workflow's page, and nothing saved.
    await screen.findByRole('region', { name: 'Workflow reminders' }, LONG);
    expect([...fake.calls('eventsRuleCreate'), ...fake.calls('eventsRuleUpdate')]).toEqual([]);
    const undo = await screen.findByRole('button', { name: ALREADY_COPY.undo }, LONG);
    expect(screen.getByText(ALREADY_COPY.dropped)).toBeTruthy();
    fireEvent.click(undo);
    const again = await screen.findByRole('region', { name: 'New workflow' }, LONG);
    const box = await within(again).findByRole('textbox', { name: START_COPY.wordsLabel }, LONG);
    expect((box as HTMLTextAreaElement).value).toBe(LIKE_REMINDERS);
  });

  it(
    'Make a variation opens an unsaved copy, the original kept, the words waiting in Describe it',
    DESIGNER_SLOW,
    async () => {
      const fake = workflowService();
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await newWorkflow();
      fireEvent.change(within(editor).getByRole('textbox', { name: START_COPY.wordsLabel }), {
        target: { value: LIKE_REMINDERS },
      });
      fireEvent.click(within(await haveIn(editor)).getByRole('button', { name: ALREADY_COPY.variation }));
      const copy = await waitFor(() => {
        const line = document.querySelector<HTMLElement>('[data-slot="variation-of"]');
        if (line === null) throw new Error('no copy yet');
        return line;
      }, LONG);
      expect(copy.textContent).toContain(ALREADY_COPY.copyOf('reminders'));
      expect(copy.textContent).toContain(ALREADY_COPY.staysAsItIs('reminders'));
      // The words wait in Describe it's box, not sent.
      await waitFor(() => {
        const boxes = [...document.querySelectorAll<HTMLTextAreaElement>('textarea')];
        expect(boxes.some((each) => each.value === LIKE_REMINDERS)).toBe(true);
      }, LONG);
      expect(fake.calls('eventsWorkflowDescribe')).toEqual([]);
      expect([...fake.calls('eventsRuleCreate'), ...fake.calls('eventsRuleUpdate')]).toEqual([]);
    },
  );
});
