import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import judgesContract from '../../../../packages/events-daemon/test/fixtures/judges/desktop-contract-judges-v1.json';
import { BridgeProvider } from '../bridge-context.tsx';
import { PROVIDERS_COPY } from '../components/judges/copy.ts';
import type { Call } from '../ipc.ts';
import { readJudgeRoutes, readLocalJudgeRoute, readProviders } from '../providers.ts';
import { asksHostedJudge, whatLeaves } from '../rule-editor/submit.ts';
import { RuleReview } from '../screens/events/RuleReview.tsx';
import { ADD_AI_COPY } from '../screens/tenant/AddAiAccount.tsx';
import { AI_ACCOUNTS_COPY } from '../screens/tenant/AiAccounts.tsx';
import { createFakeBridge, type FakeBridge } from './fake-bridge.ts';
import layaUnavailable from './fixtures/events-judge-model-status.unavailable-placeholder.json';
import { renderApp } from './render.tsx';

/*
 * Any decision model, from the app (0.37, J10): Settings → AI providers lists each provider, and Judges sets up a model
 * and a route from the event service's own list. A key never goes through a `cli` call.
 */

vi.mock('../platform.ts', () => ({ isMac: () => true }));

const SLOW = 30_000;

const row = (over: Record<string, unknown>) => ({
  family: 'jev',
  modelName: 'Jev 1.14',
  kind: 'typesafe',
  provider: 'openrouter',
  routeName: 'OpenRouter',
  host: 'openrouter.ai',
  model: 'typesafe/jev-1.14',
  destination: 'Sent to OpenRouter (openrouter.ai), which passes them to Jev.',
  keeps: ['It keeps little.'],
  ...over,
});

const ROUTES = {
  routes: [
    row({ id: 'jev-1.14-openrouter' }),
    row({ id: 'jev-1.14-vercel', provider: 'vercel', routeName: 'Vercel AI Gateway', host: 'ai-gateway.vercel.sh' }),
    row({
      id: 'decider-1.2-vercel',
      family: 'decider',
      modelName: 'Decider V1.2 27B, by Perplexity',
      kind: 'decision-model',
      provider: 'vercel',
      routeName: 'Vercel AI Gateway',
      host: 'ai-gateway.vercel.sh',
      model: 'perplexity/pplx-decider-v1.2',
      destination: "Sent to Vercel AI Gateway (ai-gateway.vercel.sh), which passes them to Perplexity's Decider.",
      keeps: ['Vercel deletes what it passes on.'],
    }),
    row({
      id: 'gpt-6-luna-openai',
      family: 'gpt-6-luna',
      modelName: 'GPT-6 Luna, by OpenAI',
      kind: 'decision-model',
      provider: 'openai',
      routeName: 'OpenAI',
      host: 'api.openai.com',
      model: 'gpt-6-luna',
    }),
  ],
};

function at(name: string) {
  const found = (
    judgesContract as unknown as { vectors: { name: string; kinds: unknown[]; judges: unknown[] }[] }
  ).vectors.find((vector) => vector.name === name);
  if (found === undefined) throw new Error(`no judges vector ${name}`);
  return structuredClone(found);
}

function _bridgeWith(keys: Record<string, boolean>, vector = at('fresh')): FakeBridge {
  return createFakeBridge(
    {},
    {
      version: () => '0.37.0',
      eventsRules: [],
      eventsDeliveries: [],
      eventsJudgeModelStatus: layaUnavailable,
      judgeKindsList: () => vector.kinds,
      judgesList: () => vector.judges,
      judgeRoutes: () => ROUTES,
      providerList: () => ({
        providers: ['typesafe', 'openrouter', 'anthropic', 'linear', 'vercel', 'openai'].map((id) => ({
          id,
          name: id,
          hasKey: keys[id] === true,
        })),
      }),
      judgeSetup: () => ({}),
    },
  );
}

const cliCalls = (bridge: FakeBridge): Call[] =>
  bridge.calls.filter((call) => call.command === 'cli').map((call) => call.args as Call);

describe('what the app reads', () => {
  it('an event service without the newer providers still reads, with no key for them', () => {
    expect(
      readProviders({
        providers: [
          { id: 'typesafe', hasKey: true },
          { id: 'openrouter', hasKey: false },
        ],
      }),
    ).toEqual({ typesafe: true, openrouter: false, vercel: false, openai: false });
  });

  it('a route the app cannot use is left out, and an answer that is not the list is no list', () => {
    expect(readJudgeRoutes(ROUTES)?.length).toBe(4);
    expect(readJudgeRoutes({ routes: [row({ id: 'x', provider: 'someone-else' })] })).toEqual([]);
    expect(readJudgeRoutes({ routes: [row({ id: 'x', kind: 'laya' })] })).toEqual([]);
    expect(readJudgeRoutes({ routes: [row({ id: 'Not Valid' })] })).toEqual([]);
    expect(readJudgeRoutes({ routes: [{ id: 'x' }] })).toBeNull();
    expect(readJudgeRoutes(null)).toBeNull();
  });

  it('a subscription’s route names no host and says its one line; one that does otherwise is left out', () => {
    const plan = row({
      id: 'subscription-claude',
      family: 'subscription',
      modelName: 'Claude, on your plan',
      kind: 'decision-model',
      provider: 'claude',
      aiAccount: 'claude',
      routeName: 'Claude Code',
      host: null,
      model: 'default',
      notice: 'Every message judged uses your Claude plan.',
    });
    expect(readJudgeRoutes({ routes: [...ROUTES.routes, plan] })?.map((route) => route.id)).toEqual([
      'jev-1.14-openrouter',
      'jev-1.14-vercel',
      'decider-1.2-vercel',
      'gpt-6-luna-openai',
      'subscription-claude',
    ]);
    expect(readJudgeRoutes({ routes: [{ ...plan, notice: undefined }] })).toEqual([]);
    expect(readJudgeRoutes({ routes: [{ ...plan, host: 'api.anthropic.com' }] })).toEqual([]);
    // A key's route must still name its host.
    expect(readJudgeRoutes({ routes: [row({ id: 'jev-1.14-openrouter', host: null })] })).toBeNull();
  });

  it('this Mac’s route, which names no host or model, is read apart and leaves the hosted ones as they are', () => {
    const local = {
      id: 'this-mac-ollama',
      family: 'local',
      modelName: 'Your model on this Mac',
      kind: 'local-endpoint',
      provider: 'ollama',
      aiAccount: 'ollama',
      routeName: 'this Mac',
      host: null,
      model: null,
      destination: 'Judged by a model server on this Mac, and never leave it.',
      keeps: ['Nothing leaves this Mac.'],
    };
    const listed = { routes: [...ROUTES.routes, local] };
    expect(readJudgeRoutes(listed)?.map((route) => route.id)).toEqual([
      'jev-1.14-openrouter',
      'jev-1.14-vercel',
      'decider-1.2-vercel',
      'gpt-6-luna-openai',
    ]);
    expect(readLocalJudgeRoute(listed)).toEqual({
      id: 'this-mac-ollama',
      aiAccount: 'ollama',
      destination: local.destination,
    });
    // Only the local model server's: never another account, an id the grammar refuses, or a row that says a host.
    expect(readLocalJudgeRoute(ROUTES)).toBeNull();
    expect(readLocalJudgeRoute({ routes: [{ ...local, aiAccount: 'laya' }] })).toBeNull();
    expect(readLocalJudgeRoute({ routes: [{ ...local, id: 'Not Valid' }] })).toBeNull();
    expect(readLocalJudgeRoute({ routes: [{ ...local, host: 'example.com' }] })).toBeNull();
    expect(readLocalJudgeRoute(null)).toBeNull();
  });
});

describe('what a workflow’s approval says leaves this Mac', () => {
  const says = (judge: Record<string, string>) =>
    whatLeaves({ agentic: { judge, inputs: ['subject'] } })
      .flat()
      .map((part) => part.text)
      .join('');

  it('names the provider and the company a gateway passes the fields to, for every kind of hosted judge', () => {
    expect(says({ kind: 'decision-model', provider: 'vercel', model: 'perplexity/pplx-decider-v1.2' })).toContain(
      'Vercel AI Gateway (ai-gateway.vercel.sh), which passes it to Perplexity',
    );
    expect(says({ kind: 'decision-model', provider: 'openrouter', model: 'upstage/solar-decide-20260928' })).toContain(
      'OpenRouter (openrouter.ai), which passes it to Upstage',
    );
    expect(says({ kind: 'decision-model', provider: 'openai', model: 'gpt-6-luna' })).toContain(
      'OpenAI (api.openai.com)',
    );
    expect(says({ kind: 'typesafe', provider: 'vercel', model: 'typesafe-ai/jev-1.14.0' })).toContain(
      'Vercel AI Gateway (ai-gateway.vercel.sh), which passes it to TypeSafe',
    );
    expect(says({ kind: 'typesafe', provider: 'typesafe', model: 'jev-1.13.0' })).toContain(
      'TypeSafe (api.typesafe.ai)',
    );
  });

  it('names the company and the plan for a judge on the person’s own subscription', () => {
    expect(says({ kind: 'decision-model', provider: 'claude', model: 'default', endpoint: 'cli:claude' })).toContain(
      'go to Anthropic, through Claude Code on this Mac, on your Claude plan.',
    );
    expect(says({ kind: 'decision-model', provider: 'codex', model: 'default', endpoint: 'cli:codex' })).toContain(
      'go to OpenAI, through Codex on this Mac, on your ChatGPT plan.',
    );
  });
});

describe('a judge in a workflow’s flow', () => {
  const luna = {
    judgeId: 'decision-model',
    version: 1,
    kind: 'decision-model',
    provider: 'openai',
    model: 'gpt-6-luna',
  };
  const queueOnly = {
    targets: [{ targetId: 'queue-1', version: 1, kind: 'queue' }],
    flow: { steps: { ask: { kind: 'judge', ask: { judge: luna, inputs: ['/subject'] } } } },
  };
  const text = (lines: ReturnType<typeof whatLeaves>) => lines.map((line) => line.map((part) => part.text).join(''));

  it('a judge step on a route with only a queue target never says nothing leaves, and says where it goes', () => {
    const lines = text(whatLeaves(queueOnly, readJudgeRoutes(ROUTES)));
    expect(lines.join(' ')).not.toContain('Nothing leaves this Mac');
    expect(lines[0]).toContain('OpenAI (api.openai.com)');
    expect(lines[1]).toBe('It keeps little.');
  });

  it('a route step’s judge is named too', () => {
    const lines = text(
      whatLeaves({
        flow: { steps: { pick: { kind: 'route', inputs: ['/text'], judge: { judge: luna, question: 'Which?' } } } },
      }),
    );
    expect(lines.join(' ')).toContain('OpenAI (api.openai.com)');
    expect(asksHostedJudge({ flow: { steps: { pick: { kind: 'route', judge: { judge: luna } } } } })).toBe(true);
  });

  it('without the routes list it still says where the fields go, and that the rest could not be read', () => {
    const lines = text(whatLeaves(queueOnly));
    expect(lines[0]).toContain('OpenAI (api.openai.com)');
    expect(lines[1]).toContain('could not be read');
  });

  it('a judge the app cannot name is shown as written, never left out', () => {
    const odd = { judgeId: 'x', version: 1, kind: 'something-new', provider: 'someone' };
    const lines = text(whatLeaves({ flow: { steps: { ask: { kind: 'judge', ask: { judge: odd } } } } }));
    expect(lines.join(' ')).toContain('something-new');
    expect(lines.join(' ')).not.toContain('Nothing leaves this Mac');
  });

  it('a local judge in a flow and a queue target is still nothing leaving this Mac', () => {
    const local = { judgeId: 'local-model', version: 1, kind: 'local-endpoint', provider: 'ollama', model: 'nimble' };
    const rule = { flow: { steps: { ask: { kind: 'judge', ask: { judge: local } } } } };
    expect(text(whatLeaves(rule))).toEqual(['Nothing leaves this Mac.']);
    expect(asksHostedJudge(rule)).toBe(false);
  });

  it('one judge the gate and a step share is named once, with the fields of both', () => {
    const rule = {
      agentic: { judge: luna, inputs: ['/subject'] },
      flow: { steps: { ask: { kind: 'judge', ask: { judge: luna, inputs: ['/from/address'] } } } },
    };
    expect(text(whatLeaves(rule, readJudgeRoutes(ROUTES))).filter((line) => line.startsWith('To judge')).length).toBe(
      1,
    );
  });
});

describe('the review a person approves', () => {
  describe('a local judge the service could not ask', () => {
    const local = {
      judgeId: 'local-model',
      version: 1,
      kind: 'local-endpoint',
      provider: 'ollama',
      model: 'nimble',
      endpoint: 'http://127.0.0.1:11434/v1/systemone',
    };
    const reviewWith = (state: string | Error) => {
      const bridge = createFakeBridge(
        {},
        {
          judgeLocalStatus: () => {
            if (state instanceof Error) throw state;
            return {
              state,
              address: 'http://127.0.0.1:11434',
              model: 'nimble',
              version: null,
              minimumVersion: '0.35.0',
            };
          },
        },
      );
      render(
        <BridgeProvider bridge={bridge}>
          <RuleReview
            review={{
              ruleId: 'acme-mail',
              version: 1,
              approvalId: 'apr_a',
              digest: 'a'.repeat(64),
              rule: { agentic: { judge: local, inputs: ['/subject'] }, targets: [] },
              running: null,
            }}
            names={new Map()}
            onApproved={() => undefined}
            onClosed={() => undefined}
            onDone={() => undefined}
          />
        </BridgeProvider>,
      );
      return bridge;
    };

    it.each(['nothing-answering', 'unrecognised'])(
      '%s says nothing checked it, beside “Nothing leaves”',
      async (state) => {
        reviewWith(state);
        const line = await screen.findByText(/The model server at http:\/\/127\.0\.0\.1:11434 didn’t answer/u);
        expect(line.textContent).toContain('nothing checked that it runs nimble on this Mac');
        expect(screen.getByText('Nothing leaves this Mac.')).toBeTruthy();
      },
    );

    it('a call that fails says the same: it is not passed as fine', async () => {
      reviewWith(new Error('no'));
      expect(await screen.findByText(/nothing checked that it runs nimble/u)).toBeTruthy();
    });

    it.each(['ready', 'model-missing', 'too-old'])('%s adds nothing', async (state) => {
      const bridge = reviewWith(state);
      await waitFor(() =>
        expect(bridge.calls.some(({ args }) => (args as { kind?: unknown }).kind === 'judgeLocalStatus')).toBe(true),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.queryByText(/nothing checked/u)).toBeNull();
    });
  });

  it('a workflow whose only judge is a flow step on OpenAI says so, what is kept, and not that nothing leaves', {
    timeout: SLOW,
  }, async () => {
    const judge = {
      judgeId: 'decision-model',
      version: 1,
      kind: 'decision-model',
      provider: 'openai',
      model: 'gpt-6-luna',
    };
    const bridge = createFakeBridge({}, { judgeRoutes: () => ROUTES });
    render(
      <BridgeProvider bridge={bridge}>
        <RuleReview
          review={{
            ruleId: 'wf',
            version: 1,
            approvalId: 'ap_01ARZ3NDEKTSV4RRFFQ69G5FAV',
            digest: 'a'.repeat(64),
            rule: {
              ruleId: 'wf',
              version: 1,
              targets: [{ targetId: 'queue-1', version: 1, kind: 'queue' }],
              flow: { steps: { ask: { kind: 'judge', ask: { judge, inputs: ['/subject'] } } } },
            },
            running: null,
          }}
          names={{} as never}
          onApproved={() => undefined}
          onClosed={() => undefined}
          onDone={() => undefined}
        />
      </BridgeProvider>,
    );
    const section = await screen.findByRole('region', { name: 'What leaves this Mac:' }, { timeout: SLOW });
    expect(within(section).queryByText('Nothing leaves this Mac.')).toBeNull();
    expect(section.textContent).toContain('OpenAI (api.openai.com)');
    expect(await within(section).findByText('It keeps little.', {}, { timeout: SLOW })).toBeTruthy();
  });
});

describe('AI accounts', () => {
  it('offers every provider the event service keeps a key for, and a key added there can be set at the terminal', {
    timeout: SLOW,
  }, async () => {
    const bridge = createFakeBridge(
      {},
      {
        version: '0.37.0',
        judgesList: [],
        eventsAiList: {
          accounts: ['typesafe', 'openrouter', 'vercel', 'openai', 'anthropic'].map((id) => ({
            id,
            kind: 'key',
            hasCredential: id === 'vercel',
            in: [],
          })),
        },
      },
    );
    renderApp(bridge, { screen: 'ai-accounts' });
    // The list holds the key added; the others are offered by + Add.
    const item = await waitFor(
      () => {
        const found = document.querySelector<HTMLElement>('[data-ai-row="vercel"] button');
        if (found === null) throw new Error('no Vercel row');
        return found;
      },
      { timeout: SLOW },
    );
    expect(document.querySelector('[data-ai-row="openai"]')).toBeNull();
    fireEvent.click(item);
    const vercel = await waitFor(
      () => {
        const found = document.querySelector<HTMLElement>('[data-tenant-row="vercel"]');
        if (found === null) throw new Error('no Vercel page');
        return found;
      },
      { timeout: SLOW },
    );
    fireEvent.click(within(vercel).getByRole('button', { name: `More for ${PROVIDERS_COPY.providers.vercel.name}` }));
    expect(await screen.findByRole('menuitem', { name: PROVIDERS_COPY.atTerminal }, { timeout: SLOW })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: AI_ACCOUNTS_COPY.addLabel }));
    const dialog = await screen.findByRole('dialog', { name: ADD_AI_COPY.title }, { timeout: SLOW });
    for (const provider of ['typesafe', 'openrouter', 'openai', 'anthropic'])
      expect((dialog.querySelector(`[data-choice="${provider}"]`) as HTMLButtonElement | null)?.disabled).toBe(false);
    expect((dialog.querySelector('[data-choice="vercel"]') as HTMLButtonElement).disabled).toBe(true);
    expect(cliCalls(bridge).some((call) => JSON.stringify(call).includes('key'))).toBe(false);
  });
});
