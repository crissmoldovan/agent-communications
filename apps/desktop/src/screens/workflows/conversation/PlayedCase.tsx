/**
 * A case played out (0.37 round 3 §1.8, board 3): a question's `case` is a scenario the agent wants decided, and the
 * app runs it on the draft as soon as the question shows — `workflow cases run` with the case given inline and nothing
 * kept (`keep: false`, no real judges), so nothing is sent, started or written. Its path is numbered ①②③ on the
 * draft, with the strip "Playing out a case: <name>" above it, and the case's message is shown under the question as
 * outside text: the model wrote it.
 *
 * The person's answer becomes a test case when they keep it ("Keep this as a test case", ticked by default): once the
 * agent's next draft — which carries their answer — reads, the case is run on it, and the end it reaches is what the
 * case expects, passing the step the question was about. A case is added at once to a saved workflow, or held for a
 * new one's first save; either way it is marked as from the conversation.
 */
import { useEffect, useMemo, useState } from 'react';
import type { AccountNames } from '../../../account-aliases.ts';
import { useBridge } from '../../../bridge-context.tsx';
import { OutsideText, SenderWords } from '../../../components/OutsideText.tsx';
import { describeCondition, type RulePart } from '../../../events-rules.ts';
import { type Bridge, errorMessage } from '../../../ipc.ts';
import { canonical, type JsonObject } from '../../../rule-editor/model.ts';
import { type Lit, stepSentence } from '../../../workflows/canvas.ts';
import type {
  CaseExpectV1,
  CaseResultV1,
  DescribeCaseV1,
  DescribeQuestionV2,
  WorkflowCaseInputV1,
} from '../../../workflows/conversation-types.ts';
import { FromOutsideMark, SenderText } from '../../events/parts.tsx';
import { StepWords } from '../StepWords.tsx';
import { CaseField } from '../test/parts.tsx';
import { runnable } from '../test/review-line.ts';
import { CASE_COPY, CONVERSATION_COPY } from './copy.ts';
import { readCasesRun } from './read-case-run.ts';

/** What became of a case kept from the conversation: added to the workflow, held for its first save, or not kept. */
export type KeptCase = 'added' | 'held' | 'failed';

export { runnable };

/** A case from the conversation, as it is run or kept. */
export function caseInput(kase: DescribeCaseV1, expect: CaseExpectV1): WorkflowCaseInputV1 {
  return {
    name: kase.name,
    message: kase.message,
    answers: kase.answers,
    realJudges: false,
    expect,
    source: { kind: 'conversation' },
  };
}

/** Runs `kase` on `document`, inline and kept nowhere: its result, or why it could not run, in words. */
export async function runCase(
  bridge: Bridge,
  document: JsonObject,
  kase: DescribeCaseV1,
): Promise<{ result: CaseResultV1 | null; problem: string | null }> {
  try {
    const reply = await bridge.cli({
      kind: 'eventsWorkflowCasesRun',
      ruleId: null,
      // The expectation is the question's to settle: a run to play it out only reads the path.
      request: {
        document,
        caseIds: null,
        cases: [caseInput(kase, { kind: 'not-started' })],
        realJudges: false,
        keep: false,
      },
    });
    if (reply.status !== 'ok')
      return { result: null, problem: reply.status === 'failed' ? reply.message : 'The answer could not be read.' };
    const result = readCasesRun(reply.data).results[0];
    if (result === undefined) return { result: null, problem: 'The answer could not be read.' };
    return { result, problem: result.error };
  } catch (error) {
    return { result: null, problem: errorMessage(error) };
  }
}

/**
 * What the trigger looks for that a case's message missed, in words (owner feedback 2026-11-04): its clauses, joined
 * "and"; null for a case that started, or a result that doesn't say.
 */
export function unmetParts(result: CaseResultV1): RulePart[] | null {
  const unmet = result.unmet ?? [];
  if (result.started || unmet.length === 0) return null;
  return unmet.flatMap((clause, at): RulePart[] => [
    ...(at === 0 ? [] : [{ text: ', and ', kind: 'plain' } as const]),
    ...describeCondition(clause, false),
  ]);
}

/**
 * Runs `kases` on `document` in one call — one events CLI for all of them, not one each — inline and kept nowhere:
 * each one's result, in order, or null where it could not run.
 */
export async function runCases(
  bridge: Bridge,
  document: JsonObject,
  kases: readonly DescribeCaseV1[],
): Promise<readonly (CaseResultV1 | null)[]> {
  if (kases.length === 0) return [];
  try {
    const reply = await bridge.cli({
      kind: 'eventsWorkflowCasesRun',
      ruleId: null,
      request: {
        document,
        caseIds: null,
        // What each says it should do, so the event service says whether it passes; one that says nothing only
        // reads the path.
        cases: kases.map((kase) => caseInput(kase, kase.expect ?? { kind: 'not-started' })),
        realJudges: false,
        keep: false,
      },
    });
    if (reply.status !== 'ok') return kases.map(() => null);
    const { results } = readCasesRun(reply.data);
    return kases.map((_, at) => results[at] ?? null);
  } catch {
    return kases.map(() => null);
  }
}

/**
 * What a kept case expects, from its run on the draft that carries the person's answer: that it doesn't start, or the
 * end it reached, passing the step the question was about when the path does. Null when it could not run.
 */
export function expectFrom(result: CaseResultV1, about: string | null): CaseExpectV1 | null {
  if (result.error !== null) return null;
  if (!result.started) return { kind: 'not-started' };
  const end = result.path.at(-1);
  if (end === undefined) return null;
  return {
    kind: 'ends-at',
    step: end,
    through: about !== null && about !== end && result.path.includes(about) ? [about] : [],
  };
}

/** A question whose case the person keeps, until the agent's next draft comes. */
export interface Keeping {
  readonly question: DescribeQuestionV2;
  readonly kase: DescribeCaseV1;
}

/** Runs each kept case on `draft` and keeps it: what became of them, in words, or null for none. */
export async function keepCases(
  bridge: Bridge,
  draft: JsonObject,
  keeping: readonly Keeping[],
  keep: (input: WorkflowCaseInputV1) => Promise<KeptCase>,
): Promise<string | null> {
  const count = { added: 0, held: 0, failed: 0 };
  for (const { question, kase } of keeping) {
    const { result } = await runCase(bridge, runnable(draft), kase);
    const expect = result === null ? null : expectFrom(result, question.step);
    const kept = expect === null ? 'failed' : await keep(caseInput(kase, expect)).catch((): KeptCase => 'failed');
    count[kept] += 1;
  }
  const words = [
    count.added === 0 ? null : CONVERSATION_COPY.keptCases(count.added),
    count.held === 0 ? null : CONVERSATION_COPY.heldCases(count.held),
    count.failed === 0 ? null : CONVERSATION_COPY.casesNotKept(count.failed),
  ].filter((said) => said !== null);
  return words.length === 0 ? null : words.join(' ');
}

/** The case the question showing plays out on the draft. */
export interface PlayedCase {
  readonly kase: DescribeCaseV1 | null;
  readonly busy: boolean;
  readonly result: CaseResultV1 | null;
  readonly problem: string | null;
  /** Its path, numbered from 1, for the draft's marks. */
  readonly path: readonly { readonly step: string; readonly n: number }[];
  /** Its path, drawn live on the draft. */
  readonly lit: Lit | null;
}

const NO_PATH: PlayedCase['path'] = [];

/** Plays out the case of `question` on `document`, again whenever either changes. */
export function usePlayedCase(question: DescribeQuestionV2 | null, document: JsonObject): PlayedCase {
  const bridge = useBridge();
  const kase = question?.case ?? null;
  const tried = useMemo(() => runnable(document), [document]);
  // What is played: this question's case on the draft as it stands; a new draft plays it again.
  const key = kase === null || question === null ? null : `${question.id}\u0000${canonical(tried)}`;
  const [played, setPlayed] = useState<{
    key: string;
    busy: boolean;
    result: CaseResultV1 | null;
    problem: string | null;
  } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key names the case and the draft it is played on.
  useEffect(() => {
    if (key === null || kase === null) {
      setPlayed(null);
      return;
    }
    let live = true;
    setPlayed({ key, busy: true, result: null, problem: null });
    void runCase(bridge, tried, kase).then((outcome) => {
      if (live) setPlayed({ key, busy: false, ...outcome });
    });
    return () => {
      live = false;
    };
  }, [bridge, key]);
  const current = played !== null && played.key === key ? played : null;
  const result = current?.result ?? null;
  const path = useMemo(
    () => (result === null || !result.started ? NO_PATH : result.path.map((step, index) => ({ step, n: index + 1 }))),
    [result],
  );
  const lit = useMemo(
    () =>
      result === null || !result.started
        ? null
        : { path: result.path, taken: Object.fromEntries(result.steps.map((step) => [step.stepId, step.outcome])) },
    [result],
  );
  return {
    kase,
    busy: current?.busy ?? kase !== null,
    result,
    problem: current?.problem ?? null,
    path,
    lit,
  };
}

/** The strip above the draft (board 3): "Playing out a case: <name>", and where it ends on the draft. */
export function PlayedCaseStrip({
  played,
  document,
  names,
}: {
  played: PlayedCase;
  document: JsonObject;
  names: AccountNames;
}) {
  if (played.kase === null) return null;
  const end = played.result?.started === true ? played.result.path.at(-1) : undefined;
  return (
    <div
      role="status"
      aria-label={CASE_COPY.strip}
      data-slot="played-case"
      className="flex shrink-0 flex-col gap-(--cue-space-1) rounded-control border border-accent bg-accent-soft px-(--cue-space-3) py-(--cue-space-2) text-fg"
    >
      <p className="font-medium">
        {`${CASE_COPY.playing} `}
        <OutsideText text={played.kase.name} />
      </p>
      <p className="text-(length:--cue-text-label)">
        {played.busy ? (
          CASE_COPY.playingNow
        ) : played.problem !== null ? (
          <>
            {`${CASE_COPY.couldNot} `}
            <OutsideText text={played.problem} />
          </>
        ) : played.result?.started === false ? (
          CASE_COPY.notStarted
        ) : end === undefined ? null : (
          <>
            {`${CASE_COPY.ends} `}
            <StepWords parts={stepSentence(document, end)} names={names} />.
          </>
        )}
      </p>
    </div>
  );
}

/**
 * The case's message under its question: what the model wrote as the message, outside text, quoted as a look-up's
 * result is — a rule at its start, no box round it.
 */
export function CaseMessage({ kase }: { kase: DescribeCaseV1 }) {
  const { message } = kase;
  const rows: [string, string][] = [
    [CASE_COPY.from, message.from],
    ...(message.where === null ? [] : [[CASE_COPY.where, message.where] as [string, string]]),
    ...(message.subject === null ? [] : [[CASE_COPY.subject, message.subject] as [string, string]]),
    ...(message.attachments.length === 0
      ? []
      : [[CASE_COPY.attachments, message.attachments.join(', ')] as [string, string]]),
  ];
  return (
    <section
      aria-label={CASE_COPY.message}
      data-slot="case-message"
      className="flex flex-col gap-(--cue-space-1) border-border border-s-2 ps-(--cue-space-3) text-(length:--cue-text-label)"
    >
      <p className="flex flex-wrap items-center gap-(--cue-space-2) font-medium text-fg">
        {`${CASE_COPY.playing} `}
        <OutsideText text={kase.name} />
        <FromOutsideMark />
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-(--cue-space-2) gap-y-(--cue-space-1)">
        {rows.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-fg-muted">{term}</dt>
            <dd className="min-w-0">
              <CaseField
                field={term === CASE_COPY.from ? 'from' : term === CASE_COPY.where ? 'where' : null}
                text={value}
                render={(text) => <SenderText text={text} />}
              />
            </dd>
          </div>
        ))}
      </dl>
      {/* The message's text stands on its own: plain, marked From outside once (`SenderWords`, screen text T5). */}
      <p className="text-fg">
        <SenderWords text={message.text} />
      </p>
    </section>
  );
}
