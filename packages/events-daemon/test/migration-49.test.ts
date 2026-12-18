import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { linearConnectionOwner } from '../src/domain/linear-connections.ts';
import { applyMigrations, EVENT_MIGRATIONS } from '../src/store/migrations.ts';

/*
 * Migration 49 (design 2026-11-26-linear-app-connect D4): a Linear connection says how it was made — with a key, or
 * approved in Linear through the organisation's app — the client id a renewal uses, the Linear user who is "you", and
 * whether its approval still holds; and its slot table admits the app's token bundle, `linear-app`, for a connection and
 * nothing else. It has no way back, and it rebuilds the table every key is named in, so it is tried from a database at
 * 48 holding every shape of slot the event service writes. Every key here is a made-up sealed value.
 */

const CONNECTION = 'lnc_AAAAAAAAAAAAAAAA';
const ORGANIZATION = '11111111-1111-4111-8111-111111111111';

function at48(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  applyMigrations(
    database,
    EVENT_MIGRATIONS.filter((migration) => migration.version <= 48),
  );
  return database;
}

/** Migration 49 and those before it: the test stands at 49 as later ones come. */
const TO_49 = EVENT_MIGRATIONS.filter((migration) => migration.version <= 49);

function slot(
  database: DatabaseSync,
  owner: readonly [kind: string, id: string, version: number],
  purpose: string,
  generation: number,
  lifecycle: string,
  digest = `owner-${owner[1]}`,
): void {
  database
    .prepare(
      `INSERT INTO event_secret_generations
         (owner_kind, owner_id, owner_version, purpose, generation, owner_digest, secret_digest, encrypted_ref,
          lifecycle, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .run(
      ...owner,
      purpose,
      generation,
      digest,
      `secret-${owner[1]}-${purpose}-${generation}`,
      Buffer.from(`sealed-${owner[1]}-${generation}`),
      lifecycle,
      1_780_000_000_000 + generation,
    );
}

function connection(database: DatabaseSync, id = CONNECTION, organization = ORGANIZATION): void {
  database
    .prepare(
      `INSERT INTO linear_connections
         (id, tenant, name, organization_id, organization_name, organization_url_key, teams, viewer_email, viewer_name,
          created_at, updated_at)
       VALUES (?, 'acme', ?, ?, 'Acme Linear', 'acme', '[]', 'ana@example.test', 'Ana', 1, 2)`,
    )
    .run(id, `north-${id.slice(-4)}`, organization);
}

function seed(database: DatabaseSync): void {
  slot(database, ['target', 'hook', 1], 'secret-url', 1, 'retired');
  slot(database, ['target', 'hook', 1], 'secret-url', 2, 'current');
  slot(database, ['target', 'hook', 1], 'webhook-signing', 1, 'current');
  slot(database, ['subscriber', 'stream', 1], 'sse-bearer', 1, 'current');
  slot(database, ['judge', 'jev', 1], 'judge-key', 1, 'current');
  slot(database, ['provider', 'linear', 1], 'provider-key', 1, 'current');
  slot(database, ['provider', 'openrouter', 1], 'provider-key', 1, 'current');
  connection(database);
  slot(database, ['linear-connection', CONNECTION, 1], 'linear-key', 1, 'retired');
  slot(database, ['linear-connection', CONNECTION, 1], 'linear-key', 2, 'current');
}

const rows = (database: DatabaseSync, sql: string) =>
  database
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));

const SLOTS = 'SELECT * FROM event_secret_generations ORDER BY owner_kind, owner_id, purpose, generation';

test('migration 49 moves a schema-48 database up with every row kept, and sets schema_version 49', () => {
  const database = at48();
  try {
    seed(database);
    const slotsBefore = rows(database, SLOTS);
    const connectionsBefore = rows(database, 'SELECT * FROM linear_connections');
    assert.equal(slotsBefore.length, 9, 'the fixture holds every shape of slot');
    applyMigrations(database, TO_49);
    assert.deepEqual(rows(database, SLOTS), slotsBefore, 'every slot is copied as it was');
    const [after] = rows(database, 'SELECT * FROM linear_connections');
    assert.deepEqual(
      after,
      { ...connectionsBefore[0], auth: 'key', app_client_id: null, me_id: null, me_name: null, auth_state: 'ready' },
      'a connection made before is a key connection, ready, with no app and no "you"',
    );
    assert.equal(
      (database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value,
      '49',
    );
    assert.deepEqual(
      { ...(database.prepare('SELECT name FROM schema_migrations WHERE version = 49').get() as object) },
      { name: 'linear-app-connect-v1' },
    );
    // The slot table's own index came back with it: one current generation a slot.
    assert.throws(
      () => slot(database, ['linear-connection', CONNECTION, 1], 'linear-key', 3, 'current'),
      /UNIQUE constraint failed/u,
    );
  } finally {
    database.close();
  }
});

test('a linear-app bundle is admitted for a Linear connection, and refused for every other owner', () => {
  const database = at48();
  try {
    seed(database);
    assert.throws(
      () => slot(database, ['linear-connection', CONNECTION, 1], 'linear-app', 1, 'current'),
      /CHECK constraint failed/u,
      'not before 49',
    );
    applyMigrations(database, TO_49);
    const owner = linearConnectionOwner(CONNECTION);
    slot(database, ['linear-connection', CONNECTION, 1], 'linear-app', 1, 'current', owner.digest);
    assert.throws(
      () => slot(database, ['linear-connection', CONNECTION, 1], 'linear-app', 2, 'current'),
      /UNIQUE constraint failed/u,
      'one current bundle a connection',
    );
    for (const kind of ['target', 'subscriber', 'judge', 'provider'] as const) {
      assert.throws(
        () => slot(database, [kind, kind === 'provider' ? 'linear' : 'x', 1], 'linear-app', 9, 'current'),
        /CHECK constraint failed/u,
        kind,
      );
    }
    assert.throws(
      () => slot(database, ['linear-connection', CONNECTION, 1], 'provider-key', 9, 'current'),
      /CHECK constraint failed/u,
      'a connection holds only its key or its bundle',
    );
  } finally {
    database.close();
  }
});

test('a connection says how it was made and whether its approval holds, in closed words', () => {
  const database = at48();
  try {
    applyMigrations(database, TO_49);
    connection(database);
    const set = (sql: string, ...values: (string | null)[]) =>
      database.prepare(`UPDATE linear_connections SET ${sql} WHERE id = ?`).run(...values, CONNECTION);
    set(
      "auth = 'app', app_client_id = ?, me_id = ?, me_name = ?",
      '0123456789abcdef0123456789abcdef',
      ORGANIZATION,
      'Ana',
    );
    set("auth_state = 'needs-approval'");
    set("auth_state = 'ready'");
    for (const [what, sql, values] of [
      ['another way of connecting', "auth = 'oauth'", []],
      ['no way of connecting', 'auth = NULL', []],
      ['another state', "auth_state = 'refreshing'", []],
      ['no state', 'auth_state = NULL', []],
      ['a client id too short', 'app_client_id = ?', ['abc']],
      ['a client id of other characters', 'app_client_id = ?', ['0123456789 abcdef']],
      ['a "you" with no name', 'me_name = NULL', []],
      ['a "you" with no id', 'me_id = NULL', []],
    ] as const) {
      assert.throws(() => set(sql, ...values), /CHECK constraint failed|NOT NULL constraint failed/u, what);
    }
  } finally {
    database.close();
  }
});
