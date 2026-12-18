import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CommsError, type DesktopOrigin } from '@agentcomms/core';
import { type EventsCliStreams, run } from '../src/cli/program.ts';
import { EventControlClient } from '../src/control/client.ts';
import { caseControl } from '../src/runtime/workflow/case-control.ts';
import {
  parseCaseExpect,
  parseCaseInput,
  parseRealSource,
  type RealCaseSourceV1,
  type WorkflowCaseInputV1,
  type WorkflowCasesListResultV1,
  type WorkflowCaseV1,
} from '../src/runtime/workflow/cases.ts';
import { parseExamplesRequest } from '../src/runtime/workflow/examples.ts';
import { WriterQuiescer } from '../src/runtime/writer-quiescer.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { openEventSecretStore, selectEventSecretStore } from '../src/store/event-secrets.ts';
import { applyMigrations, EVENT_MIGRATIONS } from '../src/store/migrations.ts';
import { EventRecordCipher } from '../src/store/records.ts';
import { WorkflowCaseStore } from '../src/store/workflow-cases.ts';
import { dryRun, RULE, readDatabase, setUp, withLaneOwner } from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { MemorySecretStore } from './support/stand-ins.ts';

/*
 * A workflow's test cases are kept (0.37.0 round 3, design 2026-10-29-describe-test-bench §2.2, §2.4; plan T1):
 * migration 35, the store's add, show, list, update and remove, the 200 a workflow, Forget real messages, a workflow's
 * removal taking its cases with it, and every case command the person's alone — refused from a window, from any other
 * client, inside the event service's MCP server and in an agent's shell — with no tool. Real owners run on a stand-in
 * home and a fake mailbox; nothing reaches Gmail or Slack.
 */

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '../../..');
const PERSON = 'person-setup:terminal';

const written = (name = 'Sam asks for the invoice'): WorkflowCaseInputV1 => ({
  name,
  message: {
    type: 'gmail.message.received',
    from: 'sam@example.com',
    where: null,
    subject: 'The invoice',
    text: 'Could you send the March invoice again?',
    attachments: [],
    account: null,
  },
  answers: {},
  realJudges: false,
  expect: { kind: 'not-started' },
  source: { kind: 'written' },
});

const real = (name: string, sourceId = 'g-0001'): WorkflowCaseInputV1 => ({
  ...written(name),
  source: {
    kind: 'real',
    channel: 'gmail',
    account: 'ibx_EXAMPLE0001',
    sourceId,
    at: '2026-10-28T09:00:00.000Z',
  },
});

/** A store with one stored version of `client-asks`, which is all a case needs of its workflow. */
/** The owner's record cipher over a stand-in file secret store: `secrets` holds its master key. */
async function cipherFor(store: EventDatabase, secrets: MemorySecretStore): Promise<EventRecordCipher> {
  const opened = await openEventSecretStore({
    database: store.database,
    paths: store.paths,
    configDir: '/synthetic/config',
    stores: { file: secrets, keychain: new MemorySecretStore('keychain') },
  });
  return new EventRecordCipher(store.database, opened, new WriterQuiescer());
}

/**
 * A store with one stored version of `client-asks`, which is all a case needs of its workflow, and the owner's record
 * cipher over a stand-in file secret store (`secrets`, its master key).
 */
async function withStore(
  work: (store: EventDatabase, cipher: EventRecordCipher, secrets: MemorySecretStore) => Promise<void> | void,
): Promise<void> {
  const stateDir = await shortTempDir('aev-cases-');
  const store = await openEventDatabase({ stateDir });
  try {
    store.database
      .prepare(
        "INSERT INTO rule_versions (id, rule_id, version, document, digest) VALUES (?, 'client-asks', 1, '{}', ?)",
      )
      .run('client-asks@1', 'a'.repeat(64));
    await selectEventSecretStore(store.database, 'file');
    const secrets = new MemorySecretStore('file');
    await work(store, await cipherFor(store, secrets), secrets);
  } finally {
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

const refusedWith = (code: string, reason?: string) => (error: unknown) =>
  error instanceof CommsError &&
  error.code === code &&
  (reason === undefined || (error.details as { reason?: string } | undefined)?.reason === reason);

test('migration 35 makes workflow_test_cases after 34, its rule index and schema version 35', () => {
  const database = new DatabaseSync(':memory:');
  try {
    applyMigrations(
      database,
      EVENT_MIGRATIONS.filter((migration) => migration.version <= 34),
    );
    applyMigrations(
      database,
      EVENT_MIGRATIONS.filter((migration) => migration.version <= 35),
    );
    assert.equal(EVENT_MIGRATIONS.find((migration) => migration.version === 35)?.name, 'workflow-test-cases-v1');
    assert.equal(
      (database.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value,
      '35',
    );
    assert.deepEqual(
      (database.prepare('PRAGMA table_info(workflow_test_cases)').all() as Array<{ name: string }>).map(
        (column) => column.name,
      ),
      [
        'id',
        'rule_id',
        'name',
        'message',
        'encrypted_record',
        'answers',
        'real_judges',
        'expect',
        'source',
        'created_at',
        'updated_at',
        'last',
        'encrypted_last',
      ],
    );
    assert.ok(
      database
        .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'index' AND name = 'workflow_test_cases_rule'")
        .get(),
    );
    const insert = (id: string, message: string) =>
      database
        .prepare(
          `INSERT INTO workflow_test_cases (id, rule_id, name, message, answers, real_judges, expect, source, created_at,
             updated_at) VALUES (?, 'client-asks', 'a case', ?, '{}', 0, '{"kind":"not-started"}', '{"kind":"written"}', 1, 1)`,
        )
        .run(id, message);
    insert('c_0123456789abcdef', '{}');
    assert.throws(() => insert('x_0123456789abcdef', '{}'), /CHECK constraint failed/u, 'a case id is c_ and 16 hex');
    assert.throws(() => insert('c_0123456789abcde0', '[]'), /CHECK constraint failed/u, 'a message is an object');
  } finally {
    database.close();
  }
});

test('the store adds, shows, lists, updates and removes a case; the 201st is refused with CASES_FULL', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async (store) => {
    let clock = Date.parse('2026-10-29T10:00:00.000Z');
    const cases = new WorkflowCaseStore(store, () => clock);
    const added = await cases.add('client-asks', written());
    assert.match(added.id, /^c_[0-9a-f]{16}$/u);
    assert.deepEqual(added, {
      id: added.id,
      ruleId: 'client-asks',
      ...written(),
      createdAt: '2026-10-29T10:00:00.000Z',
      updatedAt: '2026-10-29T10:00:00.000Z',
      last: null,
    });
    assert.deepEqual(await cases.get(added.id), added);
    assert.deepEqual(await cases.list('client-asks'), [added]);
    assert.deepEqual(await cases.list('another'), []);
    // A run's result is kept as the case's last, and an update — a different case — clears it.
    await cases.setLast(added.id, {
      caseId: added.id,
      name: added.name,
      ranOn: { version: 1, digest: 'a'.repeat(64) },
      started: false,
      path: [],
      steps: [],
      passed: true,
      wentWrongAt: null,
      error: null,
      realJudgeCalls: 0,
    });
    assert.equal((await cases.get(added.id))?.last?.passed, true);
    clock += 60_000;
    const updated = await cases.update(added.id, {
      ...written('Sam asks again'),
      expect: { kind: 'ends-at', step: 'give', through: [] },
    });
    assert.equal(updated.name, 'Sam asks again');
    assert.deepEqual(updated.expect, { kind: 'ends-at', step: 'give', through: [] });
    assert.equal(updated.createdAt, '2026-10-29T10:00:00.000Z');
    assert.equal(updated.updatedAt, '2026-10-29T10:01:00.000Z');
    assert.equal(updated.last, null, "a changed case's last result was of the case before");
    assert.deepEqual(cases.remove(added.id), { caseId: added.id, removed: true });
    assert.equal(await cases.get(added.id), null);
    assert.throws(() => cases.remove(added.id), refusedWith('NOT_FOUND'));
    await assert.rejects(cases.update(added.id, written()), refusedWith('NOT_FOUND'));
    await assert.rejects(cases.add('no-such-workflow', written()), refusedWith('NOT_FOUND'));
    for (let index = 0; index < 200; index += 1) await cases.add('client-asks', written(`case ${index}`));
    await assert.rejects(cases.add('client-asks', written('one too many')), refusedWith('USAGE', 'CASES_FULL'));
    assert.equal((await cases.list('client-asks')).length, 200);
  });
});

test('forget-real removes only the cases copied from a real message, of that workflow alone', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async (store, cipher) => {
    store.database
      .prepare(
        "INSERT INTO rule_versions (id, rule_id, version, document, digest) VALUES ('other@1', 'other', 1, '{}', ?)",
      )
      .run('b'.repeat(64));
    const cases = new WorkflowCaseStore(store, Date.now, cipher);
    const mine = await cases.add('client-asks', written('written'));
    await cases.add('client-asks', real('real one'));
    await cases.add('client-asks', real('real two', 'g-0002'));
    const conversation = await cases.add('client-asks', {
      ...written('from the chat'),
      source: { kind: 'conversation' },
    });
    const elsewhere = await cases.add('other', real('real elsewhere'));
    assert.equal(cases.forgetReal('client-asks'), 2);
    assert.deepEqual(
      (await cases.list('client-asks')).map((entry) => entry.id),
      [mine.id, conversation.id],
    );
    assert.deepEqual(
      (await cases.list('other')).map((entry) => entry.id),
      [elsewhere.id],
    );
  });
});

/** Every plain text and blob column of a case's row, as SQLite holds it, decoded as text. */
function rawRow(store: EventDatabase, caseId: string): string {
  const row = store.database.prepare('SELECT * FROM workflow_test_cases WHERE id = ?').get(caseId) as Record<
    string,
    unknown
  >;
  return Object.values(row)
    .map((value) => (value instanceof Uint8Array ? Buffer.from(value).toString('latin1') : String(value)))
    .join('\n');
}

test('a case copied from a real message is kept sealed: its row holds none of its name, sender, subject or text', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async (store, cipher) => {
    const cases = new WorkflowCaseStore(store, Date.now, cipher);
    const input: WorkflowCaseInputV1 = {
      ...real('Sam Example sends the March figures'),
      message: {
        type: 'gmail.message.received',
        from: 'Sam Example <sam.example@example.com>',
        where: null,
        subject: 'Quarterly figures for Acme',
        text: 'Here are the confidential quarterly figures you asked for.',
        attachments: ['acme-figures.xlsx'],
        account: null,
      },
    };
    const kept = await cases.add('client-asks', input);
    const raw = rawRow(store, kept.id);
    for (const secret of [
      'Sam Example',
      'sam.example@example.com',
      'Quarterly figures',
      'confidential',
      'acme-figures',
    ])
      assert.equal(raw.includes(secret), false, `the row holds no plaintext "${secret}"`);
    const columns = store.database
      .prepare('SELECT name, message, encrypted_record, last, encrypted_last FROM workflow_test_cases WHERE id = ?')
      .get(kept.id) as Record<string, unknown>;
    assert.equal(columns.name, null);
    assert.equal(columns.message, null);
    assert.ok(columns.encrypted_record instanceof Uint8Array, 'its name and message are one sealed record');
    // It reads back intact, and so does its last result, which quotes the message and is sealed too.
    assert.deepEqual(await cases.get(kept.id), { ...kept, ...input, last: null });
    const result = {
      caseId: kept.id,
      name: input.name,
      ranOn: { version: 1, digest: 'a'.repeat(64) },
      started: true,
      path: ['tell'],
      steps: [
        {
          stepId: 'tell',
          kind: 'notify' as const,
          outcome: 'sent',
          would: [{ text: input.message.text, kind: 'untrusted' as const }],
          events: [],
        },
      ],
      passed: true,
      wentWrongAt: null,
      error: null,
      realJudgeCalls: 0,
    };
    await cases.setLast(kept.id, result);
    assert.equal(rawRow(store, kept.id).includes('confidential'), false, 'the last result is sealed');
    assert.deepEqual((await cases.get(kept.id))?.last, result);
    assert.deepEqual(
      (await cases.list('client-asks')).map((entry) => entry.message),
      [input.message],
    );
    // Changed into a case of the person's own words, it is kept plain again, and its sealed record goes.
    const plain = await cases.update(kept.id, written('now written'));
    assert.equal(plain.last, null);
    const after = store.database
      .prepare('SELECT name, encrypted_record, encrypted_last FROM workflow_test_cases WHERE id = ?')
      .get(kept.id) as Record<string, unknown>;
    assert.deepEqual({ ...after }, { name: 'now written', encrypted_record: null, encrypted_last: null });
    // The database itself refuses a real case in the clear, and a written one sealed.
    assert.throws(
      () =>
        store.database
          .prepare(
            `INSERT INTO workflow_test_cases (id, rule_id, name, message, answers, real_judges, expect, source,
               created_at, updated_at) VALUES ('c_00000000000000aa', 'client-asks', 'clear', '{}', '{}', 0,
               '{"kind":"not-started"}', ?, 1, 1)`,
          )
          .run(JSON.stringify(real('x').source)),
      /CHECK constraint failed/u,
    );
    // Without a key composed, a real case is neither kept nor shown.
    const keyless = new WorkflowCaseStore(store);
    await assert.rejects(keyless.add('client-asks', real('no key')), refusedWith('CONFIG'));
    const sealed = await cases.add('client-asks', real('still sealed'));
    assert.deepEqual(
      (await keyless.list('client-asks')).map((entry) => entry.id),
      [kept.id],
      'the sealed one is not shown',
    );
    assert.ok(await cases.get(sealed.id), 'and is still there for a store that has the key');
  });
});

test('a real case whose key is gone fails closed: it is never shown, and is removed as unreadable sealed content is', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async (store, cipher) => {
    const cases = new WorkflowCaseStore(store, Date.now, cipher);
    const mine = await cases.add('client-asks', written('written'));
    const sealed = await cases.add('client-asks', real('sealed'));
    // The same database, opened with a secret store that does not hold the master key.
    const keyless = new WorkflowCaseStore(store, Date.now, await cipherFor(store, new MemorySecretStore('file')));
    assert.equal(await keyless.get(sealed.id), null);
    assert.deepEqual(
      (await keyless.list('client-asks')).map((entry) => entry.id),
      [mine.id],
    );
    assert.equal(
      store.database.prepare('SELECT 1 AS found FROM workflow_test_cases WHERE id = ?').get(sealed.id),
      undefined,
      'content that can no longer be opened is purged, never shown in part (D8)',
    );
    assert.equal(cases.forgetReal('client-asks'), 0);
  });
});

test('the owner takes a case only from the person: a window, another client and a bad case are refused', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async (store) => {
    const deps = { store };
    await assert.rejects(
      caseControl(deps, { operation: 'workflow-cases-list', args: { ruleId: 'client-asks' }, origin: 'events-cli' }),
      refusedWith('APPROVAL_REQUIRED', 'PERSON_SETUP_ONLY'),
    );
    await assert.rejects(
      caseControl(deps, { operation: 'workflow-cases-list', args: { ruleId: 'client-asks' } }),
      refusedWith('APPROVAL_REQUIRED', 'PERSON_SETUP_ONLY'),
    );
    await assert.rejects(
      caseControl(deps, {
        operation: 'workflow-cases-list',
        args: { ruleId: 'client-asks', caller: { windowId: 'w' } },
        origin: PERSON,
      }),
      refusedWith('APPROVAL_REQUIRED'),
    );
    await assert.rejects(
      caseControl(deps, {
        operation: 'workflow-cases-list',
        args: { ruleId: 'client-asks', extra: 1 },
        origin: PERSON,
      }),
      refusedWith('USAGE'),
    );
    for (const [field, value] of [
      ['name', 'x'.repeat(81)],
      ['message', { ...written().message, text: 'x'.repeat(8_001) }],
      ['message', { ...written().message, attachments: Array.from({ length: 11 }, (_, index) => `${index}.pdf`) }],
      ['message', { ...written().message, extra: true }],
      ['expect', { kind: 'ends-at', step: 'Not An Id', through: [] }],
      ['source', { kind: 'real', channel: 'whatsapp', account: 'a', sourceId: 'b', at: '2026-10-28T09:00:00Z' }],
      ['answers', { give: 'Done!' }],
    ] as const)
      await assert.rejects(
        caseControl(deps, {
          operation: 'workflow-case-add',
          args: { ruleId: 'client-asks', input: { ...written(), [field]: value } },
          origin: PERSON,
        }),
        refusedWith('USAGE'),
        `a case with a bad ${field} is refused`,
      );
    const added = (await caseControl(deps, {
      operation: 'workflow-case-add',
      args: { ruleId: 'client-asks', input: written() },
      origin: 'person-setup:desktop-app',
    })) as WorkflowCaseV1;
    assert.equal(
      (
        (await caseControl(deps, {
          operation: 'workflow-case-show',
          args: { caseId: added.id },
          origin: PERSON,
        })) as WorkflowCaseV1
      ).name,
      written().name,
    );
    await assert.rejects(
      caseControl(deps, { operation: 'workflow-case-show', args: { caseId: 'c_ffffffffffffffff' }, origin: PERSON }),
      refusedWith('NOT_FOUND'),
    );
    await assert.rejects(
      caseControl(deps, { operation: 'workflow-case-show', args: { caseId: '../etc' }, origin: PERSON }),
      refusedWith('USAGE'),
    );
    // Security review of 0.37.0 round 3, L4: a run that asks the judges for real is refused as it is read, so no case
    // reaches the judge path this release keeps for later.
    await assert.rejects(
      caseControl(deps, {
        operation: 'workflow-cases-run',
        args: {
          ruleId: 'client-asks',
          request: { document: null, caseIds: null, cases: null, realJudges: true, keep: false },
        },
        origin: PERSON,
      }),
      refusedWith('USAGE', 'REAL_JUDGES_NOT_IN_THIS_RELEASE'),
    );
  });
});

const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: 'com.cueplusplus.agentcomms',
});
const NOT_THE_APP = async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'not-started-by-the-app' });

async function cli(
  args: readonly string[],
  options: {
    readonly stdin?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly origin?: () => Promise<DesktopOrigin>;
  } = {},
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const stdin = new PassThrough();
  stdin.end(options.stdin ?? '');
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = '';
  let err = '';
  stdout.on('data', (chunk) => {
    out += String(chunk);
  });
  stderr.on('data', (chunk) => {
    err += String(chunk);
  });
  const streams: EventsCliStreams = { stdin, stdout, stderr };
  const code = await run(args, { streams, env: options.env ?? {}, desktopOrigin: options.origin ?? ATTESTED });
  await new Promise((resolve) => setImmediate(resolve));
  return { code, stdout: out, stderr: err };
}

const caseCommands: readonly (readonly string[])[] = [
  ['workflow', 'cases', 'list', RULE],
  ['workflow', 'cases', 'show', 'c_0123456789abcdef'],
  ['workflow', 'cases', 'add', RULE, '-'],
  ['workflow', 'cases', 'update', 'c_0123456789abcdef', '-'],
  ['workflow', 'cases', 'remove', 'c_0123456789abcdef'],
  ['workflow', 'cases', 'forget-real', RULE],
];

for (const command of caseCommands)
  test(`${command.slice(0, 3).join(' ')} exits 10 inside the MCP marker, an agent's shell and a process the app did not start`, {
    skip: WINDOWS_SKIP,
  }, async () => {
    const stateDir = await shortTempDir('aev-cases-cli-');
    try {
      const stdin = JSON.stringify(written());
      const inside = await cli(['--state-dir', stateDir, '--json', ...command], {
        env: { AGENTCOMMS_MCP_SERVER: 'events' },
        stdin,
      });
      assert.equal(inside.code, 10, inside.stderr);
      assert.match(inside.stderr, /a workflow's test cases are for a person, at a terminal or in the app/u);
      for (const marker of ['CLAUDECODE', 'CODEX_SANDBOX', 'CURSOR_AGENT']) {
        const agent = await cli(['--state-dir', stateDir, '--json', ...command], { env: { [marker]: '1' }, stdin });
        assert.equal(agent.code, 10, `${marker}: ${agent.stderr}`);
        assert.match(agent.stderr, /only a person can/u);
      }
      const piped = await cli(['--state-dir', stateDir, '--json', ...command], { origin: NOT_THE_APP, stdin });
      assert.equal(piped.code, 10, piped.stderr);
    } finally {
      await rm(stateDir, { recursive: true, force: true });
    }
  });

test('through a real owner: a case added from the app, listed, and removed with its workflow', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [dryRun]);
    const person = new EventControlClient({ stateDir: harness.stateDir, clientName: PERSON });
    const added = await cli(['--state-dir', harness.stateDir, '--json', 'workflow', 'cases', 'add', RULE, '-'], {
      stdin: JSON.stringify(written()),
    });
    assert.equal(added.code, 0, added.stderr);
    const kept = JSON.parse(added.stdout) as WorkflowCaseV1;
    assert.equal(kept.ruleId, RULE);
    // A bad case is the CLI's usage error (64), before anything is asked of the owner.
    const bad = await cli(['--state-dir', harness.stateDir, '--json', 'workflow', 'cases', 'add', RULE, '-'], {
      stdin: JSON.stringify({ ...written(), name: '' }),
    });
    assert.equal(bad.code, 64, bad.stderr);
    const listed = await cli(['--state-dir', harness.stateDir, '--json', 'workflow', 'cases', 'list', RULE]);
    assert.equal(listed.code, 0, listed.stderr);
    assert.deepEqual(
      (JSON.parse(listed.stdout) as WorkflowCasesListResultV1).cases.map((entry) => entry.id),
      [kept.id],
    );
    // An agent's control client — no person's origin — is refused by the owner itself.
    await assert.rejects(
      harness.control.request('workflow-cases-list', { ruleId: RULE }),
      /your own, from the app or your terminal/u,
    );
    // Removing the workflow removes its cases, in the same transaction.
    await harness.control.request('rule-remove', { ruleId: RULE });
    assert.deepEqual(
      ((await person.request('workflow-cases-list', { ruleId: RULE })) as WorkflowCasesListResultV1).cases,
      [],
    );
    assert.equal(
      readDatabase(
        harness.stateDir,
        (database) =>
          (database.prepare('SELECT COUNT(*) AS count FROM workflow_test_cases').get() as { count: number }).count,
      ),
      0,
    );
  });
});

test('the case commands are person-only capability rows: no MCP tool, each naming its operation', async () => {
  const table = JSON.parse(await readFile(join(ROOT, 'capabilities.json'), 'utf8')) as {
    readonly capabilities: readonly {
      readonly id: string;
      readonly cli: string | null;
      readonly mcp: string | null;
      readonly status: string;
      readonly operation?: string;
      readonly reason?: string;
    }[];
  };
  const rows = table.capabilities.filter((row) => row.id.startsWith('events-daemon.rule.cases-'));
  assert.deepEqual(
    rows.map((row) => [row.id, row.cli, row.mcp, row.status, row.operation]),
    [
      ['events-daemon.rule.cases-list', 'workflow cases list', null, 'exception', 'workflowCasesList'],
      ['events-daemon.rule.cases-show', 'workflow cases show', null, 'exception', 'workflowCaseShow'],
      ['events-daemon.rule.cases-add', 'workflow cases add', null, 'exception', 'workflowCaseAdd'],
      ['events-daemon.rule.cases-update', 'workflow cases update', null, 'exception', 'workflowCaseUpdate'],
      ['events-daemon.rule.cases-remove', 'workflow cases remove', null, 'exception', 'workflowCaseRemove'],
      [
        'events-daemon.rule.cases-forget-real',
        'workflow cases forget-real',
        null,
        'exception',
        'workflowCasesForgetReal',
      ],
      ['events-daemon.rule.cases-run', 'workflow cases run', null, 'exception', 'workflowCasesRun'],
    ],
  );
  for (const row of rows) assert.match(row.reason ?? '', /a case can hold a copy of a real message/u, row.id);
  assert.ok(!table.capabilities.some((row) => /case/u.test(row.mcp ?? '')), 'no tool reaches a test case');
});

/** A Slack message Discover found, kept as a case with what it should do proposed (discover hand-over design §6). */
const fromDiscover = (name: string, sourceId = 'C0SUPPORT1/1792486000.000100'): WorkflowCaseInputV1 => ({
  name,
  message: {
    type: 'slack.message.posted',
    from: 'Mira Okafor <U0MIRA0001>',
    where: '#support <C0SUPPORT1>',
    subject: null,
    text: 'The export button does nothing in Safari.',
    attachments: [],
    account: 'acc_EXAMPLE0001',
  },
  answers: { 'is-bug': 'no' },
  realJudges: false,
  expect: { kind: 'ends-at', step: 'tell', through: ['is-bug'], proposed: true },
  source: {
    kind: 'real',
    channel: 'slack',
    account: 'acc_EXAMPLE0001',
    sourceId,
    at: '2026-11-20T09:12:00.000Z',
    from: 'discover',
  },
});

test('a case says it came from Discover and that what it should do is proposed; both are kept and read back', {
  skip: WINDOWS_SKIP,
}, async () => {
  // Read: both fields kept, on either kind of expect; a case without them reads as it did, with neither key.
  const input = fromDiscover('Mira · The export button does nothing');
  assert.deepEqual(parseCaseInput(input), input);
  assert.deepEqual(parseCaseExpect({ kind: 'not-started', proposed: true }), { kind: 'not-started', proposed: true });
  const old = parseCaseInput(real('an old real case'));
  assert.deepEqual(old, real('an old real case'));
  assert.equal(Object.hasOwn(old.source, 'from'), false);
  assert.equal(Object.hasOwn(old.expect, 'proposed'), false);
  assert.deepEqual(parseCaseExpect({ kind: 'ends-at', step: 'tell', through: [] }), {
    kind: 'ends-at',
    step: 'tell',
    through: [],
  });
  // Only `from: 'discover'`, only on a real source, and only `proposed: true`.
  for (const [what, value] of [
    ['proposed false', { ...input, expect: { ...input.expect, proposed: false } }],
    ['proposed as a word', { ...input, expect: { kind: 'not-started', proposed: 'yes' } }],
    ['from search', { ...input, source: { ...input.source, from: 'search' } }],
    ['from null', { ...input, source: { ...input.source, from: null } }],
    ['from on a written case', { ...input, source: { kind: 'written', from: 'discover' } }],
  ] as const)
    assert.throws(() => parseCaseInput(value), refusedWith('USAGE'), what);
  // The examples' readers never take `from`: a hit or a candidate is not a case.
  assert.throws(() => parseRealSource(input.source), refusedWith('USAGE'));
  assert.deepEqual(parseRealSource(real('x').source), real('x').source);
  assert.throws(
    () =>
      parseExamplesRequest({
        document: {},
        words: null,
        since: '90d',
        limit: 5,
        hits: [{ message: input.message, source: input.source }],
      }),
    refusedWith('USAGE'),
  );
  // Stored and read back, sealed as every real case is.
  await withStore(async (store, cipher) => {
    const cases = new WorkflowCaseStore(store, Date.now, cipher);
    const kept = await cases.add('client-asks', input);
    assert.deepEqual((await cases.get(kept.id))?.source, input.source);
    assert.deepEqual((await cases.get(kept.id))?.expect, input.expect);
    // That's right: the same case without `proposed`, and it reads back without it.
    const confirmed = await cases.update(kept.id, {
      ...input,
      expect: { kind: 'ends-at', step: 'tell', through: ['is-bug'] },
    });
    assert.equal(Object.hasOwn(confirmed.expect, 'proposed'), false);
    assert.equal((await cases.list('client-asks'))[0]?.source.kind, 'real');
    assert.deepEqual((await cases.list('client-asks'))[0]?.source, input.source);
  });
});

test('a message a workflow keeps as a case already is refused a second time; updating a case keeps its own', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async (store, cipher) => {
    store.database
      .prepare(
        "INSERT INTO rule_versions (id, rule_id, version, document, digest) VALUES ('other@1', 'other', 1, '{}', ?)",
      )
      .run('b'.repeat(64));
    const cases = new WorkflowCaseStore(store, Date.now, cipher);
    const first = await cases.add('client-asks', fromDiscover('Mira · first'));
    const duplicate = (error: unknown) =>
      refusedWith('BAD_DATA', 'CASE_DUPLICATE')(error) &&
      (error as CommsError).message === 'This message is a test case already';
    // The same channel, account and id in one workflow: refused, however it came and whatever it says.
    await assert.rejects(cases.add('client-asks', fromDiscover('Mira · again')), duplicate);
    const { from: _from, ...searched } = fromDiscover('x').source as { from?: string };
    await assert.rejects(
      cases.add('client-asks', { ...fromDiscover('Mira · found by search'), source: searched as never }),
      duplicate,
    );
    // Another message, account, channel or workflow is another case.
    await cases.add('client-asks', fromDiscover('Mira · another message', 'C0SUPPORT1/1792486999.000100'));
    const elsewhere = fromDiscover('Mira · another account');
    await cases.add('client-asks', {
      ...elsewhere,
      source: { ...(elsewhere.source as RealCaseSourceV1), account: 'acc_EXAMPLE0002' },
    });
    await cases.add('client-asks', {
      ...real('the same id in Gmail', 'C0SUPPORT1/1792486000.000100'),
    });
    await cases.add('other', fromDiscover('Mira · in another workflow'));
    // Written cases never collide.
    await cases.add('client-asks', written('one'));
    await cases.add('client-asks', written('one'));
    // Updating a case with its own source changes it; giving it another case's source is refused.
    const renamed = await cases.update(first.id, { ...fromDiscover('Mira · renamed') });
    assert.equal(renamed.name, 'Mira · renamed');
    const second = (await cases.list('client-asks')).find((entry) => entry.name === 'Mira · another message');
    assert.ok(second);
    await assert.rejects(cases.update(second.id, fromDiscover('Mira · taken')), duplicate);
    assert.equal((await cases.get(second.id))?.name, 'Mira · another message', 'nothing changed');
    // Removed, its message may be kept again.
    cases.remove(first.id);
    await cases.add('client-asks', fromDiscover('Mira · kept again'));
  });
});
