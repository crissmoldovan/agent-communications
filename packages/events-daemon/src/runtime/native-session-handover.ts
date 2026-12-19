import { CommsError } from '@agentcomms/core';
import { isTargetSessionKey } from '../domain/native-session.ts';
import { newQueueItemId, QUEUE_RETENTION_DEFAULT_MS, type QueueItemContent } from '../domain/queue-target.ts';
import type { EventDatabase } from '../store/database.ts';
import { queueDeadlines } from '../store/retention.ts';
import type { NativeHandOverResult } from './native-session-control.ts';
import type { NativeSessionStore } from './native-sessions.ts';
import type { ProjectionCipher } from './projections.ts';
import { queueItemLocation, ruleFor } from './queue-dispatcher.ts';
import { HandOffUnwritten } from './take-offers.ts';

/*
 * Handing a started session over (native sessions design 2026-11-21 §6.3; workspaces WS36), what Open session and Copy
 * the command run first, and what a turn or a Find does when it sees the session was opened elsewhere:
 *
 * 1. **Marked first,** before anything opens: no turn starts in it again, and Find sees it as `watched`. Never while a
 *    turn runs.
 * 2. **Its lane closed, losing nothing:** each turn still waiting becomes a Waiting for you item for the person, the
 *    same kind a delivery leaves when a session is full or handed over (`left-in-queue`): the item the person's mapping
 *    allows, or, for a workflow that keeps no items in the Queue, an item with nothing a sender wrote in it and the
 *    Queue's default retention, so the message is still there to act on. The turn ends `stopped`, `HANDED_TO_YOU`.
 * 3. **Its workspace recorded** in core's take store: each message the session was given, by its run, as handed to the
 *    session's id, so WS36's check at send asks the person before it sends from another workspace. Not best-effort: one
 *    that cannot be written is an error, and the app opens nothing; the session stays handed over, and asking again
 *    writes what is left.
 *
 * Each step is idempotent, so a hand-over asked again — or a session found opened after it was handed over — finishes
 * what an earlier one left.
 */

export interface NativeHandOverDeps {
  readonly store: EventDatabase;
  readonly cipher: Pick<ProjectionCipher, 'encrypt'>;
  readonly sessions: NativeSessionStore;
  /**
   * WS36: the messages of these runs recorded as handed to this session, in its worktree; throws `HandOffUnwritten`
   * when one cannot be written. Left out, nothing is recorded (a test's, or an owner with no take store).
   */
  readonly handOff?:
    | ((input: {
        readonly sessionId: string;
        readonly folder: string;
        readonly runs: readonly string[];
        readonly deliveries?: readonly string[] | undefined;
        readonly at: number;
      }) => Promise<void>)
    | undefined;
  readonly now: () => number;
  readonly newItemId?: ((now: number) => string) | undefined;
  /** Told after a Waiting for you item commits; never throws. */
  readonly onAppended?: (() => void) | undefined;
}

interface DeliveryRow {
  readonly decision_id: string;
  readonly event_id: string;
  readonly rule_id: string;
  readonly rule_version: number;
  readonly target_id: string;
  readonly target_version: number;
  readonly account_id: string;
  readonly whatsapp_message_id: string | null;
  readonly occurred_at: number;
}

/** A delivery's row, as a Waiting for you item is made from it: what it matched, and when the message arrived. */
function deliveryOf(store: EventDatabase, deliveryId: string): DeliveryRow | undefined {
  return store.database
    .prepare(
      `SELECT d.decision_id, decision.event_id, d.rule_id, d.rule_version, d.target_id, d.target_version, d.account_id,
              d.whatsapp_message_id, ingest.occurred_at
         FROM deliveries d
         JOIN decisions decision ON decision.id = d.decision_id
         JOIN ingest ON ingest.event_id = decision.event_id
        WHERE d.id = ?`,
    )
    .get(deliveryId) as DeliveryRow | undefined;
}

/**
 * A Waiting for you item's retention, from its workflow: the workflow's own Queue retention, or the Queue's default for
 * one that keeps none, since what waited for a session it handed over must still reach the person.
 */
function forYouRetention(queueMs: number | undefined): number {
  return queueMs ?? QUEUE_RETENTION_DEFAULT_MS;
}

/** The Waiting for you item a delivery left: the mapped one, or, with none, one holding nothing a sender wrote. */
function forYouItem(item: QueueItemContent | null | undefined): QueueItemContent {
  return item ?? { from: {} };
}

/** Hands a session over, with the three steps above. `handedOver` is false when a turn runs or the session has ended. */
export async function handOverNativeSession(
  deps: NativeHandOverDeps,
  sessionId: string,
): Promise<NativeHandOverResult> {
  const { sessions, store } = deps;
  const now = deps.now();
  if (!sessions.handOver(sessionId, now)) return { handedOver: false, waitingForYou: 0 };
  const record = sessions.session(sessionId);
  if (record === null) return { handedOver: false, waitingForYou: 0 };
  let waitingForYou = 0;
  for (const turn of sessions.waitingTurns(sessionId)) {
    const delivery = deliveryOf(store, turn.id);
    let rule: ReturnType<typeof ruleFor> | null = null;
    try {
      rule = delivery === undefined ? null : ruleFor(store, delivery.rule_id, delivery.rule_version);
    } catch {
      rule = null;
    }
    if (delivery === undefined || rule === null) {
      // Nothing left to make an item from: the turn still ends, so no turn runs in a session handed over.
      sessions.turnToYou(turn.id, deps.now(), null);
      continue;
    }
    const kept = (await sessions.itemOfTurn(turn.id))?.content.forYou;
    const itemId = (deps.newItemId ?? newQueueItemId)(deps.now());
    const sealed = await deps.cipher.encrypt(
      queueItemLocation(itemId),
      Buffer.from(JSON.stringify(forYouItem(kept?.item))),
    );
    const at = deps.now();
    const retention = forYouRetention(rule.retention.queueMs);
    const channel = rule.source.channel;
    let appended = false;
    sessions.turnToYou(turn.id, at, (database) => {
      const deadlines = queueDeadlines(at, retention, retention);
      appended =
        database
          .prepare(
            `INSERT OR IGNORE INTO queue_items
            (id, delivery_id, decision_id, event_id, rule_id, rule_version, target_id, target_version, account_id,
             channel, whatsapp_message_id, state, state_at, arrived_at, appended_at, retention_ms, expires_at,
             row_expires_at, released, encrypted_record)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            itemId,
            turn.id,
            delivery.decision_id,
            delivery.event_id,
            delivery.rule_id,
            delivery.rule_version,
            delivery.target_id,
            delivery.target_version,
            delivery.account_id,
            channel,
            channel === 'whatsapp' ? delivery.whatsapp_message_id : null,
            at,
            delivery.occurred_at,
            at,
            deadlines.retentionMs,
            deadlines.expiresAt,
            deadlines.rowExpiresAt,
            kept?.released === true ? 1 : 0,
            sealed,
          ).changes === 1;
    });
    if (appended) waitingForYou += 1;
  }
  if (waitingForYou > 0)
    try {
      deps.onAppended?.();
    } catch {
      // The committed items are unaffected; a watch is told again on its next look.
    }
  // A session a rule's session target started outside a flow has no run: its turns' deliveries say its messages.
  const runless = isTargetSessionKey(record.stepId);
  const turns = sessions.turnsOf(sessionId);
  const runs = runless ? [] : [...new Set([record.runId, ...turns.map((turn) => turn.runId)])];
  const deliveries = runless ? turns.map((turn) => turn.id) : [];
  try {
    await deps.handOff?.({
      sessionId,
      folder: record.worktree,
      runs,
      ...(deliveries.length === 0 ? {} : { deliveries }),
      at: deps.now(),
    });
  } catch (error) {
    if (!(error instanceof HandOffUnwritten)) throw error;
    throw new CommsError(
      'TRANSIENT',
      'the session is handed over, but which workspace it worked for could not be recorded, so do not open it yet',
      { details: { reason: 'HANDOFF_UNWRITTEN' }, hint: 'Hand it over again in a moment.' },
    );
  }
  return { handedOver: true, waitingForYou };
}
