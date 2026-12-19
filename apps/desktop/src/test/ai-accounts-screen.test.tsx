/*
 * AI accounts (design 2026-11-06-workspaces WS8 to WS13, WS27, WS28, §9; boards `AiAccounts`, `WorkspaceTakeOut`, `Workspace`):
 * what each workspace may use and what stops. All made up: acme and northwind are nobody's, and each key is a fake.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import judgesContract from '../../../../packages/events-daemon/test/fixtures/judges/desktop-contract-judges-v1.json';
import { BridgeProvider } from '../bridge-context.tsx';
import { JOURNEY_COPY } from '../components/Journey.tsx';
import { AppDataProvider } from '../data.tsx';
import { SLOW_AGAIN_MS } from '../hooks/use-call.ts';
import type { AiSignInOutcome, Call, CliResult } from '../ipc.ts';
import { NavigationProvider } from '../navigation.tsx';
import { ANALYSE_COPY } from '../rule-editor/copy.ts';
import { SIGN_IN_HERE_COPY } from '../screens/accounts/sign-in-here.tsx';
import { RuleAnalyse } from '../screens/events/RuleAnalyse.tsx';
import { ADD_AI_COPY } from '../screens/tenant/AddAiAccount.tsx';
import {
  ADOPT_ANSWERED_KEY,
  ADOPT_COPY,
  ADOPT_HELP,
  EVENTS_ADOPT_ANSWERED_KEY,
} from '../screens/tenant/AdoptSheet.tsx';
import { AI_ACCOUNTS_COPY, AI_ACCOUNTS_HELP } from '../screens/tenant/AiAccounts.tsx';
import { AI_PART_COPY } from '../screens/tenant/AiPart.tsx';
import { TAKE_OUT_COPY } from '../screens/tenant/TakeOutSheet.tsx';
import { WORKSPACE_COPY } from '../screens/tenant/WorkspacePage.tsx';
import { aiEnabledIn, readAiAccountList, readStopping, TENANT_VIEW_KEY } from '../tenants.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge, failed } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));

const SLOW = { timeout: 30_000 };
const KEY = 'fake-key';
const _FRESH = (judgesContract as unknown as { vectors: { name: string; kinds: unknown[] }[] }).vectors.find(
  (vector) => vector.name === 'fresh',
) ?? { kinds: [] };

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme',
    implied: false,
    hasProfile: false,
    accounts: [{ name: 'acme/gmail', id: 'ibx_ACME', platform: 'gmail' }],
    jobs: { describe: 'openrouter' },
  },
  {
    word: 'northwind',
    label: 'northwind',
    implied: true,
    hasProfile: false,
    accounts: [{ name: 'northwind/gmail', id: 'ibx_NORTHWIND', platform: 'gmail' }],
    jobs: {},
  },
  { word: 'personal', label: 'Personal', implied: true, hasProfile: false, accounts: [], jobs: {} },
];

type Account = { id: string; kind: string; hasCredential: boolean | null; in: 'all' | string[] };

const ACCOUNTS: readonly Account[] = [
  { id: 'claude', kind: 'subscription', hasCredential: null, in: ['acme'] },
  { id: 'codex', kind: 'subscription', hasCredential: null, in: [] },
  { id: 'typesafe', kind: 'key', hasCredential: false, in: [] },
  { id: 'openrouter', kind: 'key', hasCredential: true, in: ['acme', 'northwind'] },
  { id: 'vercel', kind: 'key', hasCredential: false, in: [] },
  { id: 'openai', kind: 'key', hasCredential: false, in: [] },
  { id: 'anthropic', kind: 'key', hasCredential: true, in: [] },
  { id: 'ollama', kind: 'local', hasCredential: null, in: [] },
  // Hidden while dormant: the event service never lists it, and if it did the app would pass it over.
  { id: 'laya', kind: 'local', hasCredential: null, in: [] },
];

/** `ai list`: with `--check`, each program's own answer. */
function listOf(accounts: readonly Account[], call: Call) {
  const checked = call.kind === 'eventsAiList' && call.check === true;
  return {
    accounts: accounts.map((account) =>
      checked && account.hasCredential === null ? { ...account, hasCredential: account.id === 'claude' } : account,
    ),
  };
}

const usesOf = (...ruleIds: string[]) => ({
  account: 'openrouter',
  workflows: ruleIds.map((ruleId) => ({
    ruleId,
    version: 1,
    tenant: 'acme',
    uses: [{ via: 'judge', step: 'triage' }],
  })),
});

function bridgeWith(
  options: { accounts?: readonly Account[]; uses?: unknown; overrides?: Partial<Record<Call['kind'], unknown>> } = {},
): FakeBridge {
  const accounts = options.accounts ?? ACCOUNTS;
  return createFakeBridge({ installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) }, {
    version: '0.37.0',
    tenantsList: TENANTS,
    tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
    eventsTenantAdopt: { dryRun: true, aiAccounts: [], offers: [], jobs: [], linear: null },
    eventsAiList: (call: Call) => listOf(accounts, call),
    eventsAiUses: options.uses ?? usesOf(),
    eventsAiEnable: { id: 'openrouter', in: 'all' },
    eventsAiDisable: { id: 'openrouter', in: ['northwind'] },
    tenantJobs: TENANTS[0],
    judgesList: [],
    judgeLocalStatus: {
      state: 'nothing-answering',
      address: 'http://127.0.0.1:11434',
      model: 'nimble',
      version: null,
      minimumVersion: '0.35.0',
    },
    judgeRoutes: ROUTES_HOSTED,
    providerKeyRemove: { provider: 'openrouter', hasKey: false, judges: 0 },
    accounts: (call: Call) => (call.kind === 'accounts' && call.product === 'resend' ? { accounts: [] } : []),
    ...options.overrides,
  } as Parameters<typeof createFakeBridge>[1]);
}

const ROUTES_HOSTED = {
  routes: [
    {
      id: 'jev-1.14-openrouter',
      family: 'jev',
      modelName: 'Jev 1.14',
      kind: 'typesafe',
      provider: 'openrouter',
      aiAccount: 'openrouter',
      routeName: 'OpenRouter',
      host: 'openrouter.ai',
      model: 'typesafe/jev-1.14',
      destination: 'Sent to OpenRouter.',
      keeps: [],
    },
    {
      id: 'jev-1.14-typesafe',
      family: 'jev',
      modelName: 'Jev 1.14',
      kind: 'typesafe',
      provider: 'typesafe',
      aiAccount: 'typesafe',
      routeName: 'TypeSafe',
      host: 'api.typesafe.ai',
      model: 'typesafe/jev-1.14',
      destination: 'Sent to TypeSafe.',
      keeps: [],
    },
  ],
};

/** A job's line in a workspace's AI part, once its reads have answered (board `ai-journeys`). */
const jobLine = (job: string): Promise<HTMLElement> =>
  waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-job="${job}"]`);
    if (found?.querySelector('[data-slot="job-runs-on"]') == null) throw new Error(`no ${job} line yet`);
    return found;
  }, SLOW);

const cliCalls = (bridge: FakeBridge): Call[] =>
  bridge.calls.filter((call) => call.command === 'cli').map((call) => call.args as Call);
const callsOf = (bridge: FakeBridge, kind: Call['kind']) => cliCalls(bridge).filter((call) => call.kind === kind);

const isCheck = (call: Call): boolean => call.kind === 'eventsAiList' && call.check === true;
const checksOf = (bridge: FakeBridge): number => callsOf(bridge, 'eventsAiList').filter(isCheck).length;

/** `ai list --check` answers as `answer` says while the plain read works; `null` lets it answer as it would. */
function checkAnswers(bridge: FakeBridge, answer: () => CliResult | Promise<CliResult | null> | null): void {
  const { cli } = bridge;
  bridge.cli = async (call) => {
    const given = await cli(call);
    return isCheck(call) ? ((await answer()) ?? given) : given;
  };
}

/** Picks one part of a workspace's page from its rail: only that part is shown (sub-navigation design). */
async function showPart(name: string): Promise<void> {
  const rail = await screen.findByRole('navigation', { name: WORKSPACE_COPY.rail }, SLOW);
  fireEvent.click(within(rail).getByRole('button', { name: new RegExp(`^${name}`, 'u') }));
}

/**
 * An AI account's page (board `ai-accounts.html`: a list beside the account), by its id: opened from its row in the list
 * first, back to the list from another account's page where one shows at a time.
 */
async function rowOf(id: string): Promise<HTMLElement> {
  const open = document.querySelector<HTMLElement>(`[data-tenant-row="${id}"]`);
  if (open !== null) return open;
  if (document.querySelector('[data-tenant-row]') !== null) {
    const back = screen.queryByRole('button', { name: 'Back' });
    if (back !== null) fireEvent.click(back);
  }
  const item = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-ai-row="${id}"] button`);
    if (found === null) throw new Error(`no row ${id}`);
    return found;
  }, SLOW);
  fireEvent.click(item);
  return waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-tenant-row="${id}"]`);
    if (found === null) throw new Error(`no page ${id}`);
    return found;
  }, SLOW);
}

const shows = (id: string, words: string) =>
  waitFor(async () => expect((await rowOf(id)).textContent).toContain(words), SLOW);

async function pressMenu(row: HTMLElement, label: string, item: string) {
  fireEvent.click(within(row).getByRole('button', { name: label }));
  fireEvent.click(await screen.findByRole('menuitem', { name: item }, SLOW));
}

beforeEach(() => {
  platform.mac = true;
  localStorage.removeItem(TENANT_VIEW_KEY);
  localStorage.setItem(ADOPT_ANSWERED_KEY, 'yes');
  localStorage.setItem(EVENTS_ADOPT_ANSWERED_KEY, 'yes');
});

describe('what the app reads', () => {
  it('reads a list that names Laya, hiding it, and reads what can’t be read as enabled nowhere', () => {
    const read = readAiAccountList({
      accounts: [
        { id: 'laya', kind: 'local', hasCredential: null, in: 'all' },
        { id: 'claude', kind: 'subscription', hasCredential: true, in: 'all' },
        { id: 'codex', kind: 'subscription', hasCredential: null, in: 'everywhere' },
      ],
    });
    expect(read?.map((each) => each.id)).toEqual(['claude', 'codex']);
    expect(aiEnabledIn(read?.[0], 'acme')).toBe(true);
    expect(read?.[1]?.in).toEqual([]);
    expect(aiEnabledIn(read?.[1], 'acme')).toBe(false);
    expect(readAiAccountList([])).toBeNull();
  });

  it('reads what stops', () => {
    expect(readStopping(usesOf('invoices'))?.[0]).toEqual({
      ruleId: 'invoices',
      tenant: 'acme',
      uses: [{ via: 'judge', step: 'triage' }],
    });
    expect(readStopping({})).toBeNull();
  });
});

describe('the AI accounts page', () => {
  it(
    'an account’s page: its name, its state, its actions, and Used in, each workspace that may use it (L3)',
    SLOW,
    async () => {
      renderApp(bridgeWith(), { screen: 'ai-accounts' });
      const openrouter = await rowOf('openrouter');
      // Nothing here chooses where it is used: each workspace does, in its AI part (S2).
      expect(within(openrouter).queryByRole('button', { name: /^Available in/u })).toBeNull();
      expect(screen.queryByRole('checkbox')).toBeNull();
      const used = within(openrouter).getByRole('region', { name: AI_ACCOUNTS_COPY.usedIn });
      await waitFor(() => expect(used.querySelector('[data-used-in="acme"]')?.textContent).toContain('Describe it'));
      expect(used.querySelector('[data-used-in="northwind"]')?.textContent).toContain(AI_ACCOUNTS_COPY.allowed);
      expect(used.querySelector('[data-used-in="personal"]')).toBeNull();
      // Its line in the list says what it is and where it is used.
      expect(document.querySelector('[data-ai-row="openrouter"]')?.textContent).toContain(
        `${AI_ACCOUNTS_COPY.keyKind} · ${AI_ACCOUNTS_COPY.usedInWhere('Acme and northwind')}`,
      );
      expect((await rowOf('anthropic')).textContent).toContain(AI_ACCOUNTS_COPY.usedNowhere);
      // The sidebar's This Mac says whose they are: no chip beside the title says it again.
      expect(screen.queryByText('This Mac, for every workspace')).toBeNull();
      expect(AI_ACCOUNTS_HELP.what.join(' ')).toContain('the workspace’s settings → AI');
    },
  );

  it(
    'the list holds what is added: a key with none is offered by + Add, with no hint words (screen text T1)',
    SLOW,
    async () => {
      renderApp(bridgeWith(), { screen: 'ai-accounts' });
      await rowOf('claude');
      for (const id of ['typesafe', 'vercel', 'openai'])
        expect(document.querySelector(`[data-ai-row="${id}"]`)).toBeNull();
      expect(document.body.textContent).not.toContain('Set it up first');
      // The program's own answer, once it has given one: Codex says it isn't signed in.
      await waitFor(
        async () => expect((await rowOf('codex')).textContent).toContain(AI_ACCOUNTS_COPY.notSignedIn),
        SLOW,
      );
      expect((await rowOf('claude')).textContent).toContain(AI_ACCOUNTS_COPY.signedIn);
    },
  );

  it('asks each program only by `ai list --check`, and Check this Mac again asks again', SLOW, async () => {
    const bridge = bridgeWith();
    renderApp(bridge, { screen: 'ai-accounts' });
    await rowOf('claude');
    await waitFor(() => expect(callsOf(bridge, 'eventsAiList')).toContainEqual({ kind: 'eventsAiList', check: true }));
    const before = callsOf(bridge, 'eventsAiList').length;
    fireEvent.click(screen.getByRole('button', { name: AI_ACCOUNTS_COPY.checkAgain }));
    await waitFor(() => expect(callsOf(bridge, 'eventsAiList').length).toBeGreaterThan(before));
    expect(await screen.findByText(AI_ACCOUNTS_COPY.checked, {}, SLOW)).toBeTruthy();
  });

  it('Used in’s Open › opens that workspace at its AI part', SLOW, async () => {
    renderApp(bridgeWith(), { screen: 'ai-accounts' });
    const used = within(await rowOf('openrouter')).getByRole('region', { name: AI_ACCOUNTS_COPY.usedIn });
    const acme = await waitFor(() => {
      const found = used.querySelector<HTMLElement>('[data-used-in="acme"]');
      if (found === null) throw new Error('no Acme line');
      return found;
    }, SLOW);
    fireEvent.click(within(acme).getByRole('button', { name: AI_ACCOUNTS_COPY.open }));
    await screen.findByRole('heading', { level: 1, name: 'Acme' }, SLOW);
    expect(await screen.findByRole('region', { name: WORKSPACE_COPY.ai }, SLOW)).toBeTruthy();
  });

  it('one that no workspace uses says so, with nothing to open', SLOW, async () => {
    renderApp(bridgeWith(), { screen: 'ai-accounts' });
    const anthropic = await rowOf('anthropic');
    await waitFor(() => expect(anthropic.textContent).toContain(AI_ACCOUNTS_COPY.usedNowhere));
    expect(within(anthropic).queryByRole('button', { name: AI_ACCOUNTS_COPY.open })).toBeNull();
  });
});

describe('signing in to a subscription', () => {
  const opened = (bridge: FakeBridge) =>
    bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args);
  const ran = (bridge: FakeBridge, command: 'aiSignIn' | 'aiSignInStop') =>
    bridge.calls.filter((call) => call.command === command).map((call) => call.args);

  /** `aiSignIn` as Rust runs it, held: each run's outcome waits for `end`, and each has an id of its own. */
  function heldSignIn(bridge: FakeBridge): { end: (outcome: AiSignInOutcome) => void } {
    let finish: (outcome: AiSignInOutcome) => void = () => {};
    let runs = 0;
    const { aiSignIn } = bridge;
    bridge.aiSignIn = (account) => {
      aiSignIn(account);
      runs += 1;
      return { id: `sign-in-${runs}`, outcome: new Promise<AiSignInOutcome>((resolve) => (finish = resolve)) };
    };
    return { end: (outcome) => finish(outcome) };
  }

  it(
    'on a Mac, Sign in… runs Codex’s own sign-in with no terminal, Stop ends it, and once it is in the program is asked',
    SLOW,
    async () => {
      const bridge = bridgeWith();
      const run = heldSignIn(bridge);
      renderApp(bridge, { screen: 'ai-accounts' });
      await shows('codex', AI_ACCOUNTS_COPY.notSignedIn);
      expect((await rowOf('codex')).textContent).toContain(AI_ACCOUNTS_COPY.signInFirst);
      // Claude is signed in: no Sign in… there.
      expect(within(await rowOf('claude')).queryByRole('button', { name: AI_ACCOUNTS_COPY.signIn })).toBeNull();
      fireEvent.click(within(await rowOf('codex')).getByRole('button', { name: AI_ACCOUNTS_COPY.signIn }));
      await shows('codex', SIGN_IN_HERE_COPY.aiBrowser('Codex'));
      expect(ran(bridge, 'aiSignIn')).toEqual(['codex']);
      expect(opened(bridge)).toEqual([]);
      // Stop ends the run it started, by its id.
      fireEvent.click(within(await rowOf('codex')).getByRole('button', { name: SIGN_IN_HERE_COPY.stop }));
      await waitFor(() => expect(ran(bridge, 'aiSignInStop')).toEqual(['sign-in-1']));
      run.end({ outcome: 'stopped' });
      // Again, and this time it ends signed in: what it came to is the program's to say, so it is asked again.
      fireEvent.click(within(await rowOf('codex')).getByRole('button', { name: AI_ACCOUNTS_COPY.signIn }));
      await shows('codex', SIGN_IN_HERE_COPY.aiBrowser('Codex'));
      const before = checksOf(bridge);
      run.end({ outcome: 'signedIn' });
      await waitFor(() => expect(checksOf(bridge)).toBeGreaterThan(before));
      expect(opened(bridge)).toEqual([]);
      expect(cliCalls(bridge).some((call) => JSON.stringify(call).includes('login'))).toBe(false);
    },
  );

  it('one that ended without signing in says so, with Try again and Sign in… in Terminal', SLOW, async () => {
    const bridge = bridgeWith();
    const run = heldSignIn(bridge);
    renderApp(bridge, { screen: 'ai-accounts' });
    await shows('codex', AI_ACCOUNTS_COPY.notSignedIn);
    fireEvent.click(within(await rowOf('codex')).getByRole('button', { name: AI_ACCOUNTS_COPY.signIn }));
    await shows('codex', SIGN_IN_HERE_COPY.aiBrowser('Codex'));
    run.end({ outcome: 'timedOut' });
    await shows('codex', SIGN_IN_HERE_COPY.aiTimedOut);
    // A sign-in that asks a question in Terminal still can (DA17).
    fireEvent.click(within(await rowOf('codex')).getByRole('button', { name: SIGN_IN_HERE_COPY.atTerminal }));
    await waitFor(() => expect(opened(bridge)).toEqual([{ kind: 'aiSignIn', account: 'codex' }]));
  });

  it('off macOS, Sign in… opens its own sign-in in Terminal, then it checks by itself', SLOW, async () => {
    platform.mac = false;
    const bridge = bridgeWith();
    renderApp(bridge, { screen: 'ai-accounts' });
    await shows('codex', AI_ACCOUNTS_COPY.notSignedIn);
    // Sign in… is the row's way on; Check again comes once the terminal is open.
    expect(within(await rowOf('codex')).queryByRole('button', { name: AI_ACCOUNTS_COPY.checkOne })).toBeNull();
    fireEvent.click(within(await rowOf('codex')).getByRole('button', { name: AI_ACCOUNTS_COPY.signIn }));
    await waitFor(() => expect(opened(bridge)).toEqual([{ kind: 'aiSignIn', account: 'codex' }]));
    expect(ran(bridge, 'aiSignIn')).toEqual([]);
    // Only which program: no words of the app's own go with it, and nothing ran as a call.
    expect(cliCalls(bridge).some((call) => JSON.stringify(call).includes('login'))).toBe(false);
    await shows('codex', 'Opened in Terminal.');
    // It updates by itself when the person is done (account names A5): no Check again to press meanwhile.
    await shows('codex', AI_ACCOUNTS_COPY.waitingSignIn);
    expect(within(await rowOf('codex')).queryByRole('button', { name: AI_ACCOUNTS_COPY.checkOne })).toBeNull();
    const before = checksOf(bridge);
    fireEvent.focus(window);
    await waitFor(() => expect(checksOf(bridge)).toBeGreaterThan(before));
  });

  it('Claude’s row offers its own, and a row nobody could check offers none', SLOW, async () => {
    const accounts = ACCOUNTS.map((account) =>
      account.id === 'claude' ? { ...account, hasCredential: false } : account,
    );
    const bridge = bridgeWith({ accounts });
    heldSignIn(bridge);
    checkAnswers(bridge, () => null);
    renderApp(bridge, { screen: 'ai-accounts' });
    await shows('claude', AI_ACCOUNTS_COPY.notSignedIn);
    fireEvent.click(within(await rowOf('claude')).getByRole('button', { name: AI_ACCOUNTS_COPY.signIn }));
    await waitFor(() => expect(ran(bridge, 'aiSignIn')).toEqual(['claude']));
    // Ollama and the keys have no program to sign in with.
    for (const id of ['ollama', 'anthropic', 'openrouter']) {
      expect(within(await rowOf(id)).queryByRole('button', { name: AI_ACCOUNTS_COPY.signIn })).toBeNull();
    }
  });

  it('a row the check couldn’t answer for offers no Sign in…: nobody knows it isn’t signed in', SLOW, async () => {
    const bridge = bridgeWith();
    checkAnswers(bridge, () => failed('EVENTS_FAILED', 'it could not be asked'));
    renderApp(bridge, { screen: 'ai-accounts' });
    await shows('codex', AI_ACCOUNTS_COPY.couldNotCheck);
    expect(within(await rowOf('codex')).queryByRole('button', { name: AI_ACCOUNTS_COPY.signIn })).toBeNull();
  });

  it('a program that isn’t there says so on its row, and opens nothing', SLOW, async () => {
    const bridge = bridgeWith();
    bridge.aiSignIn = () => ({
      id: 'sign-in-1',
      outcome: Promise.reject({
        code: 'APP_NOT_INSTALLED',
        message: 'Codex isn’t on this computer where Agent Comms looks for it',
      }),
    });
    renderApp(bridge, { screen: 'ai-accounts' });
    await shows('codex', AI_ACCOUNTS_COPY.notSignedIn);
    fireEvent.click(within(await rowOf('codex')).getByRole('button', { name: AI_ACCOUNTS_COPY.signIn }));
    await shows('codex', 'Codex isn’t on this computer where Agent Comms looks for it');
    expect((await rowOf('codex')).textContent).not.toContain('Opened in');
    expect(opened(bridge)).toEqual([]);
  });

  it('the test build’s refusal is said on the row in its own words, and nothing opens', SLOW, async () => {
    // As the test build words its refusal: it changes nothing of the real apps.
    const refusal =
      "the test build doesn't sign in to Codex: it would sign in your real Codex, and the test build changes nothing of your real apps. Sign in from your own Agent Comms, or with Codex's own program";
    const bridge = bridgeWith();
    bridge.aiSignIn = () => ({ id: 'sign-in-1', outcome: Promise.reject({ code: 'APP_REFUSED', message: refusal }) });
    renderApp(bridge, { screen: 'ai-accounts' });
    await shows('codex', AI_ACCOUNTS_COPY.notSignedIn);
    fireEvent.click(within(await rowOf('codex')).getByRole('button', { name: AI_ACCOUNTS_COPY.signIn }));
    await shows('codex', refusal);
    expect((await rowOf('codex')).textContent).not.toContain('Opened in');
    expect(within(await rowOf('codex')).getByRole('alert').textContent).toContain('test build');
  });
});

describe('a check that can’t answer', () => {
  it('a subscription ends on Couldn’t check, with Check again, and what’s enabled still shows', SLOW, async () => {
    const bridge = bridgeWith();
    let answer: (() => CliResult) | null = () => failed('EVENTS_FAILED', 'it could not be asked');
    checkAnswers(bridge, () => (answer === null ? null : answer()));
    renderApp(bridge, { screen: 'ai-accounts' });
    await waitFor(
      async () => expect((await rowOf('claude')).textContent).toContain(AI_ACCOUNTS_COPY.couldNotCheck),
      SLOW,
    );
    const claude = await rowOf('claude');
    expect(claude.textContent).not.toContain(AI_ACCOUNTS_COPY.checking);
    expect(claude.textContent).toContain(AI_ACCOUNTS_COPY.couldNotAsk);
    // Nothing says it isn't signed in, or that it needs setting up: nobody knows.
    expect(claude.textContent).not.toContain(AI_ACCOUNTS_COPY.notSignedIn);
    expect(claude.textContent).not.toContain(AI_ACCOUNTS_COPY.signInFirst);
    // Where it is allowed still shows, as its state's hover.
    expect(claude.querySelector('[data-slot="row-say"]')?.textContent).toContain(AI_ACCOUNTS_COPY.couldNotAsk);
    answer = null;
    fireEvent.click(within(claude).getByRole('button', { name: AI_ACCOUNTS_COPY.checkOne }));
    await waitFor(async () => expect((await rowOf('claude')).textContent).toContain(AI_ACCOUNTS_COPY.signedIn), SLOW);
    expect((await rowOf('claude')).textContent).not.toContain(AI_ACCOUNTS_COPY.couldNotCheck);
  });

  it('a program the check couldn’t get an answer from is Couldn’t check, not Not signed in', SLOW, async () => {
    const bridge = bridgeWith();
    // `ai list --check` itself answered: its row for this program is null, as when the program ran past its time.
    checkAnswers(bridge, () => ({
      status: 'ok',
      exit: 0,
      data: { accounts: ACCOUNTS.map((account) => ({ ...account, hasCredential: null })) },
    }));
    renderApp(bridge, { screen: 'ai-accounts' });
    await waitFor(
      async () => expect((await rowOf('claude')).textContent).toContain(AI_ACCOUNTS_COPY.couldNotCheck),
      SLOW,
    );
    const claude = await rowOf('claude');
    expect(claude.textContent).toContain(AI_ACCOUNTS_COPY.couldNotAsk);
    expect(claude.textContent).not.toContain(AI_ACCOUNTS_COPY.notSignedIn);
    expect(claude.textContent).not.toContain(AI_ACCOUNTS_COPY.signInFirst);
  });

  it('one that ran out of time ends there too, and isn’t asked again by itself', SLOW, async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    try {
      const bridge = bridgeWith();
      checkAnswers(bridge, () => {
        throw { code: 'APP_TIMEOUT', message: 'it ran out of time' };
      });
      renderApp(bridge, { screen: 'ai-accounts' });
      await waitFor(
        async () => expect((await rowOf('codex')).textContent).toContain(AI_ACCOUNTS_COPY.couldNotCheck),
        SLOW,
      );
      expect(checksOf(bridge)).toBe(1);
      expect(timers.mock.calls.filter(([, delay]) => delay === SLOW_AGAIN_MS)).toEqual([]);
    } finally {
      timers.mockRestore();
    }
  });

  it('while it’s being asked the row says Checking…', SLOW, async () => {
    const bridge = bridgeWith();
    let answer: (given: null) => void = () => {};
    checkAnswers(bridge, () => new Promise<null>((resolve) => (answer = resolve)));
    renderApp(bridge, { screen: 'ai-accounts' });
    await waitFor(async () => expect((await rowOf('claude')).textContent).toContain(AI_ACCOUNTS_COPY.checking), SLOW);
    expect((await rowOf('claude')).textContent).not.toContain(AI_ACCOUNTS_COPY.couldNotCheck);
    await waitFor(() => expect(checksOf(bridge)).toBe(1));
    answer(null);
    await waitFor(async () => expect((await rowOf('claude')).textContent).toContain(AI_ACCOUNTS_COPY.signedIn), SLOW);
  });

  it('an answer that says nothing for a row ends there too', SLOW, async () => {
    renderApp(bridgeWith({ overrides: { eventsAiList: { accounts: ACCOUNTS } } }), { screen: 'ai-accounts' });
    await waitFor(
      async () => expect((await rowOf('claude')).textContent).toContain(AI_ACCOUNTS_COPY.couldNotCheck),
      SLOW,
    );
    expect((await rowOf('claude')).textContent).not.toContain(AI_ACCOUNTS_COPY.checking);
  });

  it('Check this Mac again says it couldn’t, not that it did', SLOW, async () => {
    const bridge = bridgeWith();
    checkAnswers(bridge, () => failed('EVENTS_FAILED', 'it could not be asked'));
    renderApp(bridge, { screen: 'ai-accounts' });
    await rowOf('claude');
    fireEvent.click(screen.getByRole('button', { name: AI_ACCOUNTS_COPY.checkAgain }));
    expect(await screen.findByText(AI_ACCOUNTS_COPY.couldNotCheckNow, {}, SLOW)).toBeTruthy();
    expect(screen.queryByText(AI_ACCOUNTS_COPY.checked)).toBeNull();
  });

  it('Ollama, whose status can’t be read, ends on Couldn’t check and doesn’t say Ready', SLOW, async () => {
    const bridge = bridgeWith({ overrides: { judgeLocalStatus: undefined } });
    renderApp(bridge, { screen: 'ai-accounts' });
    await waitFor(
      async () => expect((await rowOf('ollama')).textContent).toContain(AI_ACCOUNTS_COPY.couldNotCheck),
      SLOW,
    );
    const ollama = await rowOf('ollama');
    expect(ollama.textContent).not.toContain(AI_ACCOUNTS_COPY.checking);
    expect(ollama.textContent).not.toContain(AI_ACCOUNTS_COPY.ready);
    expect(ollama.textContent).toContain(AI_ACCOUNTS_COPY.couldNotAsk);
  });

  it(
    'on a workspace’s AI part, one nobody could check is still offered: nothing says it isn’t signed in',
    SLOW,
    async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      const bridge = bridgeWith();
      checkAnswers(bridge, () => failed('EVENTS_FAILED', 'it could not be asked'));
      renderApp(bridge, { screen: 'workspace' });
      await showPart('AI');
      await waitFor(() => expect(checksOf(bridge)).toBe(1));
      // Claude, which nobody could ask, still describes: nothing says it isn't signed in.
      expect((await jobLine('describe')).textContent).not.toContain(AI_PART_COPY.notSetUp);
      // How each stands is AI accounts' to say: no Check again here.
      expect(screen.queryByRole('button', { name: AI_ACCOUNTS_COPY.checkOne })).toBeNull();
    },
  );
});

/*
 * Asking starts each program, up to 15 seconds each, on a Mac that is often short of time: these count the calls. One bridge
 * is one run of the app, as it is in `main.tsx`, so a second render on it is coming back to a page in the same run.
 */
describe('how often each program is asked', () => {
  const plainsOf = (bridge: FakeBridge): number =>
    callsOf(bridge, 'eventsAiList').filter((call) => !isCheck(call)).length;
  beforeEach(() => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
  });

  it('a workspace’s AI part asks once in a run, then uses the plain read and that answer', SLOW, async () => {
    const bridge = bridgeWith();
    const first = renderApp(bridge, { screen: 'workspace' });
    await showPart('AI');
    await jobLine('describe');
    await waitFor(() => expect(checksOf(bridge)).toBe(1));
    first.unmount();
    const plains = plainsOf(bridge);
    const again = renderApp(bridge, { screen: 'workspace' });
    await showPart('AI');
    await jobLine('describe');
    await waitFor(() => expect(plainsOf(bridge)).toBeGreaterThan(plains));
    expect(checksOf(bridge)).toBe(1);
    again.unmount();
    // Another workspace's AI part is the same read.
    localStorage.setItem(TENANT_VIEW_KEY, 'northwind');
    renderApp(bridge, { screen: 'workspace' });
    await showPart('AI');
    await jobLine('describe');
    expect(checksOf(bridge)).toBe(1);
  });

  it('with nothing checked in this run its AI part asks; AI accounts’ answer counts as one', SLOW, async () => {
    const bridge = bridgeWith();
    const first = renderApp(bridge, { screen: 'ai-accounts' });
    await shows('claude', AI_ACCOUNTS_COPY.signedIn);
    expect(checksOf(bridge)).toBe(1);
    first.unmount();
    renderApp(bridge, { screen: 'workspace' });
    await showPart('AI');
    await jobLine('describe');
    expect(checksOf(bridge)).toBe(1);
  });

  it(
    'AI accounts asks each time it opens, and a change in a workspace re-reads only the plain list',
    SLOW,
    async () => {
      const bridge = bridgeWith();
      const first = renderApp(bridge, { screen: 'ai-accounts' });
      await shows('claude', AI_ACCOUNTS_COPY.signedIn);
      first.unmount();
      const second = renderApp(bridge, { screen: 'ai-accounts' });
      await shows('claude', AI_ACCOUNTS_COPY.signedIn);
      await waitFor(() => expect(checksOf(bridge)).toBe(2));
      second.unmount();
      renderApp(bridge, { screen: 'workspace' });
      await showPart('AI');
      const plains = plainsOf(bridge);
      // Analyse on Anthropic, whose key is there and which isn't allowed here yet: the journey allows it here.
      fireEvent.click(within(await jobLine('analyse')).getByRole('button', { name: AI_PART_COPY.setUp }));
      const dialog = await screen.findByRole('dialog', {}, SLOW);
      fireEvent.click(dialog.querySelector('[data-choice="anthropic"]') as HTMLElement);
      fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.applyHere('Acme') }));
      await waitFor(() => expect(callsOf(bridge, 'eventsAiEnable').length).toBe(1));
      await waitFor(() => expect(plainsOf(bridge)).toBeGreaterThan(plains));
      expect(checksOf(bridge)).toBe(2);
    },
  );

  it('a check that failed isn’t started again by a workspace: AI accounts asks again as it opens', SLOW, async () => {
    const bridge = bridgeWith();
    let answer: (() => CliResult) | null = () => failed('EVENTS_FAILED', 'it could not be asked');
    checkAnswers(bridge, () => (answer === null ? null : answer()));
    const first = renderApp(bridge, { screen: 'workspace' });
    await showPart('AI');
    await waitFor(() => expect(checksOf(bridge)).toBe(1));
    first.unmount();
    const again = renderApp(bridge, { screen: 'workspace' });
    await showPart('AI');
    await jobLine('describe');
    expect(checksOf(bridge)).toBe(1);
    again.unmount();
    answer = null;
    renderApp(bridge, { screen: 'ai-accounts' });
    await shows('claude', AI_ACCOUNTS_COPY.signedIn);
    expect(checksOf(bridge)).toBe(2);
  });

  it('coming to a page while a check runs joins it, and starts no other', SLOW, async () => {
    const bridge = bridgeWith();
    let answer: (given: null) => void = () => {};
    checkAnswers(bridge, () => new Promise<null>((resolve) => (answer = resolve)));
    const first = renderApp(bridge, { screen: 'ai-accounts' });
    await waitFor(() => expect(checksOf(bridge)).toBe(1), SLOW);
    first.unmount();
    renderApp(bridge, { screen: 'workspace' });
    await showPart('AI');
    await jobLine('describe');
    expect(checksOf(bridge)).toBe(1);
    answer(null);
    expect(checksOf(bridge)).toBe(1);
  });

  it('a Check again that fails keeps the last answer, and says it couldn’t', SLOW, async () => {
    const bridge = bridgeWith();
    let answer: (() => CliResult) | null = null;
    checkAnswers(bridge, () => (answer === null ? null : answer()));
    renderApp(bridge, { screen: 'ai-accounts' });
    await shows('claude', AI_ACCOUNTS_COPY.signedIn);
    answer = () => failed('EVENTS_FAILED', 'it could not be asked');
    fireEvent.click(screen.getByRole('button', { name: AI_ACCOUNTS_COPY.checkAgain }));
    expect(await screen.findByText(AI_ACCOUNTS_COPY.couldNotCheckNow, {}, SLOW)).toBeTruthy();
    expect((await rowOf('claude')).textContent).toContain(AI_ACCOUNTS_COPY.signedIn);
    expect(checksOf(bridge)).toBe(2);
  });
});

/* The check may take up to two minutes (`tenants.rs`, `AI_CHECK_TIMEOUT`), and nothing here waits for it. */
describe('while a check runs', () => {
  function checkStillRunning(): { bridge: FakeBridge; finish: () => void } {
    const bridge = bridgeWith();
    let answer: (given: null) => void = () => {};
    checkAnswers(bridge, () => new Promise<null>((resolve) => (answer = resolve)));
    return { bridge, finish: () => answer(null) };
  }

  it('AI accounts stays usable, with the row on Checking…', SLOW, async () => {
    const { bridge, finish } = checkStillRunning();
    renderApp(bridge, { screen: 'ai-accounts' });
    await shows('claude', AI_ACCOUNTS_COPY.checking);
    await waitFor(() => expect(checksOf(bridge)).toBe(1));
    // Adding one works, with no answer yet: + Add opens, and a key's field is there.
    fireEvent.click(screen.getByRole('button', { name: AI_ACCOUNTS_COPY.addLabel }));
    const dialog = await screen.findByRole('dialog', { name: ADD_AI_COPY.title }, SLOW);
    fireEvent.click(dialog.querySelector('[data-choice="typesafe"]') as HTMLElement);
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_AI_COPY.next }));
    expect(await within(dialog).findByLabelText(ADD_AI_COPY.keyField('TypeSafe'), {}, SLOW)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_AI_COPY.back }));
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_AI_COPY.cancel }));
    expect((await rowOf('claude')).textContent).toContain(AI_ACCOUNTS_COPY.checking);
    finish();
    await shows('claude', AI_ACCOUNTS_COPY.signedIn);
  });

  it('a workspace’s AI part stays usable', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const { bridge, finish } = checkStillRunning();
    renderApp(bridge, { screen: 'workspace' });
    await showPart('AI');
    // Describe it's journey runs while the check is out: OpenRouter's key is there, so it is one step.
    fireEvent.click(within(await jobLine('describe')).getByRole('button', { name: AI_PART_COPY.change }));
    const dialog = await screen.findByRole('dialog', {}, SLOW);
    fireEvent.click(dialog.querySelector('[data-choice="openrouter"]') as HTMLElement);
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.applyHere('Acme') }));
    await waitFor(() =>
      expect(callsOf(bridge, 'tenantJobs')).toEqual([
        { kind: 'tenantJobs', word: 'acme', job: 'describe', value: 'openrouter' },
      ]),
    );
    finish();
  });
});

describe('a key', () => {
  it('+ Add adds through provider_key_set alone, empties the field, and starts enabled nowhere', SLOW, async () => {
    const bridge = bridgeWith();
    renderApp(bridge, { screen: 'ai-accounts' });
    await rowOf('claude');
    fireEvent.click(screen.getByRole('button', { name: AI_ACCOUNTS_COPY.addLabel }));
    const dialog = await screen.findByRole('dialog', { name: ADD_AI_COPY.title }, SLOW);
    // What is there already is not offered again.
    expect((dialog.querySelector('[data-choice="openrouter"]') as HTMLButtonElement).disabled).toBe(true);
    expect(dialog.querySelector('[data-choice="openrouter"]')?.textContent).toContain(ADD_AI_COPY.addedAlready);
    expect((dialog.querySelector('[data-choice="claude"]') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(dialog.querySelector('[data-choice="typesafe"]') as HTMLElement);
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_AI_COPY.next }));
    expect(dialog.querySelector('[data-done="kind"]')?.textContent).toContain('TypeSafe');
    const field = (await within(dialog).findByLabelText(
      ADD_AI_COPY.keyField('TypeSafe'),
      {},
      SLOW,
    )) as HTMLInputElement;
    expect(field.type).toBe('password');
    fireEvent.change(field, { target: { value: KEY } });
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_AI_COPY.save }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'providerKeySet').map((call) => call.args)).toEqual([
        ['typesafe', KEY],
      ]),
    );
    expect(JSON.stringify(cliCalls(bridge))).not.toContain(KEY);
    expect(field.value).toBe('');
    // A key added is enabled nowhere (WS8): nothing is enabled for it on its way in.
    expect(callsOf(bridge, 'eventsAiEnable')).toEqual([]);
    // In All there is no one workspace to use it in: the journey ends with its key.
    expect(await screen.findByText(AI_ACCOUNTS_COPY.saved('TypeSafe'), {}, SLOW)).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: ADD_AI_COPY.title })).toBeNull();
  });

  it('in a workspace, + Add ends on where to use it there, and Open › goes to its AI part', SLOW, async () => {
    localStorage.setItem(TENANT_VIEW_KEY, 'acme');
    const bridge = bridgeWith();
    renderApp(bridge, { screen: 'ai-accounts' });
    await rowOf('claude');
    fireEvent.click(screen.getByRole('button', { name: AI_ACCOUNTS_COPY.addLabel }));
    const dialog = await screen.findByRole('dialog', { name: ADD_AI_COPY.title }, SLOW);
    expect(dialog.querySelector('[data-slot="journey-step"]')?.textContent).toBe(JOURNEY_COPY.step(1, 3));
    fireEvent.click(dialog.querySelector('[data-choice="typesafe"]') as HTMLElement);
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_AI_COPY.next }));
    fireEvent.change(await within(dialog).findByLabelText(ADD_AI_COPY.keyField('TypeSafe'), {}, SLOW), {
      target: { value: KEY },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: ADD_AI_COPY.save }));
    const judging = await waitFor(() => {
      const found = dialog.querySelector<HTMLElement>('[data-use="judging"]');
      if (found === null) throw new Error('no Use it step');
      return found;
    }, SLOW);
    expect(dialog.querySelector('[data-slot="journey-step"]')?.textContent).toBe(JOURNEY_COPY.step(3, 3));
    expect(dialog.querySelector('[data-done="ready"]')?.textContent).toContain(ADD_AI_COPY.keyAdded('TypeSafe'));
    expect(judging.textContent).toContain(ADD_AI_COPY.inPlace(AI_PART_COPY.jobs.judging, 'Acme'));
    // Choosing it stays the workspace's (S2): nothing is enabled here.
    expect(callsOf(bridge, 'eventsAiEnable')).toEqual([]);
    fireEvent.click(within(judging).getByRole('button', { name: ADD_AI_COPY.openAi }));
    await screen.findByRole('heading', { level: 1, name: 'Acme' }, SLOW);
    expect(await screen.findByRole('region', { name: WORKSPACE_COPY.ai }, SLOW)).toBeTruthy();
  });

  it('Remove key lists the same first', SLOW, async () => {
    const bridge = bridgeWith({ uses: usesOf('invoices') });
    renderApp(bridge, { screen: 'ai-accounts' });
    const row = await rowOf('openrouter');
    await pressMenu(row, AI_ACCOUNTS_COPY.more('OpenRouter'), AI_ACCOUNTS_COPY.removeKey);
    const sheet = await screen.findByRole('dialog', { name: AI_ACCOUNTS_COPY.removeTitle('OpenRouter') }, SLOW);
    // Across every workspace, and nothing is removed until the sheet is answered.
    expect(callsOf(bridge, 'eventsAiUses')).toEqual([{ kind: 'eventsAiUses', account: 'openrouter' }]);
    expect(callsOf(bridge, 'providerKeyRemove')).toEqual([]);
    expect(sheet.querySelector('[data-stopping="invoices"]')).not.toBeNull();
    expect(sheet.textContent).toContain('In Acme.');
    fireEvent.click(within(sheet).getByRole('button', { name: AI_ACCOUNTS_COPY.removeButton(1) }));
    await waitFor(() =>
      expect(callsOf(bridge, 'providerKeyRemove')).toEqual([{ kind: 'providerKeyRemove', provider: 'openrouter' }]),
    );
    const order = cliCalls(bridge).map((call) => call.kind);
    expect(order.indexOf('eventsAiUses')).toBeLessThan(order.indexOf('providerKeyRemove'));
  });

  it('Keep the key removes nothing, and what stops can’t be read removes nothing', SLOW, async () => {
    const bridge = bridgeWith({ uses: usesOf('invoices') });
    const view = renderApp(bridge, { screen: 'ai-accounts' });
    await pressMenu(await rowOf('openrouter'), AI_ACCOUNTS_COPY.more('OpenRouter'), AI_ACCOUNTS_COPY.removeKey);
    const sheet = await screen.findByRole('dialog', { name: AI_ACCOUNTS_COPY.removeTitle('OpenRouter') }, SLOW);
    fireEvent.click(within(sheet).getByRole('button', { name: AI_ACCOUNTS_COPY.keepKey }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: AI_ACCOUNTS_COPY.removeTitle('OpenRouter') })).toBeNull(),
    );
    expect(callsOf(bridge, 'providerKeyRemove')).toEqual([]);
    view.unmount();

    const broken = bridgeWith({ uses: { nothing: true } });
    renderApp(broken, { screen: 'ai-accounts' });
    await pressMenu(await rowOf('openrouter'), AI_ACCOUNTS_COPY.more('OpenRouter'), AI_ACCOUNTS_COPY.removeKey);
    await waitFor(
      async () => expect((await rowOf('openrouter')).textContent).toContain(TAKE_OUT_COPY.couldNotList),
      SLOW,
    );
    expect(screen.queryByRole('dialog', { name: AI_ACCOUNTS_COPY.removeTitle('OpenRouter') })).toBeNull();
    expect(callsOf(broken, 'providerKeyRemove')).toEqual([]);
  });

  it(
    'Laya is This Mac’s judge, one row beside Ollama, never an AI account the list reads, nor a workspace’s',
    SLOW,
    async () => {
      localStorage.setItem(TENANT_VIEW_KEY, 'acme');
      const view = renderApp(bridgeWith(), { screen: 'ai-accounts' });
      await rowOf('openrouter');
      // `ai list` names it, and the app passes that over: its one row is the judge's, after Ollama's.
      const rows = [...document.querySelectorAll('[data-ai-row]')].map((row) => row.getAttribute('data-ai-row'));
      expect(rows.filter((id) => id === 'laya')).toHaveLength(1);
      expect(rows.slice(-2)).toEqual(['ollama', 'laya']);
      expect(document.querySelector('[data-tenant-row="laya"]')).toBeNull();
      view.unmount();
      renderApp(bridgeWith(), { screen: 'workspace' });
      await showPart('AI');
      await jobLine('describe');
      expect(screen.getByRole('main').textContent).not.toMatch(/laya/iu);
    },
  );
});

describe('adoption', () => {
  it('adoption’s second half runs after the first, and shows both', SLOW, async () => {
    localStorage.removeItem(ADOPT_ANSWERED_KEY);
    localStorage.removeItem(EVENTS_ADOPT_ANSWERED_KEY);
    const bridge = bridgeWith({
      overrides: {
        tenantAdopt: {
          dryRun: true,
          records: [{ word: 'acme', label: 'Acme', isNew: true }],
          stamps: [{ name: 'acme/gmail', word: 'acme' }],
          disagreements: [],
          next: null,
        },
        eventsTenantAdopt: {
          dryRun: true,
          aiAccounts: [{ id: 'openrouter', in: ['acme'] }],
          offers: ['claude'],
          jobs: [{ word: 'acme', job: 'analyse', value: 'openrouter' }],
          linear: { needsChoice: true },
        },
      },
    });
    renderApp(bridge);
    const sheet = await screen.findByRole('dialog', { name: ADOPT_COPY.title }, SLOW);
    expect(sheet.querySelector('[data-adopt-workspace="acme"] [data-adopt-account="acme/gmail"]')).not.toBeNull();
    const ai = sheet.querySelector<HTMLElement>('[data-adopt-ai="openrouter"]');
    expect(ai?.textContent).toContain('OpenRouter');
    expect([...(ai?.querySelectorAll('[data-slot="adopt-where"]') ?? [])].map((chip) => chip.textContent)).toEqual([
      'Acme',
    ]);
    // What Describe it and Analyse could use is said behind the info button, in the board's words.
    expect(sheet.textContent).not.toContain('Describe it and Analyse');
    expect(ADOPT_HELP.what.join(' ')).toContain('Describe it and Analyse');
    expect(sheet.textContent).toContain(ADOPT_COPY.linearChoose);
    // The Linear question's choices are pills, the last of them Decide later, and none is chosen yet.
    const linear = within(sheet).getByRole('radiogroup', { name: ADOPT_COPY.linearTitle });
    expect(
      within(linear)
        .getAllByRole('radio')
        .map((each) => each.textContent),
    ).toEqual(['Acme', 'northwind', 'Personal', ADOPT_COPY.decideLater]);
    expect(within(linear).queryByRole('radio', { checked: true })).toBeNull();
    // Both were only previewed.
    const dry = () =>
      cliCalls(bridge).filter((call) => call.kind === 'tenantAdopt' || call.kind === 'eventsTenantAdopt');
    expect(dry()).toEqual([
      { kind: 'tenantAdopt', dryRun: true },
      { kind: 'eventsTenantAdopt', dryRun: true },
    ]);
    fireEvent.click(within(linear).getByRole('radio', { name: 'Acme' }));
    expect(within(linear).getByRole('radio', { name: 'Acme' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(sheet).getByRole('button', { name: ADOPT_COPY.yes }));
    await waitFor(() =>
      expect(dry().slice(2)).toEqual([
        { kind: 'tenantAdopt', dryRun: false },
        { kind: 'eventsTenantAdopt', dryRun: false, linearTenant: 'acme' },
      ]),
    );
    expect((await within(sheet).findByRole('status', {}, SLOW)).textContent).toContain(ADOPT_COPY.done);
  });

  it('Decide later leaves the Linear key as it is', SLOW, async () => {
    localStorage.removeItem(ADOPT_ANSWERED_KEY);
    localStorage.removeItem(EVENTS_ADOPT_ANSWERED_KEY);
    const bridge = bridgeWith({
      overrides: {
        eventsTenantAdopt: {
          dryRun: true,
          aiAccounts: [],
          offers: [],
          jobs: [],
          linear: { needsChoice: true },
        },
      },
    });
    renderApp(bridge);
    const sheet = await screen.findByRole('dialog', { name: ADOPT_COPY.title }, SLOW);
    const linear = within(sheet).getByRole('radiogroup', { name: ADOPT_COPY.linearTitle });
    fireEvent.click(within(linear).getByRole('radio', { name: 'Acme' }));
    fireEvent.click(within(linear).getByRole('radio', { name: ADOPT_COPY.decideLater }));
    expect(within(linear).getByRole('radio', { name: ADOPT_COPY.decideLater }).getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(within(linear).getByRole('radio', { name: 'Acme' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.click(within(sheet).getByRole('button', { name: ADOPT_COPY.yes }));
    await waitFor(() =>
      expect(callsOf(bridge, 'eventsTenantAdopt')).toEqual([
        { kind: 'eventsTenantAdopt', dryRun: true },
        { kind: 'eventsTenantAdopt', dryRun: false },
      ]),
    );
  });

  it('the sheet lists the teams its Linear connection would hold', SLOW, async () => {
    localStorage.removeItem(ADOPT_ANSWERED_KEY);
    localStorage.removeItem(EVENTS_ADOPT_ANSWERED_KEY);
    const bridge = bridgeWith({
      overrides: {
        tenantAdopt: {
          dryRun: true,
          records: [{ word: 'acme', label: 'Acme', isNew: true }],
          stamps: [{ name: 'acme/gmail', word: 'acme' }],
          disagreements: [],
          next: null,
        },
        eventsTenantAdopt: {
          dryRun: true,
          aiAccounts: [{ id: 'openrouter', in: ['acme'] }],
          offers: ['claude'],
          jobs: [{ word: 'acme', job: 'analyse', value: 'openrouter' }],
          linear: {
            tenant: 'acme',
            organization: 'Example North',
            teams: [{ id: 't1', key: 'NOR', name: 'North' }],
          },
        },
      },
    });
    renderApp(bridge);
    const sheet = await screen.findByRole('dialog', { name: ADOPT_COPY.title }, SLOW);
    await waitFor(() =>
      expect(sheet.querySelector('[data-slot="adopt-linear-teams"]')?.textContent).toBe(
        ADOPT_COPY.linearTeams(['North']),
      ),
    );
  });

  it(
    'with the event service refusing the second half, the first stands, it says so, and yes runs only what’s left',
    SLOW,
    async () => {
      localStorage.removeItem(ADOPT_ANSWERED_KEY);
      localStorage.removeItem(EVENTS_ADOPT_ANSWERED_KEY);
      let refusing = true;
      const answers = bridgeWith({
        overrides: {
          tenantAdopt: {
            dryRun: true,
            records: [{ word: 'acme', label: 'Acme', isNew: true }],
            stamps: [{ name: 'acme/gmail', word: 'acme' }],
            disagreements: [],
            next: null,
          },
          eventsTenantAdopt: {
            dryRun: true,
            aiAccounts: [{ id: 'openrouter', in: ['acme'] }],
            offers: [],
            jobs: [],
            linear: null,
          },
        },
      });
      const bridge = createFakeBridge({
        installation: answers.installation,
        cli: async (call: Call): Promise<CliResult> => {
          if (call.kind === 'eventsTenantAdopt' && !call.dryRun && refusing)
            return {
              status: 'failed',
              exit: 75,
              code: 'TRANSIENT',
              message: 'the event service is off, so the rest of adoption has not been done',
              hint: 'Turn the event service on, then run this again.',
            };
          return answers.cli(call);
        },
      });
      renderApp(bridge);
      const sheet = await screen.findByRole('dialog', { name: ADOPT_COPY.title }, SLOW);
      fireEvent.click(within(sheet).getByRole('button', { name: ADOPT_COPY.yes }));
      expect((await within(sheet).findByRole('alert', {}, SLOW)).textContent).toContain(ADOPT_COPY.secondNotDone);
      expect(sheet.textContent).toContain(ADOPT_COPY.firstDone);
      expect(localStorage.getItem(EVENTS_ADOPT_ANSWERED_KEY)).toBeNull();
      refusing = false;
      fireEvent.click(within(sheet).getByRole('button', { name: ADOPT_COPY.yes }));
      const done = await within(sheet).findByText(ADOPT_COPY.done, {}, SLOW);
      expect(done.closest('[role="status"]')?.textContent).toContain('1 workspace, 1 account placed.');
      const footer = sheet.querySelector<HTMLElement>('[data-slot="sheet-footer"]');
      fireEvent.click(within(footer as HTMLElement).getByRole('button', { name: ADOPT_COPY.close }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: ADOPT_COPY.doneTitle })).toBeNull());
      const firstHalf = answers.calls
        .filter((each) => each.command === 'cli')
        .map((each) => each.args as Call)
        .filter((each) => each.kind === 'tenantAdopt' && !each.dryRun);
      expect(firstHalf).toHaveLength(1);
    },
  );

  it('a Mac that moved over before is asked only the second half', SLOW, async () => {
    localStorage.removeItem(EVENTS_ADOPT_ANSWERED_KEY);
    const bridge = bridgeWith({
      overrides: {
        eventsTenantAdopt: {
          dryRun: true,
          aiAccounts: [{ id: 'openrouter', in: ['acme'] }],
          offers: [],
          jobs: [],
          linear: null,
        },
      },
    });
    renderApp(bridge);
    const sheet = await screen.findByRole('dialog', { name: ADOPT_COPY.title }, SLOW);
    expect(callsOf(bridge, 'tenantAdopt')).toEqual([]);
    expect(sheet.querySelector('[data-adopt-ai="openrouter"]')).not.toBeNull();
  });
});

describe('Analyse', () => {
  const NOT_ENABLED = {
    suggestions: [],
    counts: { decisions: null, windowDays: 30, domains: [] },
    model: {
      ran: false,
      reason: 'AI_ACCOUNT_NOT_ENABLED',
      provider: null,
      name: null,
      model: null,
      noKey: [],
      sent: null,
      parts: [],
    },
  };

  function analyse(bridge: FakeBridge, navigate?: (screen: string) => void, draft = false) {
    return render(
      <BridgeProvider bridge={bridge}>
        <AppDataProvider>
          <NavigationProvider onScreen={navigate}>
            <RuleAnalyse
              ruleId="invoices"
              document={{ ruleId: 'invoices', source: { accountIds: [] } }}
              draft={draft}
              tenant="acme"
              names={new Map()}
              onBack={() => undefined}
              onApply={() => undefined}
            />
          </NavigationProvider>
        </AppDataProvider>
      </BridgeProvider>,
    );
  }

  it('says nothing is allowed here, not that no model ran, and goes to the workspace’s AI part', SLOW, async () => {
    const opened: string[] = [];
    analyse(bridgeWith({ overrides: { eventsRuleAnalyse: NOT_ENABLED } }), (screenName) => opened.push(screenName));
    const line = await waitFor(() => {
      const found = document.querySelector('[data-slot="ran-on"]');
      if (found === null) throw new Error('no line');
      return found;
    }, SLOW);
    expect(line.textContent).toContain(ANALYSE_COPY.notEnabled);
    expect(line.textContent).not.toContain(ANALYSE_COPY.noModel);
    fireEvent.click(within(line as HTMLElement).getByRole('link', { name: ANALYSE_COPY.enableOne }));
    expect(opened).toEqual(['workspace']);
  });

  it('a draft with no accounts names its workspace; a stored one doesn’t', SLOW, async () => {
    const drafted = bridgeWith({ overrides: { eventsRuleAnalyse: NOT_ENABLED } });
    const first = analyse(drafted, undefined, true);
    await waitFor(() => expect(callsOf(drafted, 'eventsRuleAnalyse')).toHaveLength(1));
    expect(callsOf(drafted, 'eventsRuleAnalyse')[0]).toMatchObject({ tenant: 'acme' });
    first.unmount();
    const stored = bridgeWith({ overrides: { eventsRuleAnalyse: NOT_ENABLED } });
    analyse(stored);
    await waitFor(() => expect(callsOf(stored, 'eventsRuleAnalyse')).toHaveLength(1));
    expect(callsOf(stored, 'eventsRuleAnalyse')[0]).toEqual({ kind: 'eventsRuleAnalyse', ruleId: 'invoices' });
  });
});

describe('All workspaces', () => {
  it('has no row for AI accounts: they are This Mac’s, in the sidebar, said once (N14)', SLOW, async () => {
    renderApp(bridgeWith(), { screen: 'workspace' });
    await screen.findByRole('heading', { level: 1, name: 'All workspaces' }, SLOW);
    await rowOf('acme');
    expect(document.querySelector('[data-tenant-row="ai-accounts"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open AI accounts' })).toBeNull();
  });
});

describe('a release from before AI accounts', () => {
  it('says to update, and reads nothing of them', SLOW, async () => {
    const bridge = createFakeBridge({}, { version: '0.36.0' });
    renderApp(bridge, { screen: 'ai-accounts' });
    expect(await screen.findByText(/^Needs 0\.37\.0 or later/u, {}, SLOW)).toBeTruthy();
    expect(callsOf(bridge, 'eventsAiList')).toEqual([]);
  });
});
