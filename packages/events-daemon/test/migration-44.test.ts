import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { applyMigrations, EVENT_MIGRATIONS, refuseNewerSchema } from '../src/store/migrations.ts';

/*
 * Migration 44 (screens rework design 2026-11-16, board `workflows.html`: "version 1, saved Mon") keeps when a workflow's
 * version was saved. It has no way back, so it is tried from a database at schema 43 that already holds versions: the
 * rule_versions table comes through with every column and every row as they were, and a new column, empty for each row
 * from before, which takes a time or nothing.
 */

function at43(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  applyMigrations(
    database,
    EVENT_MIGRATIONS.filter((migration) => migration.version <= 43),
  );
  return database;
}

/** Migration 44 and those before it: the test stands at 44 as later ones come. */
const TO_44 = EVENT_MIGRATIONS.filter((migration) => migration.version <= 44);

const columnsOf = (database: DatabaseSync): readonly string[] =>
  (database.prepare('PRAGMA table_info(rule_versions)').all() as { name: string }[]).map((column) => column.name);

const rows = (database: DatabaseSync): unknown[] =>
  database
    .prepare('SELECT * FROM rule_versions ORDER BY id')
    .all()
    .map((row) => ({ ...row }));

/** Two versions as 43 keeps them: one switched on, then replaced; one never switched on. */
function withVersions(database: DatabaseSync): void {
  database
    .prepare(
      `INSERT INTO rule_versions
         (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at,
          superseded_at, revoked_at)
       VALUES ('invoices@1', 'invoices', 1, '{"version":1}', 'digest-1', 'superseded', 'ap-1', 'act-1', 10, 20, NULL)`,
    )
    .run();
  database
    .prepare(
      `INSERT INTO rule_versions (id, rule_id, version, document, digest)
       VALUES ('invoices@2', 'invoices', 2, '{"version":2}', 'digest-2')`,
    )
    .run();
}

test('a database at 43 with versions comes through with each row as it was, and one empty column more', () => {
  const database = at43();
  try {
    withVersions(database);
    const before = columnsOf(database);
    const kept = rows(database);
    assert.ok(before.includes('activated_at'), 'the fixture is the table it means to be');
    assert.ok(!before.includes('created_at'));
    applyMigrations(database, TO_44);
    assert.deepEqual(columnsOf(database), [...before, 'created_at']);
    assert.deepEqual(
      rows(database),
      kept.map((row) => ({ ...(row as object), created_at: null })),
      'every version from before is kept as it was, and says nothing of when it was saved',
    );
    assert.equal(
      (database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value,
      '44',
    );
    assert.deepEqual(
      database
        .prepare('SELECT version, name FROM schema_migrations WHERE version = 44')
        .all()
        .map((row) => ({ ...row })),
      [{ version: 44, name: 'rule-version-created-at-v1' }],
    );
    const created = (
      database.prepare('PRAGMA table_info(rule_versions)').all() as {
        name: string;
        dflt_value: unknown;
        notnull: number;
      }[]
    ).find((column) => column.name === 'created_at');
    assert.equal(created?.notnull, 0);
    assert.equal(created?.dflt_value, null);
    assert.equal(
      (database.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check,
      'ok',
    );
    assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    database.close();
  }
});

test('the new column takes a time in whole milliseconds, or nothing, and nothing below zero', () => {
  const database = at43();
  try {
    applyMigrations(database, TO_44);
    const insert = database.prepare(
      `INSERT INTO rule_versions (id, rule_id, version, document, digest, created_at)
       VALUES (?, 'saved', ?, '{}', 'digest', ?)`,
    );
    insert.run('saved@1', 1, 1_700_000_000_000);
    insert.run('saved@2', 2, null);
    assert.throws(() => insert.run('saved@3', 3, -1), /CHECK constraint failed/u);
    assert.throws(() => insert.run('saved@4', 4, 'Mon'), /cannot store TEXT value in INTEGER column/u);
    assert.deepEqual(
      database
        .prepare("SELECT id, created_at FROM rule_versions WHERE rule_id = 'saved' ORDER BY id")
        .all()
        .map((row) => ({ ...row })),
      [
        { id: 'saved@1', created_at: 1_700_000_000_000 },
        { id: 'saved@2', created_at: null },
      ],
    );
  } finally {
    database.close();
  }
});

test('an older service refuses a database migration 44 has migrated', () => {
  const database = at43();
  try {
    applyMigrations(database, TO_44);
    assert.throws(
      () =>
        refuseNewerSchema(
          database,
          EVENT_MIGRATIONS.filter((migration) => migration.version <= 43),
        ),
      /schema version 44 is newer than this release's schema version 43/u,
    );
  } finally {
    database.close();
  }
});
