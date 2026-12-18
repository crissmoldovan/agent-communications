import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { applyMigrations, EVENT_MIGRATIONS } from '../src/store/migrations.ts';

/*
 * Migration 48 (kept findings design 2026-11-23 §4): `discover_findings`, one row a kept finding, its plain columns
 * content-free and everything anyone wrote in its sealed record. It has no way back, so it is tried from a database at
 * 47: every table and row from before comes through as it was, and the new table takes only what §4 keeps.
 */

function at47(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  applyMigrations(
    database,
    EVENT_MIGRATIONS.filter((migration) => migration.version <= 47),
  );
  return database;
}

/** Migration 48 and those before it: the test stands at 48 as later ones come. */
const TO_48 = EVENT_MIGRATIONS.filter((migration) => migration.version <= 48);

const tables = (database: DatabaseSync): readonly string[] =>
  (
    database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]
  ).map(({ name }) => name);

const columns = (database: DatabaseSync, table: string): readonly string[] =>
  (database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(({ name }) => name);

const ROW = {
  id: 'fnd_0123456789abcdef',
  workspace: 'acme',
  group_kind: 'slack-conversation',
  group_key: 'a'.repeat(64),
  fingerprint: 'b'.repeat(64),
  first_found_at: 1_000,
  found_at: 2_000,
  mark: 'new',
  removed_at: null,
  made_rule_id: null,
  created_at: 1_000,
  encrypted_record: new Uint8Array([1, 2, 3]),
};

const insert = (database: DatabaseSync, row: Readonly<Record<string, unknown>>) =>
  database
    .prepare(
      `INSERT INTO discover_findings (${Object.keys(row).join(', ')})
       VALUES (${Object.keys(row)
         .map(() => '?')
         .join(', ')})`,
    )
    .run(...(Object.values(row) as never[]));

test('migration 48 creates discover_findings from 47 and sets schema_version 48', () => {
  const database = at47();
  try {
    database
      .prepare(
        `INSERT INTO rule_versions (id, rule_id, version, document, digest)
         VALUES ('supplier-invoices@1', 'supplier-invoices', 1, '{"version":1}', 'digest-1')`,
      )
      .run();
    const before = tables(database);
    const kept = database.prepare('SELECT * FROM rule_versions').all();
    assert.ok(!before.includes('discover_findings'), 'the fixture is at 47');
    applyMigrations(database, TO_48);
    assert.deepEqual(
      tables(database).filter((name) => !before.includes(name)),
      ['discover_findings'],
    );
    assert.deepEqual(database.prepare('SELECT * FROM rule_versions').all(), kept);
    assert.deepEqual(columns(database, 'discover_findings'), Object.keys(ROW));
    const indexes = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'discover_findings' AND sql IS NOT NULL",
      )
      .all() as { name: string }[];
    assert.deepEqual(
      indexes.map(({ name }) => name),
      ['discover_findings_workspace'],
      'one index serves the list, a group’s kept ones and the bound',
    );
    assert.equal(
      (database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value,
      '48',
    );
    assert.deepEqual(
      { ...(database.prepare('SELECT name FROM schema_migrations WHERE version = 48').get() as object) },
      { name: 'discover-findings-v1' },
    );
  } finally {
    database.close();
  }
});

test('a kept finding holds only what §4 keeps, in its shapes, its record sealed and never empty', () => {
  const database = at47();
  try {
    applyMigrations(database, TO_48);
    insert(database, ROW);
    assert.throws(() => insert(database, ROW), /UNIQUE|PRIMARY KEY/u, 'one row a finding');
    let n = 0;
    for (const [what, change] of [
      ['an id that is not fnd_ and 16 hex', { id: 'fnd_0123456789ABCDEF' }],
      ['a group of another kind', { group_kind: 'whatsapp-chat' }],
      ['a group key that is not a hash', { group_key: 'C0SUPPORT1' }],
      ['a fingerprint that is not a hash', { fingerprint: 'x'.repeat(64) }],
      ['a mark of another word', { mark: 'seen' }],
      ['no record', { encrypted_record: null }],
      ['a workspace of no word', { workspace: '' }],
      ['a made workflow of no id', { made_rule_id: '' }],
    ] as const) {
      n += 1;
      assert.throws(
        () => insert(database, { ...ROW, id: `fnd_${String(n).padStart(16, '0')}`, ...change }),
        /CHECK|NOT NULL/u,
        what,
      );
    }
  } finally {
    database.close();
  }
});
