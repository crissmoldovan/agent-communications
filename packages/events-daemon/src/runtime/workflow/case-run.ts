import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { CommsError, canonicalJson, sha256Hex } from '@agentcomms/core';
import {
  type CanonicalCondition,
  catalogueEntry,
  describeStep,
  evaluateCondition,
  type FlowDocumentV1,
  type FlowStep,
  getPointer,
  type JsonValue,
  nextSteps,
  type RulePart,
  type StepId,
} from '@agentcomms/events';
import { type CanonicalFullRuleDocument, canonicalFullRuleDocument } from '../../domain/activation-documents.ts';
import type { EventDatabase } from '../../store/database.ts';
import { type CaseCipher, WorkflowCaseStore } from '../../store/workflow-cases.ts';
import { evaluateRuleProjection } from '../mapping.ts';
import { sanitiseSenderFields } from '../untrusted.ts';
import type { WorkspaceOfAccount } from '../workspace-of.ts';
import {
  CASE_UNMET_MAX,
  type CaseMessageV1,
  type CaseResultV1,
  type CasesRunRequestV1,
  type CasesRunResultV1,
  REAL_JUDGE_CALLS_MAX,
  type WorkflowCaseInputV1,
} from './cases.ts';
import type { JudgeAnswer, Output, RunView, StepContext } from './contracts.ts';
import { type FlowAnswer, type FlowTestResultV1, stepOutcomes, tryFlow } from './flow-test.ts';
import { evaluateFlowCondition } from './steps/condition.ts';

/*
 * Running a test case (0.37.0 round 3, design 2026-10-29-describe-test-bench §2.3; plan T2): a message built into an
 * event, the trigger run on it for real, then `tryFlow` with an answer hook. A condition step is evaluated for real on
 * the mapped fields; a judge answers as the case says, or for real when the person asked for real judges, or `yes`; a
 * step that looks outside — Which project?, a find, a wait, a start, a worktree, a delivery — answers as the case says
 * or with its first outcome, and never runs; a notice and a raise say "would". Nothing is sent, started or written,
 * beyond a kept case's last result and, with real judges, the judge's own usage record: at most 20 real judge calls in
 * one run of the cases, counted and said.
 */

/** A real judge for one step of one case's try: the owner's `flowJudge`, on the workflow's budget. */
export type CaseJudgeFor = (attempt: {
  readonly run: RunView;
  readonly stepId: StepId;
  readonly source: CanonicalFullRuleDocument['source']['channel'];
}) => StepContext['judge'];

const plain = (text: string): RulePart => ({ text, kind: 'plain' });

function hex(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}

function words(parts: readonly RulePart[]): string {
  return parts.map((part) => part.text).join('');
}

/** A step in plain words, as the canvas names it (§1.9): the case's results name steps the same way. */
function sentence(rule: CanonicalFullRuleDocument, stepId: string): string {
  if (rule.flow === undefined || !Object.hasOwn(rule.flow.steps, stepId)) return stepId;
  return words(describeStep(rule as Parameters<typeof describeStep>[0], stepId));
}

/** An error a case can't run with, in words: never a failure of the workflow (§2.3). */
class CaseError extends Error {}

/** A sender's address and name from `Name <address>`, or the address alone. */
function address(from: string): { readonly address: string; readonly name: string | null } {
  const named = /^\s*(.*?)\s*<([^<>\s]+)>\s*$/u.exec(from);
  if (named !== null)
    return { address: named[2] as string, name: (named[1] as string) === '' ? null : (named[1] as string) };
  return { address: from.trim(), name: null };
}

function domainOf(value: string): string | null {
  const at = value.lastIndexOf('@');
  return at < 0 || at === value.length - 1 ? null : value.slice(at + 1).toLowerCase();
}

/** A Slack user's id, as a case writes it in `Name <U…>`. */
const SLACK_USER_ID = /^[UW][A-Z0-9]{2,20}$/u;

/** A Slack channel's id, as a case writes it in `name <C…>`: a channel, a direct message (D) or a private group (G). */
const SLACK_CHANNEL_ID = /^[CDG][A-Z0-9]{2,20}$/u;

/**
 * A Slack sender or place as a case writes it (owner feedback 2026-11-04): `Name <id>` when the bracket holds an id of
 * that kind, the name with any leading `#` taken off; otherwise the words as written, and no id.
 */
function slackNamed(text: string, id: RegExp): { readonly id: string | null; readonly name: string | null } {
  const named = /^\s*(.*?)\s*<([^<>\s]+)>\s*$/u.exec(text);
  if (named !== null && id.test(named[2] as string)) {
    const name = (named[1] as string).replace(/^#/u, '');
    return { id: named[2] as string, name: name === '' ? null : name };
  }
  const name = text.trim().replace(/^#(?=\S)/u, '');
  return { id: null, name: name === '' ? null : name };
}

/** What kind of place a Slack channel id is: a direct message's starts D, a private group's G. */
function slackChannelKind(id: string): 'im' | 'private_channel' | 'public_channel' {
  return id.startsWith('D') ? 'im' : id.startsWith('G') ? 'private_channel' : 'public_channel';
}

/** A Gmail snippet from the text: its first line's worth, as Gmail gives one. */
function snippetOf(text: string): string {
  const flat = text.replaceAll(/\s+/gu, ' ').trim();
  return flat.length > 200 ? `${flat.slice(0, 199)}…` : flat;
}

/**
 * The event a case's message stands for (§2.3 step 1): the trigger's catalogue example 0 for its type, the case's fields
 * set, the account the trigger's (or the one named), fresh ids, and every sender field neutralised as a live event's
 * are. A type the trigger doesn't take, or an account it doesn't watch, is the case's error.
 */
export function buildCaseEvent(
  rule: CanonicalFullRuleDocument,
  message: CaseMessageV1,
  now: number,
  /** Each of the workflow's accounts' workspaces, as `tenantsOfRule` read them: a message must be in the one they share. */
  workspaces?: ReadonlyMap<string, string | null>,
): Record<string, unknown> {
  if (message.type !== rule.event.type)
    throw new CaseError(
      `This workflow starts on ${rule.event.type} messages, and this case is a ${message.type} message.`,
    );
  const accountId = message.account ?? rule.source.accountIds[0];
  if (accountId === undefined || !rule.source.accountIds.includes(accountId))
    throw new CaseError(`This workflow doesn't watch the account ${message.account ?? '(none)'}.`);
  // An account since removed has gone dark on its own, as at the wall: the ones still here are what must agree.
  const inWorkspaces = rule.source.accountIds.map((id) => workspaces?.get(id) ?? null).filter((word) => word !== null);
  if (new Set(inWorkspaces).size > 1)
    throw new CaseError("This workflow's accounts are in different workspaces, so a case can't run on it.");
  if (workspaces !== undefined && (workspaces.get(accountId) ?? null) === null)
    throw new CaseError(`The account ${accountId} isn't in a workspace on this Mac, so a case can't run on it.`);
  const definition = catalogueEntry(rule.event.type, rule.event.version);
  if (!definition.ok) throw new CaseError(`The catalogue has no ${rule.event.type} message to build this case on.`);
  const example = definition.value.examples[0];
  if (example === undefined)
    throw new CaseError(`The catalogue has no ${rule.event.type} example to build this case on.`);
  const event = JSON.parse(canonicalJson(example)) as Record<string, unknown>;
  const at = new Date(now).toISOString();
  event.id = hex(16);
  event.occurredAt = at;
  event.observedAt = at;
  event.account = { ...(event.account as Record<string, unknown>), id: accountId };
  const sender = address(message.from);
  switch (rule.source.channel) {
    case 'gmail': {
      event.messageId = `case-${hex(8)}`;
      event.threadId = `case-${hex(8)}`;
      if ('labels' in event)
        event.labels = message.where === null ? ['INBOX'] : [...new Set(['INBOX', message.where])].sort();
      if ('from' in event) {
        event.from = message.from === '' ? null : sender;
        event.warnings = { ...(event.warnings as Record<string, unknown>), fromDomain: domainOf(sender.address) };
      }
      if ('subject' in event) event.subject = message.subject ?? '';
      if ('snippet' in event) {
        event.snippet = snippetOf(message.text);
        event.body = message.text;
        event.hasAttachments = message.attachments.length > 0;
        event.attachments = message.attachments.map((name) => ({
          name,
          type: 'application/octet-stream',
          size: 0,
          inline: false,
          riskFlags: [],
        }));
      }
      break;
    }
    case 'slack': {
      const ts = `${Math.floor(now / 1000)}.${String(now % 1000).padStart(3, '0')}000`;
      event.ts = ts;
      event.threadTs = null;
      // `Name <U…>` and `name <C…>` or `<D…>` name the sender and the place by their ids, which a trigger picks a
      // person or a direct message out by; without one, the id is made up and only the name can match.
      const person = slackNamed(message.from, SLACK_USER_ID);
      const place = message.where === null ? null : slackNamed(message.where, SLACK_CHANNEL_ID);
      const kind = place === null ? 'im' : place.id === null ? 'public_channel' : slackChannelKind(place.id);
      event.channel = {
        id: place?.id ?? `${kind === 'im' ? 'D' : 'C'}${hex(5).toUpperCase()}`,
        name: place === null ? null : place.name,
        kind,
      };
      event.author = {
        userId: person.id ?? `U${hex(5).toUpperCase()}`,
        name: person.name,
        app: false,
        external: false,
      };
      event.text = message.text;
      event.files = message.attachments.map((name) => ({ id: `F${hex(5).toUpperCase()}`, name, mimeType: null }));
      break;
    }
    case 'resend': {
      event.emailId = `case-${hex(8)}`;
      event.receivedAt = at;
      event.from = message.from === '' ? null : sender;
      event.subject = message.subject ?? '';
      event.body = message.text;
      event.attachmentCount = message.attachments.length;
      event.attachments = message.attachments.map((filename) => ({
        id: hex(8),
        filename,
        contentType: null,
        size: null,
        inline: false,
        riskFlags: [],
      }));
      break;
    }
    case 'whatsapp': {
      event.at = at;
      event.chat = {
        ...(event.chat as Record<string, unknown>),
        name: message.where,
        kind: message.where === null ? 'direct' : 'group',
      };
      event.sender = { ...(event.sender as Record<string, unknown>), name: message.from === '' ? null : message.from };
      event.text = message.text;
      break;
    }
  }
  return sanitiseSenderFields(definition.value, event);
}

/**
 * The trigger's clauses a case's message missed (owner feedback 2026-11-04), so a case that didn't start says why: each
 * clause of an all-of that fails, in order, and any other clause that fails as it stands — an any-of none of whose
 * parts held, a not whose part did. Only the trigger's own clauses: nothing of the message is in them.
 */
function unmetClauses(rule: CanonicalFullRuleDocument, event: Record<string, unknown>): CanonicalCondition[] {
  const found = catalogueEntry(rule.event.type, rule.event.version);
  if (!found.ok) return [];
  const missed = (condition: CanonicalCondition): CanonicalCondition[] => {
    if (evaluateCondition(found.value as never, condition, event as never)) return [];
    return 'all' in condition ? condition.all.flatMap(missed) : [condition];
  };
  return missed(rule.condition).slice(0, CASE_UNMET_MAX);
}

/** The steps a step's arrows can lead to: every outcome's, `otherwise`'s, or a split's branches. */
function successors(step: FlowStep): readonly StepId[] {
  if (step.kind === 'split') return step.branches;
  return Object.values(step.next).filter((next): next is StepId => typeof next === 'string' && next !== 'end');
}

/** Whether the graph leads from `from` through each of `steps`, in order (the first may be `from` itself). */
function leadsThrough(flow: FlowDocumentV1, from: StepId, steps: readonly StepId[]): boolean {
  if (steps.length === 0) return true;
  const [first, ...rest] = steps as [StepId, ...StepId[]];
  const seen = new Set<StepId>();
  const queue: StepId[] = [from];
  while (queue.length > 0) {
    const at = queue.shift() as StepId;
    if (seen.has(at)) continue;
    seen.add(at);
    if (at === first) return leadsThrough(flow, first, rest);
    const step = flow.steps[at];
    if (step !== undefined && Object.hasOwn(flow.steps, at)) queue.push(...successors(step));
  }
  return false;
}

/** Whether the run ended at `stepId`: it is on the path, and nothing its outcome leads to was reached. */
function endedAt(flow: FlowDocumentV1, result: FlowTestResultV1, stepId: StepId): boolean {
  const reached = result.steps.find((step) => step.stepId === stepId);
  const step = flow.steps[stepId];
  if (reached === undefined || step === undefined) return false;
  const next = nextSteps(step, step.kind === 'split' ? 'split' : reached.outcome);
  return !next.some((id) => result.path.includes(id));
}

/**
 * Whether the path met what the case expects (§2.3), and if not, where it left it: the last step on the path from which
 * the expected end, with the `through` steps still to pass, in order, was still reachable — where the run went another
 * way. A case that should not start but did, or should end somewhere but never started, went wrong at the trigger.
 */
export function judgePath(
  rule: CanonicalFullRuleDocument,
  input: WorkflowCaseInputV1,
  started: boolean,
  result: FlowTestResultV1 | null,
): { readonly passed: boolean; readonly wentWrongAt: string | null } {
  if (input.expect.kind === 'not-started')
    return started ? { passed: false, wentWrongAt: 'trigger' } : { passed: true, wentWrongAt: null };
  if (!started || result === null || rule.flow === undefined) return { passed: false, wentWrongAt: 'trigger' };
  const flow = rule.flow;
  const required = [...input.expect.through, input.expect.step];
  let met = 0;
  for (const stepId of result.path) if (stepId === required[met]) met += 1;
  const inOrder = met === required.length;
  if (inOrder && endedAt(flow, result, input.expect.step)) return { passed: true, wentWrongAt: null };
  // It reached the end step but went on from it: it went another way there.
  if (inOrder) return { passed: false, wentWrongAt: input.expect.step };
  let consumed = 0;
  let wentWrongAt: string | null = null;
  for (const stepId of result.path) {
    if (stepId === required[consumed]) consumed += 1;
    if (leadsThrough(flow, stepId, required.slice(consumed))) wentWrongAt = stepId;
  }
  return { passed: false, wentWrongAt: wentWrongAt ?? result.path[0] ?? 'trigger' };
}

/** The answers a case gives, checked against the flow: a step it no longer has is passed over; a wrong word is an error. */
function caseOutcomes(
  rule: CanonicalFullRuleDocument,
  answers: Readonly<Record<string, string>>,
): Record<StepId, string> {
  const outcomes: Record<StepId, string> = {};
  const flow = rule.flow;
  for (const [stepId, outcome] of Object.entries(answers)) {
    if (stepId === 'agentic') {
      if (outcome !== 'yes' && outcome !== 'no')
        throw new CaseError(`The answer for the workflow's judge is ${outcome}, but it answers yes or no.`);
      continue;
    }
    const step = flow?.steps[stepId];
    if (step === undefined || !Object.hasOwn(flow?.steps ?? {}, stepId)) continue;
    // A condition is evaluated for real: an answer for one is not used.
    if (step.kind === 'condition') continue;
    const allowed = stepOutcomes(step);
    if (!allowed.includes(outcome))
      throw new CaseError(
        `The answer for "${sentence(rule, stepId)}" is ${outcome}, but it answers ${allowed.join(', ')}.`,
      );
    Object.defineProperty(outcomes, stepId, { value: outcome, enumerable: true });
  }
  return outcomes;
}

/** The steps a case expects must be the flow's: a case naming one it doesn't have can't run (§2.1). */
function assertExpectedSteps(rule: CanonicalFullRuleDocument, input: WorkflowCaseInputV1): void {
  if (input.expect.kind === 'not-started') return;
  if (rule.flow === undefined)
    throw new CaseError('This workflow has no steps, so a case can only say whether it starts.');
  for (const stepId of [...input.expect.through, input.expect.step])
    if (!Object.hasOwn(rule.flow.steps, stepId))
      throw new CaseError(`This workflow has no step ${stepId} for the case to pass or end at.`);
}

/** What a document is, for a case's result: its version when it is a stored one, byte for byte, and its digest. */
export function ranOnOf(database: DatabaseSync | null, rule: CanonicalFullRuleDocument): CaseResultV1['ranOn'] {
  const digest = sha256Hex(canonicalJson(rule));
  const stored =
    database === null
      ? undefined
      : (database
          .prepare('SELECT digest FROM rule_versions WHERE rule_id = ? AND version = ?')
          .get(rule.ruleId, rule.version) as { digest: string } | undefined);
  return { version: stored?.digest === digest ? rule.version : null, digest };
}

/** Each of the workflow's accounts' workspaces, or nothing to hold it to when this run was given no way to ask. */
async function workspacesOfAccounts(
  rule: CanonicalFullRuleDocument,
  workspaceOf: WorkspaceOfAccount | undefined,
): Promise<ReadonlyMap<string, string | null> | undefined> {
  if (workspaceOf === undefined) return undefined;
  return new Map(await Promise.all(rule.source.accountIds.map(async (id) => [id, await workspaceOf(id)] as const)));
}

/**
 * One case's run (§2.3): its event, the trigger, the walk and whether it met what was expected. `budget.left` is the
 * real judge calls this run of the cases has left; a judge step past it answers as the case says, or `yes`, and says so.
 */
export async function runCase(input: {
  readonly rule: CanonicalFullRuleDocument;
  readonly kase: WorkflowCaseInputV1;
  readonly caseId: string | null;
  readonly ranOn: CaseResultV1['ranOn'];
  readonly realJudges: boolean;
  readonly judge: CaseJudgeFor | null;
  readonly budget: { left: number };
  readonly installationId: string;
  readonly now: () => number;
  /** The workspace an account belongs to, for a prompt's frame (WS35). Left out, a run shows no prompt. */
  readonly workspaceOf?: WorkspaceOfAccount | undefined;
}): Promise<CaseResultV1> {
  const { rule, kase } = input;
  const base = {
    caseId: input.caseId,
    name: kase.name,
    ranOn: input.ranOn,
  };
  let calls = 0;
  try {
    assertExpectedSteps(rule, kase);
    const outcomes = caseOutcomes(rule, kase.answers);
    const event = buildCaseEvent(rule, kase.message, input.now(), await workspacesOfAccounts(rule, input.workspaceOf));
    const evaluated = evaluateRuleProjection(rule, event);
    // The workflow's own judge, when it has one, answers as the case says, or yes (§2.3 step 2).
    const gate = rule.agentic === undefined ? 'yes' : (kase.answers.agentic ?? 'yes');
    const started = evaluated !== null && !('rejected' in evaluated) && gate === 'yes';
    if (!started || rule.flow === undefined) {
      const { passed, wentWrongAt } = judgePath(rule, kase, started, null);
      const unmet = evaluated === null ? unmetClauses(rule, event) : [];
      return {
        ...base,
        started,
        path: [],
        steps: [],
        passed,
        wentWrongAt,
        error: null,
        realJudgeCalls: 0,
        ...(unmet.length === 0 ? {} : { unmet }),
      };
    }
    const fields = evaluated.mapped.data as JsonValue;
    const notes = new Map<StepId, RulePart[]>();
    // Kept for a later release: no request reaches it, since `parseCasesRunRequest` refuses a run's realJudges (L4).
    const real = input.realJudges && kase.realJudges;
    const answer: FlowAnswer = async ({ run, fields: mapped, stepId, step, outputs }) => {
      if (step.kind === 'condition') {
        const steps: Record<string, JsonValue> = {};
        for (const [id, output] of outputs) steps[id] = output as JsonValue;
        const met = evaluateFlowCondition(step.when, { fields: mapped as JsonValue, steps, trigger: null });
        return { outcome: met ? 'yes' : 'no', output: {} };
      }
      if (step.kind !== 'judge' || !real) return null;
      if (input.ranOn.version === null) {
        notes.set(stepId, [plain(" — not asked for real: a draft's judges are asked once it is saved")]);
        return null;
      }
      if (input.judge === null) return null;
      if (input.budget.left <= 0) {
        notes.set(stepId, [plain(` — not asked for real: this run used its ${REAL_JUDGE_CALLS_MAX} real judge calls`)]);
        return null;
      }
      input.budget.left -= 1;
      calls += 1;
      const inputs: Record<string, JsonValue> = {};
      for (const pointer of step.ask.inputs) {
        const found = getPointer(mapped as JsonValue, pointer);
        if (found.found) inputs[pointer] = found.value as JsonValue;
      }
      let answered: JudgeAnswer;
      try {
        answered = await input.judge({ run, stepId, source: rule.source.channel })(step.ask, inputs);
      } catch {
        answered = { kind: 'failed', code: 'JUDGE_UNAVAILABLE' };
      }
      if (answered.kind === 'answer') return { outcome: answered.said, output: { score: answered.score } as Output };
      notes.set(stepId, [
        plain(
          answered.kind === 'wait'
            ? " — the judge's budget is spent for now, so it wasn't asked"
            : ` — the judge couldn't be asked (${answered.code})`,
        ),
      ]);
      return null;
    };
    const tried = await tryFlow({
      rule,
      data: fields,
      outcomes,
      answer,
      installationId: input.installationId,
      now: input.now,
      workspaceOf: input.workspaceOf ?? (async () => null),
      eventId: event.id as string,
      accountId: (event.account as { id: string }).id,
    });
    const steps = tried.steps.map((step) => {
      const note = notes.get(step.stepId);
      return note === undefined ? step : { ...step, would: [...step.would, ...note] };
    });
    const { passed, wentWrongAt } = judgePath(rule, kase, true, tried);
    return {
      ...base,
      started: true,
      path: tried.path,
      steps,
      passed,
      wentWrongAt,
      error: null,
      realJudgeCalls: calls,
    };
  } catch (error) {
    // One case that can't run is that case's error, in words; the cases after it still run (review focus 3).
    const words = error instanceof CaseError ? error.message : `This case couldn't run: ${(error as Error).message}`;
    return {
      ...base,
      started: false,
      path: [],
      steps: [],
      passed: false,
      wentWrongAt: null,
      error: words,
      realJudgeCalls: calls,
    };
  }
}

/**
 * `workflow cases run` (§2.3, §2.4): every case asked for — kept ones by id, all of a workflow's, or cases given inline
 * — run one after another on the document given or the workflow's latest version. A document that doesn't read gives
 * every case its error; one case's error leaves the others to run. Real judge calls are at most 20 in all, and a kept
 * case's result is written as its `last` only when `keep` says so.
 */
export async function runCases(input: {
  readonly store: EventDatabase;
  readonly request: CasesRunRequestV1;
  readonly ruleId: string | null;
  readonly judge: CaseJudgeFor | null;
  readonly now: () => number;
  /** The owner's record cipher: a real case is opened with it, and its last result sealed. */
  readonly cipher?: CaseCipher | undefined;
  /** The workspace an account belongs to, for a prompt's frame (WS35). Left out, a run shows no prompt. */
  readonly workspaceOf?: WorkspaceOfAccount | undefined;
}): Promise<CasesRunResultV1> {
  const { store, request, ruleId } = input;
  const cases = new WorkflowCaseStore(store, input.now, input.cipher);
  let kept: readonly { readonly caseId: string | null; readonly kase: WorkflowCaseInputV1 }[];
  if (request.cases !== null) kept = request.cases.map((kase) => ({ caseId: null, kase }));
  else {
    if (ruleId === null) throw new CommsError('USAGE', "a run of a workflow's kept cases names the workflow");
    const all = await cases.list(ruleId);
    const wanted = request.caseIds;
    if (wanted !== null) {
      const missing = wanted.find((id) => !all.some((entry) => entry.id === id));
      if (missing !== undefined)
        throw new CommsError('NOT_FOUND', `the workflow ${ruleId} has no test case ${missing}`);
    }
    kept = all
      .filter((entry) => wanted === null || wanted.includes(entry.id))
      .map(({ id, ruleId: _ruleId, createdAt: _created, updatedAt: _updated, last: _last, ...kase }) => ({
        caseId: id,
        kase,
      }));
  }
  let document: unknown = request.document;
  if (document === null) {
    if (ruleId === null)
      throw new CommsError('USAGE', 'a run on no document names the workflow whose latest version it runs on');
    const latest = store.database
      .prepare('SELECT document FROM rule_versions WHERE rule_id = ? ORDER BY version DESC LIMIT 1')
      .get(ruleId) as { document: string } | undefined;
    if (latest === undefined) throw new CommsError('NOT_FOUND', `there is no workflow ${ruleId}`);
    document = JSON.parse(latest.document);
  }
  let rule: CanonicalFullRuleDocument | null = null;
  let unreadable: string | null = null;
  try {
    rule = canonicalFullRuleDocument(document);
  } catch (error) {
    unreadable = `The workflow doesn't read, so no case can run on it: ${(error as Error).message}`;
  }
  if (rule !== null && ruleId !== null && rule.ruleId !== ruleId)
    throw new CommsError('USAGE', `the document is the workflow ${rule.ruleId}'s, not ${ruleId}'s`);
  const ranOn = rule === null ? null : ranOnOf(store.database, rule);
  const budget = { left: REAL_JUDGE_CALLS_MAX };
  const results: CaseResultV1[] = [];
  for (const { caseId, kase } of kept) {
    const result =
      rule === null || ranOn === null
        ? ({
            caseId,
            name: kase.name,
            ranOn: { version: null, digest: sha256Hex(canonicalJson(document as JsonValue)) },
            started: false,
            path: [],
            steps: [],
            passed: false,
            wentWrongAt: null,
            error: unreadable,
            realJudgeCalls: 0,
          } satisfies CaseResultV1)
        : await runCase({
            rule,
            kase,
            caseId,
            ranOn,
            realJudges: request.realJudges,
            judge: input.judge,
            budget,
            installationId: store.installationId,
            now: input.now,
            workspaceOf: input.workspaceOf,
          });
    if (request.keep && caseId !== null) await cases.setLast(caseId, result);
    results.push(result);
  }
  const passed = results.filter((result) => result.passed).length;
  return {
    results,
    passed,
    failed: results.length - passed,
    realJudgeCalls: results.reduce((total, result) => total + result.realJudgeCalls, 0),
  };
}
