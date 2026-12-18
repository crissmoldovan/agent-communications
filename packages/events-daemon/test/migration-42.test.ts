import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { applyMigrations, EVENT_MIGRATIONS, refuseNewerSchema } from '../src/store/migrations.ts';

/*
 * Migration 42 (design 2026-11-11-sub-navigation T1) adds the thread a message is in beside its own ids. It has no way
 * back, so it is tried from a database at schema 41 holding ingest rows of each channel: every row comes through as it
 * was, with no thread, and the column takes only an id — printable ASCII with no space — or nothing.
 */

function at41(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  applyMigrations(
    database,
    EVENT_MIGRATIONS.filter((migration) => migration.version <= 41),
  );
  return database;
}

const INGEST_COLUMNS =
  'event_id, installation_id, type, version, account_id, dedupe_key, occurred_at, observed_at, staged_at';

function seed(database: DatabaseSync): void {
  const row = database.prepare(
    `INSERT INTO ingest (${INGEST_COLUMNS}) VALUES (?, 'install-example', ?, 1, ?, ?, ?, ?, ?)`,
  );
  row.run('a'.repeat(32), 'gmail.message.received', 'ibx_EXAMPLE000000001', '["101","18c0a1","received"]', 1, 2, 2);
  row.run('b'.repeat(32), 'slack.message.posted', 'acc_EXAMPLE000000001', 'C0123ABCD/1700000000.123456', 3, 4, 4);
  row.run('c'.repeat(32), 'whatsapp.message.received', 'wa_EXAMPLE0000000001', 'chat-1/message-1', 5, 6, 6);
}

/** Migration 42 and those before it: the test stands at 42 as later ones come. */
const TO_42 = EVENT_MIGRATIONS.filter((migration) => migration.version <= 42);

const rowsOf = (database: DatabaseSync, sql: string): readonly Record<string, unknown>[] =>
  database
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));

test('a database at 41 comes through with every ingest row as it was, and none has a thread', () => {
  const database = at41();
  try {
    seed(database);
    const before = rowsOf(database, `SELECT ${INGEST_COLUMNS} FROM ingest ORDER BY event_id`);
    assert.equal(before.length, 3, 'the fixture holds what it means to');
    assert.throws(() => database.exec('SELECT thread_key FROM ingest'), /no such column/u);

    applyMigrations(database, TO_42);

    assert.deepEqual(rowsOf(database, `SELECT ${INGEST_COLUMNS} FROM ingest ORDER BY event_id`), before);
    assert.deepEqual(rowsOf(database, 'SELECT DISTINCT thread_key FROM ingest'), [{ thread_key: null }]);
    assert.equal(
      (database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value,
      '42',
    );
    assert.deepEqual(rowsOf(database, 'SELECT version, name FROM schema_migrations WHERE version = 42'), [
      { version: 42, name: 'ingest-thread-key-v1' },
    ]);
    assert.equal(
      (database.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check,
      'ok',
    );
  } finally {
    database.close();
  }
});

test('the thread column takes an id or nothing, never text', () => {
  const database = at41();
  try {
    applyMigrations(database, TO_42);
    const insert = database.prepare(
      `INSERT INTO ingest (${INGEST_COLUMNS}, thread_key) VALUES (?, 'install-example', 'gmail.message.received', 1,
        'ibx_EXAMPLE000000001', ?, 1, 2, 2, ?)`,
    );
    let sequence = 0;
    const put = (thread: string | null) => {
      sequence += 1;
      insert.run(String(sequence).padStart(32, '0'), `["${sequence}","m${sequence}","received"]`, thread);
    };
    for (const thread of [null, '18c0a1b2c3d4e5f6', 'C0123ABCD/1700000000.123456', 'x', 't'.repeat(1024)]) put(thread);
    for (const [what, thread] of [
      ['an empty one', ''],
      ['one with a space', 'thread one'],
      ['one with a line break', 'thread\none'],
      ['one with a tab', 'thread\tone'],
      ['one that is not ASCII', 'thréad'],
      ['one with a control character', 'thread\u0007'],
      ['one longer than 1,024 characters', 't'.repeat(1025)],
    ] as const)
      assert.throws(() => put(thread), /CHECK constraint failed/u, what);
  } finally {
    database.close();
  }
});

test('an older service refuses a database migration 42 has migrated', () => {
  const database = at41();
  try {
    applyMigrations(database, TO_42);
    assert.throws(
      () =>
        refuseNewerSchema(
          database,
          EVENT_MIGRATIONS.filter((migration) => migration.version <= 41),
        ),
      /schema version 42 is newer than this release's schema version 41/u,
    );
  } finally {
    database.close();
  }
});
