import type { DatabaseSync } from 'node:sqlite';
import { CommsError } from '@agentcomms/core';
import { sqlTargetLane } from '../domain/lanes.ts';
import type { EventDatabase } from '../store/database.ts';
import type { AgentSessionService } from './agent-sessions.ts';
import { isClaudeStreamOff, RELAY_RUN_END_TYPES, RelayError } from './relay-client.ts';
import { purgeUnreferencedSystemTargets, removeRetainedDeliveryTargetReference } from './target-version-references.ts';
import type { RelayWaits } from './workflow/relay-waits.ts';

/**
 * The busy queue (0.33.0 design §3.5): a session delivery that met a busy session — the relay answered 409, or said the
 * session had a live run — waits here, oldest first per relay session, until the relay's event stream says that
 * session's run ended. Then the next one is let go: its delivery is due again, and the dispatcher posts it. The relay
 * never queues a prompt itself, so this is the only queue.
 *
 * A row is content-free: ids and times. The delivery keeps its own sealed record and its own retention, and the row
 * goes when the delivery stops being one that may still be tried — delivered, dropped, expired, cancelled — whichever
 * path ends it (migration 32's triggers).
 *
 * While Claude Stream's switch is off (design 2026-11-19 §4) nothing is queued here, and nothing waits on a session's
 * turn: the follower lets every item a restart left waiting go at once, for the dispatcher to hand to its lane or end
 * once with `CLAUDE_STREAM_OFF`, ends every workflow wait on the relay, and never follows the relay's stream.
 */

export interface SessionQueueItemV1 {
  readonly deliveryId: string;
  readonly relaySessionId: string;
  readonly ruleId: string;
  readonly ruleVersion: number;
  readonly targetId: string;
  readonly targetVersion: number;
  /** The lane the target finds its session by, when it does; null for a session found by its folder. */
  readonly lane: string | null;
  readonly queuedAt: string;
  /** Let go: the session's run ended, and the delivery is due again. */
  readonly released: boolean;
  readonly expiresAt: string;
}

export interface SessionQueueListResultV1 {
  readonly items: readonly SessionQueueItemV1[];
}

export interface SessionQueueDropResultV1 {
  readonly deliveryId: string;
  readonly dropped: true;
}

/** What an agent window may see of the busy queue (routing B4): only its own lane's items, or none. */
export interface SessionQueueScope {
  readonly lane: string | null;
}

interface Row {
  readonly delivery_id: string;
  readonly relay_session_id: string;
  readonly rule_id: string;
  readonly rule_version: number;
  readonly target_id: string;
  readonly target_version: number;
  readonly queued_at: number;
  readonly released_at: number | null;
  readonly expires_at: number;
  readonly lane: string | null;
}

const DELIVERY_ID = /^[0-9A-Za-z_-]{1,128}$/u;

export class SessionQueue {
  readonly #store: EventDatabase;
  readonly #now: () => number;

  constructor(options: { readonly store: EventDatabase; readonly now?: (() => number) | undefined }) {
    this.#store = options.store;
    this.#now = options.now ?? Date.now;
  }

  /** Every waiting item, oldest first; a window's scope keeps only its own lane's. */
  list(scope?: SessionQueueScope): SessionQueueListResultV1 {
    const rows = this.#store.database
      .prepare(
        `SELECT q.delivery_id, q.relay_session_id, q.rule_id, q.rule_version, q.target_id, q.target_version,
                q.queued_at, q.released_at, d.expires_at, ${sqlTargetLane('tv.document')} AS lane
           FROM session_queue q
           JOIN deliveries d ON d.id = q.delivery_id
           LEFT JOIN target_versions tv ON tv.target_id = q.target_id AND tv.version = q.target_version
          ORDER BY q.queued_at, q.delivery_id`,
      )
      .all() as unknown as Row[];
    const visible = scope === undefined ? rows : rows.filter((row) => row.lane !== null && row.lane === scope.lane);
    return {
      items: visible.map((row) => ({
        deliveryId: row.delivery_id,
        relaySessionId: row.relay_session_id,
        ruleId: row.rule_id,
        ruleVersion: row.rule_version,
        targetId: row.target_id,
        targetVersion: row.target_version,
        lane: row.lane,
        queuedAt: new Date(row.queued_at).toISOString(),
        released: row.released_at !== null,
        expiresAt: new Date(row.expires_at).toISOString(),
      })),
    };
  }

  /** Drops a waiting item: its delivery is cancelled and its sealed record purged at once — a tightening. */
  drop(deliveryId: unknown): SessionQueueDropResultV1 {
    if (typeof deliveryId !== 'string' || !DELIVERY_ID.test(deliveryId))
      throw new CommsError('USAGE', 'a waiting item is named by its delivery id');
    return this.#store.immediate(() => {
      const database = this.#store.database;
      const row = database
        .prepare(
          `SELECT d.state FROM session_queue q JOIN deliveries d ON d.id = q.delivery_id WHERE q.delivery_id = ?`,
        )
        .get(deliveryId) as { state: string } | undefined;
      if (row === undefined) throw new CommsError('NOT_FOUND', 'no item with this id waits for a busy session');
      if (row.state === 'disclosing')
        throw new CommsError('TRANSIENT', 'this item is being passed to its session right now; look again in a moment');
      const changed = database
        .prepare(
          `UPDATE deliveries SET state = 'cancelled', encrypted_record = NULL, lease_until = NULL, next_at = NULL,
                  last_error_code = 'DROPPED_BY_PERSON'
            WHERE id = ? AND state IN ('queued', 'retryable')`,
        )
        .run(deliveryId).changes;
      if (changed !== 1) throw new CommsError('NOT_FOUND', 'no item with this id waits for a busy session');
      for (const target of removeRetainedDeliveryTargetReference(database, deliveryId))
        purgeUnreferencedSystemTargets(database, { ...target, now: this.#now() });
      return { deliveryId, dropped: true };
    });
  }

  /** The relay sessions that have an item waiting to be let go. */
  waitingSessions(): readonly string[] {
    return (
      this.#store.database
        .prepare(
          'SELECT DISTINCT relay_session_id FROM session_queue WHERE released_at IS NULL ORDER BY relay_session_id',
        )
        .all() as Array<{ relay_session_id: string }>
    ).map((row) => row.relay_session_id);
  }

  /**
   * Lets every waiting item go at once, each due now: with Claude Stream off no session's turn is waited for, so
   * nothing is paced by one (design 2026-11-19 §4). The dispatcher then hands each to its lane, or ends it once.
   * Returns how many.
   */
  releaseAll(): number {
    return this.#store.immediate(() => {
      const database = this.#store.database;
      const now = this.#now();
      const waiting = database
        .prepare('SELECT delivery_id FROM session_queue WHERE released_at IS NULL ORDER BY queued_at, delivery_id')
        .all() as Array<{ delivery_id: string }>;
      for (const { delivery_id: deliveryId } of waiting) {
        database.prepare('UPDATE session_queue SET released_at = ? WHERE delivery_id = ?').run(now, deliveryId);
        database
          .prepare("UPDATE deliveries SET next_at = ? WHERE id = ? AND state IN ('queued', 'retryable')")
          .run(now, deliveryId);
      }
      return waiting.length;
    });
  }

  /**
   * Lets the session's next item go, if one waits and none already let go is still on its way: its delivery is due
   * after a backoff that grows with how long it has waited, so a session that is busy again at once cannot spin it
   * (security review of 0.33.0, finding 3, and its second look, 3). Returns the delivery let go, or null.
   */
  release(relaySessionId: string): string | null {
    return this.#store.immediate(() => {
      const database = this.#store.database;
      const inFlight = database
        .prepare('SELECT 1 AS present FROM session_queue WHERE relay_session_id = ? AND released_at IS NOT NULL')
        .get(relaySessionId);
      if (inFlight !== undefined) return null;
      const head = database
        .prepare(
          `SELECT delivery_id, queued_at FROM session_queue
            WHERE relay_session_id = ? AND released_at IS NULL
            ORDER BY queued_at, delivery_id LIMIT 1`,
        )
        .get(relaySessionId) as { delivery_id: string; queued_at: number } | undefined;
      if (head === undefined) return null;
      const now = this.#now();
      database.prepare('UPDATE session_queue SET released_at = ? WHERE delivery_id = ?').run(now, head.delivery_id);
      database
        .prepare("UPDATE deliveries SET next_at = ? WHERE id = ? AND state IN ('queued', 'retryable')")
        .run(now + busyBackoffMs(now - head.queued_at), head.delivery_id);
      return head.delivery_id;
    });
  }
}

/**
 * How long a let-go item waits before it is tried again: an eighth of how long it has waited so far, at most five
 * minutes. A busy session is not a failure, so this is the only pace of a match waiting for a session someone keeps
 * busy, until its own expiry: within a minute of queueing it is tried at once, after forty minutes every five.
 */
export function busyBackoffMs(waitedMs: number): number {
  return Math.min(Math.max(0, Math.floor(waitedMs / 8)), 5 * 60_000);
}

/**
 * Puts a claimed delivery in the busy queue, inside the dispatcher's settling transaction: a new item takes its place
 * at the back; one let go that met a busy session again keeps the place it had.
 */
export function enqueueSessionDeliveryInTransaction(
  database: DatabaseSync,
  input: {
    readonly deliveryId: string;
    readonly relaySessionId: string;
    readonly ruleId: string;
    readonly ruleVersion: number;
    readonly targetId: string;
    readonly targetVersion: number;
    readonly now: number;
  },
): void {
  database
    .prepare(
      `INSERT INTO session_queue
         (delivery_id, relay_session_id, rule_id, rule_version, target_id, target_version, queued_at, released_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
       ON CONFLICT (delivery_id) DO UPDATE SET relay_session_id = excluded.relay_session_id, released_at = NULL`,
    )
    .run(
      input.deliveryId,
      input.relaySessionId,
      input.ruleId,
      input.ruleVersion,
      input.targetId,
      input.targetVersion,
      input.now,
    );
}

export interface SessionQueueFollowerOptions {
  readonly queue: SessionQueue;
  readonly sessions: AgentSessionService;
  /** Told when an item is let go, so the owner can pass it on without waiting for its next tick. */
  readonly onReleased?: (() => void) | undefined;
  readonly reconcileMs?: number | undefined;
  readonly retryMs?: number | undefined;
  /**
   * A workflow's waits on the relay (0.36 §6.5, §7.3): the sessions they watch are followed too, each run-end record is
   * told them, and each watched session's snapshot reconciles them on every (re)connect.
   */
  readonly relayWaits?: RelayWaits | undefined;
}

/**
 * Follows the relay's event stream while anything waits, and lets the next item go when a waiting session's run ends
 * (completed, failed, cancelled or interrupted). It resumes a dropped stream with `Last-Event-ID`, drops a repeated
 * record by its id, and, on every (re)connect and every `reconcileMs`, asks each waiting session's snapshot whether it
 * still has a live run — so a run end it missed, across a restart or a journal reset, still lets the next item go.
 */
export class SessionQueueFollower {
  readonly #queue: SessionQueue;
  readonly #sessions: AgentSessionService;
  readonly #onReleased: (() => void) | undefined;
  readonly #relayWaits: RelayWaits | undefined;
  readonly #reconcileMs: number;
  readonly #retryMs: number;
  readonly #seen = new Set<string>();
  readonly #releasedAt = new Map<string, number>();
  #running: Promise<void> | undefined;
  #abort: AbortController | undefined;
  #stopped = false;
  #lastCursor: number | undefined;
  #journal: string | null = null;

  constructor(options: SessionQueueFollowerOptions) {
    this.#queue = options.queue;
    this.#sessions = options.sessions;
    this.#onReleased = options.onReleased;
    this.#relayWaits = options.relayWaits;
    this.#reconcileMs = options.reconcileMs ?? 30_000;
    this.#retryMs = options.retryMs ?? 5_000;
  }

  /** The relay sessions anything waits on: the busy queue's, and those a workflow's waits watch. */
  #watched(): readonly string[] {
    const queued = this.#queue.waitingSessions();
    const waits = this.#relayWaits?.watchedSessions() ?? [];
    return waits.length === 0 ? queued : [...new Set([...queued, ...waits])];
  }

  /**
   * Starts following if anything waits and it is not already; never throws. With Claude Stream off it follows nothing:
   * whatever waits is let go at once (`#letAllGo`).
   */
  notify(): void {
    if (this.#stopped) return;
    if (this.#sessions.claudeStream === 'off') {
      this.#letAllGo();
      return;
    }
    if (this.#running !== undefined) return;
    if (this.#watched().length === 0) return;
    this.#running = this.#loop().finally(() => {
      this.#running = undefined;
      // Something may have been queued while the loop was ending.
      if (!this.#stopped && this.#watched().length > 0) this.notify();
    });
  }

  /**
   * Claude Stream is off (design 2026-11-19 §4): every busy-queue item is let go, due now, for the dispatcher to hand
   * to its lane or end once with `CLAUDE_STREAM_OFF`; and every workflow wait on the relay is over, so its step wakes
   * and stops with the same reason. Nothing is asked of the relay, and nothing is tried again for it.
   */
  #letAllGo(): void {
    try {
      const released = this.#queue.releaseAll();
      for (const session of this.#relayWaits?.watchedSessions() ?? []) this.#relayWaits?.gone(session);
      if (released > 0) this.#onReleased?.();
    } catch {
      // Told again on the next notice, and at the next start.
    }
  }

  /**
   * Asks each waiting session whether its run is over, letting the next item go for each that is free. The interval's
   * own reconcile is paced by its timer; one on a (re)connect goes through the same pacing as a run end.
   */
  async reconcile(timed = false): Promise<number> {
    const ready = await this.#sessions.relay();
    let cursor = 0;
    const queued = new Set(this.#queue.waitingSessions());
    for (const sessionId of this.#watched()) {
      const snapshot = await ready.client.snapshot(sessionId);
      if (snapshot !== null) cursor = Math.max(cursor, snapshot.cursor);
      // A session that is gone lets its item go too: the dispatcher finds, or starts, another.
      if (queued.has(sessionId) && (snapshot === null || snapshot.session.activeRunId === undefined))
        this.#release(sessionId, timed);
      // A workflow's wait on it: a turn that ended while nobody followed, or a session now free, ends that wait.
      if (snapshot === null) this.#relayWaits?.gone(sessionId);
      else this.#relayWaits?.reconcile(snapshot);
    }
    return cursor;
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#abort?.abort();
    await this.#running;
  }

  /** Whether a follow stream is open now (tests wait on it). */
  get following(): boolean {
    return this.#abort !== undefined && !this.#abort.signal.aborted;
  }

  /**
   * Lets the session's next item go — at most once per reconcile interval for each session, however many run ends or
   * reconnects the relay makes, so a relay that repeats them cannot drive the loop faster than the interval (security
   * review of 0.33.0, finding 3). The interval's own reconcile is the pace, so it is never held back.
   */
  #release(sessionId: string, timed = false): void {
    const now = Date.now();
    const last = this.#releasedAt.get(sessionId);
    if (!timed && last !== undefined && now - last < this.#reconcileMs) return;
    if (this.#queue.release(sessionId) === null) return;
    this.#releasedAt.set(sessionId, now);
    if (this.#releasedAt.size > 1_024) this.#releasedAt.delete(this.#releasedAt.keys().next().value as string);
    this.#onReleased?.();
  }

  async #loop(): Promise<void> {
    while (!this.#stopped && this.#watched().length > 0) {
      const abort = new AbortController();
      this.#abort = abort;
      const timer = setInterval(() => {
        void this.reconcile(true).catch(() => undefined);
      }, this.#reconcileMs);
      timer.unref?.();
      try {
        const ready = await this.#sessions.relay();
        const cursor = await this.reconcile();
        const after = this.#lastCursor ?? cursor;
        this.#lastCursor = await ready.client.follow({
          after,
          ...(this.#lastCursor === undefined ? {} : { lastEventId: this.#lastCursor }),
          types: RELAY_RUN_END_TYPES,
          signal: abort.signal,
          seen: this.#seen,
          handlers: {
            onOpen: (journal) => {
              // A cursor means something only within its journal: a reset relay starts again from the snapshots.
              if (this.#journal !== null && journal !== null && journal !== this.#journal) this.#lastCursor = undefined;
              this.#journal = journal;
            },
            onEvent: (event) => {
              if ((RELAY_RUN_END_TYPES as readonly string[]).includes(event.type)) this.#release(event.sessionId);
              this.#relayWaits?.onRelayEvent(event);
              // Nothing waits any more: the stream has done its work.
              if (this.#watched().length === 0) abort.abort();
            },
          },
        });
      } catch (error) {
        // Claude Stream switched off is no relay to come back: whatever waits is let go, and the follow ends.
        if (isClaudeStreamOff(error)) {
          this.#letAllGo();
          return;
        }
        if (!(error instanceof RelayError) && !(error instanceof CommsError)) throw error;
        if (!this.#stopped) await pause(this.#retryMs, abort.signal);
      } finally {
        clearInterval(timer);
        this.#abort = undefined;
      }
      // A stream the relay keeps dropping is followed again, but never in a tight loop.
      if (!this.#stopped) await pause(250, new AbortController().signal);
    }
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
