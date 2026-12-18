/**
 * Test cases as pure functions of the workflow (0.37 round 3 §2): the message a new case starts from, the steps a case
 * answers for, what a case should do and what its run came to, in words, and its path as the canvas lights it. Nothing here calls anything or renders anything.
 */
import { isObject, type JsonObject } from '../../../rule-editor/model.ts';
import { flowOfDocument, type Lit } from '../../../workflows/canvas.ts';
import type {
  CaseExpectV1,
  CaseMessageV1,
  CaseResultV1,
  WorkflowCaseInputV1,
} from '../../../workflows/conversation-types.ts';
import { type FlowStep, outcomesOf, stepOrder } from '../../../workflows/flow.ts';
import { TEST_COPY } from './copy.ts';

/** What the event service takes in a case (§2.1, §2.2): each bound, as its reader refuses past it. */
export const CASE_BOUNDS = {
  name: 80,
  from: 320,
  where: 200,
  subject: 998,
  text: 8000,
  attachments: 10,
  attachmentName: 255,
  perWorkflow: 200,
} as const;

/** The answer key of the judge before the steps (the `agentic` gate, §2.3). */
export const GATE_ANSWER = 'agentic';

/** The fields a case can set, as a message of each catalogue type's first example has them. */
type Starting = Omit<CaseMessageV1, 'type' | 'account'>;

/**
 * Each catalogue type's example 0 (`packages/events/src/catalogue/definitions`), as the fields a case sets: what a
 * case's event is built on when the case changes nothing (§2.3 step 1). A test pins these to the catalogue.
 */
export const CATALOGUE_STARTS: Readonly<Record<string, Starting>> = {
  'slack.message.posted': { from: '', where: null, subject: null, text: 'Hello', attachments: [] },
  'gmail.message.received': { from: '', where: null, subject: 'Subject', text: 'Snippet', attachments: [] },
  'gmail.message.sent': { from: '', where: null, subject: 'Subject', text: 'Snippet', attachments: [] },
};

const EMPTY_START: Starting = { from: '', where: null, subject: null, text: '', attachments: [] };

/** The trigger's channel, as its source names it: `gmail`, `slack`, or another; null when it names none. */
export function channelOf(document: JsonObject): string | null {
  const source = isObject(document.source) ? document.source : null;
  return typeof source?.channel === 'string' ? source.channel : null;
}

/** The trigger's event type, as its `event` names it. */
export function eventTypeOf(document: JsonObject): string {
  const event = isObject(document.event) ? document.event : null;
  return typeof event?.type === 'string' ? event.type : '';
}

/** The accounts the trigger watches, by id. */
export function accountsOf(document: JsonObject): string[] {
  const source = isObject(document.source) ? document.source : null;
  return Array.isArray(source?.accountIds)
    ? source.accountIds.filter((id): id is string => typeof id === 'string')
    : [];
}

/** The message a new case starts from (§2.5): the trigger's catalogue example, on its first account. */
export function startingMessage(document: JsonObject): CaseMessageV1 {
  const type = eventTypeOf(document);
  const start = CATALOGUE_STARTS[type] ?? EMPTY_START;
  return { type, ...start, attachments: [...start.attachments], account: null };
}

/** The steps of the workflow, in the order the text writes them. */
export function stepIdsInOrder(document: JsonObject): string[] {
  return [...stepOrder(flowOfDocument(document).flow)];
}

const STEPS = (document: JsonObject) =>
  (flowOfDocument(document).flow.steps ?? {}) as unknown as Readonly<Record<string, FlowStep>>;

/** The kinds a case answers for, because a test never looks outside (§2.3): every other kind runs, or says "would". */
const ANSWERED: ReadonlySet<string> = new Set([
  'judge',
  'route',
  'find-session',
  'wait',
  'start-session',
  'worktree',
  'deliver',
]);

/** A step a case answers for: the step (or the judge before the steps), and the outcomes it can answer with. */
export interface AnsweredStep {
  readonly stepId: string;
  readonly outcomes: readonly string[];
  /** A judge: answered by the case, never asked, in a test. */
  readonly judge: boolean;
}

/** The steps a case answers for, with more than one outcome to choose: the judge before the steps first. */
export function answeredSteps(document: JsonObject): AnsweredStep[] {
  const steps = STEPS(document);
  const gate = isObject(document.agentic) ? [{ stepId: GATE_ANSWER, outcomes: ['yes', 'no'], judge: true }] : [];
  return [
    ...gate,
    ...stepIdsInOrder(document).flatMap((stepId) => {
      const step = steps[stepId];
      if (step === undefined || !ANSWERED.has(step.kind)) return [];
      const outcomes = outcomesOf(step);
      return outcomes.length < 2 ? [] : [{ stepId, outcomes, judge: step.kind === 'judge' }];
    }),
  ];
}

/** Where a new case should end, until the person says: the first step in order that leads nowhere further. */
export function endStepOf(document: JsonObject): string | null {
  const steps = STEPS(document);
  const ids = stepIdsInOrder(document);
  const ends = ids.find((id) => {
    const step = steps[id];
    if (step === undefined) return false;
    if (step.kind === 'split') return (step.branches ?? []).length === 0;
    return Object.values((step.next ?? {}) as Record<string, string>).every((to) => to === 'end');
  });
  return ends ?? ids[0] ?? null;
}

/** A message's first line, as a case's row shows it: its text's, or its subject's, cut at 100 characters. */
export function firstLine(message: CaseMessageV1): string {
  const line =
    message.text
      .split('\n')
      .map((each) => each.trim())
      .find((each) => each !== '') ??
    message.subject ??
    '';
  if (line === '') return TEST_COPY.noText;
  const chars = [...line];
  return chars.length > 100 ? `${chars.slice(0, 99).join('')}…` : line;
}

/** A run's path, drawn live on the canvas: the steps it took and the outcome each answered. */
export function litOf(result: CaseResultV1 | null): Lit | null {
  if (result === null || !result.started || result.error !== null) return null;
  return { path: result.path, taken: Object.fromEntries(result.steps.map((step) => [step.stepId, step.outcome])) };
}

/** A run's path, numbered from 1, with each step's outcome: the canvas's marks. */
export function pathOf(
  result: CaseResultV1 | null,
): readonly { readonly step: string; readonly n: number; readonly outcome: string | null }[] {
  if (result === null || !result.started || result.error !== null) return [];
  const taken = new Map(result.steps.map((step) => [step.stepId, step.outcome]));
  return result.path.map((step, index) => ({ step, n: index + 1, outcome: taken.get(step) ?? null }));
}

/** A piece of a sentence about a case: the app's own words, or a step, said as its box says it. */
export type Said = { readonly text: string } | { readonly step: string };

const say = (text: string): Said => ({ text });

/** "End at X", or ", passing Y and Z" after it. */
function through(steps: readonly string[]): Said[] {
  return steps.flatMap((step, index) => [say(index === 0 ? ', passing ' : TEST_COPY.and), { step }]);
}

/** What a case should do, in words (§2.5): "Should end at: X", or "Should not start". */
export function expectSaid(expect: CaseExpectV1): Said[] {
  if (expect.kind === 'not-started') return [say(TEST_COPY.shouldNotStart)];
  return [say(`${TEST_COPY.shouldEndAt} `), { step: expect.step }, ...through(expect.through)];
}

/** Whether a run passed, failed, or could not run. */
export type Verdict = 'passes' | 'fails' | 'error';

export function verdictOf(result: CaseResultV1): Verdict {
  return result.error !== null ? 'error' : result.passed ? 'passes' : 'fails';
}

/**
 * What a case's run came to, in words (§2.3): "Expected to end at X; it ended at Y. It went another way at Z.", or what
 * it did when it passed, or why it could not run (the event service's words).
 */
export function resultSaid(expect: CaseExpectV1, result: CaseResultV1): Said[] {
  if (result.error !== null) return [say(result.error)];
  const end = result.path.at(-1);
  if (result.passed) {
    if (!result.started || end === undefined) return [say(TEST_COPY.notStarted)];
    return [say(`${TEST_COPY.endsAt} `), { step: end }, say('.')];
  }
  if (expect.kind === 'not-started')
    return end === undefined
      ? [say(TEST_COPY.expectedNotStartNoSteps)]
      : [say(`${TEST_COPY.expectedNotStart} `), { step: end }, say('.')];
  const expected: Said[] = [say(`${TEST_COPY.expectedEnd} `), { step: expect.step }, ...through(expect.through)];
  if (!result.started || end === undefined) return [...expected, say(`; ${TEST_COPY.didNotStart}`)];
  const ended: Said[] =
    end === expect.step
      ? [say(`; ${TEST_COPY.itEndedThere}`)]
      : [say(`; ${TEST_COPY.itEnded} `), { step: end }, say('.')];
  const wrong = result.wentWrongAt;
  const went: Said[] =
    wrong === null || wrong === 'trigger' ? [] : [say(` ${TEST_COPY.wentAnother} `), { step: wrong }, say('.')];
  return [...expected, ...ended, ...went];
}

/** A case's source, in words: "you wrote", "from the chat", "real message". */
export function sourceWords(input: WorkflowCaseInputV1): string {
  return TEST_COPY.source[input.source.kind];
}

/** A case from a real message, or one a model wrote: what its message says is someone else's words. */
export function fromOutside(input: WorkflowCaseInputV1): boolean {
  return input.source.kind !== 'written';
}
