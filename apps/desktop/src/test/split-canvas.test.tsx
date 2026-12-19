/*
 * The split canvas (0.37 round 3, plan UA4, spec §1.1, board 1): while Describe it is open the canvas is Now — the
 * version saved, drawn only, or "Nothing saved yet." — beside the Draft, with its marks: new and changed against Now
 * by step id and canonical JSON, dashed while a question is about a step, highlighted while the question showing is,
 * each said in words in the step's corner. Hide Now gives the draft the whole canvas, and the palette folds away while
 * Describe it is open and comes back when it closes. Every answer is a fixture; no model is asked.
 */
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BridgeProvider } from '../bridge-context.tsx';
import { printRuleText } from '../rule-text.ts';
import { CONVERSATION_COPY, QUESTION_COPY } from '../screens/workflows/conversation/copy.ts';
import { forgetConversations } from '../screens/workflows/conversation/use-conversation.ts';
import { DESCRIBE_COPY } from '../screens/workflows/Describe.tsx';
import { SPLIT_COPY, SplitCanvas } from '../screens/workflows/SplitCanvas.tsx';
import { VIEWS_COPY } from '../screens/workflows/Views.tsx';
import { circled, compareDrafts, MARK_WORDS } from '../workflows/compare.ts';
import { holdStreams } from './describe-stream.ts';
import { createFakeBridge, ok } from './fake-bridge.ts';
import v037 from './fixtures/workflow-describe.v037.json';
import { renderApp } from './render.tsx';
import { box, DESIGNER_SLOW, openDesigner, polyfillCanvas, REMINDERS, workflowService } from './workflow-bridge.ts';

beforeAll(polyfillCanvas);
beforeEach(forgetConversations);

type Steps = Record<string, Record<string, unknown>>;

/** Reminders, its notice reworded and a second notice added after it. */
const DRAFT = (() => {
  const document = JSON.parse(JSON.stringify(REMINDERS)) as typeof REMINDERS & { flow: { steps: Steps } };
  document.flow.steps.tell = { kind: 'notify', text: 'Look at the reminder again', next: { sent: 'again' } };
  document.flow.steps.again = { kind: 'notify', text: 'And once more', next: {} };
  return document;
})();

const QUESTIONS = [
  {
    id: 'how-long',
    step: 'wait',
    question: 'How long?',
    why: '',
    choices: [{ label: 'An hour', detail: '' }],
    case: null,
  },
  { id: 'what', step: 'tell', question: 'What should it say?', why: '', choices: [], case: null },
];

const corner = (step: HTMLElement) =>
  [...((step.closest('.react-flow__node') ?? step).querySelectorAll<HTMLElement>('[data-mark]') ?? [])].map(
    (mark) => mark.dataset.mark,
  );

describe('the split canvas', () => {
  it('compareDrafts marks each draft step new, changed or the same, by id and canonical JSON', () => {
    const changes = compareDrafts(REMINDERS, DRAFT);
    expect(Object.fromEntries(changes)).toEqual({ wait: 'same', tell: 'changed', again: 'new' });
    // Nothing saved: every step is new. The same steps, their keys in another order: the same.
    expect([...compareDrafts(null, REMINDERS).values()]).toEqual(['new', 'new']);
    const reordered = JSON.parse(JSON.stringify(REMINDERS)) as typeof REMINDERS & { flow: { steps: Steps } };
    reordered.flow.steps.wait = {
      next: { elapsed: 'tell' },
      timeoutMs: 3600000,
      for: { time: { afterMs: 3600000 } },
      kind: 'wait',
    };
    expect(compareDrafts(REMINDERS, reordered).get('wait')).toBe('same');
    expect(circled(1)).toBe('①');
    expect(circled(3)).toBe('③');
  });

  it(
    'a workflow never saved shows "Nothing saved yet." beside a draft whose steps are all new',
    DESIGNER_SLOW,
    async () => {
      const bridge = createFakeBridge();
      const view = render(
        <BridgeProvider bridge={bridge}>
          <SplitCanvas
            now={null}
            draft={REMINDERS}
            marks={{ undecided: ['wait'], asked: 'tell', highlight: [], path: [{ step: 'wait', n: 1 }] }}
            onPick={vi.fn()}
            hideNow={false}
          />
        </BridgeProvider>,
      );
      const now = view.getByRole('region', { name: SPLIT_COPY.now });
      expect(now.textContent).toContain(SPLIT_COPY.nothingSaved);
      const draft = view.getByRole('region', { name: SPLIT_COPY.draft });
      expect(draft.textContent).toContain(`${SPLIT_COPY.draft} — ${SPLIT_COPY.draftLine}`);
      const wait = await box(draft, 'wait');
      expect(corner(wait)).toEqual([MARK_WORDS.new, MARK_WORDS.undecided]);
      expect(wait.dataset.undecided).toBe('true');
      expect(wait.className).toContain('outline-dashed');
      // A case's path is numbered, said in words for a screen reader.
      const path = wait.closest('.react-flow__node')?.querySelector('[data-slot="path-mark"]');
      expect(path?.textContent).toBe('①');
      expect(path?.getAttribute('aria-label')).toBe(MARK_WORDS.step(1));
      const tell = await box(draft, 'tell');
      expect(corner(tell)).toEqual([MARK_WORDS.new, MARK_WORDS.asked]);
      expect(tell.dataset.asked).toBe('true');
      // Drawn only, without onChange: nothing to drag or delete.
      expect(draft.querySelector('.react-flow__node.draggable')).toBeNull();
    },
  );

  it(
    'Describe it opens beside the canvas under one header row: the draft marked against what is saved; Compare with saved is Now | Draft; Done brings the designer back',
    DESIGNER_SLOW,
    async () => {
      const fake = workflowService();
      const streams = holdStreams(fake.bridge, () =>
        ok({ ...v037, text: printRuleText(DRAFT), questions: QUESTIONS, highlight: ['again'], say: 'Drafted.' }),
      );
      renderApp(fake.bridge, { screen: 'workflows' });
      const editor = await openDesigner('reminders');
      expect(within(editor).getByRole('complementary', { name: 'Steps' })).toBeTruthy();
      fireEvent.click(within(editor).getByRole('button', { name: DESCRIBE_COPY.open }));
      const panel = await within(editor).findByRole('region', { name: DESCRIBE_COPY.title });
      // The conversation takes the palette's place (round 4 §1.1), under the page's one header row (board
      // `describe.html`): the designer's toolbar and palette are the designer's, back with Done.
      expect(within(editor).queryByRole('complementary', { name: 'Steps' })).toBeNull();
      expect(within(editor).queryByRole('toolbar')).toBeNull();
      const canvas = within(editor).getByRole('region', { name: 'The workflow, drawn' });
      await box(canvas, 'tell');
      fireEvent.change(within(panel).getByRole('textbox', { name: CONVERSATION_COPY.message }), {
        target: { value: 'Tell me twice.' },
      });
      fireEvent.click(within(panel).getByRole('button', { name: CONVERSATION_COPY.send }));
      await streams.turn(1);
      // The draft fills in on the canvas, marked against what is saved.
      const again = await box(canvas, 'again');
      expect(corner(again)).toEqual([MARK_WORDS.new, MARK_WORDS.shown]);
      const tell = await box(canvas, 'tell');
      expect(tell.dataset.change).toBe('changed');
      expect(corner(tell)).toContain(MARK_WORDS.changed);
      // The questions' steps are being decided; the one the card shows is asked about.
      const wait = await box(canvas, 'wait');
      await waitFor(() => expect(wait.dataset.asked).toBe('true'));
      expect(wait.dataset.undecided).toBe('true');
      expect(wait.dataset.change).toBeUndefined();
      expect(tell.dataset.undecided).toBe('true');
      expect(tell.dataset.asked).toBeUndefined();
      const card = within(panel).getByRole('region', { name: QUESTION_COPY.card });
      fireEvent.click(within(card).getByRole('button', { name: QUESTION_COPY.skip }));
      await waitFor(() => expect(tell.dataset.asked).toBe('true'));
      expect(wait.dataset.asked).toBeUndefined();
      // Compare with saved: round 3's Now | Draft. Now stays as saved.
      fireEvent.click(within(editor).getByRole('button', { name: 'Compare with saved' }));
      const now = await within(editor).findByRole('region', { name: SPLIT_COPY.now });
      const draft = within(editor).getByRole('region', { name: SPLIT_COPY.draft });
      expect(now.textContent).toContain(`${SPLIT_COPY.now} — ${SPLIT_COPY.nowLine}`);
      expect((await box(now, 'tell')).textContent).toContain('Time to look at it again');
      expect(now.querySelector('[data-step="again"]')).toBeNull();
      expect(corner(await box(draft, 'again'))).toEqual([MARK_WORDS.new, MARK_WORDS.shown]);
      // Hide Now gives the draft the whole canvas.
      fireEvent.click(within(draft).getByRole('button', { name: SPLIT_COPY.hideNow }));
      expect(within(editor).queryByRole('region', { name: SPLIT_COPY.now })).toBeNull();
      fireEvent.click(within(draft).getByRole('button', { name: SPLIT_COPY.showNow }));
      expect(within(editor).getByRole('region', { name: SPLIT_COPY.now })).toBeTruthy();
      // Done closes Describe it: the palette back, and one canvas.
      fireEvent.click(within(editor).getByRole('button', { name: VIEWS_COPY.done }));
      await waitFor(() => expect(within(editor).getByRole('complementary', { name: 'Steps' })).toBeTruthy());
      expect(within(editor).queryByRole('region', { name: SPLIT_COPY.now })).toBeNull();
    },
  );
});
