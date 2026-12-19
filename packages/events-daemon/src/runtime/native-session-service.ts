import { CommsError } from '@agentcomms/core';
import { isTargetSessionKey } from '../domain/native-session.ts';
import { NATIVE_TURN_GRACE_MS } from './native-session-runner.ts';
import type { NativeForYou, NativeSessionRecord, NativeSessionStore } from './native-sessions.ts';
import type { NativeTurnAnswer, NativeTurns } from './native-turns.ts';
import { endMarked } from './run-groups.ts';

/*
 * Native sessions in the event service (design 2026-11-21 §4, §5.3, §5.4, §6.2): a started session's own lane, read
 * only with its turn's token; the hand-off from a delivery, which puts the item in that lane and records the turn; and
 * the turn pump, which runs each session's next waiting turn once it is free and the limits let it, and marks the
 * run's waits over when a turn ends.
 *
 * - **The lane** answers the session-mode server's three tools. A call is accepted only with a token that is a running
 *   turn's, compared in constant time, and only for that turn's session and its own item; without one, or with a spent
 *   one, it is refused (`SESSION_TOKEN_REFUSED`). `CLAUDE_CODE_SESSION_ID` is never asked.
 * - **The hand-off** never runs the turn under a delivery's lease: the delivery is done once the item is in the lane
 *   and its turn recorded, and the pump takes it from there. A session handed over, or with 5 items waiting, leaves the
 *   match for the person (`HANDED_TO_YOU`, `TOO_MANY_WAITING`).
 * - **The pump** runs at most one turn a session, keeps each running turn's Stop, and is kicked by every hand-off, every
 *   turn's end, the service's start and a limit freeing. It starts nothing while the event service is switched off.
 * - **The watch**, while a turn runs, stops each running turn an ending of authority asked to stop — `disable-all`, a
 *   workflow's version revoked, its run cancelled (`native-session-ending.ts`; review H1) — within a second. A turn
 *   whose Stop was already given — by the watch, the person or Start sessions turned off — and that still runs a look
 *   later is ended by its marker (§7.4): its processes, by pid and start, whatever its runner made of the signal.
 */

/** Marks the run's waits on a turn's end or on a free session over: `RelayWaits.over`. */
export type WaitsOver = (kind: 'turn-end' | 'session-idle', key: string) => void;

export interface NativeSessionServiceDeps {
  readonly sessions: NativeSessionStore;
  readonly turns: Pick<NativeTurns, 'runRecorded'>;
  readonly over: WaitsOver;
  readonly now: () => number;
  /** How often a running turn is looked at for an ending of authority's stop (H1); a second unless a test says. */
  readonly watchMs?: number | undefined;
  /** Ends a turn's processes by its marker (`endMarked`), and the grace between its two signals: a test's stand-ins. */
  readonly endMarked?: ((marker: string, graceMs: number) => Promise<number>) | undefined;
  readonly graceMs?: number | undefined;
  /** Told of every turn's end, for a test: never needed by the owner. */
  readonly onEnded?: ((turnId: string, answer: NativeTurnAnswer) => void) | undefined;
}

/** What the hand-off gives a delivery to a started session. */
export interface NativeHandOff {
  readonly deliveryId: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly report: readonly string[] | null;
  /** What the sender wrote, enveloped: the item. */
  readonly item: string;
  /** The Waiting for you item the delivery's record holds, kept for a hand-over before the turn runs (§6.3). */
  readonly forYou?: NativeForYou | undefined;
  /** The turn's fixed prompt, for the item's id. */
  readonly prompt: (itemId: string) => string | null;
}

export type NativeHandOffAnswer =
  | { readonly kind: 'recorded'; readonly session: string; readonly turn: string }
  | { readonly kind: 'left-in-queue'; readonly reason: 'HANDED_TO_YOU' | 'TOO_MANY_WAITING' }
  | { readonly kind: 'refused'; readonly reason: string };

function refusedToken(): CommsError {
  return new CommsError('APPROVAL_VOID', 'this session has no running turn that may read here', {
    details: { reason: 'SESSION_TOKEN_REFUSED' },
  });
}

export class NativeSessionService {
  readonly #deps: NativeSessionServiceDeps;
  readonly #running = new Map<string, AbortController>();
  /** The running turns' Stops the last look found already given. */
  #stopSeen = new Set<AbortController>();
  /** The markers being ended now, so one look never starts a second sweep of the same turn. */
  readonly #ending = new Set<string>();
  #scheduled = false;
  #timer: NodeJS.Timeout | undefined;
  #watch: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor(deps: NativeSessionServiceDeps) {
    this.#deps = deps;
  }

  /** The running turn a token belongs to, or a refusal. */
  #turnOf(token: unknown): { readonly sessionId: string; readonly turnId: string } {
    const found = this.#deps.sessions.turnForToken(token);
    if (found === null) throw refusedToken();
    return found;
  }

  /** `events_lane_whoami`, in session mode: this is a started session, and the id of the item its turn is for. */
  async whoami(token: unknown): Promise<{ readonly session: 'started'; readonly item: string | null }> {
    const { turnId } = this.#turnOf(token);
    return { session: 'started', item: (await this.#deps.sessions.itemOfTurn(turnId))?.id ?? null };
  }

  /** `events_wait`, in session mode: the turn's own item, at once; a headless turn has nothing else to wait for. */
  async wait(
    token: unknown,
  ): Promise<{ readonly pointer: { readonly item: string; readonly text: string } } | { readonly waiting: true }> {
    const { turnId } = this.#turnOf(token);
    const item = await this.#deps.sessions.itemOfTurn(turnId);
    return item === null
      ? { waiting: true }
      : { pointer: { item: item.id, text: `Your item is ${item.id}: read it with events_lane_item.` } };
  }

  /** `events_lane_item`, in session mode: the turn's own item, enveloped as it was sealed; never another's. */
  async item(
    token: unknown,
    itemId: unknown,
  ): Promise<{ readonly item: { readonly id: string; readonly text: string } }> {
    const { sessionId, turnId } = this.#turnOf(token);
    const item = typeof itemId === 'string' ? await this.#deps.sessions.itemOf(sessionId, itemId) : null;
    if (item === null || item.turnId !== turnId)
      throw new CommsError('NOT_FOUND', 'this session’s turn has no such item', {
        details: { reason: 'NO_SUCH_ITEM' },
      });
    this.#deps.sessions.markItem(turnId, 'given', this.#deps.now());
    return { item: { id: item.id, text: item.content.item } };
  }

  /** A delivery to a started session (§5.3): its item in the session's lane and its turn recorded, then the pump. */
  async handOff(input: NativeHandOff): Promise<NativeHandOffAnswer> {
    const { sessions } = this.#deps;
    const session = sessions.session(input.sessionId);
    if (session === null) return { kind: 'refused', reason: 'SESSION_GONE' };
    if (session.state === 'handed-over') return { kind: 'left-in-queue', reason: 'HANDED_TO_YOU' };
    if (session.state !== 'ready') return { kind: 'refused', reason: session.reason ?? 'SESSION_ENDED' };
    if (!sessions.settings().on) return { kind: 'refused', reason: 'SESSIONS_OFF' };
    const now = this.#deps.now();
    const turn = sessions.recordTurn(
      {
        deliveryId: input.deliveryId,
        sessionId: input.sessionId,
        runId: input.runId,
        stepId: input.stepId,
        ruleId: session.ruleId,
        senderHash: session.senderHash,
        report: input.report,
      },
      now,
    );
    if (turn === null) return { kind: 'left-in-queue', reason: 'TOO_MANY_WAITING' };
    const existing = await sessions.itemOfTurn(turn.id);
    if (existing === null) {
      // The id first, so the prompt can name it; the prompt holds no word a sender wrote.
      const forYou = input.forYou === undefined ? {} : { forYou: input.forYou };
      const placeholder = await sessions.putItem(
        { sessionId: input.sessionId, turnId: turn.id, content: { item: input.item, prompt: '', ...forYou } },
        now,
      );
      const prompt = input.prompt(placeholder);
      if (prompt === null) {
        sessions.turnDropped(turn.id, 'PROMPT_REFUSED', now);
        sessions.markItem(turn.id, 'left', now);
        return { kind: 'refused', reason: 'PROMPT_REFUSED' };
      }
      await sessions.rewriteItem(turn.id, { item: input.item, prompt, ...forYou });
    }
    this.kick();
    return { kind: 'recorded', session: input.sessionId, turn: turn.id };
  }

  /** Stop (§6.2): ends the session's running turn, `STOPPED_BY_YOU`. False when none runs. */
  stop(sessionId: string): boolean {
    const controller = this.#running.get(sessionId);
    if (controller === undefined) return false;
    controller.abort();
    return true;
  }

  /** Start sessions turned off (§7.9): every running turn is stopped, at once. */
  stopAll(): number {
    for (const controller of this.#running.values()) controller.abort();
    return this.#running.size;
  }

  /** Whether a session has a turn running in this service now. */
  running(sessionId: string): boolean {
    return this.#running.has(sessionId);
  }

  /** Looks for turns to run, soon. Never throws. */
  kick(): void {
    if (this.#scheduled || this.#stopped) return;
    this.#scheduled = true;
    setImmediate(() => {
      this.#scheduled = false;
      void this.#pass().catch(() => undefined);
    });
  }

  /** The service stopping: every running turn is stopped, and nothing more starts. */
  close(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
    clearInterval(this.#watch);
    this.#watch = undefined;
    this.stopAll();
  }

  /**
   * Stops each running turn an ending of authority asked to stop, and ends by its marker each one the last look already
   * found told to stop and that still runs (H1): its runner had a look's time to end it itself. Ends itself once no turn
   * runs.
   */
  #watchStops(): void {
    if (this.#watch !== undefined || this.#stopped) return;
    this.#watch = setInterval(() => {
      const seen = this.#stopSeen;
      // Those told to stop by now, before this look tells any more: the next look ends those still running.
      this.#stopSeen = new Set([...this.#running.values()].filter((controller) => controller.signal.aborted));
      try {
        for (const sessionId of this.#deps.sessions.stopsAsked()) this.#running.get(sessionId)?.abort();
        for (const [sessionId, controller] of this.#running) {
          if (!seen.has(controller)) continue;
          const marker = this.#deps.sessions.runningTurn(sessionId)?.marker;
          if (marker !== undefined) this.#endByMarker(marker);
        }
      } catch {
        // The database closing with the service: close() stops what runs.
      }
      if (this.#running.size === 0) {
        clearInterval(this.#watch);
        this.#watch = undefined;
      }
    }, this.#deps.watchMs ?? 1_000);
    this.#watch.unref();
  }

  /** Ends every process that carries the turn's marker (§7.4): SIGTERM, then SIGKILL after the grace. */
  #endByMarker(marker: string): void {
    if (this.#ending.has(marker)) return;
    this.#ending.add(marker);
    const end = this.#deps.endMarked ?? endMarked;
    void end(marker, this.#deps.graceMs ?? NATIVE_TURN_GRACE_MS)
      .catch(() => 0)
      .finally(() => this.#ending.delete(marker));
  }

  async #pass(): Promise<void> {
    const { sessions } = this.#deps;
    // Nothing starts while the event service is switched off or Start sessions is (H1, §7.9).
    if (!sessions.eventsOn() || !sessions.settings().on) return;
    for (const turn of sessions.nextTurns()) {
      if (this.#running.has(turn.sessionId)) continue;
      const item = await sessions.itemOfTurn(turn.id);
      if (item === null || item.content.prompt === '') continue;
      const controller = new AbortController();
      this.#running.set(turn.sessionId, controller);
      this.#watchStops();
      void this.#runOne(turn.sessionId, turn.id, item.content.prompt, controller);
    }
  }

  async #runOne(sessionId: string, turnId: string, prompt: string, controller: AbortController): Promise<void> {
    const { sessions } = this.#deps;
    let answer: NativeTurnAnswer;
    try {
      answer = await this.#deps.turns.runRecorded(turnId, prompt, controller.signal);
    } catch {
      answer = { kind: 'refused', turn: turnId, reason: 'PROGRAM_FAILED' };
    } finally {
      this.#running.delete(sessionId);
    }
    const now = this.#deps.now();
    if (answer.kind === 'waiting') {
      // A limit holds it: look again when the limit frees, or in a minute.
      const at = answer.until ?? now + 60_000;
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => this.kick(), Math.max(1_000, at - now));
      this.#timer.unref();
      return;
    }
    if (answer.kind === 'ended') {
      // A summary only from a turn that completed (security review, M3): one that failed or stopped sends none on.
      const summary = answer.result.outcome === 'completed' ? answer.result.report?.summary : undefined;
      if (summary !== undefined && summary !== '') await sessions.keepSummary(turnId, summary);
      // What changed in Claude Code's shared memory folder meanwhile, most likely the person's own (M4): named, kept.
      const memory = answer.result.memoryChanged ?? [];
      if (memory.length > 0) await sessions.keepMemoryChanged(turnId, memory);
      sessions.markItem(turnId, 'done', now);
    } else sessions.markItem(turnId, 'left', now);
    this.#deps.onEnded?.(turnId, answer);
    this.#deps.over('turn-end', turnId);
    this.#deps.over('session-idle', sessionId);
    this.kick();
  }
}

/** A session record as the person's commands show it (§10): content-free. */
export interface NativeSessionV1 {
  readonly id: string;
  readonly workflow: string;
  readonly version: number;
  /** The run that started it; null for one a rule's session target started outside a flow (§5.1), which has none. */
  readonly run: string | null;
  readonly workspace: string;
  readonly project: string;
  readonly worktree: string;
  readonly worktreeKind: 'detached' | 'branch';
  readonly mode: string;
  readonly state: string;
  readonly reason: string | null;
  readonly senderVerified: boolean;
  readonly turns: number;
  readonly running: boolean;
  readonly lastOutcome: string | null;
  readonly handedOver: boolean;
  /**
   * How many turns wait for it, and when the turn it runs now started (ISO; null when none runs): what Settings' Running
   * now shows (§9.4). The person's list and show say them; an owner from before them does not.
   */
  readonly waiting?: number | undefined;
  readonly turnStartedAt?: string | null | undefined;
  /** The word its last turn that ran reported, when it reported one. */
  readonly lastReported: string | null;
  /** How many uses its last turn that ran wanted and was refused (§6.1). */
  readonly lastRefused: number;
  /** Whether a summary it wrote waits for the person, held as a likely secret (§5.3). */
  readonly summaryHeld: boolean;
  /**
   * The runs whose summary of it waits for the person (§5.3), newest first: a page or row holds a summary only when its
   * own run is one of them. The person's list and show say them; an owner from before them does not.
   */
  readonly heldRuns?: readonly string[] | undefined;
}

/** What a session's view says of its last turn that ran, and of its held summaries (§9.3): the store's to read. */
export interface NativeSessionLatest {
  readonly reported: string | null;
  readonly refused: number;
  readonly held: boolean;
}

export function nativeSessionView(
  record: NativeSessionRecord,
  running: boolean,
  latest: NativeSessionLatest = { reported: null, refused: 0, held: false },
): NativeSessionV1 {
  return {
    id: record.id,
    workflow: record.ruleId,
    version: record.ruleVersion,
    run: isTargetSessionKey(record.stepId) ? null : record.runId,
    workspace: record.workspace,
    project: record.projectId,
    worktree: record.worktree,
    worktreeKind: record.worktreeKind,
    mode: record.mode,
    state: record.state,
    reason: record.reason,
    senderVerified: record.senderVerified,
    turns: record.turns,
    running,
    lastOutcome: record.lastOutcome,
    handedOver: record.handedOverAt !== null,
    lastReported: latest.reported,
    lastRefused: latest.refused,
    summaryHeld: latest.held,
  };
}
