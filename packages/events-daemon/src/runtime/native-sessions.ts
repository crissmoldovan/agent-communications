import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { holdsLikelySecret } from '@agentcomms/core';
import {
  isTargetSessionKey,
  type NativeDenial,
  type NativeSessionMode,
  type NativeTurnOutcome,
  type NativeTurnReason,
} from '../domain/native-session.ts';
import type { QueueItemContent } from '../domain/queue-target.ts';
import type { EventDatabase } from '../store/database.ts';
import { nativeStopsAsked } from './native-session-ending.ts';
import type { ChangedFile } from './native-session-walk.ts';
import type { ProjectionCipher } from './projections.ts';
import { endMarked } from './run-groups.ts';

/*
 * Agent Comms' record of the sessions it started (design 2026-11-21 §2, §4, §5, §7.7, §7.9), content-free, over the
 * event database (migration 45):
 *
 * - **A session** is made once per start step per run (W8): its row is written before anything runs, keyed by run and
 *   step, and a retry adopts it. It names the Claude session id Agent Comms picked, the worktree, the workspace,
 *   workflow, mode and thread, and a keyed hash of the sender — never the sender — with whether the channel vouched for
 *   them (§5.2).
 * - **A turn** is made once per delivery: its row, keyed by the delivery's id, is written before `claude` starts, and a
 *   retry that finds it adopts it. It carries the turn's marker (§7.4) and the hash of its token (§4): the token itself
 *   is handed to the runner once and never stored, logged or shown. A token is good only while its turn runs, compared
 *   in constant time with each running turn's; a call without one, or with a spent one, is refused.
 * - **The limits** (§7.7), read from `workflow_settings`: turns an hour per workflow and per Mac, at once, from one sender
 *   an hour (by its keyed hash), items waiting per session, and a turn's length. A limit reached holds; it never drops.
 * - **Start sessions** (§7.9): the switch, off until the person turns it on.
 * - **A summary held** (§5.3): one that matches a secret pattern waits for the person, released or dropped.
 * - **On start**, every turn recorded running is ended by its marker and recorded stopped (`SERVICE_RESTARTED`).
 */

const HOUR_MS = 3_600_000;
const TOKEN_BYTES = 32;
const MARKER_BYTES = 16;
/** The most changed files and refused uses a turn's row keeps. */
const MAX_CHANGED = 1_000;
/** The most held summaries a session's view names (§5.3): a few runs' steps, never a list without end. */
export const NATIVE_HELD_MAX = 20;

/** The instruction files one start step of a version was approved against, for one project (§7.5). */
export interface NativeInstructionsApproved {
  readonly ruleId: string;
  readonly ruleVersion: number;
  readonly stepId: string;
  readonly projectId: string;
  readonly digest: string;
  readonly files: readonly string[];
}

/** The limits of §7.7, as `workflow_settings` holds them. */
export interface NativeSessionLimits {
  readonly turnsPerWorkflowHour: number;
  readonly turnsPerHour: number;
  readonly turnsAtOnce: number;
  readonly turnsPerSenderHour: number;
  readonly waitingMax: number;
  readonly turnMinutes: number;
}

export interface NativeSessionSettings {
  readonly on: boolean;
  readonly limits: NativeSessionLimits;
}

export type NativeSessionState = 'recording' | 'ready' | 'handed-over' | 'ended' | 'refused';

/** A started session's record, as the steps read it. */
export interface NativeSessionRecord {
  readonly id: string;
  readonly runId: string;
  readonly stepId: string;
  readonly ruleId: string;
  readonly ruleVersion: number;
  readonly accountId: string;
  readonly workspace: string;
  readonly projectId: string;
  readonly checkout: string;
  readonly worktree: string;
  readonly worktreeKind: 'detached' | 'branch';
  readonly mode: NativeSessionMode;
  readonly threadKey: string | null;
  readonly senderHash: string | null;
  readonly senderVerified: boolean;
  readonly state: NativeSessionState;
  readonly reason: string | null;
  readonly walkAll: string | null;
  readonly walkGuarded: string | null;
  readonly instructions: string | null;
  readonly transcript: string | null;
  readonly turns: number;
  readonly lastStartedAt: number | null;
  readonly lastEndedAt: number | null;
  readonly lastOutcome: string | null;
  readonly handedOverAt: number | null;
  readonly createdAt: number;
}

interface SessionRow {
  readonly id: string;
  readonly run_id: string;
  readonly step_id: string;
  readonly rule_id: string;
  readonly rule_version: number;
  readonly account_id: string;
  readonly workspace: string;
  readonly project_id: string;
  readonly checkout: string;
  readonly worktree: string;
  readonly worktree_kind: 'detached' | 'branch';
  readonly mode: NativeSessionMode;
  readonly thread_key: string | null;
  readonly sender_hash: string | null;
  readonly sender_verified: number;
  readonly state: NativeSessionState;
  readonly reason: string | null;
  readonly walk_all: string | null;
  readonly walk_guarded: string | null;
  readonly instructions: string | null;
  readonly transcript: string | null;
  readonly turns: number;
  readonly last_started_at: number | null;
  readonly last_ended_at: number | null;
  readonly last_outcome: string | null;
  readonly handed_over_at: number | null;
  readonly created_at: number;
}

function recordOf(row: SessionRow): NativeSessionRecord {
  return {
    id: row.id,
    runId: row.run_id,
    stepId: row.step_id,
    ruleId: row.rule_id,
    ruleVersion: row.rule_version,
    accountId: row.account_id,
    workspace: row.workspace,
    projectId: row.project_id,
    checkout: row.checkout,
    worktree: row.worktree,
    worktreeKind: row.worktree_kind,
    mode: row.mode,
    threadKey: row.thread_key,
    senderHash: row.sender_hash,
    senderVerified: row.sender_verified === 1,
    state: row.state,
    reason: row.reason,
    walkAll: row.walk_all,
    walkGuarded: row.walk_guarded,
    instructions: row.instructions,
    transcript: row.transcript,
    turns: row.turns,
    lastStartedAt: row.last_started_at,
    lastEndedAt: row.last_ended_at,
    lastOutcome: row.last_outcome,
    handedOverAt: row.handed_over_at,
    createdAt: row.created_at,
  };
}

/** What a new session's record is made from. */
export interface NewNativeSession {
  readonly runId: string;
  readonly stepId: string;
  readonly ruleId: string;
  readonly ruleVersion: number;
  readonly accountId: string;
  readonly workspace: string;
  readonly projectId: string;
  readonly checkout: string;
  readonly worktree: string;
  readonly worktreeKind: 'detached' | 'branch';
  readonly mode: NativeSessionMode;
  readonly threadKey: string | null;
  readonly senderHash: string | null;
  readonly senderVerified: boolean;
}

/** A turn's row, as the steps read it: never its token. */
export interface NativeTurnRecord {
  readonly id: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly marker: string;
  readonly report: readonly string[] | null;
  readonly state: 'waiting' | 'running' | 'ended';
  readonly outcome: NativeTurnOutcome | null;
  readonly reason: string | null;
  readonly reported: string | null;
  readonly changed: readonly ChangedFile[];
  readonly denials: readonly NativeDenial[];
  readonly deadlineMs: number;
  readonly createdAt: number;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
}

interface TurnRow {
  readonly id: string;
  readonly session_id: string;
  readonly run_id: string;
  readonly step_id: string;
  readonly marker: string;
  readonly report: string | null;
  readonly state: 'waiting' | 'running' | 'ended';
  readonly outcome: NativeTurnOutcome | null;
  readonly reason: string | null;
  readonly reported: string | null;
  readonly changed: string | null;
  readonly denials: string | null;
  readonly deadline_ms: number;
  readonly created_at: number;
  readonly started_at: number | null;
  readonly ended_at: number | null;
}

function turnOf(row: TurnRow): NativeTurnRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    runId: row.run_id,
    stepId: row.step_id,
    marker: row.marker,
    report: row.report === null ? null : (JSON.parse(row.report) as string[]),
    state: row.state,
    outcome: row.outcome,
    reason: row.reason,
    reported: row.reported,
    changed: row.changed === null ? [] : (JSON.parse(row.changed) as ChangedFile[]),
    denials: row.denials === null ? [] : (JSON.parse(row.denials) as NativeDenial[]),
    deadlineMs: row.deadline_ms,
    createdAt: row.created_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}

const TURN_COLUMNS =
  'id, session_id, run_id, step_id, marker, report, state, outcome, reason, reported, changed, denials, deadline_ms, created_at, started_at, ended_at';

/** Why a turn may not start now: a limit reached and when it frees, or the session's waiting items full. */
export type NativeTurnLimit =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly limit: 'workflow-hour' | 'mac-hour' | 'at-once' | 'sender-hour';
      readonly until: number | null;
    };

const tokenHash = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest();

/**
 * What a session's item holds, sealed: the sender's words in their envelope, the turn's prompt, and later its summary;
 * and the Waiting for you item the person's mapping allows, kept for when the session is handed over before the turn
 * runs (§6.3) — none when the workflow keeps no items in the Queue.
 */
export interface NativeItemContent {
  readonly item: string;
  readonly prompt: string;
  readonly summary?: string;
  readonly forYou?: NativeForYou | undefined;
  /**
   * The entries of Claude Code's shared memory folder that changed while the turn ran (§7.3; M4), by their paths in it:
   * most likely the person's own writes, kept with the turn's item for the person to see.
   */
  readonly memoryChanged?: readonly string[] | undefined;
}

/** A delivery's Waiting for you item, as its record holds it: the mapped item, if any, and whether it was released. */
export interface NativeForYou {
  readonly item: QueueItemContent | null;
  readonly released: boolean;
}

export interface NativeItem {
  readonly id: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly state: 'waiting' | 'given' | 'done' | 'left';
  readonly content: NativeItemContent;
}

interface ItemRow {
  readonly id: string;
  readonly session_id: string;
  readonly turn_id: string;
  readonly state: NativeItem['state'];
  readonly encrypted_item: Uint8Array;
}

function itemLocation(id: string): {
  readonly table: 'native_session_items';
  readonly column: 'encryptedItem';
  readonly key: readonly [{ readonly type: 'text'; readonly value: string }];
} {
  return { table: 'native_session_items', column: 'encryptedItem', key: [{ type: 'text', value: id }] };
}

/** The sealed key's location, for the cipher's associated data. */
const KEY_LOCATION: {
  readonly table: 'native_session_key';
  readonly column: 'encryptedKey';
  readonly key: readonly [{ readonly type: 'integer'; readonly value: 1 }];
} = { table: 'native_session_key', column: 'encryptedKey', key: [{ type: 'integer', value: 1 }] };

export class NativeSessionStore {
  readonly #store: EventDatabase;
  readonly #cipher: ProjectionCipher | null;
  #key: Buffer | null = null;

  constructor(store: EventDatabase, cipher: ProjectionCipher | null = null) {
    this.#store = store;
    this.#cipher = cipher;
  }

  get #db(): DatabaseSync {
    return this.#store.database;
  }

  /** The switch and the limits, as the person set them (§7.7, §7.9). */
  settings(): NativeSessionSettings {
    const row = this.#db
      .prepare(
        `SELECT native_sessions_on, native_turns_per_workflow_hour, native_turns_per_hour, native_turns_at_once,
                native_turns_per_sender_hour, native_waiting_max, native_turn_minutes
           FROM workflow_settings WHERE singleton = 1`,
      )
      .get() as Record<string, number> | undefined;
    return {
      on: row?.native_sessions_on === 1,
      limits: {
        turnsPerWorkflowHour: row?.native_turns_per_workflow_hour ?? 0,
        turnsPerHour: row?.native_turns_per_hour ?? 0,
        turnsAtOnce: row?.native_turns_at_once ?? 0,
        turnsPerSenderHour: row?.native_turns_per_sender_hour ?? 0,
        waitingMax: row?.native_waiting_max ?? 0,
        turnMinutes: row?.native_turn_minutes ?? 20,
      },
    };
  }

  /** The switch and the limits set (§7.7, §7.9): only what is given changes; the columns' own CHECKs bound each. */
  setSettings(
    next: { readonly on?: boolean; readonly limits?: Partial<NativeSessionLimits> },
    now: number,
  ): NativeSessionSettings {
    const columns: Readonly<Record<keyof NativeSessionLimits, string>> = {
      turnsPerWorkflowHour: 'native_turns_per_workflow_hour',
      turnsPerHour: 'native_turns_per_hour',
      turnsAtOnce: 'native_turns_at_once',
      turnsPerSenderHour: 'native_turns_per_sender_hour',
      waitingMax: 'native_waiting_max',
      turnMinutes: 'native_turn_minutes',
    };
    this.#store.immediate(() => {
      if (next.on !== undefined)
        this.#db
          .prepare('UPDATE workflow_settings SET native_sessions_on = ?, updated_at = ? WHERE singleton = 1')
          .run(next.on ? 1 : 0, now);
      for (const [name, value] of Object.entries(next.limits ?? {})) {
        const column = columns[name as keyof NativeSessionLimits];
        if (column !== undefined && typeof value === 'number')
          this.#db
            .prepare(`UPDATE workflow_settings SET ${column} = ?, updated_at = ? WHERE singleton = 1`)
            .run(value, now);
      }
    });
    return this.settings();
  }

  /** Whether the event service collects at all: `disable-all` switches it off (§7.9), and with it every turn. */
  eventsOn(): boolean {
    const row = this.#db.prepare('SELECT enabled FROM event_settings WHERE singleton = 1').get() as
      | { enabled: number }
      | undefined;
    return row?.enabled === 1;
  }

  /**
   * The authority a turn starts under, asked before every turn (§7.8; review H1), each refused by its closed reason:
   * the event service switched on (`EVENTS_OFF`), the run that delivered it still live (`RUN_ENDED`), and the version
   * its session was started under still the workflow's active one (`VERSION_NOT_ACTIVE`). Null when all hold. A rule's
   * session target outside a flow (§5.1) delivers with no run: its authority is the switch and the active version alone.
   */
  authority(turnId: string): 'EVENTS_OFF' | 'RUN_ENDED' | 'VERSION_NOT_ACTIVE' | null {
    if (!this.eventsOn()) return 'EVENTS_OFF';
    const row = this.#db
      .prepare(
        `SELECT r.state AS run_state, s.rule_id, s.rule_version, s.step_id FROM native_turns AS t
           JOIN native_sessions AS s ON s.id = t.session_id
           LEFT JOIN workflow_runs AS r ON r.id = t.run_id
          WHERE t.id = ?`,
      )
      .get(turnId) as { run_state: string | null; rule_id: string; rule_version: number; step_id: string } | undefined;
    if (row === undefined) return 'RUN_ENDED';
    const runless = isTargetSessionKey(row.step_id);
    if (!runless && (row.run_state === null || !['held', 'running', 'waiting'].includes(row.run_state)))
      return 'RUN_ENDED';
    const active = this.#db
      .prepare("SELECT 1 AS present FROM active_versions WHERE kind = 'rule' AND object_id = ? AND version = ?")
      .get(row.rule_id, row.rule_version);
    return active === undefined ? 'VERSION_NOT_ACTIVE' : null;
  }

  /** The sessions whose running turn an ending of authority asked to stop (H1). */
  stopsAsked(): readonly string[] {
    return nativeStopsAsked(this.#db);
  }

  /**
   * The sender's keyed hash (§2, §7.7): HMAC-SHA-256 under a key of this database's own, made on first use and sealed by
   * the event service's cipher. Never the sender, and never comparable with another installation's.
   */
  async senderHash(sender: string): Promise<string> {
    if (this.#key === null) {
      if (this.#cipher === null) throw new Error('the sender key needs the event service’s cipher');
      const row = this.#db.prepare('SELECT encrypted_key FROM native_session_key WHERE singleton = 1').get() as
        | { encrypted_key: Uint8Array }
        | undefined;
      if (row !== undefined) this.#key = await this.#cipher.decrypt(KEY_LOCATION, row.encrypted_key);
      else {
        const made = randomBytes(32);
        const sealed = await this.#cipher.encrypt(KEY_LOCATION, made);
        this.#store.immediate(() =>
          this.#db
            .prepare('INSERT OR IGNORE INTO native_session_key (singleton, encrypted_key) VALUES (1, ?)')
            .run(sealed),
        );
        const kept = this.#db.prepare('SELECT encrypted_key FROM native_session_key WHERE singleton = 1').get() as {
          encrypted_key: Uint8Array;
        };
        this.#key = await this.#cipher.decrypt(KEY_LOCATION, kept.encrypted_key);
      }
    }
    return createHmac('sha256', this.#key).update(sender.normalize('NFC').toLowerCase(), 'utf8').digest('hex');
  }

  /** The session a start step of a run made, if any (W8). */
  sessionOf(runId: string, stepId: string): NativeSessionRecord | null {
    const row = this.#db.prepare('SELECT * FROM native_sessions WHERE run_id = ? AND step_id = ?').get(runId, stepId) as
      | SessionRow
      | undefined;
    return row === undefined ? null : recordOf(row);
  }

  session(id: string): NativeSessionRecord | null {
    const row = this.#db.prepare('SELECT * FROM native_sessions WHERE id = ?').get(id) as SessionRow | undefined;
    return row === undefined ? null : recordOf(row);
  }

  /**
   * Records a session before anything runs (W8), or gives back the one this run's step recorded already. Its id is a
   * UUID Agent Comms picks, given as `--session-id` on its first turn and `--resume` after.
   */
  recordSession(input: NewNativeSession, now: number): NativeSessionRecord {
    return this.#store.immediate(() => {
      const existing = this.sessionOf(input.runId, input.stepId);
      if (existing !== null) return existing;
      const id = randomUUID();
      this.#db
        .prepare(
          `INSERT INTO native_sessions
             (id, run_id, step_id, rule_id, rule_version, account_id, workspace, project_id, checkout, worktree,
              worktree_kind, mode, thread_key, sender_hash, sender_verified, state, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'recording', ?, ?)`,
        )
        .run(
          id,
          input.runId,
          input.stepId,
          input.ruleId,
          input.ruleVersion,
          input.accountId,
          input.workspace,
          input.projectId,
          input.checkout,
          input.worktree,
          input.worktreeKind,
          input.mode,
          input.threadKey,
          input.senderHash,
          input.senderVerified ? 1 : 0,
          now,
          now,
        );
      return this.session(id) as NativeSessionRecord;
    });
  }

  /** A recording session made ready: its walk's and instruction files' digests, once its worktree is there. */
  sessionReady(
    id: string,
    digests: { readonly walkAll: string; readonly walkGuarded: string; readonly instructions: string },
    now: number,
  ): void {
    this.#store.immediate(() =>
      this.#db
        .prepare(
          `UPDATE native_sessions SET state = 'ready', walk_all = ?, walk_guarded = ?, instructions = ?, updated_at = ?
            WHERE id = ? AND state = 'recording'`,
        )
        .run(digests.walkAll, digests.walkGuarded, digests.instructions, now, id),
    );
  }

  /** A session that may get no further turn: refused at its start, or ended, with its closed reason. */
  sessionEnded(id: string, state: 'refused' | 'ended', reason: string | null, now: number): void {
    this.#store.immediate(() =>
      this.#db
        .prepare(
          `UPDATE native_sessions SET state = ?, reason = ?, updated_at = ?
            WHERE id = ? AND state IN ('recording', 'ready')`,
        )
        .run(state, reason, now, id),
    );
  }

  /**
   * Hands a session over (§6.3), marked before anything opens: no turn starts in it again, and Find sees it as
   * `watched`. False when a turn is running (Open session is offered only between turns, §6.1) or it has ended.
   */
  handOver(id: string, now: number): boolean {
    return this.#store.immediate(() => {
      const running = this.#db.prepare("SELECT 1 FROM native_turns WHERE session_id = ? AND state = 'running'").get(id);
      if (running !== undefined) return false;
      const changed = this.#db
        .prepare(
          `UPDATE native_sessions SET state = 'handed-over', handed_over_at = ?, updated_at = ?
            WHERE id = ? AND state IN ('ready', 'handed-over')`,
        )
        .run(now, now, id).changes;
      return changed === 1;
    });
  }

  /**
   * The started sessions a Find may return (§5.2): the same workflow, version and workspace, and either made by this run
   * or for the same thread from the same verified sender. Never one that served another sender, thread, workflow or
   * workspace, nor one started under another version, whose mode and instruction files that version did not approve
   * (review M1). Newest first.
   */
  candidates(input: {
    readonly ruleId: string;
    readonly ruleVersion: number;
    readonly workspace: string;
    readonly runId: string;
    readonly threadKey: string | null;
    readonly senderHash: string | null;
    readonly senderVerified: boolean;
  }): readonly NativeSessionRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT * FROM native_sessions
          WHERE rule_id = ? AND rule_version = ? AND workspace = ? AND state IN ('ready', 'handed-over')
            AND (run_id = ? OR (? = 1 AND sender_verified = 1 AND thread_key IS NOT NULL AND thread_key = ?
                                AND sender_hash IS NOT NULL AND sender_hash = ?))
          ORDER BY COALESCE(last_ended_at, last_started_at, created_at) DESC, id ASC`,
      )
      .all(
        input.ruleId,
        input.ruleVersion,
        input.workspace,
        input.runId,
        input.senderVerified && input.threadKey !== null && input.senderHash !== null ? 1 : 0,
        input.threadKey,
        input.senderHash,
      ) as unknown as SessionRow[];
    return rows.map(recordOf);
  }

  /** A turn by its delivery's id. */
  turn(id: string): NativeTurnRecord | null {
    const row = this.#db.prepare(`SELECT ${TURN_COLUMNS} FROM native_turns WHERE id = ?`).get(id) as
      | TurnRow
      | undefined;
    return row === undefined ? null : turnOf(row);
  }

  /** The turn running in a session now, if any. */
  runningTurn(sessionId: string): NativeTurnRecord | null {
    const row = this.#db
      .prepare(`SELECT ${TURN_COLUMNS} FROM native_turns WHERE session_id = ? AND state = 'running'`)
      .get(sessionId) as TurnRow | undefined;
    return row === undefined ? null : turnOf(row);
  }

  /** The turns waiting for a session, oldest first. */
  waitingTurns(sessionId: string): readonly NativeTurnRecord[] {
    return (
      this.#db
        .prepare(
          `SELECT ${TURN_COLUMNS} FROM native_turns WHERE session_id = ? AND state = 'waiting' ORDER BY created_at, id`,
        )
        .all(sessionId) as unknown as TurnRow[]
    ).map(turnOf);
  }

  /**
   * Records a turn for a delivery before `claude` starts (§5.3), waiting: or gives back the one recorded for it already.
   * Refused (`null`) when the session already has the most items waiting it may have (`TOO_MANY_WAITING`).
   */
  recordTurn(
    input: {
      readonly deliveryId: string;
      readonly sessionId: string;
      readonly runId: string;
      readonly stepId: string;
      readonly ruleId: string;
      readonly senderHash: string | null;
      readonly report: readonly string[] | null;
    },
    now: number,
  ): NativeTurnRecord | null {
    return this.#store.immediate(() => {
      const existing = this.turn(input.deliveryId);
      if (existing !== null) return existing;
      const { limits } = this.settings();
      const waiting = this.#db
        .prepare("SELECT COUNT(*) AS count FROM native_turns WHERE session_id = ? AND state = 'waiting'")
        .get(input.sessionId) as { count: number };
      if (waiting.count >= limits.waitingMax) return null;
      this.#db
        .prepare(
          `INSERT INTO native_turns
             (id, session_id, run_id, step_id, rule_id, sender_hash, marker, token_hash, report, state, deadline_ms, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`,
        )
        .run(
          input.deliveryId,
          input.sessionId,
          input.runId,
          input.stepId,
          input.ruleId,
          input.senderHash,
          randomBytes(MARKER_BYTES).toString('hex'),
          // No token yet: a placeholder hash no token has, replaced when the turn starts.
          randomBytes(32).toString('hex'),
          input.report === null ? null : JSON.stringify(input.report),
          limits.turnMinutes * 60_000,
          now,
        );
      return this.turn(input.deliveryId);
    });
  }

  /** Whether one more turn may start now for `ruleId` from `senderHash` (§7.7); when not, which limit and when it frees. */
  turnLimit(ruleId: string, senderHash: string | null, now: number): NativeTurnLimit {
    const { limits } = this.settings();
    const since = now - HOUR_MS;
    const freed = (sql: string, args: readonly (string | number)[], max: number): number | null | undefined => {
      if (max <= 0) return null;
      const rows = this.#db.prepare(sql).all(...args) as Array<{ at: number }>;
      if (rows.length < max) return undefined;
      return (rows[rows.length - max] as { at: number }).at + HOUR_MS;
    };
    const running = this.#db.prepare("SELECT COUNT(*) AS count FROM native_turns WHERE state = 'running'").get() as {
      count: number;
    };
    if (running.count >= limits.turnsAtOnce) return { ok: false, limit: 'at-once', until: null };
    const started = 'SELECT started_at AS at FROM native_turns WHERE started_at IS NOT NULL AND started_at > ?';
    const own = freed(`${started} AND rule_id = ? ORDER BY started_at`, [since, ruleId], limits.turnsPerWorkflowHour);
    if (own !== undefined) return { ok: false, limit: 'workflow-hour', until: own };
    const mac = freed(`${started} ORDER BY started_at`, [since], limits.turnsPerHour);
    if (mac !== undefined) return { ok: false, limit: 'mac-hour', until: mac };
    // Messages with no sender Agent Comms can read share one sender's limit: never none (review, low).
    const sender =
      senderHash === null
        ? freed(`${started} AND sender_hash IS NULL ORDER BY started_at`, [since], limits.turnsPerSenderHour)
        : freed(`${started} AND sender_hash = ? ORDER BY started_at`, [since, senderHash], limits.turnsPerSenderHour);
    if (sender !== undefined) return { ok: false, limit: 'sender-hour', until: sender };
    return { ok: true };
  }

  /**
   * Starts a waiting turn, if the limits let it: a fresh token, whose hash replaces the placeholder, given back once and
   * never kept. Null when the turn is not waiting, another runs in its session, or a limit holds it.
   */
  startTurn(id: string, now: number): { readonly turn: NativeTurnRecord; readonly token: string } | null {
    return this.#store.immediate(() => {
      const turn = this.turn(id);
      if (turn === null || turn.state !== 'waiting') return null;
      if (this.runningTurn(turn.sessionId) !== null) return null;
      const session = this.session(turn.sessionId);
      if (session === null || session.state !== 'ready') return null;
      const row = this.#db.prepare('SELECT rule_id, sender_hash FROM native_turns WHERE id = ?').get(id) as {
        rule_id: string;
        sender_hash: string | null;
      };
      if (!this.turnLimit(row.rule_id, row.sender_hash, now).ok) return null;
      const token = randomBytes(TOKEN_BYTES).toString('hex');
      // Its deadline from the limit as it is now, when it starts, never as it was when it was recorded (review, low).
      this.#db
        .prepare(
          "UPDATE native_turns SET state = 'running', token_hash = ?, started_at = ?, deadline_ms = ? WHERE id = ? AND state = 'waiting'",
        )
        .run(tokenHash(token).toString('hex'), now, this.settings().limits.turnMinutes * 60_000, id);
      this.#db
        .prepare('UPDATE native_sessions SET last_started_at = ?, turns = turns + 1, updated_at = ? WHERE id = ?')
        .run(now, now, turn.sessionId);
      return { turn: this.turn(id) as NativeTurnRecord, token };
    });
  }

  /**
   * The running turn a token belongs to (§4), compared in constant time with each running turn's token hash; null for
   * no token, a spent one, or any other. `CLAUDE_CODE_SESSION_ID` is never asked.
   */
  turnForToken(token: unknown): { readonly sessionId: string; readonly turnId: string } | null {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/u.test(token)) return null;
    const given = tokenHash(token);
    const rows = this.#db
      .prepare("SELECT id, session_id, token_hash FROM native_turns WHERE state = 'running'")
      .all() as Array<{ id: string; session_id: string; token_hash: string }>;
    let found: { sessionId: string; turnId: string } | null = null;
    for (const row of rows) {
      const kept = Buffer.from(row.token_hash, 'hex');
      if (kept.length === given.length && timingSafeEqual(kept, given) && found === null)
        found = { sessionId: row.session_id, turnId: row.id };
    }
    return found;
  }

  /** A running turn ended: how, what it reported, what it changed and was refused; its token spent with it. */
  turnEnded(
    id: string,
    end: {
      readonly outcome: NativeTurnOutcome;
      readonly reason: NativeTurnReason | null;
      readonly reported: string | null;
      readonly changed: readonly ChangedFile[];
      readonly denials: readonly NativeDenial[];
      readonly transcript: string | null;
      readonly walk: { readonly all: string; readonly guarded: string } | null;
    },
    now: number,
  ): void {
    this.#store.immediate(() => {
      const turn = this.turn(id);
      if (turn === null || turn.state === 'ended') return;
      // An ending of authority asked a running turn to stop by recording its reason on it (H1): that reason is why it
      // ended, and it ended stopped.
      const asked = turn.state === 'running' ? turn.reason : null;
      this.#db
        .prepare(
          `UPDATE native_turns SET state = 'ended', outcome = ?, reason = ?, reported = ?, changed = ?, denials = ?,
                  token_hash = ?, ended_at = ?
            WHERE id = ? AND state != 'ended'`,
        )
        .run(
          asked === null ? end.outcome : 'stopped',
          asked ?? end.reason,
          // A word only from a turn that completed (security review, M3): never from one that failed or was stopped.
          asked === null && end.outcome === 'completed' ? end.reported : null,
          JSON.stringify(end.changed.slice(0, MAX_CHANGED)),
          JSON.stringify(end.denials.slice(0, MAX_CHANGED)),
          randomBytes(32).toString('hex'),
          now,
          id,
        );
      this.#db
        .prepare(
          `UPDATE native_sessions SET last_ended_at = ?, last_outcome = ?, transcript = COALESCE(?, transcript),
                  walk_all = COALESCE(?, walk_all), walk_guarded = COALESCE(?, walk_guarded), updated_at = ?
            WHERE id = ?`,
        )
        .run(
          now,
          asked ?? end.reason ?? end.outcome,
          end.transcript,
          end.walk?.all ?? null,
          end.walk?.guarded ?? null,
          now,
          turn.sessionId,
        );
    });
  }

  /**
   * A running turn the program never started for — not found where it may be trusted, its version not checked, the
   * worktree gone (`NativeTurnResult`'s `refused`) — ended `failed` with its reason, or `stopped` when a Stop came first
   * (`STOPPED_BY_YOU`; review H1), its token spent, and not counted among the session's turns, so the next one starts
   * the conversation rather than resuming one never made (review, low).
   */
  turnRefused(id: string, reason: string, now: number): void {
    this.#store.immediate(() => {
      const turn = this.turn(id);
      if (turn === null || turn.state !== 'running') return;
      this.#db
        .prepare(
          `UPDATE native_turns SET state = 'ended', outcome = ?, reason = COALESCE(reason, ?), changed = '[]',
                  denials = '[]', token_hash = ?, ended_at = ?
            WHERE id = ? AND state = 'running'`,
        )
        .run(reason === 'STOPPED_BY_YOU' ? 'stopped' : 'failed', reason, randomBytes(32).toString('hex'), now, id);
      this.#db
        .prepare(
          `UPDATE native_sessions SET turns = MAX(turns - 1, 0), last_ended_at = ?, last_outcome = ?, updated_at = ?
            WHERE id = ?`,
        )
        .run(now, turn.reason ?? reason, now, turn.sessionId);
    });
  }

  /**
   * A waiting turn of a session handed over (§6.3), given to the person: in one transaction, `leave` writes its Waiting
   * for you item (or nothing, when none can be made), the turn ends `stopped`, `HANDED_TO_YOU`, and its lane item is
   * left. False when the turn was no longer waiting, and nothing was written.
   */
  turnToYou(id: string, now: number, leave: ((database: DatabaseSync) => void) | null): boolean {
    return this.#store.immediate(() => {
      const changed = this.#db
        .prepare(
          "UPDATE native_turns SET state = 'ended', outcome = 'stopped', reason = 'HANDED_TO_YOU', ended_at = ? WHERE id = ? AND state = 'waiting'",
        )
        .run(now, id).changes;
      if (changed !== 1) return false;
      leave?.(this.#db);
      this.#db.prepare("UPDATE native_session_items SET state = 'left' WHERE turn_id = ?").run(id);
      return true;
    });
  }

  /** A waiting turn that never started — handed over, refused before it ran — ended with its reason. */
  turnDropped(id: string, reason: string, now: number): void {
    this.#store.immediate(() =>
      this.#db
        .prepare(
          "UPDATE native_turns SET state = 'ended', outcome = 'stopped', reason = ?, ended_at = ? WHERE id = ? AND state = 'waiting'",
        )
        .run(reason, now, id),
    );
  }

  /**
   * On the event service's start (§5.4): every turn recorded running is ended by its marker and recorded stopped,
   * `SERVICE_RESTARTED`. Its item stays where it is; nothing re-runs it by itself. Gives back how many it ended.
   */
  async restartCheck(
    now: number,
    options: { readonly graceMs?: number; readonly end?: typeof endMarked } = {},
  ): Promise<number> {
    const end = options.end ?? endMarked;
    const running = this.#db.prepare("SELECT id, marker FROM native_turns WHERE state = 'running'").all() as Array<{
      id: string;
      marker: string;
    }>;
    for (const turn of running) await end(turn.marker, options.graceMs ?? 5_000);
    for (const turn of running)
      this.turnEnded(
        turn.id,
        {
          outcome: 'stopped',
          reason: 'SERVICE_RESTARTED',
          reported: null,
          changed: [],
          denials: [],
          transcript: null,
          walk: null,
        },
        now,
      );
    return running.length;
  }

  /** The summary hold of a step that sends a summary on (§5.3), if any. */
  summaryHold(runId: string, stepId: string): 'held' | 'released' | 'dropped' | null {
    const row = this.#db
      .prepare('SELECT state FROM native_summary_holds WHERE run_id = ? AND step_id = ?')
      .get(runId, stepId) as { state: 'held' | 'released' | 'dropped' } | undefined;
    return row?.state ?? null;
  }

  /**
   * Whether a summary may go on from `stepId` now (§5.3): one that matches no secret pattern always may; one that does
   * is held, the first time it is seen, until the person releases it (it goes) or drops it (it goes empty).
   */
  summaryGate(runId: string, stepId: string, summary: string, now: number): 'send' | 'held' | 'dropped' {
    const hold = this.summaryHold(runId, stepId);
    if (hold === 'released') return 'send';
    if (hold === 'dropped') return 'dropped';
    if (hold === 'held') return 'held';
    if (!holdsLikelySecret(summary)) return 'send';
    this.#store.immediate(() =>
      this.#db
        .prepare(
          "INSERT OR IGNORE INTO native_summary_holds (run_id, step_id, state, held_at) VALUES (?, ?, 'held', ?)",
        )
        .run(runId, stepId, now),
    );
    return 'held';
  }

  /** The person's answer to a held summary: released, it goes; dropped, it goes empty. False when nothing was held. */
  settleSummary(runId: string, stepId: string, answer: 'released' | 'dropped', now: number): boolean {
    return this.#store.immediate(
      () =>
        this.#db
          .prepare(
            "UPDATE native_summary_holds SET state = ?, settled_at = ? WHERE run_id = ? AND step_id = ? AND state = 'held'",
          )
          .run(answer, now, runId, stepId).changes === 1,
    );
  }

  /*
   * A started session's own lane (§4): one item per turn, sealed — what the sender wrote, enveloped, and the turn's
   * fixed prompt — keyed by the session, never by a name, so no workflow can name it, bind it or read it. It is in no
   * lane list, and the MCP queue tools never show it; only the turn's token reads it.
   */

  /** Puts a turn's item in its session's lane, sealed; or gives back the one put there for that turn already. */
  async putItem(
    input: { readonly sessionId: string; readonly turnId: string; readonly content: NativeItemContent },
    now: number,
  ): Promise<string> {
    const existing = this.#db.prepare('SELECT id FROM native_session_items WHERE turn_id = ?').get(input.turnId) as
      | { id: string }
      | undefined;
    if (existing !== undefined) return existing.id;
    if (this.#cipher === null) throw new Error('a session item is sealed by the event service’s cipher');
    const id = `q_${randomBytes(12).toString('hex')}`;
    const sealed = await this.#cipher.encrypt(itemLocation(id), Buffer.from(JSON.stringify(input.content), 'utf8'));
    this.#store.immediate(() =>
      this.#db
        .prepare(
          `INSERT OR IGNORE INTO native_session_items (id, session_id, turn_id, state, encrypted_item, created_at)
           VALUES (?, ?, ?, 'waiting', ?, ?)`,
        )
        .run(id, input.sessionId, input.turnId, sealed, now),
    );
    const kept = this.#db.prepare('SELECT id FROM native_session_items WHERE turn_id = ?').get(input.turnId) as {
      id: string;
    };
    return kept.id;
  }

  /** A turn's item: its id, state and what it holds, opened; null when there is none. */
  async itemOfTurn(turnId: string): Promise<NativeItem | null> {
    const row = this.#db
      .prepare('SELECT id, session_id, turn_id, state, encrypted_item FROM native_session_items WHERE turn_id = ?')
      .get(turnId) as ItemRow | undefined;
    return row === undefined ? null : this.#openItem(row);
  }

  /** An item of a session's own lane, by its id: never another session's. */
  async itemOf(sessionId: string, itemId: string): Promise<NativeItem | null> {
    const row = this.#db
      .prepare(
        'SELECT id, session_id, turn_id, state, encrypted_item FROM native_session_items WHERE id = ? AND session_id = ?',
      )
      .get(itemId, sessionId) as ItemRow | undefined;
    return row === undefined ? null : this.#openItem(row);
  }

  async #openItem(row: ItemRow): Promise<NativeItem> {
    if (this.#cipher === null) throw new Error('a session item is opened by the event service’s cipher');
    const content = JSON.parse(
      (await this.#cipher.decrypt(itemLocation(row.id), row.encrypted_item)).toString('utf8'),
    ) as NativeItemContent;
    return { id: row.id, sessionId: row.session_id, turnId: row.turn_id, state: row.state, content };
  }

  /** A turn's item marked: given to its turn, done when the turn ended, left when it went to Waiting for you. */
  markItem(turnId: string, state: 'given' | 'done' | 'left', now: number): void {
    this.#store.immediate(() =>
      this.#db
        .prepare('UPDATE native_session_items SET state = ?, read_at = COALESCE(read_at, ?) WHERE turn_id = ?')
        .run(state, state === 'given' ? now : null, turnId),
    );
  }

  /** A turn's item sealed again with what it now holds: its prompt, once the item's id could be named in it. */
  async rewriteItem(turnId: string, content: NativeItemContent): Promise<void> {
    const item = await this.itemOfTurn(turnId);
    if (item === null || this.#cipher === null) return;
    const sealed = await this.#cipher.encrypt(itemLocation(item.id), Buffer.from(JSON.stringify(content), 'utf8'));
    this.#store.immediate(() =>
      this.#db.prepare('UPDATE native_session_items SET encrypted_item = ? WHERE id = ?').run(sealed, item.id),
    );
  }

  /** The summary a turn reported, sealed with its item, for the wait step that keeps it in its run's record. */
  async keepSummary(turnId: string, summary: string): Promise<void> {
    const item = await this.itemOfTurn(turnId);
    if (item === null || this.#cipher === null) return;
    const sealed = await this.#cipher.encrypt(
      itemLocation(item.id),
      Buffer.from(JSON.stringify({ ...item.content, summary }), 'utf8'),
    );
    this.#store.immediate(() =>
      this.#db.prepare('UPDATE native_session_items SET encrypted_item = ? WHERE id = ?').run(sealed, item.id),
    );
  }

  /** The memory entries a turn saw change (§7.3; M4), sealed with its item: names only, never what they hold. */
  async keepMemoryChanged(turnId: string, names: readonly string[]): Promise<void> {
    const item = await this.itemOfTurn(turnId);
    if (item === null || this.#cipher === null || names.length === 0) return;
    const sealed = await this.#cipher.encrypt(
      itemLocation(item.id),
      Buffer.from(JSON.stringify({ ...item.content, memoryChanged: [...names] }), 'utf8'),
    );
    this.#store.immediate(() =>
      this.#db.prepare('UPDATE native_session_items SET encrypted_item = ? WHERE id = ?').run(sealed, item.id),
    );
  }

  /** Which started session a flow's delivery goes to, written with the delivery (inside its transaction). */
  static mapDeliveryInTransaction(database: DatabaseSync, deliveryId: string, sessionId: string): void {
    database
      .prepare('INSERT OR IGNORE INTO native_session_deliveries (delivery_id, session_id) VALUES (?, ?)')
      .run(deliveryId, sessionId);
  }

  /** The started session a delivery goes to, or null when it goes to none. */
  sessionOfDelivery(deliveryId: string): string | null {
    const row = this.#db
      .prepare('SELECT session_id FROM native_session_deliveries WHERE delivery_id = ?')
      .get(deliveryId) as { session_id: string } | undefined;
    return row?.session_id ?? null;
  }

  /** Records the instruction files a version's start step was approved against, for one project (§7.5). */
  approveInstructions(input: NativeInstructionsApproved, now: number): void {
    this.#store.immediate(() => NativeSessionStore.approveInstructionsInTransaction(this.#db, input, now));
  }

  /**
   * The same, inside the caller's transaction: the activation's pointer transaction, once the person's approval has
   * committed (review H2). Never written when a version is only prepared, so a declined approval leaves what was.
   */
  static approveInstructionsInTransaction(
    database: DatabaseSync,
    input: NativeInstructionsApproved,
    now: number,
  ): void {
    database
      .prepare(
        `INSERT INTO native_instruction_approvals (rule_id, rule_version, step_id, project_id, digest, files, approved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (rule_id, rule_version, step_id, project_id)
           DO UPDATE SET digest = excluded.digest, files = excluded.files, approved_at = excluded.approved_at`,
      )
      .run(
        input.ruleId,
        input.ruleVersion,
        input.stepId,
        input.projectId,
        input.digest,
        JSON.stringify(input.files),
        now,
      );
  }

  /** The instruction files' digest a version's start step was approved against for a project, or null. */
  approvedInstructions(ruleId: string, ruleVersion: number, stepId: string, projectId: string): string | null {
    const row = this.#db
      .prepare(
        'SELECT digest FROM native_instruction_approvals WHERE rule_id = ? AND rule_version = ? AND step_id = ? AND project_id = ?',
      )
      .get(ruleId, ruleVersion, stepId, projectId) as { digest: string } | undefined;
    return row?.digest ?? null;
  }

  /** What became of an ended session's worktree, in its reason: removed, or kept and why (the run view says where). */
  worktreeSettled(id: string, reason: string, now: number): void {
    this.#store.immediate(() =>
      this.#db
        .prepare("UPDATE native_sessions SET reason = ?, updated_at = ? WHERE id = ? AND state = 'ended'")
        .run(reason, now, id),
    );
  }

  /** Every started session, newest first: the person's list (§10), content-free. */
  list(): readonly NativeSessionRecord[] {
    return (
      this.#db.prepare('SELECT * FROM native_sessions ORDER BY created_at DESC, id').all() as unknown as SessionRow[]
    ).map(recordOf);
  }

  /** How many turns started after `since`, across the Mac: Settings' "This hour" beside its limit (§7.7, §9.4). */
  turnsStartedSince(since: number): number {
    return (
      this.#db
        .prepare('SELECT COUNT(*) AS count FROM native_turns WHERE started_at IS NOT NULL AND started_at > ?')
        .get(since) as { count: number }
    ).count;
  }

  /** A session's turns, oldest first. */
  turnsOf(sessionId: string): readonly NativeTurnRecord[] {
    return (
      this.#db
        .prepare(`SELECT ${TURN_COLUMNS} FROM native_turns WHERE session_id = ? ORDER BY created_at, id`)
        .all(sessionId) as unknown as TurnRow[]
    ).map(turnOf);
  }

  /**
   * Whether a summary of this session waits for the person (§5.3): a hold still `held` on a run the session started
   * or took a turn for. The hold names the step that would send it on, never the summary.
   */
  holdsSummary(sessionId: string): boolean {
    return this.heldSummaries(sessionId).length > 0;
  }

  /**
   * The summaries of this session that wait for the person (§5.3), newest first, at most `NATIVE_HELD_MAX`: each by
   * its run and the step that would send it on, so a page offers Release only for its own run's, and shows the text
   * that step would send.
   */
  heldSummaries(sessionId: string): readonly { readonly runId: string; readonly stepId: string }[] {
    return (
      this.#db
        .prepare(
          `SELECT run_id, step_id FROM native_summary_holds
            WHERE state = 'held'
              AND run_id IN (SELECT run_id FROM native_turns WHERE session_id = ? UNION SELECT run_id FROM native_sessions WHERE id = ?)
            ORDER BY held_at DESC, run_id, step_id
            LIMIT ?`,
        )
        .all(sessionId, sessionId, NATIVE_HELD_MAX) as Array<{ run_id: string; step_id: string }>
    ).map((row) => ({ runId: row.run_id, stepId: row.step_id }));
  }

  /** The sessions waiting for a turn, each with its oldest waiting turn: what the turn pump looks at. */
  nextTurns(): readonly NativeTurnRecord[] {
    return (
      this.#db
        .prepare(
          `SELECT ${TURN_COLUMNS} FROM native_turns AS t
            WHERE t.state = 'waiting'
              AND NOT EXISTS (SELECT 1 FROM native_turns AS r WHERE r.session_id = t.session_id AND r.state = 'running')
              AND t.created_at = (SELECT MIN(w.created_at) FROM native_turns AS w WHERE w.session_id = t.session_id AND w.state = 'waiting')
            ORDER BY t.created_at, t.id`,
        )
        .all() as unknown as TurnRow[]
    ).map(turnOf);
  }

  /**
   * Ends every session record idle past `idleMs` (§5.1): no turn running or waiting, nothing since. Gives back the
   * records ended, for their detached worktrees' removal.
   */
  endIdle(now: number, idleMs: number): readonly NativeSessionRecord[] {
    return this.#store.immediate(() => {
      const rows = this.#db
        .prepare(
          `SELECT * FROM native_sessions AS s
            WHERE s.state IN ('ready', 'handed-over')
              AND COALESCE(s.last_ended_at, s.last_started_at, s.created_at) <= ?
              AND NOT EXISTS (SELECT 1 FROM native_turns AS t WHERE t.session_id = s.id AND t.state IN ('waiting', 'running'))`,
        )
        .all(now - idleMs) as unknown as SessionRow[];
      for (const row of rows)
        this.#db
          .prepare(
            "UPDATE native_sessions SET state = 'ended', reason = COALESCE(reason, 'IDLE'), updated_at = ? WHERE id = ?",
          )
          .run(now, row.id);
      return rows.map((row) => recordOf({ ...row, state: 'ended' }));
    });
  }
}
