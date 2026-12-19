/**
 * One question at a time (0.37 round 3 §1.6, board 2 of the prototype, modelled on Claude Code's question card):
 *
 * - **chips across the top**, one per question, each marked answered (a tick), current or still to come, in words for
 *   a screen reader as well as by its look; pressing one goes to it;
 * - **the card:** "Question 2 of 4 · about <the step's sentence>", the question, its `why`, then the choices as radio
 *   buttons — each its label, its detail and its number key — then **Something else**, a text field, then **Back**,
 *   **Skip — let it choose** and **Next**. Keys 1 to 4 pick, Enter goes on, and focus stays on the card;
 * - **after the last, a review:** each question with its answer and **Change**, then **Send answers**: one turn carries
 *   them all.
 *
 * A question with a case (§1.8) shows the case played out on the draft (`played`), and under its answer the offer to
 * keep it as a test case, ticked unless the person unticks it. What a person types into Something else is their own
 * words (`typed`); a choice they pick is the model's. Everything the model wrote here is outside text.
 *
 * Inside a `LinearPickScope` (design 2026-11-22-describe-linear §4.2), a question marked `pick: "linear-teams"` is
 * answered by ticking the workspace's Linear teams, and the turn carries what was read of them (`linear`); it and any
 * question about a Linear step offer to connect Linear while the workspace has none. Outside one, it is asked as ever.
 */
import { Button, Checkbox, Input, Radio, RadioGroup } from '@cueplusplus/ui';
import { Check } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { OutsideText } from '../../../components/OutsideText.tsx';
import type { JsonObject } from '../../../rule-editor/model.ts';
import { flowOfDocument, partsText, stepSentence, stepTitle, targetOf } from '../../../workflows/canvas.ts';
import type { DescribeLinearPartV1, DescribeQuestionV2 } from '../../../workflows/conversation-types.ts';
import { QUESTION_COPY as COPY } from './copy.ts';
import { ConnectLinearAction, LinearTeamPick, useLinearPick } from './LinearTeamPick.tsx';
import { linearTeamOf, pickWords } from './linear-part.ts';
import type { SentAnswer } from './use-conversation.ts';

/**
 * How a question was answered: a choice by its place, the person's own words, the Linear teams ticked for a pick
 * question (their words), or left to the agent.
 */
export type GivenAnswer =
  | { readonly kind: 'choice'; readonly index: number }
  | { readonly kind: 'typed'; readonly text: string }
  | { readonly kind: 'teams'; readonly words: string }
  | { readonly kind: 'skip' };

/** The most choices a key picks: 1 to 4 (§1.6). */
const KEYED = 4;

/** A step by its title, as its box on the canvas names it (W1). */
function stepName(document: JsonObject, stepId: string): string {
  const steps = flowOfDocument(document).flow.steps as unknown as Readonly<Record<string, JsonObject>>;
  return stepTitle(document, steps[stepId]);
}

/** Whether a step is a Linear one: Which team?, Find the thread's issue, or one that makes or changes an issue. */
function isLinearStep(document: JsonObject, stepId: string): boolean {
  const step = (flowOfDocument(document).flow.steps as unknown as Readonly<Record<string, JsonObject>>)[stepId];
  if (step === undefined) return false;
  if (step.kind === 'team' || step.kind === 'find-issue') return true;
  const kind = step.kind === 'deliver' ? targetOf(document, step)?.kind : undefined;
  return kind === 'linear' || kind === 'linear-change';
}

/** An answer as the turn carries it (§1.5): a skipped or unanswered question is left to the agent, in those words. */
export function sentAnswer(question: DescribeQuestionV2, given: GivenAnswer | undefined): SentAnswer {
  const base = { questionId: question.id, question: question.question };
  if (given?.kind === 'typed') return { ...base, answer: given.text, typed: true };
  if (given?.kind === 'teams') return { ...base, answer: given.words, typed: false };
  if (given?.kind === 'choice') {
    const choice = question.choices[given.index];
    if (choice !== undefined) return { ...base, answer: choice.label, typed: false };
  }
  return { ...base, answer: COPY.skipped, typed: false };
}

/** What a question was answered with, in words, for the review. */
function answerWords(question: DescribeQuestionV2, given: GivenAnswer | undefined): ReactNode {
  if (given?.kind === 'typed') return <OutsideText text={given.text} />;
  if (given?.kind === 'teams') return <OutsideText text={given.words} />;
  const choice = given?.kind === 'choice' ? question.choices[given.index] : undefined;
  if (choice !== undefined) return <OutsideText text={choice.label} />;
  return given?.kind === 'skip' ? COPY.skipped : COPY.noAnswer;
}

const answered = (given: GivenAnswer | undefined) =>
  given !== undefined &&
  (given.kind !== 'typed' || given.text.trim() !== '') &&
  (given.kind !== 'teams' || given.words !== '');

/**
 * One choice, as a card (round 4, design 2026-10-30 §1.2: the round-3 choices were drawn as empty bars, their row's
 * classes given to the radio's dot): the whole card is the choice's label, at least 44 pixels high, with its radio, its
 * number key, its label and its detail side by side; picked, its edge and ground are the accent's.
 */
function Choice({ at, label, detail }: { at: number; label: string; detail: string }) {
  const id = useId();
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: its control is cue-ui's Radio inside it, the button this label presses.
    <label
      data-choice={at}
      className="flex min-h-11 cursor-pointer items-start gap-(--cue-space-3) rounded-control border border-border bg-bg px-(--cue-space-3) py-(--cue-space-2) hover:bg-surface-2 has-[[data-checked]]:border-accent has-[[data-checked]]:bg-accent-soft"
    >
      <Radio
        value={String(at)}
        aria-labelledby={detail === '' ? `${id}-label` : `${id}-label ${id}-detail`}
        className="mt-(--cue-space-1)"
      />
      <span className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
        <span id={`${id}-label`} className="text-fg">
          <OutsideText text={label} />
        </span>
        {detail === '' ? null : (
          <span id={`${id}-detail`} className="text-(length:--cue-text-label) text-fg-muted">
            <OutsideText text={detail} />
          </span>
        )}
      </span>
    </label>
  );
}

export interface QuestionCardProps {
  readonly questions: readonly DescribeQuestionV2[];
  readonly document: JsonObject;
  /** A turn is under way: nothing can be sent until it ends. */
  readonly busy: boolean;
  /**
   * Sends every answer in one turn, with the ids of the questions whose case the person keeps as a test case, and for a
   * pick question answered with Linear teams, what was read of them (§5.2).
   */
  readonly onSend: (answers: readonly SentAnswer[], keep: readonly string[], linear?: DescribeLinearPartV1) => void;
  /** Told which question shows (null in the review): the canvas marks the step it is about and plays out its case. */
  readonly onCurrent?: (question: DescribeQuestionV2 | null) => void;
  /** What playing out the shown question's case on the draft gives (§1.8), shown under the question. */
  readonly played?: ReactNode;
}

export function QuestionCard({ questions, document, busy, onSend, onCurrent, played }: QuestionCardProps) {
  const [index, setIndex] = useState(0);
  const [given, setGiven] = useState<Readonly<Record<string, GivenAnswer>>>({});
  const [other, setOther] = useState<Readonly<Record<string, string>>>({});
  const [keep, setKeep] = useState<Readonly<Record<string, boolean>>>({});
  const card = useRef<HTMLElement>(null);
  const reviewing = index >= questions.length;
  const question = reviewing ? undefined : questions[index];
  const linear = useLinearPick();

  /**
   * What a question was answered with: for a pick question, the teams ticked, unless the person typed their own words
   * or skipped it; otherwise what they gave.
   */
  const givenFor = (each: DescribeQuestionV2): GivenAnswer | undefined => {
    const own = given[each.id];
    if (each.pick !== 'linear-teams' || linear === null) return own;
    if (own?.kind === 'skip' || (own?.kind === 'typed' && own.text.trim() !== '')) return own;
    const teams = linear.picked();
    return teams.length === 0
      ? own
      : {
          kind: 'teams',
          words: pickWords(teams.map((team) => ({ key: team.team.key, connection: team.connection.name }))),
        };
  };
  const pickQuestion = linear === null ? undefined : questions.find((each) => each.pick === 'linear-teams');

  // The canvas is told which question shows, and that none does once the card goes.
  const told = useRef(onCurrent);
  told.current = onCurrent;
  useEffect(() => {
    told.current?.(question ?? null);
  }, [question]);
  useEffect(() => () => told.current?.(null), []);

  /** Goes to question `to` (the review past the last), keeping focus on the card. */
  const go = (to: number) => {
    setIndex(Math.max(0, Math.min(to, questions.length)));
    card.current?.focus();
  };

  const answer = (id: string, value: GivenAnswer) => setGiven((before) => ({ ...before, [id]: value }));

  const pick = (choice: number) => {
    if (question === undefined || choice >= question.choices.length) return;
    answer(question.id, { kind: 'choice', index: choice });
  };

  const type = (text: string) => {
    if (question === undefined) return;
    setOther((before) => ({ ...before, [question.id]: text }));
    answer(question.id, { kind: 'typed', text });
  };

  const next = () => {
    if (question === undefined || !answered(givenFor(question))) return;
    go(index + 1);
  };

  const skip = () => {
    if (question === undefined) return;
    answer(question.id, { kind: 'skip' });
    go(index + 1);
  };

  const kept = (each: DescribeQuestionV2) =>
    each.case !== null && keep[each.id] !== false && givenFor(each)?.kind !== 'skip' && answered(givenFor(each));

  const send = () => {
    if (busy) return;
    const answers = questions.map((each) =>
      sentAnswer(each, answered(givenFor(each)) ? givenFor(each) : { kind: 'skip' }),
    );
    const keeps = questions.filter(kept).map((each) => each.id);
    // The teams ticked go with the answer as what was read of them (§5.2): only when the pick was answered by them.
    const teams = pickQuestion !== undefined && givenFor(pickQuestion)?.kind === 'teams' ? linear?.picked() : undefined;
    if (pickQuestion === undefined || teams === undefined || teams.length === 0) onSend(answers, keeps);
    else onSend(answers, keeps, { questionId: pickQuestion.id, teams: teams.map(linearTeamOf) });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey)
      return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    const typing = target !== null && target.closest('textarea, input') !== null;
    if (event.key === 'Enter' && !event.shiftKey) {
      // A button's own Enter presses it; anywhere else on the card, Enter goes on.
      const control = target?.closest('button, a');
      if (control != null && control.getAttribute('role') !== 'radio') return;
      event.preventDefault();
      if (!reviewing) next();
      return;
    }
    if (typing || reviewing) return;
    const key = Number(event.key);
    if (Number.isInteger(key) && key >= 1 && key <= KEYED) {
      event.preventDefault();
      pick(key - 1);
    }
  };

  const current = question === undefined ? undefined : givenFor(question);
  const asksTeams = question?.pick === 'linear-teams' && linear !== null;
  const aboutLinear =
    linear !== null && question !== undefined && question.step !== null && isLinearStep(document, question.step);
  return (
    <section
      ref={card}
      aria-label={COPY.card}
      data-slot="question-card"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="flex shrink-0 flex-col gap-(--cue-space-3) rounded-surface border border-border bg-surface-1 p-(--cue-space-3) focus-visible:outline-2 focus-visible:outline-(--cue-focus)"
    >
      {/* The chips say where each question stands, so its line below says only what it is about; one question, none. */}
      {questions.length < 2 ? null : (
        <ol aria-label={COPY.chips} className="flex flex-wrap gap-(--cue-space-1)">
          {questions.map((each, at) => {
            const state = at === index ? 'current' : answered(givenFor(each)) ? 'answered' : 'to-come';
            return (
              <li key={each.id}>
                <button
                  type="button"
                  data-chip={each.id}
                  data-chip-state={state}
                  aria-current={state === 'current' ? 'step' : undefined}
                  onClick={() => go(at)}
                  className={`flex min-h-11 items-center gap-(--cue-space-1) rounded-control border px-(--cue-space-2) text-(length:--cue-text-label) focus-visible:outline-2 focus-visible:outline-(--cue-focus) ${
                    state === 'current'
                      ? 'border-accent bg-accent-soft font-semibold text-fg'
                      : state === 'answered'
                        ? 'border-border text-fg'
                        : 'border-dashed border-border text-fg-muted'
                  }`}
                >
                  {state === 'answered' ? <Check aria-hidden="true" className="size-(--cue-icon-sm) text-ok" /> : null}
                  {COPY.chip(at + 1)}
                  <span className="sr-only">
                    {`, ${state === 'answered' ? COPY.answered : state === 'current' ? COPY.current : COPY.toCome}`}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {question === undefined ? (
        <div data-slot="answers-review" className="flex flex-col gap-(--cue-space-3)">
          <h4 className="font-semibold text-fg">{COPY.yourAnswers}</h4>
          <ul className="flex flex-col gap-(--cue-space-2)">
            {questions.map((each, at) => (
              <li
                key={each.id}
                data-review={each.id}
                className="flex items-start gap-(--cue-space-2) border-border border-b pb-(--cue-space-2)"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
                  <span className="text-(length:--cue-text-label) text-fg-muted">
                    <OutsideText text={each.question} />
                  </span>
                  <span className="text-fg">{answerWords(each, givenFor(each))}</span>
                  {kept(each) ? (
                    <span className="text-(length:--cue-text-label) text-fg-muted">{COPY.keep}</span>
                  ) : null}
                </span>
                <Button size="sm" variant="ghost" onClick={() => go(at)}>
                  {COPY.change}
                </Button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center gap-(--cue-space-2)">
            <Button size="sm" variant="ghost" onClick={() => go(questions.length - 1)}>
              {COPY.back}
            </Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={send}>
              {COPY.send}
            </Button>
          </div>
        </div>
      ) : (
        <div data-slot="question" data-question={question.id} className="flex flex-col gap-(--cue-space-3)">
          {/* The step it is about by its title (board `describe.html`: "About Create a Linear issue"), its sentence on hover. */}
          <p
            data-slot="question-about"
            className="text-(length:--cue-text-label) text-fg-muted"
            title={question.step === null ? undefined : partsText(stepSentence(document, question.step))}
          >
            {question.step === null ? COPY.aboutWorkflow : `${COPY.about} ${stepName(document, question.step)}`}
          </p>
          <p data-slot="question-text" className="font-semibold text-(length:--cue-text-emphasis) text-fg">
            <OutsideText text={question.question} />
          </p>
          {question.why === '' ? null : (
            <p data-slot="question-why" className="text-(length:--cue-text-label) text-fg-muted">
              <OutsideText text={question.why} />
            </p>
          )}
          {played}
          {/* The app's own: the teams to tick for a pick, or Connect Linear… on a question about a Linear step. */}
          {linear === null ? null : asksTeams ? (
            <LinearTeamPick pick={linear} />
          ) : aboutLinear ? (
            <ConnectLinearAction pick={linear} />
          ) : null}
          {question.choices.length === 0 ? null : (
            <RadioGroup
              aria-label={COPY.choices}
              value={current?.kind === 'choice' ? String(current.index) : ''}
              onValueChange={(value) => pick(Number(value))}
              className="flex flex-col gap-(--cue-space-2)"
            >
              {question.choices.map((choice, at) => (
                <Choice
                  // biome-ignore lint/suspicious/noArrayIndexKey: a question's choices come in its order and never move.
                  key={at}
                  at={at}
                  label={choice.label}
                  detail={choice.detail}
                />
              ))}
            </RadioGroup>
          )}
          {/* One line, its words its placeholder (board `describe.html`). */}
          <Input
            aria-label={COPY.somethingElse}
            placeholder={COPY.somethingElsePlaceholder}
            value={other[question.id] ?? ''}
            onValueChange={(text: string) => type(text)}
          />
          {question.case !== null && answered(current) && current?.kind !== 'skip' ? (
            <Checkbox
              label={COPY.keep}
              checked={keep[question.id] !== false}
              onCheckedChange={(checked) => setKeep((before) => ({ ...before, [question.id]: checked === true }))}
            />
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-(--cue-space-2)">
            {/* Back only where there is a question before this one. */}
            {index === 0 ? null : (
              <Button size="sm" variant="ghost" className="mr-auto" onClick={() => go(index - 1)}>
                {COPY.back}
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={skip}>
              {COPY.skip}
            </Button>
            <Button size="sm" variant="primary" disabled={!answered(current)} onClick={next}>
              {COPY.next}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
