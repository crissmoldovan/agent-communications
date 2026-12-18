import { CommsError } from '@agentcomms/core';
import { FLOW_LIMIT_DEFAULTS, type FlowDocumentV1, type FlowStep, sessionStepFieldAllowed } from '@agentcomms/events';
import type { ActivationDocumentV1, CanonicalFullRuleDocument } from '../../domain/activation-documents.ts';
import { EventDomainError } from '../../domain/lifecycle.ts';
import { type LinearChangeTargetDocument, linearChangeSlots } from '../../domain/linear-change-target.ts';
import { NATIVE_SESSION_CHECKED, targetSessionKey } from '../../domain/native-session.ts';
import type { ProjectV1 } from '../../domain/projects.ts';
import type { SessionTargetDocument } from '../../domain/session-target.ts';
import type { RuleActivationAttachment } from '../activations.ts';
import type { GitRunner } from '../git.ts';
import { committedInstructions, instructionsDigest } from '../native-session-walk.ts';
import { NativeSessionStore } from '../native-sessions.ts';
import { worktreeRootOf } from '../project-holders.ts';
import type { FlowActivationCheck } from './contracts.ts';
import { sessionTargetsStarting } from './native-session-target.ts';
import type { NativeStartPlace } from './steps/native-start-session.ts';

/*
 * A version that may start a native session, at approval and at turn-on (design 2026-11-21 §7.10, §8). Every
 * approval-time reason is checked before Approve is offered, each refused in its place:
 *
 * - `PROVIDER_NOT_OFFERED`: a session step or session target whose provider is Codex, in 0.37;
 * - `ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE`: Edit files outside a branch worktree a Make a worktree step of the run makes —
 *   a start step in a project, and any session target outside a flow, which has no such step (W6);
 * - `NO_CHECKOUT`: a start step in a folder, a lane or a thread: no worktree can be made there;
 * - `CONTEXT_STEP_FIELD`: a session target's `step` part naming a (step kind, field) the closed table has no pattern for;
 * - `SESSION_TEXT_AT_PATH`: a session target's `text` part or instruction, in a version that may reach a session Agent
 *   Comms runs, holding an `@` before a name: those words go on the turn's stdin, where Claude Code attaches the file
 *   any `@path` names (second security review, L2; judging escapes it, `subscriptionJudgeState`);
 * - and, where this Mac is asked: `SESSIONS_OFF`, `AI_ACCOUNT_NOT_ENABLED`, `PROGRAM_UNAVAILABLE`,
 *   `PROGRAM_VERSION_NOT_CHECKED`.
 *
 * The preview's lines (§8) say who runs it and on what, who steers it, where, what it may change, what it is given,
 * where its summary goes, that it reads no instruction files (and which of the project's are kept as approved), what it
 * does not get, its limits, its record, the handover and the version.
 */

export interface NativeApprovalRefusal {
  readonly step: string;
  readonly reason:
    | 'PROVIDER_NOT_OFFERED'
    | 'ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE'
    | 'NO_CHECKOUT'
    | 'CONTEXT_STEP_FIELD'
    | 'SESSION_TEXT_AT_PATH'
    | 'SESSIONS_OFF'
    | 'AI_ACCOUNT_NOT_ENABLED'
    | 'PROGRAM_UNAVAILABLE'
    | 'PROGRAM_VERSION_NOT_CHECKED';
}

/** What this Mac says, for the reasons that need it; left out, only the document's own reasons are checked. */
export interface NativeApprovalHost {
  readonly sessionsOn: () => boolean;
  readonly aiAccountEnabled: (accountId: string) => boolean;
  readonly program: () => Promise<
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly reason: 'PROGRAM_UNAVAILABLE' | 'PROGRAM_VERSION_NOT_CHECKED';
        /** On this Mac, but not where it may be trusted (§9.4): said in its own words. */
        readonly untrusted?: true | undefined;
      }
  >;
}

/**
 * One start step's instruction files in one candidate project, as read at its checkout's `HEAD` (§7.5); for a rule's
 * session target outside a flow, under the target's key (`targetSessionKey`), with the checkout its folder resolved to.
 */
export interface NativeInstructionsRead {
  readonly stepId: string;
  readonly projectId: string;
  readonly digest: string;
  readonly files: readonly string[];
  readonly checkout?: string | undefined;
}

/**
 * What the instruction files' reads need: the git runner, the projects as they are now, and the home; and where a
 * session target's folder resolves to now (`targetPlace`), without which a target that starts sessions is refused.
 */
export interface NativeInstructionsDeps {
  readonly git: GitRunner;
  readonly project: (projectId: string) => ProjectV1 | null;
  readonly home: string;
  readonly targetPlace?: ((folder: string) => Promise<NativeStartPlace>) | undefined;
}

/**
 * The instruction files of each start step's candidate projects (§7.5), read from their committed files at `HEAD`, by
 * step and project, sorted: what the approval names as kept (the session reads none under `--restricted`; the
 * person's own sessions in that checkout do), and what every session's start compares its fresh worktree against
 * (`INSTRUCTIONS_CHANGED`) once the person approved them. It reads only.
 */
export async function readApprovalInstructions(
  rule: CanonicalFullRuleDocument,
  deps: NativeInstructionsDeps,
): Promise<readonly NativeInstructionsRead[]> {
  const flow = flowOf(rule);
  const out: NativeInstructionsRead[] = [];
  for (const [stepId, step] of Object.entries(flow?.steps ?? {})) {
    if (step.kind !== 'start-session') continue;
    let route: string | null = null;
    if ('project' in step.in) route = step.in.project;
    else if ('worktree' in step.in) {
      const tree = flow?.steps[step.in.worktree];
      route = tree?.kind === 'worktree' ? tree.project : null;
    }
    const routeStep = route === null ? undefined : flow?.steps[route];
    if (routeStep?.kind !== 'route') continue;
    for (const candidate of routeStep.candidates) {
      const project = deps.project(candidate.projectId);
      const checkout = project?.folders.find(
        (folder) => folder.kind === 'checkout' && candidate.folders.includes(folder.folder),
      );
      if (checkout === undefined) continue;
      const listed = await committedInstructions(deps.git, checkout.folder, deps.home);
      // An instruction file that is a committed link, or an import reached through one, is never approved (M5).
      if (listed.links.length > 0)
        throw new EventDomainError(
          'INSTRUCTIONS_LINK',
          `${stepId}: an instruction file in ${candidate.projectId} is a link, or is reached through one`,
          { step: stepId },
        );
      out.push({
        stepId,
        projectId: candidate.projectId,
        digest: instructionsDigest(listed),
        files: listed.files.map((file) => file.path),
      });
    }
  }
  // A session target that starts its own sessions outside a flow (§5.1): the project its folder resolves to now, which
  // must have a checkout to make a worktree of (`NO_CHECKOUT`), and that checkout's instruction files.
  for (const target of sessionTargetsStarting(rule)) {
    if (!('folder' in target.find)) continue;
    const at = `${target.targetId}@${target.version}`;
    const place = deps.targetPlace === undefined ? null : await deps.targetPlace(target.find.folder);
    if (place === null || place.kind !== 'detached')
      throw new EventDomainError(
        'NO_CHECKOUT',
        `${at}: a session works in a fresh worktree of a project’s checkout, and its folder is in none`,
        { step: at },
      );
    const listed = await committedInstructions(deps.git, place.checkout, deps.home);
    if (listed.links.length > 0)
      throw new EventDomainError(
        'INSTRUCTIONS_LINK',
        `${at}: an instruction file in ${place.project.projectId} is a link, or is reached through one`,
        { step: at },
      );
    out.push({
      stepId: targetSessionKey(target),
      projectId: place.project.projectId,
      digest: instructionsDigest(listed),
      files: listed.files.map((file) => file.path),
      checkout: place.checkout,
    });
  }
  return out.sort((left, right) =>
    left.stepId === right.stepId ? (left.projectId < right.projectId ? -1 : 1) : left.stepId < right.stepId ? -1 : 1,
  );
}

/** What a version's activation keeps of its instruction files, in its effect: the reads made at preparing. */
interface KeptInstructions {
  readonly nativeInstructions: readonly NativeInstructionsRead[];
}

function keptReads(kept: unknown): readonly NativeInstructionsRead[] | null {
  if (typeof kept !== 'object' || kept === null) return null;
  const reads = (kept as { nativeInstructions?: unknown }).nativeInstructions;
  return Array.isArray(reads) ? (reads as NativeInstructionsRead[]) : null;
}

const sameReads = (left: readonly NativeInstructionsRead[], right: readonly NativeInstructionsRead[]): boolean =>
  JSON.stringify(left.map((read) => [read.stepId, read.projectId, read.digest])) ===
  JSON.stringify(right.map((read) => [read.stepId, read.projectId, read.digest]));

/**
 * The instruction files, bound to a version's approval (§7.5; security review H2): read when the version is prepared
 * and kept with that one activation, never written then — an agent's `rule enable` prepares, and a declined or lapsed
 * approval changes nothing. After the person's yes, at turn-on, they are read again: any change since is refused
 * (`INSTRUCTIONS_CHANGED`, the approval void); otherwise exactly what was read and named is recorded as approved, in
 * the pointer's own transaction.
 */
export function nativeInstructionsAttachment(deps: NativeInstructionsDeps): RuleActivationAttachment {
  return {
    async prepare(rule): Promise<KeptInstructions | null> {
      if (!startsNativeSessions(rule)) return null;
      return { nativeInstructions: await readApprovalInstructions(rule, deps) };
    },
    async recheck(rule, kept): Promise<void> {
      if (!startsNativeSessions(rule)) return;
      const before = keptReads(kept);
      if (before === null || !sameReads(before, await readApprovalInstructions(rule, deps)))
        throw new CommsError('APPROVAL_VOID', 'the instruction files changed after this approval was prepared', {
          details: { reason: 'INSTRUCTIONS_CHANGED' },
        });
    },
    commit(database, rule, kept, now): void {
      for (const read of keptReads(kept) ?? [])
        NativeSessionStore.approveInstructionsInTransaction(
          database,
          { ruleId: rule.ruleId, ruleVersion: rule.version, ...read },
          now,
        );
    },
  };
}

function flowOf(rule: CanonicalFullRuleDocument): FlowDocumentV1 | undefined {
  return (rule as { readonly flow?: FlowDocumentV1 }).flow;
}

function sessionTargets(rule: CanonicalFullRuleDocument): readonly SessionTargetDocument[] {
  return (rule.targets as readonly unknown[]).filter(
    (target): target is SessionTargetDocument => (target as { kind?: unknown }).kind === 'session',
  );
}

/** A step's kind as §4's table reads it: a deliver to a Linear target is a Linear create. */
function tableKind(rule: CanonicalFullRuleDocument, step: FlowStep): string {
  if (step.kind !== 'deliver') return step.kind;
  const target = (rule.targets as readonly { targetId?: unknown; version?: unknown; kind?: unknown }[]).find(
    (candidate) => candidate.targetId === step.target.targetId && candidate.version === step.target.version,
  );
  return target?.kind === 'linear' ? 'linear-create' : 'deliver';
}

/** Whether a version may start a session: a start step, or a session target that starts one when none is found. */
export function startsNativeSessions(rule: CanonicalFullRuleDocument): boolean {
  const flow = flowOf(rule);
  if (flow !== undefined && Object.values(flow.steps).some((step) => step.kind === 'start-session')) return true;
  return sessionTargets(rule).some((target) => target.ifNone === 'start');
}

/** Whether a version uses native sessions at all: one it may start, or a Find a session step (review, low). */
export function usesNativeSessions(rule: CanonicalFullRuleDocument): boolean {
  const flow = flowOf(rule);
  if (flow !== undefined && Object.values(flow.steps).some((step) => step.kind === 'find-session')) return true;
  return startsNativeSessions(rule);
}

/**
 * An `@` before a name (L2): what Claude Code reads, on a prompt's stdin, as a file to attach. The same test refuses
 * such words when a turn's prompt is built (`buildSessionTurnPrompt`), for a version approved before this check.
 */
const AT_PATH = /@\S/u;

/** The approval-time refusals the document itself carries (§7.10), each with its step or target. */
export function nativeApprovalRefusals(rule: CanonicalFullRuleDocument): readonly NativeApprovalRefusal[] {
  const out: NativeApprovalRefusal[] = [];
  const flow = flowOf(rule);
  const native = usesNativeSessions(rule);
  for (const [stepId, step] of Object.entries(flow?.steps ?? {})) {
    if (step.kind !== 'start-session' && step.kind !== 'find-session') continue;
    if (step.provider !== 'claude') out.push({ step: stepId, reason: 'PROVIDER_NOT_OFFERED' });
    if (step.kind !== 'start-session') continue;
    if ('folder' in step.in || 'lane' in step.in || 'thread' in step.in)
      out.push({ step: stepId, reason: 'NO_CHECKOUT' });
    else if (step.mode === 'acceptEdits' && !('worktree' in step.in))
      out.push({ step: stepId, reason: 'ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE' });
  }
  for (const target of sessionTargets(rule)) {
    const at = `${target.targetId}@${target.version}`;
    if (target.provider !== 'claude') out.push({ step: at, reason: 'PROVIDER_NOT_OFFERED' });
    // A target that may start a session outside a flow has no Make a worktree step: never Edit files.
    if (target.ifNone === 'start' && 'folder' in target.find && target.mode === 'acceptEdits')
      out.push({ step: at, reason: 'ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE' });
    for (const part of target.context) {
      if (!('step' in part)) continue;
      const step = flow?.steps[part.step];
      if (step === undefined || !sessionStepFieldAllowed(tableKind(rule, step), part.field))
        out.push({ step: at, reason: 'CONTEXT_STEP_FIELD' });
    }
    // The person's own words reach a started session's stdin (§4): never an `@` before a name there (L2). A version
    // that reaches none puts them in a lane's item, read through a tool, where an `@` does nothing.
    const words = [
      ...target.context.flatMap((part) => ('text' in part ? [part.text] : [])),
      ...(target.instruction === undefined ? [] : [target.instruction]),
    ];
    if (native && words.some((text) => AT_PATH.test(text))) out.push({ step: at, reason: 'SESSION_TEXT_AT_PATH' });
  }
  return out;
}

const WORDS: Readonly<Record<NativeApprovalRefusal['reason'], string>> = Object.freeze({
  PROVIDER_NOT_OFFERED: 'Codex is not offered for sessions yet',
  ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE: 'Edit files needs a worktree this run makes',
  NO_CHECKOUT: 'a session works in a fresh worktree of a project’s checkout, and there is none here',
  CONTEXT_STEP_FIELD: 'a step output with no pattern Agent Comms passes on',
  SESSION_TEXT_AT_PATH: 'the session’s own words hold an @ before a name, which Claude Code reads as a file to attach',
  SESSIONS_OFF: 'Start sessions is off',
  AI_ACCOUNT_NOT_ENABLED: 'Claude is not enabled for this workspace',
  PROGRAM_UNAVAILABLE: 'Claude Code is not on this Mac where it may be trusted',
  PROGRAM_VERSION_NOT_CHECKED: 'this version of Claude Code has not been checked for sessions',
});

/** `PROGRAM_UNAVAILABLE`'s words when Claude Code is on this Mac, but not where it may be trusted (§9.4). */
const UNTRUSTED_WORDS = 'Claude Code is on this Mac, but not where Agent Comms may trust it';

/**
 * The activation check (§7.10): the document's own refusals, then — for a version that may start a session — this
 * Mac's, in the spec's order. The first refuses, by its closed reason and its step.
 */
export function nativeSessionApprovalCheck(host?: NativeApprovalHost): FlowActivationCheck {
  return async (rule) => {
    const refuse = (refusal: NativeApprovalRefusal): never => {
      throw new EventDomainError(refusal.reason, `${refusal.step}: ${WORDS[refusal.reason]}`, { step: refusal.step });
    };
    const [first] = nativeApprovalRefusals(rule);
    if (first !== undefined) refuse(first);
    if (host === undefined || !usesNativeSessions(rule)) return;
    // Start sessions off refuses any version that uses sessions, a Find-only one too (review, low).
    if (!host.sessionsOn()) refuse({ step: rule.ruleId, reason: 'SESSIONS_OFF' });
    if (!startsNativeSessions(rule)) return;
    // Every account the workflow reads from: each is in a workspace that must have Claude enabled (WS27).
    const accounts = (rule.source as { readonly accountIds?: unknown }).accountIds;
    for (const accountId of Array.isArray(accounts) ? accounts : [])
      if (typeof accountId === 'string' && !host.aiAccountEnabled(accountId))
        refuse({ step: rule.ruleId, reason: 'AI_ACCOUNT_NOT_ENABLED' });
    const program = await host.program();
    if (!program.ok && program.reason === 'PROGRAM_UNAVAILABLE' && program.untrusted === true)
      throw new EventDomainError('PROGRAM_UNAVAILABLE', `${rule.ruleId}: ${UNTRUSTED_WORDS}`, { step: rule.ruleId });
    if (!program.ok) refuse({ step: rule.ruleId, reason: program.reason });
  };
}

/** What the preview's lines are made from: the version's own words, and this Mac's. */
export interface NativePreviewInput {
  /** The AI account's email, as its account shows it; null when this Mac does not know it. */
  readonly account: string | null;
  readonly mode: 'plan' | 'manual' | 'acceptEdits';
  /** The project's name and its worktree root, home shown as `~`. */
  readonly project: string;
  readonly worktreeRoot: string;
  /** The mapped fields by name, each `generate` part (its model and fields) and each `file` part. */
  readonly fields: readonly string[];
  readonly generated: readonly { readonly model: string; readonly from: readonly string[] }[];
  readonly files: readonly string[];
  /** Each step that sends the summary on, by its words: "Close the Linear issue, as its comment". */
  readonly summaryTo: readonly string[];
  /**
   * The project's instruction files, by their paths in the worktree: kept as approved (§7.5), though the session reads
   * none of them, since the person's own sessions in that checkout do.
   */
  readonly instructions: readonly string[];
  readonly sessionsPerHour: number;
  readonly turnsPerHour: number;
  readonly turnMinutes: number;
  /**
   * Who starts it: a start step of a run (the default), or a rule's session target outside a flow (§5.1), which has no
   * run, asks for no reported word and sends no summary on.
   */
  readonly by?: 'run' | 'target' | undefined;
}

/** The lines of §8, in its order, as close as the case allows (the arrows' line, 13, is the workflows preview's own). */
export function nativeSessionPreviewLines(input: NativePreviewInput): readonly string[] {
  const given = [
    ...(input.fields.length === 0 ? [] : [`the fields ${input.fields.join(', ')}`]),
    ...input.generated.map((part) => `what ${part.model} writes from ${part.from.join(', ')}`),
    ...input.files.map((file) => `the file ${file}`),
  ];
  const target = input.by === 'target';
  return Object.freeze([
    `Claude Code, on your Claude subscription${input.account === null ? '' : ` (${input.account})`}. Runs unattended on your subscription.`,
    target
      ? 'Anyone whose message matches this workflow steers it. What they write reaches it as data, and it acts on it within what follows.'
      : 'Anyone whose message matches this workflow steers it. What they write reaches it as data, it acts on it within what follows, and it chooses the word it reports, so which way the workflow goes.',
    `In a fresh worktree of ${input.project} ${target ? 'made for it' : 'this run makes'}, under ${input.worktreeRoot}: committed files only.`,
    `${
      input.mode === 'acceptEdits'
        ? 'It may change any file there, code included: look at its changes before you run, build, push or open that folder in an editor.'
        : 'It changes nothing.'
    } It runs no commands and reaches no web page.`,
    given.length === 0
      ? 'It is given nothing of the message but where to find it.'
      : `It is given ${given.join('; ')}, read through Agent Comms, marked as the sender’s.`,
    target
      ? 'What it writes stays in its session, shown in Active work: nothing sends it on.'
      : `It can write anything it read there into its summary, as the sender asks. The summary is kept with the run, shown in Active work${
          input.summaryTo.length === 0 ? '.' : `, and sent to ${input.summaryTo.join('; ')}.`
        }`,
    // Under `--restricted` Claude Code reads no instruction file, the worktree's own neither (live checks of 2026-11-27):
    // the project's are kept as approved all the same, since the person's own sessions in that checkout read them.
    `It reads no instruction files: not the project’s, not yours in ~/.claude.${
      input.instructions.length === 0
        ? ''
        : ` A change to the project’s (${input.instructions.join(', ')}) needs this approval again, as your own sessions there read them.`
    }`,
    'Nothing else from Agent Comms, and it sends nothing. Your MCP servers, hooks and plugins are off.',
    `At most ${input.sessionsPerHour} sessions and ${input.turnsPerHour} turns an hour; each turn up to ${input.turnMinutes} minutes.`,
    'The message stays in Claude Code’s own record of the session after Agent Comms deletes its copy, until you delete it or Claude Code’s cleanup does (30 days).',
    'Opening it hands it to you, with all your tools, starting in Plan mode.',
    `On Claude Code ${NATIVE_SESSION_CHECKED.claude.join(', ')}.`,
  ]);
}

/** The approval view's part for the sessions a version starts (§8, §9.2): each start step's lines, in §8's order. */
export interface NativeSessionsPreviewV1 {
  readonly steps: readonly { readonly step: string; readonly lines: readonly string[] }[];
}

/**
 * The §8 lines for a version's approval view (§9.2, The session it starts; review M3), from its document, what its
 * activation read of the instruction files when it was prepared (`nativeInstructionsAttachment`) and this Mac's
 * limits: for each start step, who and on what, who steers it, where, what it may change, what it is given, where its
 * summary goes, what it reads, what it does not get, its limits, its record, the handover and the version. Undefined
 * for a version that starts no session.
 */
export function nativeSessionsPreviewFor(input: {
  readonly document: ActivationDocumentV1;
  readonly kept: unknown;
  readonly limits: { readonly turnsPerWorkflowHour: number; readonly turnMinutes: number };
  readonly home: string;
  /** The projects as they are now, for a session target outside a flow: its project's name and worktree root. */
  readonly project?: ((projectId: string) => ProjectV1 | null) | undefined;
}): NativeSessionsPreviewV1 | undefined {
  if (input.document.kind !== 'rule') return undefined;
  const rule = input.document.rule;
  const flow = flowOf(rule);
  const shown = (path: string) =>
    path === input.home || path.startsWith(`${input.home}/`) ? `~${path.slice(input.home.length)}` : path;
  const reads = keptReads(input.kept) ?? [];
  if (flow === undefined) return targetPreview(input, rule, reads, shown);
  if (!startsNativeSessions(rule)) return undefined;
  // What it is given: the parts of the session targets a flow's deliver step gives the session it chose.
  const parts = sessionTargets(rule)
    .filter((target) => 'flow' in target.find)
    .flatMap((target) => target.context);
  const fields = [...new Set(parts.flatMap((part) => ('fields' in part ? part.fields : [])))];
  const generated = parts.flatMap((part) =>
    'generate' in part ? [{ model: part.generate.model, from: part.generate.from }] : [],
  );
  const files = parts.flatMap((part) => ('file' in part ? [part.file] : []));
  // Where a summary goes: a Linear change's comment that names one, the only place checkFlow lets a session's summary
  // stand, and the only one its hold checks (second security review, L6). A Raise step's fields are the message's
  // mapped fields, never a summary, so a raised event is never named here.
  const summaryTo: string[] = [];
  for (const [stepId, step] of Object.entries(flow.steps)) {
    if (step.kind === 'deliver') {
      const target = (rule.targets as readonly unknown[]).find(
        (candidate) =>
          (candidate as { targetId?: unknown }).targetId === step.target.targetId &&
          (candidate as { version?: unknown }).version === step.target.version,
      ) as LinearChangeTargetDocument | undefined;
      if (
        (target as { kind?: unknown } | undefined)?.kind === 'linear-change' &&
        linearChangeSlots(target as LinearChangeTargetDocument).some((slot) => /^steps\.[^.]+\.summary$/u.test(slot))
      )
        summaryTo.push(`the Linear issue the ${stepId} step changes, as its comment`);
    }
  }
  const steps: { step: string; lines: readonly string[] }[] = [];
  for (const [stepId, step] of Object.entries(flow.steps)) {
    if (step.kind !== 'start-session') continue;
    let route: string | null = null;
    if ('project' in step.in) route = step.in.project;
    else if ('worktree' in step.in) {
      const tree = flow.steps[step.in.worktree];
      route = tree?.kind === 'worktree' ? tree.project : null;
    }
    const routeStep = route === null ? undefined : flow.steps[route];
    const candidates = routeStep?.kind === 'route' ? routeStep.candidates : [];
    const names = [...new Set(candidates.map((candidate) => candidate.name))];
    const roots = [
      ...new Set(
        candidates.flatMap((candidate) => {
          const root =
            candidate.worktreeRoot ?? (candidate.folders[0] === undefined ? null : `${candidate.folders[0]}-wt`);
          return root === null ? [] : [shown(root)];
        }),
      ),
    ];
    const instructions = [...new Set(reads.filter((read) => read.stepId === stepId).flatMap((read) => read.files))];
    steps.push({
      step: stepId,
      lines: nativeSessionPreviewLines({
        account: null,
        mode: step.mode,
        project: names.length === 0 ? 'the project it is routed to' : names.join(' or '),
        worktreeRoot: roots.length === 0 ? 'its worktree folder' : roots.join(' or '),
        fields,
        generated,
        files,
        summaryTo,
        instructions: instructions.sort(),
        sessionsPerHour: flow.limits.sessionsPerHour,
        turnsPerHour: input.limits.turnsPerWorkflowHour,
        turnMinutes: input.limits.turnMinutes,
      }),
    });
  }
  return steps.length === 0 ? undefined : { steps };
}

/**
 * §8's lines for each session target of a workflow without a flow that starts its own sessions (§5.1), by its
 * `targetId@version`: what its activation read when it was prepared names its project, worktree root and instruction
 * files; its own context parts are what it is given; its limits are the version's defaults. Undefined when it has none.
 */
function targetPreview(
  input: Parameters<typeof nativeSessionsPreviewFor>[0],
  rule: CanonicalFullRuleDocument,
  reads: readonly NativeInstructionsRead[],
  shown: (path: string) => string,
): NativeSessionsPreviewV1 | undefined {
  const steps: { step: string; lines: readonly string[] }[] = [];
  for (const target of sessionTargetsStarting(rule)) {
    const read = reads.find((each) => each.stepId === targetSessionKey(target));
    const project = read === undefined ? null : (input.project?.(read.projectId) ?? null);
    const checkout =
      read?.checkout === undefined
        ? undefined
        : project?.folders.find((folder) => folder.kind === 'checkout' && folder.folder === read.checkout);
    const root = checkout === undefined ? null : worktreeRootOf(checkout);
    const parts = target.context;
    steps.push({
      step: `${target.targetId}@${target.version}`,
      lines: nativeSessionPreviewLines({
        account: null,
        mode: target.mode,
        project: project?.name ?? 'the project its folder is in',
        worktreeRoot: root === null ? 'its worktree folder' : shown(root),
        fields: [...new Set(parts.flatMap((part) => ('fields' in part ? part.fields : [])))],
        generated: parts.flatMap((part) =>
          'generate' in part ? [{ model: part.generate.model, from: part.generate.from }] : [],
        ),
        files: parts.flatMap((part) => ('file' in part ? [part.file] : [])),
        summaryTo: [],
        instructions: [...(read?.files ?? [])].sort(),
        sessionsPerHour: FLOW_LIMIT_DEFAULTS.sessionsPerHour,
        turnsPerHour: input.limits.turnsPerWorkflowHour,
        turnMinutes: input.limits.turnMinutes,
        by: 'target',
      }),
    });
  }
  return steps.length === 0 ? undefined : { steps };
}
