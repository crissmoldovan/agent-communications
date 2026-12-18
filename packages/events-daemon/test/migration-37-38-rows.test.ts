import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { applyMigrations, EVENT_MIGRATIONS } from '../src/store/migrations.ts';

/*
 * Migrations 37 and 38 rebuild four tables a person's machine already holds rows in: the key slots, the judge-kind
 * versions, the kinds' disable generations and the budget reservations. A database at schema 36, with rows of the shapes
 * the event service writes, comes through with every row as it was, and with what those tables must keep doing.
 */

const REBUILT = [
  'event_secret_generations',
  'judge_budget_reservations',
  'judge_kind_disable_generations',
  'judge_kind_versions',
] as const;

const JEV = {
  judgeId: 'jev',
  version: 1,
  kind: 'typesafe',
  provider: 'openrouter',
  model: 'typesafe/jev-1.14',
  endpoint: 'https://openrouter.ai/api/v1/systemone',
  promptTemplate: 'typesafe-jev-noul-v1',
  protocol: 'noul',
};
const LOCAL = {
  judgeId: 'local-model',
  version: 1,
  kind: 'local-endpoint',
  provider: 'ollama',
  model: 'nimble',
  endpoint: 'http://127.0.0.1:11434/v1/systemone',
  approvedAddressSet: ['127.0.0.1'],
  promptTemplate: 'local-noul-v1',
  protocol: 'noul',
};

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

function reservation(
  database: DatabaseSync,
  values: {
    readonly id: string;
    readonly judgeId: string;
    readonly judgeKind: string;
    readonly state: string;
    readonly provider: string;
    readonly settled?: boolean;
    readonly released?: boolean;
  },
): void {
  database
    .prepare(
      `INSERT INTO judge_budget_reservations
         (id, work_id, work_scope, source, account_id, event_id, rule_id, rule_version, judge_id, judge_version,
          judge_kind, budget_version, provider, global_ledger_key, state, estimated_input_tokens, actual_input_tokens,
          concurrency_owned, reserved_at, in_flight_at, settled_at, released_at, switch_generation)
       VALUES (?, ?, 'source-owned', 'gmail', 'account-1', ?, 'mail-subject', 1, ?, 1, ?, 1, ?, 'installation', ?, 120, ?,
               ?, 1780000000000, ?, ?, ?, 3)`,
    )
    .run(
      values.id,
      `judge:${values.id}`,
      `event-${values.id}`,
      values.judgeId,
      values.judgeKind,
      values.provider,
      values.state,
      values.settled === true ? 96 : null,
      values.state === 'reserved' || values.state === 'in-flight' ? 1 : 0,
      values.state === 'reserved' || values.released === true ? null : 1_780_000_000_100,
      values.settled === true ? 1_780_000_000_200 : null,
      values.released === true ? 1_780_000_000_300 : null,
    );
}

/** A database at schema 36 holding every shape of row the rebuilt tables take. */
function at36(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  applyMigrations(
    database,
    EVENT_MIGRATIONS.filter((migration) => migration.version <= 36),
  );
  database
    .prepare('INSERT INTO judge_budget_versions (id, version, document, digest) VALUES (?, 1, ?, ?)')
    .run('budget-1', '{"budgetId":"judge-budget","version":1}', 'digest-budget');
  for (const judge of [JEV, LOCAL])
    database
      .prepare('INSERT INTO judge_versions (id, judge_id, version, document, digest) VALUES (?, ?, 1, ?, ?)')
      .run(`judge:${judge.judgeId}:1`, judge.judgeId, JSON.stringify(judge), `digest-${judge.judgeId}`);
  database
    .prepare('INSERT INTO rule_versions (id, rule_id, version, document, digest) VALUES (?, ?, 1, ?, ?)')
    .run('rule:mail-subject:1', 'mail-subject', '{"ruleId":"mail-subject","version":1}', 'digest-rule');

  slot(database, ['target', 'hook', 1], 'secret-url', 1, 'retired');
  slot(database, ['target', 'hook', 1], 'secret-url', 2, 'current');
  slot(database, ['target', 'hook', 1], 'webhook-signing', 1, 'overlap', 1_790_000_000_000);
  slot(database, ['target', 'hook', 1], 'webhook-signing', 2, 'current');
  slot(database, ['subscriber', 'stream', 1], 'sse-bearer', 1, 'current');
  slot(database, ['subscriber', 'off-this-mac', 1], 'webhook-signing', 1, 'current');
  slot(database, ['subscriber', 'off-this-mac', 1], 'secret-url', 1, 'current');
  slot(database, ['judge', 'jev', 1], 'judge-key', 1, 'current');
  for (const provider of ['typesafe', 'openrouter', 'anthropic', 'linear'])
    slot(database, ['provider', provider, 1], 'provider-key', 1, 'current');

  for (const [kind, document] of [
    ['typesafe', { id: 'judge-kind:typesafe', kind: 'typesafe', version: 1, endpoint: JEV.endpoint }],
    ['local-endpoint', { id: 'judge-kind:local-endpoint', kind: 'local-endpoint', version: 1 }],
    ['laya', { id: 'judge-kind:laya', kind: 'laya', version: 1 }],
  ] as const)
    database
      .prepare(
        'INSERT INTO judge_kind_versions (id, kind, version, document, digest, revoked_at) VALUES (?, ?, 1, ?, ?, ?)',
      )
      .run(document.id, kind, JSON.stringify(document), `digest-${kind}`, kind === 'laya' ? 1_780_000_000_400 : null);
  for (const [kind, generation] of [
    ['typesafe', 2],
    ['local-endpoint', 0],
    ['laya', 1],
  ] as const)
    database
      .prepare('INSERT INTO judge_kind_disable_generations (kind, generation, disabled_at) VALUES (?, ?, ?)')
      .run(kind, generation, 1_780_000_000_500);

  reservation(database, {
    id: 'r-live',
    judgeId: 'jev',
    judgeKind: 'typesafe',
    state: 'reserved',
    provider: 'openrouter',
  });
  reservation(database, {
    id: 'r-flight',
    judgeId: 'jev',
    judgeKind: 'typesafe',
    state: 'in-flight',
    provider: 'openrouter',
  });
  reservation(database, {
    id: 'r-done',
    judgeId: 'jev',
    judgeKind: 'typesafe',
    state: 'settled',
    provider: 'openrouter',
    settled: true,
  });
  reservation(database, {
    id: 'r-gone',
    judgeId: 'local-model',
    judgeKind: 'local-endpoint',
    state: 'released',
    provider: 'ollama',
    released: true,
  });
  database
    .prepare(
      `INSERT INTO judge_budget_reservations
         (id, work_id, work_scope, judge_id, judge_version, judge_kind, test_work_id, budget_version, global_ledger_key,
          state, estimated_input_tokens, concurrency_owned, reserved_at, switch_generation)
       VALUES ('r-test', 'judge-test:1', 'synthetic-test', 'jev', 1, 'typesafe', 'test-1', 1, 'installation', 'reserved',
               40, 0, 1780000000000, 3)`,
    )
    .run();
  return database;
}

/** A table's rows in an order of their own, since a rebuild need not keep the storage order. */
const rows = (database: DatabaseSync, table: string) =>
  (database.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[])
    .map((row) => ({ key: JSON.stringify(row), row }))
    .sort((left, right) => left.key.localeCompare(right.key))
    .map(({ row }) => row);

test('J6, J3: migrations 37 and 38 keep every row of a schema-36 database, field for field', () => {
  const database = at36();
  assert.equal(
    (database.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number }).version,
    36,
  );
  const before = Object.fromEntries(REBUILT.map((table) => [table, rows(database, table)]));
  assert.deepEqual(
    REBUILT.map((table) => before[table]?.length),
    [12, 5, 3, 3],
    'the fixture holds every shape it means to',
  );

  applyMigrations(database);

  assert.deepEqual(
    database
      .prepare('SELECT version, name FROM schema_migrations WHERE version IN (37, 38) ORDER BY version')
      .all()
      .map((row) => ({ ...row })),
    [
      { version: 37, name: 'event-secret-judge-provider-slots-v1' },
      { version: 38, name: 'judge-kind-decision-model-v1' },
    ],
  );
  for (const table of REBUILT) assert.deepEqual(rows(database, table), before[table], table);
  assert.deepEqual(database.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal((database.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok');
  database.close();
});

test('after them the rebuilt tables take the new words, and keep every rule they had', () => {
  const database = at36();
  applyMigrations(database);

  // The new words.
  slot(database, ['provider', 'vercel', 1], 'provider-key', 1, 'current');
  slot(database, ['provider', 'openai', 1], 'provider-key', 1, 'current');
  database
    .prepare('INSERT INTO judge_kind_versions (id, kind, version, document, digest) VALUES (?, ?, 1, ?, ?)')
    .run('judge-kind:decision-model', 'decision-model', '{}', 'digest');
  database
    .prepare('INSERT INTO judge_kind_disable_generations (kind, generation, disabled_at) VALUES (?, 0, 0)')
    .run('decision-model');
  reservation(database, {
    id: 'r-new',
    judgeId: 'jev',
    judgeKind: 'decision-model',
    state: 'released',
    provider: 'vercel',
    released: true,
  });

  // And no others.
  assert.throws(() => slot(database, ['provider', 'someone-else', 1], 'provider-key', 1, 'current'), /CHECK/u);
  assert.throws(
    () =>
      database
        .prepare('INSERT INTO judge_kind_versions (id, kind, version, document, digest) VALUES (?, ?, 2, ?, ?)')
        .run('judge-kind:other', 'other', '{}', 'digest'),
    /CHECK/u,
  );

  // The one-current-key index, the live-work index and the state machine came back with their tables.
  assert.throws(() => slot(database, ['provider', 'openrouter', 1], 'provider-key', 2, 'current'), /UNIQUE/u);
  assert.throws(
    () =>
      reservation(database, { id: 'r-live', judgeId: 'jev', judgeKind: 'typesafe', state: 'reserved', provider: 'x' }),
    /UNIQUE/u,
  );
  assert.throws(
    () => database.prepare("UPDATE judge_budget_reservations SET state = 'reserved' WHERE id = 'r-gone'").run(),
    /invalid judge reservation state transition/u,
  );
  database
    .prepare("UPDATE judge_budget_reservations SET state = 'in-flight', in_flight_at = 1 WHERE id = 'r-live'")
    .run();
  database.close();
});
