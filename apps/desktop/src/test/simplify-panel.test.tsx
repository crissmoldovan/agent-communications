/*
 * A simpler version in Suggestions (0.37 round 3 §4.1, §4.2; board `workflow-tools.html`): Suggest… opens the pane,
 * where each change the event service's own rules find is a calm row — "Remove Condition" — whose Now and After say the
 * wiring it changes, and what the test cases came to. A change is offered only when every test case gives the same
 * result on both versions; a rule's change with no cases is offered saying so, your Claude's isn't. Apply puts one in
 * the draft, and nothing is saved; with nothing left, the pane's one empty state offers Ask Claude…. Every answer is a
 * fixture: the simplifier's, the cases' runs and the model's; nothing runs.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Call } from '../ipc.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import { printRuleText } from '../rule-text.ts';
import { forgetConversations } from '../screens/workflows/conversation/use-conversation.ts';
import { compareRuns, sameResult } from '../screens/workflows/simplify/check.ts';
import { SIMPLIFY_COPY } from '../screens/workflows/simplify/copy.ts';
import { SUGGEST_COPY } from '../screens/workflows/suggest/SuggestPane.tsx';
import type { CasesRunRequestV1, WorkflowCaseInputV1 } from '../workflows/conversation-types.ts';
import { casesService, ran, step, written } from './cases-bridge.ts';
import { holdStreams } from './describe-stream.ts';
import { ok } from './fake-bridge.ts';
import v037 from './fixtures/workflow-describe.v037.json';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, OWNER, openDesigner, polyfillCanvas, REMINDERS } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);
beforeEach(forgetConversations);

type Steps = Record<string, Record<string, unknown>>;
const FLOW = (REMINDERS as { flow: Record<string, unknown> }).flow;
const BASE_STEPS = (FLOW as { steps: Steps }).steps;

/** reminders with what a simpler version takes out: a condition that decides nothing, and a notice nothing reaches. */
function reminders(steps: Steps, start: string): Record<string, unknown> {
  return { ...REMINDERS, flow: { ...FLOW, start, steps } };
}
const CHECK = { kind: 'condition', when: { path: '/fields/text', op: 'exists' }, next: { yes: 'wait', no: 'wait' } };
const OLD = { kind: 'notify', text: 'An old notice', next: {} };
const LONG = reminders({ check: CHECK, ...BASE_STEPS, old: OLD }, 'check');
const WITHOUT_CHECK = reminders({ ...BASE_STEPS, old: OLD }, 'wait');
const WITHOUT_OLD = reminders({ check: CHECK, ...BASE_STEPS }, 'check');
const SHORT = reminders({ ...BASE_STEPS }, 'wait');
/** What your Claude makes of SHORT: the notice alone. */
const ONLY_TELL = reminders({ tell: BASE_STEPS.tell as Record<string, unknown> }, 'tell');

const stepsOf = (document: unknown) =>
  Object.keys(((document as { flow?: { steps?: Steps } }).flow?.steps ?? {}) as Steps);

/** The simplifier, as the event service answers: each change the document still has room for, and all of them. */
function simplify(call: Call) {
  const { document } = call as Extract<Call, { kind: 'eventsWorkflowSimplify' }>;
  const has = new Set(stepsOf(document));
  const proposals = [
    ...(has.has('check')
      ? [
          {
            id: 'p1',
            rule: 'decides-nothing',
            steps: ['check'],
            why: 'Does the message have text? decides nothing: both its answers go to the wait.',
            document: has.has('old') ? WITHOUT_CHECK : SHORT,
          },
        ]
      : []),
    ...(has.has('old')
      ? [
          {
            id: `p${has.has('check') ? 2 : 1}`,
            rule: 'unreachable',
            steps: ['old'],
            why: 'No path reaches Tell you ‘An old notice’.',
            document: has.has('check') ? WITHOUT_OLD : SHORT,
          },
        ]
      : []),
  ];
  return { proposals, all: proposals.length === 0 ? null : SHORT };
}

/** A case's run on `request`'s document: through the condition when it has one, then the wait and the notice. */
function run(differs = false) {
  return (input: WorkflowCaseInputV1, _caseId: string | null, request: CasesRunRequestV1) => {
    const has = new Set(stepsOf(request.document));
    const path = [
      ...(has.has('check') ? [step('check', 'condition', 'yes')] : []),
      step('wait', 'wait', 'elapsed', 'Would wait an hour'),
      // A version without the old notice tells something else: its cases don't give the same result.
      step('tell', 'notify', 'sent', differs && !has.has('old') ? 'Would tell something else' : 'Would tell you'),
    ];
    return ran(input.name, path);
  };
}

const CASES = [written('Comes in on time', 'tell'), written('Comes in late', 'tell')];

function service(cases: readonly WorkflowCaseInputV1[] = CASES, differs = false, workflow = LONG) {
  return casesService(cases, {
    workflows: [OWNER, workflow],
    run: run(differs),
    fixtures: { eventsWorkflowSimplify: simplify },
  });
}

const toolbar = (editor: HTMLElement) => within(editor).getByRole('toolbar', { name: 'The workflow’s tools' });

async function openSuggest(editor: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(within(toolbar(editor)).getByRole('button', { name: SUGGEST_COPY.open }));
  return within(editor).findByRole('region', { name: SUGGEST_COPY.title });
}

/** The pane once it has found and checked what it offers: rows, or its empty state. */
async function settled(panel: HTMLElement): Promise<void> {
  await waitFor(() => {
    if (panel.querySelector('[data-suggestion], [data-slot="suggest-nothing"]') === null) throw new Error('not yet');
  });
}

/** The rows, each by its title. */
const titles = (panel: HTMLElement) =>
  [...panel.querySelectorAll<HTMLElement>('[data-suggestion] [data-slot="row-title"]')].map((each) => each.textContent);

/** The row titled `title`, pressed: its detail. */
async function pick(panel: HTMLElement, title: string): Promise<HTMLElement> {
  const row = [...panel.querySelectorAll<HTMLElement>('[data-suggestion] [data-slot="row-title"]')].find(
    (each) => each.textContent === title,
  );
  if (row === undefined) throw new Error(`no row ${title}`);
  fireEvent.click(row.closest('button') as HTMLElement);
  return waitFor(() => {
    const detail = panel.querySelector<HTMLElement>('[data-slot="suggestion-detail"]');
    if (detail === null) throw new Error('no detail');
    return detail;
  });
}

describe('checking a simpler version', () => {
  it('the same result is the same start, end and doings: a step the change took out ends where it led', () => {
    const before = ran('a', [step('check', 'condition', 'yes'), step('wait', 'wait', 'elapsed')]);
    const after = ran('a', [step('wait', 'wait', 'elapsed')]);
    expect(sameResult(before, after, ['check'])).toBe(true);
    // Ending at the step taken out counts as ending where it led from.
    expect(
      sameResult(ran('a', [step('wait', 'wait', 'elapsed'), step('check', 'condition', 'yes')]), after, ['check']),
    ).toBe(true);
    // Your Claude's change is compared by id alone.
    expect(sameResult(ran('a', [step('wait', 'wait', 'elapsed'), step('x', 'condition', 'yes')]), after, null)).toBe(
      false,
    );
    expect(sameResult(before, ran('a', [], { started: false }), ['check'])).toBe(false);
    expect(sameResult(before, ran('a', [step('wait', 'wait', 'elapsed', 'Would wait a day')]), ['check'])).toBe(false);
    expect(sameResult(before, { ...after, error: 'It could not run.' }, ['check'])).toBe(false);
    expect(
      compareRuns(
        CASES,
        [before, before],
        [after, ran('b', [step('wait', 'wait', 'timed-out', 'Would give up')])],
        ['check'],
      ),
    ).toEqual({ same: 1, total: 2, passed: 2, differs: ['Comes in late'], problem: null });
  });
});

describe('a simpler version', () => {
  it(
    'with no test cases, a rule’s change is offered saying so, its wiring said Now and After',
    DESIGNER_SLOW,
    async () => {
      const fake = service([]);
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openSuggest(editor);
      await settled(panel);
      // Each change by the steps it takes out, by their titles (W1), its why the event service's own words.
      await waitFor(() => expect(titles(panel)).toEqual(['Remove Condition', 'Remove Notify me']));
      expect(panel.textContent).toContain('decides nothing');
      const first = await pick(panel, 'Remove Condition');
      expect(first.querySelector('[data-slot="now"]')?.textContent).toBe('Condition');
      expect(first.querySelector('[data-slot="after"]')?.textContent).toBe('Taken out');
      expect(first.textContent).toContain(SUGGEST_COPY.noCases);
      expect(within(first).getByRole('button', { name: SUGGEST_COPY.apply })).toBeTruthy();
      // The step it is about is marked on the canvas.
      await waitFor(() =>
        expect(editor.querySelector('[data-step="check"]')?.getAttribute('data-picked')).toBe('true'),
      );
      // Nothing to check against: no case was run.
      expect(fake.runs).toEqual([]);
    },
  );

  it('with cases that still pass, it says how many, and runs each on both, kept nowhere', DESIGNER_SLOW, async () => {
    const fake = service();
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openSuggest(editor);
    await settled(panel);
    const detail = await pick(panel, 'Remove Condition');
    await waitFor(() => expect(detail.textContent).toContain(SUGGEST_COPY.stillPass(2, 2)));
    // Yours, then each change alone: inline, no judge asked, nothing written.
    expect(fake.runs.map((each) => stepsOf(each.request.document).sort().join(','))).toEqual([
      'check,old,tell,wait',
      'old,tell,wait',
      'check,tell,wait',
    ]);
    for (const each of fake.runs) {
      expect(each.ruleId).toBeNull();
      expect(each.request).toMatchObject({ caseIds: null, realJudges: false, keep: false });
      expect(each.request.cases?.map((kase) => kase.name)).toEqual(['Comes in on time', 'Comes in late']);
    }
  });

  it('a change whose cases give another result isn’t offered', DESIGNER_SLOW, async () => {
    const fake = service(CASES, true);
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openSuggest(editor);
    await settled(panel);
    await waitFor(() => expect(titles(panel)).toEqual(['Remove Condition']));
  });

  it(
    'Apply puts a change in the draft, and the next look finds what is left; nothing saves',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openSuggest(editor);
      await settled(panel);
      fireEvent.click(within(await pick(panel, 'Remove Condition')).getByRole('button', { name: SUGGEST_COPY.apply }));
      expect((await within(panel).findByRole('status')).textContent).toBe(SUGGEST_COPY.applied);
      // The draft is yours without the condition: the next look finds only the old notice to take out.
      await waitFor(() => expect(titles(panel)).toEqual(['Remove Notify me']));
      await waitFor(() => expect(editor.querySelector('[data-step="check"]')).toBeNull());
      expect(editor.querySelector('[data-step="old"]')).not.toBeNull();
      fireEvent.click(within(await pick(panel, 'Remove Notify me')).getByRole('button', { name: SUGGEST_COPY.apply }));
      // Nothing left: the pane's one empty state, with Ask Claude….
      expect(await within(panel).findByText(SUGGEST_COPY.nothing)).toBeTruthy();
      expect(within(panel).getByRole('button', { name: SUGGEST_COPY.askClaude })).toBeTruthy();
      // In the draft, unsaved: Save draft is on, and nothing was stored, enabled or approved.
      const save = within(editor).getByRole('button', { name: 'Save draft' }) as HTMLButtonElement;
      await waitFor(() => expect(save.disabled).toBe(false));
      for (const kind of ['eventsRuleUpdate', 'eventsRuleCreate', 'eventsRuleEnable', 'eventsRuleApprove'] as const)
        expect(fake.calls(kind), kind).toEqual([]);
      fireEvent.click(within(editor).getByRole('button', { name: SUGGEST_COPY.close }));
      await waitFor(() => expect(within(editor).queryByRole('region', { name: SUGGEST_COPY.title })).toBeNull());
      expect(editor.querySelector('[data-step="check"]')).toBeNull();
      expect(editor.querySelector('[data-step="old"]')).toBeNull();
    },
  );

  it(
    'your Claude’s simpler version with no test cases isn’t offered, and the draft is unchanged',
    DESIGNER_SLOW,
    async () => {
      const fake = service([], false, SHORT);
      const streams = holdStreams(fake.bridge, () =>
        ok({
          ...v037,
          text: printRuleText(ONLY_TELL as JsonObject),
          say: 'I took out the wait.',
          questions: [],
          highlight: [],
        }),
      );
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openSuggest(editor);
      await settled(panel);
      fireEvent.click(await within(panel).findByRole('button', { name: SUGGEST_COPY.askClaude }));
      // Asked in Describe it, in plain words.
      const first = await streams.turn(1);
      expect(first.request.words).toBe(SIMPLIFY_COPY.agentAsk);
      const back = await within(editor).findByRole('region', { name: SUGGEST_COPY.title });
      await waitFor(() => expect(titles(back)).toEqual([SUGGEST_COPY.claude]));
      const detail = await pick(back, SUGGEST_COPY.claude);
      expect(back.textContent).toContain('I took out the wait.');
      expect(detail.querySelector('[data-slot="simpler-agent-check"]')?.textContent).toBe(SUGGEST_COPY.noCasesAgent);
      expect(within(detail).queryByRole('button', { name: SUGGEST_COPY.apply })).toBeNull();
      // Its draft was held, not put in yours.
      const save = within(editor).getByRole('button', { name: 'Save draft' }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      expect(editor.querySelector('[data-step="wait"]')).not.toBeNull();
    },
  );

  it(
    'your Claude’s simpler version is offered when the cases still pass, and applied into the draft',
    DESIGNER_SLOW,
    async () => {
      const fake = service(CASES, false, SHORT);
      const streams = holdStreams(fake.bridge, () =>
        ok({ ...v037, text: printRuleText(ONLY_TELL as JsonObject), say: 'Shorter.', questions: [], highlight: [] }),
      );
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openSuggest(editor);
      await settled(panel);
      fireEvent.click(await within(panel).findByRole('button', { name: SUGGEST_COPY.askClaude }));
      await streams.turn(1);
      const back = await within(editor).findByRole('region', { name: SUGGEST_COPY.title });
      await waitFor(() => expect(titles(back)).toEqual([SUGGEST_COPY.claude]));
      const detail = await pick(back, SUGGEST_COPY.claude);
      await waitFor(() =>
        expect(detail.querySelector('[data-slot="simpler-agent-check"]')?.textContent).toBe(
          SUGGEST_COPY.stillPass(2, 2),
        ),
      );
      expect(detail.querySelector('[data-slot="now"]')?.textContent).toBe('2 steps');
      expect(detail.querySelector('[data-slot="after"]')?.textContent).toBe('1 step');
      fireEvent.click(within(detail).getByRole('button', { name: SUGGEST_COPY.apply }));
      expect((await within(back).findByRole('status')).textContent).toBe(SUGGEST_COPY.applied);
      await waitFor(() => expect(editor.querySelector('[data-step="wait"]')).toBeNull());
      expect(fake.calls('eventsRuleUpdate')).toEqual([]);
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );
});
