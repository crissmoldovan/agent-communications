/*
 * Talking about a step, and a case played out (0.37 round 3, plan UA5, spec §1.7, §1.8, board 3): pressing a step on
 * the draft (or Enter on it) makes it the topic, and the next message carries it as `about`; × puts it away; pressing a
 * step the agent's reply names selects it on the canvas. A question with a case plays it out on the draft at once —
 * inline, kept nowhere — numbering its path ①② under the strip "Playing out a case: …"; the person's answer, kept,
 * becomes a test case from the conversation once the next draft comes: added to a saved workflow, or held until a new
 * one's first save. Every answer is a fixture; no model is asked, and nothing runs.
 */
import { fireEvent, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Call } from '../ipc.ts';
import { printRuleText } from '../rule-text.ts';
import { CASE_COPY, CONVERSATION_COPY, QUESTION_COPY } from '../screens/workflows/conversation/copy.ts';
import { forgetConversations } from '../screens/workflows/conversation/use-conversation.ts';
import { DESCRIBE_COPY } from '../screens/workflows/Describe.tsx';
import type { DescribeCaseV1, DescribeQuestionV2 } from '../workflows/conversation-types.ts';
import { holdStreams } from './describe-stream.ts';
import { ok } from './fake-bridge.ts';
import v037 from './fixtures/workflow-describe.v037.json';
import { renderApp } from './render.tsx';
import {
  box,
  DESIGNER_SLOW,
  nameIt,
  newWorkflow,
  openDesigner,
  polyfillCanvas,
  REMINDERS,
  workflowService,
} from './workflow-bridge.ts';

beforeAll(polyfillCanvas);
beforeEach(forgetConversations);

const CASE: DescribeCaseV1 = {
  name: 'A reminder comes in twice',
  message: {
    type: 'slack.message.posted',
    from: 'Sam',
    where: 'reports',
    subject: null,
    text: 'Reminder: <b>renew</b> the domain',
    attachments: ['notes.txt'],
    account: null,
  },
  answers: {},
};

const QUESTION: DescribeQuestionV2 = {
  id: 'wait-long',
  step: 'wait',
  question: 'When this one comes in, how long should it wait?',
  why: 'Your words say an hour.',
  choices: [
    { label: 'An hour', detail: 'As you said' },
    { label: 'Two hours', detail: 'Longer' },
  ],
  case: CASE,
  pick: null,
};

/** The model's draft of `ruleId`: reminders, its notice reworded. */
function drafted(ruleId = 'reminders'): string {
  const document = JSON.parse(JSON.stringify(REMINDERS)) as typeof REMINDERS & {
    flow: { steps: { tell: { text: string } } };
  };
  document.ruleId = ruleId;
  document.flow.steps.tell.text = 'Look at the reminder again';
  return printRuleText(document);
}

const answer = (fields: Record<string, unknown> = {}) =>
  ok({ ...v037, text: drafted(), say: 'Drafted.', questions: [], highlight: [], ...fields });

/** `workflow cases run`'s answer for one case: through wait, ending at tell. */
const RUN = {
  results: [
    {
      caseId: null,
      name: CASE.name,
      ranOn: { version: null, digest: 'a'.repeat(64) },
      started: true,
      path: ['wait', 'tell'],
      steps: [
        { stepId: 'wait', kind: 'wait', outcome: 'elapsed', would: [{ text: 'Waits', kind: 'plain' }], events: [] },
        { stepId: 'tell', kind: 'notify', outcome: 'sent', would: [{ text: 'Would tell', kind: 'plain' }], events: [] },
      ],
      passed: false,
      wentWrongAt: null,
      error: null,
      realJudgeCalls: 0,
    },
  ],
  passed: 0,
  failed: 1,
  realJudgeCalls: 0,
};

function service() {
  return workflowService(undefined, {
    eventsWorkflowCasesRun: RUN,
    eventsWorkflowCaseAdd: (call: Call) => ({
      ...(call as Extract<Call, { kind: 'eventsWorkflowCaseAdd' }>).input,
      id: 'c_0123456789abcdef',
    }),
  });
}

async function openTalk(editor: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
  return within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
}

function say(panel: HTMLElement, text: string): void {
  fireEvent.change(within(panel).getByRole('textbox', { name: CONVERSATION_COPY.message }), {
    target: { value: text },
  });
  fireEvent.click(within(panel).getByRole('button', { name: CONVERSATION_COPY.send }));
}

/** The canvas beside the conversation (round 4 §1.1): the draft, as the designer draws it. */
const draftPane = (editor: HTMLElement) => within(editor).getByRole('region', { name: 'The workflow, drawn' });
const node = (step: HTMLElement) => step.closest<HTMLElement>('.react-flow__node') ?? step;

describe('talking about a step', () => {
  it('pressing a step on the draft makes it the topic, sent as about; × puts it away', DESIGNER_SLOW, async () => {
    const fake = service();
    const streams = holdStreams(fake.bridge, () => answer());
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openTalk(editor);
    fireEvent.click(node(await box(draftPane(editor), 'wait')));
    const chip = await waitFor(() => {
      const found = panel.querySelector<HTMLElement>('[data-slot="talking-about"]');
      if (found === null) throw new Error('no topic yet');
      return found;
    });
    expect(chip.textContent).toContain(`${CONVERSATION_COPY.talkingAbout}Wait 1 hour, up to 1 hour`);
    // The selection is the topic, and the inspector shows its properties beside the canvas (round 4 §1.1).
    expect(editor.querySelector('[data-settings="wait"]')).not.toBeNull();
    say(panel, 'Make this two hours.');
    const first = await streams.turn(1);
    expect(first.request.words).toBe('Make this two hours.');
    expect(first.request.turns).toEqual([
      { kind: 'message', text: 'This is about the step named here.', about: 'wait' },
    ]);
    // The person's message says which step it was about.
    expect(panel.querySelector('[data-slot="person-message"]')?.textContent).toContain('Wait 1 hour, up to 1 hour');
    await within(panel).findByText('Drafted.');
    fireEvent.click(within(chip).getByRole('button', { name: CONVERSATION_COPY.stopTalking }));
    await waitFor(() => expect(panel.querySelector('[data-slot="talking-about"]')).toBeNull());
    say(panel, 'And say it on Slack.');
    expect((await streams.turn(2)).request.turns.at(-1)).toEqual({
      kind: 'message',
      text: 'And say it on Slack.',
      about: null,
    });
  });

  it('Enter on a step of the draft makes it the topic, as pressing it does', DESIGNER_SLOW, async () => {
    const fake = service();
    holdStreams(fake.bridge, () => answer());
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openTalk(editor);
    const tell = node(await box(draftPane(editor), 'tell'));
    tell.focus();
    fireEvent.keyDown(tell, { key: 'Enter' });
    await waitFor(() =>
      expect(panel.querySelector('[data-slot="talking-about"]')?.textContent).toContain(
        "Tell you 'Time to look at it again'",
      ),
    );
  });

  it('a step the reply names selects it on the canvas', DESIGNER_SLOW, async () => {
    const fake = service();
    holdStreams(fake.bridge, () => answer({ highlight: ['tell'] }));
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openTalk(editor);
    say(panel, 'Tell me twice.');
    const named = await waitFor(() => {
      const found = panel.querySelector<HTMLElement>('[data-highlight="tell"]');
      if (found === null) throw new Error('no reply yet');
      return found;
    });
    // Shown by the agent, said in its corner, once the canvas has drawn the reply's marks (React Flow takes its nodes'
    // new data a render after the reply's).
    const tell = await waitFor(async () => {
      const drawn = node(await box(draftPane(editor), 'tell'));
      expect(drawn.querySelector('[data-mark="It’s showing this"]')).not.toBeNull();
      return drawn;
    });
    expect(tell.classList.contains('selected')).toBe(false);
    fireEvent.click(named);
    await waitFor(() =>
      expect(node(editor.querySelector('[data-step="tell"]') as HTMLElement).classList.contains('selected')).toBe(true),
    );
    expect(panel.querySelector('[data-slot="talking-about"]')?.textContent).toContain('Look at the reminder again');
  });
});

describe('a case played out', () => {
  it(
    'a question with a case plays it out on the draft at once: its path ①②, and the strip',
    DESIGNER_SLOW,
    async () => {
      const fake = service();
      holdStreams(fake.bridge, () => answer({ questions: [QUESTION] }));
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      const panel = await openTalk(editor);
      say(panel, 'Wait an hour, then tell me.');
      const strip = await within(editor).findByRole('status', { name: CASE_COPY.strip });
      await waitFor(() => expect(strip.textContent).toContain(CASE_COPY.ends));
      expect(strip.textContent).toContain(`${CASE_COPY.playing} ${CASE.name}`);
      expect(strip.textContent).toContain("Tell you 'Look at the reminder again'");
      // Inline, on the draft, kept nowhere, with no real judge.
      const runs = fake.calls('eventsWorkflowCasesRun') as Extract<Call, { kind: 'eventsWorkflowCasesRun' }>[];
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({
        ruleId: null,
        request: {
          caseIds: null,
          realJudges: false,
          keep: false,
          cases: [
            {
              name: CASE.name,
              message: CASE.message,
              answers: {},
              realJudges: false,
              source: { kind: 'conversation' },
            },
          ],
        },
      });
      expect(JSON.stringify(runs[0]?.request.document)).toContain('Look at the reminder again');
      const draft = draftPane(editor);
      await waitFor(() =>
        expect(
          node(draft.querySelector('[data-step="wait"]') as HTMLElement).querySelector('[data-slot="path-mark"]')
            ?.textContent,
        ).toBe('①'),
      );
      expect(
        node(draft.querySelector('[data-step="tell"]') as HTMLElement).querySelector('[data-slot="path-mark"]')
          ?.textContent,
      ).toBe('②');
      // The case's message is the model's: shown under the question as outside text.
      const message = within(panel).getByRole('region', { name: CASE_COPY.message });
      expect(message.textContent).toContain('Reminder: <b>renew</b> the domain');
      expect(message.querySelector('b')).toBeNull();
      expect(message.querySelectorAll('[data-slot="from-outside"]').length).toBeGreaterThan(0);
    },
  );

  it('a kept answer becomes a test case from the conversation, once the next draft comes', DESIGNER_SLOW, async () => {
    const fake = service();
    const streams = holdStreams(fake.bridge, (n) => answer(n === 1 ? { questions: [QUESTION] } : {}));
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    const panel = await openTalk(editor);
    say(panel, 'Wait an hour, then tell me.');
    const card = await within(panel).findByRole('region', { name: QUESTION_COPY.card });
    fireEvent.click(within(card).getByRole('radio', { name: /Two hours/ }));
    // Offered under the answer, ticked.
    const keep = within(card).getByRole('checkbox', { name: QUESTION_COPY.keep });
    expect(keep.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(card).getByRole('button', { name: QUESTION_COPY.next }));
    expect(card.querySelector('[data-review="wait-long"]')?.textContent).toContain(QUESTION_COPY.keep);
    fireEvent.click(within(card).getByRole('button', { name: QUESTION_COPY.send }));
    await streams.turn(2);
    expect(await within(panel).findByText(CONVERSATION_COPY.keptCases(1))).toBeTruthy();
    const added = fake.calls('eventsWorkflowCaseAdd') as Extract<Call, { kind: 'eventsWorkflowCaseAdd' }>[];
    expect(added).toEqual([
      {
        kind: 'eventsWorkflowCaseAdd',
        ruleId: 'reminders',
        input: {
          name: CASE.name,
          message: CASE.message,
          answers: {},
          realJudges: false,
          // Where it ends on the draft that carries the answer, passing the step the question was about.
          expect: { kind: 'ends-at', step: 'tell', through: ['wait'] },
          source: { kind: 'conversation' },
        },
      },
    ]);
  });

  it('unticked, the answer is sent and no case is kept', DESIGNER_SLOW, async () => {
    const fake = service();
    const streams = holdStreams(fake.bridge, (n) => answer(n === 1 ? { questions: [QUESTION] } : {}));
    renderApp(fake.bridge, { screen: 'workflows' });
    const panel = await openTalk(await openDesigner('reminders'));
    say(panel, 'Wait an hour, then tell me.');
    const card = await within(panel).findByRole('region', { name: QUESTION_COPY.card });
    fireEvent.keyDown(card, { key: '1' });
    fireEvent.click(within(card).getByRole('checkbox', { name: QUESTION_COPY.keep }));
    fireEvent.click(within(card).getByRole('button', { name: QUESTION_COPY.next }));
    fireEvent.click(within(card).getByRole('button', { name: QUESTION_COPY.send }));
    await streams.turn(2);
    await waitFor(() => expect(panel.querySelectorAll('[data-slot="say"]')).toHaveLength(2));
    expect(fake.calls('eventsWorkflowCaseAdd')).toEqual([]);
  });

  it('for a workflow never saved, the case is held, and its first save keeps it', DESIGNER_SLOW, async () => {
    const fake = service();
    const streams = holdStreams(fake.bridge, (n) =>
      answer({ text: drafted('helper'), ...(n === 1 ? { questions: [QUESTION] } : {}) }),
    );
    renderApp(fake.bridge, { screen: 'workflows' });
    // New workflow… starts from the person's words, with no name and nothing drawn (round 4 §1.1).
    const editor = await newWorkflow({ words: 'Wait an hour, then tell me.' });
    expect((await streams.turn(1)).request.draft).toBeNull();
    // Its draft reads: the conversation is the left pane beside the canvas.
    await waitFor(() => expect(editor.querySelector('[data-slot="workflow-leading"]')).not.toBeNull());
    const panel = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
    const card = await within(panel).findByRole('region', { name: QUESTION_COPY.card });
    fireEvent.keyDown(card, { key: '1' });
    fireEvent.click(within(card).getByRole('button', { name: QUESTION_COPY.next }));
    fireEvent.click(within(card).getByRole('button', { name: QUESTION_COPY.send }));
    await streams.turn(2);
    expect(await within(panel).findByText(CONVERSATION_COPY.heldCases(1))).toBeTruthy();
    expect(fake.calls('eventsWorkflowCaseAdd')).toEqual([]);
    const save = within(editor).getByRole('button', { name: 'Save draft' }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    // Named at its first save: offered as the draft calls itself.
    await nameIt();
    await waitFor(() => expect(fake.calls('eventsWorkflowCaseAdd')).toHaveLength(1));
    expect(fake.calls('eventsRuleCreate')).toHaveLength(1);
    expect(fake.calls('eventsWorkflowCaseAdd')[0]).toMatchObject({
      ruleId: 'helper',
      input: { source: { kind: 'conversation' }, expect: { kind: 'ends-at', step: 'tell' } },
    });
  });
});
