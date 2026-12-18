import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { applyMigrations, EVENT_MIGRATIONS } from '../src/store/migrations.ts';

/*
 * Migration 47 (design 2026-11-22-describe-linear §7.1): the thread's issue — `linear_conversation_issues`, its one
 * lookup index, and the singleton `linear_conversation_key`. It has no way back, so it is tried from a database at 46:
 * every table and row from before comes through as it was, and the new tables take only what §7 keeps.
 */

function at46(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  applyMigrations(
    database,
    EVENT_MIGRATIONS.filter((migration) => migration.version <= 46),
  );
  return database;
}

/** Migration 47 and those before it: the test stands at 47 as later ones come. */
const TO_47 = EVENT_MIGRATIONS.filter((migration) => migration.version <= 47);

const tables = (database: DatabaseSync): readonly string[] =>
  (
    database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[]
  ).map(({ name }) => name);

const columns = (database: DatabaseSync, table: string): readonly string[] =>
  (database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(({ name }) => name);

const ROW = {
  tenant: 'acme',
  account_id: 'slk_ACMECONVERSATION',
  conversation: 'a'.repeat(64),
  connection_id: 'lnc_acmeACMEacmeACME',
  team_id: '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11',
  issue_id: '0f3c2b1a-9e8d-4c7b-8a6f-5e4d3c2b1a09',
  identifier: 'ACME-7',
  url: 'https://linear.app/acme/issue/ACME-7',
  rule_id: 'client-issues',
  run_id: 'run-1',
  made_at: 1_000,
  expires_at: 1_000 + 90 * 86_400_000,
};

const insert = (database: DatabaseSync, row: Readonly<Record<string, unknown>>) =>
  database
    .prepare(
      `INSERT INTO linear_conversation_issues (${Object.keys(row).join(', ')})
       VALUES (${Object.keys(row)
         .map(() => '?')
         .join(', ')})`,
    )
    .run(...(Object.values(row) as never[]));

test('a database at 46 comes through with every table as it was, and the thread’s issue tables beside them', () => {
  const database = at46();
  try {
    database
      .prepare(
        `INSERT INTO rule_versions (id, rule_id, version, document, digest)
         VALUES ('client-issues@1', 'client-issues', 1, '{"version":1}', 'digest-1')`,
      )
      .run();
    const before = tables(database);
    const kept = database.prepare('SELECT * FROM rule_versions').all();
    assert.ok(!before.includes('linear_conversation_issues'), 'the fixture is at 46');
    applyMigrations(database, TO_47);
    assert.deepEqual(
      tables(database).filter((name) => !before.includes(name)),
      ['linear_conversation_issues', 'linear_conversation_key'],
    );
    assert.deepEqual(database.prepare('SELECT * FROM rule_versions').all(), kept);
    assert.deepEqual(columns(database, 'linear_conversation_issues'), Object.keys(ROW));
    assert.deepEqual(columns(database, 'linear_conversation_key'), ['singleton', 'encrypted_key']);
    const indexes = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'linear_conversation_issues' AND sql IS NOT NULL",
      )
      .all() as { name: string }[];
    assert.deepEqual(
      indexes.map(({ name }) => name),
      ['linear_conversation_issues_find'],
      'one index serves the find',
    );
    assert.equal(
      (database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value,
      '47',
    );
    assert.deepEqual(
      { ...(database.prepare('SELECT name FROM schema_migrations WHERE version = 47').get() as object) },
      { name: 'linear-conversation-issues-v1' },
    );
  } finally {
    database.close();
  }
});

test('the thread’s issue holds only what §7 keeps, in its shapes, once per issue, and one key', () => {
  const database = at46();
  try {
    applyMigrations(database, TO_47);
    insert(database, ROW);
    // The same issue for the same conversation is one row.
    assert.throws(() => insert(database, ROW), /UNIQUE|PRIMARY KEY/u);
    for (const [what, change] of [
      ['a conversation that is not a hash', { conversation: 'C0ACME/1700000000.000100' }],
      ['a connection that is not one', { connection_id: 'acme' }],
      ['a team that is not a Linear id', { team_id: 'ACME' }],
      ['an issue that is not a Linear id', { issue_id: 'ACME-7' }],
      ['an address that is not https', { url: 'http://linear.app/acme/issue/ACME-7' }],
      ['an end before it was made', { expires_at: 1_000 }],
    ] as const)
      assert.throws(
        () => insert(database, { ...ROW, issue_id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', ...change }),
        /CHECK/u,
        what,
      );
    database.prepare("INSERT INTO linear_conversation_key (singleton, encrypted_key) VALUES (1, X'00')").run();
    assert.throws(
      () => database.prepare("INSERT INTO linear_conversation_key (singleton, encrypted_key) VALUES (2, X'00')").run(),
      /CHECK/u,
    );
  } finally {
    database.close();
  }
});
