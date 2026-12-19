import { randomBytes } from 'node:crypto';
import { CommsError } from '@agentcomms/core';
import type { CanonicalCondition } from '@agentcomms/events';
import type { FlowTestStepV1 } from './flow-test.ts';

/*
 * A workflow's test cases (0.37.0 round 3, design 2026-10-29-describe-test-bench §2): a message, the answers for the
 * steps that look outside, and what should happen. They are the person's: a case can hold a real message, so no MCP tool
 * lists, shows or runs one (§2.4, §6), and the owner takes them only from the person's origin. These are the event
 * service's own copies of the shapes the window reads (`apps/desktop/src/workflows/conversation-types.ts`), and the one
 * reader every case passes before it is kept or run: closed records, every string bounded, nothing else accepted.
 */

/** The bounds of a case (§2.2): 200 a workflow, a message's text at most 8,000 characters, ten attachment names. */
export const CASE_LIMITS: Readonly<{
  perWorkflow: 200;
  name: 80;
  text: 8_000;
  attachments: 10;
  attachmentName: 255;
  from: 320;
  where: 200;
  subject: 998;
  account: 128;
  type: 131;
  answers: 40;
  through: 32;
  sourceId: 256;
}> = Object.freeze({
  perWorkflow: 200,
  name: 80,
  text: 8_000,
  attachments: 10,
  attachmentName: 255,
  from: 320,
  where: 200,
  subject: 998,
  account: 128,
  type: 131,
  answers: 40,
  through: 32,
  sourceId: 256,
} as const);

/** The most trigger clauses a case that didn't start names as missed (owner feedback 2026-11-04). */
export const CASE_UNMET_MAX = 10;

/** The most real judge calls one run of the cases makes (§2.3), shared by every case it runs. */
export const REAL_JUDGE_CALLS_MAX = 20;

/** The most real examples one search gives (§3.2). */
export const EXAMPLES_LIMIT = 20;

/** The fields a case can set (§2.1); the rest come from the trigger's catalogue example. */
export interface CaseMessageV1 {
  readonly type: string;
  readonly from: string;
  readonly where: string | null;
  readonly subject: string | null;
  readonly text: string;
  readonly attachments: readonly string[];
  readonly account: string | null;
}

/**
 * What a case should do (§2.1). `proposed` (discover hand-over design 2026-11-22 §6): the expectation came from what the
 * person did and is not confirmed yet; That's right, or a change in the case form, takes it away. A run compares it as
 * usual. Absent on a case that never had it.
 */
export type CaseExpectV1 =
  | { readonly kind: 'not-started'; readonly proposed?: true }
  | { readonly kind: 'ends-at'; readonly step: string; readonly through: readonly string[]; readonly proposed?: true };

/**
 * A real message's origin: the channel, the account it came in on, its own id there, and when (§2.1, §3). `from`
 * (discover hand-over design §6): a case kept from one of Discover's messages says so. Only a case's source carries it,
 * never an example's hit or candidate.
 */
export interface RealCaseSourceV1 {
  readonly kind: 'real';
  readonly channel: 'gmail' | 'slack';
  readonly account: string;
  readonly sourceId: string;
  readonly at: string;
  readonly from?: 'discover';
}

/** Where a case came from (§2.1): the person wrote it, the conversation made it, or a real message is its copy. */
export type CaseSourceV1 = { readonly kind: 'written' } | { readonly kind: 'conversation' } | RealCaseSourceV1;

/** A case as it is added or updated: no ids, times or result (§2.4). */
export interface WorkflowCaseInputV1 {
  readonly name: string;
  readonly message: CaseMessageV1;
  readonly answers: Readonly<Record<string, string>>;
  readonly realJudges: boolean;
  readonly expect: CaseExpectV1;
  readonly source: CaseSourceV1;
}

/** One case's run (§2.3). A case given inline has `caseId` null; `ranOn.version` is null for an unsaved draft. */
export interface CaseResultV1 {
  readonly caseId: string | null;
  readonly name: string;
  readonly ranOn: { readonly version: number | null; readonly digest: string };
  readonly started: boolean;
  readonly path: readonly string[];
  readonly steps: readonly FlowTestStepV1[];
  readonly passed: boolean;
  readonly wentWrongAt: string | null;
  readonly error: string | null;
  readonly realJudgeCalls: number;
  /**
   * For a case its trigger didn't take: the trigger's clauses its message missed, at most ten (owner feedback
   * 2026-11-04). Absent otherwise, and from a result kept before 0.37.
   */
  readonly unmet?: readonly CanonicalCondition[];
}

/** A kept case (§2.1, §2.2). */
export interface WorkflowCaseV1 extends WorkflowCaseInputV1 {
  readonly id: string;
  readonly ruleId: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly last: CaseResultV1 | null;
}

/** `workflow cases list`'s answer: the workflow's cases, oldest first, each with its last result. */
export interface WorkflowCasesListResultV1 {
  readonly ruleId: string;
  readonly cases: readonly WorkflowCaseV1[];
}

/**
 * `workflow cases run`'s request (§2.3, §2.4): the document to run on (null: the workflow's latest version), and the
 * kept cases to run (null: all) or cases given inline (an unsaved workflow, a simpler version's check).
 */
export interface CasesRunRequestV1 {
  readonly document: Readonly<Record<string, unknown>> | null;
  readonly caseIds: readonly string[] | null;
  readonly cases: readonly WorkflowCaseInputV1[] | null;
  readonly realJudges: boolean;
  /** Whether each kept case's `last` is written: false for a simpler version's check, or a case played out. */
  readonly keep: boolean;
}

/** `workflow cases run`'s answer. */
export interface CasesRunResultV1 {
  readonly results: readonly CaseResultV1[];
  readonly passed: number;
  readonly failed: number;
  readonly realJudgeCalls: number;
}

/** A case's id: `c_` and 16 lowercase hex digits (§2.1). */
export const CASE_ID: RegExp = /^c_[0-9a-f]{16}$/u;
/** A step's id, as a flow names one (`@agentcomms/events` flow types). */
const STEP_ID = /^[a-z][a-z0-9-]{0,31}$/u;
/** A workflow's id, as `runs list --workflow` reads one. */
export const WORKFLOW_ID: RegExp = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
/**
 * An outcome word: every step kind's are lowercase words joined by `-`; a Which team? step's are its teams' own, in the
 * arrows' pattern, which may hold digits (`acme-2`, `t-9ops`; design 2026-11-22-describe-linear §6.1).
 */
const OUTCOME = /^[a-z][a-z0-9-]{0,31}$/u;
/** A catalogue event type: `channel.noun.verb`. */
const EVENT_TYPE = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9-]*)+$/u;

export function newCaseId(): string {
  return `c_${randomBytes(8).toString('hex')}`;
}

export function caseIdOf(value: unknown): string {
  if (typeof value !== 'string' || !CASE_ID.test(value))
    throw new CommsError('USAGE', 'a test case id is c_ and 16 hex digits');
  return value;
}

export function workflowIdOf(value: unknown): string {
  if (typeof value !== 'string' || !WORKFLOW_ID.test(value))
    throw new CommsError('USAGE', 'a workflow id is letters, digits and . _ : -');
  return value;
}

function usage(message: string): never {
  throw new CommsError('USAGE', message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A record with exactly these keys, every one of them present. */
function closed(value: unknown, keys: readonly string[], name: string): Record<string, unknown> {
  if (!isRecord(value)) return usage(`${name} is a JSON object`);
  for (const key of Object.keys(value)) if (!keys.includes(key)) usage(`${name} takes no ${key}`);
  for (const key of keys) if (!Object.hasOwn(value, key)) usage(`${name} needs ${key}`);
  return value;
}

function text(value: unknown, most: number, name: string, options: { readonly empty?: boolean } = {}): string {
  if (typeof value !== 'string') return usage(`${name} is text`);
  if (value.length === 0 && options.empty !== true) return usage(`${name} is not empty`);
  if (value.length > most) return usage(`${name} is at most ${most.toLocaleString('en-GB')} characters`);
  return value;
}

function nullableText(value: unknown, most: number, name: string): string | null {
  return value === null ? null : text(value, most, name);
}

function stepId(value: unknown, name: string): string {
  if (typeof value !== 'string' || !STEP_ID.test(value)) return usage(`${name} is a step id`);
  return value;
}

/** A case's message (§2.1): its type, sender, place, subject, text, attachment names and account, each bounded. */
export function parseCaseMessage(value: unknown, name = "a case's message"): CaseMessageV1 {
  const record = closed(value, ['type', 'from', 'where', 'subject', 'text', 'attachments', 'account'], name);
  const type = text(record.type, CASE_LIMITS.type, `${name}'s type`);
  if (!EVENT_TYPE.test(type)) usage(`${name}'s type is a catalogue event type, like gmail.message.received`);
  const attachments = record.attachments;
  if (!Array.isArray(attachments)) return usage(`${name}'s attachments are a list of file names`);
  if (attachments.length > CASE_LIMITS.attachments)
    usage(`${name} has at most ${CASE_LIMITS.attachments} attachment names`);
  return {
    type,
    from: text(record.from, CASE_LIMITS.from, `${name}'s sender`, { empty: true }),
    where: nullableText(record.where, CASE_LIMITS.where, `${name}'s place`),
    subject: nullableText(record.subject, CASE_LIMITS.subject, `${name}'s subject`),
    text: text(record.text, CASE_LIMITS.text, `${name}'s text`, { empty: true }),
    attachments: attachments.map((entry) => text(entry, CASE_LIMITS.attachmentName, 'an attachment name')),
    account: nullableText(record.account, CASE_LIMITS.account, `${name}'s account`),
  };
}

/** The answers for the steps that look outside (§2.3): step id (or `agentic`) to outcome word, at most 40. */
export function parseCaseAnswers(value: unknown): Readonly<Record<string, string>> {
  if (!isRecord(value)) return usage("a case's answers are step ids and their outcomes");
  const entries = Object.entries(value);
  if (entries.length > CASE_LIMITS.answers) usage(`a case has at most ${CASE_LIMITS.answers} answers`);
  const answers: Record<string, string> = {};
  for (const [step, outcome] of entries) {
    if (!STEP_ID.test(step)) usage(`a case answers steps by their ids, not ${JSON.stringify(step.slice(0, 40))}`);
    if (typeof outcome !== 'string' || !OUTCOME.test(outcome)) usage(`the answer for ${step} is an outcome word`);
    // Defined, not assigned: a step id is never a prototype's own key here.
    Object.defineProperty(answers, step, { value: outcome, enumerable: true });
  }
  return answers;
}

/** A record with exactly these keys, every one present, and these optional ones only when given. */
function closedWith(value: unknown, keys: readonly string[], optional: readonly string[], name: string) {
  return closed(value, [...keys, ...optional.filter((key) => isRecord(value) && Object.hasOwn(value, key))], name);
}

/** `proposed` is true or left out: an expectation that is confirmed has none. */
function proposedOf(record: Record<string, unknown>): { readonly proposed?: true } {
  if (!Object.hasOwn(record, 'proposed')) return {};
  if (record.proposed !== true) return usage("a case's proposed is true, or left out once it is confirmed");
  return { proposed: true };
}

/** What should happen (§2.1); the steps it names are checked against the flow only when the case runs. */
export function parseCaseExpect(value: unknown): CaseExpectV1 {
  if (!isRecord(value)) return usage("what a case should do is { kind: 'not-started' } or { kind: 'ends-at', … }");
  if (value.kind === 'not-started') {
    const record = closedWith(value, ['kind'], ['proposed'], "a case's expect");
    return { kind: 'not-started', ...proposedOf(record) };
  }
  if (value.kind !== 'ends-at') return usage("a case's expect is not-started or ends-at");
  const record = closedWith(value, ['kind', 'step', 'through'], ['proposed'], "a case's expect");
  if (!Array.isArray(record.through)) return usage("a case's through is a list of step ids");
  if (record.through.length > CASE_LIMITS.through) usage(`a case passes through at most ${CASE_LIMITS.through} steps`);
  return {
    kind: 'ends-at',
    step: stepId(record.step, "a case's end"),
    through: record.through.map((entry) => stepId(entry, 'a step a case passes through')),
    ...proposedOf(record),
  };
}

/** Where a case came from (§2.1). */
export function parseCaseSource(value: unknown): CaseSourceV1 {
  if (!isRecord(value)) return usage("a case's source is written, conversation or real");
  if (value.kind === 'written' || value.kind === 'conversation') {
    closed(value, ['kind'], "a case's source");
    return { kind: value.kind };
  }
  if (value.kind !== 'real') return usage("a case's source is written, conversation or real");
  // A case's own source may say it came from Discover; an example's hit or candidate never does.
  return parseRealSource(value, undefined, { discover: true });
}

/**
 * A real message's origin (§2.1, §3.2): gmail or slack, its account, its id there and an ISO time. With `discover`, as
 * a case's own source is read (discover hand-over design §6), it may also say `from: 'discover'`, and nothing else for
 * `from`; the examples' readers leave it off, so a hit or a candidate that says where it came from is refused.
 */
export function parseRealSource(
  value: unknown,
  name = "a real case's source",
  options: { readonly discover?: boolean } = {},
): RealCaseSourceV1 {
  const record = closedWith(
    value,
    ['kind', 'channel', 'account', 'sourceId', 'at'],
    options.discover === true ? ['from'] : [],
    name,
  );
  if (record.kind !== 'real') usage(`${name} is real`);
  if (record.channel !== 'gmail' && record.channel !== 'slack') return usage(`${name}'s channel is gmail or slack`);
  const at = text(record.at, 40, `${name}'s time`);
  if (Number.isNaN(Date.parse(at))) usage(`${name}'s time is an ISO time`);
  if (Object.hasOwn(record, 'from') && record.from !== 'discover')
    usage(`${name} came from Discover, or does not say where it came from`);
  return {
    kind: 'real',
    channel: record.channel,
    account: text(record.account, CASE_LIMITS.account, `${name}'s account`),
    sourceId: text(record.sourceId, CASE_LIMITS.sourceId, `${name}'s id`),
    at,
    ...(Object.hasOwn(record, 'from') ? { from: 'discover' as const } : {}),
  };
}

/** `WorkflowCaseInputV1` (§2.4): the one reader a case passes before it is kept or run. */
export function parseCaseInput(value: unknown): WorkflowCaseInputV1 {
  const record = closed(value, ['name', 'message', 'answers', 'realJudges', 'expect', 'source'], 'a test case');
  if (typeof record.realJudges !== 'boolean') return usage("a case's realJudges is true or false");
  return {
    name: text(record.name, CASE_LIMITS.name, "a case's name"),
    message: parseCaseMessage(record.message),
    answers: parseCaseAnswers(record.answers),
    realJudges: record.realJudges,
    expect: parseCaseExpect(record.expect),
    source: parseCaseSource(record.source),
  };
}

/**
 * `CasesRunRequestV1` (§2.3): exactly one of kept case ids (or all of them) and inline cases. A run that asks the
 * judges for real is refused here, before anything runs (security review of 0.37.0 round 3, L4): this release answers
 * for every judge as the case says, and the real path `runCases` keeps for a later one is reached from no request.
 * Before it is, it must ask only a version the person approved, and be tested through the flow's own judge call.
 */
export function parseCasesRunRequest(value: unknown): CasesRunRequestV1 {
  const record = closed(value, ['document', 'caseIds', 'cases', 'realJudges', 'keep'], 'a cases run request');
  if (record.document !== null && !isRecord(record.document))
    return usage('the document to run the cases on is a workflow document, or null for the latest version');
  if (typeof record.realJudges !== 'boolean') return usage("a run's realJudges is true or false");
  if (record.realJudges)
    throw new CommsError('USAGE', "A test answers for the judges in this release; it doesn't ask them.", {
      details: { reason: 'REAL_JUDGES_NOT_IN_THIS_RELEASE' },
    });
  if (typeof record.keep !== 'boolean') return usage("a run's keep is true or false");
  if (record.caseIds !== null && record.cases !== null)
    usage('a run takes kept case ids or cases given inline, not both');
  let caseIds: string[] | null = null;
  if (record.caseIds !== null) {
    if (!Array.isArray(record.caseIds)) return usage("a run's caseIds are a list of case ids");
    if (record.caseIds.length > CASE_LIMITS.perWorkflow) usage(`a run takes at most ${CASE_LIMITS.perWorkflow} cases`);
    caseIds = record.caseIds.map(caseIdOf);
  }
  let cases: WorkflowCaseInputV1[] | null = null;
  if (record.cases !== null) {
    if (!Array.isArray(record.cases)) return usage("a run's cases are a list of test cases");
    if (record.cases.length > CASE_LIMITS.perWorkflow) usage(`a run takes at most ${CASE_LIMITS.perWorkflow} cases`);
    cases = record.cases.map(parseCaseInput);
  }
  return {
    document: record.document as Readonly<Record<string, unknown>> | null,
    caseIds,
    cases,
    realJudges: record.realJudges,
    keep: record.keep,
  };
}
