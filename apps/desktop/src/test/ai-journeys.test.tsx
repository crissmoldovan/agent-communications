/*
 * The workspace's AI part and its journeys (screens rework design 2026-11-16, S2, J1, I1; board `ai-journeys.html`): a line
 * per job with its ⓘ, Set up or Change… as a journey that asks only what is not answered yet, a key typed in place, Ollama
 * not answering as a state with its action, and Stop using it here, which says what stops first. All made up: acme and
 * northwind are nobody's, and each key is a fake.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { JOURNEY_COPY } from '../components/Journey.tsx';
import type { Call } from '../ipc.ts';
import { ADOPT_ANSWERED_KEY, EVENTS_ADOPT_ANSWERED_KEY } from '../screens/tenant/AdoptSheet.tsx';
import { AI_PART_COPY, JOB_INFO } from '../screens/tenant/AiPart.tsx';
import {
  judgingAt,
  judgingNotice,
  judgingRoute,
  judgingSteps,
  NO_JUDGING_ANSWERS,
  pickAt,
  pickSteps,
  routeSetUp,
} from '../screens/tenant/ai-jobs.ts';
import { WORKSPACE_COPY } from '../screens/tenant/WorkspacePage.tsx';
import { type AiAccountView, readAiAccountList, TENANT_VIEW_KEY } from '../tenants.ts';
import { createFakeBridge, EXAMPLE_INSTALLATION, type FakeBridge } from './fake-bridge.ts';
import { renderApp } from './render.tsx';

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock('../platform.ts', () => ({ isMac: () => platform.mac }));

const SLOW = { timeout: 30_000 };

const TENANTS = [
  {
    word: 'acme',
    label: 'Acme Studio',
    implied: false,
    hasProfile: false,
    accounts: [{ name: 'acme/gmail', id: 'ibx_ACME', platform: 'gmail' }],
    jobs: { describe: 'claude', analyse: 'openrouter' },
  },
  { word: 'northwind', label: 'Northwind', implied: false, hasProfile: false, accounts: [], jobs: {} },
];

type Account = { id: string; kind: string; hasCredential: boolean | null; in: 'all' | string[] };

const ACCOUNTS: readonly Account[] = [
  { id: 'claude', kind: 'subscription', hasCredential: true, in: ['acme'] },
  { id: 'codex', kind: 'subscription', hasCredential: false, in: [] },
  { id: 'typesafe', kind: 'key', hasCredential: false, in: [] },
  { id: 'openrouter', kind: 'key', hasCredential: true, in: ['acme'] },
  { id: 'vercel', kind: 'key', hasCredential: false, in: [] },
  { id: 'openai', kind: 'key', hasCredential: false, in: [] },
  { id: 'anthropic', kind: 'key', hasCredential: false, in: [] },
  { id: 'ollama', kind: 'local', hasCredential: null, in: [] },
];

const route = (over: Record<string, unknown>) => ({
  family: 'jev',
  modelName: 'Jev 1.14',
  kind: 'typesafe',
  provider: 'openrouter',
  aiAccount: 'openrouter',
  routeName: 'OpenRouter',
  host: 'openrouter.ai',
  model: 'typesafe/jev-1.14',
  destination: 'Sent to OpenRouter (openrouter.ai), which passes them to Jev.',
  keeps: [],
  ...over,
});

const LOCAL = {
  id: 'this-mac-ollama',
  family: 'local',
  modelName: 'Your model on this Mac',
  kind: 'local-endpoint',
  provider: 'ollama',
  aiAccount: 'ollama',
  routeName: 'this Mac',
  host: null,
  model: null,
  destination: 'Judged on this Mac.',
  keeps: [],
};

const ROUTES = {
  routes: [
    route({ id: 'jev-1.14-openrouter' }),
    route({
      id: 'gpt-6-luna-openrouter',
      family: 'gpt-6-luna',
      modelName: 'GPT-6 Luna',
      kind: 'decision-model',
      model: 'openai/gpt-6-luna',
    }),
    route({
      id: 'jev-1.14-typesafe',
      provider: 'typesafe',
      aiAccount: 'typesafe',
      routeName: 'TypeSafe',
      host: 'api.typesafe.ai',
    }),
    LOCAL,
  ],
};

/** The person's own subscriptions' routes, as `judge routes` lists them (owner decision 2026-11-18). */
const plan = (program: 'claude' | 'codex', notice: string) => ({
  id: `subscription-${program}`,
  family: 'subscription',
  modelName: program === 'claude' ? 'Claude, on your plan' : 'Codex, on your ChatGPT plan',
  kind: 'decision-model',
  provider: program,
  aiAccount: program,
  routeName: program === 'claude' ? 'Claude Code' : 'Codex',
  host: null,
  model: 'default',
  destination: 'Judged on your plan.',
  keeps: [],
  notice,
});
const CLAUDE_NOTICE = 'Every message judged uses your Claude plan.';
const CODEX_NOTICE = 'Every message judged uses your ChatGPT plan.';
const ROUTES_WITH_PLANS = {
  routes: [...ROUTES.routes.slice(0, -1), plan('claude', CLAUDE_NOTICE), plan('codex', CODEX_NOTICE), LOCAL],
};

const OLLAMA_AWAY = {
  state: 'nothing-answering',
  address: 'http://127.0.0.1:11434',
  model: 'nimble',
  version: null,
  minimumVersion: '0.35.0',
};
const OLLAMA_READY = { ...OLLAMA_AWAY, state: 'ready', version: '0.36.1' };

function bridgeWith(
  options: { accounts?: readonly Account[]; overrides?: Partial<Record<Call['kind'], unknown>> } = {},
): FakeBridge {
  const accounts = options.accounts ?? ACCOUNTS;
  return createFakeBridge({ installation: async () => ({ ...EXAMPLE_INSTALLATION, version: '0.37.0' }) }, {
    version: '0.37.0',
    tenantsList: TENANTS,
    tenantAdopt: { dryRun: true, records: [], stamps: [], disagreements: [], next: null },
    eventsTenantAdopt: { dryRun: true, aiAccounts: [], offers: [], jobs: [], linear: null },
    eventsAiList: { accounts },
    eventsAiUses: { account: 'openrouter', workflows: [] },
    eventsAiEnable: { id: 'openrouter', in: ['acme'] },
    eventsAiDisable: { id: 'openrouter', in: [] },
    eventsLinearList: { connections: [] },
    tenantJobs: TENANTS[0],
    judgeSetup: { judgeId: 'jdg_example', version: 1 },
    judgeKindsList: [],
    judgesList: [],
    judgeLocalStatus: OLLAMA_AWAY,
    judgeRoutes: ROUTES,
    accounts: (call: Call) => (call.kind === 'accounts' && call.product === 'resend' ? { accounts: [] } : []),
    ...options.overrides,
  } as Parameters<typeof createFakeBridge>[1]);
}

const callsOf = (bridge: FakeBridge, kind: Call['kind']): Call[] =>
  bridge.calls
    .filter((call) => call.command === 'cli')
    .map((call) => call.args as Call)
    .filter((call) => call.kind === kind);

async function openAi(bridge: FakeBridge, word = 'acme'): Promise<HTMLElement> {
  localStorage.setItem(TENANT_VIEW_KEY, word);
  renderApp(bridge, { screen: 'workspace' });
  const rail = await screen.findByRole('navigation', { name: WORKSPACE_COPY.rail }, SLOW);
  fireEvent.click(within(rail).getByRole('button', { name: /^AI/u }));
  return screen.findByRole('region', { name: AI_PART_COPY.title }, SLOW);
}

/** A job's line, once its reads have answered. */
async function line(part: HTMLElement, job: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = part.querySelector<HTMLElement>(`[data-job="${job}"]`);
    if (found === null || found.querySelector('[data-slot="job-runs-on"]') === null) throw new Error(`no ${job} yet`);
    return found;
  }, SLOW);
}

async function journey(): Promise<HTMLElement> {
  return screen.findByRole('dialog', {}, SLOW);
}

const stepOf = (dialog: HTMLElement) => dialog.querySelector('[data-slot="journey-step"]')?.textContent;
const ticked = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll('[data-slot="journey-done"] li')].map((each) =>
    each.textContent?.replace(/Change$/u, ''),
  );
const choice = (dialog: HTMLElement, value: string) =>
  dialog.querySelector<HTMLElement>(`[data-choice="${value}"]`) as HTMLElement;

beforeEach(() => {
  platform.mac = true;
  localStorage.removeItem(TENANT_VIEW_KEY);
  localStorage.setItem(ADOPT_ANSWERED_KEY, 'yes');
  localStorage.setItem(EVENTS_ADOPT_ANSWERED_KEY, 'yes');
});

describe('judging’s steps (ai-jobs.ts)', () => {
  const accounts = readAiAccountList({ accounts: ACCOUNTS }) as AiAccountView[];
  const routes = ROUTES.routes.filter((each) => each.kind !== 'local-endpoint') as never[];
  const facts = {
    accounts,
    routes,
    local: { id: 'this-mac-ollama', aiAccount: 'ollama' as const, destination: '' },
    ollama: null,
  };

  it('asks only what is not answered: a key already added and a single model are never asked', () => {
    expect(judgingSteps(facts, NO_JUDGING_ANSWERS)).toEqual(['way']);
    const through = { ...NO_JUDGING_ANSWERS, way: 'account' as const };
    expect(judgingAt(facts, through)).toBe('account');
    // OpenRouter has its key: no key step; it reaches two models, so the model is asked.
    expect(judgingSteps(facts, { ...through, account: 'openrouter' })).toEqual(['way', 'account', 'model']);
    // TypeSafe needs its key, and reaches one model: that model is used without asking.
    expect(judgingSteps(facts, { ...through, account: 'typesafe' })).toEqual(['way', 'account', 'key']);
    const keyed = { ...through, account: 'typesafe', keySaved: true };
    expect(judgingAt(facts, keyed)).toBe('end');
    expect(judgingRoute(facts, keyed)).toBe('jev-1.14-typesafe');
  });

  it('on this Mac, Ollama is a step only while it isn’t ready', () => {
    const mac = { ...NO_JUDGING_ANSWERS, way: 'mac' as const };
    expect(judgingSteps(facts, mac)).toEqual(['way', 'ollama']);
    expect(judgingAt(facts, mac)).toBe('ollama');
    const ready = { ...facts, ollama: { ...OLLAMA_READY, state: 'ready' as const } };
    expect(judgingSteps(ready, mac)).toEqual(['way']);
    expect(judgingRoute(ready, mac)).toBe('this-mac-ollama');
  });

  it('Describe it and Analyse skip the sign-in or the key once there is one', () => {
    expect(pickSteps(accounts, { who: 'claude', ready: false })).toEqual(['who']);
    expect(pickAt(accounts, { who: 'claude', ready: false })).toBe('end');
    expect(pickSteps(accounts, { who: 'anthropic', ready: false })).toEqual(['who', 'key']);
    expect(pickSteps(accounts, { who: 'codex', ready: false })).toEqual(['who', 'signIn']);
  });
});

describe('judging on a subscription (ai-jobs.ts, owner decision 2026-11-18)', () => {
  const accounts = readAiAccountList({ accounts: ACCOUNTS }) as AiAccountView[];
  const routes = ROUTES_WITH_PLANS.routes.filter((each) => each.kind !== 'local-endpoint') as never[];
  const facts = { accounts, routes, local: null, ollama: null };
  const through = { ...NO_JUDGING_ANSWERS, way: 'account' as const };

  it('a signed-in Claude is one step, its one route used without asking a model', () => {
    const claude = { ...through, account: 'claude' };
    expect(judgingSteps(facts, claude)).toEqual(['way', 'account']);
    expect(judgingAt(facts, claude)).toBe('end');
    expect(judgingRoute(facts, claude)).toBe('subscription-claude');
  });

  it('a Codex not signed in is signed in to, never asked for a key, and stays its step once it is', () => {
    const codex = { ...through, account: 'codex', signingIn: true };
    expect(judgingSteps(facts, codex)).toEqual(['way', 'account', 'signIn']);
    expect(judgingAt(facts, codex)).toBe('signIn');
    expect(judgingRoute(facts, codex)).toBeNull();
    const signedIn = {
      ...facts,
      accounts: accounts.map((each) => (each.id === 'codex' ? { ...each, hasCredential: true } : each)),
    };
    expect(judgingSteps(signedIn, codex)).toEqual(['way', 'account', 'signIn']);
    expect(judgingAt(signedIn, codex)).toBe('end');
    expect(judgingRoute(signedIn, codex)).toBe('subscription-codex');
  });

  it('a subscription’s route is always set up again, as only an enablement that names plans covers it', () => {
    const claude = routes.find((each: { id: string }) => each.id === 'subscription-claude');
    if (claude === undefined) throw new Error('the routes list Claude');
    const judges = [
      { judgeId: 'jdg_1', version: 1, kind: 'decision-model', provider: 'claude', model: 'default', revokedAt: null },
    ];
    expect(routeSetUp(claude, new Set(['decision-model']), judges)).toBe(false);
    // A key's route with the same facts is only picked.
    const keyed = routes.find((each: { id: string }) => each.id === 'gpt-6-luna-openrouter');
    if (keyed === undefined) throw new Error('the routes list GPT-6 Luna');
    const luna = [{ ...judges[0], provider: 'openrouter', model: 'openai/gpt-6-luna' }] as typeof judges;
    expect(routeSetUp(keyed, new Set(['decision-model']), luna)).toBe(true);
  });

  it('says one line for a subscription, and nothing for a key', () => {
    expect(judgingNotice(routes, 'claude')).toBe(CLAUDE_NOTICE);
    expect(judgingNotice(routes, 'codex')).toBe(CODEX_NOTICE);
    expect(judgingNotice(routes, 'openrouter')).toBeNull();
    expect(judgingNotice(routes, null)).toBeNull();
  });
});

describe('the AI part', () => {
  it('is a line per job, each with its ⓘ, what it runs on and how it stands', SLOW, async () => {
    const part = await openAi(bridgeWith());
    const judging = await line(part, 'judging');
    expect(judging.textContent).toContain(AI_PART_COPY.notSetUp);
    expect(within(judging).getByRole('button', { name: AI_PART_COPY.setUp })).toBeTruthy();
    const describe = await line(part, 'describe');
    expect(describe.querySelector('[data-slot="job-runs-on"]')?.textContent).toBe('Local Claude account');
    expect(describe.textContent).toContain(AI_PART_COPY.ready);
    expect(within(describe).getByRole('button', { name: AI_PART_COPY.change })).toBeTruthy();
    // I1: each term's ⓘ opens two or three plain sentences, never a line on the page.
    fireEvent.click(within(judging).getByRole('button', { name: 'About Judging' }));
    expect(await screen.findByText(JOB_INFO.judging[0] as string, {}, SLOW)).toBeTruthy();
    expect(part.textContent).not.toContain(JOB_INFO.describe[0]);
  });

  it('a job not set up marks AI on the rail', SLOW, async () => {
    await openAi(bridgeWith());
    const rail = screen.getByRole('navigation', { name: WORKSPACE_COPY.rail });
    await waitFor(() =>
      expect(
        within(rail)
          .getByRole('button', { name: /^AI/u })
          .querySelector('[data-slot="part-state"]')
          ?.getAttribute('data-tone'),
      ).toBe('warn'),
    );
  });
});

describe('the Judging journey (J1)', () => {
  it('ticks what is answered, skips a key already added, and ends using it here', SLOW, async () => {
    const bridge = bridgeWith();
    const part = await openAi(bridge);
    fireEvent.click(within(await line(part, 'judging')).getByRole('button', { name: AI_PART_COPY.setUp }));
    const dialog = await journey();
    expect(within(dialog).getByText(AI_PART_COPY.where)).toBeTruthy();
    // Through OpenRouter, whose key is there, and which reaches two models: three steps.
    expect(stepOf(dialog)).toBe(JOURNEY_COPY.step(1, 3));
    expect(choice(dialog, 'account').textContent).toContain(AI_PART_COPY.isReady('OpenRouter'));
    fireEvent.click(choice(dialog, 'account'));
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
    await waitFor(() => expect(within(dialog).getByText(AI_PART_COPY.which)).toBeTruthy());
    expect(stepOf(dialog)).toBe(JOURNEY_COPY.step(2, 3));
    expect(ticked(dialog)).toEqual([`${AI_PART_COPY.done.way}: ${AI_PART_COPY.wayAccount}`]);
    // The ready account is offered first, and chosen already.
    expect(choice(dialog, 'openrouter').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
    await waitFor(() => expect(within(dialog).getByText(AI_PART_COPY.model)).toBeTruthy());
    // No key step: the key is there, and said so in the ticked step.
    expect(ticked(dialog)).toEqual([
      `${AI_PART_COPY.done.way}: ${AI_PART_COPY.wayAccount}`,
      `${AI_PART_COPY.done.account}: ${AI_PART_COPY.keyAlready('OpenRouter')}`,
    ]);
    expect(stepOf(dialog)).toBe(JOURNEY_COPY.step(3, 3));
    expect(choice(dialog, 'jev-1.14-openrouter').textContent).toContain(AI_PART_COPY.suggested);
    fireEvent.click(choice(dialog, 'gpt-6-luna-openrouter'));
    // Where a message goes, for the model chosen, before it is used.
    expect(dialog.querySelector('[data-slot="where-goes"]')?.textContent).toContain('openrouter.ai');
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.applyHere('Acme Studio') }));
    await waitFor(() =>
      expect(callsOf(bridge, 'tenantJobs')).toEqual([
        { kind: 'tenantJobs', word: 'acme', job: 'judging', value: 'gpt-6-luna-openrouter' },
      ]),
    );
    // OpenRouter is allowed here already; the judge is set up on this Mac first, as nothing was.
    expect(callsOf(bridge, 'eventsAiEnable')).toEqual([]);
    expect(callsOf(bridge, 'judgeSetup')).toEqual([
      { kind: 'judgeSetup', judgeKind: 'decision-model', route: 'gpt-6-luna-openrouter' },
    ]);
    // It ends where judging now lives: the AI part, saying so.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText(AI_PART_COPY.setUpDone('Judging', 'Acme Studio'), {}, SLOW)).toBeTruthy();
  });

  it('a judge already set up on this Mac is only picked here', SLOW, async () => {
    const bridge = bridgeWith({
      overrides: {
        judgeKindsList: [{ kind: 'typesafe', state: 'enabled', version: 1 }],
        judgesList: [
          {
            judgeId: 'jdg_1',
            version: 1,
            kind: 'typesafe',
            provider: 'openrouter',
            model: 'typesafe/jev-1.14',
            revokedAt: null,
          },
        ],
      },
    });
    const part = await openAi(bridge);
    fireEvent.click(within(await line(part, 'judging')).getByRole('button', { name: AI_PART_COPY.setUp }));
    const dialog = await journey();
    fireEvent.click(choice(dialog, 'account'));
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
    await waitFor(() => expect(within(dialog).getByText(AI_PART_COPY.which)).toBeTruthy());
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
    await waitFor(() => expect(within(dialog).getByText(AI_PART_COPY.model)).toBeTruthy());
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.applyHere('Acme Studio') }));
    await waitFor(() =>
      expect(callsOf(bridge, 'tenantJobs')).toEqual([
        { kind: 'tenantJobs', word: 'acme', job: 'judging', value: 'jev-1.14-openrouter' },
      ]),
    );
    expect(callsOf(bridge, 'judgeSetup')).toEqual([]);
  });

  it('a missing key is typed in place, goes to the keychain, and the account is allowed here', SLOW, async () => {
    const bridge = bridgeWith();
    const part = await openAi(bridge);
    fireEvent.click(within(await line(part, 'judging')).getByRole('button', { name: AI_PART_COPY.setUp }));
    const dialog = await journey();
    fireEvent.click(choice(dialog, 'account'));
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
    await waitFor(() => expect(within(dialog).getByText(AI_PART_COPY.which)).toBeTruthy());
    expect(choice(dialog, 'typesafe').textContent).toContain(AI_PART_COPY.needsKey);
    fireEvent.click(choice(dialog, 'typesafe'));
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
    const field = await within(dialog).findByLabelText(AI_PART_COPY.keyField('TypeSafe'), {}, SLOW);
    fireEvent.change(field, { target: { value: 'fake-key' } });
    // One model through TypeSafe: saving the key ends the journey.
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.saveAndUse('Acme Studio') }));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'providerKeySet').map((call) => call.args)).toEqual([
        ['typesafe', 'fake-key'],
      ]),
    );
    // The key never goes through a `cli` call, and the field is emptied.
    expect(JSON.stringify(callsOf(bridge, 'tenantJobs'))).not.toContain('fake-key');
    await waitFor(() =>
      expect(callsOf(bridge, 'tenantJobs')).toEqual([
        { kind: 'tenantJobs', word: 'acme', job: 'judging', value: 'jev-1.14-typesafe' },
      ]),
    );
    expect(callsOf(bridge, 'eventsAiEnable')).toEqual([
      { kind: 'eventsAiEnable', account: 'typesafe', tenants: ['acme'] },
    ]);
  });

  it('Ollama not answering is a state with its action, and the way through an account instead', SLOW, async () => {
    const bridge = bridgeWith();
    const part = await openAi(bridge);
    fireEvent.click(within(await line(part, 'judging')).getByRole('button', { name: AI_PART_COPY.setUp }));
    const dialog = await journey();
    await waitFor(() => expect(choice(dialog, 'mac').textContent).toContain(AI_PART_COPY.ollamaNot));
    fireEvent.click(choice(dialog, 'mac'));
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
    const state = await waitFor(() => {
      const found = dialog.querySelector<HTMLElement>('[data-slot="ollama-state"]');
      if (found === null) throw new Error('no state');
      return found;
    }, SLOW);
    expect(within(state).getByRole('button', { name: AI_PART_COPY.checkAgain })).toBeTruthy();
    const asked = callsOf(bridge, 'judgeLocalStatus').length;
    fireEvent.click(within(state).getByRole('button', { name: AI_PART_COPY.checkAgain }));
    await waitFor(() => expect(callsOf(bridge, 'judgeLocalStatus').length).toBeGreaterThan(asked));
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.useAccount }));
    expect(await within(dialog).findByText(AI_PART_COPY.which, {}, SLOW)).toBeTruthy();
  });

  it('with Ollama ready, On this Mac sets this Mac’s judge up and uses it, in one step', SLOW, async () => {
    const bridge = bridgeWith({ overrides: { judgeLocalStatus: OLLAMA_READY } });
    const part = await openAi(bridge);
    fireEvent.click(within(await line(part, 'judging')).getByRole('button', { name: AI_PART_COPY.setUp }));
    const dialog = await journey();
    await waitFor(() => expect(choice(dialog, 'mac').textContent).toContain(AI_PART_COPY.ollamaRunning));
    fireEvent.click(choice(dialog, 'mac'));
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.applyHere('Acme Studio') }));
    await waitFor(() =>
      expect(callsOf(bridge, 'tenantJobs')).toEqual([
        { kind: 'tenantJobs', word: 'acme', job: 'judging', value: 'this-mac-ollama' },
      ]),
    );
    expect(callsOf(bridge, 'eventsAiEnable')).toEqual([
      { kind: 'eventsAiEnable', account: 'ollama', tenants: ['acme'] },
    ]);
    expect(callsOf(bridge, 'judgeSetup')).toEqual([
      { kind: 'judgeSetup', judgeKind: 'local-endpoint', url: 'http://127.0.0.1:11434', model: 'nimble' },
    ]);
  });

  it(
    'where nothing attests the app, each change goes to a terminal, and the rest follows when it is done',
    SLOW,
    async () => {
      platform.mac = false;
      const bridge = bridgeWith();
      const part = await openAi(bridge);
      fireEvent.click(within(await line(part, 'analyse')).getByRole('button', { name: AI_PART_COPY.change }));
      const dialog = await journey();
      fireEvent.click(choice(dialog, 'anthropic'));
      fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
      // Its key is asked at the terminal too, which asks for it there, hidden.
      const field = await within(dialog).findByLabelText(AI_PART_COPY.keyField('Anthropic'), {}, SLOW);
      fireEvent.change(field, { target: { value: 'fake-key' } });
      fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.saveAndUse('Acme Studio') }));
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Do it in Terminal' }, SLOW));
      await waitFor(() =>
        expect(bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args)).toEqual([
          { kind: 'providerKeySet', provider: 'anthropic' },
        ]),
      );
      expect(bridge.calls.filter((call) => call.command === 'providerKeySet')).toEqual([]);
    },
  );
});

describe('the Judging journey on a subscription (owner decision 2026-11-18)', () => {
  it('lists Claude and Codex in Which account?, says one line, and sets the judge up on Claude', SLOW, async () => {
    const bridge = bridgeWith({ overrides: { judgeRoutes: ROUTES_WITH_PLANS } });
    const part = await openAi(bridge);
    fireEvent.click(within(await line(part, 'judging')).getByRole('button', { name: AI_PART_COPY.setUp }));
    const dialog = await journey();
    fireEvent.click(choice(dialog, 'account'));
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
    await waitFor(() => expect(within(dialog).getByText(AI_PART_COPY.which)).toBeTruthy());
    // Like any account: signed in or not, beside the keys.
    expect(choice(dialog, 'claude').textContent).toContain(AI_PART_COPY.signedIn);
    expect(choice(dialog, 'codex').textContent).toContain(AI_PART_COPY.notSignedIn);
    expect(choice(dialog, 'openrouter').textContent).toContain(AI_PART_COPY.keyAdded);
    fireEvent.click(choice(dialog, 'claude'));
    // Its one line, and nothing more.
    expect(dialog.querySelector('[data-slot="judging-notice"]')?.textContent).toBe(CLAUDE_NOTICE);
    expect(dialog.querySelector('[data-slot="where-goes"]')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.applyHere('Acme Studio') }));
    await waitFor(() =>
      expect(callsOf(bridge, 'tenantJobs')).toEqual([
        { kind: 'tenantJobs', word: 'acme', job: 'judging', value: 'subscription-claude' },
      ]),
    );
    // Claude is allowed here already (Describe it uses it); the judge is set up on this Mac first.
    expect(callsOf(bridge, 'eventsAiEnable')).toEqual([]);
    expect(callsOf(bridge, 'judgeSetup')).toEqual([
      { kind: 'judgeSetup', judgeKind: 'decision-model', route: 'subscription-claude' },
    ]);
  });

  it('Codex not signed in is signed in to in the background, then allowed here and used', SLOW, async () => {
    let signedIn = false;
    const bridge = bridgeWith({
      overrides: {
        judgeRoutes: ROUTES_WITH_PLANS,
        // As the event service lists it: a subscription's sign-in is said only when its program is asked (`check`).
        eventsAiList: (call: Call) => ({
          accounts: ACCOUNTS.map((each) =>
            each.id === 'codex'
              ? { ...each, hasCredential: (call as { check?: boolean }).check === true ? signedIn : null }
              : each,
          ),
        }),
      },
    });
    const { aiSignIn } = bridge;
    bridge.aiSignIn = (account) => {
      signedIn = true;
      return aiSignIn(account);
    };
    const part = await openAi(bridge);
    fireEvent.click(within(await line(part, 'judging')).getByRole('button', { name: AI_PART_COPY.setUp }));
    const dialog = await journey();
    fireEvent.click(choice(dialog, 'account'));
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
    await waitFor(() => expect(within(dialog).getByText(AI_PART_COPY.which)).toBeTruthy());
    fireEvent.click(choice(dialog, 'codex'));
    expect(dialog.querySelector('[data-slot="judging-notice"]')?.textContent).toBe(CODEX_NOTICE);
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
    await waitFor(() => expect(within(dialog).getByText(AI_PART_COPY.signInTo('Codex'))).toBeTruthy());
    // No key is asked for: its own sign-in, and still the one line.
    expect(dialog.querySelector('input[type="password"]')).toBeNull();
    expect(dialog.querySelector('[data-slot="judging-notice"]')?.textContent).toBe(CODEX_NOTICE);
    const use = within(dialog).getByRole('button', { name: AI_PART_COPY.applyHere('Acme Studio') });
    expect((use as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.signIn }));
    await waitFor(() =>
      expect(
        (within(dialog).getByRole('button', { name: AI_PART_COPY.applyHere('Acme Studio') }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.applyHere('Acme Studio') }));
    await waitFor(() =>
      expect(callsOf(bridge, 'tenantJobs')).toEqual([
        { kind: 'tenantJobs', word: 'acme', job: 'judging', value: 'subscription-codex' },
      ]),
    );
    // Allowing Codex here is the person's change, as any AI account's is.
    expect(callsOf(bridge, 'eventsAiEnable')).toEqual([
      { kind: 'eventsAiEnable', account: 'codex', tenants: ['acme'] },
    ]);
    expect(callsOf(bridge, 'judgeSetup')).toEqual([
      { kind: 'judgeSetup', judgeKind: 'decision-model', route: 'subscription-codex' },
    ]);
  });
});

describe('judging, where nothing attests the app', () => {
  it('sets the judge up at a terminal, and the job follows once it is done there', SLOW, async () => {
    platform.mac = false;
    const bridge = bridgeWith();
    const part = await openAi(bridge);
    fireEvent.click(within(await line(part, 'judging')).getByRole('button', { name: AI_PART_COPY.setUp }));
    const dialog = await journey();
    fireEvent.click(choice(dialog, 'account'));
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
    await waitFor(() => expect(within(dialog).getByText(AI_PART_COPY.which)).toBeTruthy());
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
    await waitFor(() => expect(within(dialog).getByText(AI_PART_COPY.model)).toBeTruthy());
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.applyHere('Acme Studio') }));
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Do it in Terminal' }, SLOW));
    await waitFor(() =>
      expect(bridge.calls.filter((call) => call.command === 'openInTerminal').map((call) => call.args)).toEqual([
        { kind: 'atTerminal', call: { kind: 'judgeSetup', judgeKind: 'typesafe', route: 'jev-1.14-openrouter' } },
      ]),
    );
    expect(callsOf(bridge, 'judgeSetup')).toEqual([]);
    expect(callsOf(bridge, 'tenantJobs')).toEqual([]);
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Done' }, SLOW));
    await waitFor(() =>
      expect(callsOf(bridge, 'tenantJobs')).toEqual([
        { kind: 'tenantJobs', word: 'acme', job: 'judging', value: 'jev-1.14-openrouter' },
      ]),
    );
  });
});

describe('the Describe it and Analyse journeys', () => {
  it('a ready account is one step, and uses it here', SLOW, async () => {
    const bridge = bridgeWith();
    const part = await openAi(bridge, 'northwind');
    fireEvent.click(within(await line(part, 'describe')).getByRole('button', { name: AI_PART_COPY.setUp }));
    const dialog = await journey();
    expect(within(dialog).getByText(AI_PART_COPY.describeWho)).toBeTruthy();
    expect(stepOf(dialog)).toBe(JOURNEY_COPY.step(1, 1));
    expect(choice(dialog, 'claude').textContent).toContain(AI_PART_COPY.signedIn);
    expect(choice(dialog, 'anthropic').textContent).toContain(AI_PART_COPY.needsKey);
    // The ready key is preset, never the local Claude, though it is first and signed in: that is the person's pick.
    expect(choice(dialog, 'openrouter').getAttribute('aria-checked')).toBe('true');
    expect(choice(dialog, 'claude').getAttribute('aria-checked')).toBe('false');
    fireEvent.click(choice(dialog, 'claude'));
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.applyHere('Northwind') }));
    await waitFor(() =>
      expect(callsOf(bridge, 'tenantJobs')).toEqual([
        { kind: 'tenantJobs', word: 'northwind', job: 'describe', value: 'claude' },
      ]),
    );
    expect(callsOf(bridge, 'eventsAiEnable')).toEqual([
      { kind: 'eventsAiEnable', account: 'claude', tenants: ['northwind'] },
    ]);
  });

  it('Analyse offers the signed-in Claude and Codex first, and uses Claude here', SLOW, async () => {
    const bridge = bridgeWith();
    const part = await openAi(bridge);
    fireEvent.click(within(await line(part, 'analyse')).getByRole('button', { name: AI_PART_COPY.change }));
    const dialog = await journey();
    expect(within(dialog).getByText(AI_PART_COPY.analyseWho)).toBeTruthy();
    expect([...dialog.querySelectorAll('[data-choice]')].map((each) => each.getAttribute('data-choice'))).toEqual([
      'claude',
      'codex',
      'openrouter',
      'anthropic',
    ]);
    expect(choice(dialog, 'claude').textContent).toContain(AI_PART_COPY.signedIn);
    expect(choice(dialog, 'codex').textContent).toContain(AI_PART_COPY.notSignedIn);
    // What Analyse runs on now is preset; a local account only once the person picks it.
    expect(choice(dialog, 'openrouter').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(choice(dialog, 'claude'));
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.applyHere('Acme Studio') }));
    await waitFor(() =>
      expect(callsOf(bridge, 'tenantJobs')).toEqual([
        { kind: 'tenantJobs', word: 'acme', job: 'analyse', value: 'claude' },
      ]),
    );
  });

  it('an account with no key asks for it, ticking the account above', SLOW, async () => {
    const bridge = bridgeWith();
    const part = await openAi(bridge);
    fireEvent.click(within(await line(part, 'analyse')).getByRole('button', { name: AI_PART_COPY.change }));
    const dialog = await journey();
    fireEvent.click(choice(dialog, 'anthropic'));
    fireEvent.click(within(dialog).getByRole('button', { name: AI_PART_COPY.next }));
    await within(dialog).findByLabelText(AI_PART_COPY.keyField('Anthropic'), {}, SLOW);
    expect(stepOf(dialog)).toBe(JOURNEY_COPY.step(2, 2));
    expect(ticked(dialog)).toEqual([`${AI_PART_COPY.done.who}: Anthropic`]);
  });
});

describe('Stop using it here', () => {
  it('lists what stops first, then clears the job and takes the account out here', SLOW, async () => {
    const bridge = bridgeWith({
      overrides: {
        eventsAiUses: {
          account: 'openrouter',
          workflows: [{ ruleId: 'invoices', version: 1, tenant: 'acme', uses: [{ via: 'generate', step: 'sum' }] }],
        },
      },
    });
    const part = await openAi(bridge);
    const analyse = await line(part, 'analyse');
    fireEvent.click(within(analyse).getByRole('button', { name: AI_PART_COPY.more('Analyse') }));
    fireEvent.click(
      await screen.findByRole(
        'menuitem',
        { name: AI_PART_COPY.stopUsing(AI_PART_COPY.forJob('OpenRouter', 'Analyse')) },
        SLOW,
      ),
    );
    const sheet = await screen.findByRole('dialog', {}, SLOW);
    expect(await within(sheet).findByText('invoices', {}, SLOW)).toBeTruthy();
    // No other job here runs on OpenRouter: the sheet says, in a plain line, that it leaves Acme too.
    expect(within(sheet).getByText(AI_PART_COPY.takesOut('OpenRouter', 'Acme Studio'))).toBeTruthy();
    expect(callsOf(bridge, 'tenantJobs')).toEqual([]);
    fireEvent.click(within(sheet).getByRole('button', { name: AI_PART_COPY.stopItAnd(1) }));
    await waitFor(() =>
      expect(callsOf(bridge, 'eventsAiDisable')).toEqual([
        { kind: 'eventsAiDisable', account: 'openrouter', tenants: ['acme'] },
      ]),
    );
    expect(callsOf(bridge, 'tenantJobs')).toEqual([{ kind: 'tenantJobs', word: 'acme', job: 'analyse' }]);
  });

  it('an account another job here still runs on stays, and nothing says it leaves', SLOW, async () => {
    // Describe it and Analyse both run on OpenRouter: stopping one keeps it in the workspace for the other.
    const bridge = bridgeWith({
      overrides: {
        tenantsList: [{ ...TENANTS[0], jobs: { describe: 'openrouter', analyse: 'openrouter' } }, TENANTS[1]],
      },
    });
    const part = await openAi(bridge);
    const analyse = await line(part, 'analyse');
    fireEvent.click(within(analyse).getByRole('button', { name: AI_PART_COPY.more('Analyse') }));
    fireEvent.click(
      await screen.findByRole(
        'menuitem',
        { name: AI_PART_COPY.stopUsing(AI_PART_COPY.forJob('OpenRouter', 'Analyse')) },
        SLOW,
      ),
    );
    const sheet = await screen.findByRole('dialog', {}, SLOW);
    expect(await within(sheet).findByText(AI_PART_COPY.nothingStops.analyse, {}, SLOW)).toBeTruthy();
    expect(within(sheet).queryByText(AI_PART_COPY.takesOut('OpenRouter', 'Acme Studio'))).toBeNull();
    fireEvent.click(within(sheet).getByRole('button', { name: AI_PART_COPY.stopIt }));
    await waitFor(() =>
      expect(callsOf(bridge, 'tenantJobs')).toEqual([{ kind: 'tenantJobs', word: 'acme', job: 'analyse' }]),
    );
    expect(callsOf(bridge, 'eventsAiDisable')).toEqual([]);
  });
});
