import { lstat, mkdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { FlowStep } from '@agentcomms/events';
import type { NativeSessionMode } from '../../../domain/native-session.ts';
import type { ProjectV1 } from '../../../domain/projects.ts';
import { isInside } from '../../agent-sessions.ts';
import type { GitRunner } from '../../git.ts';
import {
  hooksFolders,
  instructionFiles,
  instructionsDigest,
  linkOutside,
  walkDigests,
  walkedFiles,
  walkGuardedFolders,
  walkWorktree,
} from '../../native-session-walk.ts';
import type { NativeSessionStore } from '../../native-sessions.ts';
import type { Output, RunMessage, StepContext, StepExecutor, StepResult } from '../contracts.ts';
import { candidateChanged } from './route.ts';
import { chosenCandidate, madeWorktree } from './session-place.ts';
import { gated, isRealFolder, worktreesOf } from './worktree.ts';

/*
 * Start a session, natively (design 2026-11-21 §5.1): it makes the session's record, its worktree and its first walk,
 * and starts no turn — the first delivery to it runs its first turn, so a run that never delivers costs nothing.
 *
 * Checks, in order, each a closed refusal (§7.10): Start sessions is on (`SESSIONS_OFF`); the provider is Claude Code
 * (`PROVIDER_NOT_OFFERED`); the place resolves to a project with a checkout (`NO_PROJECT`, `PROJECT_CHANGED`,
 * `NO_CHECKOUT`, `NO_WORKTREE`); `acceptEdits` only in a branch worktree a Make a worktree step of this run made (W6);
 * the folder rules of §7.5 (`SESSION_FOLDER_HOME`, `AGENT_COMMS_FOLDER`, `OUTSIDE_ALLOWED_ROOTS`, `WALL_CROSSED`); the
 * AI account enabled for the workspace (`AI_ACCOUNT_NOT_ENABLED`); the program and its version (`PROGRAM_UNAVAILABLE`,
 * `PROGRAM_VERSION_NOT_CHECKED`); the limits, which hold the step and never drop it; the fence.
 *
 * Its worktree: Edit files works in the Make a worktree step's branch worktree. Plan only and Ask first get one this
 * step makes: `git worktree add --no-checkout --detach <path> <commit>` and then a checkout, through the worktree
 * step's git runner and gate (hooks off, every program key overridden, `REPO_CONFIG_UNSAFE`, the jail and the realpath
 * check), `<commit>` the one the checkout's `HEAD` names now, `<path>` the project's worktree root and `ns-<run, 8
 * characters>`. It counts against `worktreesPerDay`. Then the worktree is walked (§7.2, `FOLDER_TOO_LARGE` past 50,000
 * entries; `REPO_LINK_DENIED` for a committed link to a secret or something that runs, or out of it to a secret, a link
 * inside `.claude` or `.git` skipped and what it leads to inside guarded, decision 7, and one out of it allowed, as is
 * one that leads nowhere whose words stay inside, where they lead guarded, decision 7b), the folders `core.hooksPath`
 * names inside it guarded (`REPO_CONFIG_UNREADABLE` when git's config cannot be read), and its instruction files hashed
 * (§7.5; `INSTRUCTIONS_LINK` when one is, or is reached through, a link).
 *
 * Once per step per run (W8): the record is written before anything runs, keyed by run and step, and a retry adopts it.
 * The outcome is `started`, with the record's id as `session`; or `refused` with its reason.
 */

export interface NativeStartDeps {
  readonly sessions: NativeSessionStore;
  readonly git: GitRunner;
  readonly project: (projectId: string) => ProjectV1 | null;
  /** The workspace an account belongs to, by its word; null when it is in none. */
  readonly workspaceOf: (accountId: string) => string | null;
  /** The folders a session may work in: the person's own list (no Claude Stream for now §2). */
  readonly sessionRoots: () => Promise<readonly string[]>;
  /** Every folder kept from sessions: Agent Comms' own, Downloads, `~/.claude`, `~/.codex`. */
  readonly keptOutFolders: () => Promise<readonly string[]>;
  readonly sessionFolderProblem: (folder: string) => Promise<'home' | 'agent-comms' | null>;
  /** Whether the AI account `claude` is enabled for the workspace (WS27). */
  readonly aiAccountEnabled: (workspace: string) => boolean;
  /** The program and its version, as a turn would find it (`NativeSessionRunner.check`). */
  readonly program: (
    roots: readonly string[],
  ) => Promise<
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: 'PROGRAM_UNAVAILABLE' | 'PROGRAM_VERSION_NOT_CHECKED' }
  >;
  /** The home the instruction files' `@~/` resolves against. */
  readonly home: string;
}

type StartStep = Extract<FlowStep, { kind: 'start-session' }>;

function refused(step: StartStep, refusal: string): StepResult {
  const output: Output = { session: null, provider: step.provider, mode: step.mode, refusal };
  return { kind: 'settled', outcome: 'refused', output };
}

function started(step: StartStep, session: string): StepResult {
  const output: Output = { session, provider: step.provider, mode: step.mode, refusal: null };
  return { kind: 'settled', outcome: 'started', output };
}

/**
 * Where the session will work: a branch worktree this run made, or a detached one made in a checkout under its
 * project's worktree root.
 */
export type NativeStartPlace =
  | { readonly kind: 'branch'; readonly worktree: string; readonly checkout: string; readonly project: ProjectV1 }
  | { readonly kind: 'detached'; readonly root: string; readonly checkout: string; readonly project: ProjectV1 }
  | { readonly kind: 'refused'; readonly why: string };
type Where = NativeStartPlace;

async function placeOf(ctx: StepContext, deps: NativeStartDeps, step: StartStep): Promise<Where> {
  const place = step.in;
  if ('worktree' in place) {
    const made = madeWorktree(ctx, place.worktree);
    const tree = ctx.rule.flow?.steps[place.worktree];
    if (made === null || tree?.kind !== 'worktree') return { kind: 'refused', why: 'NO_WORKTREE' };
    const candidate = chosenCandidate(ctx, tree.project);
    const project = candidate === null ? null : deps.project(candidate.projectId);
    if (candidate === null || project === null) return { kind: 'refused', why: 'NO_PROJECT' };
    if (candidateChanged(candidate, project)) return { kind: 'refused', why: 'PROJECT_CHANGED' };
    const checkout = project.folders.find(
      (folder) => folder.kind === 'checkout' && candidate.folders.includes(folder.folder),
    );
    if (checkout === undefined) return { kind: 'refused', why: 'NO_CHECKOUT' };
    return { kind: 'branch', worktree: made, checkout: checkout.folder, project };
  }
  if (!('project' in place)) return { kind: 'refused', why: 'NO_CHECKOUT' };
  const candidate = chosenCandidate(ctx, place.project);
  const project = candidate === null ? null : deps.project(candidate.projectId);
  if (candidate === null || project === null) return { kind: 'refused', why: 'NO_PROJECT' };
  if (candidateChanged(candidate, project)) return { kind: 'refused', why: 'PROJECT_CHANGED' };
  const checkout = project.folders.find(
    (folder) => folder.kind === 'checkout' && candidate.folders.includes(folder.folder),
  );
  if (checkout === undefined) return { kind: 'refused', why: 'NO_CHECKOUT' };
  return {
    kind: 'detached',
    root: candidate.worktreeRoot ?? `${checkout.folder}-wt`,
    checkout: checkout.folder,
    project,
  };
}

/** The §7.5 folder rules for a folder a session works in, or under which its worktree is made: a refusal, or null. */
async function folderRefusal(deps: NativeStartDeps, folder: string): Promise<string | null> {
  const problem = await deps.sessionFolderProblem(folder);
  if (problem !== null) return problem === 'home' ? 'SESSION_FOLDER_HOME' : 'AGENT_COMMS_FOLDER';
  const kept = await deps.keptOutFolders();
  if (kept.some((other) => isInside(folder, other) || isInside(other, folder))) return 'AGENT_COMMS_FOLDER';
  const roots = await deps.sessionRoots();
  if (!roots.some((root) => isInside(folder, root))) return 'OUTSIDE_ALLOWED_ROOTS';
  return null;
}

/**
 * The detached worktree (§5.1): made at `path` from the commit `HEAD` names now, then checked out, through the gate; or
 * adopted when an earlier attempt made it. The checkout must be a real folder at its path (`CHECKOUT_MOVED`). Null on
 * success, else the refusal.
 */
async function detached(git: GitRunner, checkout: string, root: string, path: string): Promise<string | null> {
  // The checkout a real folder at its own path first, as Make a worktree asks (second security review, L5): git
  // follows a link put where it was, and would make the worktree of whatever it leads to.
  if (!(await isRealFolder(checkout))) return 'CHECKOUT_MOVED';
  const unsafe = await gated(git, checkout);
  if (unsafe !== null) return unsafe.code;
  const listed = await worktreesOf(git, checkout);
  if (!listed.some((entry) => entry.path === path)) {
    const head = await git.run(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], checkout);
    const commit = head.stdout.trim();
    if (head.code !== 0 || !/^[0-9a-f]{40,64}$/u.test(commit)) return 'GIT_FAILED';
    if ((await lstat(root).catch(() => undefined)) === undefined) await mkdir(root).catch(() => undefined);
    if (!(await isRealFolder(root))) return 'ROOT_NOT_REAL';
    const add = await git.run(['worktree', 'add', '--no-checkout', '--detach', path, commit], checkout);
    if (add.code !== 0) return 'GIT_FAILED';
  }
  if (!(await isRealFolder(path))) {
    if ((await gated(git, checkout, path)) === null) await git.run(['worktree', 'remove', path], checkout);
    return 'PATH_NOT_REAL';
  }
  // The gate again, in the new worktree, before the checkout would run any filter its config names.
  const again = await gated(git, path);
  if (again !== null) return again.code;
  const checkedOut = await git.run(['checkout', '--quiet'], path);
  return checkedOut.code === 0 ? null : 'GIT_FAILED';
}

/**
 * What starting one session needs (§5.1), from a start step or from a rule's session target outside a flow, which passes
 * the same checks and makes the same detached worktree: the keys its record is kept under (W8: a run and its step, or
 * the delivery that started it and the target's key), the version, the account, the provider and mode, where it works,
 * the 8 characters its own worktree is named by (`ns-<name>`), the message it is about, and its caller's charge and fence.
 */
export interface NativeStartRequest {
  readonly runId: string;
  readonly stepId: string;
  readonly ruleId: string;
  readonly ruleVersion: number;
  readonly channel: string;
  readonly accountId: string;
  readonly provider: string;
  readonly mode: NativeSessionMode;
  readonly place: () => Promise<NativeStartPlace>;
  readonly name: string;
  readonly message: () => Promise<RunMessage | null>;
  readonly charge: (kind: 'worktree' | 'session-start') => { ok: true } | { ok: false; until: number };
  readonly fence: () => Promise<void>;
  readonly now: () => number;
}

/** How a start came out: the session's record, a closed refusal (§7.10), or a limit that holds it until `until`. */
export type NativeStartAnswer =
  | { readonly kind: 'started'; readonly session: string }
  | { readonly kind: 'refused'; readonly refusal: string }
  | { readonly kind: 'wait'; readonly until: number };

/**
 * Starts one session (§5.1), with every check in the spec's order and the record written before anything runs; a retry
 * adopts what an earlier attempt recorded (W8). It starts no turn.
 */
export async function startNativeSession(
  request: NativeStartRequest,
  deps: NativeStartDeps,
): Promise<NativeStartAnswer> {
  const refuse = (refusal: string): NativeStartAnswer => ({ kind: 'refused', refusal });
  const now = request.now();
  // A retry adopts what an earlier attempt recorded (W8).
  const earlier = deps.sessions.sessionOf(request.runId, request.stepId);
  if (earlier?.state === 'refused') return refuse(earlier.reason ?? 'REFUSED');
  if (earlier?.state === 'ready' || earlier?.state === 'handed-over') return { kind: 'started', session: earlier.id };

  if (!deps.sessions.settings().on) return refuse('SESSIONS_OFF');
  if (request.provider !== 'claude') return refuse('PROVIDER_NOT_OFFERED');
  const where = await request.place();
  if (where.kind === 'refused') return refuse(where.why);
  if (request.mode === 'acceptEdits' && where.kind !== 'branch') return refuse('ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE');
  const workspace = deps.workspaceOf(request.accountId);
  if (workspace === null || where.project.tenant !== workspace) return refuse('WALL_CROSSED');
  const path = where.kind === 'branch' ? where.worktree : join(where.root, `ns-${request.name}`);
  const folder = where.kind === 'branch' ? path : where.root;
  if (where.kind === 'detached' && (dirname(path) !== where.root || basename(path).length === 0))
    return refuse('NO_WORKTREE');
  const problem = await folderRefusal(deps, folder);
  if (problem !== null) return refuse(problem);
  if (!deps.aiAccountEnabled(workspace)) return refuse('AI_ACCOUNT_NOT_ENABLED');
  const program = await deps.program(await deps.sessionRoots());
  if (!program.ok) return refuse(program.reason);

  // The limits hold the step; they never drop it.
  if (earlier === null && where.kind === 'detached') {
    const charged = request.charge('worktree');
    if (!charged.ok) return { kind: 'wait', until: charged.until };
  }
  if (earlier === null) {
    const charged = request.charge('session-start');
    if (!charged.ok) return { kind: 'wait', until: charged.until };
  }
  await request.fence();

  const message = await request.message();
  const sender = message?.sender ?? null;
  const record =
    earlier ??
    deps.sessions.recordSession(
      {
        runId: request.runId,
        stepId: request.stepId,
        ruleId: request.ruleId,
        ruleVersion: request.ruleVersion,
        accountId: request.accountId,
        workspace,
        projectId: where.project.projectId,
        checkout: where.checkout,
        worktree: path,
        worktreeKind: where.kind,
        mode: request.mode,
        threadKey:
          message?.thread === null || message === null
            ? null
            : `${request.channel}/${request.accountId}/${message.thread}`,
        senderHash: sender === null ? null : await deps.sessions.senderHash(sender.id),
        senderVerified: sender?.verified === true,
      },
      now,
    );
  const fail = (why: string) => {
    deps.sessions.sessionEnded(record.id, 'refused', why, request.now());
    return refuse(why);
  };
  if (where.kind === 'detached') {
    const made = await detached(deps.git, where.checkout, where.root, path);
    if (made !== null) return fail(made);
  }
  const walked = await walkWorktree(path);
  if (walked.kind === 'too-large') return fail('FOLDER_TOO_LARGE');
  // The folders git runs hooks from inside the worktree (`core.hooksPath`, L4), through the gated runner: guarded.
  const hooks = await hooksFolders(deps.git, path, deps.home);
  if (hooks === null) return fail('REPO_CONFIG_UNREADABLE');
  // A committed link to a secret or something that runs (L4), or out of the worktree to a secret (decision 7b), or an
  // instruction file that is or goes through one (M5); a link inside a folder a session never opens is skipped
  // (decision 7).
  const outside = await linkOutside(path, walked.snapshot, hooks);
  if (outside !== null) return fail(outside);
  const instructions = await instructionFiles({ root: path, home: deps.home, ...walkedFiles(path, walked.snapshot) });
  if (instructions.links.length > 0) return fail('INSTRUCTIONS_LINK');
  // Guarded with the hooks folders: where each link in such a folder leads inside the worktree (decision 7), and where
  // each other that leads nowhere would (decision 7b).
  const guarded = await walkGuardedFolders(path, walked.snapshot, hooks);
  // The instruction files are the ones this version was approved against, for this project (§7.5): a change, or a
  // new one, is a loosening, refused until the person approves the version again.
  const approved = deps.sessions.approvedInstructions(
    request.ruleId,
    request.ruleVersion,
    request.stepId,
    where.project.projectId,
  );
  if (approved !== instructionsDigest(instructions)) return fail('INSTRUCTIONS_CHANGED');
  const digests = walkDigests(walked.snapshot, guarded);
  deps.sessions.sessionReady(
    record.id,
    { walkAll: digests.all, walkGuarded: digests.guarded, instructions: instructionsDigest(instructions) },
    request.now(),
  );
  return { kind: 'started', session: record.id };
}

async function start(ctx: StepContext, deps: NativeStartDeps): Promise<StepResult> {
  const step = ctx.step;
  if (step.kind !== 'start-session') return { kind: 'failed', code: 'STEP_KIND' };
  const answer = await startNativeSession(
    {
      runId: ctx.run.id,
      stepId: ctx.stepId,
      ruleId: ctx.rule.ruleId,
      ruleVersion: ctx.rule.version,
      channel: ctx.rule.source.channel,
      accountId: ctx.run.accountId,
      provider: step.provider,
      mode: step.mode,
      place: () => placeOf(ctx, deps, step),
      name: ctx.run.id.slice(4, 12),
      message: async () => (await ctx.message?.()) ?? null,
      charge: (kind) => ctx.charge(kind),
      fence: () => ctx.fence(),
      now: () => ctx.now(),
    },
    deps,
  );
  if (answer.kind === 'wait') return { kind: 'wait', wait: 'limit', key: null, wakeAt: answer.until };
  return answer.kind === 'started' ? started(step, answer.session) : refused(step, answer.refusal);
}

/** The native start-session step's executor. */
export function createNativeStartSessionExecutor(deps: NativeStartDeps): StepExecutor<'start-session'> {
  return { kind: 'start-session', run: (ctx) => start(ctx, deps), resume: (ctx) => start(ctx, deps) };
}
