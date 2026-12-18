import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import {
  type ApprovalStore,
  CommsError,
  type ConfigStore,
  clockTime,
  newBoundary,
  tenantOfAccountId,
  wrapUntrusted,
} from '@agentcomms/core';
import {
  buildSessionItem,
  buildSessionPrompt,
  buildSessionTurnPrompt,
  type JsonValue,
  type ResolvedContextPart,
} from '@agentcomms/events';
import type { CanonicalFullRuleDocument } from '../domain/activation-documents.ts';
import { closedSlotValue } from '../domain/flow.ts';
import { newQueueItemId, parseQueueItemContent } from '../domain/queue-target.ts';
import type { SessionTargetDocument } from '../domain/session-target.ts';
import { PackedRecordError } from '../store/crypto.ts';
import type { EventDatabase } from '../store/database.ts';
import { type EventRecordCipher, RecordStorageError } from '../store/records.ts';
import { queueDeadlines } from '../store/retention.ts';
import { assertLiveEventAccount, isRemovedAccountError, purgeRemovedAccountWork } from './account-fence.ts';
import type { AgentSessionService, ReadyRelay } from './agent-sessions.ts';
import type { SessionDeliveryRecord } from './deliveries.ts';
import {
  type ClaimedDelivery,
  claimDelivery,
  type DeliveryClaimResult,
  hasLiveDeliveryLineage,
  isCurrentDeliveryClaim,
  releaseDeliveryClaim,
} from './delivery-claim.ts';
import { type ActiveDisclosableRequest, assertDisclosable } from './disclosure-fence.ts';
import type { DeliveryDispatchHandler, DispatchResult } from './dispatcher.ts';
import { EventExpiry } from './expiry.ts';
import type { NativeHandOff, NativeHandOffAnswer } from './native-session-service.ts';
import { queueItemLocation, ruleFor } from './queue-dispatcher.ts';
import type { RelaySessionV1, RelaySnapshotV1 } from './relay-client.ts';
import { isClaudeStreamOff, isPromptableSession, RelayError } from './relay-client.ts';
import type { ContextGenerator } from './session-context.ts';
import { fileStillAllowed, resolveContextParts } from './session-context.ts';
import { enqueueSessionDeliveryInTransaction, type SessionQueueFollower } from './session-queue.ts';
import { HANDOFF_UNWRITTEN, HandOffUnwritten, type PlannedOffer, type SessionOfferPort } from './take-offers.ts';
import { purgeUnreferencedSystemTargets, removeRetainedDeliveryTargetReference } from './target-version-references.ts';
import { endWallStoppedDelivery, isWallStopped } from './wall.ts';
import type { WhatsAppVisibilityFence } from './whatsapp-visibility.ts';
import type { RunMessage } from './workflow/contracts.ts';
import type { NativeTargetAnswer, NativeTargetRequest } from './workflow/native-session-target.ts';

/**
 * The agent-session target's delivery boundary (0.33.0 design §3.5–§3.6). It claims a delivery with every fence the
 * queue's has, finds the session — the realpath of its folder, or the relay session behind the window bound to its lane
 * — or starts one when the target says so, and posts the prompt written in the fixed frame, under the delivery's own id
 * as `startId`, so a retry makes no second run. A busy session (409, or a live run) puts the delivery in the busy
 * queue, or leaves it in the Queue, as the target says; a lane whose window the relay does not run falls back to 0.31's
 * lane wake, the item a lane queue item as today, and the delivery says so (`LEFT_IN_LANE`).
 *
 * Taking messages T4: once a delivery commits, the session its prompt was posted to is offered the message, by the
 * relay's `nativeSessionId` for it (`#offerAfterCommit`), and the prompt's fixed frame said so, with the offer's time; a
 * lane fallback item is offered to the lane's window. Best-effort: an offer that cannot be written never fails a
 * delivery, and the event service never takes a message for a session.
 *
 * Workspaces WS36: the hand-off is another matter, and is written first. A session told of a message with no hand-off
 * would meet no preflight at send, so one that cannot be written holds the delivery back for its retry.
 *
 * While Claude Stream's switch is off (no Claude Stream for now, design 2026-11-19 §3–§4) the relay is never asked: a
 * delivery to a lane goes straight to the lane's wake, and one that would type into a session found by its folder or by
 * a workflow's flow, or wait for a busy one, is not made — dead-lettered once, `CLAUDE_STREAM_OFF`, never retried. The
 * home-folder and kept-out-folder rules stand before either. Native sessions (design 2026-11-21) take two of those over:
 * the session a flow started, in its own lane (§5.3), and — outside a flow — a session target found by its folder that
 * starts one when none takes the match, which starts it as Start a session does (§5.1) and then goes the same way.
 */

/** How a session delivery ended when it did not reach a session: the Queue's words, never an error. */
export const SESSION_FALLBACK_CODES: readonly ['LEFT_IN_LANE', 'LEFT_IN_QUEUE'] = Object.freeze([
  'LEFT_IN_LANE',
  'LEFT_IN_QUEUE',
] as const);

/** A relay failure retries with a backoff; after this many tries the delivery is dead-lettered. */
export const SESSION_RETRY_LIMIT = 12;
const MAX_BACKOFF_MS = 30 * 60_000;
const DEFAULT_DEAD_LETTER_MS = 7 * 86_400_000;
const MAX_CANDIDATES = 8;

const START_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** The `startId` a delivery's run is made under: its own id when that is a v4 UUID, else one derived from it. */
export function sessionStartId(deliveryId: string): string {
  if (START_ID.test(deliveryId)) return deliveryId;
  const hex = createHash('sha256').update(`agent-comms-start:${deliveryId}`).digest('hex');
  const variant = ((Number.parseInt(hex[16] as string, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

interface DeliveryRow {
  readonly id: string;
  readonly account_id: string;
  readonly rule_id: string;
  readonly rule_version: number;
  readonly expires_at: number;
  readonly switch_generation: number;
  readonly attempts: number;
  readonly decision_id: string;
  readonly event_id: string;
  readonly occurred_at: number;
  readonly whatsapp_message_id: string | null;
  /** A workflow's delivery (0.36): the run and the deliver step it is for; null outside a flow. */
  readonly run_id: string | null;
  readonly step_id: string | null;
}

interface Delivery {
  readonly claim: ClaimedDelivery;
  readonly rule: CanonicalFullRuleDocument;
  readonly target: SessionTargetDocument;
  readonly record: SessionDeliveryRecord;
  readonly row: DeliveryRow;
}

/** A session folder no session is started in or sent to: the home folder itself, or one of Agent Comms' own. */
type FolderRefusal = 'SESSION_FOLDER_HOME' | 'AGENT_COMMS_FOLDER';

export interface SessionDispatcherOptions {
  readonly store: EventDatabase;
  readonly cipher: Pick<EventRecordCipher, 'encrypt' | 'decrypt'>;
  readonly approvals: Pick<ApprovalStore, 'get'>;
  readonly config: Pick<ConfigStore, 'load'>;
  readonly sessions: AgentSessionService;
  readonly follower: Pick<SessionQueueFollower, 'notify'>;
  readonly generate: ContextGenerator;
  readonly expiry?: EventExpiry | undefined;
  readonly fence?: ((request: ActiveDisclosableRequest) => Promise<unknown>) | undefined;
  readonly now?: (() => number) | undefined;
  readonly leaseMs?: number | undefined;
  readonly whatsappVisibilityFence?:
    | Pick<WhatsAppVisibilityFence, 'withCurrentDryRunVisibility' | 'withCurrentSseFrameVisibility'>
    | undefined;
  readonly newItemId?: ((now: number) => string) | undefined;
  /** Told after a fallback item commits, so a lane's watches settle at once; never throws. */
  readonly onAppended?: (() => void) | undefined;
  /** Taking messages T4: the offers a delivery makes, planned before its prompt and written after it commits. */
  readonly offers?: SessionOfferPort | undefined;
  /**
   * Native sessions (design 2026-11-21 §5.3): the started session a flow's delivery goes to, and the hand-off that puts
   * its item in that session's own lane and records its turn. Left out, a flow's delivery goes the relay's way.
   */
  readonly native?:
    | {
        readonly sessionOf: (deliveryId: string) => string | null;
        readonly workspaceOf: (sessionId: string) => string | null;
        readonly handOff: (input: NativeHandOff) => Promise<NativeHandOffAnswer>;
        /**
         * A rule's session target found by its folder that starts one when none takes the match, in a workflow without a
         * flow (§5.1): the session its delivery goes to, found by Find's rules or started as Start a session starts one.
         * Left out, such a delivery goes the relay's way.
         */
        readonly target?: ((request: NativeTargetRequest) => Promise<NativeTargetAnswer>) | undefined;
      }
    | undefined;
}

/**
 * Where a flow's delivery to the session its flow chose goes (native sessions design 2026-11-21 §5.3), by that
 * session's Claude Code id: a session Agent Comms `started` takes it in its own lane (`native`); one the person runs
 * takes it through the lane bound to it, when the match arrived after the binding (routing B3), else it waits for the
 * person (`queue`). A person's session never gets a turn Agent Comms starts.
 */
export function flowSessionRoute(
  database: DatabaseSync,
  input: { readonly sessionId: string; readonly occurredAt: number; readonly started: boolean },
):
  | { readonly kind: 'native' }
  | { readonly kind: 'lane'; readonly lane: string; readonly folder: string | null }
  | { readonly kind: 'queue' } {
  if (input.started) return { kind: 'native' };
  const binding = database
    .prepare('SELECT lane, since, folder FROM lane_bindings WHERE session_id = ?')
    .get(input.sessionId) as { lane: string; since: number; folder: string | null } | undefined;
  if (binding === undefined || input.occurredAt < binding.since) return { kind: 'queue' };
  return { kind: 'lane', lane: binding.lane, folder: binding.folder };
}

export class SessionDispatcher implements DeliveryDispatchHandler {
  readonly #store: EventDatabase;
  readonly #cipher: Pick<EventRecordCipher, 'encrypt' | 'decrypt'>;
  readonly #approvals: Pick<ApprovalStore, 'get'>;
  readonly #config: Pick<ConfigStore, 'load'>;
  readonly #sessions: AgentSessionService;
  readonly #follower: Pick<SessionQueueFollower, 'notify'>;
  readonly #generate: ContextGenerator;
  readonly #expiry: EventExpiry;
  readonly #fence: (request: ActiveDisclosableRequest) => Promise<unknown>;
  readonly #now: () => number;
  readonly #leaseMs: number;
  readonly #whatsapp: SessionDispatcherOptions['whatsappVisibilityFence'];
  readonly #newItemId: (now: number) => string;
  readonly #onAppended: (() => void) | undefined;
  readonly #offers: SessionOfferPort | undefined;
  readonly #native: SessionDispatcherOptions['native'];

  constructor(options: SessionDispatcherOptions) {
    this.#store = options.store;
    this.#cipher = options.cipher;
    this.#approvals = options.approvals;
    this.#config = options.config;
    this.#sessions = options.sessions;
    this.#follower = options.follower;
    this.#generate = options.generate;
    this.#expiry = options.expiry ?? new EventExpiry(options.store, options.now ?? Date.now);
    this.#fence = options.fence ?? assertDisclosable;
    this.#now = options.now ?? Date.now;
    // A start may wait on a model and the relay: the lease outlasts both, so a recovery never races a live attempt.
    this.#leaseMs = options.leaseMs ?? 120_000;
    this.#whatsapp = options.whatsappVisibilityFence;
    this.#newItemId = options.newItemId ?? newQueueItemId;
    this.#onAppended = options.onAppended;
    this.#offers = options.offers;
    this.#native = options.native;
  }

  async dispatch(deliveryId: string): Promise<DispatchResult> {
    this.#expiry.sweep();
    let claimed: DeliveryClaimResult;
    try {
      claimed = await claimDelivery({
        store: this.#store,
        deliveryId,
        now: this.#now(),
        leaseMs: this.#leaseMs,
        newAttemptId: randomUUID,
        newLeaseToken: randomUUID,
        assertAccountLive: (accountId) => {
          const row = deliveryRow(this.#store, deliveryId);
          return assertLiveEventAccount(this.#config, {
            source: ruleFor(this.#store, row?.rule_id ?? '', row?.rule_version ?? 0).source.channel,
            accountId,
          });
        },
        preflight: (row) => this.#fence(this.#fenceRequest(row)).then(() => undefined),
      });
    } catch (error) {
      const row = deliveryRow(this.#store, deliveryId);
      if (row !== undefined && isRemovedAccountError(error)) {
        this.#purgeAccount(ruleFor(this.#store, row.rule_id, row.rule_version).source.channel, row.account_id);
        return { state: 'terminal', deliveryId };
      }
      if (isWallStopped(error)) {
        this.#store.immediate(() => endWallStoppedDelivery(this.#store.database, deliveryId, this.#now()));
        return { state: 'terminal', deliveryId };
      }
      throw error;
    }
    if (claimed.kind !== 'claimed') return { state: claimed.kind, deliveryId };
    const claim = claimed.claim;
    let delivery: Delivery;
    try {
      const rule = ruleFor(this.#store, claim.ruleId, claim.ruleVersion);
      const target = rule.targets.find(
        (candidate) => candidate.targetId === claim.targetId && candidate.version === claim.targetVersion,
      );
      if (target?.kind !== 'session')
        throw new CommsError('APPROVAL_VOID', 'the delivery does not name an authorised session target');
      const row = deliveryRow(this.#store, claim.id);
      if (row === undefined) throw new CommsError('APPROVAL_VOID', 'the session delivery is missing');
      let record: SessionDeliveryRecord | null;
      try {
        record = sessionRecord(await this.#cipher.decrypt(deliveryLocation(claim.id), claim.encryptedRecord));
      } catch (error) {
        // A record that does not open — one byte changed, or bytes that are no record at all — ends its delivery as
        // content-unreadable; it is never let go only to be claimed again (security review of 0.33.0, second look, 4).
        if (!(error instanceof RecordStorageError) && !(error instanceof PackedRecordError)) throw error;
        record = null;
      }
      if (record === null) {
        this.#finish(claim, { state: 'content-unreadable' });
        return { state: 'unreadable', deliveryId };
      }
      delivery = { claim, rule, target, record, row };
    } catch (error) {
      releaseDeliveryClaim(this.#store, claim);
      throw error;
    }
    try {
      return await this.#deliver(delivery);
    } catch (error) {
      if (isRemovedAccountError(error)) {
        this.#purgeAccount(delivery.rule.source.channel, claim.accountId);
        return { state: 'terminal', deliveryId };
      }
      if (isWallStopped(error)) {
        this.#store.immediate(() => endWallStoppedDelivery(this.#store.database, deliveryId, this.#now()));
        return { state: 'terminal', deliveryId };
      }
      // Claude Stream switched off is no relay to wait for: the delivery ends once, saying so.
      if (isClaudeStreamOff(error)) return this.#deadLetter(delivery, error.reason);
      if (error instanceof RelayError) return this.#retry(delivery, error.reason);
      releaseDeliveryClaim(this.#store, claim);
      throw error;
    }
  }

  /** Claims interrupted work again; a run already made is found again by its `startId`, never made twice. */
  async recoverLeases(): Promise<readonly DispatchResult[]> {
    const ids = this.#store.database
      .prepare(
        "SELECT id FROM deliveries WHERE state = 'disclosing' AND lease_until <= ? AND target_key GLOB 'session:*' ORDER BY id",
      )
      .all(this.#now()) as Array<{ id: string }>;
    return Promise.all(ids.map(({ id }) => this.dispatch(id)));
  }

  async #deliver(delivery: Delivery): Promise<DispatchResult> {
    const { target } = delivery;
    // The session the flow chose, by its Claude Code id (design 2026-11-21 §5.3): one Agent Comms started gets the item
    // in its own lane, never the relay; one the person runs (`watched`) gets it through the lane bound to it, or
    // Waiting for you when none is — never a turn Agent Comms starts (review, low).
    const native = 'flow' in target.find ? (this.#native?.sessionOf(delivery.claim.id) ?? null) : null;
    if (native !== null) {
      const route = flowSessionRoute(this.#store.database, {
        sessionId: native,
        occurredAt: delivery.row.occurred_at,
        started: this.#native?.workspaceOf(native) !== null,
      });
      if (route.kind === 'native') return this.#deliverNative(delivery, native);
      if (route.kind === 'queue') return this.#leaveInQueue(delivery, undefined);
      const refused = route.folder === null ? null : await this.#folderRefused(route.folder);
      if (refused !== null) return this.#deadLetter(delivery, refused);
      return this.#leaveInQueue(delivery, route.lane);
    }
    // A session target found by its folder that starts one when none takes the match, outside a flow (design 2026-11-21
    // §5.1): natively, as Start a session does, never the relay.
    if (
      this.#native?.target !== undefined &&
      'folder' in target.find &&
      target.ifNone === 'start' &&
      delivery.rule.flow === undefined &&
      delivery.row.run_id === null
    )
      return this.#deliverNativeTarget(delivery, target.find.folder);
    const lane = 'lane' in target.find ? target.find.lane : undefined;
    let binding:
      | { readonly session_id: string | null; readonly since: number; readonly folder: string | null }
      | undefined;
    if (lane !== undefined) {
      binding = this.#store.database
        .prepare('SELECT session_id, since, folder FROM lane_bindings WHERE lane = ?')
        .get(lane) as { session_id: string | null; since: number; folder: string | null } | undefined;
      // A window bound before `lane bind` refused one working in the home folder, or in a folder kept from sessions, is
      // sent nothing, by the lane or the relay (review of 03543e7ba, 3): the dead letter says why, in Active work.
      const refused = binding?.folder == null ? null : await this.#folderRefused(binding.folder);
      if (refused !== null) return this.#deadLetter(delivery, refused);
      // No window, a window with no Claude Code session id, or a match from before the binding (routing B3): the lane.
      if (binding === undefined || binding.session_id === null || delivery.row.occurred_at < binding.since)
        return this.#leaveInQueue(delivery, lane);
    }
    // Claude Stream off: nothing is asked of the relay. A lane's bound window is woken through the lane at once; a
    // session no lane reaches is not typed into, and the delivery ends once, saying why (design 2026-11-19 §3–§4).
    if (this.#sessions.claudeStream === 'off')
      return lane !== undefined ? this.#leaveInQueue(delivery, lane) : this.#deadLetter(delivery, 'CLAUDE_STREAM_OFF');
    let ready: ReadyRelay;
    try {
      ready = await this.#sessions.relay();
    } catch (error) {
      // The window bound to the lane is still woken through the lane when the relay cannot be used.
      if (lane !== undefined && error instanceof RelayError) return this.#leaveInQueue(delivery, lane);
      throw error;
    }
    const chosen = await this.#chosen(delivery, ready);
    // A delivery starts at most one session. The one it started takes no prompt now — fenced, moved, watched or gone —
    // so it fails, saying why, rather than starting another (security review of 0.33.0, second look, 1).
    if (chosen.kind === 'lost') return this.#deadLetter(delivery, chosen.code);
    // The session a workflow's flow chose (0.36 §6.4) is the one it gives the turn to: it is never looked for, or
    // started, here. One that takes no prompt now ends the delivery, and the flow's own branches go on from there.
    if ('flow' in target.find && chosen.kind === 'none') return this.#deadLetter(delivery, 'SESSION_GONE');
    let snapshot = chosen.kind === 'usable' ? chosen.snapshot : null;
    let started = false;
    if (snapshot === null) {
      const found = await this.#find(delivery, ready, binding?.session_id ?? null);
      if (found === 'observed') return this.#leaveInQueue(delivery, lane);
      if (typeof found === 'string') return this.#deadLetter(delivery, found);
      if (found === null) {
        if (lane !== undefined || target.ifNone === 'queue-only') return this.#leaveInQueue(delivery, lane);
        const folder = await realpath((target.find as { readonly folder: string }).folder);
        // No session is started in the home folder itself, or in one that is or holds a folder kept from sessions, by
        // where it really is, here where it is used (security review of discover projects §7, finding 3).
        const refused = await this.#folderRefused(folder);
        if (refused !== null) return this.#deadLetter(delivery, refused);
        const session = await ready.client.createSession({
          provider: target.provider,
          cwd: folder,
          requestedMode: target.mode,
          title: `Agent Comms: ${delivery.rule.ruleId}`,
        });
        snapshot = { session, runs: [], cursor: 0 };
        started = true;
      } else snapshot = found;
      if (!this.#record(delivery, snapshot.session.id, started))
        return { state: 'terminal', deliveryId: delivery.claim.id };
    }
    // Whatever chose it — the flow, the lane, the folder — no turn is posted to a session working in the home folder
    // itself, or in a folder kept from sessions, by the folder the relay says it works in (review of 03543e7ba, 3).
    const workingIn = await this.#folderRefused(snapshot.session.cwd);
    if (workingIn !== null) return this.#deadLetter(delivery, workingIn);
    const sessionId = snapshot.session.id;
    const startId = sessionStartId(delivery.claim.id);
    // A start whose answer was lost made its run already: found by its startId, it is never made twice.
    const made = snapshot.runs.find((run) => run.startId === startId);
    if (made !== undefined) {
      // The run an earlier try made: its offer runs from when that run was made, as its prompt said.
      const madeAt = Date.parse(made.createdAt);
      const offer = await this.#offerFor(delivery, snapshot.session, Number.isFinite(madeAt) ? madeAt : this.#now());
      return this.#delivered(delivery, made.id, offer);
    }
    if (snapshot.session.activeRunId !== undefined) return this.#busy(delivery, sessionId);
    await this.#refence(delivery);
    // The context is resolved once per delivery — its model parts run once, its files are read once — and kept sealed
    // in the delivery's own record, so a busy session's next try sends the same words (security review of 0.33.0, 3).
    // A kept file part is sent again only while its folder is still one it may be read from (second look, 2).
    const kept = delivery.record.parts;
    const parts = kept === undefined ? await this.#resolve(delivery, ready) : await this.#stillAllowed(kept, ready);
    // Planned before the prompt is written, so its fixed frame can say until when the session is offered the message.
    const offer = await this.#offerFor(delivery, snapshot.session, this.#now());
    // Every hand-off says its workspace (WS35): `#refence` just found the account live, so this is a removal in between.
    const workspace = tenantOfAccountId(await this.#config.load(), delivery.claim.accountId);
    if (workspace === null) return this.#deadLetter(delivery, 'WORKSPACE_UNKNOWN');
    const prompt = await this.#prompt(delivery, parts, offer, workspace);
    if (prompt === null) return this.#deadLetter(delivery, 'PROMPT_TOO_LARGE');
    if (kept === undefined && !(await this.#keepParts(delivery, parts)))
      return { state: 'terminal', deliveryId: delivery.claim.id };
    const visible = await this.#visible(delivery);
    if (!visible) {
      this.#finish(delivery.claim, { state: 'cancelled' });
      return { state: 'terminal', deliveryId: delivery.claim.id };
    }
    const outputFormat = this.#outputFormat(delivery);
    if (
      !(await this.#handedOff(() => this.#offers?.handOffToSession(delivery.claim.id, snapshot.session, this.#now())))
    )
      return this.#retry(delivery, HANDOFF_UNWRITTEN);
    const result = await ready.client.startRun(sessionId, {
      prompt,
      requestedMode: target.mode,
      startId,
      ...(outputFormat === undefined ? {} : { outputFormat }),
    });
    if (result.kind === 'busy') return this.#busy(delivery, sessionId);
    return this.#delivered(delivery, result.run.id, offer);
  }

  /**
   * A workflow's deliver step that asks how the turn ended (`report`, 0.36 §6.4): the turn's result is to be one of its
   * words, and a summary of at most 2,000 characters. Claude only: activation refuses `report` for Codex.
   */
  #outputFormat(
    delivery: Delivery,
  ): { readonly type: 'json_schema'; readonly schema: Readonly<Record<string, unknown>> } | undefined {
    const stepId = delivery.row.step_id;
    const step = stepId === null ? undefined : delivery.rule.flow?.steps[stepId];
    if (step?.kind !== 'deliver' || step.report === undefined) return undefined;
    return {
      type: 'json_schema',
      schema: {
        type: 'object',
        properties: {
          outcome: { type: 'string', enum: [...step.report] },
          summary: { type: 'string', maxLength: 2000 },
        },
        required: ['outcome', 'summary'],
        additionalProperties: false,
      },
    };
  }

  /** The offer this delivery makes to the session it posts to, handed it at `handedAt` (taking T4), or null. */
  async #offerFor(delivery: Delivery, session: RelaySessionV1, handedAt: number): Promise<PlannedOffer | null> {
    if (this.#offers === undefined) return null;
    return this.#offers.planSession(delivery.claim.id, session, handedAt).catch(() => null);
  }

  /** WS36: whether this hand-off was written, or there was none to write. False holds the delivery back for its retry. */
  async #handedOff(write: () => Promise<void> | undefined): Promise<boolean> {
    try {
      await write();
      return true;
    } catch (error) {
      if (error instanceof HandOffUnwritten) return false;
      throw error;
    }
  }

  /**
   * Taking messages T4, once the delivery has committed as delivered: the session its prompt was posted to is offered the
   * message, in core's take store, for fifteen minutes from the post. Every delivery to a session that commits here —
   * a rule's session target's, and a workflow's that goes through this dispatcher — comes through this one path, so
   * its offer comes with it. Best-effort: an offer that cannot be written never fails or undoes the delivery.
   */
  async #offerAfterCommit(offer: PlannedOffer | null): Promise<void> {
    if (offer === null || this.#offers === undefined) return;
    await this.#offers.write(offer).catch(() => false);
  }

  /**
   * Seals the resolved context into the delivery's own record, beside what it was resolved from, inside a transaction
   * that proves the claim is still this attempt's. The record goes when the delivery ends — dead-lettered too.
   */
  async #keepParts(delivery: Delivery, parts: readonly ResolvedContextPart[]): Promise<boolean> {
    const record: SessionDeliveryRecord = { ...delivery.record, parts };
    const sealed = await this.#cipher.encrypt(deliveryLocation(delivery.claim.id), Buffer.from(JSON.stringify(record)));
    return this.#store.immediate(
      () =>
        isCurrentDeliveryClaim(this.#store.database, delivery.claim) &&
        this.#store.database
          .prepare(
            `UPDATE deliveries SET encrypted_record = ?
              WHERE id = ? AND state = 'disclosing' AND attempt_id = ? AND lease_token = ? AND lease_until = ?`,
          )
          .run(
            sealed,
            delivery.claim.id,
            delivery.claim.attemptId,
            delivery.claim.leaseToken,
            delivery.claim.leaseUntil,
          ).changes === 1,
    );
  }

  /**
   * The run is made: the delivery is done, its record purged, and the run it made recorded beside the session — and,
   * once that has committed, the session is offered the message (`#offerAfterCommit`).
   */
  async #delivered(delivery: Delivery, runId: string, offer: PlannedOffer | null): Promise<DispatchResult> {
    const delivered = this.#finish(delivery.claim, { state: 'delivered' }, (database) =>
      database.prepare('UPDATE session_deliveries SET run_id = ? WHERE delivery_id = ?').run(runId, delivery.claim.id),
    );
    if (delivered) {
      await this.#offerAfterCommit(offer);
      // A session just started has no id of its own until its provider reports one: its hand-off learns it from the relay.
      this.#offers?.followHandOffs();
    }
    return { state: delivered ? 'delivered' : 'terminal', deliveryId: delivery.claim.id };
  }

  /**
   * The session an earlier try of this delivery chose: `usable` when the relay still runs it; `none` when there is none
   * to use, so another is found; `lost` when it is one this delivery started, which is never replaced by another.
   */
  async #chosen(
    delivery: Delivery,
    ready: ReadyRelay,
  ): Promise<
    | { readonly kind: 'usable'; readonly snapshot: RelaySnapshotV1 }
    | { readonly kind: 'none' }
    | { readonly kind: 'lost'; readonly code: string }
  > {
    const row = this.#store.database
      .prepare('SELECT relay_session_id, started FROM session_deliveries WHERE delivery_id = ?')
      .get(delivery.claim.id) as { relay_session_id: string; started: number } | undefined;
    if (row === undefined) return { kind: 'none' };
    const snapshot = await ready.client.snapshot(row.relay_session_id);
    if (snapshot !== null && isPromptableSession(snapshot.session)) return { kind: 'usable', snapshot };
    if (row.started === 1) return { kind: 'lost', code: lostSessionCode(snapshot) };
    // Gone, or since become one the relay only watches, or fenced or moved away: it takes no prompt, so another is
    // found — never waited on (security review of 0.33.0, finding 3).
    this.#store.immediate(() =>
      this.#store.database.prepare('DELETE FROM session_deliveries WHERE delivery_id = ?').run(delivery.claim.id),
    );
    return { kind: 'none' };
  }

  /**
   * The session to send to: one whose realpath folder is the target's — or whose Claude Code session is the lane
   * window's — run by the target's provider, the most recently active of several. `observed` when the lane's window is
   * one the relay only watches: it takes no prompt, so the lane wakes it instead.
   */
  async #find(
    delivery: Delivery,
    ready: ReadyRelay,
    laneSession: string | null,
  ): Promise<RelaySnapshotV1 | 'observed' | FolderRefusal | null> {
    const { target } = delivery;
    const sessions = await ready.client.sessions();
    let candidates: RelaySessionV1[];
    if ('folder' in target.find) {
      let folder: string;
      try {
        folder = await realpath(target.find.folder);
      } catch {
        throw new RelayError('RELAY_REFUSED', 'the session folder is not there');
      }
      // Nor is one found and sent to there.
      const refused = await this.#folderRefused(folder);
      if (refused !== null) return refused;
      candidates = sessions.filter(
        (session) => session.cwd === folder && session.provider === target.provider && isPromptableSession(session),
      );
    } else {
      const bound = sessions.filter((session) => session.nativeSessionId === laneSession);
      // The bound window's session, where the relay says it works: never the home folder, nor a folder kept from sessions.
      for (const session of bound) {
        const refused = await this.#folderRefused(session.cwd);
        if (refused !== null) return refused;
      }
      if (bound.some((session) => !isPromptableSession(session))) return 'observed';
      candidates = bound.filter((session) => session.provider === target.provider);
    }
    if (candidates.length === 0) return null;
    const snapshots: RelaySnapshotV1[] = [];
    for (const candidate of candidates.slice(0, MAX_CANDIDATES)) {
      const snapshot = await ready.client.snapshot(candidate.id);
      if (snapshot !== null) snapshots.push(snapshot);
    }
    snapshots.sort((left, right) => lastActive(right) - lastActive(left) || compare(left.session.id, right.session.id));
    return snapshots[0] ?? null;
  }

  /**
   * A delivery to a session Agent Comms started (design 2026-11-21 §4, §5.3): its parts resolved once and kept, the
   * item — what the sender wrote, enveloped — and the turn's fixed prompt, both into the session's own lane through
   * the hand-off, and the delivery done. The turn runs after, from the pump, never under this lease. A session handed
   * over or full leaves the match in Waiting for you; one ended or refused fails the delivery, saying why.
   */
  async #deliverNative(delivery: Delivery, sessionId: string): Promise<DispatchResult> {
    const runId = delivery.row.run_id;
    const flow = delivery.rule.flow;
    const stepRow = this.#store.database
      .prepare('SELECT step_id FROM deliveries WHERE id = ?')
      .get(delivery.claim.id) as { step_id: string | null } | undefined;
    const stepId = stepRow?.step_id ?? null;
    const step = stepId === null ? undefined : flow?.steps[stepId];
    if (runId === null || stepId === null || step?.kind !== 'deliver')
      return this.#deadLetter(delivery, 'SESSION_GONE');
    return this.#handNative(delivery, sessionId, {
      runId,
      stepId,
      report: step.report === undefined ? null : [...step.report],
    });
  }

  /**
   * A delivery to a session target found by its folder, outside a flow (design 2026-11-21 §5.1, §5.3): the session a
   * delivery of it started before for this thread and verified sender, else one started now with Start a session's
   * checks; then its item in that session's own lane, as a flow's. A refusal fails the delivery, saying why; a limit
   * holds it, never drops it; a busy session takes it after its turn, unless `ifBusy` is `queue-only`, which leaves the
   * match waiting for the person.
   */
  async #deliverNativeTarget(delivery: Delivery, folder: string): Promise<DispatchResult> {
    const start = this.#native?.target;
    if (start === undefined) return this.#deadLetter(delivery, 'SESSION_GONE');
    // No session is started for the home folder itself, or for one that is or holds a folder kept from sessions.
    const refused = await this.#folderRefused(folder);
    if (refused !== null) return this.#deadLetter(delivery, refused);
    const placed = await start({
      deliveryId: delivery.claim.id,
      rule: delivery.rule,
      target: delivery.target,
      accountId: delivery.claim.accountId,
      message: delivery.record.message ?? null,
      fence: () => this.#refence(delivery),
    });
    if (placed.kind === 'refused') return this.#deadLetter(delivery, placed.reason);
    if (placed.kind === 'wait') return this.#heldByLimit(delivery, placed.until);
    if (placed.busy && delivery.target.ifBusy === 'queue-only') return this.#leaveInQueue(delivery, undefined);
    return this.#handNative(delivery, placed.session, { runId: placed.runId, stepId: placed.stepId, report: null });
  }

  /**
   * The item — what the sender wrote, enveloped — and the turn's fixed prompt, both into a started session's own lane
   * through the hand-off, its parts resolved once and kept, and the delivery done (§4, §5.3). `at` is what the turn is
   * recorded for: a flow's run and deliver step, or the keys a session target's session is kept under.
   */
  async #handNative(
    delivery: Delivery,
    sessionId: string,
    at: { readonly runId: string; readonly stepId: string; readonly report: readonly string[] | null },
  ): Promise<DispatchResult> {
    const native = this.#native;
    if (native === undefined) return this.#deadLetter(delivery, 'SESSION_GONE');
    const workspace = native.workspaceOf(sessionId);
    if (workspace === null) return this.#deadLetter(delivery, 'SESSION_GONE');
    let parts = delivery.record.parts;
    if (parts === undefined) {
      parts = await this.#resolve(delivery, undefined as unknown as ReadyRelay);
      if (!(await this.#keepParts(delivery, parts))) return { state: 'terminal', deliveryId: delivery.claim.id };
    }
    const flow = delivery.rule.flow;
    const boundary = newBoundary();
    const item = buildSessionItem({
      ruleId: delivery.rule.ruleId,
      channel: delivery.rule.source.channel,
      account: await this.#accountName(delivery),
      workspace,
      parts,
      envelope: (text, source) =>
        wrapUntrusted(text, { field: source === 'message' ? 'event' : source, id: delivery.claim.id }, boundary),
    });
    if (!item.ok) return this.#deadLetter(delivery, 'PROMPT_REFUSED');
    const kindOf = (id: string): string => {
      const named = flow?.steps[id];
      if (named?.kind !== 'deliver') return named?.kind ?? 'unknown';
      const target = delivery.rule.targets.find(
        (candidate) => candidate.targetId === named.target.targetId && candidate.version === named.target.version,
      );
      return target?.kind === 'linear' ? 'linear-create' : 'deliver';
    };
    const answer = await native.handOff({
      deliveryId: delivery.claim.id,
      sessionId,
      runId: at.runId,
      stepId: at.stepId,
      report: at.report === null ? null : [...at.report],
      item: item.value,
      // What the person's mapping allows in Waiting for you, kept with the item for a hand-over before it runs (§6.3).
      forYou: { item: delivery.record.item ?? null, released: delivery.record.released },
      prompt: (itemId) => {
        const built = buildSessionTurnPrompt({
          ruleId: delivery.rule.ruleId,
          workspace,
          itemId,
          texts: parts.flatMap((part) => (part.kind === 'text' ? [part.text] : [])),
          steps: parts.flatMap((part) =>
            part.kind === 'step'
              ? [{ step: part.step, kind: kindOf(part.step), field: part.field, value: part.value }]
              : [],
          ),
          ...(delivery.target.instruction === undefined ? {} : { instruction: delivery.target.instruction }),
          report: at.report !== null,
        });
        return built.ok ? built.value : null;
      },
    });
    if (answer.kind === 'left-in-queue') return this.#leaveInQueue(delivery, undefined);
    if (answer.kind === 'refused') return this.#deadLetter(delivery, answer.reason);
    const delivered = this.#finish(delivery.claim, { state: 'delivered' });
    return { state: delivered ? 'delivered' : 'terminal', deliveryId: delivery.claim.id };
  }

  /** Why no session may be started in or sent to `folder`, as the dead letter's code; null when one may. */
  async #folderRefused(folder: string): Promise<FolderRefusal | null> {
    const problem = await this.#sessions.sessionFolderProblem(folder);
    return problem === 'home' ? 'SESSION_FOLDER_HOME' : problem === 'agent-comms' ? 'AGENT_COMMS_FOLDER' : null;
  }

  /** Records the session this delivery chose, inside a transaction that proves the claim is still this attempt's. */
  #record(delivery: Delivery, relaySessionId: string, started: boolean): boolean {
    return this.#store.immediate(() => {
      if (!isCurrentDeliveryClaim(this.#store.database, delivery.claim)) return false;
      this.#store.database
        .prepare(
          `INSERT INTO session_deliveries (delivery_id, relay_session_id, started, run_id, chosen_at)
           VALUES (?, ?, ?, NULL, ?)
           ON CONFLICT (delivery_id) DO UPDATE SET relay_session_id = excluded.relay_session_id,
             started = excluded.started, run_id = NULL, chosen_at = excluded.chosen_at`,
        )
        .run(delivery.claim.id, relaySessionId, started ? 1 : 0, this.#now());
      return true;
    });
  }

  /** The parts this delivery's target lists, resolved: each model's words, each file's text, or the note for each. */
  async #resolve(delivery: Delivery, ready: ReadyRelay): Promise<readonly ResolvedContextPart[]> {
    const runId = delivery.row.run_id;
    const flow = delivery.rule.flow;
    return resolveContextParts({
      parts: delivery.target.context,
      values: delivery.record.values,
      fileRoots: await this.#sessions.fileRoots(ready),
      deniedFolders: await this.#sessions.keptOutFolders(),
      generate: (call) => this.#generate({ ...call, accountId: delivery.claim.accountId }),
      // A `{ step, field }` part reads its run's settled step's closed output, through the one slot resolver (0.36).
      ...(runId === null || flow === undefined
        ? {}
        : {
            stepOutput: (step: string, field: string) =>
              closedSlotValue(`steps.${step}.${field}`, {
                runId,
                flow,
                output: (id) => settledStepOutput(this.#store, runId, id),
                trigger: null,
              }),
          }),
    });
  }

  /**
   * The kept parts, each file part's folder checked again against the folders a file may be read from now: one the
   * person has since taken off the list, or one the relay no longer allows, is left out, with the note that says so.
   */
  async #stillAllowed(
    parts: readonly ResolvedContextPart[],
    ready: ReadyRelay,
  ): Promise<readonly ResolvedContextPart[]> {
    if (!parts.some((part) => part.kind === 'file')) return parts;
    const roots = await this.#sessions.fileRoots(ready);
    const denied = await this.#sessions.keptOutFolders();
    const checked: ResolvedContextPart[] = [];
    for (const part of parts)
      checked.push(
        part.kind === 'file' && !(await fileStillAllowed(part.path, roots, denied))
          ? { kind: 'file-missing', path: part.path, reason: 'outside' }
          : part,
      );
    return checked;
  }

  /**
   * The fixed frame around the resolved parts, with a boundary of its own, the offer's one line when the delivery offers
   * the session the message (taking T4), and the workspace's word (WS35); null when it is longer than a session takes.
   */
  async #prompt(
    delivery: Delivery,
    parts: readonly ResolvedContextPart[],
    offer: PlannedOffer | null,
    workspace: string,
  ): Promise<string | null> {
    const boundary = newBoundary();
    const built = buildSessionPrompt({
      ruleId: delivery.rule.ruleId,
      channel: delivery.rule.source.channel,
      account: await this.#accountName(delivery),
      workspace,
      parts,
      ...(delivery.target.instruction === undefined ? {} : { instruction: delivery.target.instruction }),
      ...(offer?.until === null || offer?.until === undefined ? {} : { offeredUntil: clockTime(offer.until) }),
      envelope: (text, source) =>
        wrapUntrusted(text, { field: source === 'message' ? 'event' : source, id: delivery.claim.id }, boundary),
    });
    return built.ok ? built.value : null;
  }

  /** The account as the person knows it — its alias, `cue/gmail` — or its id when it has none. */
  async #accountName(delivery: Delivery): Promise<string> {
    const config = await this.#config.load();
    const id = delivery.claim.accountId;
    const inbox = Object.entries(config.inboxes).find(([, entry]) => entry.id === id)?.[0];
    const account = Object.entries(config.accounts).find(([, entry]) => entry.id === id)?.[0];
    return inbox ?? account ?? id;
  }

  /** Busy: the busy queue, or the Queue, as the target says (§3.5). */
  async #busy(delivery: Delivery, relaySessionId: string): Promise<DispatchResult> {
    if (delivery.target.ifBusy === 'queue-only')
      return this.#leaveInQueue(delivery, 'lane' in delivery.target.find ? delivery.target.find.lane : undefined);
    // A busy session is not a failure: the try is given back, so a session the person keeps busy never fails the match.
    // It waits, until its own expiry, each try further apart (security review of 0.33.0, second look, 3); a try is cheap,
    // since its context was resolved once. Only other failures count against SESSION_RETRY_LIMIT.
    const now = this.#now();
    const queued = this.#store.immediate(() => {
      const database = this.#store.database;
      if (!isCurrentDeliveryClaim(database, delivery.claim)) return false;
      // It keeps its record and waits, due only at its own expiry, until the session's run ends and lets it go.
      const changed = database
        .prepare(
          `UPDATE deliveries SET state = 'retryable', lease_until = NULL, next_at = expires_at,
                  attempts = MAX(0, attempts - 1), last_error_code = 'SESSION_BUSY', last_status = 409
            WHERE id = ? AND state = 'disclosing' AND attempt_id = ? AND lease_token = ? AND lease_until = ?`,
        )
        .run(delivery.claim.id, delivery.claim.attemptId, delivery.claim.leaseToken, delivery.claim.leaseUntil).changes;
      if (changed !== 1) return false;
      enqueueSessionDeliveryInTransaction(database, {
        deliveryId: delivery.claim.id,
        relaySessionId,
        ruleId: delivery.claim.ruleId,
        ruleVersion: delivery.claim.ruleVersion,
        targetId: delivery.claim.targetId,
        targetVersion: delivery.claim.targetVersion,
        now,
      });
      return true;
    });
    if (queued) this.#follower.notify();
    return { state: queued ? 'busy' : 'terminal', deliveryId: delivery.claim.id };
  }

  /**
   * Leaves the match in the Queue — its lane's when the target finds by a lane, so the bound window is woken as 0.31's
   * lane does — and finishes the delivery saying so. The item is the one the person's mapping allows (Q4).
   */
  async #leaveInQueue(delivery: Delivery, lane: string | undefined): Promise<DispatchResult> {
    const { rule, claim, row, record } = delivery;
    const queueMs = rule.retention.queueMs;
    if (record.item === undefined || queueMs === undefined) return this.#deadLetter(delivery, 'NO_QUEUE_ITEM');
    // Before the item commits, and so before anything can wake the lane's window for it (WS36).
    if (lane !== undefined && !(await this.#handedOff(() => this.#offers?.handOffToLane(claim.id, lane))))
      return this.#retry(delivery, HANDOFF_UNWRITTEN);
    const sealed = await this.#sealItem(delivery);
    const now = this.#now();
    const append = () =>
      this.#store.immediate(() => {
        const database = this.#store.database;
        if (!isCurrentDeliveryClaim(database, claim)) return false;
        if (
          !hasLiveDeliveryLineage(database, { ...row, target_id: claim.targetId, target_version: claim.targetVersion })
        )
          return false;
        const deadlines = queueDeadlines(now, queueMs, queueMs);
        database
          .prepare(
            `INSERT INTO queue_items
              (id, delivery_id, decision_id, event_id, rule_id, rule_version, target_id, target_version, account_id,
               channel, whatsapp_message_id, state, state_at, arrived_at, appended_at, retention_ms, expires_at,
               row_expires_at, released, encrypted_record)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            sealed.itemId,
            claim.id,
            row.decision_id,
            row.event_id,
            claim.ruleId,
            claim.ruleVersion,
            claim.targetId,
            claim.targetVersion,
            claim.accountId,
            rule.source.channel,
            row.whatsapp_message_id,
            now,
            row.occurred_at,
            now,
            deadlines.retentionMs,
            deadlines.expiresAt,
            deadlines.rowExpiresAt,
            record.released ? 1 : 0,
            sealed.bytes,
          );
        const settled = database
          .prepare(
            `UPDATE deliveries SET state = 'delivered', encrypted_record = NULL, lease_until = NULL, next_at = NULL,
                    last_error_code = ?, last_status = NULL
              WHERE id = ? AND state = 'disclosing' AND attempt_id = ? AND lease_token = ? AND lease_until = ?`,
          )
          .run(
            lane === undefined ? 'LEFT_IN_QUEUE' : 'LEFT_IN_LANE',
            claim.id,
            claim.attemptId,
            claim.leaseToken,
            claim.leaseUntil,
          ).changes;
        if (settled !== 1) throw new CommsError('APPROVAL_VOID', 'the session delivery changed before its item');
        dropRetainedTargetReference(database, claim.id, now);
        return true;
      });
    const appended =
      row.whatsapp_message_id === null
        ? append()
        : this.#whatsapp === undefined
          ? (() => {
              throw new CommsError(
                'WHATSAPP_VISIBILITY_SEAM_REQUIRED',
                'a WhatsApp session delivery requires the concrete visibility fence',
              );
            })()
          : ((await this.#whatsapp.withCurrentDryRunVisibility(
              { accountId: claim.accountId, whatsappMessageId: row.whatsapp_message_id },
              () => this.#refence(delivery),
              append,
            )) ?? false);
    // A lane's item is offered to the lane's window once it has committed, before the window is woken (taking T4).
    if (appended && lane !== undefined) await this.#offers?.offerLaneItem(claim.id).catch(() => undefined);
    if (appended)
      try {
        this.#onAppended?.();
      } catch {
        // A lane's wake is told again on its next look; the committed item is unaffected.
      }
    return { state: appended ? 'delivered' : 'terminal', deliveryId: claim.id };
  }

  async #sealItem(delivery: Delivery): Promise<{ readonly itemId: string; readonly bytes: Buffer }> {
    const itemId = this.#newItemId(this.#now());
    const bytes = await this.#cipher.encrypt(
      queueItemLocation(itemId),
      Buffer.from(JSON.stringify(delivery.record.item ?? {})),
    );
    await this.#refence(delivery);
    return { itemId, bytes };
  }

  /** Every fence again, just before anything leaves: the rule's authority and the account, as at the claim. */
  async #refence(delivery: Delivery): Promise<void> {
    await this.#fence(this.#fenceRequest(delivery.claim));
    await assertLiveEventAccount(this.#config, {
      source: delivery.rule.source.channel,
      accountId: delivery.claim.accountId,
    });
  }

  /** A WhatsApp match is passed on only while its message is still in a visible chat (D6). */
  async #visible(delivery: Delivery): Promise<boolean> {
    const messageId = delivery.row.whatsapp_message_id;
    if (messageId === null) return true;
    if (this.#whatsapp === undefined)
      throw new CommsError(
        'WHATSAPP_VISIBILITY_SEAM_REQUIRED',
        'a WhatsApp session delivery requires the concrete visibility fence',
      );
    const visible = await this.#whatsapp.withCurrentSseFrameVisibility(
      { accountId: delivery.claim.accountId, whatsappMessageId: messageId },
      () => this.#refence(delivery),
      () => true,
    );
    return visible === true;
  }

  /** A relay failure: tried again with a backoff, dead-lettered after `SESSION_RETRY_LIMIT` tries; busy ones are not. */
  #retry(delivery: Delivery, code: string): DispatchResult {
    // The claim already counted this try.
    const attempts = delivery.row.attempts;
    if (attempts >= SESSION_RETRY_LIMIT) return this.#deadLetter(delivery, code);
    const nextAt = this.#now() + Math.min(1_000 * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
    if (nextAt >= delivery.claim.expiresAt) {
      this.#finish(delivery.claim, { state: 'retention-expired', code });
      return { state: 'expired', deliveryId: delivery.claim.id };
    }
    const retried = this.#store.immediate(
      () =>
        isCurrentDeliveryClaim(this.#store.database, delivery.claim) &&
        this.#store.database
          .prepare(
            `UPDATE deliveries SET state = 'retryable', lease_until = NULL, next_at = ?, last_error_code = ?,
                    last_status = NULL
              WHERE id = ? AND state = 'disclosing' AND attempt_id = ? AND lease_token = ? AND lease_until = ?`,
          )
          .run(
            nextAt,
            code,
            delivery.claim.id,
            delivery.claim.attemptId,
            delivery.claim.leaseToken,
            delivery.claim.leaseUntil,
          ).changes === 1,
    );
    return { state: retried ? 'waiting-order' : 'terminal', deliveryId: delivery.claim.id };
  }

  /**
   * A limit of §7.7 holds a session's start (§5.1): the try is given back, and the delivery is due again when the limit
   * frees — never dropped for it, only ended at its own expiry, as any delivery is.
   */
  #heldByLimit(delivery: Delivery, until: number): DispatchResult {
    if (until >= delivery.claim.expiresAt) {
      this.#finish(delivery.claim, { state: 'retention-expired', code: 'SESSION_LIMIT' });
      return { state: 'expired', deliveryId: delivery.claim.id };
    }
    const held = this.#store.immediate(
      () =>
        isCurrentDeliveryClaim(this.#store.database, delivery.claim) &&
        this.#store.database
          .prepare(
            `UPDATE deliveries SET state = 'retryable', lease_until = NULL, next_at = ?,
                    attempts = MAX(0, attempts - 1), last_error_code = 'SESSION_LIMIT', last_status = NULL
              WHERE id = ? AND state = 'disclosing' AND attempt_id = ? AND lease_token = ? AND lease_until = ?`,
          )
          .run(until, delivery.claim.id, delivery.claim.attemptId, delivery.claim.leaseToken, delivery.claim.leaseUntil)
          .changes === 1,
    );
    return { state: held ? 'waiting-order' : 'terminal', deliveryId: delivery.claim.id };
  }

  #deadLetter(delivery: Delivery, code: string): DispatchResult {
    const now = this.#now();
    this.#store.immediate(
      () =>
        isCurrentDeliveryClaim(this.#store.database, delivery.claim) &&
        this.#store.database
          .prepare(
            `UPDATE deliveries SET state = 'dead-lettered', encrypted_record = NULL, lease_until = NULL, next_at = NULL,
                    last_error_code = ?, dead_lettered_at = COALESCE(dead_lettered_at, ?),
                    dead_letter_expires_at = COALESCE(dead_letter_expires_at, ?)
              WHERE id = ? AND state = 'disclosing' AND attempt_id = ? AND lease_token = ? AND lease_until = ?`,
          )
          .run(
            code,
            now,
            now + (delivery.rule.retention.deadLetterMs ?? DEFAULT_DEAD_LETTER_MS),
            delivery.claim.id,
            delivery.claim.attemptId,
            delivery.claim.leaseToken,
            delivery.claim.leaseUntil,
          ).changes === 1,
    );
    return { state: 'terminal', deliveryId: delivery.claim.id };
  }

  /** Ends the exact attempt in one transaction, its record purged, with any extra write it carries. */
  #finish(
    claim: ClaimedDelivery,
    change: {
      readonly state: 'delivered' | 'cancelled' | 'retention-expired' | 'content-unreadable';
      readonly code?: string | undefined;
    },
    extra?: (database: EventDatabase['database']) => void,
  ): boolean {
    const now = this.#now();
    return this.#store.immediate(() => {
      const database = this.#store.database;
      const changed = database
        .prepare(
          `UPDATE deliveries SET state = ?, encrypted_record = NULL, lease_until = NULL, next_at = NULL,
                  last_error_code = ?, last_status = NULL
            WHERE id = ? AND state = 'disclosing' AND attempt_id = ? AND lease_token = ? AND lease_until = ?`,
        )
        .run(change.state, change.code ?? null, claim.id, claim.attemptId, claim.leaseToken, claim.leaseUntil).changes;
      if (changed !== 1) return false;
      extra?.(database);
      dropRetainedTargetReference(database, claim.id, now);
      return true;
    });
  }

  #fenceRequest(row: {
    readonly accountId: string;
    readonly ruleId: string;
    readonly ruleVersion: number;
    readonly targetId: string;
    readonly targetVersion: number;
    readonly switchGeneration: number;
  }): ActiveDisclosableRequest {
    return {
      database: this.#store.database,
      approvals: this.#approvals,
      config: this.#config,
      accountId: row.accountId,
      boundary: 'dispatch',
      ruleId: row.ruleId,
      ruleVersion: row.ruleVersion,
      targetId: row.targetId,
      targetVersion: row.targetVersion,
      switchGeneration: row.switchGeneration,
    };
  }

  #purgeAccount(source: CanonicalFullRuleDocument['source']['channel'], accountId: string): void {
    this.#store.immediate(() => purgeRemovedAccountWork(this.#store.database, { source, accountId }, this.#now()));
  }
}

/** Why the session a delivery started takes no prompt, as the code its dead letter carries. */
function lostSessionCode(snapshot: RelaySnapshotV1 | null): string {
  if (snapshot === null) return 'SESSION_GONE';
  if (snapshot.session.attached === 'observer') return 'SESSION_WATCHED';
  return snapshot.session.executor?.state === 'moved' ? 'SESSION_MOVED' : 'SESSION_FENCED';
}

function lastActive(snapshot: RelaySnapshotV1): number {
  if (snapshot.session.activeRunId !== undefined) return Number.POSITIVE_INFINITY;
  const times = [snapshot.session.createdAt, ...snapshot.runs.flatMap((run) => [run.createdAt, run.endedAt ?? ''])]
    .map((value) => Date.parse(value))
    .filter((value) => Number.isFinite(value));
  return Math.max(0, ...times);
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function deliveryRow(store: EventDatabase, id: string): DeliveryRow | undefined {
  return store.database
    .prepare(
      `SELECT d.id, d.account_id, d.rule_id, d.rule_version, d.expires_at, d.switch_generation, d.attempts,
              d.decision_id, decision.event_id, ingest.occurred_at, d.whatsapp_message_id, d.run_id, d.step_id
         FROM deliveries d
         JOIN decisions decision ON decision.id = d.decision_id
         JOIN ingest ON ingest.event_id = decision.event_id
        WHERE d.id = ?`,
    )
    .get(id) as DeliveryRow | undefined;
}

/** A settled step's closed output in a run, as the step wrote it; null when it has none. */
function settledStepOutput(
  store: EventDatabase,
  runId: string,
  stepId: string,
): Readonly<Record<string, JsonValue>> | null {
  const row = store.database
    .prepare("SELECT output FROM workflow_steps WHERE run_id = ? AND step_id = ? AND state = 'done'")
    .get(runId, stepId) as { output: string | null } | undefined;
  return row?.output === null || row?.output === undefined
    ? null
    : (JSON.parse(row.output) as Readonly<Record<string, JsonValue>>);
}

function deliveryLocation(id: string) {
  return { table: 'deliveries', column: 'encryptedRecord', key: [{ type: 'text' as const, value: id }] };
}

function dropRetainedTargetReference(database: EventDatabase['database'], deliveryId: string, now: number): void {
  for (const target of removeRetainedDeliveryTargetReference(database, deliveryId))
    purgeUnreferencedSystemTargets(database, { ...target, now });
}

/** Reads back a sealed session record; anything malformed is unreadable, never used in part. */
const GENERATE_FAILURES = new Set(['no-key', 'not-enabled', 'timeout', 'refused', 'failed', 'too-long', 'empty']);
const FILE_FAILURES = new Set(['missing', 'too-large', 'outside', 'not-a-file', 'unreadable']);
const GENERATE_PROVIDERS = new Set(['openrouter', 'anthropic']);

/** The resolved parts a record keeps, each of a shape the frame reads; null when any is not. */
export function keptParts(value: unknown): readonly ResolvedContextPart[] | null {
  if (!Array.isArray(value)) return null;
  const text = (entry: unknown): entry is string => typeof entry === 'string';
  for (const part of value as unknown[]) {
    if (typeof part !== 'object' || part === null) return null;
    const entry = part as Record<string, unknown>;
    const ok =
      entry.kind === 'text'
        ? text(entry.text)
        : entry.kind === 'fields'
          ? Array.isArray(entry.fields) &&
            entry.fields.every(text) &&
            typeof entry.values === 'object' &&
            entry.values !== null &&
            !Array.isArray(entry.values)
          : entry.kind === 'generated'
            ? GENERATE_PROVIDERS.has(entry.provider as string) && text(entry.model) && text(entry.text)
            : entry.kind === 'generate-failed'
              ? GENERATE_PROVIDERS.has(entry.provider as string) &&
                text(entry.model) &&
                GENERATE_FAILURES.has(entry.reason as string)
              : entry.kind === 'file'
                ? text(entry.path) && text(entry.text)
                : entry.kind === 'step'
                  ? // A workflow step's closed output (0.36 §6.4): its step and field, and its value when it had one.
                    text(entry.step) && text(entry.field)
                  : entry.kind === 'file-missing' && text(entry.path) && FILE_FAILURES.has(entry.reason as string);
    if (!ok) return null;
  }
  return value as readonly ResolvedContextPart[];
}

/** A kept message, thread and sender (§5.2): ids only, each a string, the sender's vouching a boolean; else null. */
function keptMessage(value: unknown): RunMessage | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { id, thread, sender } = value as { id?: unknown; thread?: unknown; sender?: unknown };
  if (typeof id !== 'string' || id.length === 0 || (thread !== null && typeof thread !== 'string')) return null;
  if (sender === undefined || sender === null) return { id, thread, sender: null };
  if (typeof sender !== 'object' || Array.isArray(sender)) return null;
  const who = sender as { id?: unknown; verified?: unknown };
  if (typeof who.id !== 'string' || who.id.length === 0 || typeof who.verified !== 'boolean') return null;
  return { id, thread, sender: { id: who.id, verified: who.verified } };
}

function sessionRecord(value: Buffer): SessionDeliveryRecord | null {
  try {
    const parsed = JSON.parse(value.toString('utf8')) as Partial<SessionDeliveryRecord>;
    if (parsed.kind !== 'session-message' || typeof parsed.released !== 'boolean') return null;
    if (typeof parsed.values !== 'object' || parsed.values === null || Array.isArray(parsed.values)) return null;
    let item: SessionDeliveryRecord['item'];
    if (parsed.item !== undefined) {
      const content = parseQueueItemContent(parsed.item);
      if (content === null) return null;
      item = content;
    }
    let parts: readonly ResolvedContextPart[] | undefined;
    if (parsed.parts !== undefined) {
      const kept = keptParts(parsed.parts);
      if (kept === null) return null;
      parts = kept;
    }
    let message: RunMessage | undefined;
    if (parsed.message !== undefined) {
      const kept = keptMessage(parsed.message);
      if (kept === null) return null;
      message = kept;
    }
    return {
      kind: 'session-message',
      values: parsed.values as Readonly<Record<string, JsonValue>>,
      ...(item === undefined ? {} : { item }),
      released: parsed.released,
      ...(parts === undefined ? {} : { parts }),
      ...(message === undefined ? {} : { message }),
    };
  } catch {
    return null;
  }
}
