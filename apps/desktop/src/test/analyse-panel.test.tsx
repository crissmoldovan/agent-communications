/*
 * Analyse in the workflow designer's Suggestions (the owner's word, 2026-11-09; board `workflow-tools.html`): Suggest…
 * opens one pane that sends nothing to a model until the person presses Analyse — a model call sends the workflow's text
 * to an AI account, and its ⓘ says what goes — and never again on an edit. Each press is one `workflow analyse`, on the
 * saved version or with the document as a draft, naming the workspace for a draft with no accounts. Each suggestion is
 * a calm row in words; the one picked says Now and After, with Apply — into the draft, through the one undo stack,
 * saving and approving nothing — and Skip. Everything a model or a sender wrote is text. Every answer is a fixture:
 * nothing runs and nothing is sent.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import type { Call } from '../ipc.ts';
import { NavigationProvider } from '../navigation.tsx';
import { ANALYSE_COPY } from '../rule-editor/copy.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import { analyseRequest, useAnalyse } from '../screens/workflows/analyse/use-analyse.ts';
import { SUGGEST_COPY, SuggestPane } from '../screens/workflows/suggest/SuggestPane.tsx';
import { useCases } from '../screens/workflows/test/use-cases.ts';
import { createFakeBridge, type FakeBridge } from './fake-bridge.ts';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, OWNER, openDesigner, polyfillCanvas, REMINDERS, workflowService } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);

type AnalyseCall = Extract<Call, { kind: 'eventsRuleAnalyse' }>;

const QUESTION = 'Is this person asking for a change to one of our sites?';
const BETTER = 'Is this person asking us to change one of their sites?';
const CONTEXT = "Do what they ask, on a branch of its own. Don't push.";
const MARKUP = '<img src=x onerror=alert(1)>';

/** `workflow analyse --json` for client-asks, in the event service's shape (`RuleAnalyseResultV1`). */
function answer(model: Record<string, unknown> = {}) {
  return (call: Call) => {
    const { provider } = call as AnalyseCall;
    return {
      ruleId: 'client-asks',
      analysed: { source: 'stored', version: 5 },
      counts: { windowDays: 30, decisions: 12, domains: [] },
      suggestions: [
        {
          part: 'judge.question',
          before: QUESTION,
          after: BETTER,
          why: `${MARKUP} It says who asks for what.`,
          evidence: { by: 'model', provider: 'openrouter', model: 'a-model' },
        },
        {
          part: 'session.context',
          before: CONTEXT,
          after: 'Do what they ask on a branch of its own, and never push it.',
          why: 'It says what not to do once.',
          evidence: { by: 'model', targetId: 'client-prompt', contextIndex: 1 },
        },
        {
          part: 'linear.title',
          before: 'A title the workflow no longer has',
          after: 'A shorter title',
          why: 'Shorter.',
          evidence: { by: 'model', targetId: 'client-issues' },
        },
        { part: 'general', before: null, after: null, why: 'A note to read.', evidence: { by: 'counts' } },
      ],
      model: {
        provider: provider ?? 'openrouter',
        name: provider === 'anthropic' ? 'Anthropic' : 'OpenRouter',
        model: null,
        noKey: ['anthropic'],
        sent: `The workflow’s own text, ${MARKUP} and counts.`,
        ran: true,
        reason: null,
        parts: [],
        ...model,
      },
    };
  };
}

/** No simpler version of the workflow to offer: what the event service's own rules find in it. */
const NOTHING_SIMPLER = { proposals: [], all: null };

const toolbar = (editor: HTMLElement) => within(editor).getByRole('toolbar', { name: 'The workflow’s tools' });
const analyses = (service: { calls(kind: Call['kind']): Call[] }) =>
  service.calls('eventsRuleAnalyse') as AnalyseCall[];
/** The rows, each by its title. */
const titles = (panel: HTMLElement) =>
  [...panel.querySelectorAll<HTMLElement>('[data-suggestion] [data-slot="row-title"]')].map((each) => each.textContent);
/** The row titled `title`, pressed: its Now and After under the rows. */
async function pick(panel: HTMLElement, title: string): Promise<HTMLElement> {
  const row = [...panel.querySelectorAll<HTMLElement>('li [data-slot="row-title"]')].find(
    (each) => each.textContent === title,
  );
  if (row === undefined) throw new Error(`no row ${title}`);
  fireEvent.click(row.closest('button') as HTMLElement);
  return waitFor(() => {
    const detail = panel.querySelector<HTMLElement>('[data-slot="suggestion-detail"]');
    if (detail === null || !detail.textContent?.length) throw new Error('no detail');
    return detail;
  });
}

/** Opens `ruleId` in the designer, and Suggestions beside its canvas. */
async function openAnalyse(
  fixture: (call: Call) => unknown = answer(),
  ruleId = 'client-asks',
  workflows?: readonly Record<string, unknown>[],
) {
  const service = workflowService(workflows, {
    eventsRuleAnalyse: fixture,
    eventsWorkflowSimplify: NOTHING_SIMPLER,
    eventsWorkflowCasesList: { ruleId, cases: [] },
  });
  renderApp(service.bridge, { screen: 'workflows' });
  const editor = await openDesigner(ruleId);
  const button = within(toolbar(editor)).getByRole('button', { name: SUGGEST_COPY.open });
  fireEvent.click(button);
  const panel = await within(editor).findByRole('region', { name: SUGGEST_COPY.title });
  return { service, editor, panel, button };
}

describe('Analyse in Suggestions', () => {
  it(
    'runs nothing until pressed, then once on the saved version; what a model wrote is text',
    DESIGNER_SLOW,
    async () => {
      const { service, panel, button } = await openAnalyse();
      expect(button.getAttribute('aria-pressed')).toBe('true');
      // Before a press: where it would run, one quiet line; what it would send, in the pane's ⓘ (I1).
      expect(panel.querySelector('[data-slot="analyse-start"]')?.textContent).toBe(SUGGEST_COPY.on(SUGGEST_COPY.where));
      fireEvent.click(within(panel).getByRole('button', { name: 'About Suggestions' }));
      expect((await screen.findByText(SUGGEST_COPY.about[1] as string)).textContent).toContain(
        'never a message or anything from one',
      );
      // Nothing simpler and nothing analysed yet: the pane's one empty state, and nothing was asked of a model.
      expect(await within(panel).findByText(SUGGEST_COPY.nothing)).toBeTruthy();
      expect(panel.textContent).toContain(SUGGEST_COPY.nothingLine(false));
      expect(analyses(service)).toEqual([]);
      fireEvent.click(within(panel).getByRole('button', { name: SUGGEST_COPY.analyse }));
      await waitFor(() => expect(titles(panel)).toHaveLength(4));
      // Untouched, it is the saved version: nothing is sent but its name.
      expect(analyses(service)).toEqual([{ kind: 'eventsRuleAnalyse', ruleId: 'client-asks' }]);
      // One row each, in words; where it ran and what it read, one quiet line (board `workflow-tools.html`).
      expect(titles(panel)).toEqual([
        'The judge’s question',
        'What the session is told',
        'The Linear issue’s title',
        'About this workflow',
      ]);
      expect(panel.querySelector('[data-slot="suggestion-count"]')?.textContent).toBe('4');
      const strip = panel.querySelector('[data-slot="suggest-strip"]')?.textContent ?? '';
      expect(strip).toContain('On OpenRouter');
      expect(strip).toContain('last 30 days');
      expect(strip).toContain('12 messages');
      expect(within(panel).getByRole('button', { name: SUGGEST_COPY.again })).toBeTruthy();
      // A model's words are text: no markup in them is read as markup.
      expect(panel.querySelector('img')).toBeNull();
      expect(panel.textContent).toContain(MARKUP);
      // The first is picked: its Now and After, the model's after as its own words, with Apply and Skip.
      const detail = await pick(panel, 'The judge’s question');
      expect(detail.querySelector('[data-slot="now"]')?.textContent).toBe(`“${QUESTION}”`);
      expect(detail.querySelector('[data-slot="after"]')?.textContent).toContain(`“${BETTER}”`);
      expect(within(detail).getByRole('button', { name: SUGGEST_COPY.apply })).toBeTruthy();
      expect(within(detail).getByRole('button', { name: SUGGEST_COPY.skip })).toBeTruthy();
      // A note is only to read: its why, and Skip.
      const note = await pick(panel, 'About this workflow');
      expect(note.textContent).toContain('A note to read.');
      expect(within(note).queryByRole('button', { name: SUGGEST_COPY.apply })).toBeNull();
      // Only OpenRouter has a key, and this Mac has said of no local account that it is signed in here.
      expect(within(panel).queryByRole('group', { name: ANALYSE_COPY.runOn })).toBeNull();
    },
  );

  it(
    'Apply puts one into the draft through the one undo stack, saving nothing; Skip puts one away; an edit runs nothing',
    DESIGNER_SLOW,
    async () => {
      const { service, editor, panel } = await openAnalyse();
      fireEvent.click(within(panel).getByRole('button', { name: SUGGEST_COPY.analyse }));
      await waitFor(() => expect(titles(panel)).toHaveLength(4));
      fireEvent.click(within(await pick(panel, 'What the session is told')).getByRole('button', { name: 'Skip' }));
      await waitFor(() => expect(titles(panel)).not.toContain('What the session is told'));
      fireEvent.click(within(await pick(panel, 'The judge’s question')).getByRole('button', { name: 'Apply' }));
      expect((await within(panel).findByRole('status')).textContent).toBe(SUGGEST_COPY.applied);
      await waitFor(() => expect(titles(panel)).not.toContain('The judge’s question'));
      // One whose part no longer holds what Analyse read is not applied, and says so.
      fireEvent.click(within(await pick(panel, 'The Linear issue’s title')).getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(within(panel).getByRole('status').textContent).toBe(SUGGEST_COPY.notApplied));
      // In the draft, unsaved: Save draft is on, nothing was stored or approved, and the edit asked nothing again.
      const save = within(editor).getByRole('button', { name: 'Save draft' }) as HTMLButtonElement;
      await waitFor(() => expect(save.disabled).toBe(false));
      for (const kind of ['eventsRuleUpdate', 'eventsRuleCreate', 'eventsRuleEnable', 'eventsRuleApprove'] as const)
        expect(service.calls(kind), kind).toEqual([]);
      expect(analyses(service)).toHaveLength(1);
      // Run again is a press: the draft is no longer the saved version, so it goes as one.
      fireEvent.click(within(panel).getByRole('button', { name: SUGGEST_COPY.again }));
      await waitFor(() => expect(analyses(service)).toHaveLength(2));
      const [, again] = analyses(service);
      expect(again?.ruleId).toBe('client-asks');
      expect((again?.draft as { agentic?: { question?: string } } | undefined)?.agentic?.question).toBe(BETTER);
      expect(again?.tenant).toBeUndefined();
      // The document holds the change, and Undo takes it out again.
      const json = () => {
        fireEvent.click(within(toolbar(editor)).getByRole('button', { name: 'JSON' }));
        return within(editor).findByRole('region', { name: 'Advanced: JSON' });
      };
      let shown = await json();
      expect(shown.textContent).toContain(BETTER);
      expect(shown.textContent).toContain(CONTEXT);
      fireEvent.click(within(toolbar(editor)).getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(shown.textContent).toContain(QUESTION));
      shown = await json();
      expect(shown.textContent).not.toContain(BETTER);
      expect(analyses(service)).toHaveLength(2);
    },
  );

  it(
    'Run on is a press that runs it there; with no key it says so and goes to AI accounts',
    DESIGNER_SLOW,
    async () => {
      const both = await openAnalyse(answer({ noKey: [] }));
      fireEvent.click(within(both.panel).getByRole('button', { name: SUGGEST_COPY.analyse }));
      const runOn = await within(both.panel).findByRole('group', { name: ANALYSE_COPY.runOn });
      fireEvent.click(within(runOn).getByRole('button', { name: 'Anthropic' }));
      await waitFor(() =>
        expect(both.panel.querySelector('[data-slot="ran-on-name"]')?.textContent).toBe('On Anthropic'),
      );
      expect(analyses(both.service)).toEqual([
        { kind: 'eventsRuleAnalyse', ruleId: 'client-asks' },
        { kind: 'eventsRuleAnalyse', ruleId: 'client-asks', provider: 'anthropic' },
      ]);
    },
  );

  it('with no key, no model ran, and it offers to add one', DESIGNER_SLOW, async () => {
    const { panel } = await openAnalyse(
      answer({ provider: null, name: null, ran: false, reason: 'NO_KEY', noKey: ['openrouter', 'anthropic'] }),
    );
    fireEvent.click(within(panel).getByRole('button', { name: SUGGEST_COPY.analyse }));
    const line = await waitFor(() => {
      const found = panel.querySelector<HTMLElement>('[data-slot="ran-on"]');
      if (found === null) throw new Error('no line yet');
      return found;
    });
    expect(line.textContent).toContain(ANALYSE_COPY.noKey);
    expect(within(line).getByRole('link', { name: ANALYSE_COPY.addKey })).toBeTruthy();
  });
});

const STEP_QUESTION = 'Is the sender asking about a bill they sent?';
const STEP_BETTER = 'Is the sender asking me to pay a bill they sent?';

/** A branched workflow with a judge at the top, and a judge step of its own after the wait: wait, judge, tell. */
const TRIAGE = {
  ...REMINDERS,
  ruleId: 'triage',
  agentic: OWNER.agentic,
  flow: {
    ...(REMINDERS.flow as Record<string, unknown>),
    start: 'wait',
    steps: {
      wait: {
        kind: 'wait',
        for: { time: { afterMs: 3600000 } },
        timeoutMs: 3600000,
        next: { elapsed: 'judge-billing' },
      },
      'judge-billing': {
        kind: 'judge',
        ask: { ...(OWNER.agentic as Record<string, unknown>), question: STEP_QUESTION, threshold: 0.6 },
        next: { yes: 'tell' },
      },
      tell: { kind: 'notify', text: 'Time to look at it again', next: {} },
    },
  },
};

/** Analyse's answer for triage: suggestions inside its judge step, each naming it. */
function stepAnswer() {
  return {
    ruleId: 'triage',
    analysed: { source: 'stored', version: 1 },
    counts: { windowDays: 30, decisions: 6, domains: [] },
    suggestions: [
      {
        part: 'judge.threshold',
        step: 'judge-billing',
        before: 'yes at 0.6, if unsure drop',
        after: 'yes at 0.8, if unsure drop',
        why: 'Every one of the 2 messages you kept scored 0.86 or more.',
        evidence: { by: 'counts' },
      },
      {
        part: 'general',
        step: 'judge-billing',
        before: null,
        after: null,
        why: `${MARKUP} This judge answered yes on every one of the 6 runs that reached it.`,
        evidence: { by: 'counts' },
      },
      {
        part: 'judge.question',
        step: 'judge-billing',
        before: STEP_QUESTION,
        after: STEP_BETTER,
        why: 'It names who asks for what.',
        evidence: { by: 'model', step: 'judge-billing' },
      },
    ],
    model: {
      provider: 'openrouter',
      name: 'OpenRouter',
      model: null,
      noKey: ['anthropic'],
      sent: 'Its text.',
      ran: true,
      reason: null,
      parts: [],
    },
  };
}

describe('Analyse inside a branched workflow', () => {
  it(
    'a suggestion names its step by its title, marks it on the canvas, and applies into that step; Undo takes it out',
    DESIGNER_SLOW,
    async () => {
      const { service, editor, panel } = await openAnalyse(stepAnswer, 'triage', [OWNER, REMINDERS, TRIAGE]);
      fireEvent.click(within(panel).getByRole('button', { name: SUGGEST_COPY.analyse }));
      await waitFor(() => expect(titles(panel)).toHaveLength(3));
      // Each row names its step as its box does, by its title, never its id (W1).
      expect(titles(panel)).toEqual([
        'Ask a judge: the judge’s bar',
        'Ask a judge: about this step',
        'Ask a judge: the judge’s question',
      ]);
      expect(panel.textContent).not.toContain('judge-billing');
      // The row picked marks its step on the canvas — "Suggested", ringed — and selects it, so it is in view.
      const bar = await pick(panel, 'Ask a judge: the judge’s bar');
      const box = await waitFor(() => {
        const found = editor.querySelector<HTMLElement>('[data-step="judge-billing"]');
        if (found?.dataset.picked !== 'true') throw new Error('not marked yet');
        return found;
      });
      expect(box.closest('.react-flow__node')?.querySelector('[data-mark="Suggested"]')).not.toBeNull();
      await waitFor(() =>
        expect(editor.querySelector('.react-flow__node[data-id="judge-billing"]')?.classList.contains('selected')).toBe(
          true,
        ),
      );
      // A part of the rule text the step's sentence does not say — its bar — is said as its text, before and after.
      expect(bar.querySelector('[data-slot="now"]')?.textContent).toBe('yes at 0.6, if unsure drop');
      expect(bar.querySelector('[data-slot="after"]')?.textContent).toBe('yes at 0.8, if unsure drop');
      expect(within(bar).queryByRole('button', { name: SUGGEST_COPY.showText })).toBeNull();
      fireEvent.click(within(bar).getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(titles(panel)).not.toContain('Ask a judge: the judge’s bar'));
      fireEvent.click(
        within(await pick(panel, 'Ask a judge: the judge’s question')).getByRole('button', { name: 'Apply' }),
      );
      await waitFor(() => expect(titles(panel)).toEqual(['Ask a judge: about this step']));
      // A note about the step is only to read; its words are text.
      const note = await pick(panel, 'Ask a judge: about this step');
      expect(note.querySelector('img')).toBeNull();
      expect(note.textContent).toContain(MARKUP);
      // Applied, into the judge step: its question and its bar; the top's judge stays as it was.
      fireEvent.click(within(toolbar(editor)).getByRole('button', { name: 'JSON' }));
      const json = await within(editor).findByRole('region', { name: 'Advanced: JSON' });
      const shown = () =>
        JSON.parse(json.querySelector('[data-slot="rule-json"]')?.textContent ?? '{}') as {
          agentic?: { question?: string };
          flow: { steps: Record<string, { ask?: { question: string; threshold: number } }> };
        };
      expect(shown().flow.steps['judge-billing']?.ask).toMatchObject({ question: STEP_BETTER, threshold: 0.8 });
      expect(shown().agentic?.question).toBe(QUESTION);
      fireEvent.click(within(toolbar(editor)).getByRole('button', { name: 'Undo' }));
      fireEvent.click(within(toolbar(editor)).getByRole('button', { name: 'Undo' }));
      await waitFor(() =>
        expect(shown().flow.steps['judge-billing']?.ask).toMatchObject({ question: STEP_QUESTION, threshold: 0.6 }),
      );
      expect(analyses(service)).toEqual([{ kind: 'eventsRuleAnalyse', ruleId: 'triage' }]);
    },
  );
});

/** The pane alone, on `document`, as the editor holds it. */
function Pane(props: { document: JsonObject; choice: string | null }) {
  const analysing = useAnalyse({
    ruleId: 'new-workflow',
    document: props.document,
    saved: null,
    tenant: 'acme',
    onApply: () => undefined,
  });
  const cases = useCases({ ruleId: 'new-workflow', saved: false });
  return (
    <SuggestPane
      analysing={analysing}
      cases={cases}
      agent={null}
      document={props.document}
      names={new Map()}
      choice={props.choice}
      tenant="acme"
      onApply={() => undefined}
      onAskAgent={() => undefined}
      onPick={() => undefined}
      onClose={() => undefined}
    />
  );
}

function renderPane(bridge: FakeBridge, document: JsonObject, choice: string | null, opened: string[] = []) {
  return render(
    <BridgeProvider bridge={bridge}>
      <NavigationProvider onScreen={(where) => opened.push(where)}>
        <Pane document={document} choice={choice} />
      </NavigationProvider>
    </BridgeProvider>,
  );
}

const cliCalls = (bridge: FakeBridge) =>
  bridge.calls.filter((each) => each.command === 'cli').map((each) => each.args as Call);

describe('what a press asks', () => {
  const saved = { ...OWNER, version: 6 } as JsonObject;

  it('the saved version goes by name; anything else as a draft, under the workflow’s own name', () => {
    const input = { ruleId: 'client-asks', document: saved, saved, tenant: 'acme' };
    expect(analyseRequest(input, null)).toEqual({ kind: 'eventsRuleAnalyse', ruleId: 'client-asks' });
    expect(analyseRequest(input, 'anthropic')).toEqual({
      kind: 'eventsRuleAnalyse',
      ruleId: 'client-asks',
      provider: 'anthropic',
    });
    // Its keys in another order are the same version.
    const reordered = Object.fromEntries(Object.entries(saved).reverse()) as JsonObject;
    expect(analyseRequest({ ...input, document: reordered }, null).draft).toBeUndefined();
    // Changed, it is a draft; it has accounts, so they say its workspace.
    const changed = { ...saved, deliveryRateCap: 30 };
    expect(analyseRequest({ ...input, document: changed }, null)).toEqual({
      kind: 'eventsRuleAnalyse',
      ruleId: 'client-asks',
      draft: changed,
    });
    // Never saved, with no accounts: a draft that names its workspace, under the editor's name for it.
    const fresh = { ...saved, ruleId: 'what-the-draft-called-itself', source: { accountIds: [] } } as JsonObject;
    expect(analyseRequest({ ruleId: 'new-workflow', document: fresh, saved: null, tenant: 'acme' }, null)).toEqual({
      kind: 'eventsRuleAnalyse',
      ruleId: 'new-workflow',
      draft: { ...fresh, ruleId: 'new-workflow' },
      tenant: 'acme',
    });
  });

  /** This Mac's AI list: each local account, signed in or not (only `--check` says), and where it is enabled. */
  const aiList =
    (local: Record<'claude' | 'codex', { readonly signedIn: boolean; readonly in: readonly string[] }>) =>
    (call: Call) => ({
      accounts: (['claude', 'codex'] as const).map((id) => ({
        id,
        kind: 'subscription',
        hasCredential: call.kind === 'eventsAiList' && call.check === true ? local[id].signedIn : null,
        in: local[id].in,
      })),
    });
  const BOTH_HERE = aiList({ claude: { signedIn: true, in: ['acme'] }, codex: { signedIn: true, in: ['acme'] } });

  it('the strip names the workspace’s own Claude or Codex as its local account, and where it ran', async () => {
    for (const [choice, name] of [
      ['claude', 'Local Claude account'],
      ['codex', 'Local Codex account'],
    ] as const) {
      const bridge = createFakeBridge(
        {},
        {
          eventsRuleAnalyse: answer({ provider: choice, name, model: null }),
          eventsWorkflowSimplify: NOTHING_SIMPLER,
          eventsAiList: BOTH_HERE,
        },
      );
      const draft = { ruleId: 'new-workflow', source: { accountIds: [] }, agentic: { question: QUESTION } };
      const view = renderPane(bridge, draft, choice);
      const panel = screen.getByRole('region', { name: SUGGEST_COPY.title });
      expect(panel.querySelector('[data-slot="analyse-start"]')?.textContent).toBe(SUGGEST_COPY.on(name));
      fireEvent.click(within(panel).getByRole('button', { name: SUGGEST_COPY.analyse }));
      const ran = await waitFor(() => {
        const found = panel.querySelector<HTMLElement>('[data-slot="ran-on-name"]');
        if (found === null) throw new Error('not run yet');
        return found;
      });
      expect(ran.textContent).toBe(SUGGEST_COPY.on(name));
      // No provider is named in the call: the workspace's job is what runs it.
      expect(cliCalls(bridge).filter((call) => call.kind === 'eventsRuleAnalyse')).toEqual([
        { kind: 'eventsRuleAnalyse', ruleId: 'new-workflow', draft, tenant: 'acme' },
      ]);
      // Its Run on is the one it ran on.
      const runOn = await within(panel).findByRole('group', { name: ANALYSE_COPY.runOn });
      expect(within(runOn).getByRole('button', { name: name }).getAttribute('aria-pressed')).toBe('true');
      view.unmount();
    }
  });

  it('Run on offers a local account signed in here and enabled in this workspace, each a press that names it', async () => {
    const bridge = createFakeBridge(
      {},
      { eventsRuleAnalyse: answer(), eventsWorkflowSimplify: NOTHING_SIMPLER, eventsAiList: BOTH_HERE },
    );
    const draft = { ruleId: 'new-workflow', source: { accountIds: [] }, agentic: { question: QUESTION } };
    renderPane(bridge, draft, null);
    const panel = screen.getByRole('region', { name: SUGGEST_COPY.title });
    fireEvent.click(within(panel).getByRole('button', { name: SUGGEST_COPY.analyse }));
    const runOn = await within(panel).findByRole('group', { name: ANALYSE_COPY.runOn });
    await waitFor(() =>
      expect(
        within(runOn)
          .getAllByRole('button')
          .map((each) => each.textContent),
      ).toEqual(['Local Claude account', 'Local Codex account', 'OpenRouter']),
    );
    fireEvent.click(within(runOn).getByRole('button', { name: 'Local Codex account' }));
    await waitFor(() =>
      expect(cliCalls(bridge).filter((call) => call.kind === 'eventsRuleAnalyse')).toEqual([
        { kind: 'eventsRuleAnalyse', ruleId: 'new-workflow', draft, tenant: 'acme' },
        { kind: 'eventsRuleAnalyse', ruleId: 'new-workflow', draft, tenant: 'acme', provider: 'codex' },
      ]),
    );
    // This Mac's programs were asked once, as a workspace's AI part asks them.
    expect(cliCalls(bridge).filter((call) => call.kind === 'eventsAiList' && call.check === true)).toHaveLength(1);
  });

  it('Run on offers no local account not signed in here, or not enabled in this workspace', async () => {
    const bridge = createFakeBridge(
      {},
      {
        eventsRuleAnalyse: answer(),
        eventsWorkflowSimplify: NOTHING_SIMPLER,
        eventsAiList: aiList({
          claude: { signedIn: false, in: ['acme'] },
          codex: { signedIn: true, in: ['northwind'] },
        }),
      },
    );
    const draft = { ruleId: 'new-workflow', source: { accountIds: [] }, agentic: { question: QUESTION } };
    renderPane(bridge, draft, null);
    const panel = screen.getByRole('region', { name: SUGGEST_COPY.title });
    fireEvent.click(within(panel).getByRole('button', { name: SUGGEST_COPY.analyse }));
    await waitFor(() => expect(panel.querySelector('[data-slot="ran-on-name"]')).not.toBeNull());
    await waitFor(() =>
      expect(cliCalls(bridge).filter((call) => call.kind === 'eventsAiList' && call.check === true)).toHaveLength(1),
    );
    // Only OpenRouter is left, which is what it ran on: nowhere else to run it.
    expect(within(panel).queryByRole('group', { name: ANALYSE_COPY.runOn })).toBeNull();
  });

  it('a local account that gave no answer says why in plain words, and where its sign-in is checked', async () => {
    const cases = [
      ['PROGRAM_UNAVAILABLE', false, ANALYSE_COPY.program.PROGRAM_UNAVAILABLE('Claude'), true],
      ['PROGRAM_FAILED', true, ANALYSE_COPY.program.PROGRAM_FAILED('Claude'), true],
      ['PROGRAM_VERSION_NOT_CHECKED', false, ANALYSE_COPY.program.PROGRAM_VERSION_NOT_CHECKED('Claude'), false],
      ['PROGRAM_DEADLINE_EXCEEDED', true, ANALYSE_COPY.program.PROGRAM_DEADLINE_EXCEEDED('Claude'), false],
      ['TOOL_USE_REFUSED', true, ANALYSE_COPY.program.TOOL_USE_REFUSED('Claude'), false],
    ] as const;
    for (const [code, ran, words, signIn] of cases) {
      const bridge = createFakeBridge(
        {},
        {
          eventsRuleAnalyse: answer({
            provider: 'claude',
            name: 'Local Claude account',
            ran,
            parts: [
              { part: 'judge.question', at: {}, outcome: 'suggested' },
              { part: 'session.context', at: { targetId: 'client-prompt', contextIndex: 1 }, outcome: code },
            ],
          }),
          eventsWorkflowSimplify: NOTHING_SIMPLER,
        },
      );
      const opened: string[] = [];
      const draft = { ruleId: 'new-workflow', source: { accountIds: [] }, agentic: { question: QUESTION } };
      const view = renderPane(bridge, draft, 'claude', opened);
      const panel = screen.getByRole('region', { name: SUGGEST_COPY.title });
      fireEvent.click(within(panel).getByRole('button', { name: SUGGEST_COPY.analyse }));
      const line = await waitFor(() => {
        const found = panel.querySelector<HTMLElement>('[data-slot="program-problem"]');
        if (found === null) throw new Error('no line yet');
        return found;
      });
      expect(line.textContent?.startsWith(words), code).toBe(true);
      // Never the closed word itself, and said once: no "No model ran." beside it.
      expect(panel.textContent?.includes(code), code).toBe(false);
      expect(panel.textContent?.includes(ANALYSE_COPY.noModel), code).toBe(false);
      const link = within(line).queryByRole('link', { name: ANALYSE_COPY.checkSignIn });
      expect(link !== null, code).toBe(signIn);
      if (link !== null) {
        fireEvent.click(link);
        expect(opened, code).toEqual(['ai-accounts']);
      }
      view.unmount();
    }
  });

  it('the strip names the workspace’s choice; one press is one call, a draft naming its workspace', async () => {
    const bridge = createFakeBridge(
      {},
      {
        eventsRuleAnalyse: answer({ reason: 'AI_ACCOUNT_NOT_ENABLED', ran: false }),
        eventsWorkflowSimplify: NOTHING_SIMPLER,
      },
    );
    const draft = { ruleId: 'new-workflow', source: { accountIds: [] }, agentic: { question: QUESTION } };
    const opened: string[] = [];
    renderPane(bridge, draft, 'openrouter', opened);
    const panel = screen.getByRole('region', { name: SUGGEST_COPY.title });
    expect(panel.querySelector('[data-slot="analyse-start"]')?.textContent).toBe(SUGGEST_COPY.on('OpenRouter'));
    expect(cliCalls(bridge).filter((call) => call.kind === 'eventsRuleAnalyse')).toEqual([]);
    fireEvent.click(within(panel).getByRole('button', { name: SUGGEST_COPY.analyse }));
    const line = await waitFor(() => {
      const found = panel.querySelector<HTMLElement>('[data-slot="ran-on"]');
      if (found === null) throw new Error('no line yet');
      return found;
    });
    expect(cliCalls(bridge).filter((call) => call.kind === 'eventsRuleAnalyse')).toEqual([
      { kind: 'eventsRuleAnalyse', ruleId: 'new-workflow', draft, tenant: 'acme' },
    ]);
    expect(line.textContent).toContain(ANALYSE_COPY.notEnabled);
    fireEvent.click(within(line).getByRole('link', { name: ANALYSE_COPY.enableOne }));
    expect(opened).toEqual(['workspace']);
  });
});
