/**
 * The Test panel (0.37 round 3 §2.5, board 5): the right panel while Test is on, in place of Try it. It is a stack of
 * pages, as a phone's navigation is (owner feedback 2026-11-03, the prototype's "Test a workflow" boards): each page
 * deeper slides in with a back button to the one before.
 *
 * - **Test cases**: "Test cases · 9", then **Run all**, **New case** and **Find real examples**; the cases, each a row:
 *   ✓ or ✗ (and "passes" or "fails" for a screen reader), its name, its message's first line, "Should end at: <the
 *   step's sentence>" or "Should not start", and where it came from — "you wrote", "from the chat", "real message";
 *   "Nothing is sent, started or written in a test."
 * - **The case**, pressed: what came of its last run, its message, its answers and what it should do, then **Run**,
 *   **Edit case** and **Remove case**. Pressing a case only opens it; Run runs it.
 * - **The run**: "Playing it out on the draft…" while it runs, then the steps it took, one after another as the canvas
 *   lights them, and what it came to — with **Run again**, and **Ask Describe it to fix the draft** when it fails. A run
 *   comes back whole: its steps are played out from what the run recorded.
 * - **One step**, pressed: what it does, the outcome it answered and whether the case answered for it, what it would
 *   have done, what a session would be told or an issue would read, the events it would raise, and the step after it.
 *
 * While a case is open the canvas lights the path its run took with numbered marks and each step's outcome (the editor
 * draws them, from `onLight`); a failed case also says so in a strip above the canvas (`CaseStrip`). A judge answers as
 * the case says: in this build no run asks one for real (`realJudges: false`).
 *
 * A case's message is a sender's, a model's or the person's words: what came from outside is shown as outside text,
 * marked as such, and never as markup — a real message's text in the list, the case, the back button and the form.
 */
import { Button, Chip, IconButton, Spinner } from '@cueplusplus/ui';
import { ChevronLeft, ChevronRight, FlaskConical, MessageSquareQuote, Plus, X } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountNames } from '../../../account-aliases.ts';
import { ListItem, ListItems, RowLines, StatusMark } from '../../../components/ListItems.tsx';
import { LoadingPanelRows } from '../../../components/Loading.tsx';
import { RowMenu } from '../../../components/RowMenu.tsx';
import { UntrustedText } from '../../../components/UntrustedText.tsx';
import { isObject, type JsonObject } from '../../../rule-editor/model.ts';
import { stepSentence, stepTitle } from '../../../workflows/canvas.ts';
import type { CaseResultV1 } from '../../../workflows/conversation-types.ts';
import { outcomeWords } from '../../../workflows/copy.ts';
import { Problem, Sentence } from '../../events/parts.tsx';
import { unmetParts } from '../conversation/PlayedCase.tsx';
import { StepWords } from '../StepWords.tsx';
import { CaseForm } from './CaseForm.tsx';
import { TEST_COPY as COPY, FORM_COPY } from './copy.ts';
import { useGone } from './discover-examples.ts';
import {
  confirmed,
  DiscoverCasePage,
  type DiscoverInPane,
  FlaggedPage,
  FromDiscoverGroup,
  flaggedOf,
  fromDiscover,
  groupShown,
} from './FromDiscover.tsx';
import { fromOutside, GATE_ANSWER, resultSaid, sourceWords, verdictOf } from './model.ts';
import { CaseMessageView, SaidWords, type ShownCase, saidText, VerdictLine, Words } from './parts.tsx';
import type { CaseRow, Cases } from './use-cases.ts';

/** How long each step of a run waits before it is shown, as the run is played out. */
export const STEP_REVEAL_MS = 350;

/** A case's verdict as its row's dot and word (L4): Passes, Fails, Couldn't run, Not run. */
const VERDICT_MARK = {
  passes: { tone: 'ok', words: 'Passes' },
  fails: { tone: 'danger', words: 'Fails' },
  error: { tone: 'warn', words: 'Couldn’t run' },
  none: { tone: 'neutral', words: 'Not run' },
} as const;

/** A case refused alone as too large to run (hand-over design §7): said in full on its row. */
const TOO_BIG_MARK = { tone: 'warn', words: COPY.tooBig } as const;

/** Where a case should end, in a few words: "ends at Close the Linear issue", or "doesn't start". */
function expectWords(document: JsonObject, expect: CaseRow['input']['expect']): string {
  if (expect.kind === 'not-started') return COPY.doesNotStart;
  const steps = (isObject(document.flow) && isObject(document.flow.steps) ? document.flow.steps : {}) as Record<
    string,
    JsonObject
  >;
  return COPY.endsAtWords(stepTitle(document, steps[expect.step]));
}

/** One case's calm row (L4): its name, where it should end, and its last run as a dot and a word. */
function CaseItem({
  row,
  result,
  tooBig,
  document,
  current,
  onPress,
}: {
  row: CaseRow;
  result: CaseResultV1 | null;
  /** Refused alone as too large for one frame on its last run (hand-over design §7). */
  tooBig: boolean;
  document: JsonObject;
  current: boolean;
  onPress: () => void;
}) {
  const { input } = row;
  const outside = fromOutside(input);
  const verdict = tooBig ? 'error' : result === null ? null : verdictOf(result);
  const mark = tooBig ? TOO_BIG_MARK : VERDICT_MARK[verdict ?? 'none'];
  return (
    <ListItem current={current} onOpen={onPress} data-case={row.key}>
      <RowLines
        title={
          <span data-slot="case-name">
            <Words text={input.name} outside={outside} />
          </span>
        }
        meta={
          <>
            <span data-slot="case-expect">{expectWords(document, input.expect)}</span>
            {/* Held for the workflow's first save: said in a word, its meaning on hover. */}
            {row.kept === null ? <span data-slot="case-held" title={COPY.held}>{` · ${COPY.heldShort}`}</span> : null}
          </>
        }
        status={
          <span className="flex shrink-0 items-center gap-(--cue-space-2)">
            {/* A real message's case is marked by an icon, its words on hover and to a screen reader (T5). */}
            {input.source.kind === 'real' ? (
              <span data-slot="case-source" title={sourceWords(input)} className="flex items-center text-warn">
                <MessageSquareQuote aria-hidden="true" className="size-(--cue-icon-sm)" />
                <span className="sr-only">{sourceWords(input)}</span>
              </span>
            ) : null}
            <span data-slot="case-mark" data-verdict={verdict ?? 'not-run'}>
              <StatusMark tone={mark.tone}>{mark.words}</StatusMark>
            </span>
          </span>
        }
      />
    </ListItem>
  );
}

/** A page's way back, at its top: "‹ Test cases", "‹ <the case's name>", "‹ The run". */
function Back({ label, onBack, children }: { label: string; onBack: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      data-slot="test-back"
      aria-label={label}
      onClick={onBack}
      className="flex min-h-control-md min-w-0 max-w-full items-center gap-(--cue-space-1) self-start rounded-control pe-(--cue-space-2) text-accent hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-(--cue-focus)"
    >
      <ChevronLeft aria-hidden="true" className="size-(--cue-icon-sm) shrink-0" />
      <span className="min-w-0 truncate">{children}</span>
    </button>
  );
}

/**
 * The case pressed, under the list (board `workflow-tools.html`): its message, how each step answers, what its last run
 * came to; Edit and Run it, and Remove in its ⋯. The message is a sender's words when it came from a real message.
 */
function CasePage({
  row,
  result,
  busy,
  document,
  names,
  onRun,
  onEdit,
  onRemove,
}: {
  row: CaseRow;
  result: CaseResultV1 | null;
  busy: boolean;
  document: JsonObject;
  names: AccountNames;
  onRun: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const { input } = row;
  const answers = Object.entries(input.answers);
  const steps = (isObject(document.flow) && isObject(document.flow.steps) ? document.flow.steps : {}) as Record<
    string,
    JsonObject
  >;
  return (
    <section
      aria-label={COPY.detail}
      data-slot="case-detail"
      className="flex flex-col gap-(--cue-space-3) border-border border-t pt-(--cue-space-3)"
    >
      <h3 className="sr-only">
        <Words text={input.name} outside={fromOutside(input)} />
      </h3>
      <CaseMessageView message={input.message} outside={fromOutside(input)} names={names} />
      <section aria-label={COPY.answers} className="flex flex-col gap-(--cue-space-1)">
        <h4 className="m-0 font-normal text-(length:--cue-text-ui) text-fg-muted">{COPY.answersShort}</h4>
        <p className="m-0 text-fg">
          {answers.length === 0
            ? COPY.noAnswers
            : answers
                .map(
                  ([step, outcome]) =>
                    `${step === GATE_ANSWER ? FORM_COPY.gate : stepTitle(document, steps[step])}: ${outcomeWords(outcome)}`,
                )
                .join(' · ')}
        </p>
      </section>
      <section aria-label={COPY.resultTitle} className="flex flex-col gap-(--cue-space-1)">
        <h4 className="m-0 font-normal text-(length:--cue-text-ui) text-fg-muted">{COPY.resultTitle}</h4>
        <p data-slot="case-last" data-verdict={result === null ? 'not-run' : verdictOf(result)} className="m-0 text-fg">
          {result === null ? (
            COPY.lastNotRun
          ) : (
            <SaidWords said={resultSaid(input.expect, result)} document={document} names={names} />
          )}
        </p>
      </section>
      <div className="flex flex-wrap items-center gap-(--cue-space-2)">
        <Button size="sm" variant="secondary" onClick={onEdit}>
          {COPY.editShort}
        </Button>
        <Button size="sm" variant="secondary" loading={busy} onClick={onRun}>
          {COPY.runIt}
        </Button>
        <span className="ml-auto">
          <RowMenu always label={COPY.caseMenu} items={[{ label: COPY.remove, danger: true, onSelect: onRemove }]} />
        </span>
      </div>
    </section>
  );
}

/**
 * How many of `result`'s steps are shown: one more every `STEP_REVEAL_MS` from a new result; all at once for one already
 * played out (back from a step's page) and when motion is reduced.
 */
function useRevealed(result: CaseResultV1 | null): number {
  const total = result?.steps.length ?? 0;
  const [revealed, setRevealed] = useState(0);
  const playedOut = useRef<CaseResultV1 | null>(null);
  useEffect(() => {
    if (result === null) {
      setRevealed(0);
      return;
    }
    const still = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)');
    if (result === playedOut.current || (still !== false && still.matches)) {
      playedOut.current = result;
      setRevealed(result.steps.length);
      return;
    }
    setRevealed(0);
    let shown = 0;
    const timer = setInterval(() => {
      shown += 1;
      setRevealed(shown);
      if (shown >= result.steps.length) {
        playedOut.current = result;
        clearInterval(timer);
      }
    }, STEP_REVEAL_MS);
    return () => clearInterval(timer);
  }, [result]);
  return Math.min(revealed, total);
}

/** The part of `result` played out so far: its first `count` steps, the path and the step records alike. */
function playedSoFar(result: CaseResultV1, count: number): CaseResultV1 {
  return count >= result.steps.length
    ? result
    : { ...result, path: result.path.slice(0, count), steps: result.steps.slice(0, count) };
}

/** For a run that didn't start: what the trigger looks for that the message missed, in words. */
function UnmetLine({ result, names }: { result: CaseResultV1; names: AccountNames }) {
  const parts = unmetParts(result);
  if (parts === null) return null;
  return (
    <p data-slot="run-unmet" className="text-(length:--cue-text-label) text-fg-muted">
      {`${COPY.triggerLooksFor} `}
      <Sentence parts={parts} names={names} />
    </p>
  );
}

/** The run: played out a step at a time as the canvas lights them, then what it came to. */
function RunPage({
  n,
  row,
  result,
  revealed,
  busy,
  document,
  names,
  onRun,
  onStep,
  onAskDescribe,
}: {
  n: number;
  row: CaseRow;
  result: CaseResultV1 | null;
  revealed: number;
  busy: boolean;
  document: JsonObject;
  names: AccountNames;
  onRun: () => void;
  onStep: (at: number) => void;
  onAskDescribe: ((failure: string, step: string | null) => void) | null;
}) {
  const { input } = row;
  const done = !busy && result !== null && revealed >= result.steps.length;
  const verdict = result === null ? null : verdictOf(result);
  const title = !done
    ? result === null && !busy
      ? COPY.runTitle
      : COPY.playing
    : verdict === 'passes'
      ? COPY.passesTitle
      : verdict === 'fails'
        ? COPY.failsTitle
        : COPY.couldNotTitle;
  return (
    <section aria-label={COPY.runTitle} data-slot="case-run" className="flex flex-col gap-(--cue-space-3)">
      <h3 className="flex items-center gap-(--cue-space-2) font-semibold text-fg">
        {title}
        {done || (result === null && !busy) ? null : <Spinner size="sm" label={COPY.playing} />}
      </h3>
      <p className="text-(length:--cue-text-label) text-fg-muted">{COPY.onDraft}</p>
      {result === null && !busy ? (
        <div className="flex flex-col items-start gap-(--cue-space-2)">
          <p className="text-fg-muted">{COPY.changed}</p>
          <Button size="sm" variant="primary" onClick={onRun}>
            {COPY.run}
          </Button>
        </div>
      ) : null}
      {result === null || busy || result.error !== null ? null : (
        <>
          <p data-slot="run-started" className="text-fg">
            {result.started ? COPY.started : COPY.notStartedLine}
          </p>
          <UnmetLine result={result} names={names} />
          <ol aria-label={COPY.path} aria-live="polite" className="flex flex-col gap-(--cue-space-1)">
            {result.steps.slice(0, revealed).map((step, index) => (
              <li key={step.stepId} data-slot="run-step" data-ran={step.stepId}>
                <button
                  type="button"
                  aria-label={COPY.openStep(index + 1)}
                  onClick={() => onStep(index)}
                  className="flex min-h-11 w-full items-start gap-(--cue-space-2) rounded-control px-(--cue-space-2) py-(--cue-space-2) text-left hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-(--cue-focus)"
                >
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-(length:--cue-text-label) text-accent tabular-nums">
                    {index + 1}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-(--cue-space-1)">
                    <span className="text-fg">
                      <StepWords parts={stepSentence(document, step.stepId)} names={names} />
                    </span>
                    <span className="flex flex-wrap items-center gap-(--cue-space-2)">
                      <Chip tone="accent" data-slot="run-outcome">
                        {outcomeWords(step.outcome)}
                      </Chip>
                      {step.would.length === 0 ? null : (
                        <span className="text-(length:--cue-text-label) text-fg-muted">
                          <Sentence parts={step.would} names={names} />
                        </span>
                      )}
                    </span>
                  </span>
                  <ChevronRight aria-hidden="true" className="mt-0.5 size-(--cue-icon-sm) shrink-0 text-fg-subtle" />
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
      {!done || result === null ? null : (
        <>
          <p
            role="status"
            data-slot="case-verdict"
            className={`rounded-control p-(--cue-space-2) ${verdict === 'passes' ? 'bg-(--cue-ok-soft) text-fg' : 'bg-(--cue-danger-soft) text-fg'}`}
          >
            <VerdictLine n={n} input={input} result={result} document={document} names={names} />
          </p>
          <div className="flex flex-wrap items-center gap-(--cue-space-2)">
            <Button size="sm" variant="secondary" onClick={onRun}>
              {COPY.runAgain}
            </Button>
            {verdict === 'fails' && onAskDescribe !== null ? (
              <Button
                size="sm"
                variant="primary"
                onClick={() =>
                  onAskDescribe(
                    saidText(resultSaid(input.expect, result), document),
                    result.wentWrongAt === 'trigger' ? null : result.wentWrongAt,
                  )
                }
              >
                {COPY.askDescribe}
              </Button>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}

/** One step of the run: what it does, how it answered, what it would have done, and the step after it. */
function StepPage({
  row,
  result,
  at,
  document,
  names,
  onMove,
}: {
  row: CaseRow;
  result: CaseResultV1;
  at: number;
  document: JsonObject;
  names: AccountNames;
  onMove: (at: number) => void;
}) {
  const step = result.steps[at];
  if (step === undefined) return null;
  const answered = row.input.answers[step.stepId];
  const next = result.steps[at + 1];
  return (
    <section
      aria-label={COPY.stepTitle(at + 1)}
      data-slot="run-step-page"
      className="flex flex-col gap-(--cue-space-3)"
    >
      <h3 className="flex items-start gap-(--cue-space-2) font-semibold text-fg">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-(length:--cue-text-label) text-accent tabular-nums">
          {at + 1}
        </span>
        <span className="min-w-0">
          <StepWords parts={stepSentence(document, step.stepId)} names={names} />
        </span>
      </h3>
      <div className="flex flex-wrap items-center gap-(--cue-space-2)">
        <span className="font-mono text-(length:--cue-text-label) text-fg-muted">
          <UntrustedText text={step.stepId} />
        </span>
        <Chip tone="accent" data-slot="step-outcome">
          {outcomeWords(step.outcome)}
        </Chip>
      </div>
      {answered === undefined ? null : (
        <p data-slot="step-answered" className="text-fg">
          {COPY.answeredBy(outcomeWords(answered))}
        </p>
      )}
      {step.would.length === 0 ? null : (
        <section aria-label={COPY.wouldDo} className="flex flex-col gap-(--cue-space-1)">
          <h4 className="font-medium text-(length:--cue-text-label) text-fg-subtle">{COPY.wouldDo}</h4>
          <p className="text-fg">
            <Sentence parts={step.would} names={names} />
          </p>
        </section>
      )}
      {step.prompt === undefined ? null : (
        <section aria-label={COPY.prompt} className="flex flex-col gap-(--cue-space-1)">
          <h4 className="font-medium text-(length:--cue-text-label) text-fg-subtle">{COPY.prompt}</h4>
          <pre className="m-0 whitespace-pre-wrap rounded-control bg-surface-2 p-(--cue-space-2) font-mono text-(length:--cue-text-label) text-fg">
            <UntrustedText text={step.prompt} />
          </pre>
        </section>
      )}
      {step.issue === undefined ? null : (
        <section aria-label={COPY.issue} className="flex flex-col gap-(--cue-space-1)">
          <h4 className="font-medium text-(length:--cue-text-label) text-fg-subtle">{COPY.issue}</h4>
          <p className="font-semibold text-fg">
            <UntrustedText text={step.issue.title} />
          </p>
          <p className="whitespace-pre-wrap text-fg-muted">
            <UntrustedText text={step.issue.description} />
          </p>
        </section>
      )}
      {step.events.length === 0 ? null : (
        <p className="flex flex-wrap items-center gap-(--cue-space-1) text-(length:--cue-text-label) text-fg-muted">
          {COPY.wouldRaise}
          {step.events.map((event, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a step's events come in the order it raises them.
            <span key={index} className="font-mono text-fg">
              <UntrustedText text={event.type} />
            </span>
          ))}
        </p>
      )}
      <section aria-label={COPY.next} className="flex flex-col gap-(--cue-space-1)">
        <h4 className="font-medium text-(length:--cue-text-label) text-fg-subtle">{COPY.next}</h4>
        <p data-slot="step-next" className="text-fg">
          {next === undefined ? COPY.endsHere : <StepWords parts={stepSentence(document, next.stepId)} names={names} />}
        </p>
      </section>
      <div className="flex flex-wrap items-center gap-(--cue-space-2)">
        <Button size="sm" variant="secondary" disabled={at === 0} onClick={() => onMove(at - 1)}>
          {COPY.stepBefore}
        </Button>
        <Button size="sm" variant="secondary" disabled={next === undefined} onClick={() => onMove(at + 1)}>
          {COPY.stepAfter}
        </Button>
      </div>
    </section>
  );
}

export interface TestPanelProps {
  cases: Cases;
  document: JsonObject;
  names: AccountNames;
  /** What the canvas shows of a case — its path, its strip — or null for none. */
  onLight: (shown: ShownCase | null) => void;
  /** Ask Describe it to fix the draft (§2.5): the failure in the steps' words, and the step it went another way at. */
  onAskDescribe: ((failure: string, step: string | null) => void) | null;
  /** Find real examples (§3): the panel that looks through the person's own messages, until it is done. */
  findExamples?: (done: () => void) => ReactNode;
  /** Where it opens: at Find real examples, for the messages Discover workflows found (design 2026-11-22 §7). */
  opening?: 'examples';
  /** Discover's messages kept as cases (hand-over design 2026-11-22 §7): the From Discover group, first. */
  discover?: DiscoverInPane | undefined;
  onClose: () => void;
}

/** Where the panel is: one of the stack's pages, or the form or Find real examples in its place. */
type View =
  | { kind: 'list' }
  | { kind: 'case'; key: string }
  | { kind: 'run'; key: string }
  | { kind: 'step'; key: string; at: number }
  | { kind: 'new' }
  | { kind: 'edit'; key: string }
  | { kind: 'examples' }
  /** One of Discover's examples not kept, pressed; and the form that sets what it should do. */
  | { kind: 'flagged'; sourceId: string }
  | { kind: 'set'; sourceId: string };

/** How deep a page is in the stack: a page deeper slides in from the right, one gone back to from the left. */
const DEPTH: Readonly<Record<View['kind'], number>> = {
  list: 0,
  case: 1,
  run: 2,
  step: 3,
  new: 1,
  edit: 2,
  examples: 1,
  flagged: 1,
  set: 2,
};

export function TestPanel({
  cases,
  document,
  names,
  onLight,
  onAskDescribe,
  findExamples,
  opening,
  discover,
  onClose,
}: TestPanelProps) {
  const [view, setView] = useState<View>(() =>
    opening === 'examples' && findExamples !== undefined ? { kind: 'examples' } : { kind: 'list' },
  );
  const [enter, setEnter] = useState<'deeper' | 'back' | null>(null);
  const [runningKeys, setRunningKeys] = useState<readonly string[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { rows, open } = cases;
  const results = cases.resultsFor(document);
  const tooBig = cases.tooBigFor(document);
  // Discover's: its kept cases, first in their own group, and the ones flagged until they are set.
  const discovered = useMemo(() => rows.filter(fromDiscover), [rows]);
  const others = useMemo(() => rows.filter((each) => !fromDiscover(each)), [rows]);
  const flagged = flaggedOf(discover, rows);
  const grouped = groupShown(discover, discovered, flagged);
  // Each kept one's message read again at its source once this session: one deleted there is Gone.
  const gone = useGone(discovered, names);

  useEffect(() => open(), [open]);

  const go = (next: View) => {
    setEnter(DEPTH[next.kind] >= DEPTH[view.kind] ? 'deeper' : 'back');
    setView(next);
  };

  /** Runs `keys` (every case, for null) on the draft: each judge answering as the case says. */
  const runCases = async (keys: readonly string[] | null) => {
    setRunningKeys(keys ?? rows.map((row) => row.key));
    await cases.run(document, keys);
    setRunningKeys(null);
  };

  const key = view.kind === 'case' || view.kind === 'run' || view.kind === 'step' ? view.key : null;
  const index = key === null ? -1 : rows.findIndex((row) => row.key === key);
  const row = index === -1 ? null : (rows[index] ?? null);
  const result = row === null ? null : (results.get(row.key) ?? null);
  const busy = row !== null && runningKeys?.includes(row.key) === true;
  // The run's steps, played out one after another on its page; elsewhere its whole path.
  const revealed = useRevealed(view.kind === 'run' && !busy ? result : null);
  const onRun = view.kind === 'run';
  const played = useMemo(
    () => (onRun && result !== null && !busy ? playedSoFar(result, revealed) : result),
    [busy, onRun, result, revealed],
  );

  // A case removed, or forgotten as a real message, while its pages are open: back to the list.
  useEffect(() => {
    if (key !== null && row === null && cases.state === 'ready') setView({ kind: 'list' });
  }, [cases.state, key, row]);

  // The canvas shows the case open, as far as its run is played out; the form shows its own try.
  const shown: ShownCase | null = useMemo(
    () =>
      row === null
        ? null
        : {
            n: index + 1,
            input: row.input,
            result: played,
            busy: busy || (view.kind === 'run' && played !== result),
          },
    [busy, index, played, result, row, view.kind],
  );
  const lighting = view.kind === 'list' || row !== null;
  useEffect(() => {
    if (lighting) onLight(shown);
  }, [lighting, onLight, shown]);
  useEffect(() => () => onLight(null), [onLight]);

  if (view.kind === 'new' || view.kind === 'edit') {
    const editing = view.kind === 'edit' ? rows.find((each) => each.key === view.key) : undefined;
    const back: View = editing === undefined ? { kind: 'list' } : { kind: 'case', key: editing.key };
    return (
      <CaseForm
        document={document}
        names={names}
        initial={editing?.input ?? null}
        count={rows.length}
        onLight={onLight}
        onCancel={() => go(back)}
        onSubmit={async (input) => {
          const done =
            editing === undefined ? (await cases.add(input)) !== 'failed' : await cases.update(editing.key, input);
          if (done) go(back);
          return done;
        }}
      />
    );
  }
  if (view.kind === 'set') {
    const setting = flagged.find((each) => each.example.sourceId === view.sourceId);
    if (setting !== undefined)
      return (
        <CaseForm
          document={document}
          names={names}
          initial={setting.input}
          title={FORM_COPY.newTitle}
          count={rows.length}
          onLight={onLight}
          onCancel={() => go({ kind: 'flagged', sourceId: view.sourceId })}
          onSubmit={async (input) => {
            const done = (await cases.add(input)) !== 'failed';
            if (done) go({ kind: 'list' });
            return done;
          }}
        />
      );
  }
  if (view.kind === 'examples' && findExamples !== undefined) return <>{findExamples(() => go({ kind: 'list' }))}</>;

  const page = (body: ReactNode) => (
    <section aria-label={COPY.title} data-slot="test-panel" className="flex flex-col gap-(--cue-space-3)">
      <div
        key={`${view.kind}:${key ?? ''}:${view.kind === 'step' ? view.at : ''}`}
        data-slot="test-page"
        data-page={view.kind}
        data-enter={enter ?? undefined}
        className="flex flex-col gap-(--cue-space-3)"
      >
        {body}
      </div>
    </section>
  );

  if (row !== null && view.kind === 'run')
    return page(
      <>
        <Back label={COPY.backToCase} onBack={() => go({ kind: 'case', key: row.key })}>
          <Words text={row.input.name} outside={fromOutside(row.input)} />
        </Back>
        <RunPage
          n={index + 1}
          row={row}
          result={busy ? null : result}
          revealed={revealed}
          busy={busy}
          document={document}
          names={names}
          onRun={() => void runCases([row.key])}
          onStep={(at) => go({ kind: 'step', key: row.key, at })}
          onAskDescribe={onAskDescribe}
        />
      </>,
    );
  if (row !== null && view.kind === 'step' && result !== null)
    return page(
      <>
        <Back label={COPY.backToRun} onBack={() => go({ kind: 'run', key: row.key })}>
          {COPY.runTitle}
        </Back>
        <StepPage
          row={row}
          result={result}
          at={view.at}
          document={document}
          names={names}
          onMove={(at) => setView({ kind: 'step', key: row.key, at })}
        />
      </>,
    );

  const real = rows.filter((each) => each.input.source.kind === 'real').length;
  const selectedRow = view.kind === 'case' ? row : null;
  const menu = [
    ...(findExamples === undefined ? [] : [{ label: COPY.findReal, onSelect: () => go({ kind: 'examples' }) }]),
    ...(real === 0
      ? []
      : [
          {
            label: COPY.forgetReal,
            onSelect: () =>
              void cases.forgetReal().then((count) => {
                if (count !== null) setNotice(COPY.forgotten(count));
              }),
          },
        ]),
  ];
  const none = cases.state !== 'loading' && rows.length === 0 && !grouped;
  const openFlagged =
    view.kind === 'flagged' ? flagged.find((each) => each.example.sourceId === view.sourceId) : undefined;
  return page(
    <>
      {/* One row (board `workflow-tools.html`): its name and count, Run all, + for a new case, ⋯, and ×. */}
      <header className="flex items-center gap-(--cue-space-2)">
        <h3 className="m-0 font-semibold text-fg">{COPY.title}</h3>
        {rows.length === 0 ? null : (
          <span data-slot="case-count" className="text-fg-muted tabular-nums">
            {rows.length}
          </span>
        )}
        <span className="flex-1" />
        {rows.length === 0 ? null : (
          <>
            <Button
              size="sm"
              variant="primary"
              disabled={cases.running}
              loading={cases.running && runningKeys !== null && runningKeys.length === rows.length}
              onClick={() => void runCases(null)}
            >
              {COPY.runAll}
            </Button>
            <IconButton
              size="sm"
              icon={Plus}
              aria-label={COPY.newCase}
              title={COPY.newCase}
              onClick={() => go({ kind: 'new' })}
            />
            {menu.length === 0 ? null : <RowMenu always label={COPY.more} items={menu} />}
          </>
        )}
        <IconButton size="sm" icon={X} aria-label={COPY.close} title={COPY.close} onClick={onClose} />
      </header>
      {/* The cases' rows while they are read: each a name and a line under it. */}
      {cases.state === 'loading' ? (
        <LoadingPanelRows rows={2} detail end="none" padded={false} label={COPY.loading} />
      ) : null}
      {cases.problem === null ? null : <Problem message={cases.problem} />}
      {notice === null ? null : (
        <p role="status" className="text-(length:--cue-text-label) text-fg-muted">
          {notice}
        </p>
      )}
      {none ? (
        // The pane's one empty state (L6), with the two ways to start.
        <div
          data-slot="cases-empty"
          className="flex flex-col items-center gap-(--cue-space-3) py-(--cue-space-8) text-center"
        >
          <span className="flex size-11 items-center justify-center rounded-surface bg-surface-2 text-fg-muted">
            <FlaskConical aria-hidden="true" className="size-(--cue-icon-md)" />
          </span>
          <p className="m-0 font-semibold text-fg">{COPY.noneYet}</p>
          <div className="flex flex-wrap justify-center gap-(--cue-space-2)">
            <Button size="sm" variant="primary" onClick={() => go({ kind: 'new' })}>
              {COPY.newCase}
            </Button>
            {findExamples === undefined ? null : (
              <Button size="sm" variant="secondary" onClick={() => go({ kind: 'examples' })}>
                {COPY.findReal}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <>
          {grouped ? (
            <FromDiscoverGroup
              discover={discover}
              rows={discovered}
              flagged={flagged}
              results={results}
              tooBig={tooBig}
              gone={gone}
              document={document}
              current={
                selectedRow !== null
                  ? selectedRow.key
                  : openFlagged === undefined
                    ? null
                    : `flag:${openFlagged.example.sourceId}`
              }
              onOpen={(opened) => go({ kind: 'case', key: opened })}
              onOpenFlagged={(sourceId) => go({ kind: 'flagged', sourceId })}
            />
          ) : null}
          {others.length === 0 ? null : (
            <ListItems label={COPY.title}>
              {others.map((each) => (
                <CaseItem
                  key={each.key}
                  row={each}
                  result={results.get(each.key) ?? null}
                  tooBig={tooBig.has(each.key)}
                  document={document}
                  current={selectedRow?.key === each.key}
                  onPress={() => go({ kind: 'case', key: each.key })}
                />
              ))}
            </ListItems>
          )}
        </>
      )}
      {openFlagged === undefined ? null : (
        <FlaggedPage
          flagged={openFlagged}
          names={names}
          onSet={() => go({ kind: 'set', sourceId: openFlagged.example.sourceId })}
        />
      )}
      {selectedRow === null || !fromDiscover(selectedRow) ? null : (
        <DiscoverCasePage
          row={selectedRow}
          busy={busy}
          gone={gone.has(selectedRow.key)}
          seed={discover?.seed ?? null}
          document={document}
          names={names}
          onConfirm={() =>
            cases.update(selectedRow.key, { ...selectedRow.input, expect: confirmed(selectedRow.input.expect) })
          }
          onChange={() => go({ kind: 'edit', key: selectedRow.key })}
          onRun={() => {
            go({ kind: 'run', key: selectedRow.key });
            void runCases([selectedRow.key]);
          }}
          onForget={() => {
            go({ kind: 'list' });
            void cases.remove(selectedRow.key);
          }}
          onRemove={() => {
            go({ kind: 'list' });
            void cases.remove(selectedRow.key);
          }}
        />
      )}
      {selectedRow === null || fromDiscover(selectedRow) ? null : (
        <CasePage
          row={selectedRow}
          result={result}
          busy={busy}
          document={document}
          names={names}
          onRun={() => {
            go({ kind: 'run', key: selectedRow.key });
            void runCases([selectedRow.key]);
          }}
          onEdit={() => go({ kind: 'edit', key: selectedRow.key })}
          onRemove={() => {
            go({ kind: 'list' });
            void cases.remove(selectedRow.key);
          }}
        />
      )}
    </>,
  );
}
