import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
// @ts-expect-error Repository operation driver is executable ESM without declaration files.
import { driveOperations } from '../../../scripts/operations.mjs';
import { EventControlClient } from '../src/control/client.ts';
import { applyMigrations, EVENT_MIGRATIONS } from '../src/store/migrations.ts';
import {
  cli,
  DAVID,
  dryRun,
  RULE,
  readDatabase,
  rule,
  setUp,
  structured,
  tool,
  withLaneOwner,
} from './support/lane-harness.ts';
import { WINDOWS_SKIP } from './support/short-temp.ts';

/*
 * Removing a workflow (0.37.0): the owner pressed Remove in the app and expected the workflow to go, but `workflow
 * remove` only switched it off and took its test cases, so it stayed on the list, off, for good. Migration 36 records the
 * removal; `workflows list` leaves a removed workflow out, and with `--removed` (the tool's `removed`) lists it too, each
 * row saying whether. Its versions stay — runs, deliveries and the audit name them — so `workflow show` still reads them
 * and says when it was removed. Its name is not created again and it is not switched back on. Real owners run on a
 * stand-in home and a fake mailbox; nothing reaches Gmail or Slack.
 */

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const PERSON = 'person-setup:terminal';
const OTHER_RULE = 'other-flow';

const scratch = await mkdtemp(join(tmpdir(), 'events-workflow-removal-'));
after(() => rm(scratch, { recursive: true, force: true }));

/** Rows as plain objects: node:sqlite gives each a null prototype. */
const rows = (database: DatabaseSync, sql: string): readonly Record<string, unknown>[] =>
  database
    .prepare(sql)
    .all()
    .map((row) => ({ ...(row as Record<string, unknown>) }));

/** Every table, index and trigger the schema holds, with the SQL that made it. */
const schemaObjects = (database: DatabaseSync) =>
  rows(database, 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name');

const schemaVersion = (database: DatabaseSync) =>
  (database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value;

const other = (version: number): Record<string, unknown> => ({ ...rule(version, [dryRun]), ruleId: OTHER_RULE });

interface RuleRow {
  readonly rule_id: string;
  readonly version: number;
  readonly state: string | null;
  readonly removed?: boolean;
}

/** `workflows list --json` at the person's terminal, with the flag or without. */
async function listed(stateDir: string, removed = false): Promise<readonly RuleRow[]> {
  const result = await cli(stateDir, ['--json', 'workflows', 'list', ...(removed ? ['--removed'] : [])]);
  assert.equal(result.code, 0, result.err);
  return JSON.parse(result.out) as RuleRow[];
}

/** Switches a workflow version on at the person's terminal, as the harness does for its own workflow. */
async function switchOn(control: EventControlClient, ruleId: string, version: number): Promise<void> {
  const planned = (await control.request('rule-enable', { ruleId, version })) as { approvalId?: string };
  if (planned.approvalId === undefined) return;
  const challenge = (await control.request('approve-challenge', { approvalId: planned.approvalId })) as string;
  await control.request('approve', { approvalId: planned.approvalId, answer: challenge });
}

/** A refusal with exactly this message, and with this reason when one is named. */
const refusedWith = (message: string, reason?: string) => (error: unknown) =>
  error instanceof Error &&
  error.message === message &&
  (reason === undefined || (error as { details?: { reason?: string } }).details?.reason === reason);

const removalRows = (stateDir: string) =>
  readDatabase(stateDir, (database) => rows(database, 'SELECT rule_id, removed_at FROM workflow_removals'));

test('migration 36 adds workflow_removals after 35 and changes nothing that was there', () => {
  const database = new DatabaseSync(':memory:');
  try {
    applyMigrations(
      database,
      EVENT_MIGRATIONS.filter((migration) => migration.version <= 35),
    );
    assert.equal(schemaVersion(database), '35');
    database
      .prepare(
        "INSERT INTO rule_versions (id, rule_id, version, document, digest) VALUES ('client-asks@1', 'client-asks', 1, '{}', ?)",
      )
      .run('a'.repeat(64));
    database
      .prepare(
        `INSERT INTO workflow_test_cases (id, rule_id, name, message, answers, real_judges, expect, source, created_at,
           updated_at) VALUES ('c_0123456789abcdef', 'client-asks', 'a case', '{}', '{}', 0, '{"kind":"not-started"}',
           '{"kind":"written"}', 1, 1)`,
      )
      .run();
    const objectsBefore = schemaObjects(database);
    const rulesBefore = rows(database, 'SELECT * FROM rule_versions ORDER BY id');
    const casesBefore = rows(database, 'SELECT * FROM workflow_test_cases ORDER BY id');

    // As far as this one goes: a later migration's own new objects are its own test's to hold.
    applyMigrations(
      database,
      EVENT_MIGRATIONS.filter((migration) => migration.version <= 36),
    );

    const removals = EVENT_MIGRATIONS.find((migration) => migration.version === 36);
    assert.equal(removals?.name, 'workflow-removals-v1');
    assert.equal(removals?.rebuildsParentTable, undefined, 'nothing is rebuilt');
    assert.equal(schemaVersion(database), '36');
    assert.deepEqual(
      rows(database, 'SELECT version, name FROM schema_migrations WHERE version >= 35 ORDER BY version'),
      [
        { version: 35, name: 'workflow-test-cases-v1' },
        { version: 36, name: 'workflow-removals-v1' },
      ],
    );
    // Purely additive: every object that was there is there with the same SQL, and the only new ones are the table and
    // its primary key's index.
    const objectsAfter = schemaObjects(database);
    const key = (object: Record<string, unknown>) => `${object.type}:${object.name}`;
    const known = new Set(objectsBefore.map(key));
    assert.deepEqual(
      objectsAfter.filter((object) => known.has(key(object))),
      objectsBefore,
    );
    assert.deepEqual(
      objectsAfter.filter((object) => !known.has(key(object))).map((object) => [object.type, object.name]),
      [
        ['index', 'sqlite_autoindex_workflow_removals_1'],
        ['table', 'workflow_removals'],
      ],
    );
    assert.deepEqual(rows(database, 'SELECT * FROM rule_versions ORDER BY id'), rulesBefore);
    assert.deepEqual(rows(database, 'SELECT * FROM workflow_test_cases ORDER BY id'), casesBefore);
    assert.deepEqual(
      rows(database, 'PRAGMA table_info(workflow_removals)').map((column) => [
        column.name,
        column.type,
        column.notnull,
        column.pk,
      ]),
      [
        ['rule_id', 'TEXT', 1, 1],
        ['removed_at', 'INTEGER', 1, 0],
      ],
    );

    const insert = (ruleId: string | null, removedAt: number | null) =>
      database.prepare('INSERT INTO workflow_removals (rule_id, removed_at) VALUES (?, ?)').run(ruleId, removedAt);
    insert('client-asks', 1_000);
    assert.throws(() => insert('client-asks', 2_000), /UNIQUE constraint failed/u, 'a workflow is removed once');
    assert.throws(() => insert('', 1_000), /CHECK constraint failed/u, 'a workflow id is 1 to 128 characters');
    assert.throws(() => insert('x'.repeat(129), 1_000), /CHECK constraint failed/u);
    assert.throws(() => insert('another', null), /NOT NULL constraint failed/u, 'a removal says when');
    assert.throws(() => insert(null, 1_000), /NOT NULL constraint failed/u, 'and of which workflow');
    assert.throws(
      () => database.prepare("INSERT INTO workflow_removals (rule_id, removed_at) VALUES ('typed', 'soon')").run(),
      /cannot store TEXT value in INTEGER column/u,
      'the table is STRICT',
    );
    // Applying the migrations again changes nothing: 36 is in the ledger.
    applyMigrations(database);
    assert.equal(
      (
        database.prepare('SELECT COUNT(*) AS count FROM schema_migrations WHERE version = 36').get() as {
          count: number;
        }
      ).count,
      1,
    );
  } finally {
    database.close();
  }
});

test('through a real owner: a removed workflow leaves workflows list, and --removed lists it, each row marked', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [dryRun]);
    await harness.control.request('rule-create', { document: other(1) });
    const before = await listed(harness.stateDir);
    assert.deepEqual(
      before.map((row) => [row.rule_id, row.version, row.state]),
      [
        [RULE, 1, 'active'],
        [OTHER_RULE, 1, null],
      ],
    );
    assert.ok(
      before.every((row) => !Object.hasOwn(row, 'removed')),
      'the list a person and the app read keeps its rows as they were',
    );

    const removed = await cli(harness.stateDir, ['--json', 'workflow', 'remove', RULE]);
    assert.equal(removed.code, 0, removed.err);
    assert.deepEqual(JSON.parse(removed.out), { ruleId: RULE, disabled: true });

    assert.deepEqual(
      (await listed(harness.stateDir)).map((row) => row.rule_id),
      [OTHER_RULE],
      'the removed workflow is gone from the list',
    );
    assert.deepEqual(
      (await listed(harness.stateDir, true)).map((row) => [row.rule_id, row.version, row.state, row.removed]),
      [
        [RULE, 1, 'revoked', true],
        [OTHER_RULE, 1, null, false],
      ],
    );
    // The `rules` alias is the same command.
    const alias = await cli(harness.stateDir, ['--json', 'rules', 'list', '--removed']);
    assert.equal(alias.code, 0, alias.err);
    assert.deepEqual(JSON.parse(alias.out), await listed(harness.stateDir, true));

    // An agent's tool is the same operation: without removed it is left out, with removed listed and marked.
    const window = await harness.window(DAVID);
    assert.deepEqual(
      (structured(await tool(window, 'events_rules_list')) as unknown as RuleRow[]).map((row) => row.rule_id),
      [OTHER_RULE],
    );
    assert.deepEqual(
      (structured(await tool(window, 'events_rules_list', { removed: true })) as unknown as RuleRow[]).map((row) => [
        row.rule_id,
        row.removed,
      ]),
      [
        [RULE, true],
        [OTHER_RULE, false],
      ],
    );
    assert.deepEqual(
      (structured(await tool(window, 'events_rules_list', { removed: false })) as unknown as RuleRow[]).map(
        (row) => row.rule_id,
      ),
      [OTHER_RULE],
    );
    // The wire takes true or false, nothing else.
    await assert.rejects(harness.control.request('rules-list', { removed: 'yes' }), /removed is true or false/u);
  });
});

test('through a real owner: a removed workflow is still shown, every version, saying when it was removed', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [dryRun]);
    await harness.control.request('rule-create', { document: rule(2, [dryRun]) });
    const shownBefore = (await harness.control.request('rule-show', { ruleId: RULE })) as Array<
      Record<string, unknown>
    >;
    assert.deepEqual(
      shownBefore.map((entry) => entry.removedAt),
      [null, null],
      'a workflow never removed says so on every version',
    );
    const started = Date.now();
    await harness.control.request('rule-remove', { ruleId: RULE });
    const shown = (await harness.control.request('rule-show', { ruleId: RULE })) as Array<Record<string, unknown>>;
    assert.equal(shown.length, 2, 'every version is kept');
    assert.deepEqual(
      shown.map((entry) => [(entry.document as { version: number }).version, entry.state]),
      [
        [1, 'revoked'],
        [2, null],
      ],
    );
    const [{ removed_at: removedAt }] = removalRows(harness.stateDir) as [{ removed_at: number }];
    assert.ok(removedAt >= started && removedAt <= Date.now());
    assert.deepEqual(
      shown.map((entry) => entry.removedAt),
      [removedAt, removedAt],
    );
    // One version alone, as a run's graph is drawn from it, and through the CLI and an agent's tool alike.
    const one = (await harness.control.request('rule-show', { ruleId: RULE, version: 1 })) as Array<
      Record<string, unknown>
    >;
    assert.deepEqual(
      one.map((entry) => entry.removedAt),
      [removedAt],
    );
    const fromCli = await cli(harness.stateDir, ['--json', 'workflow', 'show', RULE]);
    assert.equal(fromCli.code, 0, fromCli.err);
    assert.deepEqual(
      (JSON.parse(fromCli.out) as Array<Record<string, unknown>>).map((entry) => entry.removedAt),
      [removedAt, removedAt],
    );
    const window = await harness.window(DAVID);
    assert.deepEqual(
      (
        structured(await tool(window, 'events_rule_show', { ruleId: RULE })) as unknown as Array<
          Record<string, unknown>
        >
      ).map((entry) => entry.removedAt),
      [removedAt, removedAt],
    );
  });
});

test('removing is idempotent, takes a workflow that is off or never was on, and refuses one that never existed', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [dryRun]);
    assert.deepEqual(await harness.control.request('rule-remove', { ruleId: RULE }), { ruleId: RULE, disabled: true });
    const first = removalRows(harness.stateDir);
    assert.equal(first.length, 1);
    // Again: the same answer, and the first removal's time is kept.
    assert.deepEqual(await harness.control.request('rule-remove', { ruleId: RULE }), { ruleId: RULE, disabled: true });
    const again = await cli(harness.stateDir, ['--json', 'workflow', 'remove', RULE]);
    assert.equal(again.code, 0, again.err);
    assert.deepEqual(removalRows(harness.stateDir), first);

    // A workflow never switched on (its versions inert) is removed as well.
    await harness.control.request('rule-create', { document: other(1) });
    await harness.control.request('rule-remove', { ruleId: OTHER_RULE });
    assert.deepEqual(
      (await listed(harness.stateDir)).map((row) => row.rule_id),
      [],
    );

    // A workflow switched off is removed as well; switching it off again is refused, as it is for any workflow off.
    await harness.control.request('rule-create', { document: { ...other(1), ruleId: 'switched-off' } });
    await switchOn(harness.control, 'switched-off', 1);
    await harness.control.request('rule-disable', { ruleId: 'switched-off' });
    await assert.rejects(harness.control.request('rule-disable', { ruleId: 'switched-off' }), /no active version/u);
    await harness.control.request('rule-remove', { ruleId: 'switched-off' });
    assert.deepEqual(
      removalRows(harness.stateDir)
        .map((row) => row.rule_id)
        .sort(),
      [OTHER_RULE, RULE, 'switched-off'].sort(),
    );

    await assert.rejects(
      harness.control.request('rule-remove', { ruleId: 'never-was' }),
      /the requested workflow does not exist/u,
    );
    assert.equal(removalRows(harness.stateDir).length, 3, 'nothing is recorded for a workflow that never was');
  });
});

test('a removed workflow is not made again or switched back on: create, update and enable refuse, plainly', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [dryRun]);
    await harness.control.request('rule-remove', { ruleId: RULE });
    const versions = () =>
      readDatabase(
        harness.stateDir,
        (database) =>
          (
            database.prepare('SELECT COUNT(*) AS count FROM rule_versions WHERE rule_id = ?').get(RULE) as {
              count: number;
            }
          ).count,
      );
    assert.equal(versions(), 1);

    const named = refusedWith('A removed workflow had this name. Choose another.', 'WORKFLOW_REMOVED');
    for (const operation of ['rule-create', 'rule-update'])
      await assert.rejects(harness.control.request(operation, { document: rule(2, [dryRun]) }), named, operation);
    // Its own version 1 again is refused the same way, not as a clash of version ids.
    await assert.rejects(harness.control.request('rule-create', { document: rule(1, [dryRun]) }), named);
    const fromCli = await cli(harness.stateDir, ['--json', 'workflow', 'create', JSON.stringify(rule(2, [dryRun]))]);
    assert.notEqual(fromCli.code, 0);
    assert.match(fromCli.err, /A removed workflow had this name\. Choose another\./u);
    assert.equal(versions(), 1, 'no version was made');

    // `workflow check` says so before a save would.
    assert.deepEqual(await harness.control.request('rule-check', { document: rule(2, [dryRun]) }), {
      ok: false,
      problems: [
        {
          code: 'WORKFLOW_REMOVED',
          message: 'A removed workflow had this name. Choose another.',
          stepId: null,
          pointer: null,
        },
      ],
    });

    await assert.rejects(
      harness.control.request('rule-enable', { ruleId: RULE, version: 1 }),
      refusedWith('This workflow was removed.', 'WORKFLOW_REMOVED'),
    );
    const enable = await cli(harness.stateDir, ['--json', 'workflow', 'enable', RULE, '1']);
    assert.notEqual(enable.code, 0);
    assert.match(enable.err, /This workflow was removed\./u);
    assert.equal(
      readDatabase(
        harness.stateDir,
        (database) =>
          database.prepare("SELECT 1 AS found FROM active_versions WHERE kind = 'rule' AND object_id = ?").get(RULE) ??
          null,
      ),
      null,
      'nothing is switched on',
    );

    // Nor does it gather test cases again: a case belongs to a workflow that is there.
    const person = new EventControlClient({ stateDir: harness.stateDir, clientName: PERSON });
    await assert.rejects(
      person.request('workflow-case-add', {
        ruleId: RULE,
        input: {
          name: 'Sam asks',
          message: {
            type: 'gmail.message.received',
            from: 'sam@example.com',
            where: null,
            subject: 'The invoice',
            text: 'Could you send it again?',
            attachments: [],
            account: null,
          },
          answers: {},
          realJudges: false,
          expect: { kind: 'not-started' },
          source: { kind: 'written' },
        },
      }),
      refusedWith('This workflow was removed.', 'WORKFLOW_REMOVED'),
    );
  });
});

test('what reads the workflows still reads with one removed: deliveries, doctor, sources, targets, subscribers', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [dryRun]);
    harness.mailbox.send('A message the workflow passes on');
    const deliveries = async () =>
      (await harness.control.request('deliveriesList')) as Array<{ ruleId: string; ruleVersion: number }>;
    for (let index = 0; index < 20 && (await deliveries()).length === 0; index += 1) await harness.tick();
    const made = await deliveries();
    assert.equal(made.length, 1, 'the workflow made a delivery before it was removed');

    await harness.control.request('rule-remove', { ruleId: RULE });
    await harness.tick();

    // Its delivery is history, and names the workflow still; the doctor, the sources and the targets read on.
    const after = await deliveries();
    assert.equal(after.length, 1);
    assert.deepEqual([after[0]?.ruleId, after[0]?.ruleVersion], [RULE, 1]);
    const doctor = (await harness.control.request('doctor')) as Record<string, unknown>;
    assert.equal(typeof doctor, 'object');
    assert.ok(Array.isArray(await harness.control.request('sources-list')));
    assert.ok(Array.isArray(await harness.control.request('targets-list')));
    assert.ok(Array.isArray(await harness.control.request('subscribersList')));
    const listedDeliveries = await cli(harness.stateDir, ['--json', 'deliveries', 'list']);
    assert.equal(listedDeliveries.code, 0, listedDeliveries.err);
    assert.equal((JSON.parse(listedDeliveries.out) as unknown[]).length, 1);
    // And the workflow's own versions, which the delivery names, are still there to read.
    assert.equal(((await harness.control.request('rule-show', { ruleId: RULE, version: 1 })) as unknown[]).length, 1);
  });
});

test('workflows list --removed and events_rules_list { removed } are one capability, reaching rulesList alike', async () => {
  const table = JSON.parse(await readFile(join(ROOT, 'capabilities.json'), 'utf8')) as {
    readonly capabilities: readonly Record<string, unknown>[];
  };
  const row = table.capabilities.find((entry) => entry.id === 'events-daemon.rules.list');
  assert.deepEqual(row, {
    id: 'events-daemon.rules.list',
    package: 'events-daemon',
    cli: 'workflows list',
    mcp: 'events_rules_list',
    status: 'both',
    operation: 'rulesList',
    argv: ['--removed'],
    args: { removed: true },
    expect: { 'options.removed': true },
  });
  const dir = await mkdtemp(join(scratch, 'drive-'));
  const result = (await driveOperations(
    {
      capabilities: [
        row,
        { ...row, id: 'events-daemon.rules.list.default', argv: [], args: {}, expect: { 'options.removed': null } },
      ],
    },
    { dir, packages: ['events-daemon'] },
  )) as {
    readonly fatal?: string;
    readonly reports: Readonly<
      Record<
        string,
        Readonly<
          Record<
            'cli' | 'mcp',
            { readonly calls: readonly string[]; readonly received: Record<string, Record<string, unknown>> }
          >
        >
      >
    >;
  };
  assert.equal(result.fatal, undefined);
  for (const side of ['cli', 'mcp'] as const) {
    const removed = result.reports['events-daemon.rules.list']?.[side];
    assert.deepEqual(removed?.calls, ['events-daemon:rulesList'], side);
    assert.equal(removed?.received['events-daemon:rulesList']?.['options.removed'], true, side);
    const plain = result.reports['events-daemon.rules.list.default']?.[side];
    assert.deepEqual(plain?.calls, ['events-daemon:rulesList'], side);
    assert.equal(plain?.received['events-daemon:rulesList']?.['options.removed'], undefined, side);
  }
});
