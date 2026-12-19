import type { DatabaseSync } from 'node:sqlite';
import { sqlTargetLane } from '../domain/lanes.ts';
import {
  JUDGE_KIND_DECISION_MODEL,
  JUDGE_KIND_LAYA,
  JUDGE_KIND_LOCAL_ENDPOINT,
  JUDGE_KIND_TYPESAFE,
} from '../domain/lifecycle.ts';
import { PHASE_E_DURABLE_SCHEMA_STATEMENTS, SCHEMA_V1_STATEMENTS } from './schema-v1.ts';

/** The kinds a migration's CHECK admits, frozen per migration: its statements never change once released. */
const judgeKindSqlValues = (kinds: readonly string[]): string =>
  kinds.map((kind) => `'${kind.replaceAll("'", "''")}'`).join(', ');
const JUDGE_KIND_SQL_VALUES = judgeKindSqlValues([JUDGE_KIND_TYPESAFE, JUDGE_KIND_LAYA, JUDGE_KIND_LOCAL_ENDPOINT]);
/** 0.37 (J3): the hosted decision models that are not Jev are a kind of their own. */
const JUDGE_KIND_SQL_VALUES_V38 = judgeKindSqlValues([
  JUDGE_KIND_TYPESAFE,
  JUDGE_KIND_LAYA,
  JUDGE_KIND_LOCAL_ENDPOINT,
  JUDGE_KIND_DECISION_MODEL,
]);
/**
 * The providers each migration's key-slot CHECK admits, frozen per migration: a migration's statements never change
 * once released, so a later release widens the list with a migration of its own.
 */
const providerKeySqlValues = (providers: readonly string[]): string => providers.map((id) => `'${id}'`).join(', ');
const PROVIDER_KEY_SQL_VALUES = providerKeySqlValues([JUDGE_KIND_TYPESAFE, 'openrouter']);
/** 0.33.0 (design §3.3): Analyse's model runs on OpenRouter or Anthropic, so Anthropic gains a key slot. */
const PROVIDER_KEY_SQL_VALUES_V29 = providerKeySqlValues([JUDGE_KIND_TYPESAFE, 'openrouter', 'anthropic']);

/** The key-slot table's statements, with the providers its CHECK admits (v26, and its widenings since). */
function providerSlotTableStatements(version: number, providers: string): readonly string[] {
  const table = `event_secret_generations_v${version}`;
  return [
    'DROP INDEX event_secret_generations_current',
    `CREATE TABLE ${table} (
        owner_kind TEXT NOT NULL CHECK (owner_kind IN ('target', 'subscriber', 'judge', 'provider')),
        owner_id TEXT NOT NULL,
        owner_version INTEGER NOT NULL CHECK (owner_version > 0),
        purpose TEXT NOT NULL CHECK (
          purpose IN ('secret-url', 'webhook-signing', 'sse-bearer', 'judge-key', 'provider-key')
        ),
        generation INTEGER NOT NULL CHECK (generation > 0),
        owner_digest TEXT NOT NULL,
        secret_digest TEXT NOT NULL,
        encrypted_ref BLOB NOT NULL,
        lifecycle TEXT NOT NULL CHECK (lifecycle IN ('current', 'overlap', 'retired')),
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (owner_kind, owner_id, owner_version, purpose, generation),
        CHECK (
          (owner_kind = 'target' AND purpose IN ('secret-url', 'webhook-signing'))
          OR (owner_kind = 'subscriber' AND purpose = 'sse-bearer')
          OR (owner_kind = 'judge' AND purpose = 'judge-key')
          OR (owner_kind = 'provider' AND purpose = 'provider-key' AND owner_id IN (${providers}))
        )
      ) STRICT`,
    `INSERT INTO ${table}
       SELECT owner_kind, owner_id, owner_version, purpose, generation, owner_digest, secret_digest,
              encrypted_ref, lifecycle, expires_at, created_at
         FROM event_secret_generations`,
    'DROP TABLE event_secret_generations',
    `ALTER TABLE ${table} RENAME TO event_secret_generations`,
    `CREATE UNIQUE INDEX event_secret_generations_current
       ON event_secret_generations(owner_kind, owner_id, owner_version, purpose)
       WHERE lifecycle = 'current'`,
    `UPDATE meta SET value = '${version}' WHERE key = 'schema_version'`,
  ];
}
/** 0.33.0 (design §3.4): a Linear target adds issues with the person's Linear key, so Linear gains a key slot too. */
const PROVIDER_KEY_SQL_VALUES_V30 = providerKeySqlValues([JUDGE_KIND_TYPESAFE, 'openrouter', 'anthropic', 'linear']);

/** 0.37 (J6): Vercel AI Gateway's and OpenAI's keys, for the judge routes that use them. */
const PROVIDER_KEY_SQL_VALUES_V37 = providerKeySqlValues([
  JUDGE_KIND_TYPESAFE,
  'openrouter',
  'anthropic',
  'linear',
  'vercel',
  'openai',
]);

/**
 * 0.36.0 (workflows design W29, W32): a subscriber off this Mac is a signed webhook, so a subscriber may hold a
 * webhook's signing secret and secret URL as well as its live bearer. Migration 26's helper, its subscriber clause
 * widened; every other clause, and the providers' list, as migration 30 left them.
 */
function subscriberSlotTableStatements(version: number, providers: string): readonly string[] {
  const table = `event_secret_generations_v${version}`;
  return [
    'DROP INDEX event_secret_generations_current',
    `CREATE TABLE ${table} (
        owner_kind TEXT NOT NULL CHECK (owner_kind IN ('target', 'subscriber', 'judge', 'provider')),
        owner_id TEXT NOT NULL,
        owner_version INTEGER NOT NULL CHECK (owner_version > 0),
        purpose TEXT NOT NULL CHECK (
          purpose IN ('secret-url', 'webhook-signing', 'sse-bearer', 'judge-key', 'provider-key')
        ),
        generation INTEGER NOT NULL CHECK (generation > 0),
        owner_digest TEXT NOT NULL,
        secret_digest TEXT NOT NULL,
        encrypted_ref BLOB NOT NULL,
        lifecycle TEXT NOT NULL CHECK (lifecycle IN ('current', 'overlap', 'retired')),
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (owner_kind, owner_id, owner_version, purpose, generation),
        CHECK (
          (owner_kind = 'target' AND purpose IN ('secret-url', 'webhook-signing'))
          OR (owner_kind = 'subscriber' AND purpose IN ('sse-bearer', 'webhook-signing', 'secret-url'))
          OR (owner_kind = 'judge' AND purpose = 'judge-key')
          OR (owner_kind = 'provider' AND purpose = 'provider-key' AND owner_id IN (${providers}))
        )
      ) STRICT`,
    `INSERT INTO ${table}
       SELECT owner_kind, owner_id, owner_version, purpose, generation, owner_digest, secret_digest,
              encrypted_ref, lifecycle, expires_at, created_at
         FROM event_secret_generations`,
    'DROP TABLE event_secret_generations',
    `ALTER TABLE ${table} RENAME TO event_secret_generations`,
    `CREATE UNIQUE INDEX event_secret_generations_current
       ON event_secret_generations(owner_kind, owner_id, owner_version, purpose)
       WHERE lifecycle = 'current'`,
    `UPDATE meta SET value = '${version}' WHERE key = 'schema_version'`,
  ];
}

/**
 * Workspaces (design 2026-11-06-workspaces WS25): a Linear connection's key is a slot of its own, under a new owner kind.
 * The subscriber helper's table, the new kind and purpose added and the providers' list as it was: `linear` stays a
 * provider until the owner has tried connections, so an older release sharing this slot keeps working (§13).
 */
function linearConnectionSlotTableStatements(version: number, providers: string): readonly string[] {
  const table = `event_secret_generations_v${version}`;
  return [
    'DROP INDEX event_secret_generations_current',
    `CREATE TABLE ${table} (
        owner_kind TEXT NOT NULL CHECK (owner_kind IN ('target', 'subscriber', 'judge', 'provider', 'linear-connection')),
        owner_id TEXT NOT NULL,
        owner_version INTEGER NOT NULL CHECK (owner_version > 0),
        purpose TEXT NOT NULL CHECK (
          purpose IN ('secret-url', 'webhook-signing', 'sse-bearer', 'judge-key', 'provider-key', 'linear-key')
        ),
        generation INTEGER NOT NULL CHECK (generation > 0),
        owner_digest TEXT NOT NULL,
        secret_digest TEXT NOT NULL,
        encrypted_ref BLOB NOT NULL,
        lifecycle TEXT NOT NULL CHECK (lifecycle IN ('current', 'overlap', 'retired')),
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (owner_kind, owner_id, owner_version, purpose, generation),
        CHECK (
          (owner_kind = 'target' AND purpose IN ('secret-url', 'webhook-signing'))
          OR (owner_kind = 'subscriber' AND purpose IN ('sse-bearer', 'webhook-signing', 'secret-url'))
          OR (owner_kind = 'judge' AND purpose = 'judge-key')
          OR (owner_kind = 'provider' AND purpose = 'provider-key' AND owner_id IN (${providers}))
          OR (owner_kind = 'linear-connection' AND purpose = 'linear-key')
        )
      ) STRICT`,
    `INSERT INTO ${table}
       SELECT owner_kind, owner_id, owner_version, purpose, generation, owner_digest, secret_digest,
              encrypted_ref, lifecycle, expires_at, created_at
         FROM event_secret_generations`,
    'DROP TABLE event_secret_generations',
    `ALTER TABLE ${table} RENAME TO event_secret_generations`,
    `CREATE UNIQUE INDEX event_secret_generations_current
       ON event_secret_generations(owner_kind, owner_id, owner_version, purpose)
       WHERE lifecycle = 'current'`,
    `UPDATE meta SET value = '${version}' WHERE key = 'schema_version'`,
  ];
}

/**
 * Connect Linear with the organisation's Linear app (design 2026-11-26-linear-app-connect D4): a connection's slot also
 * holds the app's token bundle, `linear-app`, for a Linear connection and nothing else. The connection helper's table,
 * with that one purpose added, and the providers' list as it was.
 */
function linearAppSlotTableStatements(version: number, providers: string): readonly string[] {
  const table = `event_secret_generations_v${version}`;
  return [
    'DROP INDEX event_secret_generations_current',
    `CREATE TABLE ${table} (
        owner_kind TEXT NOT NULL CHECK (owner_kind IN ('target', 'subscriber', 'judge', 'provider', 'linear-connection')),
        owner_id TEXT NOT NULL,
        owner_version INTEGER NOT NULL CHECK (owner_version > 0),
        purpose TEXT NOT NULL CHECK (
          purpose IN ('secret-url', 'webhook-signing', 'sse-bearer', 'judge-key', 'provider-key', 'linear-key', 'linear-app')
        ),
        generation INTEGER NOT NULL CHECK (generation > 0),
        owner_digest TEXT NOT NULL,
        secret_digest TEXT NOT NULL,
        encrypted_ref BLOB NOT NULL,
        lifecycle TEXT NOT NULL CHECK (lifecycle IN ('current', 'overlap', 'retired')),
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (owner_kind, owner_id, owner_version, purpose, generation),
        CHECK (
          (owner_kind = 'target' AND purpose IN ('secret-url', 'webhook-signing'))
          OR (owner_kind = 'subscriber' AND purpose IN ('sse-bearer', 'webhook-signing', 'secret-url'))
          OR (owner_kind = 'judge' AND purpose = 'judge-key')
          OR (owner_kind = 'provider' AND purpose = 'provider-key' AND owner_id IN (${providers}))
          OR (owner_kind = 'linear-connection' AND purpose IN ('linear-key', 'linear-app'))
        )
      ) STRICT`,
    `INSERT INTO ${table}
       SELECT owner_kind, owner_id, owner_version, purpose, generation, owner_digest, secret_digest,
              encrypted_ref, lifecycle, expires_at, created_at
         FROM event_secret_generations`,
    'DROP TABLE event_secret_generations',
    `ALTER TABLE ${table} RENAME TO event_secret_generations`,
    `CREATE UNIQUE INDEX event_secret_generations_current
       ON event_secret_generations(owner_kind, owner_id, owner_version, purpose)
       WHERE lifecycle = 'current'`,
    `UPDATE meta SET value = '${version}' WHERE key = 'schema_version'`,
  ];
}

export interface EventMigration {
  readonly version: number;
  readonly name: string;
  readonly statements: readonly string[];
  /**
   * SQLite's documented way to change a parent table's constraints: rebuild it with foreign keys off for the
   * transaction, check every reference with `foreign_key_check` before the commit, then turn them back on.
   */
  readonly rebuildsParentTable?: true;
  /** Run after `statements`, only when this run began with no ledger: a database made from nothing, not an older one moved up. */
  readonly whenNew?: readonly string[];
}

export interface MigrationHooks {
  readonly beforeStatement?:
    | ((context: { readonly migration: EventMigration; readonly statementIndex: number }) => void)
    | undefined;
}

/**
 * The attempts table as migration 22 made it, under `name`, admitting `kinds`: migration 38 rebuilds it with one more kind
 * and nothing else different.
 */
const judgeBudgetAttemptsTable = (name: string, kinds: string): string =>
  `CREATE TABLE ${name} (
        id TEXT PRIMARY KEY,
        work_id TEXT NOT NULL,
        work_scope TEXT NOT NULL CHECK (work_scope IN ('source-owned', 'synthetic-test')),
        source TEXT,
        account_id TEXT,
        event_id TEXT,
        rule_id TEXT,
        rule_version INTEGER CHECK (rule_version > 0),
        judge_id TEXT NOT NULL,
        judge_version INTEGER NOT NULL CHECK (judge_version > 0),
        judge_kind TEXT NOT NULL CHECK (judge_kind IN (${kinds})),
        test_work_id TEXT,
        budget_version INTEGER NOT NULL REFERENCES judge_budget_versions(version),
        provider TEXT,
        global_ledger_key TEXT NOT NULL CHECK (global_ledger_key = 'installation'),
        state TEXT NOT NULL CHECK (state IN ('reserved', 'in-flight', 'settled', 'released')),
        estimated_input_tokens INTEGER NOT NULL CHECK (estimated_input_tokens >= 0),
        actual_input_tokens INTEGER CHECK (actual_input_tokens >= 0),
        concurrency_owned INTEGER NOT NULL CHECK (concurrency_owned IN (0, 1)),
        reserved_at INTEGER NOT NULL,
        in_flight_at INTEGER,
        settled_at INTEGER,
        released_at INTEGER,
        switch_generation INTEGER NOT NULL CHECK (switch_generation >= 0),
        test_authority_rule_id TEXT,
        test_authority_rule_version INTEGER CHECK (test_authority_rule_version > 0),
        test_authority_activation_id TEXT,
        test_authority_approval_id TEXT,
        test_authority_challenge_hash TEXT CHECK (
          test_authority_challenge_hash IS NULL
          OR (length(test_authority_challenge_hash) = 64
            AND test_authority_challenge_hash NOT GLOB '*[^0-9a-f]*')
        ),
        test_authority_challenge_origin TEXT CHECK (test_authority_challenge_origin IN ('terminal', 'view')),
        test_authority_challenge_expires_at INTEGER,
        FOREIGN KEY (rule_id, rule_version) REFERENCES rule_versions(rule_id, version),
        FOREIGN KEY (judge_id, judge_version) REFERENCES judge_versions(judge_id, version),
        CHECK (
          (work_scope = 'source-owned'
            AND source IS NOT NULL
            AND source IN ('gmail', 'slack', 'resend', 'whatsapp')
            AND account_id IS NOT NULL
            AND event_id IS NOT NULL
            AND rule_id IS NOT NULL
            AND rule_version IS NOT NULL
            AND test_work_id IS NULL
            AND provider IS NOT NULL)
          OR
          (work_scope = 'synthetic-test'
            AND source IS NULL
            AND account_id IS NULL
            AND event_id IS NULL
            AND rule_id IS NULL
            AND rule_version IS NULL
            AND test_work_id IS NOT NULL
            AND provider IS NULL)
        )
      ) STRICT`;

/** What dropping that table takes with it: its indexes and its state-machine trigger, as migration 22 made them. */
const JUDGE_BUDGET_ATTEMPTS_OBJECTS: readonly string[] = [
  `CREATE UNIQUE INDEX judge_budget_reservations_live_work_identity
        ON judge_budget_reservations(work_id)
        WHERE state IN ('reserved', 'in-flight')`,
  `CREATE INDEX judge_budget_reservations_rule_rolling
        ON judge_budget_reservations(rule_id, reserved_at)
        WHERE work_scope = 'source-owned'`,
  `CREATE INDEX judge_budget_reservations_provider_rolling
        ON judge_budget_reservations(provider, reserved_at)
        WHERE provider IS NOT NULL`,
  `CREATE INDEX judge_budget_reservations_global_rolling
        ON judge_budget_reservations(global_ledger_key, reserved_at)`,
  `CREATE UNIQUE INDEX judge_budget_reservations_source_scope
        ON judge_budget_reservations(source, account_id, event_id, rule_id, rule_version)
        WHERE work_scope = 'source-owned' AND state IN ('reserved', 'in-flight')`,
  `CREATE INDEX judge_budget_reservations_synthetic_scope
        ON judge_budget_reservations(test_work_id, judge_id, judge_version, state)
        WHERE work_scope = 'synthetic-test'`,
  `CREATE INDEX judge_budget_reservations_kind_scope
        ON judge_budget_reservations(judge_kind, work_scope, state)`,
  `CREATE INDEX judge_budget_reservations_synthetic_authority
        ON judge_budget_reservations(test_authority_rule_id, test_authority_rule_version, test_authority_activation_id,
          test_authority_approval_id, test_authority_challenge_hash)
        WHERE work_scope = 'synthetic-test'`,
  `CREATE TRIGGER judge_budget_reservations_state_machine
       BEFORE UPDATE OF state ON judge_budget_reservations
       WHEN NEW.state <> OLD.state AND NOT (
         (OLD.state = 'reserved' AND NEW.state IN ('in-flight', 'released'))
         OR (OLD.state = 'in-flight' AND NEW.state = 'settled')
       )
       BEGIN
         SELECT RAISE(ABORT, 'invalid judge reservation state transition');
       END`,
];

export const EVENT_MIGRATIONS: readonly EventMigration[] = [
  { version: 1, name: 'event-authority-v1', statements: SCHEMA_V1_STATEMENTS },
  {
    version: 2,
    name: 'event-lifecycle-pause-v1',
    statements: [
      'ALTER TABLE event_settings ADD COLUMN paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1))',
      "UPDATE meta SET value = '2' WHERE key = 'schema_version'",
    ],
  },
  {
    version: 3,
    name: 'event-subscriber-versions-v1',
    statements: [
      `CREATE TABLE subscriber_versions (
        id TEXT PRIMARY KEY,
        subscriber_id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version > 0),
        document TEXT NOT NULL,
        digest TEXT NOT NULL,
        revoked_at INTEGER,
        UNIQUE (subscriber_id, version)
      ) STRICT`,
      "UPDATE meta SET value = '3' WHERE key = 'schema_version'",
    ],
  },
  {
    version: 4,
    name: 'event-activation-approval-link-v1',
    statements: [
      'ALTER TABLE activation_intents ADD COLUMN approval_id TEXT',
      'CREATE UNIQUE INDEX activation_intents_approval_id ON activation_intents(approval_id) WHERE approval_id IS NOT NULL',
      "UPDATE meta SET value = '4' WHERE key = 'schema_version'",
    ],
  },
  {
    version: 5,
    name: 'event-source-stage-rule-debts-v1',
    statements: [
      `CREATE TABLE source_stage_rule_debts (
        stage_id TEXT NOT NULL REFERENCES source_scan_state(id) ON DELETE CASCADE,
        rule_id TEXT NOT NULL,
        rule_version INTEGER NOT NULL,
        PRIMARY KEY (stage_id, rule_id, rule_version)
      ) STRICT`,
      "UPDATE meta SET value = '5' WHERE key = 'schema_version'",
    ],
  },
  {
    version: 6,
    name: 'event-network-secret-generations-v1',
    statements: [
      `CREATE TABLE event_secret_generations (
        owner_kind TEXT NOT NULL CHECK (owner_kind IN ('target', 'subscriber')),
        owner_id TEXT NOT NULL,
        owner_version INTEGER NOT NULL CHECK (owner_version > 0),
        purpose TEXT NOT NULL CHECK (purpose IN ('secret-url', 'webhook-signing', 'sse-bearer')),
        generation INTEGER NOT NULL CHECK (generation > 0),
        owner_digest TEXT NOT NULL,
        secret_digest TEXT NOT NULL,
        encrypted_ref BLOB NOT NULL,
        lifecycle TEXT NOT NULL CHECK (lifecycle IN ('current', 'overlap', 'retired')),
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (owner_kind, owner_id, owner_version, purpose, generation),
        CHECK (
          (owner_kind = 'target' AND purpose IN ('secret-url', 'webhook-signing'))
          OR (owner_kind = 'subscriber' AND purpose = 'sse-bearer')
        )
      ) STRICT`,
      `CREATE UNIQUE INDEX event_secret_generations_current
       ON event_secret_generations(owner_kind, owner_id, owner_version, purpose)
       WHERE lifecycle = 'current'`,
      "UPDATE meta SET value = '6' WHERE key = 'schema_version'",
    ],
  },
  {
    version: 7,
    name: 'event-network-outboxes-and-target-references-v1',
    statements: [
      "ALTER TABLE deliveries ADD COLUMN target_kind TEXT NOT NULL DEFAULT 'dry-run' CHECK (target_kind IN ('dry-run', 'webhook', 'sse'))",
      "ALTER TABLE deliveries ADD COLUMN target_representation TEXT NOT NULL DEFAULT 'plain' CHECK (target_representation IN ('plain', 'enveloped'))",
      'ALTER TABLE deliveries ADD COLUMN subscriber_id TEXT',
      'ALTER TABLE deliveries ADD COLUMN subscriber_version INTEGER',
      'ALTER TABLE deliveries ADD COLUMN attempt_id TEXT',
      'ALTER TABLE deliveries ADD COLUMN lease_token TEXT',
      'ALTER TABLE deliveries ADD COLUMN ordering_sequence INTEGER NOT NULL DEFAULT 0 CHECK (ordering_sequence >= 0)',
      'ALTER TABLE deliveries ADD COLUMN dead_lettered_at INTEGER',
      'ALTER TABLE deliveries ADD COLUMN dead_letter_expires_at INTEGER',
      `CREATE TABLE system_reset_outbox (
        id TEXT PRIMARY KEY,
        reset_epoch INTEGER NOT NULL CHECK (reset_epoch > 0),
        target_id TEXT NOT NULL,
        target_version INTEGER NOT NULL CHECK (target_version > 0),
        encrypted_record BLOB,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        attempt_limit INTEGER NOT NULL CHECK (attempt_limit = 20),
        next_at INTEGER,
        expires_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'retryable', 'disclosing', 'delivered', 'dead-lettered', 'cancelled', 'retention-expired', 'content-unreadable')),
        switch_generation INTEGER NOT NULL DEFAULT 0,
        attempt_id TEXT,
        lease_token TEXT,
        lease_until INTEGER,
        last_error_code TEXT,
        last_status INTEGER,
        created_at INTEGER NOT NULL,
        UNIQUE (reset_epoch, target_id, target_version),
        CHECK (expires_at = created_at + 86400000),
        CHECK (encrypted_record IS NOT NULL OR state NOT IN ('queued', 'retryable', 'disclosing'))
      ) STRICT`,
      'ALTER TABLE reset_barriers ADD COLUMN system_outbox_id TEXT REFERENCES system_reset_outbox(id)',
      `CREATE TABLE target_version_references (
        id TEXT PRIMARY KEY,
        reference_kind TEXT NOT NULL CHECK (reference_kind IN ('active-rule', 'retained-delivery')),
        target_id TEXT NOT NULL,
        target_version INTEGER NOT NULL CHECK (target_version > 0),
        rule_id TEXT NOT NULL,
        rule_version INTEGER NOT NULL CHECK (rule_version > 0),
        delivery_id TEXT,
        created_at INTEGER NOT NULL,
        UNIQUE (reference_kind, target_id, target_version, rule_id, rule_version, delivery_id),
        CHECK (
          (reference_kind = 'active-rule' AND delivery_id IS NULL)
          OR (reference_kind = 'retained-delivery' AND delivery_id IS NOT NULL)
        )
      ) STRICT`,
      `CREATE TABLE delivery_order_counters (
        rule_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        target_id TEXT NOT NULL,
        next_sequence INTEGER NOT NULL CHECK (next_sequence >= 0),
        PRIMARY KEY (rule_id, account_id, target_id)
      ) STRICT`,
      `INSERT OR IGNORE INTO target_version_references
       (id, reference_kind, target_id, target_version, rule_id, rule_version, delivery_id, created_at)
       SELECT 'active:' || rule_id || ':' || version || ':' || json_extract(target.value, '$.targetId') || ':' || json_extract(target.value, '$.version'),
              'active-rule', json_extract(target.value, '$.targetId'), json_extract(target.value, '$.version'),
              rule_id, version, NULL, COALESCE(activated_at, 0)
       FROM rule_versions, json_each(rule_versions.document, '$.targets') AS target
       WHERE state = 'active'`,
      `INSERT OR IGNORE INTO target_version_references
       (id, reference_kind, target_id, target_version, rule_id, rule_version, delivery_id, created_at)
       SELECT 'retained:' || id || ':' || target_id || ':' || target_version,
              'retained-delivery', target_id, target_version, rule_id, rule_version, id, 0
       FROM deliveries
       WHERE encrypted_record IS NOT NULL
         AND state IN ('queued', 'retryable', 'disclosing', 'dead-lettered')`,
      'CREATE INDEX deliveries_target_order ON deliveries(target_id, target_version, ordering_sequence)',
      'CREATE INDEX target_version_references_target ON target_version_references(target_id, target_version)',
      'CREATE INDEX target_version_references_rule ON target_version_references(rule_id, rule_version)',
      "UPDATE meta SET value = '7' WHERE key = 'schema_version'",
    ],
  },
  {
    version: 8,
    name: 'event-delivery-stable-order-v1',
    statements: [
      `UPDATE deliveries
       SET ordering_sequence = (
         SELECT count(*)
         FROM deliveries AS earlier
         WHERE earlier.rule_id = deliveries.rule_id
           AND earlier.account_id = deliveries.account_id
           AND earlier.target_id = deliveries.target_id
           AND earlier.rowid < deliveries.rowid
       )`,
      `INSERT INTO delivery_order_counters (rule_id, account_id, target_id, next_sequence)
       SELECT rule_id, account_id, target_id, max(ordering_sequence) + 1
       FROM deliveries
       GROUP BY rule_id, account_id, target_id
       ON CONFLICT(rule_id, account_id, target_id)
       DO UPDATE SET next_sequence = MAX(delivery_order_counters.next_sequence, excluded.next_sequence)`,
      'DROP INDEX deliveries_target_order',
      `CREATE INDEX deliveries_stable_order
       ON deliveries(rule_id, account_id, target_id, ordering_sequence, state, lease_until)`,
      "UPDATE meta SET value = '8' WHERE key = 'schema_version'",
    ],
  },
  {
    // B2 lands before Phase D on this branch.  This migration intentionally has no occurrence-parent foreign key:
    // the D-owned parent table does not exist yet.  A later B2 convergence migration rebuilds this table after D.
    version: 9,
    name: 'event-sse-stream-log-v1',
    statements: [
      `CREATE TABLE stream_log (
        id TEXT PRIMARY KEY,
        delivery_id TEXT NOT NULL UNIQUE REFERENCES deliveries(id),
        rule_id TEXT NOT NULL,
        rule_version INTEGER NOT NULL,
        target_id TEXT NOT NULL,
        target_version INTEGER NOT NULL,
        subscriber_id TEXT NOT NULL,
        subscriber_version INTEGER NOT NULL,
        event_id TEXT NOT NULL REFERENCES ingest(event_id),
        account_id TEXT NOT NULL,
        whatsapp_message_id TEXT,
        whatsapp_visibility_version INTEGER,
        encrypted_record BLOB NOT NULL,
        delivered_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        switch_generation INTEGER NOT NULL,
        CHECK (expires_at > delivered_at),
        CHECK (expires_at - delivered_at <= 604800000),
        CHECK (
          (whatsapp_message_id IS NULL AND whatsapp_visibility_version IS NULL)
          OR (whatsapp_message_id IS NOT NULL AND whatsapp_visibility_version IS NOT NULL)
        )
      ) STRICT`,
      'CREATE INDEX stream_log_account_whatsapp_message ON stream_log(account_id, whatsapp_message_id)',
      'CREATE INDEX stream_log_replay ON stream_log(subscriber_id, subscriber_version, delivered_at, id)',
      "UPDATE meta SET value = '9' WHERE key = 'schema_version'",
    ],
  },
  {
    // Phase D lands after B2 (D-11, B2-first order), so D's own unapplied migration takes the next free number;
    // B2's v6–v9 stay exactly as recorded. B2's later convergence migration adds stream_log's occurrence key.
    version: 10,
    name: 'event-multisource-authority-v1',
    statements: [
      `CREATE TABLE slack_reply_drains (
        intent_id TEXT NOT NULL REFERENCES activation_intents(id),
        account_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL CHECK (conversation_id <> ''),
        thread_ts TEXT NOT NULL CHECK (thread_ts <> ''),
        cursor TEXT,
        covered_through TEXT NOT NULL CHECK (covered_through <> ''),
        drained_at INTEGER,
        PRIMARY KEY (intent_id, account_id, conversation_id, thread_ts)
      ) STRICT`,
      `CREATE TABLE resend_status_state (
        account_id TEXT NOT NULL,
        email_id TEXT NOT NULL CHECK (email_id <> ''),
        last_event TEXT NOT NULL CHECK (last_event IN ('scheduled', 'sent', 'delivered', 'delivery_delayed', 'bounced', 'complained', 'opened', 'clicked', 'failed', 'suppressed', 'canceled', 'queued')),
        observed_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, email_id),
        CHECK (expires_at > observed_at),
        CHECK (expires_at - observed_at <= 604800000)
      ) STRICT`,
      'CREATE INDEX resend_status_state_expires_at ON resend_status_state(expires_at)',
      `CREATE TABLE whatsapp_visibility (
        account_id TEXT PRIMARY KEY,
        version INTEGER NOT NULL CHECK (version > 0),
        lists_digest TEXT NOT NULL CHECK (length(lists_digest) = 64 AND lists_digest NOT GLOB '*[^0-9a-f]*'),
        changed_at INTEGER NOT NULL
      ) STRICT`,
      `CREATE TABLE whatsapp_snapshot_heads (
        account_id TEXT PRIMARY KEY REFERENCES whatsapp_visibility(account_id),
        committed_generation INTEGER NOT NULL CHECK (committed_generation > 0),
        visibility_version INTEGER NOT NULL CHECK (visibility_version > 0)
      ) STRICT`,
      `CREATE TABLE whatsapp_snapshot_keys (
        account_id TEXT NOT NULL REFERENCES whatsapp_visibility(account_id),
        generation INTEGER NOT NULL CHECK (generation > 0),
        visibility_version INTEGER NOT NULL CHECK (visibility_version > 0),
        chat_jid TEXT NOT NULL,
        sender_jid_raw TEXT NOT NULL,
        stanza_id TEXT NOT NULL,
        PRIMARY KEY (account_id, generation, chat_jid, sender_jid_raw, stanza_id),
        CHECK (chat_jid <> '' AND sender_jid_raw <> '' AND stanza_id <> '')
      ) STRICT`,
      `CREATE TABLE whatsapp_occurrences (
        account_id TEXT NOT NULL REFERENCES whatsapp_visibility(account_id),
        message_id TEXT NOT NULL,
        first_seen_generation INTEGER NOT NULL CHECK (first_seen_generation > 0),
        first_seen_at INTEGER NOT NULL,
        visibility_version INTEGER NOT NULL CHECK (visibility_version > 0),
        staged_payload_ref TEXT,
        stage_expires_at INTEGER,
        event_id TEXT REFERENCES ingest(event_id),
        PRIMARY KEY (account_id, message_id),
        CHECK (message_id <> ''),
        CHECK ((staged_payload_ref IS NULL AND stage_expires_at IS NULL) OR (staged_payload_ref IS NOT NULL AND stage_expires_at IS NOT NULL))
      ) STRICT`,
      `CREATE TABLE whatsapp_rule_admissions (
        account_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        rule_version INTEGER NOT NULL CHECK (rule_version > 0),
        admission TEXT NOT NULL CHECK (admission IN ('baseline', 'admitted', 'suppressed', 'expired')),
        activation_id TEXT NOT NULL,
        visibility_version INTEGER NOT NULL CHECK (visibility_version > 0),
        admitted_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, message_id, rule_id, rule_version),
        FOREIGN KEY (account_id, message_id) REFERENCES whatsapp_occurrences(account_id, message_id) ON DELETE CASCADE,
        FOREIGN KEY (rule_id, rule_version) REFERENCES rule_versions(rule_id, version)
      ) STRICT`,
      'CREATE INDEX whatsapp_rule_admissions_rule_version ON whatsapp_rule_admissions(rule_id, rule_version)',
      'ALTER TABLE ingest_rules ADD COLUMN whatsapp_visibility_version INTEGER',
      'ALTER TABLE ingest_rules ADD COLUMN whatsapp_message_id TEXT',
      'ALTER TABLE decisions ADD COLUMN whatsapp_message_id TEXT',
      'ALTER TABLE deliveries ADD COLUMN whatsapp_visibility_version INTEGER',
      'ALTER TABLE deliveries ADD COLUMN whatsapp_message_id TEXT',
      'ALTER TABLE dryrun_log ADD COLUMN whatsapp_message_id TEXT',
      "UPDATE meta SET value = '10' WHERE key = 'schema_version'",
    ],
  },
  {
    // B2 owns this post-D convergence migration (D-11, B2-first order).  v9 and D's v10 are immutable: this
    // replacement is the first point at which the D-owned occurrence parent can be named safely.
    version: 11,
    name: 'event-sse-stream-log-whatsapp-occurrence-v1',
    statements: [
      `CREATE TABLE stream_log_v11 (
        id TEXT PRIMARY KEY,
        delivery_id TEXT NOT NULL UNIQUE REFERENCES deliveries(id),
        rule_id TEXT NOT NULL,
        rule_version INTEGER NOT NULL,
        target_id TEXT NOT NULL,
        target_version INTEGER NOT NULL,
        subscriber_id TEXT NOT NULL,
        subscriber_version INTEGER NOT NULL,
        event_id TEXT NOT NULL REFERENCES ingest(event_id),
        account_id TEXT NOT NULL,
        whatsapp_message_id TEXT,
        whatsapp_visibility_version INTEGER,
        encrypted_record BLOB NOT NULL,
        delivered_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        switch_generation INTEGER NOT NULL,
        CHECK (expires_at > delivered_at),
        CHECK (expires_at - delivered_at <= 604800000),
        CHECK (
          (whatsapp_message_id IS NULL AND whatsapp_visibility_version IS NULL)
          OR (whatsapp_message_id IS NOT NULL AND whatsapp_visibility_version IS NOT NULL)
        ),
        FOREIGN KEY (account_id, whatsapp_message_id)
          REFERENCES whatsapp_occurrences(account_id, message_id)
      ) STRICT`,
      `INSERT INTO stream_log_v11
       (id, delivery_id, rule_id, rule_version, target_id, target_version, subscriber_id, subscriber_version,
        event_id, account_id, whatsapp_message_id, whatsapp_visibility_version, encrypted_record, delivered_at,
        expires_at, switch_generation)
       SELECT id, delivery_id, rule_id, rule_version, target_id, target_version, subscriber_id, subscriber_version,
              event_id, account_id, whatsapp_message_id, whatsapp_visibility_version, encrypted_record, delivered_at,
              expires_at, switch_generation
         FROM stream_log`,
      'DROP TABLE stream_log',
      'ALTER TABLE stream_log_v11 RENAME TO stream_log',
      'CREATE INDEX stream_log_account_whatsapp_message ON stream_log(account_id, whatsapp_message_id)',
      'CREATE INDEX stream_log_replay ON stream_log(subscriber_id, subscriber_version, delivered_at, id)',
      "UPDATE meta SET value = '11' WHERE key = 'schema_version'",
    ],
  },
  {
    // D-C: an account's status observer keeps an ordering witness independent of a rollback-prone wall clock.
    version: 12,
    name: 'resend-status-high-water-v1',
    statements: [
      `CREATE TABLE resend_status_high_water (
        account_id TEXT PRIMARY KEY,
        high_water_at TEXT NOT NULL CHECK (high_water_at <> ''),
        scan_generation INTEGER NOT NULL CHECK (scan_generation > 0),
        updated_at INTEGER NOT NULL
      ) STRICT`,
      "UPDATE meta SET value = '12' WHERE key = 'schema_version'",
    ],
  },
  {
    // Committee decision (review round 12): a unit a list widening reveals is owed only rows after the apply instant.
    version: 13,
    name: 'event-whatsapp-visible-units-v1',
    statements: [
      `CREATE TABLE whatsapp_visible_units (
        account_id TEXT NOT NULL REFERENCES whatsapp_visibility(account_id),
        unit_key TEXT NOT NULL CHECK (unit_key <> ''),
        visible_since INTEGER,
        PRIMARY KEY (account_id, unit_key)
      ) STRICT`,
      "UPDATE meta SET value = '13' WHERE key = 'schema_version'",
    ],
  },
  {
    // B3 adds the hosted-judge credential slot without weakening the immutable owner/generation primary key.
    version: 14,
    name: 'event-secret-judge-slot-v1',
    statements: [
      'DROP INDEX event_secret_generations_current',
      `CREATE TABLE event_secret_generations_v14 (
        owner_kind TEXT NOT NULL CHECK (owner_kind IN ('target', 'subscriber', 'judge')),
        owner_id TEXT NOT NULL,
        owner_version INTEGER NOT NULL CHECK (owner_version > 0),
        purpose TEXT NOT NULL CHECK (purpose IN ('secret-url', 'webhook-signing', 'sse-bearer', 'judge-key')),
        generation INTEGER NOT NULL CHECK (generation > 0),
        owner_digest TEXT NOT NULL,
        secret_digest TEXT NOT NULL,
        encrypted_ref BLOB NOT NULL,
        lifecycle TEXT NOT NULL CHECK (lifecycle IN ('current', 'overlap', 'retired')),
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (owner_kind, owner_id, owner_version, purpose, generation),
        CHECK (
          (owner_kind = 'target' AND purpose IN ('secret-url', 'webhook-signing'))
          OR (owner_kind = 'subscriber' AND purpose = 'sse-bearer')
          OR (owner_kind = 'judge' AND purpose = 'judge-key')
        )
      ) STRICT`,
      `INSERT INTO event_secret_generations_v14
       SELECT owner_kind, owner_id, owner_version, purpose, generation, owner_digest, secret_digest,
              encrypted_ref, lifecycle, expires_at, created_at
         FROM event_secret_generations`,
      'DROP TABLE event_secret_generations',
      'ALTER TABLE event_secret_generations_v14 RENAME TO event_secret_generations',
      `CREATE UNIQUE INDEX event_secret_generations_current
       ON event_secret_generations(owner_kind, owner_id, owner_version, purpose)
       WHERE lifecycle = 'current'`,
      "UPDATE meta SET value = '14' WHERE key = 'schema_version'",
    ],
  },
  {
    // D7 charges a target test before its synthetic transport, once per target across every immutable version.
    version: 15,
    name: 'target-test-charges-v1',
    statements: [
      `CREATE TABLE target_test_charges (
        id INTEGER PRIMARY KEY,
        target_id TEXT NOT NULL CHECK (target_id <> ''),
        charged_at INTEGER NOT NULL
      ) STRICT`,
      `CREATE INDEX target_test_charges_target_window
       ON target_test_charges(target_id, charged_at)`,
      "UPDATE meta SET value = '15' WHERE key = 'schema_version'",
    ],
  },
  {
    // Every issued B3 disclosure challenge has one durable origin row. A view row has its short deadline; a terminal
    // row has none. The row starts as `issuing` before core receives the new challenge, so an interruption (or a lost
    // row) can never be mistaken for an unrestricted terminal challenge.
    version: 16,
    name: 'activation-view-challenges-v1',
    statements: [
      `CREATE TABLE activation_view_challenges (
        approval_id TEXT PRIMARY KEY,
        state TEXT NOT NULL CHECK (state IN ('issuing', 'active', 'expired')),
        origin TEXT NOT NULL CHECK (origin IN ('view', 'terminal')),
        challenge_hash TEXT,
        expires_at INTEGER,
        updated_at INTEGER NOT NULL,
        CHECK (
          (state = 'issuing' AND challenge_hash IS NULL AND expires_at IS NULL)
          OR (state = 'active' AND challenge_hash IS NOT NULL AND origin = 'terminal' AND expires_at IS NULL)
          OR (state = 'active' AND challenge_hash IS NOT NULL AND origin = 'view' AND expires_at IS NOT NULL)
          OR (state = 'expired' AND challenge_hash IS NOT NULL AND origin = 'view' AND expires_at IS NOT NULL)
        )
      ) STRICT`,
      "UPDATE meta SET value = '16' WHERE key = 'schema_version'",
    ],
  },
  {
    // Phase E owns the next integrated number after B3's 14–16. Earlier migrations are recorded history and remain
    // untouched.
    version: 17,
    name: 'event-judge-hold-durability-v1',
    statements: [...PHASE_E_DURABLE_SCHEMA_STATEMENTS, "UPDATE meta SET value = '17' WHERE key = 'schema_version'"],
  },
  {
    // Source projections and ingest records are purgeable. The durable, content-free ledger must outlive either so
    // settled rolling-window audit rows can coexist with the atomic terminal projection purge (E-4/E-5).
    version: 18,
    name: 'event-judge-ledger-projection-detachment-v1',
    statements: [
      `CREATE TABLE judge_budget_reservations_v18 (
        id TEXT PRIMARY KEY,
        work_id TEXT NOT NULL UNIQUE,
        work_scope TEXT NOT NULL CHECK (work_scope IN ('source-owned', 'synthetic-test')),
        source TEXT,
        account_id TEXT,
        event_id TEXT,
        rule_id TEXT,
        rule_version INTEGER CHECK (rule_version > 0),
        judge_id TEXT NOT NULL,
        judge_version INTEGER NOT NULL CHECK (judge_version > 0),
        judge_kind TEXT NOT NULL CHECK (judge_kind IN (${JUDGE_KIND_SQL_VALUES})),
        test_work_id TEXT,
        budget_version INTEGER NOT NULL REFERENCES judge_budget_versions(version),
        provider TEXT,
        global_ledger_key TEXT NOT NULL CHECK (global_ledger_key = 'installation'),
        state TEXT NOT NULL CHECK (state IN ('reserved', 'in-flight', 'settled', 'released')),
        estimated_input_tokens INTEGER NOT NULL CHECK (estimated_input_tokens >= 0),
        actual_input_tokens INTEGER CHECK (actual_input_tokens >= 0),
        concurrency_owned INTEGER NOT NULL CHECK (concurrency_owned IN (0, 1)),
        reserved_at INTEGER NOT NULL,
        in_flight_at INTEGER,
        settled_at INTEGER,
        released_at INTEGER,
        switch_generation INTEGER NOT NULL CHECK (switch_generation >= 0),
        FOREIGN KEY (rule_id, rule_version) REFERENCES rule_versions(rule_id, version),
        FOREIGN KEY (judge_id, judge_version) REFERENCES judge_versions(judge_id, version),
        CHECK (
          (work_scope = 'source-owned'
            AND source IS NOT NULL
            AND source IN ('gmail', 'slack', 'resend', 'whatsapp')
            AND account_id IS NOT NULL
            AND event_id IS NOT NULL
            AND rule_id IS NOT NULL
            AND rule_version IS NOT NULL
            AND test_work_id IS NULL
            AND provider IS NOT NULL)
          OR
          (work_scope = 'synthetic-test'
            AND source IS NULL
            AND account_id IS NULL
            AND event_id IS NULL
            AND rule_id IS NULL
            AND rule_version IS NULL
            AND test_work_id IS NOT NULL
            AND provider IS NULL)
        )
      ) STRICT`,
      `INSERT INTO judge_budget_reservations_v18
       (id, work_id, work_scope, source, account_id, event_id, rule_id, rule_version, judge_id, judge_version,
        judge_kind, test_work_id, budget_version, provider, global_ledger_key, state, estimated_input_tokens,
        actual_input_tokens, concurrency_owned, reserved_at, in_flight_at, settled_at, released_at, switch_generation)
       SELECT id, work_id, work_scope, source, account_id, event_id, rule_id, rule_version, judge_id, judge_version,
              judge_kind, test_work_id, budget_version, provider, global_ledger_key, state, estimated_input_tokens,
              actual_input_tokens, concurrency_owned, reserved_at, in_flight_at, settled_at, released_at, switch_generation
       FROM judge_budget_reservations`,
      'DROP TABLE judge_budget_reservations',
      'ALTER TABLE judge_budget_reservations_v18 RENAME TO judge_budget_reservations',
      `CREATE UNIQUE INDEX judge_budget_reservations_synthetic_work_identity
        ON judge_budget_reservations(test_work_id)
        WHERE work_scope = 'synthetic-test'`,
      `CREATE INDEX judge_budget_reservations_rule_rolling
        ON judge_budget_reservations(rule_id, reserved_at)
        WHERE work_scope = 'source-owned'`,
      `CREATE INDEX judge_budget_reservations_provider_rolling
        ON judge_budget_reservations(provider, reserved_at)
        WHERE provider IS NOT NULL`,
      `CREATE INDEX judge_budget_reservations_global_rolling
        ON judge_budget_reservations(global_ledger_key, reserved_at)`,
      `CREATE UNIQUE INDEX judge_budget_reservations_source_scope
        ON judge_budget_reservations(source, account_id, event_id, rule_id, rule_version)
        WHERE work_scope = 'source-owned'`,
      `CREATE INDEX judge_budget_reservations_synthetic_scope
        ON judge_budget_reservations(test_work_id, judge_id, judge_version)
        WHERE work_scope = 'synthetic-test'`,
      `CREATE INDEX judge_budget_reservations_kind_scope
        ON judge_budget_reservations(judge_kind, work_scope, state)`,
      "UPDATE meta SET value = '18' WHERE key = 'schema_version'",
    ],
  },
  {
    // A disable must beat a prepare that yielded before it could persist an activation intent. The per-kind fence is
    // content-free and advances even when the kind pointer is already absent.
    version: 19,
    name: 'event-judge-kind-disable-generations-v1',
    statements: [
      `CREATE TABLE judge_kind_disable_generations (
        kind TEXT PRIMARY KEY CHECK (kind IN (${JUDGE_KIND_SQL_VALUES})),
        generation INTEGER NOT NULL CHECK (generation >= 0),
        disabled_at INTEGER NOT NULL
      ) STRICT`,
      "UPDATE meta SET value = '19' WHERE key = 'schema_version'",
    ],
  },
  {
    // A synthetic test is charged globally, but it is never authority-free: persist the exact active rule (or the
    // pending-approval activation) so every post-await transport fence can prove it is still authorised.
    version: 20,
    name: 'event-judge-test-authority-binding-v1',
    statements: [
      'ALTER TABLE judge_budget_reservations ADD COLUMN test_authority_rule_id TEXT',
      'ALTER TABLE judge_budget_reservations ADD COLUMN test_authority_rule_version INTEGER CHECK (test_authority_rule_version > 0)',
      'ALTER TABLE judge_budget_reservations ADD COLUMN test_authority_activation_id TEXT',
      'ALTER TABLE judge_budget_reservations ADD COLUMN test_authority_approval_id TEXT',
      "ALTER TABLE judge_budget_reservations ADD COLUMN test_authority_challenge_hash TEXT CHECK (test_authority_challenge_hash IS NULL OR (length(test_authority_challenge_hash) = 64 AND test_authority_challenge_hash NOT GLOB '*[^0-9a-f]*'))",
      "ALTER TABLE judge_budget_reservations ADD COLUMN test_authority_challenge_origin TEXT CHECK (test_authority_challenge_origin IN ('terminal', 'view'))",
      'ALTER TABLE judge_budget_reservations ADD COLUMN test_authority_challenge_expires_at INTEGER',
      `CREATE INDEX judge_budget_reservations_synthetic_authority
        ON judge_budget_reservations(test_authority_rule_id, test_authority_rule_version, test_authority_activation_id,
          test_authority_approval_id, test_authority_challenge_hash)
        WHERE work_scope = 'synthetic-test'`,
      "UPDATE meta SET value = '20' WHERE key = 'schema_version'",
    ],
  },
  {
    // Account ids are provider-owned identifiers. A revocation therefore fences the exact discriminated source and
    // account pair; migrated source-less rows remain a conservative wildcard for every source.
    version: 21,
    name: 'event-account-revocation-source-scope-v1',
    statements: [
      `CREATE TABLE account_revocations_v21 (
        source TEXT CHECK (source IS NULL OR source IN ('gmail', 'slack', 'resend', 'whatsapp')),
        account_id TEXT NOT NULL,
        revoked_at INTEGER NOT NULL,
        UNIQUE (source, account_id)
      ) STRICT`,
      `INSERT INTO account_revocations_v21 (source, account_id, revoked_at)
       SELECT NULL, account_id, revoked_at FROM account_revocations`,
      'DROP TABLE account_revocations',
      'ALTER TABLE account_revocations_v21 RENAME TO account_revocations',
      'CREATE INDEX account_revocations_account_source ON account_revocations(account_id, source)',
      "UPDATE meta SET value = '21' WHERE key = 'schema_version'",
    ],
  },
  {
    // Reservation rows are physical attempts. Terminal attempts remain immutable history; one partial unique index
    // fences only the live attempt for a logical work id, so a pre-I/O retry inserts a new row without resetting its
    // predecessor or its rolling-ledger identity.
    version: 22,
    name: 'event-judge-budget-attempts-v1',
    statements: [
      judgeBudgetAttemptsTable('judge_budget_reservations_v22', JUDGE_KIND_SQL_VALUES),
      `INSERT INTO judge_budget_reservations_v22
       (id, work_id, work_scope, source, account_id, event_id, rule_id, rule_version, judge_id, judge_version,
        judge_kind, test_work_id, budget_version, provider, global_ledger_key, state, estimated_input_tokens,
        actual_input_tokens, concurrency_owned, reserved_at, in_flight_at, settled_at, released_at, switch_generation,
        test_authority_rule_id, test_authority_rule_version, test_authority_activation_id, test_authority_approval_id,
        test_authority_challenge_hash, test_authority_challenge_origin, test_authority_challenge_expires_at)
       SELECT id, work_id, work_scope, source, account_id, event_id, rule_id, rule_version, judge_id, judge_version,
              judge_kind, test_work_id, budget_version, provider, global_ledger_key, state, estimated_input_tokens,
              actual_input_tokens, concurrency_owned, reserved_at, in_flight_at, settled_at, released_at,
              switch_generation, test_authority_rule_id, test_authority_rule_version, test_authority_activation_id,
              test_authority_approval_id, test_authority_challenge_hash, test_authority_challenge_origin,
              test_authority_challenge_expires_at
       FROM judge_budget_reservations`,
      'DROP TABLE judge_budget_reservations',
      'ALTER TABLE judge_budget_reservations_v22 RENAME TO judge_budget_reservations',
      ...JUDGE_BUDGET_ATTEMPTS_OBJECTS,
      "UPDATE meta SET value = '22' WHERE key = 'schema_version'",
    ],
  },
  {
    // E2 keeps model lifecycle state separate from the sole kind-enablement pointer.  It records no tree location
    // or model material: the pointer remains the authority and this table is only content-free progress state.
    version: 23,
    name: 'event-laya-model-state-v1',
    statements: [
      `CREATE TABLE laya_models (
        manifest_id TEXT PRIMARY KEY CHECK (manifest_id <> ''),
        state TEXT NOT NULL CHECK (state IN ('installing', 'downloading', 'ready', 'failed', 'removed')),
        bytes_verified INTEGER NOT NULL CHECK (bytes_verified >= 0),
        verified_at INTEGER,
        failure_code TEXT,
        updated_at INTEGER NOT NULL CHECK (updated_at >= 0)
      ) STRICT`,
      "UPDATE meta SET value = '23' WHERE key = 'schema_version'",
    ],
  },
  {
    // The action queue (0.30.0): a delivery may target a local queue, and each match appends one encrypted item. The
    // deliveries kind check is a closed set, so the table is rebuilt with its exact columns, in order, to admit it.
    version: 24,
    name: 'event-action-queue-v1',
    rebuildsParentTable: true,
    statements: [
      `CREATE TABLE deliveries_v24 (
        id TEXT PRIMARY KEY,
        decision_id TEXT NOT NULL REFERENCES decisions(id),
        account_id TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        rule_version INTEGER NOT NULL,
        target_key TEXT NOT NULL,
        target_id TEXT NOT NULL,
        target_version INTEGER NOT NULL,
        encrypted_record BLOB,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        cap_charged_at INTEGER,
        next_at INTEGER,
        expires_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'retryable', 'disclosing', 'delivered', 'dead-lettered', 'retention-expired', 'cancelled', 'content-unreadable', 'in-flight-at-disable', 'in-flight-at-account-removal')),
        switch_generation INTEGER NOT NULL,
        lease_until INTEGER,
        last_error_code TEXT,
        last_status INTEGER,
        target_kind TEXT NOT NULL DEFAULT 'dry-run' CHECK (target_kind IN ('dry-run', 'webhook', 'sse', 'queue')),
        target_representation TEXT NOT NULL DEFAULT 'plain' CHECK (target_representation IN ('plain', 'enveloped')),
        subscriber_id TEXT,
        subscriber_version INTEGER,
        attempt_id TEXT,
        lease_token TEXT,
        ordering_sequence INTEGER NOT NULL DEFAULT 0 CHECK (ordering_sequence >= 0),
        dead_lettered_at INTEGER,
        dead_letter_expires_at INTEGER,
        whatsapp_visibility_version INTEGER,
        whatsapp_message_id TEXT,
        UNIQUE (decision_id, target_key),
        -- Only work that may still disclose holds its payload; a terminal delivery's record is purged (D12, D8).
        CHECK (encrypted_record IS NOT NULL OR state NOT IN ('queued', 'retryable', 'disclosing'))
      ) STRICT`,
      `INSERT INTO deliveries_v24
       (id, decision_id, account_id, rule_id, rule_version, target_key, target_id, target_version, encrypted_record,
        attempts, cap_charged_at, next_at, expires_at, state, switch_generation, lease_until, last_error_code,
        last_status, target_kind, target_representation, subscriber_id, subscriber_version, attempt_id, lease_token,
        ordering_sequence, dead_lettered_at, dead_letter_expires_at, whatsapp_visibility_version, whatsapp_message_id)
       SELECT id, decision_id, account_id, rule_id, rule_version, target_key, target_id, target_version,
              encrypted_record, attempts, cap_charged_at, next_at, expires_at, state, switch_generation, lease_until,
              last_error_code, last_status, target_kind, target_representation, subscriber_id, subscriber_version,
              attempt_id, lease_token, ordering_sequence, dead_lettered_at, dead_letter_expires_at,
              whatsapp_visibility_version, whatsapp_message_id
         FROM deliveries ORDER BY rowid`,
      'DROP TABLE deliveries',
      'ALTER TABLE deliveries_v24 RENAME TO deliveries',
      `CREATE INDEX deliveries_stable_order
       ON deliveries(rule_id, account_id, target_id, ordering_sequence, state, lease_until)`,
      // One item per queue delivery. Its content (`encrypted_record`) goes at `expires_at`, whatever its state; the
      // content-free row (rule, state, times) stays one retention more, for the counts, then goes too (Q2, §4.3).
      `CREATE TABLE queue_items (
        id TEXT PRIMARY KEY CHECK (
          length(id) = 29 AND substr(id, 1, 3) = 'qi_' AND substr(id, 4) NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'
        ),
        delivery_id TEXT NOT NULL UNIQUE REFERENCES deliveries(id),
        decision_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        rule_version INTEGER NOT NULL CHECK (rule_version > 0),
        target_id TEXT NOT NULL,
        target_version INTEGER NOT NULL CHECK (target_version > 0),
        account_id TEXT NOT NULL,
        channel TEXT NOT NULL CHECK (channel IN ('gmail', 'slack', 'resend', 'whatsapp')),
        whatsapp_message_id TEXT,
        state TEXT NOT NULL CHECK (state IN ('open', 'done', 'dismissed')),
        state_at INTEGER NOT NULL,
        arrived_at INTEGER NOT NULL,
        appended_at INTEGER NOT NULL,
        retention_ms INTEGER NOT NULL CHECK (retention_ms >= 86400000 AND retention_ms <= 2592000000),
        expires_at INTEGER NOT NULL,
        row_expires_at INTEGER NOT NULL,
        released INTEGER NOT NULL DEFAULT 0 CHECK (released IN (0, 1)),
        encrypted_record BLOB,
        CHECK (expires_at > appended_at AND expires_at - appended_at <= retention_ms),
        CHECK (row_expires_at >= expires_at AND row_expires_at - expires_at <= retention_ms),
        CHECK ((channel = 'whatsapp') = (whatsapp_message_id IS NOT NULL))
      ) STRICT`,
      'CREATE INDEX queue_items_rule_version ON queue_items(rule_id, rule_version)',
      'CREATE INDEX queue_items_state_arrived ON queue_items(state, arrived_at, id)',
      'CREATE INDEX queue_items_account_whatsapp_message ON queue_items(account_id, whatsapp_message_id)',
      'CREATE INDEX queue_items_expiry ON queue_items(expires_at) WHERE encrypted_record IS NOT NULL',
      'CREATE INDEX queue_items_row_expiry ON queue_items(row_expires_at)',
      "UPDATE meta SET value = '24' WHERE key = 'schema_version'",
    ],
  },
  {
    // Routing's lanes (routing design 2026-10-25, §6 B1, B3, B5). A binding is keyed by the lane's name and holds the
    // window the person bound to it, and since when; a window is bound to one lane at most (the two UNIQUE ids). The
    // windows the event service's MCP server has reported are kept so the person can bind one by either of its ids.
    // A binding ends when no active rule's queue target carries its lane any more — the triggers run on every rule
    // pointer change, whichever path makes it — and with disable-all, which revokes everything.
    version: 25,
    name: 'routing-lane-bindings-v1',
    statements: [
      `CREATE TABLE lane_bindings (
        lane TEXT PRIMARY KEY CHECK (length(lane) BETWEEN 1 AND 40 AND lane NOT GLOB '*[^a-z0-9-]*'),
        binding_id TEXT NOT NULL UNIQUE,
        session_id TEXT UNIQUE CHECK (session_id IS NULL OR length(session_id) = 36),
        activity_key TEXT UNIQUE CHECK (
          activity_key IS NULL OR (length(activity_key) = 16 AND activity_key NOT GLOB '*[^0-9a-f]*')
        ),
        folder TEXT,
        client_name TEXT,
        client_version TEXT,
        since INTEGER NOT NULL,
        CHECK (session_id IS NOT NULL OR activity_key IS NOT NULL),
        CHECK (client_name IS NOT NULL OR client_version IS NULL)
      ) STRICT`,
      `CREATE TABLE lane_windows (
        activity_key TEXT PRIMARY KEY CHECK (length(activity_key) = 16 AND activity_key NOT GLOB '*[^0-9a-f]*'),
        session_id TEXT CHECK (session_id IS NULL OR length(session_id) = 36),
        grouped INTEGER NOT NULL CHECK (grouped IN (0, 1)),
        folder TEXT,
        client_name TEXT,
        client_version TEXT,
        last_seen_at INTEGER NOT NULL,
        CHECK (client_name IS NOT NULL OR client_version IS NULL)
      ) STRICT`,
      'CREATE INDEX lane_windows_session ON lane_windows(session_id, last_seen_at) WHERE session_id IS NOT NULL',
      'CREATE INDEX lane_windows_seen ON lane_windows(last_seen_at)',
      ...(['UPDATE', 'DELETE'] as const).map(
        (change) => `CREATE TRIGGER lane_bindings_follow_rule_pointer_${change.toLowerCase()}
        AFTER ${change} ON active_versions WHEN OLD.kind = 'rule'
        BEGIN
          DELETE FROM lane_bindings WHERE lane NOT IN (
            SELECT json_extract(target.value, '$.lane.name')
              FROM active_versions AS pointer
              JOIN rule_versions AS stored ON stored.rule_id = pointer.object_id AND stored.version = pointer.version
              JOIN json_each(stored.document, '$.targets') AS target
             WHERE pointer.kind = 'rule'
               AND json_extract(target.value, '$.kind') = 'queue'
               AND json_extract(target.value, '$.lane.name') IS NOT NULL
          );
        END`,
      ),
      `CREATE TRIGGER lane_bindings_end_with_disable_all
        AFTER UPDATE OF enabled ON event_settings WHEN OLD.enabled = 1 AND NEW.enabled = 0
        BEGIN
          DELETE FROM lane_bindings;
        END`,
      "UPDATE meta SET value = '25' WHERE key = 'schema_version'",
    ],
  },
  {
    // AI provider keys (owner decision 2026-10-26): one key slot for each provider the person has an account with —
    // TypeSafe and OpenRouter — beside the hosted judge's own. The slot's owner is the provider; its material stays in
    // the selected backend and its opaque reference is sealed like every other generation's.
    version: 26,
    name: 'event-secret-provider-slot-v1',
    statements: [
      'DROP INDEX event_secret_generations_current',
      `CREATE TABLE event_secret_generations_v26 (
        owner_kind TEXT NOT NULL CHECK (owner_kind IN ('target', 'subscriber', 'judge', 'provider')),
        owner_id TEXT NOT NULL,
        owner_version INTEGER NOT NULL CHECK (owner_version > 0),
        purpose TEXT NOT NULL CHECK (
          purpose IN ('secret-url', 'webhook-signing', 'sse-bearer', 'judge-key', 'provider-key')
        ),
        generation INTEGER NOT NULL CHECK (generation > 0),
        owner_digest TEXT NOT NULL,
        secret_digest TEXT NOT NULL,
        encrypted_ref BLOB NOT NULL,
        lifecycle TEXT NOT NULL CHECK (lifecycle IN ('current', 'overlap', 'retired')),
        expires_at INTEGER,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (owner_kind, owner_id, owner_version, purpose, generation),
        CHECK (
          (owner_kind = 'target' AND purpose IN ('secret-url', 'webhook-signing'))
          OR (owner_kind = 'subscriber' AND purpose = 'sse-bearer')
          OR (owner_kind = 'judge' AND purpose = 'judge-key')
          OR (owner_kind = 'provider' AND purpose = 'provider-key' AND owner_id IN (${PROVIDER_KEY_SQL_VALUES}))
        )
      ) STRICT`,
      `INSERT INTO event_secret_generations_v26
       SELECT owner_kind, owner_id, owner_version, purpose, generation, owner_digest, secret_digest,
              encrypted_ref, lifecycle, expires_at, created_at
         FROM event_secret_generations`,
      'DROP TABLE event_secret_generations',
      'ALTER TABLE event_secret_generations_v26 RENAME TO event_secret_generations',
      `CREATE UNIQUE INDEX event_secret_generations_current
       ON event_secret_generations(owner_kind, owner_id, owner_version, purpose)
       WHERE lifecycle = 'current'`,
      "UPDATE meta SET value = '26' WHERE key = 'schema_version'",
    ],
  },
  {
    // A queue item's history (0.32.0 spec §3.6): a window woken for it, a window reading it, and Done, Dismiss and
    // Reopen, each with who did it — an agent window by its activity session key, or the person (no key). Ids and times
    // only. It goes with its item: the trigger runs on every delete of an item row, whichever path purges it (expiry,
    // revocation, account removal, queue clear). Never read over MCP, and never written to core's activity log. Two
    // indexes serve `messages list`, which joins observed events to their queue items.
    version: 27,
    name: 'event-queue-item-history-v1',
    statements: [
      `CREATE TABLE queue_item_history (
        item_id TEXT NOT NULL CHECK (
          length(item_id) = 29 AND substr(item_id, 1, 3) = 'qi_' AND substr(item_id, 4) NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'
        ),
        at INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('woken', 'read', 'done', 'dismissed', 'reopened')),
        actor TEXT NOT NULL CHECK (actor IN ('person', 'window')),
        window_key TEXT CHECK (
          window_key IS NULL OR (length(window_key) = 16 AND window_key NOT GLOB '*[^0-9a-f]*')
        ),
        CHECK ((actor = 'window') = (window_key IS NOT NULL)),
        CHECK (actor = 'window' OR kind NOT IN ('woken', 'read'))
      ) STRICT`,
      'CREATE INDEX queue_item_history_item ON queue_item_history(item_id, at)',
      `CREATE TRIGGER queue_item_history_goes_with_its_item
        AFTER DELETE ON queue_items
        BEGIN
          DELETE FROM queue_item_history WHERE item_id = OLD.id;
        END`,
      // `messages list` reads observed events newest first, and joins each to its queue item by event id.
      'CREATE INDEX ingest_observed ON ingest(observed_at, event_id)',
      'CREATE INDEX queue_items_event ON queue_items(event_id)',
      "UPDATE meta SET value = '27' WHERE key = 'schema_version'",
    ],
  },
  {
    // 0.32.0 (owner feedback §3.5): a delivery starts with next_at = 0, "due now", and the dry-run, queue and SSE
    // dispatchers used to leave it there when they delivered, which the app showed as a next try in 1970. They clear
    // it now; this clears it on the rows they left. Only a row that may still be tried keeps a time (the scheduler
    // reads NULL as due, so a disclosing row recovered to a try loses nothing).
    version: 28,
    name: 'event-delivery-next-at-terminal-v1',
    statements: [
      "UPDATE deliveries SET next_at = NULL WHERE next_at IS NOT NULL AND state NOT IN ('queued', 'retryable')",
      "UPDATE meta SET value = '28' WHERE key = 'schema_version'",
    ],
  },
  {
    // 0.33.0 (design §3.3): Analyse's model runs on the provider the person picks among those with keys — OpenRouter,
    // or Anthropic's own Messages API — so Anthropic gains a key slot beside TypeSafe's and OpenRouter's. The table is
    // rebuilt as v26 built it, with the wider CHECK; every row is copied as it is.
    version: 29,
    name: 'event-secret-provider-slot-anthropic-v1',
    statements: providerSlotTableStatements(29, PROVIDER_KEY_SQL_VALUES_V29),
  },
  {
    // A Linear key (0.33.0 design §3.4): the person's Linear API key is kept beside the AI provider keys, in a slot whose
    // owner is Linear itself, so a rule's Linear target can add issues with it. The table is rebuilt as v26 built it,
    // with the wider CHECK; every row is copied as it is.
    version: 30,
    name: 'event-secret-linear-slot-v1',
    statements: providerSlotTableStatements(30, PROVIDER_KEY_SQL_VALUES_V30),
  },
  {
    // The Linear target (0.33.0 design §3.4): a delivery may add a Linear issue, and records which issue it added — its
    // id, its identifier (CUE-123) and its address without the title's words — and nothing of what it says. The kind
    // check is a closed set, so the table is rebuilt with its exact columns, in order, as migration 24 rebuilt it.
    version: 31,
    name: 'event-linear-target-v1',
    rebuildsParentTable: true,
    statements: [
      `CREATE TABLE deliveries_v31 (
        id TEXT PRIMARY KEY,
        decision_id TEXT NOT NULL REFERENCES decisions(id),
        account_id TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        rule_version INTEGER NOT NULL,
        target_key TEXT NOT NULL,
        target_id TEXT NOT NULL,
        target_version INTEGER NOT NULL,
        encrypted_record BLOB,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        cap_charged_at INTEGER,
        next_at INTEGER,
        expires_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'retryable', 'disclosing', 'delivered', 'dead-lettered', 'retention-expired', 'cancelled', 'content-unreadable', 'in-flight-at-disable', 'in-flight-at-account-removal')),
        switch_generation INTEGER NOT NULL,
        lease_until INTEGER,
        last_error_code TEXT,
        last_status INTEGER,
        target_kind TEXT NOT NULL DEFAULT 'dry-run' CHECK (target_kind IN ('dry-run', 'webhook', 'sse', 'queue', 'linear')),
        target_representation TEXT NOT NULL DEFAULT 'plain' CHECK (target_representation IN ('plain', 'enveloped')),
        subscriber_id TEXT,
        subscriber_version INTEGER,
        attempt_id TEXT,
        lease_token TEXT,
        ordering_sequence INTEGER NOT NULL DEFAULT 0 CHECK (ordering_sequence >= 0),
        dead_lettered_at INTEGER,
        dead_letter_expires_at INTEGER,
        whatsapp_visibility_version INTEGER,
        whatsapp_message_id TEXT,
        linear_issue_id TEXT CHECK (
          linear_issue_id IS NULL OR (length(linear_issue_id) = 36 AND linear_issue_id NOT GLOB '*[^0-9a-f-]*')
        ),
        linear_identifier TEXT CHECK (
          linear_identifier IS NULL OR (length(linear_identifier) BETWEEN 3 AND 48
            AND linear_identifier GLOB '*-[0-9]*' AND linear_identifier NOT GLOB '*[^A-Za-z0-9_-]*')
        ),
        linear_url TEXT CHECK (linear_url IS NULL OR (length(linear_url) <= 200 AND linear_url GLOB 'https://linear.app/*')),
        UNIQUE (decision_id, target_key),
        -- Only work that may still disclose holds its payload; a terminal delivery's record is purged (D12, D8).
        CHECK (encrypted_record IS NOT NULL OR state NOT IN ('queued', 'retryable', 'disclosing')),
        -- An issue is recorded on a Linear delivery only, all three at once.
        CHECK ((linear_issue_id IS NULL) = (linear_identifier IS NULL) AND (linear_issue_id IS NULL) = (linear_url IS NULL)),
        CHECK (linear_issue_id IS NULL OR target_kind = 'linear')
      ) STRICT`,
      `INSERT INTO deliveries_v31
       (id, decision_id, account_id, rule_id, rule_version, target_key, target_id, target_version, encrypted_record,
        attempts, cap_charged_at, next_at, expires_at, state, switch_generation, lease_until, last_error_code,
        last_status, target_kind, target_representation, subscriber_id, subscriber_version, attempt_id, lease_token,
        ordering_sequence, dead_lettered_at, dead_letter_expires_at, whatsapp_visibility_version, whatsapp_message_id)
       SELECT id, decision_id, account_id, rule_id, rule_version, target_key, target_id, target_version,
              encrypted_record, attempts, cap_charged_at, next_at, expires_at, state, switch_generation, lease_until,
              last_error_code, last_status, target_kind, target_representation, subscriber_id, subscriber_version,
              attempt_id, lease_token, ordering_sequence, dead_lettered_at, dead_letter_expires_at,
              whatsapp_visibility_version, whatsapp_message_id
         FROM deliveries ORDER BY rowid`,
      'DROP TABLE deliveries',
      'ALTER TABLE deliveries_v31 RENAME TO deliveries',
      `CREATE INDEX deliveries_stable_order
       ON deliveries(rule_id, account_id, target_id, ordering_sequence, state, lease_until)`,
      "UPDATE meta SET value = '31' WHERE key = 'schema_version'",
    ],
  },
  {
    // Agent sessions through claude-stream (0.33.0 design §3.5): a delivery may target a session the relay runs. The
    // deliveries kind check is a closed set, so the table is rebuilt from migration 31's — Linear's columns
    // included — with its exact columns, in order, to admit it, as migration 24 did for the queue. Three tables follow, all content-free:
    // - session_queue: a delivery that met a busy session waits here, oldest first per relay session, until the
    //   relay's event stream says that session's run ended; the delivery keeps its own encrypted record and retention,
    //   and its row goes with it — the triggers run whenever the delivery stops being one that may still be tried;
    // - session_deliveries: the relay session a delivery chose, and the run it made, so a retry reuses both;
    // - agent_session_settings: where the person's relay is, and the folders a file part may be read from.
    // A session target found by a lane carries that lane (B5), so a lane's binding follows those targets too.
    version: 32,
    name: 'agent-session-target-v1',
    rebuildsParentTable: true,
    statements: [
      `CREATE TABLE deliveries_v32 (
        id TEXT PRIMARY KEY,
        decision_id TEXT NOT NULL REFERENCES decisions(id),
        account_id TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        rule_version INTEGER NOT NULL,
        target_key TEXT NOT NULL,
        target_id TEXT NOT NULL,
        target_version INTEGER NOT NULL,
        encrypted_record BLOB,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        cap_charged_at INTEGER,
        next_at INTEGER,
        expires_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'retryable', 'disclosing', 'delivered', 'dead-lettered', 'retention-expired', 'cancelled', 'content-unreadable', 'in-flight-at-disable', 'in-flight-at-account-removal')),
        switch_generation INTEGER NOT NULL,
        lease_until INTEGER,
        last_error_code TEXT,
        last_status INTEGER,
        target_kind TEXT NOT NULL DEFAULT 'dry-run' CHECK (target_kind IN ('dry-run', 'webhook', 'sse', 'queue', 'linear', 'session')),
        target_representation TEXT NOT NULL DEFAULT 'plain' CHECK (target_representation IN ('plain', 'enveloped')),
        subscriber_id TEXT,
        subscriber_version INTEGER,
        attempt_id TEXT,
        lease_token TEXT,
        ordering_sequence INTEGER NOT NULL DEFAULT 0 CHECK (ordering_sequence >= 0),
        dead_lettered_at INTEGER,
        dead_letter_expires_at INTEGER,
        whatsapp_visibility_version INTEGER,
        whatsapp_message_id TEXT,
        linear_issue_id TEXT CHECK (
          linear_issue_id IS NULL OR (length(linear_issue_id) = 36 AND linear_issue_id NOT GLOB '*[^0-9a-f-]*')
        ),
        linear_identifier TEXT CHECK (
          linear_identifier IS NULL OR (length(linear_identifier) BETWEEN 3 AND 48
            AND linear_identifier GLOB '*-[0-9]*' AND linear_identifier NOT GLOB '*[^A-Za-z0-9_-]*')
        ),
        linear_url TEXT CHECK (linear_url IS NULL OR (length(linear_url) <= 200 AND linear_url GLOB 'https://linear.app/*')),
        UNIQUE (decision_id, target_key),
        -- Only work that may still disclose holds its payload; a terminal delivery's record is purged (D12, D8).
        CHECK (encrypted_record IS NOT NULL OR state NOT IN ('queued', 'retryable', 'disclosing')),
        -- An issue is recorded on a Linear delivery only, all three at once.
        CHECK ((linear_issue_id IS NULL) = (linear_identifier IS NULL) AND (linear_issue_id IS NULL) = (linear_url IS NULL)),
        CHECK (linear_issue_id IS NULL OR target_kind = 'linear')
      ) STRICT`,
      `INSERT INTO deliveries_v32
       (id, decision_id, account_id, rule_id, rule_version, target_key, target_id, target_version, encrypted_record,
        attempts, cap_charged_at, next_at, expires_at, state, switch_generation, lease_until, last_error_code,
        last_status, target_kind, target_representation, subscriber_id, subscriber_version, attempt_id, lease_token,
        ordering_sequence, dead_lettered_at, dead_letter_expires_at, whatsapp_visibility_version, whatsapp_message_id,
        linear_issue_id, linear_identifier, linear_url)
       SELECT id, decision_id, account_id, rule_id, rule_version, target_key, target_id, target_version,
              encrypted_record, attempts, cap_charged_at, next_at, expires_at, state, switch_generation, lease_until,
              last_error_code, last_status, target_kind, target_representation, subscriber_id, subscriber_version,
              attempt_id, lease_token, ordering_sequence, dead_lettered_at, dead_letter_expires_at,
              whatsapp_visibility_version, whatsapp_message_id, linear_issue_id, linear_identifier, linear_url
         FROM deliveries ORDER BY rowid`,
      'DROP TABLE deliveries',
      'ALTER TABLE deliveries_v32 RENAME TO deliveries',
      `CREATE INDEX deliveries_stable_order
       ON deliveries(rule_id, account_id, target_id, ordering_sequence, state, lease_until)`,
      `CREATE TABLE session_queue (
        delivery_id TEXT PRIMARY KEY,
        relay_session_id TEXT NOT NULL CHECK (length(relay_session_id) = 41 AND substr(relay_session_id, 1, 5) = 'sess_'),
        rule_id TEXT NOT NULL,
        rule_version INTEGER NOT NULL CHECK (rule_version > 0),
        target_id TEXT NOT NULL,
        target_version INTEGER NOT NULL CHECK (target_version > 0),
        queued_at INTEGER NOT NULL,
        released_at INTEGER
      ) STRICT`,
      'CREATE INDEX session_queue_order ON session_queue(relay_session_id, queued_at, delivery_id)',
      `CREATE TABLE session_deliveries (
        delivery_id TEXT PRIMARY KEY,
        relay_session_id TEXT NOT NULL CHECK (length(relay_session_id) = 41 AND substr(relay_session_id, 1, 5) = 'sess_'),
        started INTEGER NOT NULL CHECK (started IN (0, 1)),
        run_id TEXT CHECK (run_id IS NULL OR (length(run_id) = 40 AND substr(run_id, 1, 4) = 'run_')),
        chosen_at INTEGER NOT NULL
      ) STRICT`,
      `CREATE TRIGGER session_queue_goes_with_its_delivery
        AFTER UPDATE OF state ON deliveries WHEN NEW.state NOT IN ('queued', 'retryable', 'disclosing')
        BEGIN
          DELETE FROM session_queue WHERE delivery_id = NEW.id;
        END`,
      `CREATE TRIGGER session_work_goes_with_its_delivery
        AFTER DELETE ON deliveries
        BEGIN
          DELETE FROM session_queue WHERE delivery_id = OLD.id;
          DELETE FROM session_deliveries WHERE delivery_id = OLD.id;
        END`,
      `CREATE TABLE agent_session_settings (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        relay_home TEXT CHECK (relay_home IS NULL OR (length(relay_home) BETWEEN 2 AND 1024 AND substr(relay_home, 1, 1) = '/')),
        relay_port INTEGER CHECK (relay_port IS NULL OR relay_port BETWEEN 1 AND 65535),
        allowed_folders TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(allowed_folders) AND json_type(allowed_folders) = 'array'),
        updated_at INTEGER NOT NULL
      ) STRICT`,
      'DROP TRIGGER lane_bindings_follow_rule_pointer_update',
      'DROP TRIGGER lane_bindings_follow_rule_pointer_delete',
      ...(['UPDATE', 'DELETE'] as const).map(
        (change) => `CREATE TRIGGER lane_bindings_follow_rule_pointer_${change.toLowerCase()}
        AFTER ${change} ON active_versions WHEN OLD.kind = 'rule'
        BEGIN
          DELETE FROM lane_bindings WHERE lane NOT IN (
            SELECT ${sqlTargetLane('target.value')}
              FROM active_versions AS pointer
              JOIN rule_versions AS stored ON stored.rule_id = pointer.object_id AND stored.version = pointer.version
              JOIN json_each(stored.document, '$.targets') AS target
             WHERE pointer.kind = 'rule'
               AND ${sqlTargetLane('target.value')} IS NOT NULL
          );
        END`,
      ),
      "UPDATE meta SET value = '32' WHERE key = 'schema_version'",
    ],
  },
  {
    // Analyse's sending domains (security review of 0.33.0, finding 9): a judged decision's sender domain is kept on
    // its own, encrypted, until its projection's deadline — the rule's content (ingest) retention — not for the 90 days
    // of the decision's metadata. It goes sooner with that metadata: the trigger runs whenever a decision's record is
    // cleared (expiry, account removal, a replacement), and the row goes with its decision.
    version: 33,
    name: 'decision-sender-domains-v1',
    statements: [
      `CREATE TABLE decision_sender_domains (
        decision_id TEXT PRIMARY KEY REFERENCES decisions(id) ON DELETE CASCADE,
        rule_id TEXT NOT NULL,
        rule_version INTEGER NOT NULL CHECK (rule_version > 0),
        expires_at INTEGER NOT NULL,
        encrypted_domain BLOB NOT NULL
      ) STRICT`,
      'CREATE INDEX decision_sender_domains_expiry ON decision_sender_domains(expires_at)',
      'CREATE INDEX decision_sender_domains_rule ON decision_sender_domains(rule_id, rule_version)',
      `CREATE TRIGGER decision_sender_domains_go_with_metadata
        AFTER UPDATE OF encrypted_record ON decisions
        WHEN NEW.encrypted_record IS NULL
        BEGIN
          DELETE FROM decision_sender_domains WHERE decision_id = NEW.id;
        END`,
      "UPDATE meta SET value = '33' WHERE key = 'schema_version'",
    ],
  },
  {
    // Workflows (0.36.0 design §4.3): a rule version with a flow runs as a workflow, whose runs, steps, waits and
    // effects live here, beside projects, raised events, their deliveries and replay, subscriptions and the chain
    // requests that start another workflow. Everything is content-free except the sealed records, which a run keeps only
    // while it is under way and an event only while it is open. Deliveries are rebuilt from migration 32's — every
    // column, in order, then a flow step's run and step — to admit the Linear change kind; its index and both session
    // triggers are recreated exactly. The secret slots are rebuilt so a subscriber may sign webhooks (W32).
    version: 34,
    name: 'workflows-v1',
    rebuildsParentTable: true,
    statements: [
      `CREATE TABLE workflow_settings (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        concurrent_runs_max INTEGER NOT NULL DEFAULT 16 CHECK (concurrent_runs_max BETWEEN 1 AND 16),
        sessions_per_hour_max INTEGER NOT NULL DEFAULT 10 CHECK (sessions_per_hour_max BETWEEN 0 AND 10),
        worktrees_per_day_max INTEGER NOT NULL DEFAULT 20 CHECK (worktrees_per_day_max BETWEEN 0 AND 20),
        events_per_hour_max INTEGER NOT NULL DEFAULT 1000 CHECK (events_per_hour_max BETWEEN 0 AND 1000),
        updated_at INTEGER NOT NULL) STRICT`,
      'INSERT INTO workflow_settings (singleton, updated_at) VALUES (1, 0)',
      `CREATE TABLE workflow_runs (
        id TEXT PRIMARY KEY CHECK (length(id) = 30 AND substr(id, 1, 4) = 'wfr_'),
        decision_id TEXT NOT NULL UNIQUE REFERENCES decisions(id),
        parent_run_id TEXT REFERENCES workflow_runs(id),
        depth INTEGER NOT NULL DEFAULT 0 CHECK (depth BETWEEN 0 AND 3),
        rule_id TEXT NOT NULL, rule_version INTEGER NOT NULL CHECK (rule_version > 0),
        account_id TEXT NOT NULL, event_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('held','running','waiting','done','failed','cancelled','expired')),
        started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        switch_generation INTEGER NOT NULL,
        shadow INTEGER NOT NULL DEFAULT 0 CHECK (shadow IN (0, 1)),
        executed_steps INTEGER NOT NULL DEFAULT 0 CHECK (executed_steps BETWEEN 0 AND 64),
        events_not_raised INTEGER NOT NULL DEFAULT 0 CHECK (events_not_raised >= 0),
        end_code TEXT, encrypted_record BLOB,
        CHECK (encrypted_record IS NULL OR state IN ('held','running','waiting')),
        CHECK ((parent_run_id IS NULL) = (depth = 0))) STRICT`,
      'CREATE INDEX workflow_runs_rule_state ON workflow_runs(rule_id, rule_version, state, started_at)',
      'CREATE INDEX workflow_runs_event ON workflow_runs(event_id)',
      'CREATE INDEX workflow_runs_expiry ON workflow_runs(state, expires_at)',
      `CREATE TABLE workflow_steps (
        run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
        step_id TEXT NOT NULL CHECK (length(step_id) BETWEEN 1 AND 32),
        state TEXT NOT NULL CHECK (state IN ('ready','running','waiting','done','failed','skipped','cancelled')),
        outcome TEXT, delivery_id TEXT, attempt_id TEXT, lease_token TEXT, lease_until INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0), next_at INTEGER,
        started_at INTEGER, settled_at INTEGER, settle_seq INTEGER, last_error_code TEXT,
        output TEXT CHECK (output IS NULL OR (json_valid(output) AND json_type(output) = 'object')),
        PRIMARY KEY (run_id, step_id),
        CHECK ((state = 'done') = (outcome IS NOT NULL))) STRICT`,
      'CREATE INDEX workflow_steps_claim ON workflow_steps(state, next_at, lease_until)',
      `CREATE TABLE workflow_waits (
        run_id TEXT NOT NULL, step_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('turn-end','session-idle','time','limit')),
        key TEXT, wake_at INTEGER NOT NULL,
        PRIMARY KEY (run_id, step_id),
        FOREIGN KEY (run_id, step_id) REFERENCES workflow_steps(run_id, step_id) ON DELETE CASCADE) STRICT`,
      'CREATE INDEX workflow_waits_wake ON workflow_waits(wake_at)',
      'CREATE INDEX workflow_waits_key ON workflow_waits(kind, key)',
      `CREATE TABLE workflow_effects (
        id INTEGER PRIMARY KEY, rule_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('run','session-start','worktree','linear-write','event')),
        at INTEGER NOT NULL) STRICT`,
      'CREATE INDEX workflow_effects_window ON workflow_effects(kind, rule_id, at)',
      `CREATE TABLE workflow_worktrees (
        run_id TEXT NOT NULL, step_id TEXT NOT NULL, project_id TEXT NOT NULL,
        checkout TEXT NOT NULL CHECK (substr(checkout, 1, 1) = '/'),
        path TEXT NOT NULL UNIQUE CHECK (substr(path, 1, 1) = '/'),
        branch TEXT NOT NULL CHECK (length(branch) BETWEEN 1 AND 60 AND branch NOT GLOB '*[^a-z0-9/-]*'),
        state TEXT NOT NULL CHECK (state IN ('recording','made','refused','kept','removed')),
        created_at INTEGER NOT NULL, settled_at INTEGER, reason TEXT,
        PRIMARY KEY (run_id, step_id)) STRICT`,
      `CREATE TABLE projects (
        id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64 AND id NOT GLOB '*[^a-z0-9-]*'),
        name TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 80),
        repo TEXT NOT NULL CHECK (repo GLOB 'github.com/?*/?*'),
        profile TEXT NOT NULL DEFAULT '' CHECK (length(profile) <= 2000),
        profile_by TEXT CHECK (profile_by IS NULL OR profile_by IN ('person','claude','codex')),
        profile_at INTEGER,
        hints TEXT NOT NULL DEFAULT '{"people":[],"senderDomains":[],"slackConversations":[]}' CHECK (json_valid(hints)),
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL) STRICT`,
      `CREATE TABLE project_folders (
        folder TEXT PRIMARY KEY CHECK (substr(folder, 1, 1) = '/' AND length(folder) <= 1024),
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('checkout','worktree')),
        default_branch TEXT, worktree_root TEXT CHECK (worktree_root IS NULL OR substr(worktree_root, 1, 1) = '/'),
        made_by_run TEXT, made_by_step TEXT) STRICT`,
      `CREATE TABLE workflow_events (
        id TEXT PRIMARY KEY CHECK (length(id) = 30 AND substr(id, 1, 4) = 'wfe_'),
        run_id TEXT NOT NULL REFERENCES workflow_runs(id), step_id TEXT,
        rule_id TEXT NOT NULL, rule_version INTEGER NOT NULL CHECK (rule_version > 0), account_id TEXT NOT NULL,
        type TEXT NOT NULL CHECK (length(type) BETWEEN 7 AND 131), schema TEXT NOT NULL,
        sequence INTEGER NOT NULL CHECK (sequence > 0), raised_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('open','done','expired','cancelled')), encrypted_record BLOB,
        UNIQUE (run_id, sequence),
        CHECK ((encrypted_record IS NULL) = (state <> 'open'))) STRICT`,
      `CREATE TABLE event_deliveries (
        event_id TEXT NOT NULL REFERENCES workflow_events(id),
        subscriber_id TEXT NOT NULL, subscriber_version INTEGER NOT NULL CHECK (subscriber_version > 0),
        kind TEXT NOT NULL CHECK (kind IN ('sse','webhook')),
        state TEXT NOT NULL CHECK (state IN ('queued','retryable','disclosing','delivered','dead-lettered','expired','cancelled')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0), next_at INTEGER, lease_until INTEGER,
        attempt_id TEXT, lease_token TEXT, ordering_sequence INTEGER NOT NULL CHECK (ordering_sequence > 0),
        last_error_code TEXT, last_status INTEGER, delivered_at INTEGER, dead_letter_expires_at INTEGER,
        PRIMARY KEY (event_id, subscriber_id, subscriber_version)) STRICT`,
      'CREATE INDEX event_deliveries_order ON event_deliveries(subscriber_id, subscriber_version, ordering_sequence, state)',
      `CREATE TABLE event_stream_log (
        id TEXT PRIMARY KEY, event_id TEXT NOT NULL,
        subscriber_id TEXT NOT NULL, subscriber_version INTEGER NOT NULL,
        encrypted_record BLOB NOT NULL, delivered_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        UNIQUE (event_id, subscriber_id, subscriber_version),
        CHECK (expires_at > delivered_at AND expires_at - delivered_at <= 604800000)) STRICT`,
      'CREATE INDEX event_stream_log_replay ON event_stream_log(subscriber_id, subscriber_version, delivered_at, id)',
      `CREATE TABLE workflow_chain_requests (
        event_id TEXT NOT NULL REFERENCES ingest(event_id),
        rule_id TEXT NOT NULL, rule_version INTEGER NOT NULL CHECK (rule_version > 0),
        workflow_event_id TEXT NOT NULL, parent_run_id TEXT NOT NULL,
        depth INTEGER NOT NULL CHECK (depth BETWEEN 1 AND 3), requested_at INTEGER NOT NULL,
        PRIMARY KEY (event_id, rule_id, rule_version)) STRICT`,
      "ALTER TABLE subscriber_versions ADD COLUMN state TEXT CHECK (state IS NULL OR state IN ('inert','active','superseded'))",
      'ALTER TABLE subscriber_versions ADD COLUMN approval_id TEXT',
      'ALTER TABLE subscriber_versions ADD COLUMN activated_at INTEGER',
      'ALTER TABLE subscriber_versions ADD COLUMN superseded_at INTEGER',
      "CREATE UNIQUE INDEX subscriber_versions_one_active ON subscriber_versions(subscriber_id) WHERE state = 'active'",
      `CREATE TABLE deliveries_v34 (
        id TEXT PRIMARY KEY,
        decision_id TEXT NOT NULL REFERENCES decisions(id),
        account_id TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        rule_version INTEGER NOT NULL,
        target_key TEXT NOT NULL,
        target_id TEXT NOT NULL,
        target_version INTEGER NOT NULL,
        encrypted_record BLOB,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        cap_charged_at INTEGER,
        next_at INTEGER,
        expires_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'retryable', 'disclosing', 'delivered', 'dead-lettered', 'retention-expired', 'cancelled', 'content-unreadable', 'in-flight-at-disable', 'in-flight-at-account-removal')),
        switch_generation INTEGER NOT NULL,
        lease_until INTEGER,
        last_error_code TEXT,
        last_status INTEGER,
        target_kind TEXT NOT NULL DEFAULT 'dry-run' CHECK (target_kind IN ('dry-run', 'webhook', 'sse', 'queue', 'linear', 'session', 'linear-change')),
        target_representation TEXT NOT NULL DEFAULT 'plain' CHECK (target_representation IN ('plain', 'enveloped')),
        subscriber_id TEXT,
        subscriber_version INTEGER,
        attempt_id TEXT,
        lease_token TEXT,
        ordering_sequence INTEGER NOT NULL DEFAULT 0 CHECK (ordering_sequence >= 0),
        dead_lettered_at INTEGER,
        dead_letter_expires_at INTEGER,
        whatsapp_visibility_version INTEGER,
        whatsapp_message_id TEXT,
        linear_issue_id TEXT CHECK (
          linear_issue_id IS NULL OR (length(linear_issue_id) = 36 AND linear_issue_id NOT GLOB '*[^0-9a-f-]*')
        ),
        linear_identifier TEXT CHECK (
          linear_identifier IS NULL OR (length(linear_identifier) BETWEEN 3 AND 48
            AND linear_identifier GLOB '*-[0-9]*' AND linear_identifier NOT GLOB '*[^A-Za-z0-9_-]*')
        ),
        linear_url TEXT CHECK (linear_url IS NULL OR (length(linear_url) <= 200 AND linear_url GLOB 'https://linear.app/*')),
        run_id TEXT,
        step_id TEXT,
        UNIQUE (decision_id, target_key),
        -- Only work that may still disclose holds its payload; a terminal delivery's record is purged (D12, D8).
        CHECK (encrypted_record IS NOT NULL OR state NOT IN ('queued', 'retryable', 'disclosing')),
        -- An issue is recorded on a Linear delivery only, all three at once.
        CHECK ((linear_issue_id IS NULL) = (linear_identifier IS NULL) AND (linear_issue_id IS NULL) = (linear_url IS NULL)),
        CHECK (linear_issue_id IS NULL OR target_kind IN ('linear', 'linear-change')),
        -- A flow's delivery names its run and its step, both at once; any other names neither.
        CHECK ((run_id IS NULL) = (step_id IS NULL))
      ) STRICT`,
      `INSERT INTO deliveries_v34
       (id, decision_id, account_id, rule_id, rule_version, target_key, target_id, target_version, encrypted_record,
        attempts, cap_charged_at, next_at, expires_at, state, switch_generation, lease_until, last_error_code,
        last_status, target_kind, target_representation, subscriber_id, subscriber_version, attempt_id, lease_token,
        ordering_sequence, dead_lettered_at, dead_letter_expires_at, whatsapp_visibility_version, whatsapp_message_id,
        linear_issue_id, linear_identifier, linear_url, run_id, step_id)
       SELECT id, decision_id, account_id, rule_id, rule_version, target_key, target_id, target_version,
              encrypted_record, attempts, cap_charged_at, next_at, expires_at, state, switch_generation, lease_until,
              last_error_code, last_status, target_kind, target_representation, subscriber_id, subscriber_version,
              attempt_id, lease_token, ordering_sequence, dead_lettered_at, dead_letter_expires_at,
              whatsapp_visibility_version, whatsapp_message_id, linear_issue_id, linear_identifier, linear_url, NULL, NULL
         FROM deliveries ORDER BY rowid`,
      'DROP TABLE deliveries',
      'ALTER TABLE deliveries_v34 RENAME TO deliveries',
      `CREATE INDEX deliveries_stable_order
       ON deliveries(rule_id, account_id, target_id, ordering_sequence, state, lease_until)`,
      'CREATE INDEX deliveries_run ON deliveries(run_id, step_id)',
      `CREATE TRIGGER session_queue_goes_with_its_delivery
        AFTER UPDATE OF state ON deliveries WHEN NEW.state NOT IN ('queued', 'retryable', 'disclosing')
        BEGIN
          DELETE FROM session_queue WHERE delivery_id = NEW.id;
        END`,
      `CREATE TRIGGER session_work_goes_with_its_delivery
        AFTER DELETE ON deliveries
        BEGIN
          DELETE FROM session_queue WHERE delivery_id = OLD.id;
          DELETE FROM session_deliveries WHERE delivery_id = OLD.id;
        END`,
      // The last statement of the slot rebuild records this migration's schema version.
      ...subscriberSlotTableStatements(34, PROVIDER_KEY_SQL_VALUES_V30),
    ],
  },
  {
    // A workflow's test cases (0.37.0 round 3, design 2026-10-29-describe-test-bench §2.2): a message, the answers for
    // the steps that look outside, what should happen, where the case came from and its last result, each as JSON. A
    // case names its workflow by id — a workflow is every version of one rule_id, so no single row to reference — and
    // the owner removes a workflow's cases in the transaction that removes it. A case copied from a real message keeps
    // what a sender wrote sealed, as every other kept sender content is: its name and message in `encrypted_record`, and
    // its last result — whose steps quote the message — in `encrypted_last`; its plain columns stay empty. Any other
    // case keeps them plain. The person forgets the real ones all at once.
    version: 35,
    name: 'workflow-test-cases-v1',
    statements: [
      `CREATE TABLE workflow_test_cases (
        id TEXT PRIMARY KEY CHECK (length(id) = 18 AND substr(id, 1, 2) = 'c_'),
        rule_id TEXT NOT NULL CHECK (length(rule_id) BETWEEN 1 AND 128),
        name TEXT CHECK (name IS NULL OR length(name) BETWEEN 1 AND 80),
        message TEXT CHECK (message IS NULL OR (json_valid(message) AND json_type(message) = 'object')),
        encrypted_record BLOB,
        answers TEXT NOT NULL CHECK (json_valid(answers) AND json_type(answers) = 'object'),
        real_judges INTEGER NOT NULL CHECK (real_judges IN (0, 1)),
        expect TEXT NOT NULL CHECK (json_valid(expect) AND json_type(expect) = 'object'),
        source TEXT NOT NULL CHECK (json_valid(source) AND json_type(source) = 'object'),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last TEXT CHECK (last IS NULL OR (json_valid(last) AND json_type(last) = 'object')),
        encrypted_last BLOB,
        CHECK (CASE WHEN json_extract(source, '$.kind') = 'real'
          THEN encrypted_record IS NOT NULL AND name IS NULL AND message IS NULL AND last IS NULL
          ELSE encrypted_record IS NULL AND encrypted_last IS NULL AND name IS NOT NULL AND message IS NOT NULL END))
        STRICT`,
      'CREATE INDEX workflow_test_cases_rule ON workflow_test_cases(rule_id, created_at)',
      "UPDATE meta SET value = '35' WHERE key = 'schema_version'",
    ],
  },
  {
    // A removed workflow (0.37.0): `workflow remove` switches it off, removes its test cases and records here that it
    // was removed, in one transaction, so `workflows list` leaves it out. Its versions stay in rule_versions — runs,
    // deliveries and the audit name them — and its name is not created or switched on again. One row a workflow, by
    // id, as a case names it; the first removal's time is kept. Purely additive: no table that was here changes.
    version: 36,
    name: 'workflow-removals-v1',
    statements: [
      `CREATE TABLE workflow_removals (
        rule_id TEXT PRIMARY KEY CHECK (length(rule_id) BETWEEN 1 AND 128),
        removed_at INTEGER NOT NULL
      ) STRICT`,
      "UPDATE meta SET value = '36' WHERE key = 'schema_version'",
    ],
  },
  {
    // System One judges from any provider (0.37, J6): Vercel AI Gateway and OpenAI gain a key slot. Rows are copied as
    // they are; only the CHECK changes.
    version: 37,
    name: 'event-secret-judge-provider-slots-v1',
    statements: subscriberSlotTableStatements(37, PROVIDER_KEY_SQL_VALUES_V37),
  },
  {
    // System One judges from any provider (0.37, J3 and J6): the decision-model kind in the three CHECKs that name judge
    // kinds. No table references these, so each is rebuilt in place, with its rows, indexes and state-machine trigger as
    // they were.
    version: 38,
    name: 'judge-kind-decision-model-v1',
    statements: [
      `CREATE TABLE judge_kind_versions_v38 (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN (${JUDGE_KIND_SQL_VALUES_V38})),
    version INTEGER NOT NULL CHECK (version > 0),
    document TEXT NOT NULL,
    digest TEXT NOT NULL,
    revoked_at INTEGER,
    UNIQUE (kind, version)
  ) STRICT`,
      'INSERT INTO judge_kind_versions_v38 SELECT id, kind, version, document, digest, revoked_at FROM judge_kind_versions',
      'DROP TABLE judge_kind_versions',
      'ALTER TABLE judge_kind_versions_v38 RENAME TO judge_kind_versions',
      `CREATE TABLE judge_kind_disable_generations_v38 (
        kind TEXT PRIMARY KEY CHECK (kind IN (${JUDGE_KIND_SQL_VALUES_V38})),
        generation INTEGER NOT NULL CHECK (generation >= 0),
        disabled_at INTEGER NOT NULL
      ) STRICT`,
      'INSERT INTO judge_kind_disable_generations_v38 SELECT kind, generation, disabled_at FROM judge_kind_disable_generations',
      'DROP TABLE judge_kind_disable_generations',
      'ALTER TABLE judge_kind_disable_generations_v38 RENAME TO judge_kind_disable_generations',
      judgeBudgetAttemptsTable('judge_budget_reservations_v38', JUDGE_KIND_SQL_VALUES_V38),
      'INSERT INTO judge_budget_reservations_v38 SELECT * FROM judge_budget_reservations',
      'DROP TABLE judge_budget_reservations',
      'ALTER TABLE judge_budget_reservations_v38 RENAME TO judge_budget_reservations',
      ...JUDGE_BUDGET_ATTEMPTS_OBJECTS,
      "UPDATE meta SET value = '38' WHERE key = 'schema_version'",
    ],
  },
  {
    // Workspaces (design 2026-11-06-workspaces WS25, §13): one Linear workspace connected in one workspace, by a unique
    // organization id, and its key's slot. Nothing that was here changes but the slot table's CHECKs; its rows are copied
    // as they are. This migration has no way back: an older service refuses a database migrated past its own version
    // (`refuseNewerVersion`, W19), so what rolls it back is the person's backup taken before it — on the live install,
    // the full backup the rollout plan takes.
    version: 39,
    name: 'linear-connections-v1',
    statements: [
      `CREATE TABLE linear_connections (
        id TEXT PRIMARY KEY CHECK (length(id) = 20 AND substr(id, 1, 4) = 'lnc_'),
        tenant TEXT NOT NULL,
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
        organization_id TEXT NOT NULL UNIQUE,
        organization_name TEXT NOT NULL,
        organization_url_key TEXT NOT NULL,
        teams TEXT NOT NULL CHECK (json_valid(teams)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (tenant, name)
      ) STRICT`,
      ...linearConnectionSlotTableStatements(39, PROVIDER_KEY_SQL_VALUES_V37),
    ],
  },
  {
    // Workspaces (design 2026-11-06-workspaces WS19, WS38, §13): a project belongs to a workspace, and is a GitHub repository
    // or any folder. A closed check changes only by a rebuild, and `project_folders` names `projects`, so both are rebuilt:
    // every row is copied as it is, and every existing project starts in `personal`, with `placed_by` null, until adoption
    // or the person places it: until then it counts as placed nowhere. A row added since says who placed it. Targets and
    // subscribers are placed beside their versions, in `tenant_items`, so no stored document's bytes or digest move. This
    // migration has no way back: an older service refuses a database migrated past its own version (`refuseNewerVersion`,
    // W19), so what rolls it back is the person's backup taken before it — on the live install, the full backup the
    // rollout plan takes.
    version: 40,
    name: 'projects-tenant-folder-v1',
    rebuildsParentTable: true,
    statements: [
      `CREATE TABLE projects_v40 (
        id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64 AND id NOT GLOB '*[^a-z0-9-]*'),
        name TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 80),
        repo TEXT CHECK (repo IS NULL OR repo GLOB 'github.com/?*/?*'),
        profile TEXT NOT NULL DEFAULT '' CHECK (length(profile) <= 2000),
        profile_by TEXT CHECK (profile_by IS NULL OR profile_by IN ('person','claude','codex')),
        profile_at INTEGER,
        hints TEXT NOT NULL DEFAULT '{"people":[],"senderDomains":[],"slackConversations":[]}' CHECK (json_valid(hints)),
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        tenant TEXT NOT NULL DEFAULT 'personal',
        placed_by TEXT DEFAULT 'person' CHECK (placed_by IS NULL OR placed_by IN ('person', 'adoption'))) STRICT`,
      `INSERT INTO projects_v40 (id, name, repo, profile, profile_by, profile_at, hints, created_at, updated_at, placed_by)
         SELECT id, name, repo, profile, profile_by, profile_at, hints, created_at, updated_at, NULL FROM projects`,
      `CREATE TABLE project_folders_v40 (
        folder TEXT PRIMARY KEY CHECK (substr(folder, 1, 1) = '/' AND length(folder) <= 1024),
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('checkout','worktree','folder')),
        default_branch TEXT, worktree_root TEXT CHECK (worktree_root IS NULL OR substr(worktree_root, 1, 1) = '/'),
        made_by_run TEXT, made_by_step TEXT) STRICT`,
      `INSERT INTO project_folders_v40 (folder, project_id, kind, default_branch, worktree_root, made_by_run, made_by_step)
         SELECT folder, project_id, kind, default_branch, worktree_root, made_by_run, made_by_step FROM project_folders`,
      'DROP TABLE project_folders',
      'DROP TABLE projects',
      'ALTER TABLE projects_v40 RENAME TO projects',
      'ALTER TABLE project_folders_v40 RENAME TO project_folders',
      `CREATE TABLE tenant_items (
        kind TEXT NOT NULL CHECK (kind IN ('target', 'subscriber')),
        id TEXT NOT NULL,
        tenant TEXT NOT NULL,
        placed_at INTEGER NOT NULL,
        PRIMARY KEY (kind, id)) STRICT`,
      "UPDATE meta SET value = '40' WHERE key = 'schema_version'",
    ],
    // A database made from nothing has nothing from before workspaces to place, so no work in it ever waits for adoption.
    whenNew: ["INSERT INTO meta (key, value) VALUES ('workspaces_settled', 'nothing to place')"],
  },
  {
    // Accounts named by who they are (design 2026-11-10-account-names §3): whose key each Linear connection holds, the
    // email and name Linear gives for it, both or neither. Two columns are added and every row is kept as it is, with
    // neither: a connection made before says whose key it is from its next key replaced. Nothing else changes. This
    // migration has no way back: an older service refuses a database migrated past its own version (`refuseNewerVersion`,
    // W19), so what rolls it back is the person's backup taken before it.
    version: 41,
    name: 'linear-connection-viewer-v1',
    statements: [
      'ALTER TABLE linear_connections ADD COLUMN viewer_email TEXT CHECK (viewer_email IS NULL OR length(viewer_email) BETWEEN 3 AND 254)',
      `ALTER TABLE linear_connections ADD COLUMN viewer_name TEXT
        CHECK ((viewer_name IS NULL) = (viewer_email IS NULL) AND (viewer_name IS NULL OR length(viewer_name) BETWEEN 1 AND 200))`,
      "UPDATE meta SET value = '41' WHERE key = 'schema_version'",
    ],
  },
  {
    // Messages in threads (design 2026-11-11-sub-navigation T1): beside a message's own ids, the id of the thread it is
    // in — Gmail's thread id; Slack's `<channel>/<thread ts>`, or the message's own ts when it starts one; null for
    // WhatsApp and Resend (`eventThreadKey`). An id like those `dedupe_key` holds, never text: printable ASCII with no
    // space, as the CHECK says. One column is added and every row is kept as it is, with none: a message ingested before
    // shows on its own. Nothing else changes. This migration has no way back: an older service refuses a database
    // migrated past its own version (`refuseNewerVersion`, W19), so what rolls it back is the person's backup taken
    // before it.
    version: 42,
    name: 'ingest-thread-key-v1',
    statements: [
      `ALTER TABLE ingest ADD COLUMN thread_key TEXT
        CHECK (thread_key IS NULL OR (length(thread_key) BETWEEN 1 AND 1024 AND thread_key NOT GLOB '*[^!-~]*'))`,
      "UPDATE meta SET value = '42' WHERE key = 'schema_version'",
    ],
  },
  {
    // Try again, once (events design D7's note of 2026-11-16; security review of phase 7b, M4): when the person sent a
    // delivery that gave up again, so a second resend is refused and a delivery gets at most one try past its retry
    // limit. One column is added and every row is kept as it is, with none: a delivery that gave up before may be sent
    // again once. Nothing else changes. This migration has no way back: an older service refuses a database migrated
    // past its own version (`refuseNewerVersion`, W19), so what rolls it back is the person's backup taken before it.
    version: 43,
    name: 'delivery-resent-at-v1',
    statements: [
      'ALTER TABLE deliveries ADD COLUMN resent_at INTEGER CHECK (resent_at IS NULL OR resent_at >= 0)',
      "UPDATE meta SET value = '43' WHERE key = 'schema_version'",
    ],
  },
  {
    // When a workflow's version was saved (screens rework design 2026-11-16, board `workflows.html`: "version 1, saved
    // Mon"): `rule create` and `rule update` write the owner's time beside the version they store, in ms. One column is
    // added and every row is kept as it is, with none: a version saved before says nothing of when. A version is still
    // immutable once written — nothing updates the column — and nothing else changes. This migration has no way back:
    // an older service refuses a database migrated past its own version (`refuseNewerVersion`, W19), so what rolls it
    // back is the person's backup taken before it.
    version: 44,
    name: 'rule-version-created-at-v1',
    statements: [
      'ALTER TABLE rule_versions ADD COLUMN created_at INTEGER CHECK (created_at IS NULL OR created_at >= 0)',
      "UPDATE meta SET value = '44' WHERE key = 'schema_version'",
    ],
  },
  {
    // Native sessions (design 2026-11-21-native-sessions §2, §5, §7.7, §7.9): Agent Comms' own record of each session it
    // started, content-free — its id (the Claude session UUID Agent Comms picked), the run and step that made it, the
    // workflow and version, the workspace and project, the worktree and its kind, the mode, the thread key, a keyed hash
    // of the sender and whether the channel vouched for them, the walk's and the approved instruction files' digests, the
    // transcript's digest at the end of the last turn, and whether it was handed over. Each turn: the delivery it ran
    // for, its marker, the hash of its token (never the token), how it ended, the files it changed and the tool uses it
    // was refused (paths only). A summary held for a secret pattern, until the person releases or drops it. The key the
    // sender's hash is made with, sealed. And in `workflow_settings`, the Start sessions switch (off) and the limits of
    // §7.7. Tables and columns are added and every row is kept as it is. This migration has no way back: an older
    // service refuses a database migrated past its own version (`refuseNewerVersion`, W19), so what rolls it back is the
    // person's backup taken before it.
    version: 45,
    name: 'native-sessions-v1',
    statements: [
      `CREATE TABLE native_sessions (
        id TEXT PRIMARY KEY CHECK (length(id) = 36 AND id NOT GLOB '*[^0-9a-f-]*'),
        run_id TEXT NOT NULL, step_id TEXT NOT NULL,
        rule_id TEXT NOT NULL, rule_version INTEGER NOT NULL CHECK (rule_version > 0),
        account_id TEXT NOT NULL,
        workspace TEXT NOT NULL CHECK (length(workspace) BETWEEN 1 AND 64),
        project_id TEXT NOT NULL,
        checkout TEXT NOT NULL CHECK (substr(checkout, 1, 1) = '/'),
        worktree TEXT NOT NULL UNIQUE CHECK (substr(worktree, 1, 1) = '/'),
        worktree_kind TEXT NOT NULL CHECK (worktree_kind IN ('detached','branch')),
        mode TEXT NOT NULL CHECK (mode IN ('plan','manual','acceptEdits')),
        thread_key TEXT CHECK (thread_key IS NULL OR (length(thread_key) BETWEEN 1 AND 1024 AND thread_key NOT GLOB '*[^!-~]*')),
        sender_hash TEXT CHECK (sender_hash IS NULL OR (length(sender_hash) = 64 AND sender_hash NOT GLOB '*[^0-9a-f]*')),
        sender_verified INTEGER NOT NULL CHECK (sender_verified IN (0, 1)),
        state TEXT NOT NULL CHECK (state IN ('recording','ready','handed-over','ended','refused')),
        reason TEXT CHECK (reason IS NULL OR (length(reason) BETWEEN 1 AND 64 AND reason NOT GLOB '*[^A-Z0-9_]*')),
        walk_all TEXT, walk_guarded TEXT, instructions TEXT, transcript TEXT,
        turns INTEGER NOT NULL DEFAULT 0 CHECK (turns >= 0),
        last_started_at INTEGER, last_ended_at INTEGER, last_outcome TEXT,
        handed_over_at INTEGER,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        UNIQUE (run_id, step_id)) STRICT`,
      'CREATE INDEX native_sessions_find ON native_sessions(rule_id, workspace, thread_key)',
      `CREATE TABLE native_turns (
        id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 64),
        session_id TEXT NOT NULL REFERENCES native_sessions(id),
        run_id TEXT NOT NULL, step_id TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        sender_hash TEXT CHECK (sender_hash IS NULL OR length(sender_hash) = 64),
        marker TEXT NOT NULL UNIQUE CHECK (length(marker) = 32 AND marker NOT GLOB '*[^0-9a-f]*'),
        token_hash TEXT NOT NULL CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
        report TEXT CHECK (report IS NULL OR json_valid(report)),
        state TEXT NOT NULL CHECK (state IN ('waiting','running','ended')),
        outcome TEXT CHECK (outcome IS NULL OR outcome IN ('completed','failed','stopped')),
        reason TEXT CHECK (reason IS NULL OR (length(reason) BETWEEN 1 AND 64 AND reason NOT GLOB '*[^A-Z0-9_]*')),
        reported TEXT CHECK (reported IS NULL OR reported IN ('done','needs-the-person','not-mine','blocked')),
        changed TEXT CHECK (changed IS NULL OR json_valid(changed)),
        denials TEXT CHECK (denials IS NULL OR json_valid(denials)),
        deadline_ms INTEGER NOT NULL CHECK (deadline_ms BETWEEN 60000 AND 3600000),
        created_at INTEGER NOT NULL, started_at INTEGER, ended_at INTEGER) STRICT`,
      'CREATE INDEX native_turns_session ON native_turns(session_id, state)',
      'CREATE INDEX native_turns_started ON native_turns(started_at)',
      `CREATE TABLE native_summary_holds (
        run_id TEXT NOT NULL, step_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('held','released','dropped')),
        held_at INTEGER NOT NULL, settled_at INTEGER,
        PRIMARY KEY (run_id, step_id)) STRICT`,
      `CREATE TABLE native_session_key (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        encrypted_key BLOB NOT NULL) STRICT`,
      'ALTER TABLE workflow_settings ADD COLUMN native_sessions_on INTEGER NOT NULL DEFAULT 0 CHECK (native_sessions_on IN (0, 1))',
      'ALTER TABLE workflow_settings ADD COLUMN native_turns_per_workflow_hour INTEGER NOT NULL DEFAULT 6 CHECK (native_turns_per_workflow_hour BETWEEN 0 AND 20)',
      'ALTER TABLE workflow_settings ADD COLUMN native_turns_per_hour INTEGER NOT NULL DEFAULT 20 CHECK (native_turns_per_hour BETWEEN 0 AND 60)',
      'ALTER TABLE workflow_settings ADD COLUMN native_turns_at_once INTEGER NOT NULL DEFAULT 3 CHECK (native_turns_at_once BETWEEN 0 AND 3)',
      'ALTER TABLE workflow_settings ADD COLUMN native_turns_per_sender_hour INTEGER NOT NULL DEFAULT 3 CHECK (native_turns_per_sender_hour BETWEEN 0 AND 10)',
      'ALTER TABLE workflow_settings ADD COLUMN native_waiting_max INTEGER NOT NULL DEFAULT 5 CHECK (native_waiting_max BETWEEN 0 AND 5)',
      'ALTER TABLE workflow_settings ADD COLUMN native_turn_minutes INTEGER NOT NULL DEFAULT 20 CHECK (native_turn_minutes BETWEEN 1 AND 60)',
      "UPDATE meta SET value = '45' WHERE key = 'schema_version'",
    ],
  },
  {
    // Native sessions end to end (design 2026-11-21 §4, §5.3, §7.5): a started session's own lane — each item it is
    // given, sealed (what the sender wrote, enveloped, and the turn's fixed prompt), by the turn it is for; which
    // started session a flow's delivery goes to; and the instruction files' digest each approved version's start step
    // was approved against, per project, content-free. Tables are added and every row is kept as it is. This migration
    // has no way back: an older service refuses a database migrated past its own version (`refuseNewerVersion`, W19),
    // so what rolls it back is the person's backup taken before it.
    version: 46,
    name: 'native-session-lanes-v1',
    statements: [
      `CREATE TABLE native_session_items (
        id TEXT PRIMARY KEY CHECK (length(id) = 26 AND substr(id, 1, 2) = 'q_' AND substr(id, 3) NOT GLOB '*[^0-9a-z]*'),
        session_id TEXT NOT NULL REFERENCES native_sessions(id),
        turn_id TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL CHECK (state IN ('waiting','given','done','left')),
        encrypted_item BLOB NOT NULL,
        created_at INTEGER NOT NULL, read_at INTEGER) STRICT`,
      'CREATE INDEX native_session_items_session ON native_session_items(session_id, state)',
      `CREATE TABLE native_session_deliveries (
        delivery_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL CHECK (length(session_id) = 36 AND session_id NOT GLOB '*[^0-9a-f-]*')) STRICT`,
      `CREATE TABLE native_instruction_approvals (
        rule_id TEXT NOT NULL, rule_version INTEGER NOT NULL CHECK (rule_version > 0),
        step_id TEXT NOT NULL, project_id TEXT NOT NULL,
        digest TEXT NOT NULL CHECK (length(digest) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
        files TEXT NOT NULL CHECK (json_valid(files)),
        approved_at INTEGER NOT NULL,
        PRIMARY KEY (rule_id, rule_version, step_id, project_id)) STRICT`,
      "UPDATE meta SET value = '46' WHERE key = 'schema_version'",
    ],
  },
  {
    // The thread's issue (design 2026-11-22-describe-linear §7): the issue a workflow's Linear step made for a
    // conversation, so a later message in it can find that issue and move it on. Each row is content-free: the
    // workflow's workspace, the run's message account, a keyed hash of the conversation (HMAC-SHA-256 of the account and
    // the message's thread, or its own id, under a key of this database's own), the connection and team it was made
    // through, Linear's id, identifier and address, the workflow and run that made it, and when it was made and goes
    // (90 days later). Never a title or a sender's word. One index serves the find. The key is sealed by the event
    // service's cipher in a singleton table of its own, as the native sessions' sender key is. Tables are added and every
    // row is kept as it is. This migration has no way back: an older service refuses a database migrated past its own
    // version (`refuseNewerVersion`, W19), so what rolls it back is the person's backup taken before it.
    version: 47,
    name: 'linear-conversation-issues-v1',
    statements: [
      `CREATE TABLE linear_conversation_key (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        encrypted_key BLOB NOT NULL) STRICT`,
      `CREATE TABLE linear_conversation_issues (
        tenant TEXT NOT NULL CHECK (length(tenant) BETWEEN 1 AND 64),
        account_id TEXT NOT NULL CHECK (length(account_id) BETWEEN 1 AND 128),
        conversation TEXT NOT NULL CHECK (length(conversation) = 64 AND conversation NOT GLOB '*[^0-9a-f]*'),
        connection_id TEXT NOT NULL CHECK (length(connection_id) = 20 AND substr(connection_id, 1, 4) = 'lnc_'),
        team_id TEXT NOT NULL CHECK (length(team_id) = 36 AND team_id NOT GLOB '*[^0-9a-f-]*'),
        issue_id TEXT NOT NULL CHECK (length(issue_id) = 36 AND issue_id NOT GLOB '*[^0-9a-f-]*'),
        identifier TEXT NOT NULL CHECK (length(identifier) BETWEEN 1 AND 64),
        url TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 512 AND substr(url, 1, 8) = 'https://'),
        rule_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        made_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL CHECK (expires_at > made_at),
        PRIMARY KEY (tenant, account_id, conversation, connection_id, team_id, issue_id)) STRICT`,
      `CREATE INDEX linear_conversation_issues_find
         ON linear_conversation_issues(tenant, account_id, conversation, connection_id, team_id, made_at)`,
      "UPDATE meta SET value = '47' WHERE key = 'schema_version'",
    ],
  },
  {
    // Kept findings (kept findings design 2026-11-23 §4): what Discover workflows found, one row a finding, kept until the
    // person makes it a workflow or says Not useful. The plain columns are content-free — the finding's id, its
    // workspace, its group's kind and SHA-256 key, the fingerprint a later run may match it by, when it was first and last
    // found, its mark until opened, when Not useful was said (the row goes 30 seconds later) and the workflow made from
    // it. Everything a sender or the model wrote — the title, what the person did, the words, the messages and their
    // refs, the write-up — is sealed in `encrypted_record`, by the event service's cipher, its key the row's id, as a
    // real test case's is. One index serves the list, the group's kept ones and the bound. A table is added and every
    // row is kept as it is. This migration has no way back: an older service refuses a database migrated past its own
    // version (`refuseNewerVersion`, W19), so what rolls it back is the person's backup taken before it.
    version: 48,
    name: 'discover-findings-v1',
    statements: [
      `CREATE TABLE discover_findings (
        id TEXT PRIMARY KEY CHECK (length(id) = 20 AND substr(id, 1, 4) = 'fnd_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
        workspace TEXT NOT NULL CHECK (length(workspace) BETWEEN 1 AND 64),
        group_kind TEXT NOT NULL
          CHECK (group_kind IN ('slack-conversation', 'mail-correspondent', 'sessions-conversation')),
        group_key TEXT NOT NULL CHECK (length(group_key) = 64 AND group_key NOT GLOB '*[^0-9a-f]*'),
        fingerprint TEXT NOT NULL CHECK (length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^0-9a-f]*'),
        first_found_at INTEGER NOT NULL CHECK (first_found_at >= 0),
        found_at INTEGER NOT NULL CHECK (found_at >= 0),
        mark TEXT CHECK (mark IS NULL OR mark IN ('new', 'again')),
        removed_at INTEGER CHECK (removed_at IS NULL OR removed_at >= 0),
        made_rule_id TEXT CHECK (made_rule_id IS NULL OR length(made_rule_id) BETWEEN 1 AND 128),
        created_at INTEGER NOT NULL CHECK (created_at >= 0),
        encrypted_record BLOB NOT NULL) STRICT`,
      'CREATE INDEX discover_findings_workspace ON discover_findings(workspace, group_key, found_at)',
      "UPDATE meta SET value = '48' WHERE key = 'schema_version'",
    ],
  },
  {
    // Connect Linear with the organisation's Linear app (design 2026-11-26-linear-app-connect D4): how a connection was
    // made — with a key, or approved in Linear through the organisation's app — the client id its renewals use, taken at
    // connect, the Linear user who is "you" (both or neither), and whether its approval still holds. Every connection
    // made before is a key connection, ready, with none of the rest. The slot table admits the app's token bundle,
    // `linear-app`, for a connection and nothing else, rebuilt as the earlier purposes were, every row copied as it is.
    // This migration has no way back: an older service refuses a database migrated past its own version
    // (`refuseNewerVersion`, W19), so what rolls it back is the person's backup taken before it.
    version: 49,
    name: 'linear-app-connect-v1',
    statements: [
      "ALTER TABLE linear_connections ADD COLUMN auth TEXT NOT NULL DEFAULT 'key' CHECK (auth IN ('key', 'app'))",
      `ALTER TABLE linear_connections ADD COLUMN app_client_id TEXT CHECK (
        app_client_id IS NULL OR (length(app_client_id) BETWEEN 16 AND 64 AND app_client_id NOT GLOB '*[^A-Za-z0-9_-]*'))`,
      `ALTER TABLE linear_connections ADD COLUMN me_id TEXT CHECK (
        me_id IS NULL OR (length(me_id) = 36 AND me_id NOT GLOB '*[^0-9a-f-]*'))`,
      `ALTER TABLE linear_connections ADD COLUMN me_name TEXT
        CHECK ((me_name IS NULL) = (me_id IS NULL) AND (me_name IS NULL OR length(me_name) BETWEEN 1 AND 200))`,
      `ALTER TABLE linear_connections ADD COLUMN auth_state TEXT NOT NULL DEFAULT 'ready'
        CHECK (auth_state IN ('ready', 'needs-approval'))`,
      ...linearAppSlotTableStatements(49, PROVIDER_KEY_SQL_VALUES_V37),
    ],
  },
];

function initialiseLedger(database: DatabaseSync): void {
  database.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    applied_at INTEGER NOT NULL
  ) STRICT`);
}

/** The highest schema version a database's ledger records, or 0 when it has no ledger yet. It only reads. */
export function recordedSchemaVersion(database: DatabaseSync): number {
  const ledger = database
    .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (ledger === undefined) return 0;
  const recorded = database.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as {
    version: number | null;
  };
  return recorded.version ?? 0;
}

/** Refuses a recorded schema version newer than this binary's, naming both and nothing else. */
export function refuseNewerVersion(
  databaseVersion: number,
  migrations: readonly EventMigration[] = EVENT_MIGRATIONS,
): void {
  const binaryVersion = migrations.at(-1)?.version ?? 0;
  if (databaseVersion > binaryVersion)
    throw new Error(
      `event database schema version ${databaseVersion} is newer than this release's schema version ${binaryVersion}; only the newer release that migrated it can open it`,
    );
}

/**
 * Refuses a database a newer agent-events has migrated, by reading its ledger and nothing else: no table is created and
 * nothing is written, so it runs before the opener sets a journal mode or this file creates its ledger. A database
 * with no ledger yet is new, and passes.
 */
export function refuseNewerSchema(
  database: DatabaseSync,
  migrations: readonly EventMigration[] = EVENT_MIGRATIONS,
): void {
  refuseNewerVersion(recordedSchemaVersion(database), migrations);
}

/** Applies ordered daemon-owned migrations, one BEGIN IMMEDIATE transaction per version. */
export function applyMigrations(
  database: DatabaseSync,
  migrations: readonly EventMigration[] = EVENT_MIGRATIONS,
  hooks: MigrationHooks = {},
): void {
  refuseNewerSchema(database, migrations);
  initialiseLedger(database);
  for (const [index, migration] of migrations.entries()) {
    if (migration.version !== index + 1)
      throw new Error('event migrations must have consecutive versions starting at 1');
  }
  const applied = database.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all() as Array<{
    version: number;
    name: string;
  }>;
  refuseNewerVersion(applied.at(-1)?.version ?? 0, migrations);
  const madeFromNothing = applied.length === 0;
  for (const migration of migrations) {
    const recorded = applied.find((entry) => entry.version === migration.version);
    if (recorded) {
      if (recorded.name !== migration.name)
        throw new Error(`event migration ${migration.version} does not match its ledger name`);
      continue;
    }
    // PRAGMA foreign_keys is a no-op inside a transaction, so a parent-table rebuild switches it before BEGIN.
    const foreignKeys = migration.rebuildsParentTable
      ? (database.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys
      : undefined;
    if (foreignKeys !== undefined) database.exec('PRAGMA foreign_keys = OFF');
    try {
      database.exec('BEGIN IMMEDIATE');
      try {
        migration.statements.forEach((statement, statementIndex) => {
          hooks.beforeStatement?.({ migration, statementIndex });
          database.exec(statement);
        });
        if (madeFromNothing) for (const statement of migration.whenNew ?? []) database.exec(statement);
        if (foreignKeys !== undefined && database.prepare('PRAGMA foreign_key_check').all().length > 0)
          throw new Error(`event migration ${migration.version} would leave a foreign key without its row`);
        database
          .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
          .run(migration.version, migration.name, Date.now());
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    } finally {
      if (foreignKeys !== undefined) database.exec(`PRAGMA foreign_keys = ${foreignKeys === 1 ? 'ON' : 'OFF'}`);
    }
  }
}
