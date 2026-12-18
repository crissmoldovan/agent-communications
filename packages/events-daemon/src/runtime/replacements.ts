import type { DatabaseSync } from 'node:sqlite';
import { CommsError } from '@agentcomms/core';
import type { CanonicalFullRuleDocument } from '../domain/activation-documents.ts';
import type { SourceOptions } from '../domain/source-options.ts';
import type { SourceScope } from '../sources/contracts.ts';
import { fixedDeadline } from '../store/retention.ts';
import { isWhitelistedTightening } from './disclosure-fence.ts';
import { cancelEventDeliveriesInTransaction } from './events/event-ledger.ts';
import type { PreparedSourceStageTerminalisation } from './expiry.ts';
import { expireHeldDecisionsInTransaction } from './holds.ts';
import { JudgePurgeParticipant } from './judge-purge.ts';
import { endNativeTurnsInTransaction } from './native-session-ending.ts';
import {
  purgeB2RetainedContentForRuleVersions,
  shortenB2DeadLetterDeadlines,
  shortenB2SseReplayDeadlines,
} from './phase-d-b2-retention.ts';
import { purgeQueueItemsForRuleVersions, shortenQueueItemDeadlines } from './queue-retention.ts';
import type { DRetentionKind, DSourceRetentionTighteningDispatcher } from './retained-content-hooks.ts';
import {
  addActiveRuleTargetReferences,
  purgeUnreferencedSystemTargets,
  removeRuleVersionTargetReferences,
} from './target-version-references.ts';
import { purgeWhatsAppStagedPayload } from './whatsapp-staged-payload.ts';
import { cancelRunsInTransaction } from './workflow/runs.ts';

export type TighteningKind =
  | 'remove-target'
  | 'remove-output-field'
  | 'lower-rate-cap'
  | 'shorten-retention'
  | 'narrow-source-options';

const TIGHTENING_KINDS: readonly TighteningKind[] = [
  'remove-target',
  'remove-output-field',
  'lower-rate-cap',
  'shorten-retention',
  'narrow-source-options',
];

interface BaselinePosition {
  readonly historyId: string;
}

interface DrainRow {
  readonly intent_id: string;
  readonly replacement_of_version: string;
  readonly source: 'gmail';
  readonly account_id: string;
  readonly position_scope: 'mailbox';
  readonly encrypted_position: Uint8Array;
}

function ruleVersionId(ruleId: string, version: number): string {
  return `${ruleId}@${version}`;
}

/**
 * Commits one source scope's replacement-drain certificate.  Slack is deliberately stricter than the other ordered
 * adapters: its top-level history cursor is only half of D-3's proof, so an aggregate reply barrier must also have
 * reached the same P.  The caller has already made the source-specific provider/state observations; this function
 * is the tiny synchronous final write that makes a stale or partial observation fail closed.
 */
export function completeSourceReplacementDrain(
  database: DatabaseSync,
  input: Readonly<{
    intentId: string;
    scope: SourceScope;
    at: number;
    slack?: Readonly<{ historyCovered: boolean; repliesCovered: boolean }> | undefined;
  }>,
): boolean {
  if (input.scope.source === 'slack' && (input.slack?.historyCovered !== true || input.slack.repliesCovered !== true))
    return false;
  const updated = database
    .prepare(
      `UPDATE replacement_drains
         SET drained_at = ?
       WHERE intent_id = ? AND source = ? AND account_id = ? AND position_scope = ?
         AND old_in_scope = 1 AND drained_at IS NULL
         AND EXISTS (
           SELECT 1 FROM activation_intents
            WHERE activation_intents.id = replacement_drains.intent_id
              AND activation_intents.status = 'pending-completion'
         )`,
    )
    .run(input.at, input.intentId, input.scope.source, input.scope.accountId, input.scope.scopeId);
  return Number(updated.changes) === 1;
}

/**
 * Before derived tightening purges its parent, each source-stage debt becomes owed to the child as well. The worker's
 * immutable rule-set snapshot then turns stale, so no page can mark the parent complete between this transfer and
 * purge. This is source-neutral: adapters own their positions, not their lineage debt.
 */
export function transferStageDebtToDerivedRule(
  database: DatabaseSync,
  input: { readonly ruleId: string; readonly parentVersion: number; readonly childVersion: number },
): void {
  database
    .prepare(
      `INSERT OR IGNORE INTO source_stage_rule_debts (stage_id, rule_id, rule_version)
       SELECT stage_id, rule_id, ? FROM source_stage_rule_debts WHERE rule_id = ? AND rule_version = ?`,
    )
    .run(input.childVersion, input.ruleId, input.parentVersion);
}

/**
 * WhatsApp admission is driven by its own ledger, not by stage debts, and an observed raw tuple is never admitted a
 * second time. So the child inherits each first representation its parent was owed and has not yet decided, beside the
 * debt above; one the parent already decided stays the parent's, as a Gmail page the parent already processed does.
 */
export function transferWhatsAppAdmissionsToDerivedRule(
  database: DatabaseSync,
  input: {
    readonly ruleId: string;
    readonly parentVersion: number;
    readonly childVersion: number;
    readonly childActivationId: string;
  },
): void {
  database
    .prepare(
      `INSERT OR IGNORE INTO whatsapp_rule_admissions
        (account_id, message_id, rule_id, rule_version, admission, activation_id, visibility_version, admitted_at)
       SELECT admission.account_id, admission.message_id, admission.rule_id, ?, 'admitted', ?,
              admission.visibility_version, admission.admitted_at
         FROM whatsapp_rule_admissions AS admission
         JOIN whatsapp_occurrences AS occurrence
           ON occurrence.account_id = admission.account_id AND occurrence.message_id = admission.message_id
        WHERE admission.rule_id = ? AND admission.rule_version = ? AND admission.admission = 'admitted'
          AND occurrence.staged_payload_ref IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM decisions
             WHERE decisions.account_id = admission.account_id
               AND decisions.whatsapp_message_id = admission.message_id
               AND decisions.rule_id = admission.rule_id
               AND decisions.rule_version = admission.rule_version
          )`,
    )
    .run(input.childVersion, input.childActivationId, input.ruleId, input.parentVersion);
}

/**
 * At a replacement swap, only the old-version debt in a scope absent from the new version becomes unowed. Keep any
 * shared page until no rule debt remains; this intentionally works for every source/cursor scope rather than Gmail's
 * mailbox singleton.
 */
export function settleOldOnlyStageDebts(
  database: DatabaseSync,
  input: { readonly ruleId: string; readonly oldVersion: number; readonly newScopes: readonly SourceScope[] },
): void {
  const stages = database
    .prepare(
      `SELECT debt.stage_id, stage.source, stage.account_id, stage.cursor_scope
       FROM source_stage_rule_debts AS debt
       JOIN source_scan_state AS stage ON stage.id = debt.stage_id
       WHERE debt.rule_id = ? AND debt.rule_version = ?`,
    )
    .all(input.ruleId, input.oldVersion) as Array<{
    stage_id: string;
    source: SourceScope['source'];
    account_id: string;
    cursor_scope: string;
  }>;
  for (const stage of stages) {
    const retained = input.newScopes.some(
      (scope) =>
        scope.source === stage.source && scope.accountId === stage.account_id && scope.scopeId === stage.cursor_scope,
    );
    if (retained) continue;
    database
      .prepare('DELETE FROM source_stage_rule_debts WHERE stage_id = ? AND rule_id = ? AND rule_version = ?')
      .run(stage.stage_id, input.ruleId, input.oldVersion);
    database
      .prepare(
        'DELETE FROM source_scan_state WHERE id = ? AND NOT EXISTS (SELECT 1 FROM source_stage_rule_debts WHERE stage_id = ?)',
      )
      .run(stage.stage_id, stage.stage_id);
  }
}

function historyId(value: string, field: string): bigint {
  if (!/^[0-9]+$/u.test(value)) throw new CommsError('BAD_DATA', `${field} is not an unsigned Gmail history id`);
  return BigInt(value);
}

function position(value: unknown): BaselinePosition {
  if (
    typeof value !== 'object' ||
    value === null ||
    !Object.hasOwn(value, 'historyId') ||
    typeof (value as { historyId?: unknown }).historyId !== 'string'
  ) {
    throw new CommsError('BAD_DATA', 'a replacement baseline has no Gmail history id');
  }
  return value as BaselinePosition;
}

/** Returns the one syntactic whitelist edit a pair of canonical versions represents, if any. */
export function tighteningKind(
  parent: CanonicalFullRuleDocument,
  child: CanonicalFullRuleDocument,
): TighteningKind | null {
  return TIGHTENING_KINDS.find((kind) => isWhitelistedTightening(parent, child, kind)) ?? null;
}

/**
 * The production fence used by GmailSourceWorker while an exact replacement remains pending. Baselines stay encrypted
 * in activation_baselines; this helper consumes them through the supplied record decryptor and never adds a plaintext
 * cursor to replacement_drains.
 */
export class GmailReplacementDrains {
  readonly #database: DatabaseSync;
  readonly #decryptPosition: (input: {
    readonly table: 'activation_baselines' | 'rule_activation_points';
    readonly activationId: string;
    readonly ruleId?: string | undefined;
    readonly ruleVersion?: number | undefined;
    readonly source: 'gmail';
    readonly accountId: string;
    readonly positionScope: 'mailbox';
    readonly record: Uint8Array;
  }) => Promise<unknown>;
  readonly #now: () => number;

  constructor(options: {
    readonly database: DatabaseSync;
    readonly decryptPosition: (input: {
      readonly table: 'activation_baselines' | 'rule_activation_points';
      readonly activationId: string;
      readonly ruleId?: string | undefined;
      readonly ruleVersion?: number | undefined;
      readonly source: 'gmail';
      readonly accountId: string;
      readonly positionScope: 'mailbox';
      readonly record: Uint8Array;
    }) => Promise<unknown>;
    readonly now?: (() => number) | undefined;
  }) {
    this.#database = options.database;
    this.#decryptPosition = options.decryptPosition;
    this.#now = options.now ?? Date.now;
  }

  /** True only for a post-P occurrence that the old version must leave encrypted in source staging until the swap. */
  async shouldWithhold(input: {
    readonly accountId: string;
    readonly ruleId: string;
    readonly ruleVersion: number;
    readonly historyRecordId: string;
  }): Promise<boolean> {
    const oldVersion = ruleVersionId(input.ruleId, input.ruleVersion);
    const occurrence = historyId(input.historyRecordId, 'a Gmail history record id');
    // A completed drain proves P is durable; it does not make the pending replacement pointer effective. Keep
    // post-P occurrences held until the completion transaction publishes the new active version.
    for (const drain of this.#drains(input.accountId, { includeCompleted: true })) {
      if (drain.replacement_of_version !== oldVersion) continue;
      const baseline = position(
        await this.#decryptPosition({
          table: 'activation_baselines',
          activationId: drain.intent_id,
          source: drain.source,
          accountId: drain.account_id,
          positionScope: drain.position_scope,
          record: drain.encrypted_position,
        }),
      );
      if (occurrence > historyId(baseline.historyId, 'a replacement baseline history id')) return true;
    }
    return false;
  }

  /**
   * A newly active version starts strictly after the position recorded for its own cut-over. This is an acquisition
   * predicate, not an authority check: GmailSourceWorker still calls assertDisclosable before it admits anything.
   */
  async isAfterActivePoint(input: {
    readonly accountId: string;
    readonly ruleId: string;
    readonly ruleVersion: number;
    readonly historyRecordId: string;
  }): Promise<boolean> {
    const row = this.#database
      .prepare(
        `SELECT active_versions.current_cutover_id, rule_activation_points.encrypted_position
         FROM active_versions
         JOIN rule_activation_points
           ON rule_activation_points.activation_id = active_versions.current_cutover_id
          AND rule_activation_points.rule_id = active_versions.object_id
          AND rule_activation_points.rule_version = active_versions.version
          AND rule_activation_points.source = 'gmail'
          AND rule_activation_points.account_id = ?
          AND rule_activation_points.position_scope = 'mailbox'
         WHERE active_versions.kind = 'rule'
           AND active_versions.object_id = ?
           AND active_versions.version = ?`,
      )
      .get(input.accountId, input.ruleId, input.ruleVersion) as
      | { current_cutover_id: string; encrypted_position: Uint8Array }
      | undefined;
    // An active version with no cut-over point has no authorised start: admit nothing rather than everything.
    if (row === undefined) return false;
    const baseline = position(
      await this.#decryptPosition({
        table: 'rule_activation_points',
        activationId: row.current_cutover_id,
        ruleId: input.ruleId,
        ruleVersion: input.ruleVersion,
        source: 'gmail',
        accountId: input.accountId,
        positionScope: 'mailbox',
        record: row.encrypted_position,
      }),
    );
    return (
      historyId(input.historyRecordId, 'a Gmail history record id') >
      historyId(baseline.historyId, 'a replacement baseline history id')
    );
  }

  /** Resolves the drains a page covers before its terminal transaction starts, so that transaction does not await. */
  async drainIntentIdsForPage(input: {
    readonly accountId: string;
    readonly historyId: string;
  }): Promise<readonly string[]> {
    const covered = historyId(input.historyId, 'a Gmail page history id');
    const complete: string[] = [];
    for (const drain of this.#drains(input.accountId)) {
      const baseline = position(
        await this.#decryptPosition({
          table: 'activation_baselines',
          activationId: drain.intent_id,
          source: drain.source,
          accountId: drain.account_id,
          positionScope: drain.position_scope,
          record: drain.encrypted_position,
        }),
      );
      if (covered >= historyId(baseline.historyId, 'a replacement baseline history id')) complete.push(drain.intent_id);
    }
    return complete;
  }

  /** Records page-drain settlement inside the caller's terminal transaction. */
  recordPageDrained(intentIds: readonly string[], at: number): void {
    for (const intentId of intentIds) {
      this.#database
        .prepare('UPDATE replacement_drains SET drained_at = ? WHERE intent_id = ? AND drained_at IS NULL')
        .run(at, intentId);
    }
  }

  /** The real page worker calls this only after it durably terminalises each old-version occurrence through the page. */
  async markPageDrained(input: { readonly accountId: string; readonly historyId: string }): Promise<void> {
    this.recordPageDrained(await this.drainIntentIdsForPage(input), this.#now());
  }

  #drains(accountId: string, options: { readonly includeCompleted?: boolean } = {}): readonly DrainRow[] {
    return this.#database
      .prepare(
        `SELECT replacement_drains.intent_id, activation_intents.replacement_of_version,
                replacement_drains.source, replacement_drains.account_id, replacement_drains.position_scope,
                activation_baselines.encrypted_position
         FROM replacement_drains
         JOIN activation_intents ON activation_intents.id = replacement_drains.intent_id
         JOIN activation_baselines
           ON activation_baselines.intent_id = replacement_drains.intent_id
          AND activation_baselines.source = replacement_drains.source
          AND activation_baselines.account_id = replacement_drains.account_id
          AND activation_baselines.position_scope = replacement_drains.position_scope
         WHERE replacement_drains.source = 'gmail'
           AND replacement_drains.account_id = ?
           AND replacement_drains.position_scope = 'mailbox'
           ${options.includeCompleted ? '' : 'AND replacement_drains.drained_at IS NULL'}
           AND activation_intents.status = 'pending-completion'
           AND activation_intents.replacement_of_version IS NOT NULL`,
      )
      .all(accountId) as unknown as DrainRow[];
  }
}

/** Refuses finalisation until the source worker has written every drain completion in durable state. */
export function assertReplacementDrained(database: DatabaseSync, intentId: string): void {
  const row = database
    .prepare('SELECT COUNT(*) AS remaining FROM replacement_drains WHERE intent_id = ? AND drained_at IS NULL')
    .get(intentId) as { remaining: number } | undefined;
  if ((row?.remaining ?? 0) > 0) {
    throw new CommsError('TRANSIENT', 'the Gmail replacement is still draining its old cursor range', {
      details: { reason: 'REPLACEMENT_DRAINING', intentId },
    });
  }
}

/** Content-free intent states suitable for status and doctor output. */
export function replacementIntentSummary(database: DatabaseSync): readonly {
  status: string;
  failureCode: string | null;
  count: number;
}[] {
  return (
    database
      .prepare(
        `SELECT status, failure_code, COUNT(*) AS count
       FROM activation_intents
       WHERE status IN ('pending', 'pending-completion', 'failed', 'cancelled')
       GROUP BY status, failure_code
       ORDER BY status, failure_code`,
      )
      .all() as Array<{ status: string; failure_code: string | null; count: number }>
  ).map((row) => ({
    status: row.status,
    failureCode: row.failure_code,
    count: row.count,
  }));
}

/**
 * A revocation removes work that can still disclose under the revoked rule versions — and only those: a superseded
 * or active version of the same rule that is not revoked keeps its own validly authorised work. Content-free history
 * is retained. The caller owns the surrounding BEGIN IMMEDIATE, so lifecycle, pointer and purge are observed together.
 */
export function purgeRevokedRuleWork(
  database: DatabaseSync,
  ruleId: string,
  versions: readonly number[],
  now: number = Date.now(),
  options: { readonly keepAuthority?: boolean } = {},
): void {
  // A judge-kind disable purges a rule's work but keeps the rule able to resume once the kind is re-enabled (D11):
  // its activation points, target references, WhatsApp admissions and replacement drains are authority, not work.
  const keepAuthority = options.keepAuthority === true;
  // A revoked workflow's raised events stop at once (0.36.0, W35): their undelivered deliveries are cancelled.
  if (!keepAuthority)
    cancelEventDeliveriesInTransaction(database, { ruleId, ruleVersions: versions }, now, 'WORKFLOW_REVOKED');
  new JudgePurgeParticipant({ database, now: () => now }).rule({ ruleId, versions });
  purgeB2RetainedContentForRuleVersions(database, { ruleId, ruleVersions: versions });
  // The action queue (Q6): a revoked version's items go with its dry-run rows, in this same transaction.
  purgeQueueItemsForRuleVersions(database, { ruleId, ruleVersions: versions });
  // A revoked version's workflow runs end with its authority (workflows design W10), before its deliveries go below.
  cancelRunsInTransaction(database, { ruleId, versions }, 'AUTHORIZATION_REVOKED', now);
  // And every turn of a session started under it, whichever run delivered it (native sessions; review H1).
  endNativeTurnsInTransaction(database, { ruleId, versions }, 'AUTHORIZATION_REVOKED', now);
  for (const version of versions) {
    const versionId = ruleVersionId(ruleId, version);
    database.prepare('DELETE FROM dryrun_log WHERE rule_id = ? AND rule_version = ?').run(ruleId, version);
    database.prepare('DELETE FROM ingest_rules WHERE rule_id = ? AND rule_version = ?').run(ruleId, version);
    if (!keepAuthority) {
      database
        .prepare('DELETE FROM whatsapp_rule_admissions WHERE rule_id = ? AND rule_version = ?')
        .run(ruleId, version);
      database
        .prepare(
          `DELETE FROM slack_reply_drains
           WHERE intent_id IN (SELECT id FROM activation_intents WHERE replacement_of_version = ?)`,
        )
        .run(versionId);
      database
        .prepare('DELETE FROM rule_activation_points WHERE rule_id = ? AND rule_version = ?')
        .run(ruleId, version);
    }
    database
      .prepare(
        `UPDATE deliveries
         SET state = 'cancelled', encrypted_record = NULL, lease_until = NULL, next_at = NULL
         WHERE rule_id = ? AND rule_version = ? AND state IN ('queued', 'retryable')`,
      )
      .run(ruleId, version);
    database
      .prepare('UPDATE decisions SET encrypted_record = NULL WHERE rule_id = ? AND rule_version = ?')
      .run(ruleId, version);
    // A network operation that already owns a record cannot be recalled. The version becomes unable to start any
    // more, and its retained bytes are purged as the global/account revocation paths do.
    database
      .prepare(
        `UPDATE deliveries
         SET state = 'in-flight-at-disable', encrypted_record = NULL, lease_until = NULL, next_at = NULL
         WHERE rule_id = ? AND rule_version = ? AND state = 'disclosing'`,
      )
      .run(ruleId, version);
    // A raw staged page is shared until no other rule version still owes it; only a sole debt is purged here.
    database
      .prepare(
        `DELETE FROM source_scan_state
         WHERE id IN (
           SELECT debt.stage_id
           FROM source_stage_rule_debts AS debt
           WHERE debt.rule_id = ? AND debt.rule_version = ?
             AND NOT EXISTS (
               SELECT 1
               FROM source_stage_rule_debts AS other
               WHERE other.stage_id = debt.stage_id
                 AND (other.rule_id <> debt.rule_id OR other.rule_version <> debt.rule_version)
             )
         )`,
      )
      .run(ruleId, version);
    database.prepare('DELETE FROM source_stage_rule_debts WHERE rule_id = ? AND rule_version = ?').run(ruleId, version);
    if (keepAuthority) continue;
    const targets = removeRuleVersionTargetReferences(database, ruleId, version);
    for (const target of targets) {
      purgeUnreferencedSystemTargets(database, { ...target, now: Date.now() });
    }
  }
}

/**
 * Kind disable keeps immutable rule authority but applies the same content/work closure as revoking each bound rule —
 * one whose gate judges with the kind, or whose workflow's flow asks a judge of it (0.36 plan B3).
 */
export function purgeJudgeKindRuleWork(database: DatabaseSync, judgeKind: string, now: number = Date.now()): void {
  const rows = database
    .prepare(
      `SELECT rule_id, version
         FROM rule_versions
        WHERE state IN ('active', 'superseded')
          AND (json_extract(document, '$.agentic.judge.kind') = ?
               OR EXISTS (SELECT 1 FROM json_each(document, '$.flow.steps') AS step
                           WHERE json_extract(step.value, '$.ask.judge.kind') = ?
                              OR json_extract(step.value, '$.judge.judge.kind') = ?))
        ORDER BY rule_id, version`,
    )
    .all(judgeKind, judgeKind, judgeKind) as Array<{ rule_id: string; version: number }>;
  for (const row of rows) purgeRevokedRuleWork(database, row.rule_id, [row.version], now, { keepAuthority: true });
}

interface StoredRuleRetention {
  readonly version: number;
  readonly document: string;
}

function storedRetention(document: string): CanonicalFullRuleDocument['retention'] {
  return (JSON.parse(document) as CanonicalFullRuleDocument).retention;
}

function changedRetentions(
  parent: CanonicalFullRuleDocument['retention'],
  child: CanonicalFullRuleDocument['retention'],
): readonly Readonly<{ readonly retention: DRetentionKind; readonly durationMs: number }>[] {
  const fields: readonly [DRetentionKind, keyof CanonicalFullRuleDocument['retention']][] = [
    ['ingest', 'ingestMs'],
    ['hold', 'holdMs'],
    ['delivery', 'deliveryMs'],
    ['dead-letter', 'deadLetterMs'],
    ['dry-run', 'dryrunMs'],
    ['sse-replay', 'sseReplayMs'],
    ['decision-metadata', 'decisionMetadataMs'],
    ['queue', 'queueMs'],
  ];
  return fields.flatMap(([retention, field]) => {
    const shortened = child[field];
    const prior = parent[field];
    return shortened !== undefined && prior !== undefined && shortened < prior
      ? [{ retention, durationMs: shortened }]
      : [];
  });
}

/**
 * Retention shortening is deliberately monotonic. Where B1 has a persisted creation clock, each deadline moves only
 * to the child-version bound; already terminal content is reduced to content-free state in this same transaction.
 */
export function shortenRuleRetentionDeadlines(input: {
  readonly database: DatabaseSync;
  readonly ruleId: string;
  readonly child: CanonicalFullRuleDocument;
  readonly now: number;
}): void {
  const { database, ruleId, child, now } = input;
  database
    .prepare(
      `UPDATE source_scan_state
       SET stage_expires_at = MIN(stage_expires_at, staged_at + ?)
       WHERE id IN (SELECT stage_id FROM source_stage_rule_debts WHERE rule_id = ?)`,
    )
    .run(child.retention.ingestMs, ruleId);
  database
    .prepare(
      `UPDATE whatsapp_occurrences
       SET stage_expires_at = MIN(stage_expires_at, first_seen_at + ?)
       WHERE stage_expires_at IS NOT NULL
         AND EXISTS (
           SELECT 1
           FROM whatsapp_rule_admissions AS admission
           WHERE admission.account_id = whatsapp_occurrences.account_id
             AND admission.message_id = whatsapp_occurrences.message_id
             AND admission.rule_id = ?
         )`,
    )
    .run(child.retention.ingestMs, ruleId);
  database
    .prepare(
      `UPDATE ingest_rules
       SET decision_deadline = MIN(
         decision_deadline,
         (SELECT staged_at + ? FROM ingest WHERE ingest.event_id = ingest_rules.event_id)
       )
       WHERE rule_id = ?`,
    )
    .run(child.retention.ingestMs, ruleId);
  // A judged decision's sending domain keeps its projection's retention, and shortens with it (security review of
  // 0.33.0, finding 9).
  database
    .prepare(
      `UPDATE decision_sender_domains
       SET expires_at = MIN(
         expires_at,
         COALESCE(
           (SELECT ingest.staged_at + ?
              FROM decisions JOIN ingest ON ingest.event_id = decisions.event_id
             WHERE decisions.id = decision_sender_domains.decision_id),
           expires_at
         )
       )
       WHERE rule_id = ?`,
    )
    .run(child.retention.ingestMs, ruleId);
  // Pre-E held rows lack a creation instant. Their only durable deadline proxy is the projection's staged time, so
  // every tightening recomputes both retained bounds from there while only ever shortening the current deadline.
  const legacyHeld = database
    .prepare(
      `SELECT decision.id, decision.rule_version, decision.hold_expires_at, decision.hold_bound_by, ingest.staged_at
         FROM decisions AS decision
         JOIN ingest ON ingest.event_id = decision.event_id
        WHERE decision.rule_id = ?
          AND decision.outcome = 'hold'
          AND decision.hold_expires_at IS NOT NULL
          AND decision.hold_created_at IS NULL`,
    )
    .all(ruleId) as Array<{
    id: string;
    hold_expires_at: number;
    hold_bound_by: 'hold-window' | 'ingest-retention' | null;
    staged_at: number;
  }>;
  for (const held of legacyHeld) {
    const holdWindow = fixedDeadline(held.staged_at, child.retention.holdMs);
    const ingestCap = fixedDeadline(held.staged_at, child.retention.ingestMs);
    const deadline = Math.min(held.hold_expires_at, holdWindow, ingestCap);
    // Ingest wins ties, including a newly equal prior deadline. If the prior deadline remains independently earlier,
    // retain its established provenance; unlabeled pre-E rows use their historical hold-window convention.
    const holdBoundBy =
      ingestCap <= deadline
        ? 'ingest-retention'
        : holdWindow <= deadline
          ? 'hold-window'
          : (held.hold_bound_by ?? 'hold-window');
    database
      .prepare('UPDATE decisions SET hold_expires_at = ?, hold_bound_by = ? WHERE id = ?')
      .run(deadline, holdBoundBy, held.id);
  }
  database
    .prepare(
      `UPDATE decisions
       SET hold_expires_at = CASE
             WHEN outcome != 'hold' OR hold_expires_at IS NULL OR hold_created_at IS NULL THEN hold_expires_at
             ELSE MIN(
               hold_expires_at,
               hold_created_at + ?,
               (SELECT staged_at + ? FROM ingest WHERE ingest.event_id = decisions.event_id)
             )
           END,
           hold_bound_by = CASE
             WHEN outcome != 'hold' OR hold_expires_at IS NULL OR hold_created_at IS NULL THEN hold_bound_by
             WHEN (SELECT staged_at + ? FROM ingest WHERE ingest.event_id = decisions.event_id) <= hold_created_at + ?
                  AND (SELECT staged_at + ? FROM ingest WHERE ingest.event_id = decisions.event_id) <= hold_expires_at
               THEN 'ingest-retention'
             WHEN hold_created_at + ? < hold_expires_at THEN 'hold-window'
             ELSE hold_bound_by
           END,
           metadata_expires_at = MIN(
             metadata_expires_at,
             (SELECT staged_at + ? FROM ingest WHERE ingest.event_id = decisions.event_id)
           )
       WHERE rule_id = ?`,
    )
    .run(
      child.retention.holdMs,
      child.retention.ingestMs,
      child.retention.ingestMs,
      child.retention.holdMs,
      child.retention.ingestMs,
      child.retention.holdMs,
      child.retention.decisionMetadataMs,
      ruleId,
    );
  // The parent transaction owns the derived pointer, so a shortened hold that is already due becomes terminal before
  // a resolver can observe the new pointer. The helper obtains SQLite's current transaction clock itself.
  expireHeldDecisionsInTransaction(database);
  const retainedVersions = database
    .prepare('SELECT version, document FROM rule_versions WHERE rule_id = ?')
    .all(ruleId) as unknown as StoredRuleRetention[];
  const originalRetention = new Map(
    retainedVersions.map((row) => [row.version, storedRetention(row.document)] as const),
  );
  const retainedRuleVersions = retainedVersions.map((row) => row.version);
  shortenB2DeadLetterDeadlines(database, {
    ruleId,
    ruleVersions: retainedRuleVersions,
    durationMs: child.retention.deadLetterMs,
    at: now,
  });
  const deliveries = database
    .prepare(
      'SELECT id, rule_version, expires_at, state, dead_lettered_at, dead_letter_expires_at FROM deliveries WHERE rule_id = ?',
    )
    .all(ruleId) as Array<{
    id: string;
    rule_version: number;
    expires_at: number;
    state: string;
    dead_lettered_at: number | null;
    dead_letter_expires_at: number | null;
  }>;
  for (const delivery of deliveries) {
    const prior = originalRetention.get(delivery.rule_version);
    if (!prior) continue;
    if (delivery.state === 'dead-lettered') continue;
    const createdAt = delivery.expires_at - prior.deliveryMs;
    const expiresAt = Math.min(delivery.expires_at, createdAt + child.retention.deliveryMs);
    if (expiresAt <= now && ['queued', 'retryable', 'disclosing'].includes(delivery.state)) {
      database
        .prepare(
          "UPDATE deliveries SET expires_at = ?, state = 'retention-expired', encrypted_record = NULL, lease_until = NULL WHERE id = ?",
        )
        .run(expiresAt, delivery.id);
    } else {
      database.prepare('UPDATE deliveries SET expires_at = ? WHERE id = ?').run(expiresAt, delivery.id);
    }
  }
  const dryruns = database
    .prepare('SELECT delivery_id, rule_version, delivered_at, expires_at FROM dryrun_log WHERE rule_id = ?')
    .all(ruleId) as Array<{ delivery_id: string; rule_version: number; delivered_at: number; expires_at: number }>;
  for (const dryrun of dryruns) {
    const expiresAt = Math.min(dryrun.expires_at, dryrun.delivered_at + child.retention.dryrunMs);
    if (expiresAt <= now) database.prepare('DELETE FROM dryrun_log WHERE delivery_id = ?').run(dryrun.delivery_id);
    else
      database.prepare('UPDATE dryrun_log SET expires_at = ? WHERE delivery_id = ?').run(expiresAt, dryrun.delivery_id);
  }
  shortenB2SseReplayDeadlines(database, {
    ruleId,
    ruleVersions: retainedRuleVersions,
    durationMs: child.retention.sseReplayMs,
    at: now,
  });
  if (child.retention.queueMs !== undefined)
    shortenQueueItemDeadlines(database, { ruleId, queueMs: child.retention.queueMs, now });

  const dueWhatsapp = database
    .prepare(
      `SELECT occurrence.account_id, occurrence.message_id
       FROM whatsapp_occurrences AS occurrence
       WHERE occurrence.stage_expires_at IS NOT NULL
         AND occurrence.stage_expires_at <= ?
         AND EXISTS (
           SELECT 1
           FROM whatsapp_rule_admissions AS admission
           WHERE admission.account_id = occurrence.account_id
             AND admission.message_id = occurrence.message_id
             AND admission.rule_id = ?
         )`,
    )
    .all(now, ruleId) as Array<{ account_id: string; message_id: string }>;
  for (const occurrence of dueWhatsapp) {
    database
      .prepare(
        `UPDATE whatsapp_rule_admissions
         SET admission = 'expired', admitted_at = ?
         WHERE account_id = ? AND message_id = ? AND admission != 'baseline'`,
      )
      .run(now, occurrence.account_id, occurrence.message_id);
    purgeWhatsAppStagedPayload(database, {
      accountId: occurrence.account_id,
      messageId: occurrence.message_id,
    });
  }

  const dueProjections = database
    .prepare(
      `SELECT projection.event_id, projection.rule_id, projection.rule_version, ingest.account_id
       FROM ingest_rules AS projection
       JOIN ingest ON ingest.event_id = projection.event_id
       WHERE projection.rule_id = ? AND projection.decision_deadline <= ?
         AND NOT EXISTS (
           SELECT 1
             FROM decisions AS held
            WHERE held.event_id = projection.event_id
              AND held.rule_id = projection.rule_id
              AND held.rule_version = projection.rule_version
              AND held.outcome = 'hold'
         )`,
    )
    .all(ruleId, now) as Array<{ event_id: string; rule_id: string; rule_version: number; account_id: string }>;
  for (const projection of dueProjections) {
    new JudgePurgeParticipant({ database, now: () => now }).retainedProjection({
      accountId: projection.account_id,
      eventId: projection.event_id,
      ruleId: projection.rule_id,
      ruleVersion: projection.rule_version,
    });
    database
      .prepare(
        `INSERT OR IGNORE INTO decisions
         (id, event_id, account_id, rule_id, rule_version, outcome, metadata_expires_at, metadata_state)
         VALUES (?, ?, ?, ?, ?, 'retention-expired', ?, 'retained')`,
      )
      .run(
        `expired:${projection.event_id}:${projection.rule_id}:${projection.rule_version}`,
        projection.event_id,
        projection.account_id,
        projection.rule_id,
        projection.rule_version,
        now,
      );
    database
      .prepare(
        `UPDATE decisions
         SET outcome = 'retention-expired', hold_expires_at = NULL, hold_bound_by = NULL, encrypted_record = NULL
         WHERE event_id = ? AND rule_id = ? AND rule_version = ?`,
      )
      .run(projection.event_id, projection.rule_id, projection.rule_version);
    database
      .prepare('DELETE FROM ingest_rules WHERE event_id = ? AND rule_id = ? AND rule_version = ?')
      .run(projection.event_id, projection.rule_id, projection.rule_version);
  }
  database
    .prepare(
      `UPDATE decisions
       SET encrypted_record = NULL, metadata_state = 'purged', purged_at = ?
       WHERE rule_id = ? AND metadata_state != 'purged' AND metadata_expires_at <= ?`,
    )
    .run(now, ruleId, now);
}

/**
 * Commits one no-approval rule narrowing as an immutable derived authorisation. The lineage edge, copied point set,
 * pointer, and lifecycle transition share a transaction, so a crash can expose all of them or none of them.
 */
export async function applyDerivedTightening(input: {
  readonly database: DatabaseSync;
  readonly parent: CanonicalFullRuleDocument;
  readonly child: CanonicalFullRuleDocument;
  readonly now: number;
  /** Optional until the D owner composition is installed; when present it shares this exact pointer transaction. */
  readonly retainedContentHooks?: DSourceRetentionTighteningDispatcher | undefined;
  /**
   * Decrypts and prepares due source stages before the pointer transaction.  Its closures use the same
   * source-specific terminalisation as common expiry, inside the transaction that shortens their deadline.
   */
  readonly prepareSourceStageRetentionTightening?:
    | ((
        input: Readonly<{ ruleId: string; ingestRetentionMs: number; now: number }>,
      ) => Promise<readonly PreparedSourceStageTerminalisation[]>)
    | undefined;
  /** Reads a parent point using the parent row's own complete D8 AAD location. */
  readonly decryptPoint: (input: {
    readonly activationId: string;
    readonly ruleId: string;
    readonly ruleVersion: number;
    readonly source: SourceOptions['channel'];
    readonly accountId: string;
    readonly positionScope: string;
    readonly encryptedPosition: Uint8Array;
  }) => Promise<unknown>;
  /** Encrypts the inherited plaintext for the child's distinct D8 AAD location before the write transaction. */
  readonly encryptPoint: (input: {
    readonly activationId: string;
    readonly ruleId: string;
    readonly ruleVersion: number;
    readonly source: SourceOptions['channel'];
    readonly accountId: string;
    readonly positionScope: string;
    readonly position: unknown;
  }) => Promise<Uint8Array>;
  /** D9: reads core's configuration for an account a copied point binds; throws ACCOUNT_REMOVED once it is gone. */
  readonly accountLive?: ((accountId: string) => Promise<void>) | undefined;
}): Promise<{ readonly editKind: TighteningKind; readonly versionId: string }> {
  const editKind = tighteningKind(input.parent, input.child);
  if (editKind === null)
    throw new CommsError('APPROVAL_VOID', 'the requested workflow edit is not an allowed tightening');
  const database = input.database;
  const parentId = ruleVersionId(input.parent.ruleId, input.parent.version);
  const childId = ruleVersionId(input.child.ruleId, input.child.version);
  const changes = changedRetentions(input.parent.retention, input.child.retention);
  // The kill switch as the tightening began: a disable-all (or a new generation) during the awaits below wins.
  const switchAtStart = database
    .prepare('SELECT enabled, switch_generation FROM event_settings WHERE singleton = 1')
    .get() as { enabled: number; switch_generation: number } | undefined;
  // Encryption reserves its nonce with BEGIN IMMEDIATE. It must finish before the pointer/lifecycle transaction,
  // and the copied plaintext must be authenticated for the child row rather than moved as a parent-row ciphertext.
  const parentActivationId = (
    database
      .prepare("SELECT current_cutover_id FROM active_versions WHERE kind = 'rule' AND object_id = ?")
      .get(input.parent.ruleId) as { current_cutover_id: string | null } | undefined
  )?.current_cutover_id;
  const inherited = database
    .prepare(
      `SELECT source, account_id, position_scope, encrypted_position
       FROM rule_activation_points
       WHERE activation_id = ? AND rule_id = ? AND rule_version = ?`,
    )
    .all(parentActivationId ?? '', input.parent.ruleId, input.parent.version) as Array<{
    source: SourceOptions['channel'];
    account_id: string;
    position_scope: string;
    encrypted_position: Uint8Array;
  }>;
  const preparedPoints = await Promise.all(
    inherited.map(async (point) => ({
      source: point.source,
      accountId: point.account_id,
      positionScope: point.position_scope,
      encryptedPosition: await input.encryptPoint({
        activationId: childId,
        ruleId: input.child.ruleId,
        ruleVersion: input.child.version,
        source: point.source,
        accountId: point.account_id,
        positionScope: point.position_scope,
        position: await input.decryptPoint({
          activationId: parentActivationId ?? '',
          ruleId: input.parent.ruleId,
          ruleVersion: input.parent.version,
          source: point.source,
          accountId: point.account_id,
          positionScope: point.position_scope,
          encryptedPosition: point.encrypted_position,
        }),
      }),
    })),
  );
  // Source stages may require a content decrypt/re-encrypt to preserve their continuation.  This has to happen
  // before BEGIN IMMEDIATE, but each prepared closure authenticates the exact old ciphertext and runs only after
  // the new deadline is made due in the pointer transaction below.
  const dueSourceStages =
    changes.length === 0
      ? []
      : ((await input.prepareSourceStageRetentionTightening?.({
          ruleId: input.parent.ruleId,
          ingestRetentionMs: input.child.retention.ingestMs,
          now: input.now,
        })) ?? []);
  // Every await is behind us: every account a copied point binds is read again from the configuration here, after the
  // last one (a removed account's id is never live again, so a removal during any await is seen — K6).
  for (const accountId of new Set(preparedPoints.map((point) => point.accountId))) await input.accountLive?.(accountId);
  database.exec('BEGIN IMMEDIATE');
  try {
    const switchNow = database
      .prepare('SELECT enabled, switch_generation FROM event_settings WHERE singleton = 1')
      .get() as { enabled: number; switch_generation: number } | undefined;
    if (
      switchNow === undefined ||
      switchAtStart === undefined ||
      switchNow.enabled !== switchAtStart.enabled ||
      switchNow.switch_generation !== switchAtStart.switch_generation
    ) {
      throw new CommsError('APPROVAL_VOID', 'the event switch changed while the derived tightening was prepared');
    }
    const parent = database.prepare('SELECT state, approval_id FROM rule_versions WHERE id = ?').get(parentId) as
      | { state: string | null; approval_id: string | null }
      | undefined;
    const child = database.prepare('SELECT state FROM rule_versions WHERE id = ?').get(childId) as
      | { state: string | null }
      | undefined;
    const pointer = database
      .prepare("SELECT version, current_cutover_id FROM active_versions WHERE kind = 'rule' AND object_id = ?")
      .get(input.parent.ruleId) as { version: number; current_cutover_id: string | null } | undefined;
    if (parent?.state !== 'active' || !parent.approval_id || !child || child.state !== null || !pointer) {
      throw new CommsError(
        'APPROVAL_VOID',
        'the parent and child workflow versions are not eligible for a derived tightening',
      );
    }
    if (pointer.version !== input.parent.version || pointer.current_cutover_id === null) {
      throw new CommsError('APPROVAL_VOID', 'the active workflow pointer no longer names the tightening parent');
    }
    database
      .prepare(
        `INSERT INTO derived_authorizations (version_id, parent_approval_id, parent_version_id, edit_kind, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(childId, parent.approval_id, parentId, editKind, input.now);
    database
      .prepare(
        `UPDATE rule_versions
         SET state = 'active', approval_id = ?, authorization_activation_id = ?, activated_at = ?
         WHERE id = ? AND state IS NULL`,
      )
      .run(parent.approval_id, childId, input.now, childId);
    const parentPoint = database.prepare(
      `SELECT 1 AS present FROM rule_activation_points
       WHERE activation_id = ? AND rule_id = ? AND rule_version = ? AND account_id = ? AND position_scope = ?`,
    );
    for (const point of preparedPoints) {
      // A point the parent no longer holds (an account removal purged it during the awaits) is not recreated.
      if (
        parentPoint.get(
          parentActivationId ?? '',
          input.parent.ruleId,
          input.parent.version,
          point.accountId,
          point.positionScope,
        ) === undefined
      )
        continue;
      database
        .prepare(
          `INSERT INTO rule_activation_points
           (activation_id, rule_id, rule_version, source, account_id, position_scope, encrypted_position, inherited_from_version_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          childId,
          input.child.ruleId,
          input.child.version,
          point.source,
          point.accountId,
          point.positionScope,
          point.encryptedPosition,
          parentId,
          input.now,
        );
    }
    if (changes.length > 0) {
      shortenRuleRetentionDeadlines({
        database,
        ruleId: input.parent.ruleId,
        child: input.child,
        now: input.now,
      });
      for (const stage of dueSourceStages) {
        if (stage.terminaliseInTransaction() !== 1)
          throw new CommsError(
            'TRANSIENT',
            'a source stage changed while its retention-tightening terminalisation was being prepared',
          );
      }
    }
    const affectedVersionIds = database
      .prepare(
        `SELECT id FROM rule_versions
         WHERE rule_id = ? AND state IN ('active', 'superseded')
         ORDER BY version DESC`,
      )
      .all(input.parent.ruleId)
      .map((row) => (row as { id: string }).id);
    input.retainedContentHooks?.dispatchRetentionTighteningInTransaction(database, {
      ruleId: input.parent.ruleId,
      affectedVersionIds,
      revokedVersionId: parentId,
      at: new Date(input.now).toISOString(),
      changes,
    });
    // The child inherits the parent's points, so it inherits the raw pages the parent was owed: a page staged for the
    // parent survives the parent's purge and is processed for the child (an in-flight scan of it goes stale on the
    // rule-set change and writes nothing).
    transferStageDebtToDerivedRule(database, {
      ruleId: input.parent.ruleId,
      parentVersion: input.parent.version,
      childVersion: input.child.version,
    });
    transferWhatsAppAdmissionsToDerivedRule(database, {
      ruleId: input.parent.ruleId,
      parentVersion: input.parent.version,
      childVersion: input.child.version,
      childActivationId: childId,
    });
    purgeRevokedRuleWork(database, input.parent.ruleId, [input.parent.version], input.now);
    database
      .prepare("UPDATE rule_versions SET state = 'revoked', revoked_at = ? WHERE id = ? AND state = 'active'")
      .run(input.now, parentId);
    database
      .prepare(
        "UPDATE active_versions SET version = ?, current_cutover_id = ?, activated_at = ? WHERE kind = 'rule' AND object_id = ?",
      )
      .run(input.child.version, childId, input.now, input.child.ruleId);
    addActiveRuleTargetReferences(database, {
      ruleId: input.child.ruleId,
      ruleVersion: input.child.version,
      targets: input.child.targets.map((target) => ({ targetId: target.targetId, targetVersion: target.version })),
      createdAt: input.now,
    });
    database.exec('COMMIT');
    return { editKind, versionId: childId };
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
