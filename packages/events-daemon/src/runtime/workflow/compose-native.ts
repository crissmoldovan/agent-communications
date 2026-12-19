import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  aiAccountEnabledIn,
  type Config,
  isTakeChannel,
  launcherPaths,
  parseConfig,
  type TakeStore,
  type TranscriptTail,
  tenantOfAccountId,
} from '@agentcomms/core';
import type { FlowDocumentV1 } from '@agentcomms/events';
import { isTargetSessionKey, type NativeSessionServer } from '../../domain/native-session.ts';
import type { ProjectV1 } from '../../domain/projects.ts';
import type { EventDatabase } from '../../store/database.ts';
import type { RuleActivationAttachment } from '../activations.ts';
import { isInside } from '../agent-sessions.ts';
import type { GitRunner } from '../git.ts';
import {
  type NativeProgramV1,
  nativeProgramRows,
  UNDER_TEST_CHECK,
  underTestWithoutRealHome,
} from '../native-programs.ts';
import { type NativeHandOverResult, readStartedTranscript } from '../native-session-control.ts';
import { endIdleSessions } from '../native-session-ender.ts';
import { handOverNativeSession, type NativeHandOverDeps } from '../native-session-handover.ts';
import { NativeSessionRunner, nativeRuntimeRoot } from '../native-session-runner.ts';
import { NativeSessionService } from '../native-session-service.ts';
import { hooksFolders } from '../native-session-walk.ts';
import { NativeSessionStore } from '../native-sessions.ts';
import { NativeTurns } from '../native-turns.ts';
import { worktreeRootOf } from '../project-holders.ts';
import type { ProjectionCipher } from '../projections.ts';
import { readProject } from '../projects.ts';
import type { FlowActivationCheck, StepContext, StepExecutor } from './contracts.ts';
import { nativeInstructionsAttachment, nativeSessionApprovalCheck } from './native-session-approval.ts';
import { type NativeTargetRequest, nativeTargetSession, targetPlace } from './native-session-target.ts';
import { createNativeFindSessionExecutor } from './steps/native-find-session.ts';
import { createNativeStartSessionExecutor } from './steps/native-start-session.ts';
import { createNativeWaitExecutor } from './steps/native-wait.ts';
import { heldSummaryText } from './summary-hold.ts';

/*
 * Native sessions, composed once for the owner (design 2026-11-21): the store, the runner, the turns, the lane and pump,
 * the three step executors, the approval check and the dispatcher's port. Everything a started session's turn reaches
 * goes through here, so the owner wires one thing.
 */

/** What the owner gives native sessions: its database and cipher, its git runner, its folders and its clock. */
export interface NativeCompositionDeps {
  readonly store: EventDatabase;
  readonly cipher: ProjectionCipher;
  readonly git: GitRunner;
  readonly sessions: {
    sessionRoots(): Promise<readonly string[]>;
    keptOutFolders(): Promise<readonly string[]>;
    sessionFolderProblem(folder: string): Promise<'home' | 'agent-comms' | null>;
  };
  /** The person's configuration file, read at each use: which workspace an account is in, and its AI accounts. */
  readonly configPath: string;
  /** Agent Comms' data folder, where the event service's launcher is (`<data>/launch/events-daemon`). */
  readonly dataDir: string;
  /** The event service's state folder: the session-mode server reaches this owner there. */
  readonly stateDir: string;
  readonly home: string;
  /** Marks the run's waits on a turn's end or a free session over (`RelayWaits.over`). */
  readonly over: (kind: 'turn-end' | 'session-idle', key: string) => void;
  /**
   * Core's take store, opened on core's state folder: who took an earlier message of a run's thread, for a Find in this
   * conversation (§5.2, W36). Without one, nobody did.
   */
  readonly takes?: Pick<TakeStore, 'threadHolder'> | undefined;
  /** WS36: a handed-over session's messages recorded as handed to it (`TakeOffers.handOffToStartedSession`). */
  readonly handOff?: NativeHandOverDeps['handOff'];
  /** Told after a hand-over leaves items in Waiting for you. */
  readonly onAppended?: (() => void) | undefined;
  readonly now: () => number;
  /** Test seams: the runner, and where turns' runtime folders are. */
  readonly runner?: NativeSessionRunner | undefined;
  readonly runtimeRoot?: string | undefined;
  /** Test seam: what Settings says of the programs (§9.4), with no program asked. */
  readonly programs?: (() => Promise<readonly NativeProgramV1[]>) | undefined;
}

export interface NativeComposition {
  readonly sessions: NativeSessionStore;
  readonly service: NativeSessionService;
  readonly start: StepExecutor<'start-session'>;
  readonly find: StepExecutor<'find-session'>;
  readonly wait: (fallback: StepExecutor<'wait'>) => StepExecutor<'wait'>;
  readonly approvalCheck: FlowActivationCheck;
  /** The instruction files, read when a version is prepared and recorded only once it is approved (§7.5, H2). */
  readonly instructions: RuleActivationAttachment;
  readonly dispatcher: {
    readonly sessionOf: (deliveryId: string) => string | null;
    readonly workspaceOf: (sessionId: string) => string | null;
    readonly handOff: NativeSessionService['handOff'];
    /** A rule's session target that starts its own sessions, outside a flow (§5.1): the session its delivery goes to. */
    readonly target: (request: NativeTargetRequest) => ReturnType<typeof nativeTargetSession>;
  };
  /** The checked program's path, for a handover's command; null when none may be trusted (§6.1). */
  readonly program: () => Promise<string | null>;
  /** The same, or why there is none, for a hand-over's check (§6.1, §7.6): what Open session asks before it hands over. */
  readonly programCheck: () => Promise<
    | { readonly ok: true; readonly program: string }
    | { readonly ok: false; readonly reason: 'PROGRAM_UNAVAILABLE' | 'PROGRAM_VERSION_NOT_CHECKED' }
  >;
  /** The text a held summary holds, by its run and step (§5.3): what Release would send (`heldSummaryText`). */
  readonly heldSummary: (runId: string, stepId: string) => Promise<string | null>;
  /** Settings' programs (§9.4): Claude Code's version, sign-in and status, and Codex not offered. */
  readonly programs: () => Promise<readonly NativeProgramV1[]>;
  /** Hands a session over with every step of §6.3: marked, its waiting turns Waiting for you, its hand-off recorded. */
  readonly handOver: (sessionId: string) => Promise<NativeHandOverResult>;
  /** A started session's transcript's tail, for `session show` (§10): read as `activity transcript` reads one. */
  readonly transcript: (sessionId: string, worktree: string, boundary: string) => Promise<TranscriptTail>;
  /** On the owner's start: running turns recorded stopped, then the pump, and the hourly end of idle records. */
  readonly begin: () => Promise<void>;
  readonly close: () => void;
}

function configNow(path: string): Config | null {
  try {
    return parseConfig(readFileSync(path, 'utf8'), path);
  } catch {
    return null;
  }
}

/** The folder Claude Code keeps a project's sessions and memory in: its path with every non-alphanumeric a `-`. */
function claudeProject(home: string, folder: string): string {
  return join(home, '.claude', 'projects', folder.replace(/[^A-Za-z0-9]/gu, '-'));
}

/**
 * The session that took an earlier message of this run's thread (§5.2, W36), by core's take store: its Claude Code
 * session id, for a Find in this conversation, which finds it `watched`. As the relay's Find (security review of 0.36.0,
 * M2), only where that session worked is a folder a session may work in, outside Agent Comms' own and not the home
 * folder; the folder is compared, never kept. A take store that cannot be read names no one.
 */
export function threadTakerOf(deps: {
  readonly takes: Pick<TakeStore, 'threadHolder'> | undefined;
  readonly sessionRoots: () => Promise<readonly string[]>;
  readonly keptOutFolders: () => Promise<readonly string[]>;
  readonly sessionFolderProblem: (folder: string) => Promise<'home' | 'agent-comms' | null>;
}): (ctx: StepContext) => Promise<string | null> {
  return async (ctx) => {
    const channel = ctx.rule.source.channel;
    if (deps.takes === undefined || !isTakeChannel(channel)) return null;
    const message = (await ctx.message?.()) ?? null;
    if (message === null || message.thread === null) return null;
    const accountId = ctx.run.accountId;
    let holder: { readonly sessionId: string; readonly folder: string | null } | null;
    try {
      holder = await deps.takes.threadHolder({
        channel,
        accountId,
        thread: message.thread,
        except: { channel, accountId, id: message.id },
      });
    } catch {
      return null;
    }
    const where = holder?.folder ?? null;
    if (holder === null || where === null) return null;
    const roots = await deps.sessionRoots();
    const kept = await deps.keptOutFolders();
    if (
      !roots.some((root) => isInside(where, root)) ||
      kept.some((folder) => isInside(where, folder) || isInside(folder, where)) ||
      (await deps.sessionFolderProblem(where)) !== null
    )
      return null;
    return holder.sessionId;
  };
}

/**
 * The worktree root a version names for a started session's project (§5.1, §7.5): the route candidate's of the start
 * step — through its Make a worktree step for Edit files — whose folders hold the session's checkout, else
 * `<checkout>-wt`. Null when the version names no such candidate: the session is past the wall.
 */
export function sessionWorktreeRoot(
  flow: FlowDocumentV1 | undefined,
  session: { readonly stepId: string; readonly projectId: string; readonly checkout: string },
): string | null {
  const step = flow?.steps[session.stepId];
  if (step?.kind !== 'start-session') return null;
  let route: string | null = null;
  if ('project' in step.in) route = step.in.project;
  else if ('worktree' in step.in) {
    const tree = flow?.steps[step.in.worktree];
    route = tree?.kind === 'worktree' ? tree.project : null;
  }
  const routeStep = route === null ? undefined : flow?.steps[route];
  if (routeStep?.kind !== 'route') return null;
  const candidate = routeStep.candidates.find(
    (entry) => entry.projectId === session.projectId && entry.folders.includes(session.checkout),
  );
  return candidate === undefined ? null : (candidate.worktreeRoot ?? `${session.checkout}-wt`);
}

/**
 * The worktree root a rule's session target's session works under (§5.1, §7.5): where its project's checkout makes its
 * worktrees as the project says now, the root its first turn was made under. Null when the checkout is no longer the
 * project's, or makes none: the session is past the wall.
 */
export function targetWorktreeRoot(project: ProjectV1, checkout: string): string | null {
  const folder = project.folders.find((each) => each.kind === 'checkout' && each.folder === checkout);
  return folder === undefined ? null : worktreeRootOf(folder);
}

/** A version's flow, as its immutable document holds it; undefined when it has none or cannot be read. */
function flowOfVersion(
  database: EventDatabase['database'],
  ruleId: string,
  version: number,
): FlowDocumentV1 | undefined {
  const row = database
    .prepare('SELECT document FROM rule_versions WHERE rule_id = ? AND version = ?')
    .get(ruleId, version) as { document: string } | undefined;
  if (row === undefined) return undefined;
  try {
    return (JSON.parse(row.document) as { readonly flow?: FlowDocumentV1 }).flow;
  } catch {
    return undefined;
  }
}

export function composeNativeSessions(deps: NativeCompositionDeps): NativeComposition {
  const sessions = new NativeSessionStore(deps.store, deps.cipher);
  const runner = deps.runner ?? new NativeSessionRunner();
  const handOver = (sessionId: string): Promise<NativeHandOverResult> =>
    handOverNativeSession(
      {
        store: deps.store,
        cipher: deps.cipher,
        sessions,
        handOff: deps.handOff,
        onAppended: deps.onAppended,
        now: deps.now,
      },
      sessionId,
    );
  const workspaceOfAccount = (accountId: string): string | null => {
    const config = configNow(deps.configPath);
    return config === null ? null : tenantOfAccountId(config, accountId);
  };
  const aiEnabled = (workspace: string): boolean => {
    const config = configNow(deps.configPath);
    return config !== null && aiAccountEnabledIn(config, 'claude', workspace);
  };
  const project = (projectId: string) => readProject(deps.store.database, projectId);
  const server: NativeSessionServer = {
    command: launcherPaths(deps.dataDir, 'events-daemon').launcher,
    args: ['--state-dir', deps.stateDir, 'mcp', '--session'],
  };
  const turns = new NativeTurns({
    sessions,
    runner,
    // A per-user folder of this user's own temporary one — never /tmp, where another user could make it first — made
    // and checked at each level before every turn (M4).
    place: { runtimeRoot: deps.runtimeRoot ?? nativeRuntimeRoot(process.getuid?.() ?? -1), server },
    home: deps.home,
    sessionRoots: () => deps.sessions.sessionRoots(),
    keptOutFolders: () => deps.sessions.keptOutFolders(),
    // The wall, before every turn (review M2): the project as it is now, and the root its version names.
    projectNow: (session) => {
      const now = project(session.projectId);
      if (now === null) return null;
      return {
        tenant: now.tenant,
        checkouts: now.folders.filter((folder) => folder.kind === 'checkout').map((folder) => folder.folder),
        // A rule's session target outside a flow names a folder, not a root: its project's checkout says where (§5.1).
        worktreeRoot: isTargetSessionKey(session.stepId)
          ? targetWorktreeRoot(now, session.checkout)
          : sessionWorktreeRoot(flowOfVersion(deps.store.database, session.ruleId, session.ruleVersion), session),
      };
    },
    aiAccountEnabled: aiEnabled,
    authority: (turnId) => sessions.authority(turnId),
    memoryFolder: (checkout) => join(claudeProject(deps.home, checkout), 'memory'),
    // The folders git runs hooks from inside the worktree, read through the gated runner before every turn (L4).
    guardedFolders: (worktree) => hooksFolders(deps.git, worktree, deps.home),
    handOver,
    now: deps.now,
  });
  const service = new NativeSessionService({ sessions, turns, over: deps.over, now: deps.now });
  const program = async (roots: readonly string[]) => {
    const checked = await runner.check(roots);
    return checked.ok
      ? ({ ok: true } as const)
      : ({
          ok: false,
          reason: checked.reason,
          ...(checked.untrusted === true ? { untrusted: true as const } : {}),
        } as const);
  };
  const startedIds = (): ReadonlySet<string> => new Set(sessions.list().map((record) => record.id));
  const startDeps = {
    sessions,
    git: deps.git,
    project,
    workspaceOf: workspaceOfAccount,
    sessionRoots: () => deps.sessions.sessionRoots(),
    keptOutFolders: () => deps.sessions.keptOutFolders(),
    sessionFolderProblem: (folder: string) => deps.sessions.sessionFolderProblem(folder),
    aiAccountEnabled: aiEnabled,
    program,
    home: deps.home,
  };
  let ender: NodeJS.Timeout | undefined;
  const endIdle = () => void endIdleSessions({ sessions, git: deps.git, now: deps.now }).catch(() => undefined);
  return {
    sessions,
    service,
    start: createNativeStartSessionExecutor(startDeps),
    find: createNativeFindSessionExecutor({
      sessions,
      home: deps.home,
      workspaceOf: workspaceOfAccount,
      laneBinding: (lane) => {
        const row = deps.store.database
          .prepare('SELECT session_id, since FROM lane_bindings WHERE lane = ?')
          .get(lane) as { session_id: string | null; since: number } | undefined;
        return row === undefined ? null : { sessionId: row.session_id, since: row.since };
      },
      sessionFolderProblem: (folder) => deps.sessions.sessionFolderProblem(folder),
      threadTaker: threadTakerOf({
        takes: deps.takes,
        sessionRoots: () => deps.sessions.sessionRoots(),
        keptOutFolders: () => deps.sessions.keptOutFolders(),
        sessionFolderProblem: (folder) => deps.sessions.sessionFolderProblem(folder),
      }),
      // A started session found opened since Agent Comms' last turn is handed over with every step (§6.3).
      handOver: (sessionId) => handOver(sessionId).then(() => undefined),
      startedIds,
    }),
    wait: (fallback) => createNativeWaitExecutor({ store: deps.store, cipher: deps.cipher, sessions }, fallback),
    approvalCheck: nativeSessionApprovalCheck({
      sessionsOn: () => sessions.settings().on,
      aiAccountEnabled: (accountId) => {
        const workspace = workspaceOfAccount(accountId);
        return workspace !== null && aiEnabled(workspace);
      },
      program: async () => program(await deps.sessions.sessionRoots()),
    }),
    instructions: nativeInstructionsAttachment({
      git: deps.git,
      project,
      home: deps.home,
      targetPlace: (folder) => targetPlace(deps.store.database, folder),
    }),
    dispatcher: {
      sessionOf: (deliveryId) => sessions.sessionOfDelivery(deliveryId),
      workspaceOf: (sessionId) => sessions.session(sessionId)?.workspace ?? null,
      handOff: (input) => service.handOff(input),
      target: (request) =>
        nativeTargetSession(request, {
          ...startDeps,
          store: deps.store,
          now: deps.now,
          // A started session found opened since Agent Comms' last turn is handed over with every step (§6.3).
          handOver: (sessionId) => handOver(sessionId).then(() => undefined),
        }),
    },
    async program() {
      const checked = await runner.check(await deps.sessions.sessionRoots());
      return checked.ok ? checked.program : null;
    },
    async programCheck() {
      const checked = await runner.check(await deps.sessions.sessionRoots());
      return checked.ok ? { ok: true, program: checked.program } : { ok: false, reason: checked.reason };
    },
    heldSummary: (runId, stepId) => heldSummaryText({ store: deps.store, cipher: deps.cipher }, runId, stepId),
    // Asked each time Settings reads it, as an approval asks (§7.6). Under the tests' preload, a composition given no
    // runner looks for no real program here (`UNDER_TEST_CHECK`).
    programs:
      deps.programs ??
      (async () =>
        nativeProgramRows(
          deps.runner === undefined && underTestWithoutRealHome()
            ? UNDER_TEST_CHECK
            : await runner.settingsCheck(await deps.sessions.sessionRoots()),
        )),
    handOver,
    transcript: (sessionId, worktree, boundary) => readStartedTranscript(deps.home, sessionId, worktree, boundary),
    async begin() {
      await sessions.restartCheck(deps.now());
      service.kick();
      endIdle();
      ender = setInterval(endIdle, 3_600_000);
      ender.unref();
    },
    close() {
      clearInterval(ender);
      service.close();
    },
  };
}
