import { isDangerous } from '@agentcomms/core';
import {
  catalogueEntry,
  compareUtf8,
  type FlowDocumentV1,
  type FlowStep,
  type JsonValue,
  matchesPattern,
  printRuleText,
  RESERVED_STEP_IDS,
  STEP_OUTCOMES,
  stepOrder,
} from '@agentcomms/events';
import type { AnalyseChoice, AnalyseProvider } from './analyse-model.ts';
import { MESSAGE_DECISION_OUTCOMES, type MessageDecisionOutcome } from './messages.ts';
import { hasSenderAddress, isKeptSenderDomain } from './sender-domain.ts';

/**
 * Analyse (0.33.0 design §3.3): suggestions for one rule, or a draft of it, each with what the part says now, what it
 * could say, why, and what that rests on. It reads the rule's own document and content-free counts of what the rule
 * did on this Mac in the last 30 days — never a subject, a body, a snippet or a full address — and it never applies
 * anything: the app puts a suggestion into the editor, and the person approves the new version as any other.
 *
 * This module is pure: the counts, the three suggestions made from them with no model, the parts a model may improve
 * and the strict reading of what a model answers. The model's fixed briefs are `analyse-prompts.ts`; its wire is
 * `analyse-model.ts`; the owner's reads and calls are `runtime/rule-analyse.ts`.
 *
 * A workflow with a `flow` (the owner's word of 2026-11-09, design 2026-10-29-describe-test-bench §4.4) is read inside
 * too: each judge, route and condition step, after every part at the top, in the order the text prints the steps. Their
 * counts are each step's closed outcomes in the runs of the last 30 days, and a judge step's number — the one field of
 * a step's output read, and only as a number. A suggestion about a step names it in `step`; one about the top has none.
 */

/** How far back Analyse counts: 30 days. */
export const ANALYSE_WINDOW_DAYS = 30;
export const ANALYSE_WINDOW_MS: number = ANALYSE_WINDOW_DAYS * 86_400_000;

/** The parts of a rule a suggestion can be about. */
export const RULE_ANALYSE_PARTS: readonly [
  'judge.question',
  'judge.inputs',
  'judge.threshold',
  'condition',
  'session.context',
  'linear.title',
  'general',
] = Object.freeze([
  'judge.question',
  'judge.inputs',
  'judge.threshold',
  'condition',
  'session.context',
  'linear.title',
  'general',
] as const);
export type RuleAnalysePart = (typeof RULE_ANALYSE_PARTS)[number];

/** The parts a model improves, each through its own fixed brief. */
export const MODEL_PARTS: readonly ['judge.question', 'session.context', 'linear.title'] = Object.freeze([
  'judge.question',
  'session.context',
  'linear.title',
] as const);
export type ModelPart = (typeof MODEL_PARTS)[number];

/**
 * One suggestion. `before` and `after` are what the part says now and could say: for the judge's question, a
 * session's context text and a Linear title, the text itself; for the condition and the judge's bar, the rule text of
 * that part (GRAMMAR.md), as the text editor shows it. A `general` note has neither. `evidence` is what it rests on:
 * counts, and `by` — `counts`, or `model` with the provider and model that wrote it.
 */
export interface RuleSuggestionV1 {
  readonly part: RuleAnalysePart;
  /** The flow step the part is in: absent for a part at the top of the workflow, as every suggestion before 0.37. */
  readonly step?: string;
  readonly before: string | null;
  readonly after: string | null;
  readonly why: string;
  readonly evidence: Readonly<Record<string, JsonValue>>;
}

/** One judged decision, as the owner reads it from the decision's metadata: its number, its answer and its domain. */
export interface JudgedFact {
  readonly value: number;
  readonly yes: boolean;
  readonly held: boolean;
  /** The sending domain the decision kept, or null when it kept none. */
  readonly senderDomain: string | null;
}

/** One queue item the rule made, with the judge's number for it when the decision still keeps one. */
export interface QueueFact {
  readonly state: 'open' | 'done' | 'dismissed';
  readonly score: number | null;
}

/** The kinds of step Analyse reads: those that decide, by their condition, their judge or their choice. */
export const ANALYSE_STEP_KINDS: readonly ['judge', 'route', 'condition'] = Object.freeze([
  'judge',
  'route',
  'condition',
] as const);
export type AnalyseStepKind = (typeof ANALYSE_STEP_KINDS)[number];

/** A step Analyse reads: its id, its kind and its fields, in the order the text prints the flow. */
export interface AnalysedStep {
  readonly id: string;
  readonly kind: AnalyseStepKind;
  readonly fields: Readonly<Record<string, unknown>>;
}

/** One run's settled step: its closed outcome, and for a judge step its number when the step kept one. */
export interface StepRunFact {
  readonly step: string;
  readonly outcome: string;
  readonly score: number | null;
}

/** A queue item one of the workflow's runs made, with a judge step's number in that run. */
export interface StepQueueFact {
  readonly step: string;
  readonly state: 'open' | 'done' | 'dismissed';
  readonly score: number | null;
}

/** Everything Analyse reads of the rule's last 30 days: counts and numbers, and no message content. */
export interface RuleAnalyseFacts {
  readonly since: number;
  readonly decisions: number;
  readonly outcomes: Readonly<Record<MessageDecisionOutcome, number>>;
  readonly judged: readonly JudgedFact[];
  readonly queue: readonly QueueFact[];
  /**
   * A workflow with a flow: the steps read, and what its runs' steps came to. Absent for a straight workflow, whose
   * counts are then exactly what they were before steps were read.
   */
  readonly steps?: {
    readonly read: readonly AnalysedStep[];
    readonly runs: readonly StepRunFact[];
    readonly queue: readonly StepQueueFact[];
  };
}

/** The judge's answers, and their spread in ten bands of 0.1 (the last includes 1). */
export interface RuleAnalyseJudgeCountsV1 {
  readonly answered: number;
  readonly yes: number;
  readonly no: number;
  readonly held: number;
  readonly spread: readonly number[];
  readonly lowest: number | null;
  readonly highest: number | null;
}

/** Per sending domain: how often the judge was asked, and what it said. */
export interface RuleAnalyseDomainCountV1 {
  readonly domain: string;
  readonly judged: number;
  readonly yes: number;
  readonly no: number;
}

export interface RuleAnalyseQueueCountsV1 {
  readonly open: number;
  readonly done: number;
  readonly dismissed: number;
  /** The lowest judge's number of an item the person kept (done), and the highest of one they dismissed. */
  readonly lowestDone: number | null;
  readonly highestDismissed: number | null;
}

/**
 * How one step answered in the runs of the last 30 days: each of its kind's closed outcomes, counted, and for a judge
 * step the lowest and highest number it gave. A route's choice is only counted: which project it chose is not read.
 */
export interface RuleAnalyseStepCountV1 {
  readonly step: string;
  readonly kind: AnalyseStepKind;
  readonly runs: number;
  readonly outcomes: Readonly<Record<string, number>>;
  readonly lowest: number | null;
  readonly highest: number | null;
}

/** What Analyse counted, as the result gives it. Domains are sender-chosen: the result wraps each in the envelope. */
export interface RuleAnalyseCountsV1 {
  readonly windowDays: typeof ANALYSE_WINDOW_DAYS;
  readonly since: number;
  readonly decisions: number;
  readonly outcomes: Readonly<Record<MessageDecisionOutcome, number>>;
  readonly judge: RuleAnalyseJudgeCountsV1 | null;
  /** The judged decisions that kept their sender's domain; the domains, most judged first, at most this many. */
  readonly domainsKnown: number;
  readonly domains: readonly RuleAnalyseDomainCountV1[];
  readonly queue: RuleAnalyseQueueCountsV1;
  /** A workflow with a flow: each step read, in the order the text prints them. Absent for a straight workflow. */
  readonly steps?: readonly RuleAnalyseStepCountV1[];
}

/** At most this many domains are listed, and at most this many excluded by one suggestion. */
export const ANALYSE_LISTED_DOMAINS = 10;
export const ANALYSE_EXCLUDED_DOMAINS = 5;
/** A domain is left out only when the judge said no to it this many times or more, and never yes. */
export const ANALYSE_EXCLUSION_MINIMUM = 3;

function finite(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function band(value: number): number {
  return Math.min(9, Math.max(0, Math.floor(value * 10)));
}

function domainCounts(judged: readonly JudgedFact[]): RuleAnalyseDomainCountV1[] {
  const by = new Map<string, { judged: number; yes: number; no: number }>();
  for (const fact of judged) {
    if (fact.senderDomain === null || !isKeptSenderDomain(fact.senderDomain)) continue;
    const entry = by.get(fact.senderDomain) ?? { judged: 0, yes: 0, no: 0 };
    entry.judged += 1;
    if (fact.yes) entry.yes += 1;
    else entry.no += 1;
    by.set(fact.senderDomain, entry);
  }
  return [...by.entries()]
    .map(([domain, entry]) => ({ domain, ...entry }))
    .sort((left, right) => right.judged - left.judged || (left.domain < right.domain ? -1 : 1));
}

/** The counts the result carries. `wrapDomain` puts each sender-chosen domain in the untrusted-content envelope. */
export function summariseAnalyseFacts(
  facts: RuleAnalyseFacts,
  wrapDomain: (domain: string) => string,
): RuleAnalyseCountsV1 {
  const values = facts.judged.map((fact) => fact.value);
  const spread = new Array<number>(10).fill(0);
  for (const value of values) spread[band(value)] = (spread[band(value)] ?? 0) + 1;
  const done = facts.queue.filter((item) => item.state === 'done');
  const dismissed = facts.queue.filter((item) => item.state === 'dismissed');
  const doneScores = done.flatMap((item) => (item.score === null ? [] : [item.score]));
  const dismissedScores = dismissed.flatMap((item) => (item.score === null ? [] : [item.score]));
  const domains = domainCounts(facts.judged);
  return {
    windowDays: ANALYSE_WINDOW_DAYS,
    since: facts.since,
    decisions: facts.decisions,
    outcomes: Object.fromEntries(
      MESSAGE_DECISION_OUTCOMES.map((outcome) => [outcome, facts.outcomes[outcome] ?? 0]),
    ) as Record<MessageDecisionOutcome, number>,
    judge:
      facts.judged.length === 0
        ? null
        : {
            answered: facts.judged.length,
            yes: facts.judged.filter((fact) => fact.yes).length,
            no: facts.judged.filter((fact) => !fact.yes).length,
            held: facts.judged.filter((fact) => fact.held).length,
            spread,
            lowest: finite(Math.min(...values)),
            highest: finite(Math.max(...values)),
          },
    domainsKnown: facts.judged.filter((fact) => fact.senderDomain !== null && isKeptSenderDomain(fact.senderDomain))
      .length,
    domains: domains.slice(0, ANALYSE_LISTED_DOMAINS).map((entry) => ({ ...entry, domain: wrapDomain(entry.domain) })),
    queue: {
      open: facts.queue.filter((item) => item.state === 'open').length,
      done: done.length,
      dismissed: dismissed.length,
      lowestDone: doneScores.length === 0 ? null : finite(Math.min(...doneScores)),
      highestDismissed: dismissedScores.length === 0 ? null : finite(Math.max(...dismissedScores)),
    },
    ...(facts.steps === undefined ? {} : { steps: stepCounts(facts.steps.read, facts.steps.runs) }),
  };
}

/** Each step read, its closed outcomes counted in its runs, and a judge step's numbers' range. */
function stepCounts(read: readonly AnalysedStep[], runs: readonly StepRunFact[]): RuleAnalyseStepCountV1[] {
  return read.map(({ id, kind }) => {
    const mine = runs.filter((run) => run.step === id);
    const scores = kind === 'judge' ? mine.flatMap((run) => (run.score === null ? [] : [run.score])) : [];
    return {
      step: id,
      kind,
      runs: mine.length,
      outcomes: Object.fromEntries(
        STEP_OUTCOMES[kind].map((outcome) => [outcome, mine.filter((run) => run.outcome === outcome).length]),
      ),
      lowest: scores.length === 0 ? null : finite(Math.min(...scores)),
      highest: scores.length === 0 ? null : finite(Math.max(...scores)),
    };
  });
}

/**
 * The counts a model is given: the same numbers, without the domains. A domain is the sender's choice, not the rule's
 * text, so no domain is ever sent: the model sees how many judged decisions kept one, and nothing of which. No step's
 * id is sent either: a part inside the flow is given its own step's counts as `step`, by its kind alone.
 */
export function modelCounts(counts: RuleAnalyseCountsV1, step?: string): Readonly<Record<string, JsonValue>> {
  const { domains: _domains, steps, ...rest } = counts;
  const own = step === undefined ? undefined : steps?.find((entry) => entry.step === step);
  if (own === undefined) return rest as unknown as Readonly<Record<string, JsonValue>>;
  const { step: _id, ...numbers } = own;
  return { ...rest, step: numbers } as unknown as Readonly<Record<string, JsonValue>>;
}

const STEP_ID = /^[a-z][a-z0-9-]{0,31}$/u;

/**
 * The steps of the workflow's flow Analyse reads — judge, route and condition steps with an id a step may have — in
 * the order the text prints them (`stepOrder`: depth first from the start, each kind's arrows in order, a step that
 * several reach once all before it are, and any the start cannot reach last, by id). A flow the graph cannot read is
 * taken by id. None for a straight workflow.
 */
export function analysedSteps(doc: Doc): readonly AnalysedStep[] {
  const flow = record(doc.flow);
  const steps = flow === null ? null : record(flow.steps);
  if (flow === null || steps === null) return [];
  const ids = Object.keys(steps).filter(
    (id) => STEP_ID.test(id) && !(RESERVED_STEP_IDS as readonly string[]).includes(id),
  );
  let order: readonly string[];
  try {
    order = stepOrder({ ...flow, steps: graphView(steps, ids) } as unknown as FlowDocumentV1);
  } catch {
    order = [...ids].sort(compareUtf8);
  }
  return order.flatMap((id) => {
    const fields = record(steps[id]);
    if (fields === null || !ids.includes(id)) return [];
    const kind = fields.kind;
    return (ANALYSE_STEP_KINDS as readonly unknown[]).includes(kind)
      ? [{ id, kind: kind as AnalyseStepKind, fields }]
      : [];
  });
}

/** The steps as the graph reads them, whatever shape a draft is in: their kinds, and their arrows that are words. */
function graphView(steps: Doc, ids: readonly string[]): Record<string, FlowStep> {
  const view: Record<string, FlowStep> = {};
  for (const id of ids) {
    const step = record(steps[id]) ?? {};
    const next: Record<string, string> = {};
    const arrows = record(step.next);
    if (arrows !== null)
      for (const [outcome, target] of Object.entries(arrows)) if (typeof target === 'string') next[outcome] = target;
    const branches = Array.isArray(step.branches)
      ? step.branches.filter((branch): branch is string => typeof branch === 'string')
      : [];
    Object.defineProperty(view, id, {
      value: {
        kind: typeof step.kind === 'string' ? step.kind : 'notify',
        next,
        branches,
        for: record(step.for) ?? {},
        ...(step.only === 'idle' ? { only: 'idle' } : {}),
      } as unknown as FlowStep,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return view;
}

type Doc = Readonly<Record<string, unknown>>;

function record(value: unknown): Doc | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Doc) : null;
}

/** The lines of one left-margin section of the rule text: `match …` and the lines under it. */
function section(text: string, keyword: string): string | null {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => line === keyword || line.startsWith(`${keyword} `));
  if (start === -1) return null;
  const taken = [lines[start] as string];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith(' ')) break;
    taken.push(line);
  }
  return taken.join('\n');
}

/** The `yes at …` line of the rule text's `ask` section, without its indent. */
function yesLine(text: string): string | null {
  const ask = section(text, 'ask');
  const line = ask?.split('\n').find((candidate) => candidate.startsWith('  yes at '));
  return line === undefined ? null : line.trim();
}

/** Whether the rule's event has a From address a condition can test by its domain. */
function ruleHasSenderAddress(doc: Doc): boolean {
  const event = record(doc.event);
  return (
    event !== null &&
    typeof event.type === 'string' &&
    typeof event.version === 'number' &&
    hasSenderAddress(event.type, event.version)
  );
}

function excluding(condition: unknown, domains: readonly string[]): JsonValue {
  const nots = domains.map((domain) => ({
    not: { path: '/from/address', op: 'domainIs', value: domain, includeSubdomains: false },
  }));
  const current = record(condition);
  if (current !== null && Array.isArray(current.all))
    return { ...current, all: [...current.all, ...nots] } as JsonValue;
  return { all: [condition as JsonValue, ...nots] };
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** A sender domain the judge always said no to, three times or more → leave it out before the judge is asked. */
function exclusionSuggestion(
  doc: Doc,
  facts: RuleAnalyseFacts,
  wrapDomain: (domain: string) => string,
): RuleSuggestionV1 | null {
  if (doc.condition === undefined || record(doc.agentic) === null || !ruleHasSenderAddress(doc)) return null;
  const refused = domainCounts(facts.judged)
    .filter((entry) => entry.yes === 0 && entry.no >= ANALYSE_EXCLUSION_MINIMUM)
    .sort((left, right) => right.no - left.no || (left.domain < right.domain ? -1 : 1))
    .slice(0, ANALYSE_EXCLUDED_DOMAINS);
  if (refused.length === 0) return null;
  const before = section(printRuleText(doc), 'match');
  const after = section(
    printRuleText({
      ...doc,
      condition: excluding(
        doc.condition,
        refused.map((entry) => entry.domain),
      ),
    }),
    'match',
  );
  if (before === null || after === null) return null;
  // The whole result travels in one 64 KiB control frame: a condition too long to show twice is not rewritten here.
  if (before.length + after.length > ANALYSE_MAX_CONDITION_TEXT) return null;
  const calls = refused.reduce((sum, entry) => sum + entry.no, 0);
  return {
    part: 'condition',
    before,
    after,
    why: `The judge said no to all ${plural(calls, 'message', 'messages')} from ${
      refused.length === 1 ? 'this sending domain' : `these ${refused.length} sending domains`
    } in the last ${ANALYSE_WINDOW_DAYS} days, and yes to none. Leaving ${
      refused.length === 1 ? 'it' : 'them'
    } out before the judge is asked saves about ${plural(calls, 'judge call', 'judge calls')} a month.`,
    evidence: {
      by: 'counts',
      windowDays: ANALYSE_WINDOW_DAYS,
      judgedNo: calls,
      domains: refused.map((entry) => ({ domain: wrapDomain(entry.domain), judgedNo: entry.no, judgedYes: 0 })),
    },
  };
}

/** The bar between the highest dismissed and the lowest kept number, as short as it can be written and still between. */
function barBetween(highestDismissed: number, lowestKept: number): number {
  const middle = (highestDismissed + lowestKept) / 2;
  for (const digits of [2, 3, 4]) {
    const rounded = Number(middle.toFixed(digits));
    if (rounded > highestDismissed && rounded <= lowestKept) return rounded;
  }
  return middle;
}

/** Kept against dismissed numbers → a judge bar between them, only when they separate. */
function barSuggestion(doc: Doc, facts: RuleAnalyseFacts): RuleSuggestionV1 | null {
  const agentic = record(doc.agentic);
  if (agentic === null) return null;
  return barBetweenScores(agentic, facts.queue, (ask) => yesLine(printRuleText({ ...doc, agentic: ask })));
}

/**
 * A judge's bar between the numbers of the items the person kept and those they dismissed, when they separate and the
 * bar is not already between them. `yesLineOf` prints the judge's `yes at …` line, as the text editor shows it.
 */
function barBetweenScores(
  agentic: Doc,
  queue: readonly Pick<QueueFact, 'state' | 'score'>[],
  yesLineOf: (ask: Doc) => string | null,
): RuleSuggestionV1 | null {
  if (typeof agentic.threshold !== 'number') return null;
  const kept = queue.flatMap((item) => (item.state === 'done' && item.score !== null ? [item.score] : []));
  const dismissed = queue.flatMap((item) => (item.state === 'dismissed' && item.score !== null ? [item.score] : []));
  if (kept.length === 0 || dismissed.length === 0) return null;
  const lowestKept = Math.min(...kept);
  const highestDismissed = Math.max(...dismissed);
  if (!(highestDismissed < lowestKept)) return null;
  const threshold = agentic.threshold;
  // A bar already between them keeps every kept item and drops every dismissed one: there is nothing to suggest.
  if (threshold > highestDismissed && threshold <= lowestKept) return null;
  const bar = barBetween(highestDismissed, lowestKept);
  if (bar < 0 || bar > 1) return null;
  const before = yesLineOf(agentic);
  const after = yesLineOf({ ...agentic, threshold: bar });
  if (before === null || after === null) return null;
  return {
    part: 'judge.threshold',
    before,
    after,
    why: `${kept.length === 1 ? 'The one message you kept' : `Every one of the ${kept.length} messages you kept`} scored ${finite(
      lowestKept,
    )} or more, and ${dismissed.length === 1 ? 'the one' : `the ${dismissed.length}`} you dismissed scored ${finite(
      highestDismissed,
    )} at most. A bar of ${bar}, between them, keeps the first and leaves out the second.`,
    evidence: {
      by: 'counts',
      windowDays: ANALYSE_WINDOW_DAYS,
      kept: kept.length,
      dismissed: dismissed.length,
      lowestKept: finite(lowestKept),
      highestDismissed: finite(highestDismissed),
      threshold,
    },
  };
}

/** No match in 30 days → say so. */
function quietSuggestion(facts: RuleAnalyseFacts, hasHistory: boolean): RuleSuggestionV1 | null {
  const passed = (facts.outcomes.matched ?? 0) + (facts.outcomes.hold ?? 0);
  if (passed > 0) return null;
  const evidence = { by: 'counts', windowDays: ANALYSE_WINDOW_DAYS, decisions: facts.decisions, matched: 0 } as const;
  if (!hasHistory)
    return {
      part: 'general',
      before: null,
      after: null,
      why: 'This workflow has no history on this Mac yet, so there is nothing to count: the suggestions come from its text alone.',
      evidence,
    };
  if (facts.decisions === 0)
    return {
      part: 'general',
      before: null,
      after: null,
      why: `No message reached this workflow in the last ${ANALYSE_WINDOW_DAYS} days. Check that it watches the account and the messages you mean.`,
      evidence,
    };
  return {
    part: 'general',
    before: null,
    after: null,
    why: `Nothing passed this workflow in the last ${ANALYSE_WINDOW_DAYS} days: ${plural(
      facts.decisions,
      'message',
      'messages',
    )} reached it and none matched${facts.judged.length > 0 ? ', or the judge said no' : ''}. Its condition may be narrower than you mean.`,
    evidence,
  };
}

/** A step that gave the same answer this many times or more, and no other, is said to. */
export const ANALYSE_STEP_SAME_MINIMUM = 5;

/** What a step's one answer means, in words: a judge's and a condition's yes or no, a route's choice. */
const STEP_ANSWER: Readonly<Record<AnalyseStepKind, Readonly<Record<string, string>>>> = {
  judge: { yes: 'yes', no: 'no', unsure: 'unsure' },
  condition: { yes: 'yes', no: 'no' },
  route: { chosen: 'chose a project', none: 'chose no project', unsure: 'could not choose' },
};

/** A step that answered the same way every time it ran, five times or more → say so, with its counts. */
function sameAnswerSuggestion(step: AnalysedStep, runs: readonly StepRunFact[]): RuleSuggestionV1 | null {
  const mine = runs.filter((run) => run.step === step.id);
  const [first] = mine;
  if (first === undefined || mine.length < ANALYSE_STEP_SAME_MINIMUM) return null;
  if (mine.some((run) => run.outcome !== first.outcome)) return null;
  const words = STEP_ANSWER[step.kind][first.outcome];
  if (words === undefined) return null;
  const times = `every one of the ${mine.length} runs that reached it in the last ${ANALYSE_WINDOW_DAYS} days`;
  const why =
    step.kind === 'route'
      ? `This step ${words} on ${times}. If that is not what you mean, look at the projects it chooses between and their hints.`
      : step.kind === 'judge'
        ? `This judge answered ${words} on ${times}. If that is not what you expect, its question or its bar may be off; if it is, the step may not be needed.`
        : `This condition said ${words} on ${times}, so it has not yet decided anything. If that is not what you expect, it may be narrower or wider than you mean.`;
  return {
    part: 'general',
    step: step.id,
    before: null,
    after: null,
    why,
    evidence: { by: 'counts', windowDays: ANALYSE_WINDOW_DAYS, runs: mine.length, outcome: first.outcome },
  };
}

/** A judge step's yes line, as the text editor would show its `ask`: the workflow printed with that judge at the top. */
function stepYesLine(doc: Doc, ask: Doc): string | null {
  const { flow: _flow, ...straight } = doc;
  try {
    return yesLine(printRuleText({ ...straight, agentic: ask }));
  } catch {
    return null;
  }
}

/** The suggestions made from a flow's step counts alone, step by step in the printed order: a judge's bar, a note. */
function stepSuggestions(doc: Doc, facts: RuleAnalyseFacts): RuleSuggestionV1[] {
  const steps = facts.steps;
  if (steps === undefined) return [];
  return steps.read.flatMap((step) => {
    const ask = step.kind === 'judge' ? record(step.fields.ask) : null;
    const bar =
      ask === null
        ? null
        : barBetweenScores(
            ask,
            steps.queue.filter((item) => item.step === step.id),
            (changed) => stepYesLine(doc, changed),
          );
    const same = sameAnswerSuggestion(step, steps.runs);
    return [
      ...(bar === null
        ? []
        : [
            {
              part: bar.part,
              step: step.id,
              before: bar.before,
              after: bar.after,
              why: bar.why,
              evidence: bar.evidence,
            },
          ]),
      ...(same === null ? [] : [same]),
    ];
  });
}

/**
 * The suggestions made from the counts alone, with no model, in this order: condition, bar, a note; then, for a flow,
 * each step's, in the printed order.
 */
export function deterministicSuggestions(
  doc: Doc,
  facts: RuleAnalyseFacts,
  input: { readonly hasHistory: boolean; readonly wrapDomain: (domain: string) => string },
): readonly RuleSuggestionV1[] {
  return [
    exclusionSuggestion(doc, facts, input.wrapDomain),
    barSuggestion(doc, facts),
    quietSuggestion(facts, input.hasHistory),
    ...stepSuggestions(doc, facts),
  ].filter((suggestion): suggestion is RuleSuggestionV1 => suggestion !== null);
}

/** One part a model is asked to improve: where it is, what it says now, and the rule's own words around it. */
export interface ModelPartRequest {
  readonly part: ModelPart;
  readonly current: string;
  /**
   * Where in the rule the part is, for the app: the target and the context part, when it is a target's; the step, when
   * it is inside the flow.
   */
  readonly at: Readonly<Record<string, JsonValue>>;
  /** The `{{slot}}` names a Linear title may use: the rule's mapped fields. */
  readonly slots: readonly string[];
  /** The flow step the part is in, and that step's judge, whose settings the model is given; absent at the top. */
  readonly step?: string;
  readonly judge?: Readonly<Record<string, unknown>>;
}

/** At most this many model calls one Analyse makes, the top's parts and the steps' together. */
export const ANALYSE_MAX_MODEL_PARTS = 6;
/** The longest part a model is asked to improve, and the longest condition shown before and after. */
export const ANALYSE_MAX_PART_TEXT = 2_000;
export const ANALYSE_MAX_CONDITION_TEXT = 12_000;

/** The output paths a mapping copies a field to, dotted: the names the rule's mapped fields have. */
export function mappedFieldNames(mapping: unknown): readonly string[] {
  const found: string[] = [];
  const visit = (node: unknown, path: readonly string[]) => {
    const object = record(node);
    if (object === null) return;
    if (typeof object.$path === 'string') {
      if (path.length > 0) found.push(path.join('.'));
      return;
    }
    for (const [key, value] of Object.entries(object)) visit(value, [...path, key]);
  };
  visit(mapping, []);
  return found.filter((name) => /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/u.test(name)).slice(0, 40);
}

/** A target's text, when it is plain text: a string, or `{ text }`. A generator or anything else is not a model's. */
function plainText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  const object = record(value);
  return object !== null && typeof object.text === 'string' && Object.keys(object).length === 1 ? object.text : null;
}

/** The parts of this rule a model may improve: the judge's question, each session's text context, each Linear title. */
export function modelPartsOf(doc: Doc): readonly ModelPartRequest[] {
  return modelPartsPlan(doc).parts;
}

/**
 * The parts a model is asked to improve, and how many were left out for the cap. The top's come first — the judge's
 * question, each session's text context, each Linear title — then each judge step's question, in the printed order. A
 * route's judge is asked a question of its own about each project when it runs, so its written question is not one. A
 * part longer than a model may write back is never one; past `ANALYSE_MAX_MODEL_PARTS`, the rest are left out, counted.
 */
export function modelPartsPlan(doc: Doc): { readonly parts: readonly ModelPartRequest[]; readonly leftOut: number } {
  const parts: ModelPartRequest[] = [];
  const slots = mappedFieldNames(doc.mapping);
  const agentic = record(doc.agentic);
  if (agentic !== null && typeof agentic.question === 'string' && agentic.question.trim() !== '')
    parts.push({ part: 'judge.question', current: agentic.question, at: {}, slots });
  for (const target of Array.isArray(doc.targets) ? doc.targets : []) {
    const entry = record(target);
    if (entry === null || typeof entry.targetId !== 'string') continue;
    if (entry.kind === 'session' && Array.isArray(entry.context))
      entry.context.forEach((part, index) => {
        const object = record(part);
        if (object !== null && typeof object.text === 'string' && object.text.trim() !== '')
          parts.push({
            part: 'session.context',
            current: object.text,
            at: { targetId: entry.targetId as string, contextIndex: index },
            slots,
          });
      });
    if (entry.kind === 'linear') {
      const title = plainText(entry.title);
      if (title !== null && title.trim() !== '')
        parts.push({ part: 'linear.title', current: title, at: { targetId: entry.targetId }, slots });
    }
  }
  for (const step of analysedSteps(doc)) {
    const ask = step.kind === 'judge' ? record(step.fields.ask) : null;
    if (ask !== null && typeof ask.question === 'string' && ask.question.trim() !== '')
      parts.push({
        part: 'judge.question',
        current: ask.question,
        at: { step: step.id },
        slots,
        step: step.id,
        judge: ask,
      });
  }
  // A part longer than a model may write back is left as it is: its answer could not replace it within the limit.
  const fitting = parts.filter((part) => part.current.length <= ANALYSE_MAX_PART_TEXT);
  return {
    parts: fitting.slice(0, ANALYSE_MAX_MODEL_PARTS),
    leftOut: Math.max(0, fitting.length - ANALYSE_MAX_MODEL_PARTS),
  };
}

/** The longest `after` a model may give for each part, and the longest `why`. */
export const MODEL_AFTER_LIMITS: Readonly<Record<ModelPart, number>> = Object.freeze({
  'judge.question': 300,
  'session.context': 2000,
  'linear.title': 200,
});
export const MODEL_WHY_LIMIT = 400;

/** Why a model's answer was refused: closed words, never any of its text. */
export type ModelAnswerRefusal =
  | 'MODEL_OUTPUT_NOT_JSON'
  | 'MODEL_OUTPUT_SHAPE'
  | 'MODEL_OUTPUT_TOO_LONG'
  | 'MODEL_OUTPUT_CHARACTERS'
  | 'MODEL_OUTPUT_SLOTS';

const SLOT = /\{\{([^{}]*)\}\}/gu;

function textProblem(value: string, multiline: boolean): ModelAnswerRefusal | null {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (isDangerous(code)) return 'MODEL_OUTPUT_CHARACTERS';
    if (!multiline && (code === 0x0a || code === 0x09)) return 'MODEL_OUTPUT_CHARACTERS';
  }
  // A model may not write text that looks like the envelope sender material arrives in.
  if (/<\/?untrusted-content/iu.test(value)) return 'MODEL_OUTPUT_CHARACTERS';
  return null;
}

/**
 * A model's answer, read strictly: exactly one JSON object `{ "after": string, "why": string }`, each within its
 * limit, with no control, invisible or bidi character and no envelope tag; a Linear title's `{{slots}}` only the
 * rule's mapped fields. Anything else is refused with its closed reason. An answer that changes nothing is `null`.
 * What passes is rule-author text from then on: the person reads it in the editor and approves it with the rule.
 */
export function readModelAnswer(
  request: ModelPartRequest,
  text: string,
): { readonly after: string; readonly why: string } | { readonly refused: ModelAnswerRefusal } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.trim());
  } catch {
    return { refused: 'MODEL_OUTPUT_NOT_JSON' };
  }
  const object = record(parsed);
  if (
    object === null ||
    Object.keys(object).length !== 2 ||
    typeof object.after !== 'string' ||
    typeof object.why !== 'string'
  )
    return { refused: 'MODEL_OUTPUT_SHAPE' };
  const after = object.after.trim();
  const why = object.why.trim();
  if (after === '' || why === '') return { refused: 'MODEL_OUTPUT_SHAPE' };
  if (after.length > MODEL_AFTER_LIMITS[request.part] || why.length > MODEL_WHY_LIMIT)
    return { refused: 'MODEL_OUTPUT_TOO_LONG' };
  const problem = textProblem(after, request.part === 'session.context') ?? textProblem(why, false);
  if (problem !== null) return { refused: problem };
  if (request.part === 'linear.title') {
    const withoutSlots = after.replaceAll(SLOT, '');
    if (withoutSlots.includes('{{') || withoutSlots.includes('}}')) return { refused: 'MODEL_OUTPUT_SLOTS' };
    for (const [, name] of after.matchAll(SLOT))
      if (!request.slots.some((slot) => name === slot || name?.startsWith(`${slot}.`)))
        return { refused: 'MODEL_OUTPUT_SLOTS' };
  }
  if (after === request.current.trim()) return null;
  return { after, why };
}

/** The typed placeholders an address and a domain in a condition are sent as. */
export const ANALYSE_ADDRESS_PLACEHOLDER = '<address>';
export const ANALYSE_DOMAIN_PLACEHOLDER = '<domain>';

const DOMAIN_LIKE =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,63}$/u;

/** A condition's literal as it is sent: an address, a value of an address field, or a domain, as its placeholder. */
function redactedLiteral(value: unknown, addressField: boolean): unknown {
  if (typeof value !== 'string') return value;
  if (addressField || value.includes('@')) return ANALYSE_ADDRESS_PLACEHOLDER;
  if (DOMAIN_LIKE.test(value)) return ANALYSE_DOMAIN_PLACEHOLDER;
  return value;
}

/**
 * The rule's condition with every address and domain it names replaced by `<address>` or `<domain>` (security review
 * of 0.33.0, finding 7): a `domainIs` value; any value on one of the event's address fields (`from.address`, `to`,
 * `cc`…); and any other literal holding an `@` or shaped like a domain. Everything else — the fields, the operators,
 * the words the person wrote — stays as it is. What the person sees, and what they approve, is never changed.
 */
export function redactConditionLiterals(doc: Doc): unknown {
  const event = record(doc.event);
  const definition =
    event !== null && typeof event.type === 'string' && typeof event.version === 'number'
      ? catalogueEntry(event.type, event.version)
      : null;
  const addressPatterns = definition?.ok === true ? definition.value.addresses : [];
  const isAddressField = (path: unknown) => {
    if (typeof path !== 'string') return false;
    return addressPatterns.some((pattern) => {
      try {
        return matchesPattern(pattern, path);
      } catch {
        return false;
      }
    });
  };
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    const object = record(node);
    if (object === null) return node;
    if (Array.isArray(object.all)) return { ...object, all: object.all.map(visit) };
    if (Array.isArray(object.any)) return { ...object, any: object.any.map(visit) };
    if (object.not !== undefined) return { ...object, not: visit(object.not) };
    if (object.op === 'domainIs') return { ...object, value: ANALYSE_DOMAIN_PLACEHOLDER };
    const addressField = isAddressField(object.path);
    return {
      ...object,
      ...(object.value === undefined ? {} : { value: redactedLiteral(object.value, addressField) }),
      ...(Array.isArray(object.values)
        ? { values: object.values.map((value) => redactedLiteral(value, addressField)) }
        : {}),
    };
  };
  return visit(doc.condition);
}

/**
 * The user turn of one model call: the rule's own text around the part — its condition with each address and domain as
 * a placeholder — the part as it is now, and the counts without any domain. Nothing a sender wrote is in it, and no
 * account: only what the person wrote and numbers. For a judge step's question, the judge is that step's, and the counts
 * carry how that step answered, by its kind: no step's id or label is sent.
 */
export function modelInput(doc: Doc, request: ModelPartRequest, counts: RuleAnalyseCountsV1): string {
  const event = record(doc.event);
  // The condition's addresses and domains — a person the rule watches for, a domain an applied suggestion left out —
  // go as typed placeholders: the model learns the condition's shape, never who or which domain it names.
  const condition = section(printRuleText({ ...doc, condition: redactConditionLiterals(doc) }), 'match');
  const agentic = request.judge === undefined ? record(doc.agentic) : request.judge;
  const unsure = agentic?.onUncertain === 'hold' ? 'hold for the person' : 'leave it out';
  return JSON.stringify({
    part: request.part,
    rule: {
      ruleId: typeof doc.ruleId === 'string' ? doc.ruleId : null,
      watches:
        event !== null && typeof event.type === 'string' && typeof event.version === 'number'
          ? `${event.type}@${event.version}`
          : null,
      condition,
      judge:
        agentic === null
          ? null
          : {
              question: typeof agentic.question === 'string' ? agentic.question : null,
              looksAt: Array.isArray(agentic.inputs)
                ? agentic.inputs.filter((input): input is string => typeof input === 'string')
                : [],
              yesAt: typeof agentic.threshold === 'number' ? agentic.threshold : null,
              ifUnsure: unsure,
            },
      mappedFields: request.slots,
    },
    now: request.current,
    counts: modelCounts(counts, request.step),
  });
}

/** What the model part of an Analyse did: where it ran, or why it did not, and what came of each part. */
export interface RuleAnalyseModelV1 {
  /**
   * The provider and model used, or that would have been: null when no provider has a key and none was named. A
   * subscription (`claude`, `codex`) runs the model the person's plan gives its program, so its model is null.
   */
  readonly provider: AnalyseChoice | null;
  readonly name: string | null;
  readonly model: string | null;
  readonly ran: boolean;
  /** Why it did not run: no key for the provider (`noKey` says which), or nothing in the rule for a model to improve. */
  readonly reason: 'NO_KEY' | 'NO_MODEL_PARTS' | 'AI_ACCOUNT_NOT_ENABLED' | null;
  /** Analyse's providers that have no key: a subscription has none to have, so it is never one of them. */
  readonly noKey: readonly AnalyseProvider[];
  /** What was sent, in plain words: the same every time. */
  readonly sent: string;
  /** How many parts a model would have improved were left out for `ANALYSE_MAX_MODEL_PARTS`: present only when any were. */
  readonly partsLeftOut?: number;
  readonly parts: readonly {
    readonly part: ModelPart;
    readonly at: Readonly<Record<string, JsonValue>>;
    readonly outcome: 'suggested' | 'unchanged' | 'not-run' | ModelAnswerRefusal | string;
  }[];
}

/** `rule analyse`'s result: what was analysed, what was counted, the suggestions, and what the model did. */
export interface RuleAnalyseResultV1 {
  readonly ruleId: string;
  readonly analysed: { readonly source: 'stored'; readonly version: number } | { readonly source: 'draft' };
  readonly counts: RuleAnalyseCountsV1;
  readonly suggestions: readonly RuleSuggestionV1[];
  readonly model: RuleAnalyseModelV1;
}

/** The plain words for what a model is sent, as the result and the screen give them. */
export const ANALYSE_SENT =
  "The workflow's own text — its judges' questions, a session's text and a Linear title as you wrote them, and its condition with each address and domain replaced by <address> or <domain> — and content-free counts of its last 30 days, how its steps answered among them. Never a message or anything from one: no sender, subject, body or address.";
