import { CommsError, type ConfigStore } from '@agentcomms/core';
import { ACTIVATION_FAILURE } from '../domain/activation-failure-codes.ts';
import { canonicalJudge, canonicalJudgeBudget, JUDGE_BUDGET_ID, JUDGE_KIND_DEFINITIONS } from '../domain/judges.ts';
import { JUDGE_KIND_LAYA, JUDGE_KIND_TYPESAFE, JUDGE_KINDS, type JudgeKind } from '../domain/lifecycle.ts';
import { normaliseSourceOptions, type SourceOptions } from '../domain/source-options.ts';
import { ImmutableVersions } from '../domain/versions.ts';
import type { B3OwnerRequest, B3OwnerService } from '../operations/b3-contract.ts';
import type { EventDatabase } from '../store/database.ts';
import {
  assertAddCanPlace,
  assertUpdateKnowsItem,
  chooseTenant,
  forgetItemWithNoVersions,
  placeItem,
} from '../store/tenant-items.ts';
import type { ActivationRuntime } from './activations.ts';
import type { B3ControlPorts } from './b3-control-ports.ts';
import { judgeUnavailable } from './b3-judge-unavailable.ts';
import { type DeliveryListRowV1, listDeliveryRows } from './delivery-rows.ts';
import {
  dropEventDeliveryInTransaction,
  type EventDeliveryListRowV1,
  listEventDeliveryRows,
  parseEventDeliveryKey,
  retryEventDeliveryInTransaction,
  type SubscriberEntryV2,
  subscriberEntries,
} from './events/event-deliveries.ts';
import { cancelEventDeliveriesInTransaction } from './events/event-ledger.ts';
import type { HoldResolver } from './holds.ts';
import { JudgeKinds } from './judge-kinds.ts';
import { JudgePurgeParticipant } from './judge-purge.ts';
import type { JudgeTestControl } from './judge-test.ts';
import type { LayaArtifactManager } from './laya/manager.ts';
import { purgeRevokedRuleWork } from './replacements.ts';
import { purgeUnreferencedSystemTargets, removeRetainedDeliveryTargetReference } from './target-version-references.ts';

export interface SubscriberMetadata {
  readonly subscriberId: string;
  readonly version: number;
  readonly digest: string;
  readonly revokedAt: number | null;
}

/**
 * Owner-only Task 4 control implementation.  CLI and MCP adapters added by
 * Task 5 can only send typed requests to this service; this module never
 * opens a provider, local endpoint, worker or model runtime.
 */
export class B3OperatorControl implements B3OwnerService {
  readonly #store: EventDatabase;
  readonly #ports: Pick<
    B3ControlPorts,
    'quiescer' | 'withDeliveryWriteFence' | 'closeSubscriberStreams' | 'subscriberListening'
  >;
  readonly #now: () => number;
  readonly #activations:
    | Pick<
        ActivationRuntime,
        | 'prepareJudgeBudget'
        | 'prepareJudgeKind'
        | 'cancelForJudgeKindInTransaction'
        | 'cancelForRevocationInTransaction'
      >
    | undefined;
  readonly #judgeTest: Pick<JudgeTestControl, 'test'> | undefined;
  readonly #holdResolver: Pick<HoldResolver, 'resolve'> | undefined;
  /**
   * E2's artifact manager. When the owner composes it, every Laya operation answers with the real model state and a
   * Laya judge is created and listed like any other (B3 control v3, which keeps v2's answers); without it this control
   * keeps B3 v1's frozen typed `E2_REQUIRED` answers and v1's judge documents, which have no Laya variant.
   */
  readonly #laya: LayaArtifactManager | undefined;
  /** The configuration, for the workspaces a new subscriber may go in. Without it nothing is placed unless it says where. */
  readonly #config: Pick<ConfigStore, 'load'> | undefined;

  constructor(input: {
    readonly store: EventDatabase;
    readonly ports: Pick<
      B3ControlPorts,
      'quiescer' | 'withDeliveryWriteFence' | 'closeSubscriberStreams' | 'subscriberListening'
    >;
    readonly now?: (() => number) | undefined;
    readonly activations?:
      | Pick<
          ActivationRuntime,
          | 'prepareJudgeBudget'
          | 'prepareJudgeKind'
          | 'cancelForJudgeKindInTransaction'
          | 'cancelForRevocationInTransaction'
        >
      | undefined;
    readonly judgeTest?: Pick<JudgeTestControl, 'test'> | undefined;
    readonly holdResolver?: Pick<HoldResolver, 'resolve'> | undefined;
    readonly laya?: LayaArtifactManager | undefined;
    readonly config?: Pick<ConfigStore, 'load'> | undefined;
  }) {
    this.#store = input.store;
    this.#ports = input.ports;
    this.#now = input.now ?? Date.now;
    this.#activations = input.activations;
    this.#judgeTest = input.judgeTest;
    this.#holdResolver = input.holdResolver;
    this.#laya = input.laya;
    this.#config = input.config;
  }

  async handle(request: B3OwnerRequest): Promise<unknown> {
    // B3 v1's unavailable variants remain the closed E2 seam for a control without E2's artifact manager. Phase E
    // replaces only the available judge producer; it never makes Laya download/model operations callable early.
    const unavailable =
      this.#laya === undefined &&
      (request.operation === 'judgeModelStatus' ||
        request.operation === 'removeJudgeModel' ||
        ((request.operation === 'enableJudgeKind' || request.operation === 'disableJudgeKind') &&
          request.args.kind === JUDGE_KIND_LAYA))
        ? judgeUnavailable(request.operation, request.args)
        : undefined;
    if (unavailable !== undefined) return unavailable;
    switch (request.operation) {
      case 'subscribersList':
        return this.subscribersList();
      case 'addSubscriber': {
        const given = request.args.tenant;
        const tenant = this.#config === undefined ? given : chooseTenant(await this.#config.load(), given);
        return this.#ports.quiescer.withShared(async () =>
          this.#store.immediate(() => {
            // Before its own version is stored, which is the one thing about it that is not from before.
            const { subscriberId } = (request.args.document ?? {}) as { readonly subscriberId?: unknown };
            if (typeof tenant === 'string' && typeof subscriberId === 'string')
              assertAddCanPlace(this.#store.database, 'subscriber', subscriberId);
            const created = new ImmutableVersions(this.#store.database).createSubscriber(
              request.args.document as never,
            );
            // Beside its versions, so that its document and digest don't move (WS19).
            if (typeof tenant === 'string')
              placeItem(this.#store.database, 'subscriber', created.objectId, tenant, this.#now());
            return created;
          }),
        );
      }
      case 'updateSubscriber':
        return this.#ports.quiescer.withShared(async () =>
          this.#store.immediate(() => {
            const { subscriberId } = (request.args.document ?? {}) as { readonly subscriberId?: unknown };
            // One with no id at all is `createSubscriber`'s to refuse, in its own words.
            if (typeof subscriberId === 'string')
              assertUpdateKnowsItem(this.#store.database, 'subscriber', subscriberId, true);
            return new ImmutableVersions(this.#store.database).createSubscriber(request.args.document as never);
          }),
        );
      case 'removeSubscriber':
        return this.#ports.quiescer.withShared(async () =>
          this.removeSubscriber(requiredText(request.args.subscriberId, 'subscriber id')),
        );
      case 'deliveriesList':
        return this.deliveriesList();
      case 'retryDelivery':
        return this.#ports.quiescer.withShared(async () =>
          this.retryDelivery(requiredText(request.args.deliveryId, 'delivery id')),
        );
      case 'dropDelivery':
        return this.#ports.quiescer.withShared(async () =>
          this.dropDelivery(requiredText(request.args.deliveryId, 'delivery id')),
        );
      case 'judgesList':
        return this.judgesList();
      case 'addJudge':
      case 'updateJudge':
        return this.#ports.quiescer.withShared(async () =>
          this.#store.immediate(() => this.#judgeVersions().createJudge(request.args.document)),
        );
      case 'removeJudge':
        return this.removeJudge(requiredText(request.args.judgeId, 'judge id'));
      case 'judgeTest':
        if (this.#judgeTest === undefined)
          throw new CommsError('CONFIG', 'judge test is not composed for this operator control');
        return this.#judgeTest.test({
          judgeId: requiredText(request.args.judgeId, 'judge id'),
          version: requiredVersion(request.args.version, 'judge version'),
        });
      case 'budgetShow':
        return this.budgetShow();
      case 'updateBudget':
        return this.updateBudget(request.args.document);
      case 'judgeKindsList':
        return this.judgeKindsList();
      case 'enableJudgeKind':
        return this.enableJudgeKind(requiredText(request.args.kind, 'judge kind'));
      case 'disableJudgeKind':
        return this.disableJudgeKind(requiredText(request.args.kind, 'judge kind'));
      case 'judgeModelStatus':
        return this.requireLaya().status();
      case 'removeJudgeModel':
        return this.requireLaya().remove();
      case 'heldList':
        return this.heldList();
      case 'decideHeld':
        if (this.#holdResolver === undefined)
          throw new CommsError('CONFIG', 'held resolution has not been composed for this operator control');
        return this.#holdResolver.resolve({
          decisionId: requiredText(request.args.decisionId, 'held decision id'),
          decision: heldDecision(request.args.decision),
        });
      default:
        throw new CommsError('USAGE', `the local B3 operator control does not implement ${request.operation}`);
    }
  }

  /** The judge documents this control answers: B3 v3's with E2's artifact manager, B3 v1's without it. */
  #judgeVersions(): ImmutableVersions {
    return this.#laya === undefined
      ? new ImmutableVersions(this.#store.database)
      : ImmutableVersions.forJudgeContract(this.#store.database, 'b3-control-v3');
  }

  private requireLaya(): LayaArtifactManager {
    if (this.#laya === undefined)
      throw new CommsError('CONFIG', 'the Laya artifact manager is not composed for this operator control');
    return this.#laya;
  }

  private requireActivations(): Pick<
    ActivationRuntime,
    'prepareJudgeBudget' | 'prepareJudgeKind' | 'cancelForJudgeKindInTransaction'
  > {
    if (this.#activations === undefined)
      throw new CommsError('CONFIG', 'judge activation is not composed for this operator control');
    return this.#activations;
  }

  budgetShow(): {
    readonly activeVersion: number | null;
    readonly versions: readonly {
      readonly budgetId: typeof JUDGE_BUDGET_ID;
      readonly version: number;
      readonly global: {
        readonly callsPerRollingHour: number;
        readonly inputTokensPerRolling30Days: number;
        readonly concurrency: number;
      };
      readonly providers: readonly {
        readonly provider: string;
        readonly callsPerRollingHour: number;
        readonly inputTokensPerRolling30Days: number;
        readonly concurrency: number;
      }[];
      readonly revokedAt: number | null;
    }[];
  } {
    const active = new ImmutableVersions(this.#store.database).activeVersion('judge-budget', JUDGE_BUDGET_ID);
    const versions = (
      this.#store.database
        .prepare('SELECT version, document, revoked_at FROM judge_budget_versions ORDER BY version')
        .all() as Array<{ version: number; document: string; revoked_at: number | null }>
    ).flatMap((row) => {
      try {
        const budget = canonicalJudgeBudget(JSON.parse(row.document));
        return [{ ...budget, revokedAt: row.revoked_at }];
      } catch {
        return [];
      }
    });
    return { activeVersion: active?.version ?? null, versions };
  }

  judgeKindsList(): readonly (
    | {
        readonly kind: Exclude<JudgeKind, typeof JUDGE_KIND_LAYA>;
        readonly state: 'disabled' | 'enabled';
        readonly version: number | null;
      }
    | { readonly kind: typeof JUDGE_KIND_LAYA; readonly state: 'unavailable'; readonly code: 'E2_REQUIRED' }
    | ReturnType<LayaArtifactManager['kindEntry']>
  )[] {
    return JUDGE_KINDS.map((kind) => {
      if (kind === JUDGE_KIND_LAYA && this.#laya !== undefined) return this.#laya.kindEntry();
      const definition = JUDGE_KIND_DEFINITIONS.find((entry) => entry.kind === kind);
      if (definition?.availability === 'unavailable')
        return { kind: JUDGE_KIND_LAYA, state: 'unavailable' as const, code: 'E2_REQUIRED' as const };
      const active = new ImmutableVersions(this.#store.database).activeVersion('judge-kind', kind);
      return {
        kind: kind as Exclude<JudgeKind, typeof JUDGE_KIND_LAYA>,
        state: active === null ? ('disabled' as const) : ('enabled' as const),
        version: active?.version ?? null,
      };
    });
  }

  async updateBudget(document: unknown): Promise<unknown> {
    const activations = this.requireActivations();
    const pending = await this.#ports.quiescer.withShared(async () =>
      this.#store.immediate(() => new ImmutableVersions(this.#store.database).createJudgeBudget(document)),
    );
    return activations.prepareJudgeBudget({ version: pending.version });
  }

  async enableJudgeKind(kind: string): Promise<unknown> {
    const activations = this.requireActivations();
    if (kind === JUDGE_KIND_LAYA && this.#laya !== undefined) {
      // Laya prepares only this release's reviewed document; an unavailable machine or the placeholder lock refuses
      // with its closed reason before any version, intent, approval or file exists.
      const prepared = this.#laya.enablementVersion();
      if (!('version' in prepared)) return prepared;
      return new JudgeKinds({ store: this.#store, now: this.#now, activations }).prepareEnable({
        kind: JUDGE_KIND_LAYA,
        version: prepared.version,
      });
    }
    const available = availableJudgeKind(kind);
    const version = this.#store.immediate(() => {
      const latest = this.#store.database
        .prepare('SELECT max(version) AS version FROM judge_kind_versions WHERE kind = ? AND revoked_at IS NULL')
        .get(available) as { version: number | null };
      if (latest.version !== null) return latest.version;
      const document =
        available === JUDGE_KIND_TYPESAFE
          ? { id: 'judge-kind:typesafe', kind: available, version: 1, endpoint: 'https://api.typesafe.ai/v1/systemone' }
          : { id: `judge-kind:${available}`, kind: available, version: 1 };
      return new ImmutableVersions(this.#store.database).createJudgeKind(document).version;
    });
    // This is deliberately preparation only. The shared activation runtime remains the sole human approval/claim and
    // final-pointer path, so an MCP repeat cannot make a kind live.
    return new JudgeKinds({ store: this.#store, now: this.#now, activations }).prepareEnable({
      kind: available,
      version,
    });
  }

  disableJudgeKind(kind: string): Promise<unknown> {
    const activations = this.requireActivations();
    // E's one disable transaction — its full purge and enable-all cancellation included — is unchanged; for Laya the
    // artifact manager wraps it so a download is cancelled and its partial tree deleted.
    return new JudgeKinds({ store: this.#store, now: this.#now, activations, artifacts: this.#laya }).disableKind(kind);
  }

  async removeJudge(judgeId: string): Promise<{ readonly judgeId: string; readonly removed: true }> {
    return this.#store.immediate(() => {
      const rows = this.#store.database
        .prepare('SELECT version FROM judge_versions WHERE judge_id = ? AND revoked_at IS NULL ORDER BY version')
        .all(judgeId) as Array<{ version: number }>;
      if (rows.length === 0) throw new CommsError('NOT_FOUND', 'the judge has no live version to remove');
      this.#activations?.cancelForRevocationInTransaction({ judgeId });
      const revokedAt = this.#now();
      const removedVersions = new Set(rows.map((row) => row.version));
      for (const row of rows) {
        this.#store.database
          .prepare('UPDATE judge_versions SET revoked_at = ? WHERE judge_id = ? AND version = ? AND revoked_at IS NULL')
          .run(revokedAt, judgeId, row.version);
        this.#store.database
          .prepare(
            'INSERT OR REPLACE INTO object_revocations (kind, object_id, version, revoked_at) VALUES (?, ?, ?, ?)',
          )
          .run('judge', judgeId, row.version, revokedAt);
      }
      new JudgePurgeParticipant({ database: this.#store.database, now: () => revokedAt }).judge({
        judgeId,
        versions: [...removedVersions],
      });
      const bound = this.#store.database
        .prepare("SELECT rule_id, version, document FROM rule_versions WHERE state IN ('active', 'superseded')")
        .all() as Array<{ rule_id: string; version: number; document: string }>;
      for (const rule of bound) {
        if (!ruleReferencesJudge(rule.document, judgeId, removedVersions)) continue;
        this.#store.database
          .prepare(
            `UPDATE rule_versions SET state = 'revoked', revoked_at = ?
              WHERE rule_id = ? AND version = ? AND state IN ('active', 'superseded')`,
          )
          .run(revokedAt, rule.rule_id, rule.version);
        purgeRevokedRuleWork(this.#store.database, rule.rule_id, [rule.version], revokedAt);
        this.#store.database
          .prepare("DELETE FROM active_versions WHERE kind = 'rule' AND object_id = ? AND version = ?")
          .run(rule.rule_id, rule.version);
      }
      return { judgeId, removed: true };
    });
  }

  /** The held listing is metadata-only; ciphertext, event projection and model response never leave the resolver. */
  heldList(): {
    readonly kind: 'held-list';
    readonly decisions: readonly {
      readonly decisionId: string;
      readonly accountId: string;
      readonly ruleId: string;
      readonly ruleVersion: number;
      readonly holdExpiresAt: number | null;
      readonly holdBoundBy: 'hold-window' | 'ingest-retention' | null;
    }[];
  } {
    const decisions = this.#store.database
      .prepare(
        `SELECT id, account_id, rule_id, rule_version, hold_expires_at, hold_bound_by
           FROM decisions WHERE outcome = 'hold' ORDER BY hold_expires_at, id`,
      )
      .all() as Array<{
      id: string;
      account_id: string;
      rule_id: string;
      rule_version: number;
      hold_expires_at: number | null;
      hold_bound_by: string | null;
    }>;
    return {
      kind: 'held-list',
      decisions: decisions.flatMap((row) =>
        row.hold_bound_by === null || row.hold_bound_by === 'hold-window' || row.hold_bound_by === 'ingest-retention'
          ? [
              {
                decisionId: row.id,
                accountId: row.account_id,
                ruleId: row.rule_id,
                ruleVersion: row.rule_version,
                holdExpiresAt: row.hold_expires_at,
                holdBoundBy: row.hold_bound_by,
              },
            ]
          : [],
      ),
    };
  }

  /** Content-free immutable judge inventory; prompts, endpoint credentials and secret state never cross this surface. */
  judgesList(): readonly {
    readonly judgeId: string;
    readonly version: number;
    readonly kind: JudgeKind;
    readonly provider: string;
    readonly model: string;
    readonly revokedAt: number | null;
  }[] {
    return (
      this.#store.database
        .prepare('SELECT judge_id, version, document, revoked_at FROM judge_versions ORDER BY judge_id, version')
        .all() as Array<{ judge_id: string; version: number; document: string; revoked_at: number | null }>
    ).flatMap((row) => {
      try {
        const judge = canonicalJudge(JSON.parse(row.document));
        const entry = {
          judgeId: row.judge_id,
          version: row.version,
          kind: judge.kind,
          provider: judge.provider,
          model: judge.model,
          revokedAt: row.revoked_at,
        };
        // B3 v3, answered with E2's artifact manager, lists a Laya judge as it lists every other: its model is the
        // reviewed manifest id.
        if (this.#laya !== undefined) return [entry];
        // B3 v1's inventory has no Laya variant; a Laya judge is listed only by the contract version that adds one.
        if (judge.kind === JUDGE_KIND_LAYA) return [];
        return [entry];
      } catch {
        // A damaged immutable row must not become a permissive/free-form control result.
        return [];
      }
    });
  }

  /**
   * Every subscriber version: today's metadata, and from 0.36.0 its kind, what it is given, its state, its listener and
   * its backlog (plan I6, `SubscriberEntryV2`); from 0.37 the workspace it is in, or null (WS19). Content-free.
   */
  subscribersList(): readonly SubscriberEntryV2[] {
    return subscriberEntries(this.#store.database, this.#ports.subscriberListening);
  }

  /**
   * Content-free delivery metadata; 0.32.0's additive fields are described with the row (delivery-rows.ts). From 0.36.0
   * subscribers' event deliveries follow, each `kind: 'event'` and keyed `<event id>:<subscriber id>`.
   */
  deliveriesList(): readonly (DeliveryListRowV1 | EventDeliveryListRowV1)[] {
    return [...listDeliveryRows(this.#store.database), ...listEventDeliveryRows(this.#store.database)];
  }

  async retryDelivery(deliveryId: string): Promise<{
    readonly kind: 'delivery-retried';
    readonly deliveryId: string;
    readonly nextAt: number;
  }> {
    const eventKey = parseEventDeliveryKey(deliveryId);
    if (eventKey !== null)
      return this.#store.immediate(() => retryEventDeliveryInTransaction(this.#store.database, eventKey, this.#now()));
    const candidate = this.#deliveryRow(deliveryId);
    // The fence owns the one IMMEDIATE transaction: it re-checks every live authority, then runs this work inside it.
    return this.#withDeliveryWriteFence(candidate, 'retry', () => {
      const row = this.#deliveryRow(deliveryId);
      this.#assertRetryable(row);
      const nextAt = this.#now();
      const changed = this.#store.database
        .prepare(
          `UPDATE deliveries
              SET next_at = ?
            WHERE id = ? AND state = ? AND attempts = ? AND expires_at = ? AND switch_generation = ?`,
        )
        .run(nextAt, row.id, row.state, row.attempts, row.expires_at, row.switch_generation).changes;
      if (changed !== 1) throw voided('the delivery changed before its retry could be scheduled');
      return { kind: 'delivery-retried', deliveryId, nextAt };
    });
  }

  /**
   * Sends again a webhook delivery that gave up (screens rework §8; events design D7's note of 2026-11-16): the person's
   * own act, which the owner takes only from their origins (`JudgeSetupService.resendDelivery`), once per delivery: the
   * same transaction records when (`resent_at`, migration 43), and a second resend is refused (`DELIVERY_ALREADY_RESENT`;
   * security review of phase 7b, M4), so a delivery gets at most one try past its retry limit. In the one fenced
   * transaction `delivery retry` uses — every live authority checked again — a `dead-lettered` delivery whose retained
   * payload, delivery deadline and dead-letter deadline all still stand goes back to `retryable`, due now, its deadline
   * the earlier of the two. It keeps its attempts, its dead-letter deadline, its bound versions, its content and its
   * switch generation, so it gets exactly one more try: a failure gives up again at once, and its payload still goes at
   * its first dead-letter deadline. Nothing is lengthened. A subscriber's event delivery, a reset notice and any other
   * target's delivery are refused.
   */
  async resendDelivery(deliveryId: string): Promise<{
    readonly kind: 'delivery-resent';
    readonly deliveryId: string;
    readonly nextAt: number;
  }> {
    if (parseEventDeliveryKey(deliveryId) !== null)
      throw voided('only a workflow’s webhook delivery that gave up can be sent again');
    const candidate = this.#deliveryRow(deliveryId);
    return this.#withDeliveryWriteFence(candidate, 'retry', () => {
      const row = this.#deliveryRow(deliveryId);
      const now = this.#now();
      const kept = this.#store.database
        .prepare(
          `SELECT encrypted_record IS NOT NULL AS retained, dead_letter_expires_at, resent_at
             FROM deliveries WHERE id = ?`,
        )
        .get(row.id) as
        | { retained: number; dead_letter_expires_at: number | null; resent_at: number | null }
        | undefined;
      this.#assertResendable(row, kept, now);
      // Its try ends by the earlier of its two deadlines: it never outlives what it had as a dead letter.
      const changed = this.#store.database
        .prepare(
          `UPDATE deliveries
              SET state = 'retryable', next_at = ?, lease_until = NULL, expires_at = MIN(expires_at, dead_letter_expires_at),
                  resent_at = ?
            WHERE id = ? AND state = 'dead-lettered' AND attempts = ? AND expires_at = ? AND switch_generation = ?
              AND encrypted_record IS NOT NULL AND dead_letter_expires_at = ? AND resent_at IS NULL`,
        )
        .run(
          now,
          now,
          row.id,
          row.attempts,
          row.expires_at,
          row.switch_generation,
          kept?.dead_letter_expires_at ?? null,
        ).changes;
      if (changed !== 1) throw voided('the delivery changed before it could be sent again');
      return { kind: 'delivery-resent', deliveryId, nextAt: now };
    });
  }

  removeSubscriber(subscriberId: string): { readonly subscriberId: string; readonly removed: true } {
    const closeSubscriberStreams = this.#ports.closeSubscriberStreams;
    if (closeSubscriberStreams === undefined)
      throw new CommsError('CONFIG', 'subscriber removal requires the owner SSE stream-registry port');
    return this.#store.immediate(() => {
      const versions = this.#store.database
        .prepare('SELECT version FROM subscriber_versions WHERE subscriber_id = ? AND revoked_at IS NULL')
        .all(subscriberId) as Array<{ version: number }>;
      if (versions.length === 0) throw new CommsError('NOT_FOUND', 'the subscriber has no live version to remove');
      const now = this.#now();
      const removedVersions = new Set(versions.map((row) => row.version));
      for (const row of versions) {
        this.#store.database
          .prepare(
            `UPDATE subscriber_versions
                SET revoked_at = ?
              WHERE subscriber_id = ? AND version = ? AND revoked_at IS NULL`,
          )
          .run(now, subscriberId, row.version);
        this.#store.database
          .prepare(
            `UPDATE event_secret_generations SET lifecycle = 'retired', expires_at = ?
              WHERE owner_kind = 'subscriber' AND owner_id = ? AND owner_version = ?
                AND lifecycle IN ('current', 'overlap')`,
          )
          .run(now, subscriberId, row.version);
      }
      forgetItemWithNoVersions(this.#store.database, 'subscriber', subscriberId);
      this.#cancelSubscriberActivationIntents(subscriberId, removedVersions, now);
      // Its undelivered events go at once (W29), and no version of it receives events any more.
      cancelEventDeliveriesInTransaction(this.#store.database, { subscriberId }, now, 'SUBSCRIBER_REMOVED');
      this.#store.database
        .prepare(
          `UPDATE subscriber_versions SET state = 'superseded', superseded_at = ?
            WHERE subscriber_id = ? AND state = 'active'`,
        )
        .run(now, subscriberId);
      const bound = this.#store.database
        .prepare("SELECT rule_id, version, document FROM rule_versions WHERE state IN ('active', 'superseded')")
        .all() as Array<{ rule_id: string; version: number; document: string }>;
      for (const rule of bound) {
        if (!ruleReferencesSubscriber(rule.document, subscriberId, removedVersions)) continue;
        this.#store.database
          .prepare(
            `UPDATE rule_versions SET state = 'revoked', revoked_at = ?
              WHERE rule_id = ? AND version = ? AND state IN ('active', 'superseded')`,
          )
          .run(now, rule.rule_id, rule.version);
        purgeRevokedRuleWork(this.#store.database, rule.rule_id, [rule.version], now);
        this.#store.database
          .prepare("DELETE FROM active_versions WHERE kind = 'rule' AND object_id = ? AND version = ?")
          .run(rule.rule_id, rule.version);
      }
      for (const version of removedVersions) {
        this.#store.database
          .prepare('DELETE FROM stream_log WHERE subscriber_id = ? AND subscriber_version = ?')
          .run(subscriberId, version);
        closeSubscriberStreams({ subscriberId, subscriberVersion: version });
      }
      return { subscriberId, removed: true };
    });
  }

  async dropDelivery(deliveryId: string): Promise<{ readonly kind: 'delivery-dropped'; readonly deliveryId: string }> {
    const eventKey = parseEventDeliveryKey(deliveryId);
    if (eventKey !== null)
      return this.#store.immediate(() => dropEventDeliveryInTransaction(this.#store.database, eventKey, this.#now()));
    const candidate = this.#deliveryRow(deliveryId);
    return this.#withDeliveryWriteFence(candidate, 'drop', () => {
      const row = this.#deliveryRow(deliveryId);
      // 0.32.0 (owner feedback §3.5): "Stop trying". A delivery that will be tried again is cancelled at once — a
      // tightening, applied in this one fenced transaction, so a dispatcher claim either came first (the delivery is
      // being sent and is refused) or finds it cancelled.
      if (row.state === 'queued' || row.state === 'retryable') return this.#stopTrying(row, deliveryId);
      if (row.state === 'disclosing') throw deliveryInFlight();
      if (row.state !== 'dead-lettered')
        throw voided('only a delivery that will be tried again, or one that failed for good, can be dropped');
      const changed = this.#store.database
        .prepare(
          `UPDATE deliveries
              SET encrypted_record = NULL, next_at = NULL, lease_until = NULL
            WHERE id = ? AND state = 'dead-lettered'`,
        )
        .run(row.id).changes;
      if (changed !== 1) throw voided('the delivery changed before its retained payload could be dropped');
      this.#store.database.prepare('DELETE FROM dryrun_log WHERE delivery_id = ?').run(row.id);
      this.#store.database.prepare('DELETE FROM stream_log WHERE delivery_id = ?').run(row.id);
      for (const target of removeRetainedDeliveryTargetReference(this.#store.database, row.id))
        purgeUnreferencedSystemTargets(this.#store.database, { ...target, now: this.#now() });
      return { kind: 'delivery-dropped', deliveryId };
    });
  }

  /** Cancels a queued or retryable delivery, as every cancel path does: its payload and next try go with it. */
  #stopTrying(
    row: DeliveryFenceRow,
    deliveryId: string,
  ): { readonly kind: 'delivery-dropped'; readonly deliveryId: string } {
    const changed = this.#store.database
      .prepare(
        `UPDATE deliveries
            SET state = 'cancelled', encrypted_record = NULL, lease_until = NULL, next_at = NULL
          WHERE id = ? AND state = ? AND attempts = ? AND switch_generation = ?`,
      )
      .run(row.id, row.state, row.attempts, row.switch_generation).changes;
    if (changed !== 1) throw voided('the delivery changed before it could be stopped');
    for (const target of removeRetainedDeliveryTargetReference(this.#store.database, row.id))
      purgeUnreferencedSystemTargets(this.#store.database, { ...target, now: this.#now() });
    return { kind: 'delivery-dropped', deliveryId };
  }

  #withDeliveryWriteFence<T>(row: DeliveryFenceRow, operation: 'retry' | 'drop', work: () => T): Promise<T> {
    const fence = this.#ports.withDeliveryWriteFence;
    if (fence === undefined)
      return Promise.reject(new CommsError('CONFIG', 'delivery control requires the owner disclosure/write fence'));
    return fence(
      {
        operation,
        deliveryId: row.id,
        accountId: row.account_id,
        source: sourceFromRule(row.rule_document),
        ruleId: row.rule_id,
        ruleVersion: row.rule_version,
        targetId: row.target_id,
        targetVersion: row.target_version,
        subscriberId: row.subscriber_id,
        subscriberVersion: row.subscriber_version,
        whatsappMessageId: row.whatsapp_message_id,
        switchGeneration: row.switch_generation,
      },
      work,
    );
  }

  #deliveryRow(deliveryId: string): DeliveryFenceRow {
    const row = this.#store.database
      .prepare(
        `SELECT delivery.id, delivery.account_id, delivery.rule_id, delivery.rule_version, delivery.target_id,
                delivery.target_version, delivery.subscriber_id, delivery.subscriber_version, delivery.attempts,
                delivery.expires_at, delivery.state, delivery.switch_generation, delivery.whatsapp_message_id,
                rule.document AS rule_document,
                target.document AS target_document
           FROM deliveries AS delivery
           JOIN rule_versions AS rule ON rule.rule_id = delivery.rule_id AND rule.version = delivery.rule_version
           JOIN target_versions AS target ON target.target_id = delivery.target_id AND target.version = delivery.target_version
          WHERE delivery.id = ?`,
      )
      .get(deliveryId) as DeliveryFenceRow | undefined;
    if (!row) throw new CommsError('NOT_FOUND', 'the delivery does not exist');
    return row;
  }

  #assertRetryable(row: DeliveryFenceRow): void {
    if (row.state !== 'retryable') throw voided('only a retryable delivery may be scheduled again');
    if (row.attempts >= retryLimit(row.target_document))
      throw voided('the delivery has reached its original attempt limit');
    if (row.expires_at <= this.#now()) throw voided('the delivery retention deadline has passed');
  }

  /** What sending again needs: a webhook's dead letter, still kept, inside both of its deadlines. */
  #assertResendable(
    row: DeliveryFenceRow,
    kept:
      | {
          readonly retained: number;
          readonly dead_letter_expires_at: number | null;
          readonly resent_at: number | null;
        }
      | undefined,
    now: number,
  ): void {
    // Once only, in whatever state it is now: a resent delivery that failed again stays given up (M4).
    if (kept !== undefined && kept.resent_at !== null) throw alreadyResent();
    if (row.state !== 'dead-lettered') throw voided('only a delivery that gave up can be sent again');
    if (targetKind(row.target_document) !== 'webhook')
      throw voided('only a workflow’s webhook delivery that gave up can be sent again');
    if (kept === undefined || kept.retained !== 1 || kept.dead_letter_expires_at === null)
      throw voided('what this delivery kept is gone, so it cannot be sent again');
    if (kept.dead_letter_expires_at <= now) throw voided('what this delivery kept has reached its end');
    if (row.expires_at <= now) throw voided('the delivery retention deadline has passed');
  }

  #cancelSubscriberActivationIntents(subscriberId: string, removedVersions: ReadonlySet<number>, now: number): void {
    const intents = this.#store.database
      .prepare(
        "SELECT id, document FROM activation_intents WHERE status IN ('pending', 'pending-completion') ORDER BY id",
      )
      .all() as Array<{ id: string; document: string }>;
    for (const intent of intents) {
      if (!activationIntentReferencesSubscriber(this.#store.database, intent.document, subscriberId, removedVersions))
        continue;
      this.#store.database
        .prepare("UPDATE activation_intents SET status = 'cancelled', failure_code = ?, updated_at = ? WHERE id = ?")
        .run(ACTIVATION_FAILURE.AUTHORIZATION_REVOKED, now, intent.id);
      this.#store.database.prepare('DELETE FROM activation_baselines WHERE intent_id = ?').run(intent.id);
      this.#store.database.prepare('DELETE FROM replacement_drains WHERE intent_id = ?').run(intent.id);
      this.#store.database.prepare('DELETE FROM slack_reply_drains WHERE intent_id = ?').run(intent.id);
    }
  }
}

interface DeliveryFenceRow {
  readonly id: string;
  readonly account_id: string;
  readonly rule_id: string;
  readonly rule_version: number;
  readonly target_id: string;
  readonly target_version: number;
  readonly subscriber_id: string | null;
  readonly subscriber_version: number | null;
  readonly whatsapp_message_id: string | null;
  readonly attempts: number;
  readonly expires_at: number;
  readonly state: string;
  readonly switch_generation: number;
  readonly rule_document: string;
  readonly target_document: string;
}

function sourceFromRule(document: string): SourceOptions['channel'] {
  try {
    const source = (JSON.parse(document) as { source?: { options?: unknown } }).source;
    if (source === undefined) throw new Error('source is absent');
    return normaliseSourceOptions(source.options).channel;
  } catch {
    throw voided('the workflow of this delivery has no recognised source scope');
  }
}

function exactSubscriberReference(value: unknown, subscriberId: string, versions: ReadonlySet<number>): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { subscriberId?: unknown }).subscriberId === subscriberId &&
    typeof (value as { version?: unknown }).version === 'number' &&
    versions.has((value as { version: number }).version)
  );
}

function exactSubscriberTargetReference(value: unknown, subscriberId: string, versions: ReadonlySet<number>): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { subscriberId?: unknown }).subscriberId === subscriberId &&
    typeof (value as { subscriberVersion?: unknown }).subscriberVersion === 'number' &&
    versions.has((value as { subscriberVersion: number }).subscriberVersion)
  );
}

function ruleReferencesSubscriber(document: string, subscriberId: string, versions: ReadonlySet<number>): boolean {
  try {
    const rule = JSON.parse(document) as { subscribers?: unknown; targets?: unknown };
    return (
      (Array.isArray(rule.subscribers) &&
        rule.subscribers.some((subscriber) => exactSubscriberReference(subscriber, subscriberId, versions))) ||
      (Array.isArray(rule.targets) &&
        rule.targets.some((target) => exactSubscriberTargetReference(target, subscriberId, versions)))
    );
  } catch {
    // A damaged live document is incapable of proving it does not bind the revoked subscriber.
    return true;
  }
}

function ruleReferencesJudge(document: string, judgeId: string, versions: ReadonlySet<number>): boolean {
  try {
    type Judge = { judgeId?: unknown; version?: unknown } | undefined;
    const rule = JSON.parse(document) as {
      agentic?: { judge?: Judge };
      flow?: { steps?: Record<string, { ask?: { judge?: Judge }; judge?: { judge?: Judge } }> };
    };
    // The gate's judge, and every judge a workflow's flow asks: a judge step's, a route's (workflows plan B3).
    const judges: Judge[] = [
      rule.agentic?.judge,
      ...Object.values(rule.flow?.steps ?? {}).flatMap((step) => [step.ask?.judge, step.judge?.judge]),
    ];
    return judges.some(
      (judge) => judge?.judgeId === judgeId && typeof judge.version === 'number' && versions.has(judge.version),
    );
  } catch {
    // A damaged live rule cannot prove that it is safe to leave active after the bound authority is revoked.
    return true;
  }
}

function activationIntentReferencesSubscriber(
  database: EventDatabase['database'],
  document: string,
  subscriberId: string,
  versions: ReadonlySet<number>,
): boolean {
  try {
    const intent = JSON.parse(document) as {
      kind?: unknown;
      rule?: unknown;
      ruleVersions?: Array<{ ruleId?: unknown; ruleVersion?: unknown }>;
    };
    if (intent.kind === 'subscription') {
      const subscription = (intent as { subscription?: { subscriberId?: unknown; version?: unknown } }).subscription;
      return (
        subscription?.subscriberId === subscriberId &&
        typeof subscription.version === 'number' &&
        versions.has(subscription.version)
      );
    }
    if (intent.kind === 'rule') {
      const rule = JSON.stringify(intent.rule);
      return rule === undefined || ruleReferencesSubscriber(rule, subscriberId, versions);
    }
    if (intent.kind !== 'enable-all' || !Array.isArray(intent.ruleVersions)) return false;
    return intent.ruleVersions.some((entry) => {
      if (typeof entry.ruleId !== 'string' || !Number.isSafeInteger(entry.ruleVersion)) return true;
      const ruleVersion = entry.ruleVersion as number;
      const row = database
        .prepare('SELECT document FROM rule_versions WHERE rule_id = ? AND version = ?')
        .get(entry.ruleId, ruleVersion) as { document: string } | undefined;
      return row === undefined || ruleReferencesSubscriber(row.document, subscriberId, versions);
    });
  } catch {
    // Pending and claimed malformed intent documents are unsafe once the subscriber has been revoked.
    return true;
  }
}

function retryLimit(document: string): number {
  const retryLimit = (JSON.parse(document) as { retryLimit?: unknown }).retryLimit;
  if (!Number.isSafeInteger(retryLimit) || (retryLimit as number) < 1) throw voided('the target has no retry limit');
  return retryLimit as number;
}

/** A target version's kind, from its stored document; null when it names none. */
function targetKind(document: string): string | null {
  try {
    const kind = (JSON.parse(document) as { kind?: unknown }).kind;
    return typeof kind === 'string' ? kind : null;
  } catch {
    return null;
  }
}

function requiredText(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new CommsError('USAGE', `${name} is required`);
  return value;
}

function requiredVersion(value: unknown, name: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new CommsError('USAGE', `${name} is a positive integer`);
  return value as number;
}

function heldDecision(value: unknown): 'accept' | 'reject' {
  if (value !== 'accept' && value !== 'reject') throw new CommsError('USAGE', 'held decision is accept or reject');
  return value;
}

function availableJudgeKind(kind: string): Exclude<JudgeKind, typeof JUDGE_KIND_LAYA> {
  if (!(JUDGE_KINDS as readonly string[]).includes(kind))
    throw new CommsError('BAD_DATA', 'the judge kind is not recognised');
  if (kind === JUDGE_KIND_LAYA) throw new CommsError('BAD_DATA', 'laya is unavailable until E2');
  return kind as Exclude<JudgeKind, typeof JUDGE_KIND_LAYA>;
}

function voided(message: string): CommsError {
  return new CommsError('APPROVAL_VOID', message);
}

/** A delivery the person already sent again once (M4): its closed reason, which the app shows as Already sent again. */
function alreadyResent(): CommsError {
  return new CommsError('APPROVAL_VOID', 'this delivery was already sent again once, so it is not sent again', {
    details: { reason: 'DELIVERY_ALREADY_RESENT' },
  });
}

/** A delivery a dispatcher holds right now cannot be stopped mid-attempt; its reason says so, for the app. */
function deliveryInFlight(): CommsError {
  return new CommsError('APPROVAL_VOID', 'the delivery is being sent right now; it can be stopped once this try ends', {
    hint: 'A try that fails becomes one that will be tried again, which can then be stopped.',
    details: { reason: 'DELIVERY_IN_FLIGHT' },
  });
}
