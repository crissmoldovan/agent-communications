import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { nativeSessionName } from '../domain/native-session.ts';
import { isInside } from './agent-sessions.ts';
import type { NativeSessionRunner, NativeTurnPlace, NativeTurnResult } from './native-session-runner.ts';
import {
  type ChangedFile,
  changedFiles,
  instructionFiles,
  instructionsDigest,
  linkOutside,
  walkDigests,
  walkedFiles,
  walkGuardedFolders,
  walkWorktree,
} from './native-session-walk.ts';
import type { NativeSessionRecord, NativeSessionStore, NativeTurnRecord } from './native-sessions.ts';

/*
 * One turn of a started session, around the runner (design 2026-11-21 §5.3, §7.2, §7.8): the checks before every turn,
 * in the spec's order, each refusing with its reason; the walk before and after; and the record of how it ended.
 *
 * Before every turn: Start sessions is on (`SESSIONS_OFF`); the session is not handed over (`HANDED_TO_YOU`); its
 * transcript's hash is the one recorded at the end of Agent Comms' last turn (a change hands it over, §6.3); the AI
 * account is enabled (`AI_ACCOUNT_NOT_ENABLED`); the program and its version (the runner's); the worktree's rules
 * (`WALL_CROSSED`, `FOLDER_MISSING`, `OUTSIDE_ALLOWED_ROOTS`, `AGENT_COMMS_FOLDER`); the instruction files' hashes
 * (`INSTRUCTIONS_CHANGED`); the guarded files and, outside Edit files, every file (`GUARDED_FILE_CHANGED`); the limits,
 * which hold it.
 *
 * After it: the files it changed or made, kept with the run; a guarded file changed, or in Plan only and Ask first any
 * file, ends the session — it gets no further turn, and goes to the person, the file named first.
 */

/** What a turn needs besides its session: its delivery, its prompt and what the step asks of it. */
export interface NativeTurnAsk {
  readonly deliveryId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly prompt: string;
  readonly report: readonly string[] | null;
  readonly senderHash: string | null;
  readonly signal?: AbortSignal | undefined;
}

export interface NativeTurnsDeps {
  readonly sessions: NativeSessionStore;
  readonly runner: Pick<NativeSessionRunner, 'turn'>;
  readonly place: NativeTurnPlace;
  readonly home: string;
  readonly sessionRoots: () => Promise<readonly string[]>;
  readonly keptOutFolders: () => Promise<readonly string[]>;
  /**
   * The session's project as it is now (§7.5; review M2), re-read before every turn: its workspace, its checkouts, and
   * the worktree root the session's version names for it (its route candidate's, else `<checkout>-wt`). Null when the
   * project is gone.
   */
  readonly projectNow: (session: NativeSessionRecord) => NativeProjectNow | null;
  readonly aiAccountEnabled: (workspace: string) => boolean;
  /**
   * The authority a turn starts under (§7.8; review H1): the event service switched on, the delivering run live and
   * the session's version the workflow's active one — `NativeSessionStore.authority`, asked before every turn and again
   * just before its start. A refusal's closed reason, or null.
   */
  readonly authority: (turnId: string) => string | null;
  /** Claude Code's memory folder for a repository's checkout (§7.3), or null when none is known. */
  readonly memoryFolder: (checkout: string) => string | null;
  /**
   * The folders inside the worktree git runs hooks from (`hooksFolders`, through the gated git runner; second security
   * review, L4), guarded with the walk's own: null when git's config cannot be read, and the turn is refused. Left out,
   * there are none.
   */
  readonly guardedFolders?: ((worktree: string) => Promise<readonly string[] | null>) | undefined;
  /**
   * Hands a session over with every step of §6.3 — its waiting turns to Waiting for you, its hand-off recorded — when a
   * turn finds it opened elsewhere. Best-effort here: the person already has it. Left out, it is only marked.
   */
  readonly handOver?: ((sessionId: string) => Promise<unknown>) | undefined;
  readonly now: () => number;
  /** The most entries a walk reads (§7.2): 50,000 unless a test says. */
  readonly walkMaxEntries?: number | undefined;
}

/** A session's project as a turn's checks read it (§7.5). */
export interface NativeProjectNow {
  readonly tenant: string;
  readonly checkouts: readonly string[];
  /** The root the session's version names for this project's worktrees; null when it names none. */
  readonly worktreeRoot: string | null;
}

/** How a delivery to a started session came out (§5.3, §5.4). */
export type NativeTurnAnswer =
  /** Left for the person: handed over with no lane, or too many waiting (§7.10). */
  | { readonly kind: 'left-in-queue'; readonly reason: 'HANDED_TO_YOU' | 'TOO_MANY_WAITING' }
  /** Waiting: another turn runs in the session, or a limit holds it; `until` when the limit frees. */
  | { readonly kind: 'waiting'; readonly turn: string; readonly until: number | null }
  /** It could not start, with its reason. */
  | { readonly kind: 'refused'; readonly turn: string | null; readonly reason: string }
  | {
      readonly kind: 'ended';
      readonly turn: NativeTurnRecord;
      readonly changed: readonly ChangedFile[];
      readonly result: Extract<NativeTurnResult, { kind: 'ended' }>;
    };

/** Claude Code's folder for a working folder's sessions: its path with every character but a letter or digit a `-`. */
export function claudeProjectFolder(home: string, worktree: string): string {
  return join(home, '.claude', 'projects', worktree.replace(/[^A-Za-z0-9]/gu, '-'));
}

/** A transcript's hash, read without following a link; null when it is not there (§5.2). */
export async function transcriptHash(home: string, worktree: string, sessionId: string): Promise<string | null> {
  try {
    const handle = await open(
      join(claudeProjectFolder(home, worktree), `${sessionId}.jsonl`),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const found = await handle.stat();
      if (!found.isFile()) return null;
      return createHash('sha256')
        .update(await handle.readFile())
        .digest('hex');
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export class NativeTurns {
  readonly #deps: NativeTurnsDeps;

  constructor(deps: NativeTurnsDeps) {
    this.#deps = deps;
  }

  /**
   * A session found handed over, or opened since Agent Comms' last turn (§6.3): handed over with every step, this turn
   * and the others waiting going to the person. Whatever is left waiting after — the steps could not run — is dropped,
   * `HANDED_TO_YOU`, so no turn runs in it again.
   */
  async #handOver(sessionId: string, turnId: string): Promise<void> {
    const { sessions } = this.#deps;
    if (this.#deps.handOver === undefined) sessions.handOver(sessionId, this.#deps.now());
    else await this.#deps.handOver(sessionId).catch(() => undefined);
    sessions.turnDropped(turnId, 'HANDED_TO_YOU', this.#deps.now());
  }

  /**
   * The worktree's rules (§7.5), by its real path: a refusal, or null. The wall first (review M2): the project still a
   * project of the session's workspace, its checkout still the project's, and the worktree still under the root the
   * version names for it; a project moved to another workspace, or one gone, is `WALL_CROSSED`.
   */
  async #worktreeRefusal(session: NativeSessionRecord): Promise<string | null> {
    const project = this.#deps.projectNow(session);
    if (
      project === null ||
      project.tenant !== session.workspace ||
      !project.checkouts.includes(session.checkout) ||
      project.worktreeRoot === null ||
      dirname(session.worktree) !== project.worktreeRoot
    )
      return 'WALL_CROSSED';
    const real = await realpath(session.worktree).catch(() => null);
    if (real !== session.worktree) return 'FOLDER_MISSING';
    const kept = await this.#deps.keptOutFolders();
    if (kept.some((folder) => isInside(real, folder) || isInside(folder, real))) return 'AGENT_COMMS_FOLDER';
    if (!(await this.#deps.sessionRoots()).some((root) => isInside(real, root))) return 'OUTSIDE_ALLOWED_ROOTS';
    return null;
  }

  /**
   * A delivery to a started session (§5.3): recorded once (its turn keyed by the delivery's id), then run now when its
   * session is free and the limits let it, else left waiting. Never throws.
   */
  async deliver(sessionId: string, ask: NativeTurnAsk): Promise<NativeTurnAnswer> {
    const { sessions } = this.#deps;
    const session = sessions.session(sessionId);
    if (session === null || session.state === 'refused' || session.state === 'ended')
      return { kind: 'refused', turn: null, reason: session?.reason ?? 'NO_SESSION' };
    if (session.state === 'handed-over') return { kind: 'left-in-queue', reason: 'HANDED_TO_YOU' };
    const turn = sessions.recordTurn(
      {
        deliveryId: ask.deliveryId,
        sessionId,
        runId: ask.runId,
        stepId: ask.stepId,
        ruleId: session.ruleId,
        senderHash: ask.senderHash,
        report: ask.report,
      },
      this.#deps.now(),
    );
    if (turn === null) return { kind: 'left-in-queue', reason: 'TOO_MANY_WAITING' };
    if (turn.state === 'ended')
      return { kind: 'refused', turn: turn.id, reason: turn.reason ?? turn.outcome ?? 'ENDED' };
    return this.#run(session, turn, ask);
  }

  /**
   * Runs a turn the dispatcher recorded waiting (§5.3): its session's next, once that session is free and the limits
   * let it, with its prompt from its sealed item. A session handed over meanwhile leaves it for the person.
   */
  async runRecorded(turnId: string, prompt: string, signal?: AbortSignal): Promise<NativeTurnAnswer> {
    const { sessions } = this.#deps;
    const turn = sessions.turn(turnId);
    if (turn === null || turn.state !== 'waiting') return { kind: 'refused', turn: turnId, reason: 'NOT_WAITING' };
    const session = sessions.session(turn.sessionId);
    if (session === null || session.state === 'refused' || session.state === 'ended') {
      sessions.turnDropped(turnId, session?.reason ?? 'NO_SESSION', this.#deps.now());
      return { kind: 'refused', turn: turnId, reason: session?.reason ?? 'NO_SESSION' };
    }
    if (session.state === 'handed-over') {
      await this.#handOver(session.id, turnId);
      return { kind: 'left-in-queue', reason: 'HANDED_TO_YOU' };
    }
    return this.#run(session, turn, {
      deliveryId: turn.id,
      runId: turn.runId,
      stepId: turn.stepId,
      prompt,
      report: turn.report,
      senderHash: session.senderHash,
      signal,
    });
  }

  async #run(session: NativeSessionRecord, turn: NativeTurnRecord, ask: NativeTurnAsk): Promise<NativeTurnAnswer> {
    const { sessions } = this.#deps;
    const now = this.#deps.now();
    const drop = (reason: string, end: 'ended' | null = null): NativeTurnAnswer => {
      sessions.turnDropped(turn.id, reason, now);
      if (end !== null) sessions.sessionEnded(session.id, end, reason, now);
      return { kind: 'refused', turn: turn.id, reason };
    };
    // §7.8, in order: the authority it starts under first (H1), then the switch.
    const authority = this.#deps.authority(turn.id);
    if (authority !== null) return drop(authority);
    if (!sessions.settings().on) return drop('SESSIONS_OFF');
    // A session with a turn behind it always has a transcript to compare (review, low): none recorded is a change too.
    if (session.transcript !== null || session.turns > 0) {
      const hash = await transcriptHash(this.#deps.home, session.worktree, session.id);
      // Changed after Agent Comms' last turn: someone opened it. Handed over (§6.3), with the same steps.
      if (hash !== session.transcript) {
        await this.#handOver(session.id, turn.id);
        return { kind: 'left-in-queue', reason: 'HANDED_TO_YOU' };
      }
    }
    if (!this.#deps.aiAccountEnabled(session.workspace)) return drop('AI_ACCOUNT_NOT_ENABLED');
    const folder = await this.#worktreeRefusal(session);
    if (folder !== null) return drop(folder);
    const before = await walkWorktree(session.worktree, this.#deps.walkMaxEntries);
    if (before.kind === 'too-large') return drop('FOLDER_TOO_LARGE', 'ended');
    // The hooks folders git names, read again before every turn (L4): guarded, as the start guarded them.
    const hooks = this.#deps.guardedFolders === undefined ? [] : await this.#deps.guardedFolders(session.worktree);
    if (hooks === null) return drop('REPO_CONFIG_UNREADABLE');
    const outside = await linkOutside(session.worktree, before.snapshot, hooks);
    if (outside !== null) return drop(outside, 'ended');
    const listed = await instructionFiles({
      root: session.worktree,
      home: this.#deps.home,
      ...walkedFiles(session.worktree, before.snapshot),
    });
    if (listed.links.length > 0) return drop('INSTRUCTIONS_LINK', 'ended');
    if (instructionsDigest(listed) !== session.instructions) return drop('INSTRUCTIONS_CHANGED', 'ended');
    // Guarded with the hooks folders: where each link in `.claude` or `.git` leads inside the worktree (decision 7),
    // and where each other that leads nowhere would (decision 7b).
    const guarded = await walkGuardedFolders(session.worktree, before.snapshot, hooks);
    const digests = walkDigests(before.snapshot, guarded);
    if (digests.guarded !== session.walkGuarded || (session.mode !== 'acceptEdits' && digests.all !== session.walkAll))
      return drop('GUARDED_FILE_CHANGED', 'ended');
    // Again just before the start: the walks above awaited, and nothing awaits between this and the start.
    const still = this.#deps.authority(turn.id) ?? (sessions.settings().on ? null : 'SESSIONS_OFF');
    if (still !== null) return drop(still);
    const started = sessions.startTurn(turn.id, now);
    if (started === null) {
      const limit = sessions.turnLimit(session.ruleId, ask.senderHash, now);
      return { kind: 'waiting', turn: turn.id, until: limit.ok ? null : limit.until };
    }
    const roots = await this.#deps.sessionRoots();
    const result = await this.#deps.runner.turn(
      {
        sessionId: session.id,
        resume: session.turns > 0,
        mode: session.mode,
        name: nativeSessionName(session.ruleId, session.runId),
        worktree: session.worktree,
        prompt: ask.prompt,
        report: ask.report,
        token: started.token,
        marker: started.turn.marker,
        deadlineMs: started.turn.deadlineMs,
        importsOutside: listed.importsOutside,
        memoryFolder: this.#deps.memoryFolder(session.checkout),
        sessionRoots: roots,
        keptOutFolders: await this.#deps.keptOutFolders(),
        signal: ask.signal,
      },
      this.#deps.place,
    );
    const end = this.#deps.now();
    if (result.kind === 'refused') {
      // Nothing started: not one of the session's turns, so the next starts its conversation (review, low).
      sessions.turnRefused(turn.id, result.reason === 'FOLDER_MISSING' ? 'PROGRAM_FAILED' : result.reason, end);
      return { kind: 'refused', turn: turn.id, reason: result.reason };
    }
    const after = await walkWorktree(session.worktree, this.#deps.walkMaxEntries);
    // Read again after the turn too: a link that led nowhere may lead somewhere now, and what the turn made there is
    // guarded with what was guarded before it.
    const guardedAfter =
      after.kind === 'walked' ? await walkGuardedFolders(session.worktree, after.snapshot, hooks) : guarded;
    const changed =
      after.kind === 'walked' ? changedFiles(before.snapshot, after.snapshot, [...guarded, ...guardedAfter]) : [];
    const guardedChanged = changed.some((file) => file.kind === 'guarded');
    // A worktree grown past what the walk reads: what changed cannot all be seen, in any mode (review, low).
    const tooLarge = after.kind === 'too-large';
    const broke = tooLarge || guardedChanged || (session.mode !== 'acceptEdits' && changed.length > 0);
    const ended = broke
      ? {
          ...result,
          outcome: 'failed' as const,
          reason: tooLarge ? ('FOLDER_TOO_LARGE' as const) : ('GUARDED_FILE_CHANGED' as const),
        }
      : result;
    // Only a turn that completed reports (security review, M3): a failed or stopped one's word and summary go nowhere,
    // so the flow never takes the way a sender chose from a turn that broke a rule.
    const outcome = ended.outcome === 'completed' ? ended : { ...ended, report: null };
    const transcript = await transcriptHash(this.#deps.home, session.worktree, session.id);
    sessions.turnEnded(
      turn.id,
      {
        outcome: outcome.outcome,
        reason: outcome.reason,
        reported: outcome.report?.outcome ?? null,
        changed,
        denials: outcome.denials,
        transcript,
        walk: after.kind === 'walked' && !broke ? walkDigests(after.snapshot, guardedAfter) : null,
      },
      end,
    );
    // A guarded file changed, or a file in a mode that changes none: no further turn; the session goes to the person.
    // Claude Code's shared memory folder changing is no reason (M4): the person's own Claude Code writes it.
    if (broke) sessions.sessionEnded(session.id, 'ended', outcome.reason, end);
    // No conversation where Agent Comms looks for it after a turn ran: it cannot be checked again, so it is the
    // person's, handed over with every step of §6.3 (review, low).
    else if (transcript === null) await this.#handOver(session.id, turn.id);
    return { kind: 'ended', turn: sessions.turn(turn.id) as NativeTurnRecord, changed, result: outcome };
  }
}
