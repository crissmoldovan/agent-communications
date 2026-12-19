import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { applyMigrations, EVENT_MIGRATIONS, refuseNewerSchema } from '../src/store/migrations.ts';

/*
 * Migration 43 (events design D7's note of 2026-11-16; security review of phase 7b, M4) records when the person sent a
 * delivery that gave up again, so it is sent again once only. It has no way back, so it is tried from a database at
 * schema 42: the deliveries table comes through with every column as it was and a new one, empty, which takes a time or
 * nothing.
 */

function at42(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  applyMigrations(
    database,
    EVENT_MIGRATIONS.filter((migration) => migration.version <= 42),
  );
  return database;
}

/** Migration 43 and those before it: the test stands at 43 as later ones come. */
const TO_43 = EVENT_MIGRATIONS.filter((migration) => migration.version <= 43);

const columnsOf = (database: DatabaseSync): readonly string[] =>
  (database.prepare('PRAGMA table_info(deliveries)').all() as { name: string }[]).map((column) => column.name);

test('a database at 42 comes through with the deliveries table as it was, and one empty column more', () => {
  const database = at42();
  try {
    const before = columnsOf(database);
    assert.ok(before.includes('dead_letter_expires_at'), 'the fixture is the table it means to be');
    assert.ok(!before.includes('resent_at'));
    applyMigrations(database, TO_43);
    assert.deepEqual(columnsOf(database), [...before, 'resent_at']);
    assert.equal(
      (database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value,
      '43',
    );
    assert.deepEqual(
      database
        .prepare('SELECT version, name FROM schema_migrations WHERE version = 43')
        .all()
        .map((row) => ({ ...row })),
      [{ version: 43, name: 'delivery-resent-at-v1' }],
    );
    const resent = (
      database.prepare('PRAGMA table_info(deliveries)').all() as {
        name: string;
        dflt_value: unknown;
        notnull: number;
      }[]
    ).find((column) => column.name === 'resent_at');
    assert.equal(resent?.notnull, 0, 'a delivery from before has none, and may be sent again once');
    assert.equal(resent?.dflt_value, null);
    assert.equal(
      (database.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check,
      'ok',
    );
  } finally {
    database.close();
  }
});

test('an older service refuses a database migration 43 has migrated', () => {
  const database = at42();
  try {
    applyMigrations(database, TO_43);
    assert.throws(
      () =>
        refuseNewerSchema(
          database,
          EVENT_MIGRATIONS.filter((migration) => migration.version <= 42),
        ),
      /schema version 43 is newer than this release's schema version 42/u,
    );
  } finally {
    database.close();
  }
});
