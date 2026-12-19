/*
 * One question at a time (0.37 round 3, plan UA3, spec §1.6, board 2): chips across the top say which questions are
 * answered, which shows and which are still to come, and go to one when pressed; keys 1 to 4 pick and Enter goes on;
 * what is typed into Something else is the person's own words; Skip leaves a question to the agent; the review lists
 * every answer with Change; and Send answers sends one turn carrying them all. In the designer the card is the
 * conversation's, and the step a question is about is named in plain words. No model is asked.
 */
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JsonObject } from '../rule-editor/model.ts';
import { CONVERSATION_COPY, QUESTION_COPY } from '../screens/workflows/conversation/copy.ts';
import { QuestionCard } from '../screens/workflows/conversation/QuestionCard.tsx';
import { forgetConversations } from '../screens/workflows/conversation/use-conversation.ts';
import { DESCRIBE_COPY } from '../screens/workflows/Describe.tsx';
import type { DescribeQuestionV2 } from '../workflows/conversation-types.ts';
import { holdStreams } from './describe-stream.ts';
import { ok } from './fake-bridge.ts';
import v037 from './fixtures/workflow-describe.v037.json';
import { renderApp } from './render.tsx';
import { DESIGNER_SLOW, openDesigner, polyfillCanvas, REMINDERS, workflowService } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);
beforeEach(forgetConversations);

const QUESTIONS: DescribeQuestionV2[] = [
  {
    id: 'wait-long',
    step: 'wait',
    question: 'How long should it wait?',
    why: 'Your words say "an hour", and a reminder may want longer.',
    choices: [
      { label: 'An hour', detail: 'As you said' },
      { label: 'Two hours', detail: 'Longer, for a busy day' },
    ],
    case: null,
    pick: null,
  },
  {
    id: 'tell-how',
    step: 'tell',
    question: 'What should the notice say?',
    why: 'Your words do not say.',
    choices: [{ label: 'Look again', detail: 'Short' }],
    case: null,
    pick: null,
  },
  { id: 'who', step: null, question: 'Who else should know?', why: '', choices: [], case: null, pick: null },
];

function card(onSend = vi.fn()) {
  const view = render(
    <QuestionCard questions={QUESTIONS} document={REMINDERS as JsonObject} busy={false} onSend={onSend} />,
  );
  return { onSend, root: view.getByRole('region', { name: QUESTION_COPY.card }) };
}

const chips = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('[data-chip]')].map((chip) => chip.dataset.chipState);
const shown = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-question]')?.dataset.question;

describe('one question at a time', () => {
  it('chips mark each question answered, current or to come, and go to one when pressed', () => {
    const { root } = card();
    expect(chips(root)).toEqual(['current', 'to-come', 'to-come']);
    // The chips say where it stands, so the line says only what it is about (round 4 polish): never both. The step by
    // its title, as its box names it (board `describe.html`), its sentence on hover.
    const about = root.querySelector<HTMLElement>('[data-slot="question-about"]');
    expect(about?.textContent).toBe('About Wait for a time');
    expect(about?.title).toBe('Wait 1 hour, up to 1 hour');
    expect(root.textContent).not.toMatch(/Question \d of \d/);
    expect(root.querySelector('[data-slot="question-why"]')?.textContent).toBe(QUESTIONS[0]?.why);
    // Choices come with their detail.
    expect(within(root).getByRole('radio', { name: /An hour.*As you said/ })).toBeTruthy();
    fireEvent.click(within(root).getByRole('radio', { name: /Two hours/ }));
    fireEvent.click(within(root).getByRole('button', { name: QUESTION_COPY.next }));
    expect(chips(root)).toEqual(['answered', 'current', 'to-come']);
    // Not by colour alone: an answered chip has a tick, and each says its state in words.
    const first = root.querySelector('[data-chip="wait-long"]') as HTMLElement;
    expect(first.querySelector('svg')).not.toBeNull();
    expect(first.textContent).toContain(QUESTION_COPY.answered);
    expect(root.querySelector('[data-chip="tell-how"]')?.getAttribute('aria-current')).toBe('step');
    fireEvent.click(root.querySelector('[data-chip="who"]') as HTMLElement);
    expect(shown(root)).toBe('who');
    expect(root.querySelector('[data-question] p')?.textContent).toBe('About the whole workflow');
  });

  it('each choice is a card at least 44 pixels high: its radio, label and detail (round 4 §1.2)', () => {
    const { root } = card();
    const choices = [...root.querySelectorAll<HTMLElement>('[data-choice]')];
    expect(choices).toHaveLength(2);
    const [first] = choices as [HTMLElement];
    // The card is the label, and carries the height; the radio's dot keeps its own size (round 3 drew empty bars).
    expect(first.tagName).toBe('LABEL');
    expect(first.className).toContain('min-h-11');
    const dot = first.querySelector('[data-slot="radio"]') as HTMLElement;
    expect(dot.className).not.toContain('min-h-11');
    // Its number key works without a badge drawn for it (board `describe.html`).
    expect(first.querySelector('kbd, [data-slot="kbd"]')).toBeNull();
    expect(first.textContent).toContain('An hour');
    expect(first.textContent).toContain('As you said');
    // Pressing anywhere on the card picks it.
    fireEvent.click(choices[1]?.querySelector('span:last-child') as HTMLElement);
    expect((within(root).getByRole('radio', { name: /Two hours/ }) as HTMLElement).getAttribute('aria-checked')).toBe(
      'true',
    );
  });

  it('one question has no row of chips: only what it is about', () => {
    const view = render(
      <QuestionCard
        questions={QUESTIONS.slice(0, 1)}
        document={REMINDERS as JsonObject}
        busy={false}
        onSend={vi.fn()}
      />,
    );
    const root = view.getByRole('region', { name: QUESTION_COPY.card });
    expect(within(root).queryByRole('list', { name: QUESTION_COPY.chips })).toBeNull();
    expect(root.querySelector('[data-chip]')).toBeNull();
    expect(root.querySelector('[data-slot="question-about"]')?.textContent).toBe('About Wait for a time');
    // The first question has nothing before it: no Back; Something else… is one line, its words its placeholder.
    expect(within(root).queryByRole('button', { name: QUESTION_COPY.back })).toBeNull();
    const other = within(root).getByRole('textbox', { name: QUESTION_COPY.somethingElse }) as HTMLInputElement;
    expect(other.tagName).toBe('INPUT');
    expect(other.placeholder).toBe(QUESTION_COPY.somethingElsePlaceholder);
  });

  it('keys 1 to 4 pick, Enter goes on, and focus stays on the card', () => {
    const { root } = card();
    root.focus();
    fireEvent.keyDown(root, { key: '2' });
    expect((within(root).getByRole('radio', { name: /Two hours/ }) as HTMLElement).getAttribute('aria-checked')).toBe(
      'true',
    );
    // A key past the choices picks nothing.
    fireEvent.keyDown(root, { key: '4' });
    expect((within(root).getByRole('radio', { name: /Two hours/ }) as HTMLElement).getAttribute('aria-checked')).toBe(
      'true',
    );
    fireEvent.keyDown(root, { key: 'Enter' });
    expect(shown(root)).toBe('tell-how');
    expect(document.activeElement).toBe(root);
    // Enter with nothing picked stays.
    fireEvent.keyDown(root, { key: 'Enter' });
    expect(shown(root)).toBe('tell-how');
  });

  it('Something else is your own words; Skip leaves it to the agent; Send answers sends one turn', () => {
    const { root, onSend } = card();
    fireEvent.change(within(root).getByRole('textbox', { name: QUESTION_COPY.somethingElse }), {
      target: { value: 'Ninety minutes' },
    });
    // Typing a number in the field types it; it picks no choice.
    fireEvent.keyDown(within(root).getByRole('textbox', { name: QUESTION_COPY.somethingElse }), { key: '1' });
    expect(
      within(root)
        .getByRole('radio', { name: /An hour/ })
        .getAttribute('aria-checked'),
    ).toBe('false');
    fireEvent.keyDown(within(root).getByRole('textbox', { name: QUESTION_COPY.somethingElse }), { key: 'Enter' });
    expect(shown(root)).toBe('tell-how');
    fireEvent.click(within(root).getByRole('button', { name: QUESTION_COPY.skip }));
    expect(shown(root)).toBe('who');
    fireEvent.click(within(root).getByRole('button', { name: QUESTION_COPY.skip }));
    // The review: every question with its answer, and Change.
    const review = root.querySelector('[data-slot="answers-review"]') as HTMLElement;
    expect(review.textContent).toContain(QUESTION_COPY.yourAnswers);
    expect(review.querySelector('[data-review="wait-long"]')?.textContent).toContain('Ninety minutes');
    expect(review.querySelector('[data-review="tell-how"]')?.textContent).toContain(QUESTION_COPY.skipped);
    expect(within(review).getAllByRole('button', { name: QUESTION_COPY.change })).toHaveLength(3);
    fireEvent.click(within(review.querySelector('[data-review="tell-how"]') as HTMLElement).getByRole('button'));
    expect(shown(root)).toBe('tell-how');
    fireEvent.keyDown(root, { key: '1' });
    fireEvent.click(within(root).getByRole('button', { name: QUESTION_COPY.next }));
    // Who else, skipped again, goes back to the review.
    expect(shown(root)).toBe('who');
    fireEvent.click(within(root).getByRole('button', { name: QUESTION_COPY.skip }));
    fireEvent.click(within(root).getByRole('button', { name: QUESTION_COPY.send }));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(
      [
        { questionId: 'wait-long', question: 'How long should it wait?', answer: 'Ninety minutes', typed: true },
        { questionId: 'tell-how', question: 'What should the notice say?', answer: 'Look again', typed: false },
        { questionId: 'who', question: 'Who else should know?', answer: QUESTION_COPY.skipped, typed: false },
      ],
      [],
    );
  });

  it('a question and its choices are outside text', () => {
    const view = render(
      <QuestionCard
        questions={[
          {
            ...QUESTIONS[0],
            question: 'Wait <b>how</b> long?',
            choices: [{ label: '<i>An hour</i>', detail: '[link](https://example.com)' }],
          } as DescribeQuestionV2,
        ]}
        document={REMINDERS as JsonObject}
        busy={false}
        onSend={vi.fn()}
      />,
    );
    const root = view.getByRole('region', { name: QUESTION_COPY.card });
    expect(root.querySelector('[data-slot="question-text"]')?.textContent).toBe('Wait <b>how</b> long?');
    expect(root.textContent).toContain('<i>An hour</i>');
    expect(root.querySelector('b, i, a')).toBeNull();
  });

  it('in the designer, the agent’s questions are the card, and Send answers is one turn', DESIGNER_SLOW, async () => {
    const fake = workflowService();
    const streams = holdStreams(fake.bridge, (n) =>
      ok({
        ...v037,
        text: '',
        parse: { ok: false, errors: [] },
        questions: n === 1 ? QUESTIONS : [],
        highlight: [],
      }),
    );
    renderApp(fake.bridge, { screen: 'workflows' });
    const editor = await openDesigner('reminders');
    fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
    const panel = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
    fireEvent.change(within(panel).getByRole('textbox', { name: CONVERSATION_COPY.message }), {
      target: { value: 'Wait an hour, then tell me to look again.' },
    });
    fireEvent.click(within(panel).getByRole('button', { name: CONVERSATION_COPY.send }));
    const root = await within(panel).findByRole('region', { name: QUESTION_COPY.card });
    expect(chips(root)).toEqual(['current', 'to-come', 'to-come']);
    for (const _ of QUESTIONS) fireEvent.click(within(root).getByRole('button', { name: QUESTION_COPY.skip }));
    fireEvent.click(within(root).getByRole('button', { name: QUESTION_COPY.send }));
    const turn = await streams.turn(2);
    expect(turn.request.turns).toEqual([
      {
        kind: 'answers',
        answers: QUESTIONS.map((question) => ({
          questionId: question.id,
          question: question.question,
          answer: QUESTION_COPY.skipped,
          typed: false,
        })),
      },
    ]);
    // The card goes once the answers are sent, and the answers show as the person's.
    await waitFor(() => expect(within(panel).queryByRole('region', { name: QUESTION_COPY.card })).toBeNull());
    expect(panel.querySelector('[data-slot="person-answers"]')?.textContent).toContain('How long should it wait?');
  });
});
