import { randomBytes } from 'node:crypto';
import { lstat, readdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import {
  canonicalJson,
  decodeKeptValue,
  EVENTS_COUNTERS,
  EVENTS_KEPT_LIVE,
  EVENTS_REVOCATIONS,
  EVENTS_USAGE,
  EVENTS_USAGE_PARENTS,
  EVENTS_VERSION_FLOORS,
  type KeptLive,
  type KeptRows,
  quotedSqlName,
  sha256Hex,
} from '@agentcomms/core';
import type { EventDatabase } from '../store/database.ts';
import type { ActivationRuntime } from './activations.ts';
import { cancelEventDeliveriesInTransaction } from './events/event-ledger.ts';
import { JudgeKinds } from './judge-kinds.ts';
import type { EventLifecycle } from './lifecycle.ts';
import { purgeRevokedRuleWork } from './replacements.ts';
import { disableRule } from './revocations.ts';

/**
 * A database core's `backup restore` put back (design 2026-11-20-backups-before-updates §4): nothing that ran before
 * runs until the person says so again. As the owner starts, before any sweep, recovery or tick:
 *
 * - **collection is switched off**, as `disable-all` leaves it — what waited for an approval is cancelled with it;
 * - **every workflow that was on is switched off** through `rule disable`'s own path: its versions stay, and each needs
 *   its approval again (`rule enable`). Enable-all names only workflows with an active pointer, so switching collection
 *   on again re-arms none of these;
 * - **every judge kind is switched off** through its own disable, which raises its disable generation: each needs its
 *   standing approval to come on again;
 * - **every subscriber is made inert again**, its undelivered events cancelled: each needs its approval again
 *   (`subscriber enable`), which only an inert version takes. Enable-all never names a subscriber.
 *
 * - **no window reads a lane**: every lane binding ends, as it ends when collection goes off.
 *
 * Then the person's own settings are written back as they were live (`writeBackKeptLive`), and the note is recorded as
 * acted on (`recordActedOn`). What it switched off, by count, for the service's log and the audit line.
 */
export interface RestoredSwitchOff {
  readonly workflows: number;
  readonly judgeKinds: number;
  readonly subscribers: number;
}

export async function switchOffRestoredDatabase(input: {
  readonly database: EventDatabase;
  readonly lifecycle: Pick<EventLifecycle, 'disableAll'>;
  readonly activations: ActivationRuntime;
  readonly now: () => number;
}): Promise<RestoredSwitchOff> {
  const { database, activations, now } = input;
  await input.lifecycle.disableAll();
  const rules = (
    database.database.prepare("SELECT DISTINCT object_id FROM active_versions WHERE kind = 'rule'").all() as Array<{
      object_id: string;
    }>
  ).map((row) => row.object_id);
  for (const ruleId of rules) await disableRule(database, activations, ruleId);
  const kinds = (
    database.database
      .prepare("SELECT DISTINCT object_id FROM active_versions WHERE kind = 'judge-kind'")
      .all() as Array<{
      object_id: string;
    }>
  ).map((row) => row.object_id);
  const judgeKinds = new JudgeKinds({ store: database, now, activations });
  for (const kind of kinds) {
    try {
      judgeKinds.disable(kind);
    } catch {
      // A kind this release does not offer cannot go through its own disable: its pointer goes all the same, so it
      // cannot run, and it needs its approval to come back as any other.
      database.immediate(() =>
        database.database.prepare("DELETE FROM active_versions WHERE kind = 'judge-kind' AND object_id = ?").run(kind),
      );
    }
  }
  const subscribers = database.immediate(() => {
    const active = database.database
      .prepare("SELECT subscriber_id, version FROM subscriber_versions WHERE state = 'active'")
      .all() as Array<{ subscriber_id: string; version: number }>;
    const at = now();
    for (const row of active) {
      cancelEventDeliveriesInTransaction(
        database.database,
        { subscriberId: row.subscriber_id, subscriberVersion: row.version },
        at,
        'SWITCHED_OFF',
      );
      database.database
        .prepare(
          `UPDATE subscriber_versions SET state = 'inert', approval_id = NULL, activated_at = NULL
            WHERE subscriber_id = ? AND version = ? AND state = 'active'`,
        )
        .run(row.subscriber_id, row.version);
    }
    return active.length;
  });
  // No window reads a lane of what ran before: the bindings end with collection off, as disable-all ends them — said
  // here too, for a database whose collection was already off and so fired no trigger.
  database.immediate(() => database.database.prepare('DELETE FROM lane_bindings').run());
  return { workflows: rules.length, judgeKinds: kinds.length, subscribers };
}

// ── The person's own settings, kept live ─────────────────────────────────────────────────────────────────────────

/**
 * What the write-back did: `live`, the live rows written (`rows`); `backup`, no live values were known, so the
 * restored rows stay; `failed`, they could not be written, so the restored rows stay too, and `reason` says why.
 */
export interface KeptLiveWritten {
  readonly outcome: 'live' | 'backup' | 'failed';
  readonly rows: number;
  readonly reason?: string | undefined;
}

function schemaColumns(database: EventDatabase, table: string): { names: string[]; key: string[] } {
  const columns = database.database.prepare(`PRAGMA table_info(${quotedSqlName(table)})`).all() as Array<{
    name: string;
    pk: number;
  }>;
  return {
    names: columns.map((column) => column.name),
    key: columns
      .filter((column) => column.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map((column) => column.name),
  };
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The person's own settings (`EVENTS_KEPT_LIVE`, design 2026-11-20-backups-before-updates §4) written back over the
 * restored rows, in one transaction: each `replace` table's restored rows go and the live ones take their place; a
 * `merge` table's live rows are written over the restored by their key, and the restored rows the live ones lack stay
 * — the judge budget's versions, which the restored reservations point at, and the master keys. A table the live
 * database did not have comes back empty. No live values known (`kept` null) leaves the restored rows as they are;
 * so does a write-back that fails, rolled back whole and said. It never throws: nothing here may stop the start.
 */
export function writeBackKeptLive(database: EventDatabase, kept: KeptLive | null): KeptLiveWritten {
  if (kept === null) return { outcome: 'backup', rows: 0 };
  try {
    const rows = database.immediate(() => {
      for (const entry of [...EVENTS_KEPT_LIVE].reverse()) {
        if (entry.mode !== 'replace' || schemaColumns(database, entry.table).names.length === 0) continue;
        database.database
          .prepare(
            `DELETE FROM ${quotedSqlName(entry.table)}${entry.where === undefined ? '' : ` WHERE ${entry.where}`}`,
          )
          .run();
      }
      let written = 0;
      for (const entry of EVENTS_KEPT_LIVE) {
        const schema = schemaColumns(database, entry.table);
        const held = kept.tables[entry.table];
        if (schema.names.length === 0 || held === undefined) continue;
        const usable = held.columns
          .map((column, index) => ({ column, index }))
          .filter(({ column }) => schema.names.includes(column));
        if (usable.length === 0) continue;
        const columns = usable.map(({ column }) => quotedSqlName(column)).join(', ');
        const values = usable.map(() => '?').join(', ');
        const others = usable.filter(({ column }) => !schema.key.includes(column));
        const upsert =
          entry.mode === 'merge' && schema.key.length > 0
            ? ` ON CONFLICT (${schema.key.map(quotedSqlName).join(', ')}) DO ${
                others.length === 0
                  ? 'NOTHING'
                  : `UPDATE SET ${others.map(({ column }) => `${quotedSqlName(column)} = excluded.${quotedSqlName(column)}`).join(', ')}`
              }`
            : '';
        const insert = database.database.prepare(
          `INSERT INTO ${quotedSqlName(entry.table)} (${columns}) VALUES (${values})${upsert}`,
        );
        for (const row of held.rows) {
          insert.run(...(usable.map(({ index }) => decodeKeptValue(row[index])) as never[]));
          written += 1;
        }
      }
      return written;
    });
    return { outcome: 'live', rows };
  } catch (error) {
    return { outcome: 'failed', rows: 0, reason: message(error) };
  }
}

// ── Usage never goes backwards ──────────────────────────────────────────────────────────────────────────────────

/**
 * What the usage merge did: live rows written, the versions copied in so they could be, and the live rows passed over
 * because the row their key names is not in the restored database (a cap charge whose delivery came after the backup).
 */
export interface UsageMerged {
  readonly rows: number;
  readonly parents: number;
  readonly passed: number;
}

/**
 * Every `EVENTS_USAGE` table's live rows merged into the restored ones (§4), in one transaction: a live row wins over
 * the restored row with its key — taken out and written whole, so no state machine reads it as a transition — and a
 * restored row the live database lacks stays. What a live row names that the restored database lacks
 * (`EVENTS_USAGE_PARENTS`) is copied in first, so every foreign key holds: a rule version as no longer active, a judge
 * version as revoked — kept as history, never in use. Throws, rolled back whole, when it cannot be done.
 */
export function mergeUsage(database: EventDatabase, kept: KeptLive, now: number): UsageMerged {
  return database.immediate(() => {
    let parents = 0;
    for (const parent of EVENTS_USAGE_PARENTS) {
      const held = kept.parents?.[parent.table];
      const schema = schemaColumns(database, parent.table).names;
      if (held === undefined || schema.length === 0) continue;
      const at = (name: string) => held.columns.indexOf(name);
      const usable = held.columns.filter((column) => schema.includes(column));
      const exists = database.database.prepare(
        `SELECT 1 AS present FROM ${quotedSqlName(parent.table)} WHERE ${quotedSqlName(parent.key[0])} = ? AND ${quotedSqlName(parent.key[1])} = ?`,
      );
      const insert = database.database.prepare(
        `INSERT INTO ${quotedSqlName(parent.table)} (${usable.map(quotedSqlName).join(', ')}) VALUES (${usable.map(() => '?').join(', ')})`,
      );
      for (const row of held.rows) {
        const value = (name: string) => decodeKeptValue(row[at(name)]);
        if (exists.get(value(parent.key[0]) as never, value(parent.key[1]) as never) !== undefined) continue;
        const values = usable.map((column) => {
          // Never in use here: an active rule version comes in revoked, and so does every judge version.
          if (parent.table === 'rule_versions' && column === 'state' && value('state') === 'active') return 'revoked';
          if (column === 'revoked_at') {
            const revoked = value('revoked_at');
            const revokes =
              parent.table === 'judge_versions' || (parent.table === 'rule_versions' && value('state') === 'active');
            return revoked === null && revokes ? now : revoked;
          }
          return value(column);
        });
        insert.run(...(values as never[]));
        parents += 1;
      }
    }
    let rows = 0;
    let passed = 0;
    for (const usage of EVENTS_USAGE) {
      const held = kept.usage?.[usage.table];
      const schema = schemaColumns(database, usage.table).names;
      if (held === undefined || schema.length === 0) continue;
      const own = new Set(usage.own ?? []);
      const usable = held.columns
        .map((column, index) => ({ column, index }))
        .filter(({ column }) => schema.includes(column) && !own.has(column));
      const at = (name: string) => held.columns.indexOf(name);
      const where = usage.key.map((name) => `${quotedSqlName(name)} IS ?`).join(' AND ');
      const remove = database.database.prepare(`DELETE FROM ${quotedSqlName(usage.table)} WHERE ${where}`);
      const insert = database.database.prepare(
        `INSERT INTO ${quotedSqlName(usage.table)} (${usable.map(({ column }) => quotedSqlName(column)).join(', ')})
         VALUES (${usable.map(() => '?').join(', ')})`,
      );
      // A row whose foreign key names a row the restored database lacks is passed over, never written dangling.
      const needs = usage.needs;
      const parent =
        needs === undefined || schemaColumns(database, needs.table).names.length === 0
          ? undefined
          : database.database.prepare(
              `SELECT 1 AS present FROM ${quotedSqlName(needs.table)} WHERE ${quotedSqlName(needs.key)} = ?`,
            );
      for (const row of held.rows) {
        if (needs !== undefined) {
          if (parent === undefined || parent.get(decodeKeptValue(row[at(needs.column)]) as never) === undefined) {
            passed += 1;
            continue;
          }
        }
        remove.run(...(usage.key.map((name) => decodeKeptValue(row[at(name)])) as never[]));
        insert.run(...(usable.map(({ index }) => decodeKeptValue(row[index])) as never[]));
        rows += 1;
      }
    }
    return { rows, parents, passed };
  });
}

// ── Revocations are never undone ──────────────────────────────────────────────────────────────────────────────

/**
 * Every live revocation and removal (`EVENTS_REVOCATIONS`, §4, eighth review round) merged into the restored database, in
 * one transaction: each live revocation or removal row written in unless one with its key is there — an account's
 * removal at the later of its two times — and each version the live database revoked revoked here too, with the live
 * columns; a workflow version newly revoked has its work purged as `rule remove` purges it. A version the restored
 * database does not hold is left to the placeholder versions. Throws, rolled back whole, when it cannot be done.
 */
export function mergeRevocations(database: EventDatabase, kept: KeptLive, now: number): number {
  return database.immediate(() => {
    let merged = 0;
    for (const revocation of EVENTS_REVOCATIONS) {
      const held = kept.revocations?.[revocation.table];
      const schema = schemaColumns(database, revocation.table).names;
      if (held === undefined || schema.length === 0) continue;
      const at = (name: string) => held.columns.indexOf(name);
      if (revocation.key.some((name) => at(name) === -1 || !schema.includes(name))) continue;
      const where = revocation.key.map((name) => `${quotedSqlName(name)} IS ?`).join(' AND ');
      const keyOf = (row: readonly unknown[]) =>
        revocation.key.map((name) => decodeKeptValue(row[at(name)])) as never[];
      if (revocation.mode === 'rows') {
        const usable = held.columns.filter((column) => schema.includes(column));
        const present = database.database.prepare(
          `SELECT ${revocation.later === undefined ? '1' : quotedSqlName(revocation.later)} AS value FROM ${quotedSqlName(revocation.table)} WHERE ${where}`,
        );
        const insert = database.database.prepare(
          `INSERT INTO ${quotedSqlName(revocation.table)} (${usable.map(quotedSqlName).join(', ')}) VALUES (${usable.map(() => '?').join(', ')})`,
        );
        const later =
          revocation.later === undefined
            ? undefined
            : database.database.prepare(
                `UPDATE ${quotedSqlName(revocation.table)} SET ${quotedSqlName(revocation.later)} = ? WHERE ${where}`,
              );
        for (const row of held.rows) {
          const found = present.get(...keyOf(row)) as { value: unknown } | undefined;
          if (found === undefined) {
            insert.run(...(usable.map((column) => decodeKeptValue(row[at(column)])) as never[]));
            merged += 1;
          } else if (later !== undefined && revocation.later !== undefined) {
            const live = Number(decodeKeptValue(row[at(revocation.later)]));
            if (live > Number(found.value)) {
              later.run(...([live, ...keyOf(row)] as never[]));
              merged += 1;
            }
          }
        }
        continue;
      }
      const columns = (revocation.columns ?? []).filter((column) => schema.includes(column) && at(column) !== -1);
      if (columns.length === 0) continue;
      const revokedHere =
        revocation.table === 'rule_versions' ? "state IS 'revoked'" : `${quotedSqlName('revoked_at')} IS NOT NULL`;
      const current = database.database.prepare(
        `SELECT ${revocation.table === 'rule_versions' ? 'rule_id, version, ' : ''}${revokedHere} AS revoked FROM ${quotedSqlName(revocation.table)} WHERE ${where}`,
      );
      const update = database.database.prepare(
        `UPDATE ${quotedSqlName(revocation.table)} SET ${columns.map((column) => `${quotedSqlName(column)} = ?`).join(', ')} WHERE ${where}`,
      );
      for (const row of held.rows) {
        const here = current.get(...keyOf(row)) as { revoked: number; rule_id?: string; version?: number } | undefined;
        if (here === undefined || Number(here.revoked) === 1) continue;
        update.run(...([...columns.map((column) => decodeKeptValue(row[at(column)])), ...keyOf(row)] as never[]));
        if (revocation.table === 'rule_versions' && here.rule_id !== undefined && here.version !== undefined) {
          purgeRevokedRuleWork(database.database, here.rule_id, [Number(here.version)], now);
          database.database
            .prepare("DELETE FROM active_versions WHERE kind = 'rule' AND object_id = ? AND version = ?")
            .run(here.rule_id, Number(here.version));
        }
        merged += 1;
      }
    }
    return merged;
  });
}

/** The most placeholders made for one object: a gap wider than this is filled at its top. */
const PLACEHOLDERS_MAX = 500;

/**
 * Version numbers never go backwards (§4, decision of the sixth review round): for each workflow, subscriber, target and
 * judge the restored database holds at a lower highest version than the live one did, placeholder versions fill the
 * gap up to the live highest — so every allocator that numbers the next version as the highest plus one (the app's
 * workflow save, the rule editor, subscribers, judge setup) lands above every number the live database used, unchanged.
 * Each placeholder repeats the restored latest document under its own number and is never in use: a workflow's is never
 * approved (no state, no save time), and every other kind's is revoked. An object the restored database lacks gets
 * none: there is nothing restored to number after. Returns how many were made.
 */
export function insertVersionPlaceholders(database: EventDatabase, kept: KeptLive, now: number): number {
  return database.immediate(() => {
    let made = 0;
    for (const floor of EVENTS_VERSION_FLOORS) {
      const held = kept.floors?.[floor.table];
      const schema = schemaColumns(database, floor.table).names;
      if (held === undefined || schema.length === 0) continue;
      const latest = database.database.prepare(
        `SELECT version, document FROM ${quotedSqlName(floor.table)} WHERE ${quotedSqlName(floor.object)} = ? ORDER BY version DESC LIMIT 1`,
      );
      const revokes = schema.includes('revoked_at') && floor.table !== 'rule_versions';
      const insert = database.database.prepare(
        `INSERT INTO ${quotedSqlName(floor.table)} (id, ${quotedSqlName(floor.object)}, version, document, digest${revokes ? ', revoked_at' : ''})
         VALUES (?, ?, ?, ?, ?${revokes ? ', ?' : ''})`,
      );
      for (const [id, version] of held) {
        const row = latest.get(id) as { version: number; document: string } | undefined;
        if (row === undefined || Number(row.version) >= version) continue;
        const document = JSON.parse(row.document) as Record<string, unknown>;
        for (let next = Math.max(Number(row.version) + 1, version - PLACEHOLDERS_MAX + 1); next <= version; next += 1) {
          const placeholder = canonicalJson({ ...document, version: next });
          insert.run(
            ...([`${id}@${next}`, id, next, placeholder, sha256Hex(placeholder), ...(revokes ? [now] : [])] as never[]),
          );
          made += 1;
        }
      }
    }
    return made;
  });
}

/**
 * With no trusted live values (§4, sixth round) — no live database, one that could not be read, a note no recorded
 * restore wrote, or a write-back that failed — the settings that let something reach further come back empty rather
 * than as the backup had them: no relay and no folder a session may work in, and no judge budget (its pointer removed;
 * its versions stay, which the reservations name). Keys, projects, test cases and local models keep the backup's rows.
 */
export function clearUntrustedSettings(database: EventDatabase): void {
  database.immediate(() => {
    if (schemaColumns(database, 'agent_session_settings').names.length > 0) {
      database.database.prepare('DELETE FROM agent_session_settings').run();
    }
    database.database.prepare("DELETE FROM active_versions WHERE kind = 'judge-budget'").run();
  });
}

/**
 * The switch-off in plain SQL, in one transaction (§4, sixth round): what the start does when the switch-off through
 * each part's own path failed. Collection off with its generation raised; every workflow's and judge kind's pointer
 * gone, every judge kind's disable generation raised; every subscriber inert; every lane binding ended; every workflow
 * run cancelled; every delivery that was queued or waiting to retry cancelled; every approval that waited, cancelled.
 */
export function plainSwitchOff(database: EventDatabase, now: number): void {
  database.immediate(() => {
    const run = (sql: string, ...args: unknown[]) => database.database.prepare(sql).run(...(args as never[]));
    const kinds = new Set(
      (
        database.database
          .prepare(
            `SELECT kind FROM judge_kind_disable_generations
             UNION SELECT object_id AS kind FROM active_versions WHERE kind = 'judge-kind'`,
          )
          .all() as Array<{ kind: string }>
      ).map((row) => row.kind),
    );
    for (const kind of kinds) {
      run(
        'INSERT OR IGNORE INTO judge_kind_disable_generations (kind, generation, disabled_at) VALUES (?, 0, ?)',
        kind,
        now,
      );
      run(
        'UPDATE judge_kind_disable_generations SET generation = generation + 1, disabled_at = ? WHERE kind = ?',
        now,
        kind,
      );
    }
    run("DELETE FROM active_versions WHERE kind IN ('rule', 'judge-kind')");
    run(
      "UPDATE subscriber_versions SET state = 'inert', approval_id = NULL, activated_at = NULL WHERE state = 'active'",
    );
    run('DELETE FROM lane_bindings');
    run(
      "UPDATE workflow_runs SET state = 'cancelled', end_code = 'SWITCHED_OFF', encrypted_record = NULL, updated_at = ? WHERE state IN ('held', 'running', 'waiting')",
      now,
    );
    run(
      "UPDATE deliveries SET state = 'cancelled', encrypted_record = NULL, lease_until = NULL, next_at = NULL WHERE state IN ('queued', 'retryable')",
    );
    run(
      `UPDATE event_deliveries SET state = 'cancelled', lease_until = NULL, next_at = NULL, attempt_id = NULL,
         lease_token = NULL, last_error_code = 'SWITCHED_OFF' WHERE state IN ('queued', 'retryable')`,
    );
    run(
      "UPDATE activation_intents SET status = 'cancelled', updated_at = ? WHERE status IN ('pending', 'pending-completion')",
      now,
    );
    run(
      'UPDATE event_settings SET enabled = 0, switch_generation = switch_generation + 1, changed_at = ? WHERE singleton = 1',
      now,
    );
  });
}

// ── Counters never go backwards ───────────────────────────────────────────────────────────────────────────────

/** What raising the counters did: rows raised to their live value, and rows only live, written back whole. */
export interface CountersRaised {
  readonly raised: number;
  readonly added: number;
}

/**
 * Every `EVENTS_COUNTERS` row at the higher of its live and restored value (§4, "counters never go backwards"), in one
 * transaction: a row only in the backup keeps the backup's value, and a row only live is written back whole. Above all
 * `nonce_counters`: a master key's use count rewound by a restore would let it seal past its bound. Throws rather than
 * leave one rewound — the start stops, and the note stays for the next.
 */
export function raiseCounters(database: EventDatabase, counters: Readonly<Record<string, KeptRows>>): CountersRaised {
  return database.immediate(() => {
    let raised = 0;
    let added = 0;
    for (const counter of EVENTS_COUNTERS) {
      const held = counters[counter.table];
      const schema = schemaColumns(database, counter.table).names;
      if (held === undefined || schema.length === 0) continue;
      const usable = held.columns
        .map((column, index) => ({ column, index }))
        .filter(({ column }) => schema.includes(column));
      const at = (name: string) => held.columns.indexOf(name);
      if ([...counter.key, counter.counter].some((name) => at(name) === -1 || !schema.includes(name))) {
        throw new Error(`${counter.table} has no ${[...counter.key, counter.counter].join(', ')} to carry`);
      }
      const where = counter.key.map((name) => `${quotedSqlName(name)} = ?`).join(' AND ');
      const select = database.database.prepare(
        `SELECT ${quotedSqlName(counter.counter)} AS value FROM ${quotedSqlName(counter.table)} WHERE ${where}`,
      );
      const update = database.database.prepare(
        `UPDATE ${quotedSqlName(counter.table)} SET ${quotedSqlName(counter.counter)} = ? WHERE ${where}`,
      );
      const insert = database.database.prepare(
        `INSERT INTO ${quotedSqlName(counter.table)} (${usable.map(({ column }) => quotedSqlName(column)).join(', ')})
         VALUES (${usable.map(() => '?').join(', ')})`,
      );
      const number = (value: unknown): bigint =>
        typeof value === 'bigint' ? value : BigInt(Math.trunc(Number(value ?? 0)));
      for (const row of held.rows) {
        const key = counter.key.map((name) => decodeKeptValue(row[at(name)])) as never[];
        const live = decodeKeptValue(row[at(counter.counter)]);
        select.setReadBigInts(true);
        const restored = select.get(...key) as { value: unknown } | undefined;
        if (restored === undefined) {
          insert.run(...(usable.map(({ index }) => decodeKeptValue(row[index])) as never[]));
          added += 1;
        } else if (number(live) > number(restored.value)) {
          update.run(...([counter.text === true ? String(number(live)) : number(live), ...key] as never[]));
          raised += 1;
        }
      }
    }
    return { raised, added };
  });
}

/**
 * Clears the mark core's restore left in the database it put back (`meta` `restored_by`, design
 * 2026-11-20-backups-before-updates §4, seventh round): an owner has started on it, so an undo of that restore is no
 * longer the exact one. Never throws: a database that cannot take the write is one no undo finds exact either way.
 */
export function clearRestoredMarker(database: EventDatabase): void {
  try {
    database.immediate(() => database.database.prepare("DELETE FROM meta WHERE key = 'restored_by'").run());
  } catch {
    // Left marked: the exact undo also asks for its note under its own name, which a start takes aside.
  }
}

// ── The restore's note ───────────────────────────────────────────────────────────────────────────────────────────

/** A note a restore left, by whatever is at its path: what it carries, and what it is, so it is acted on once. */
export interface RestoreNote {
  readonly path: string;
  /** Its own id, when it is a note this release wrote; otherwise its inode and time, which a rename keeps. */
  readonly identity: { readonly id?: string | undefined; readonly ino: number; readonly mtimeMs: number };
  readonly kind: 'file' | 'folder' | 'link' | 'other';
  readonly kept: KeptLive | null;
  /** Why it carries no live values, when it says. */
  readonly keptWhy?: string | undefined;
  /** The restore it was written by (`.last-restore.json`'s `restoreId`), when it says. */
  readonly restore?: string | undefined;
}

/** Where a note goes once it is taken, before anything is acted on: a name the restore never writes, so never acted twice. */
export const HANDLED_NOTE_PREFIX = 'disable-on-start.handled-';

/** The meta key that records each note acted on, so a note that cannot be removed is acted on only once. */
const ACTED_KEY = 'restore_notes_acted';

function keptOf(value: unknown): KeptLive | null {
  if (value === null || typeof value !== 'object') return null;
  const tables = (value as { tables?: unknown }).tables;
  if ((value as { version?: unknown }).version !== 1 || tables === null || typeof tables !== 'object') return null;
  return value as KeptLive;
}

async function readNote(path: string): Promise<RestoreNote | null> {
  const info = await lstat(path).catch(() => null);
  if (info === null) return null;
  const kind = info.isSymbolicLink() ? 'link' : info.isFile() ? 'file' : info.isDirectory() ? 'folder' : 'other';
  let id: string | undefined;
  let kept: KeptLive | null = null;
  let keptWhy: string | undefined;
  let restore: string | undefined;
  if (kind === 'file') {
    try {
      const parsed = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
      if (typeof parsed.id === 'string' && /^[0-9a-f]{16}$/.test(parsed.id)) id = parsed.id;
      if (typeof parsed.restore === 'string' && /^[0-9a-f]{16}$/.test(parsed.restore)) restore = parsed.restore;
      kept = keptOf(parsed.kept);
      const why = parsed.keptWhy ?? parsed.keptUnread;
      if (typeof why === 'string') keptWhy = why.slice(0, 300);
    } catch {
      // A note that cannot be read still counts: it carries no live values, so the restored rows stay.
    }
  }
  return {
    path,
    identity: { id, ino: Number(info.ino), mtimeMs: info.mtimeMs },
    kind,
    kept,
    ...(keptWhy === undefined ? {} : { keptWhy }),
    ...(restore === undefined ? {} : { restore }),
  };
}

/**
 * Whether a note is its restore's (§4): it names the restore that wrote it, and the last restore core recorded
 * (`<data>/backups/.last-restore.json`) is that one — running, done, or failed after it touched something. Only a bound
 * note's live values and counts are trusted; one that is not is still acted on to switch everything off, which can
 * only make less run, and its contents are ignored.
 */
export async function noteBound(note: RestoreNote, dataDir: string): Promise<boolean> {
  if (note.restore === undefined) return false;
  try {
    const last = JSON.parse(await readFile(join(dataDir, 'backups', '.last-restore.json'), 'utf8')) as {
      restoreId?: unknown;
      state?: unknown;
    };
    return (
      last.restoreId === note.restore && (last.state === 'running' || last.state === 'done' || last.state === 'failed')
    );
  } catch {
    return false;
  }
}

/** Every note there: the one by the restore's name, then any taken earlier and not yet removed. */
export async function restoreNotes(folder: string, noteName: string): Promise<RestoreNote[]> {
  const found: RestoreNote[] = [];
  const named = await readNote(join(folder, noteName));
  if (named !== null) found.push(named);
  for (const name of (await readdir(folder).catch(() => [] as string[])).sort()) {
    if (!name.startsWith(HANDLED_NOTE_PREFIX)) continue;
    const note = await readNote(join(folder, name));
    if (note !== null) found.push(note);
  }
  return found;
}

function sameNote(a: RestoreNote['identity'], b: RestoreNote['identity']): boolean {
  if (a.id !== undefined || b.id !== undefined) return a.id === b.id;
  return a.ino === b.ino && a.mtimeMs === b.mtimeMs;
}

function actedNotes(database: EventDatabase): Array<RestoreNote['identity'] & { path?: string }> {
  const row = database.database.prepare('SELECT value FROM meta WHERE key = ?').get(ACTED_KEY) as
    | { value: string }
    | undefined;
  try {
    const parsed = row === undefined ? [] : (JSON.parse(row.value) as unknown);
    return Array.isArray(parsed) ? (parsed as Array<RestoreNote['identity'] & { path?: string }>) : [];
  } catch {
    return [];
  }
}

/** Whether this database was already switched off for `note`: then it is not acted on again, only removed. */
export function actedOn(database: EventDatabase, note: RestoreNote): boolean {
  return actedNotes(database).some((acted) => sameNote(acted, note.identity));
}

/** Records `notes` as acted on, in the database they were acted on — the last twenty kept. */
export function recordActedOn(database: EventDatabase, notes: readonly RestoreNote[]): void {
  const acted = [...actedNotes(database), ...notes.map((note) => ({ ...note.identity, path: note.path }))].slice(-20);
  database.immediate(() =>
    database.database
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(ACTED_KEY, JSON.stringify(acted)),
  );
}

/** The note by the restore's name, taken to a handled name before anything is acted on; null when it could not be. */
export async function takeNote(note: RestoreNote, folder: string): Promise<string | null> {
  const handled = join(
    folder,
    `${HANDLED_NOTE_PREFIX}${randomBytes(4).toString('hex')}${note.kind === 'file' ? '.json' : ''}`,
  );
  try {
    await rename(note.path, handled);
    return handled;
  } catch {
    return null;
  }
}
