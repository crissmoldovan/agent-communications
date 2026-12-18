/**
 * The event database's person-only settings, which keep their live values across a restore (design
 * 2026-11-20-backups-before-updates §4, decision of the fourth review round): core's `backup restore` reads them from
 * the live database before it puts the backup's back, and carries them in `disable-on-start.json`; the event service,
 * as it starts, writes them back over the restored rows in the same writer lease as it switches everything off, before
 * anything runs. A table absent from the live database comes back empty, never with the backup's rows.
 *
 * Core may not depend on the event service, so the list is here, and the event service reads it from here: one list
 * for the side that reads and the side that writes back. `events-daemon/test/restored-database.test.ts` holds it to the
 * event service's schema.
 */

import { existsSync } from 'node:fs';
import { loadSearchSqlite } from './search/sqlite.ts';

export interface KeptLiveTable {
  readonly table: string;
  /** Only these rows of it, as SQL over its own columns: a judge budget's pointer among the other pointers. */
  readonly where?: string | undefined;
  /**
   * `replace`: the backup's rows go and the live ones take their place. `merge`: the live rows are written over the
   * backup's by their key, and the backup's others stay — the master keys, so the restored records sealed under one
   * the live database no longer lists still open.
   */
  readonly mode: 'replace' | 'merge';
  /** Who writes it: only the person's own operations. */
  readonly why: string;
}

/** In the order they are written back; removed in the reverse, so a folder goes before its project. */
export const EVENTS_KEPT_LIVE: readonly KeptLiveTable[] = Object.freeze([
  {
    table: 'agent_session_settings',
    mode: 'replace',
    why: 'where the claude-stream relay is (its home and port) and the folders a session may work in (allowed_folders): integration set and Claude Stream’s link, the person’s alone',
  },
  {
    table: 'judge_budget_versions',
    mode: 'merge',
    why: 'the judge budget: judge setup, and budget update once the person approves it. Merged, not replaced: the restored reservations point at their own versions (judge_budget_reservations.budget_version), so those stay, and the live ones are written over them by version; only the pointer takes the live value',
  },
  {
    table: 'active_versions',
    where: "kind = 'judge-budget'",
    mode: 'replace',
    why: 'the judge budget’s pointer, written with its versions',
  },
  { table: 'projects', mode: 'replace', why: 'project add, update, remove and scan: the person’s alone' },
  { table: 'project_folders', mode: 'replace', why: 'each project’s folders on this Mac, written with its project' },
  { table: 'linear_connections', mode: 'replace', why: 'linear add, key, teams and remove: the person’s alone' },
  {
    table: 'event_secret_masters',
    mode: 'merge',
    why: 'the master keys every slot and record is sealed under; their keys are in events/secrets, which is never put back',
  },
  {
    table: 'event_secret_generations',
    mode: 'replace',
    why: 'every key and secret slot — AI providers’ and judges’ keys, Linear keys, a target’s or subscriber’s secret, URL and token — each set by the person’s own command; a key rotated since never comes back',
  },
  {
    table: 'workflow_test_cases',
    mode: 'replace',
    why: 'a workflow’s test cases: workflow cases add, update, remove and forget-real, the person’s alone; a real message they had forgotten never comes back',
  },
  {
    table: 'discover_findings',
    mode: 'replace',
    why: 'what Discover workflows found and kept: workflow discover and workflow finding remove, restore and made, the person’s alone; a finding they said Not useful to or made into a workflow never comes back',
  },
  {
    table: 'laya_models',
    mode: 'replace',
    why: 'the local models on this Mac, as judge setup and judge local-pull installed them: the model files are never put back',
  },
]);

/**
 * A counter that never goes backwards across a restore (design 2026-11-20-backups-before-updates §4, "counters never go
 * backwards"): each row keeps the higher of its live and restored value; a row only in the backup keeps the backup's,
 * and a row only live is written back whole. Written back in the same writer lease as the settings above, before
 * anything can encrypt or prepare an approval.
 */
export interface KeptCounter {
  readonly table: string;
  /** The columns that name a row. */
  readonly key: readonly string[];
  /** The column that only goes up. */
  readonly counter: string;
  /** Only these rows of it, as SQL over its own columns. */
  readonly where?: string | undefined;
  /** Whether the counter is kept as text, as `meta` keeps its values. */
  readonly text?: boolean | undefined;
  readonly why: string;
}

export const EVENTS_COUNTERS: readonly KeptCounter[] = Object.freeze([
  {
    table: 'nonce_counters',
    key: ['key_id', 'table_name'],
    counter: 'invocations',
    why: 'how many records each master key has sealed in each table: the budget that keeps its random 96-bit AES-GCM nonces within their bound, refused at 2^32',
  },
  {
    table: 'event_settings',
    key: ['singleton'],
    counter: 'switch_generation',
    why: 'collection’s switch generation, which every prepared approval to switch it on is bound to',
  },
  {
    table: 'judge_kind_disable_generations',
    key: ['kind'],
    counter: 'generation',
    why: 'each judge kind’s disable generation, which every prepared approval to switch it on is bound to',
  },
  {
    table: 'delivery_order_counters',
    key: ['rule_id', 'account_id', 'target_id'],
    counter: 'next_sequence',
    why: 'the sequence a target sees its deliveries in: no number goes to a second delivery',
  },
  {
    table: 'meta',
    key: ['key'],
    counter: 'value',
    where: "key = 'reset_epoch'",
    text: true,
    why: 'the reset epoch targets are told after a system reset',
  },
]);

/**
 * Usage that never goes backwards across a restore (§4): each table's live rows merged into the restored ones — a live
 * row wins over the restored row with its key, and a restored row the live database lacks stays. Each is a rolling
 * window a limit counts.
 */
export interface KeptUsage {
  readonly table: string;
  /** The columns that say two rows are one: its id, or for a log with no id of its own, what it records. */
  readonly key: readonly string[];
  /** Columns the restored database makes for itself, never carried: a log's own row id. */
  readonly own?: readonly string[] | undefined;
  /**
   * The row a live row's foreign key names, which the restored database must hold for the row to be written: a live
   * row whose parent it lacks is passed over (counted), never written dangling.
   */
  readonly needs?: { readonly column: string; readonly table: string; readonly key: string } | undefined;
  readonly why: string;
}

export const EVENTS_USAGE: readonly KeptUsage[] = Object.freeze([
  {
    table: 'judge_budget_reservations',
    key: ['id'],
    why: 'every call a judge made or holds, which the judge budget’s hourly and daily ceilings count',
  },
  {
    table: 'judge_test_charges',
    key: ['work_id'],
    why: 'each judge test, which a judge’s test limit counts',
  },
  {
    table: 'workflow_effects',
    key: ['rule_id', 'kind', 'at'],
    own: ['id'],
    why: 'each run, session, worktree, Linear write and event a workflow made, which its limits and the ceilings count',
  },
  {
    table: 'target_test_charges',
    key: ['target_id', 'charged_at'],
    own: ['id'],
    why: 'each target test, which a target’s test limit counts',
  },
  {
    table: 'delivery_cap_charges',
    key: ['delivery_id'],
    needs: { column: 'delivery_id', table: 'deliveries', key: 'id' },
    why: 'each delivery a workflow’s hourly delivery cap counts; one whose delivery the restored database does not hold cannot be written (its key names the delivery)',
  },
]);

/**
 * What a live usage row needs in the restored database to be written at all: the immutable version it names, copied
 * from the live database when the restored one lacks it — a rule version as no longer active, a judge version as
 * revoked — so a reservation made since the backup is kept without anything it names coming back into use.
 */
export const EVENTS_USAGE_PARENTS: readonly {
  readonly table: string;
  readonly key: readonly [string, string];
  readonly from: readonly { readonly table: string; readonly columns: readonly [string, string] }[];
}[] = Object.freeze([
  {
    table: 'rule_versions',
    key: ['rule_id', 'version'],
    from: [{ table: 'judge_budget_reservations', columns: ['rule_id', 'rule_version'] }],
  },
  {
    table: 'judge_versions',
    key: ['judge_id', 'version'],
    from: [
      { table: 'judge_budget_reservations', columns: ['judge_id', 'judge_version'] },
      { table: 'judge_test_charges', columns: ['judge_id', 'judge_version'] },
    ],
  },
]);

/**
 * Version numbers that never go backwards (§4, sixth review round): for each workflow, subscriber, target and judge,
 * the highest version the live database holds. The event service fills the restored database up to it with placeholder
 * versions, never in use, so the next version every allocator makes — the highest plus one — is above it.
 */
export const EVENTS_VERSION_FLOORS: readonly { readonly table: string; readonly object: string }[] = Object.freeze([
  { table: 'rule_versions', object: 'rule_id' },
  { table: 'subscriber_versions', object: 'subscriber_id' },
  { table: 'target_versions', object: 'target_id' },
  { table: 'judge_versions', object: 'judge_id' },
]);

/**
 * Checked and not kept: each is data the restore puts back, or a setting the restore switches off for another reason.
 * For the spec, and for the test that holds the list to the schema.
 */
export const EVENTS_NOT_KEPT: readonly { readonly table: string; readonly why: string }[] = Object.freeze([
  {
    table: 'lane_bindings',
    why: 'they end when collection goes off, by the database’s own trigger, so after a restore there are none: a window is bound again by the person',
  },
  {
    table: 'decision_sender_domains',
    why: 'written by every judged decision, for Analyse, and trimmed by expiry: data, restored with its decisions',
  },
  {
    table: 'workflow_settings',
    why: 'nothing writes it: its ceilings are the schema’s own, and so, in this build, are the Start sessions switch (off) and the native sessions’ limits',
  },
  {
    table: 'tenant_items',
    why: 'which workspace a target or subscriber is in: it follows the targets and subscribers restored',
  },
  { table: 'event_settings', why: 'collection: switched off as the service starts, and on again with its approval' },
  {
    table: 'active_versions',
    why: 'the workflows’ and judge kinds’ pointers: switched off as the service starts, each needing its approval again (the judge budget’s is kept, above)',
  },
  {
    table: 'subscriber_versions',
    why: 'subscribers: made inert as the service starts, each needing its approval again',
  },
]);

/**
 * A revocation or removal, which a restore never undoes (§4, eighth review round): every live one is merged into the
 * restored database as the service starts, in the same writer lease as the settings, the live one winning where it is
 * the stricter. `rows`: each live row is written in unless the restored database already holds one with its key, and
 * `later`, when named, keeps the later of the two times — a later account removal voids more. `revoked`: a version the
 * live database revoked is revoked in the restored one too, by its id, with the live `columns` (`where` picks the
 * revoked rows); a version the restored database does not hold is left to the placeholder versions.
 */
export interface KeptRevocation {
  readonly table: string;
  readonly mode: 'rows' | 'revoked';
  readonly key: readonly string[];
  readonly where?: string | undefined;
  readonly columns?: readonly string[] | undefined;
  readonly later?: string | undefined;
  readonly why: string;
}

export const EVENTS_REVOCATIONS: readonly KeptRevocation[] = Object.freeze([
  {
    table: 'object_revocations',
    mode: 'rows',
    key: ['kind', 'object_id', 'version'],
    why: 'a target or judge version removed: no delivery or judgement goes through it again',
  },
  {
    table: 'revocations',
    mode: 'rows',
    key: ['id'],
    why: 'the revocation ledger: what it holds stays revoked',
  },
  {
    table: 'account_revocations',
    mode: 'rows',
    key: ['source', 'account_id'],
    later: 'revoked_at',
    why: 'an account removed: nothing of it is collected or acted on again, and an activation from before it stays void',
  },
  {
    table: 'workflow_removals',
    mode: 'rows',
    key: ['rule_id'],
    why: 'a workflow removed: none of its versions, nor a new one, is made or switched on again',
  },
  {
    table: 'rule_versions',
    mode: 'revoked',
    key: ['id'],
    where: "state = 'revoked'",
    columns: ['state', 'approval_id', 'authorization_activation_id', 'activated_at', 'superseded_at', 'revoked_at'],
    why: 'a workflow version revoked: it is never in use again',
  },
  {
    table: 'judge_versions',
    mode: 'revoked',
    key: ['id'],
    where: 'revoked_at IS NOT NULL',
    columns: ['revoked_at'],
    why: 'a judge removed: its versions are never in use again',
  },
  {
    table: 'target_versions',
    mode: 'revoked',
    key: ['id'],
    where: 'revoked_at IS NOT NULL',
    columns: ['revoked_at'],
    why: 'a target version revoked',
  },
  {
    table: 'subscriber_versions',
    mode: 'revoked',
    key: ['id'],
    where: 'revoked_at IS NOT NULL',
    columns: ['revoked_at'],
    why: 'a subscriber version revoked',
  },
  {
    table: 'judge_kind_versions',
    mode: 'revoked',
    key: ['id'],
    where: 'revoked_at IS NOT NULL',
    columns: ['revoked_at'],
    why: 'a judge kind version revoked',
  },
]);

/**
 * `meta` values that keep their live value across a restore, written by core into the database it puts back before
 * any owner opens it (§4, eighth review round) — never carried in the note, since the owner reads them as it opens,
 * before the note. A key the live database lacks is taken out of the restored one, as it is live. Of the rest of
 * `meta`, `reset_epoch` is a counter (`EVENTS_COUNTERS`), `restored_by` and `restore_notes_acted` are the restore's own
 * and the owner's, and the others are the backup's.
 */
export const EVENTS_KEPT_LIVE_META: readonly { readonly key: string; readonly why: string }[] = Object.freeze([
  {
    key: 'event_secret_store',
    why: 'which store holds the event service’s master keys — the keychain or files: they are looked up where the live install keeps them, and a restore never moves them to disk',
  },
]);

/**
 * Restored as the backup holds them: the event service's data, its history and its own bookkeeping, none of which the
 * person sets and none of which can run again unapproved — what could run is switched off as the service starts.
 * With the lists above, every table of the event database is classified, and the schema test holds it so: a new table
 * cannot slip through.
 */
export const EVENTS_RESTORED: readonly { readonly table: string; readonly why: string }[] = Object.freeze(
  (
    [
      [
        'activation_baselines',
        'where a workflow being approved starts reading: an approval in progress, cancelled with collection off',
      ],
      [
        'activation_intents',
        'approvals in progress to switch something on: the waiting ones are cancelled as the service starts',
      ],
      [
        'activation_view_challenges',
        'the approval page’s challenges, each bound to an approval that is never restored',
      ],
      ['activations', 'what was switched on, and when: history'],
      ['cursors', 'where each source had read to: data'],
      ['decisions', 'what each workflow decided: data'],
      ['deliveries', 'deliveries and their outcomes: queued ones are cancelled as the service starts'],
      ['derived_authorizations', 'which workflow version authorised which: history of approved versions'],
      ['dryrun_log', 'what a dry run would have sent: data'],
      ['event_deliveries', 'events raised to subscribers: undelivered ones are cancelled as the service starts'],
      ['event_stream_log', 'the event stream’s log: data'],
      ['hold_resolution_claims', 'who resolves a held decision: follows its decision'],
      ['ingest', 'the events collected: data'],
      ['ingest_rules', 'which workflows each event met: data'],
      ['lane_windows', 'the sessions a lane last saw: data; the bindings themselves end'],
      [
        'linear_conversation_issues',
        'the issue each conversation’s workflow made, by a keyed hash, for a later message to find: data, kept 90 days',
      ],
      [
        'linear_conversation_key',
        'the key the conversations’ hashes were made with, sealed: follows the issues it finds',
      ],
      [
        'native_instruction_approvals',
        'the instruction files each approved version was approved against: follows the versions',
      ],
      ['native_session_deliveries', 'which started session a delivery went to: follows its deliveries'],
      ['native_session_items', 'what each started session was given, sealed: follows the sessions'],
      ['native_session_key', 'the key the sessions’ sender hashes were made with, sealed: follows the sessions'],
      ['native_sessions', 'the sessions Agent Comms started: data; a session’s conversation is Claude Code’s own'],
      ['native_summary_holds', 'summaries held for the person: follows their runs'],
      [
        'native_turns',
        'each turn of a started session: history; one recorded running is stopped as the service starts (SERVICE_RESTARTED)',
      ],
      ['operational_records', 'the service’s own records of its work: data'],
      ['queue_item_history', 'what happened to each queue item: history'],
      ['queue_items', 'the queue’s items: data'],
      ['replacement_drains', 'a version replacement in progress: follows its activation'],
      ['resend_status_high_water', 'how far Resend’s statuses were read: data'],
      ['resend_status_state', 'Resend’s statuses: data'],
      ['reset_barriers', 'a system reset in progress for each target: follows its targets'],
      ['reset_notices', 'what targets were told of a reset: history'],
      ['rule_activation_points', 'where each approved workflow version began: history'],
      ['schema_migrations', 'which migrations the database has: the service migrates it forward as it opens'],
      ['session_deliveries', 'what was handed to sessions: data'],
      ['session_queue', 'what waits for a session: data'],
      ['slack_reply_drains', 'a Slack reply watch in progress: follows its activation'],
      ['source_occurrence_resolutions', 'how each source’s occurrences were resolved: data'],
      ['source_projection_resolutions', 'how each occurrence was projected for each workflow: data'],
      ['source_scan_state', 'a source’s scan in progress: data'],
      ['source_stage_rule_debts', 'what a scan still owes each workflow: data'],
      ['stream_log', 'the stream’s log: data'],
      ['system_reset_outbox', 'a system reset waiting to be told: follows its targets'],
      ['target_version_references', 'which workflows and deliveries name each target version: follows them'],
      ['whatsapp_occurrences', 'the WhatsApp messages seen: data'],
      ['whatsapp_rule_admissions', 'which workflows each WhatsApp message met: data'],
      ['whatsapp_snapshot_heads', 'the WhatsApp snapshot reached: data'],
      ['whatsapp_snapshot_keys', 'the WhatsApp snapshot’s keys: data'],
      [
        'whatsapp_visibility',
        'which chat lists the service last applied, by digest: compared with the live lists, and brought up to them, before use',
      ],
      ['whatsapp_visible_units', 'what each chat list let through: follows the lists'],
      ['work_attempts', 'each piece of work tried: history'],
      ['worker_leases', 'work leased to a worker: the service’s own, renewed as it runs'],
      ['workflow_chain_requests', 'workflows one asked to run another: data'],
      ['workflow_events', 'what each run raised: data'],
      ['workflow_runs', 'each workflow run: the running and waiting ones are cancelled as the service starts'],
      ['workflow_steps', 'each run’s steps: follows its run'],
      ['workflow_waits', 'what a run waits for: follows its run'],
      ['workflow_worktrees', 'the worktrees runs made: data'],
    ] as const
  ).map(([table, why]) => ({ table, why })),
);

/** One value as JSON carries it: a BLOB as base64, an integer past 2^53 as its digits. */
export type KeptValue = string | number | null | { readonly $base64: string } | { readonly $bigint: string };

export interface KeptRows {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly KeptValue[])[];
}

/**
 * What `disable-on-start.json` carries: each table's live rows, by name; a table the live database lacks is absent.
 * `counters`, each `EVENTS_COUNTERS` table's live rows; absent from a note written before counters were carried — then
 * the event service cannot know them, and starts a new master key instead.
 */
export interface KeptLive {
  readonly version: 1;
  readonly tables: Readonly<Record<string, KeptRows>>;
  readonly counters?: Readonly<Record<string, KeptRows>> | undefined;
  /** Each `EVENTS_USAGE` table's live rows; and the versions they name (`EVENTS_USAGE_PARENTS`). */
  readonly usage?: Readonly<Record<string, KeptRows>> | undefined;
  readonly parents?: Readonly<Record<string, KeptRows>> | undefined;
  /** For each `EVENTS_VERSION_FLOORS` table, each object's highest live version, as `[id, version]`. */
  readonly floors?: Readonly<Record<string, readonly (readonly [string, number])[]>> | undefined;
  /** Each `EVENTS_REVOCATIONS` table's live revocations: its rows, or its revoked versions' key and columns. */
  readonly revocations?: Readonly<Record<string, KeptRows>> | undefined;
}

export function encodeKeptValue(value: unknown): KeptValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (value instanceof Uint8Array) return { $base64: Buffer.from(value).toString('base64') };
  if (typeof value === 'number' || typeof value === 'string') return value;
  return String(value);
}

/** A name as SQL takes it, quoted: only a plain table or column name. */
export function quotedSqlName(name: string): string {
  return quoted(name);
}

export function decodeKeptValue(value: unknown): string | number | bigint | Uint8Array | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'string') return value;
  if (typeof value === 'object') {
    const held = value as { $base64?: unknown; $bigint?: unknown };
    if (typeof held.$base64 === 'string') return Buffer.from(held.$base64, 'base64');
    if (typeof held.$bigint === 'string') return BigInt(held.$bigint);
  }
  throw new Error('a kept value is not one the restore wrote');
}

/** A table's name as SQL takes it: only names this list holds, quoted. */
function quoted(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`${name} is not a table or column name`);
  return `"${name}"`;
}

/**
 * The live rows of every table in `EVENTS_KEPT_LIVE`, read from the event database at `path` through a read-only
 * connection; null when there is no database there. A table the database does not have is left out, and so comes back
 * empty.
 */
export async function readKeptLive(path: string): Promise<KeptLive | null> {
  if (!existsSync(path)) return null;
  const { DatabaseSync } = await loadSearchSqlite();
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    database.exec('PRAGMA busy_timeout = 5000');
    const read = (table: string, where: string | undefined, only?: readonly string[]): KeptRows | undefined => {
      const all = (database.prepare(`PRAGMA table_info(${quoted(table)})`).all() as Array<{ name: string }>).map(
        (column) => column.name,
      );
      if (all.length === 0) return undefined;
      const columns = only === undefined ? all : only.filter((column) => all.includes(column));
      if (only !== undefined && columns.length !== only.length) return undefined;
      const statement = database.prepare(
        `SELECT ${columns.map(quoted).join(', ')} FROM ${quoted(table)}${where === undefined ? '' : ` WHERE ${where}`}`,
      );
      // Read as bigints, so none past 2^53 is lost; carried as numbers where they fit.
      statement.setReadBigInts(true);
      const rows = (statement.all() as Record<string, unknown>[]).map((row) =>
        columns.map((column) => {
          const value = row[column];
          if (typeof value === 'bigint' && value <= MAX_SAFE && value >= MIN_SAFE) return Number(value);
          return encodeKeptValue(value);
        }),
      );
      return { columns, rows };
    };
    const tables: Record<string, KeptRows> = {};
    for (const kept of EVENTS_KEPT_LIVE) {
      const rows = read(kept.table, kept.where);
      if (rows !== undefined) tables[kept.table] = rows;
    }
    const counters: Record<string, KeptRows> = {};
    for (const counter of EVENTS_COUNTERS) {
      const rows = read(counter.table, counter.where);
      if (rows !== undefined) counters[counter.table] = rows;
    }
    const has = (table: string) =>
      database.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !==
      undefined;
    const usage: Record<string, KeptRows> = {};
    for (const kept of EVENTS_USAGE) {
      const rows = read(kept.table, undefined);
      if (rows !== undefined) usage[kept.table] = rows;
    }
    const parents: Record<string, KeptRows> = {};
    for (const parent of EVENTS_USAGE_PARENTS) {
      const named = parent.from.filter((from) => has(from.table));
      if (!has(parent.table) || named.length === 0) continue;
      const [object, version] = parent.key.map(quoted) as [string, string];
      const rows = read(
        parent.table,
        named
          .map(
            (from) =>
              `EXISTS (SELECT 1 FROM ${quoted(from.table)} AS used WHERE used.${quoted(from.columns[0])} = ${quoted(parent.table)}.${object} AND used.${quoted(from.columns[1])} = ${quoted(parent.table)}.${version})`,
          )
          .join(' OR '),
      );
      if (rows !== undefined) parents[parent.table] = rows;
    }
    const floors: Record<string, (readonly [string, number])[]> = {};
    for (const floor of EVENTS_VERSION_FLOORS) {
      if (!has(floor.table)) continue;
      floors[floor.table] = (
        database
          .prepare(
            `SELECT ${quoted(floor.object)} AS id, MAX(version) AS version FROM ${quoted(floor.table)} GROUP BY 1`,
          )
          .all() as Array<{ id: string; version: number }>
      ).map((row) => [String(row.id), Number(row.version)] as const);
    }
    const revocations: Record<string, KeptRows> = {};
    for (const kept of EVENTS_REVOCATIONS) {
      const rows = read(
        kept.table,
        kept.where,
        kept.mode === 'revoked' ? [...kept.key, ...(kept.columns ?? [])] : undefined,
      );
      if (rows !== undefined) revocations[kept.table] = rows;
    }
    return { version: 1, tables, counters, usage, parents, floors, revocations };
  } finally {
    database.close();
  }
}

/**
 * The `EVENTS_KEPT_LIVE_META` values of the event database at `path`, each null when it has none; null when there is no
 * database there. Read through a read-only connection.
 */
export async function readKeptMeta(path: string): Promise<Record<string, string | null> | null> {
  if (!existsSync(path)) return null;
  const { DatabaseSync } = await loadSearchSqlite();
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    database.exec('PRAGMA busy_timeout = 5000');
    const values: Record<string, string | null> = {};
    const present =
      database.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get() !==
      undefined;
    for (const { key } of EVENTS_KEPT_LIVE_META) {
      const row = present
        ? (database.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)
        : undefined;
      values[key] = row?.value ?? null;
    }
    return values;
  } finally {
    database.close();
  }
}

/** Writes `values` into the event database at `path`, as `readKeptMeta` read them: a null takes the key out. */
export async function writeKeptMeta(path: string, values: Readonly<Record<string, string | null>>): Promise<void> {
  if (!existsSync(path)) return;
  const { DatabaseSync } = await loadSearchSqlite();
  const database = new DatabaseSync(path);
  try {
    database.exec('PRAGMA busy_timeout = 5000');
    database.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const { key } of EVENTS_KEPT_LIVE_META) {
        const value = values[key] ?? null;
        if (value === null) database.prepare('DELETE FROM meta WHERE key = ?').run(key);
        else {
          database
            .prepare(
              'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
            )
            .run(key, value);
        }
      }
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  } finally {
    database.close();
  }
}

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);
