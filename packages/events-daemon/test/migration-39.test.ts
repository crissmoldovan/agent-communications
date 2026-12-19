import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { activationDocumentDigest, canonicalActivationDocument } from '../src/domain/activation-documents.ts';
import { linearConnectionOwner } from '../src/domain/linear-connections.ts';
import { applyMigrations, EVENT_MIGRATIONS, refuseNewerSchema } from '../src/store/migrations.ts';

/*
 * Migration 39 (design 2026-11-06-workspaces WS25, §13) has no way back, and it rebuilds the table every key is named in.
 * So it is tried from a database at schema 38 holding every shape of slot the event service writes, and what comes out
 * is compared field by field. Every key here is a made-up sealed value.
 */

function at38(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  applyMigrations(
    database,
    EVENT_MIGRATIONS.filter((migration) => migration.version <= 38),
  );
  return database;
}

function slot(
  database: DatabaseSync,
  owner: readonly [kind: string, id: string, version: number],
  purpose: string,
  generation: number,
  lifecycle: string,
  expiresAt: number | null = null,
): void {
  database
    .prepare(
      `INSERT INTO event_secret_generations
         (owner_kind, owner_id, owner_version, purpose, generation, owner_digest, secret_digest, encrypted_ref,
          lifecycle, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      ...owner,
      purpose,
      generation,
      `owner-${owner[1]}`,
      `secret-${owner[1]}-${generation}`,
      Buffer.from(`sealed-${owner[1]}-${generation}`),
      lifecycle,
      expiresAt,
      1_780_000_000_000 + generation,
    );
}

function seed(database: DatabaseSync): void {
  slot(database, ['target', 'hook', 1], 'secret-url', 1, 'retired');
  slot(database, ['target', 'hook', 1], 'secret-url', 2, 'current');
  slot(database, ['target', 'hook', 1], 'webhook-signing', 1, 'overlap', 1_790_000_000_000);
  slot(database, ['target', 'hook', 1], 'webhook-signing', 2, 'current');
  slot(database, ['subscriber', 'stream', 1], 'sse-bearer', 1, 'current');
  slot(database, ['subscriber', 'off-this-mac', 1], 'webhook-signing', 1, 'current');
  slot(database, ['subscriber', 'off-this-mac', 1], 'secret-url', 1, 'current');
  slot(database, ['judge', 'jev', 1], 'judge-key', 1, 'current');
  for (const provider of ['typesafe', 'openrouter', 'anthropic', 'linear', 'vercel', 'openai'])
    slot(database, ['provider', provider, 1], 'provider-key', 1, 'current');
}

const rows = (database: DatabaseSync) =>
  (database.prepare('SELECT * FROM event_secret_generations').all() as Record<string, unknown>[])
    .map((row) => ({ key: JSON.stringify(row), row }))
    .sort((left, right) => left.key.localeCompare(right.key))
    .map(({ row }) => row);

const connection = (database: DatabaseSync, over: Readonly<Record<string, unknown>> = {}): void => {
  const values = {
    id: `lnc_${'a'.repeat(16)}`,
    tenant: 'acme',
    name: 'example-north',
    organization_id: 'org-north',
    organization_name: 'example-north',
    organization_url_key: 'example-north',
    teams: '[]',
    created_at: 1,
    updated_at: 1,
    ...over,
  };
  database
    .prepare(
      `INSERT INTO linear_connections
         (id, tenant, name, organization_id, organization_name, organization_url_key, teams, created_at, updated_at)
       VALUES (:id, :tenant, :name, :organization_id, :organization_name, :organization_url_key, :teams, :created_at,
               :updated_at)`,
    )
    .run(values as never);
};

test('a database at 38 comes through with every secret row as it was', () => {
  const database = at38();
  seed(database);
  const before = rows(database);
  assert.equal(before.length, 14, 'the fixture holds every shape it means to');

  applyMigrations(
    database,
    EVENT_MIGRATIONS.filter((migration) => migration.version <= 39),
  );

  assert.deepEqual(rows(database), before);
  assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal((database.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
  assert.equal(
    (database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value,
    '39',
  );
  // The index that keeps one current key per slot came back with its table, and still holds.
  const index = database
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'event_secret_generations_current'")
    .get() as { sql: string } | undefined;
  assert.match(index?.sql ?? '', /WHERE lifecycle = 'current'/u);
  assert.throws(() => slot(database, ['provider', 'openrouter', 1], 'provider-key', 2, 'current'), /UNIQUE/u);
  // The temporary table it was rebuilt through is gone.
  const leftover = database
    .prepare("SELECT name FROM sqlite_master WHERE name LIKE 'event_secret_generations_v%'")
    .all();
  assert.deepEqual(leftover, []);
  database.close();
});

test('every old word keeps working after it, and the old Linear slot is still a provider', () => {
  const database = at38();
  applyMigrations(database);
  seed(database);
  assert.equal(rows(database).length, 14);
  assert.throws(() => slot(database, ['provider', 'someone-else', 1], 'provider-key', 1, 'current'), /CHECK/u);
  assert.throws(() => slot(database, ['judge', 'jev', 2], 'provider-key', 1, 'current'), /CHECK/u);
  database.close();
});

test('the same organization id twice is refused, anywhere on this Mac', () => {
  const database = at38();
  applyMigrations(database);
  connection(database);
  assert.throws(
    () =>
      connection(database, {
        id: `lnc_${'b'.repeat(16)}`,
        tenant: 'northwind',
        name: 'another-name',
      }),
    /UNIQUE constraint failed: linear_connections\.organization_id/u,
  );
  database.close();
});

test('one workspace can hold several, each with its own name', () => {
  const database = at38();
  applyMigrations(database);
  connection(database);
  connection(database, { id: `lnc_${'b'.repeat(16)}`, name: 'example-labs', organization_id: 'org-labs' });
  assert.throws(
    () => connection(database, { id: `lnc_${'c'.repeat(16)}`, organization_id: 'org-third' }),
    /UNIQUE constraint failed: linear_connections\.tenant, linear_connections\.name/u,
  );
  database.close();
});

test('a connection’s id and name, and its teams, keep to their shape', () => {
  const database = at38();
  applyMigrations(database);
  const third = { organization_id: 'org-third', name: 'third' };
  assert.throws(() => connection(database, { ...third, id: 'lnc_short' }), /CHECK/u);
  assert.throws(() => connection(database, { ...third, id: `abc_${'a'.repeat(16)}` }), /CHECK/u);
  assert.throws(() => connection(database, { ...third, name: '' }), /CHECK/u);
  assert.throws(() => connection(database, { ...third, name: 'x'.repeat(81) }), /CHECK/u);
  assert.throws(() => connection(database, { ...third, teams: 'not json' }), /CHECK/u);
  database.close();
});

test('a linear-key row with another owner kind is refused, and so is another purpose on a connection', () => {
  const database = at38();
  applyMigrations(database);
  const owner = linearConnectionOwner(`lnc_${'a'.repeat(16)}`);
  slot(database, [owner.kind, owner.id, owner.version], 'linear-key', 1, 'current');
  for (const kind of ['target', 'subscriber', 'judge', 'provider'])
    assert.throws(() => slot(database, [kind, 'linear', 1], 'linear-key', 1, 'current'), /CHECK/u, kind);
  for (const purpose of ['provider-key', 'judge-key', 'webhook-signing', 'secret-url', 'sse-bearer'])
    assert.throws(
      () => slot(database, [owner.kind, owner.id, owner.version], purpose, 2, 'retired'),
      /CHECK/u,
      purpose,
    );
  database.close();
});

test('the ledger records 39, and an older binary refuses it', () => {
  const database = at38();
  applyMigrations(
    database,
    EVENT_MIGRATIONS.filter((migration) => migration.version <= 39),
  );
  assert.deepEqual(
    database
      .prepare('SELECT version, name FROM schema_migrations WHERE version > 38 ORDER BY version')
      .all()
      .map((row) => ({ ...row })),
    [{ version: 39, name: 'linear-connections-v1' }],
  );
  // A release that stops at 38.
  const older = EVENT_MIGRATIONS.filter((migration) => migration.version <= 38);
  assert.throws(
    () => refuseNewerSchema(database, older),
    /schema version 39 is newer than this release's schema version 38/u,
  );
  assert.throws(() => applyMigrations(database, older), /newer/u);
  // A reused number under another name is refused too.
  const renamed = EVENT_MIGRATIONS.map((migration) =>
    migration.version === 39 ? { ...migration, name: 'something-else-v1' } : migration,
  );
  assert.throws(() => applyMigrations(database, renamed), /does not match its ledger name/u);
  database.close();
});

test('running it again does nothing, and a failure part way leaves 38 as it was', () => {
  const database = at38();
  seed(database);
  const before = rows(database);
  const migration = EVENT_MIGRATIONS.find(({ version }) => version === 39);
  assert.ok(migration);
  for (const failAt of migration.statements.keys()) {
    assert.throws(() =>
      applyMigrations(database, EVENT_MIGRATIONS, {
        beforeStatement: ({ migration: running, statementIndex }) => {
          if (running.version === 39 && statementIndex === failAt) throw new Error(`stopped at ${failAt}`);
        },
      }),
    );
    assert.deepEqual(rows(database), before, `stopped at statement ${failAt}`);
    assert.equal(
      (database.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number }).version,
      38,
    );
    assert.equal(
      database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'linear_connections'").get(),
      undefined,
      `stopped at statement ${failAt}`,
    );
  }
  applyMigrations(database);
  assert.deepEqual(rows(database), before);
  applyMigrations(database);
  assert.deepEqual(rows(database), before);
  database.close();
});

test('no stored document digest moves', async () => {
  const vectors = JSON.parse(
    await readFile(new URL('./fixtures/activation-documents-v1.json', import.meta.url), 'utf8'),
  ) as {
    readonly name: string;
    readonly document: Parameters<typeof canonicalActivationDocument>[0];
    readonly canonical: string;
    readonly digest: string;
  }[];
  assert.ok(vectors.length > 0);
  for (const vector of vectors) {
    assert.equal(canonicalActivationDocument(vector.document), vector.canonical, vector.name);
    assert.equal(activationDocumentDigest(vector.document), vector.digest, vector.name);
  }
  // A stored row's own bytes and digest are carried over untouched: the migration does not name these tables.
  const migration = EVENT_MIGRATIONS.find(({ version }) => version === 39);
  for (const statement of migration?.statements ?? [])
    assert.doesNotMatch(statement, /\b(rule_versions|target_versions|subscriber_versions|judge_versions)\b/u);
});
