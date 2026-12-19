import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  EVENTS_COUNTERS,
  EVENTS_KEPT_LIVE,
  EVENTS_KEPT_LIVE_META,
  EVENTS_NOT_KEPT,
  EVENTS_RESTORED,
  EVENTS_REVOCATIONS,
  EVENTS_USAGE,
  EVENTS_USAGE_PARENTS,
  EVENTS_VERSION_FLOORS,
  readKeptLive,
} from '@agentcomms/core';
import { EventControlClient } from '../src/control/client.ts';
import { ImmutableVersions } from '../src/domain/versions.ts';
import { DISABLE_ON_START_FILE, runEventOwner } from '../src/runtime/owner.ts';
import { eventPaths } from '../src/runtime/paths.ts';
import { HANDLED_NOTE_PREFIX } from '../src/runtime/restored-database.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { emptyConfigDir } from './support/config-dir.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { noRealHome } from './support/temp-home.ts';

/*
 * A restore puts the event database back (core's `backup restore`, design 2026-11-20-backups-before-updates §4), and
 * leaves `disable-on-start.json` beside it: the owner starts with collection switched off, as `disable-all` leaves it,
 * before anything the restored database holds can run — and takes the note away.
 */

async function untilAnswering(client: EventControlClient): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      await client.request('status');
      return;
    } catch {
      if (Date.now() > deadline) assert.fail('the owner did not answer its control socket within 60 s');
      await delay(25);
    }
  }
}

async function runOnce(
  stateDir: string,
  configDir: string,
  look: (client: EventControlClient) => Promise<void>,
  more: Partial<Parameters<typeof runEventOwner>[0]> = {},
) {
  // A data folder of the test's own: the owner reads the last restore's record there, never the person's.
  const running = runEventOwner({
    ...noRealHome(stateDir),
    stateDir,
    configDir,
    dataDir: join(stateDir, 'data'),
    ...more,
  });
  const client = new EventControlClient({ stateDir, clientName: 'events-daemon-disable-on-start-test' });
  try {
    await untilAnswering(client);
    await look(client);
  } finally {
    await client.request('stop').catch(() => undefined);
    await running.catch(() => undefined);
  }
}

/**
 * The event database made, with its secrets in files under the test's own folder: a start that needs a master key —
 * a restore whose note carries no counters starts a new one — never reaches the keychain.
 */
async function preparedDatabase(stateDir: string): Promise<void> {
  const database = await openEventDatabase({ stateDir });
  try {
    database.database
      .prepare(
        "INSERT INTO meta (key, value) VALUES ('event_secret_store', 'file') ON CONFLICT(key) DO UPDATE SET value = 'file'",
      )
      .run();
  } finally {
    database.close();
  }
}

/**
 * A restore's note, as core writes it, bound to its restore: the last restore's record in the test's own data folder
 * names the same restore id. `bound: false` leaves the record naming another restore.
 */
function writeNote(stateDir: string, note: Record<string, unknown>, options: { bound?: boolean } = {}): void {
  const restore = '00112233aabbccdd';
  const backups = join(stateDir, 'data', 'backups');
  mkdirSync(backups, { recursive: true });
  writeFileSync(
    join(backups, '.last-restore.json'),
    `${JSON.stringify({ version: 1, id: 'made-up', state: 'done', at: '2026-11-20T12:00:00.000Z', pid: 1, restoreId: options.bound === false ? 'ffeeddccbbaa9988' : restore })}\n`,
  );
  writeFileSync(
    join(eventPaths(stateDir).root, DISABLE_ON_START_FILE),
    `${JSON.stringify({ version: 3, restore, at: '2026-11-20T12:00:00.000Z', backup: 'made-up', ...note })}\n`,
  );
}

test('after a restore nothing that ran before runs: collection, every workflow, judge kind and subscriber are off', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-disable-on-start-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    const paths = eventPaths(stateDir);
    await preparedDatabase(stateDir);
    let before = 0;
    await runOnce(stateDir, configDir, async (client) => {
      before = ((await client.request('status')) as { switchGeneration: number }).switchGeneration;
    });
    // The database a restore put back: collection on, a workflow, a judge kind and a subscriber, each on (made up).
    const db = new DatabaseSync(paths.database);
    db.prepare('UPDATE event_settings SET enabled = 1 WHERE singleton = 1').run();
    db.prepare(
      `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at, created_at)
       VALUES ('rv-made-up', 'wf-made-up', 1, '{"source":{"channel":"gmail","accountIds":["acct-made-up"]}}', 'made-up', 'active', 'ap_made_up', 'act-made-up', 1, 1)`,
    ).run();
    db.prepare(
      "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', 'wf-made-up', 1, NULL, 1)",
    ).run();
    db.prepare(
      "INSERT INTO judge_kind_versions (id, kind, version, document, digest) VALUES ('jk-made-up', 'typesafe', 1, '{}', 'made-up')",
    ).run();
    db.prepare(
      "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('judge-kind', 'typesafe', 1, NULL, 1)",
    ).run();
    db.prepare(
      `INSERT INTO subscriber_versions (id, subscriber_id, version, document, digest, state, approval_id, activated_at)
       VALUES ('sv-made-up', 'sub-made-up', 1, '{}', 'made-up', 'active', 'ap_made_up_2', 1)`,
    ).run();
    db.close();
    // The note, as whatever is there by that name: a folder counts too, and goes.
    const note = join(paths.root, DISABLE_ON_START_FILE);
    mkdirSync(note);
    writeFileSync(join(note, 'inside'), 'made up\n');
    await runOnce(stateDir, configDir, async (client) => {
      const status = (await client.request('status')) as { enabled: boolean; switchGeneration: number };
      assert.equal(status.enabled, false, 'collection is off');
      assert.ok(status.switchGeneration > before, 'as disable-all leaves it: the generation moved on');
      assert.equal(existsSync(note), false, 'the note is taken away once done, a folder too');
      // Switching collection on again names no workflow: it re-arms nothing a restore switched off.
      const prepared = await client.request('enable-all').catch((error: unknown) => error);
      assert.ok(!JSON.stringify(prepared).includes('wf-made-up'), JSON.stringify(prepared));
    });
    const after = new DatabaseSync(paths.database, { readOnly: true });
    try {
      assert.deepEqual(
        after.prepare("SELECT kind, object_id FROM active_versions WHERE kind IN ('rule', 'judge-kind')").all(),
        [],
      );
      assert.equal(
        (after.prepare("SELECT state FROM rule_versions WHERE rule_id = 'wf-made-up'").get() as { state: string })
          .state,
        'revoked',
      );
      assert.equal(
        (
          after.prepare("SELECT generation FROM judge_kind_disable_generations WHERE kind = 'typesafe'").get() as {
            generation: number;
          }
        ).generation,
        1,
      );
      assert.equal(
        (
          after.prepare("SELECT state FROM subscriber_versions WHERE subscriber_id = 'sub-made-up'").get() as {
            state: string;
          }
        ).state,
        'inert',
      );
    } finally {
      after.close();
    }
    // Said in the audit log.
    const audit = readdirSync(join(stateDir, 'audit'))
      .map((name) => readFileSync(join(stateDir, 'audit', name), 'utf8'))
      .join('');
    assert.match(audit, /"operation":"events\.restored-switched-off"/);
    assert.match(audit, /1 workflow\(s\), 1 judge kind\(s\) and 1 subscriber\(s\) switched off/);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

/** Every row of `sql`, read once from the database at `path`. */
function rows(path: string, sql: string): unknown[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db
      .prepare(sql)
      .all()
      .map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

function write(path: string, statements: readonly string[]): void {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    for (const statement of statements) db.exec(statement);
  } finally {
    db.close();
  }
}

test('the person’s own settings keep their live values across a restore: a narrowed folder, a lowered budget, a removed project', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-kept-live-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    const paths = eventPaths(stateDir);
    await preparedDatabase(stateDir);
    await runOnce(stateDir, configDir, async () => undefined);
    // What the backup holds, made up: a wider folder list, a higher budget, a project.
    write(paths.database, [
      `INSERT INTO agent_session_settings (singleton, relay_home, relay_port, allowed_folders, updated_at)
         VALUES (1, '/example/home/jo/relay', 7777, '["/example/home/jo/work","/example/home/jo/play"]', 1)`,
      `INSERT INTO judge_budget_versions (id, version, document, digest)
         VALUES ('judge-budget@1', 1, '{"budgetId":"judge-budget","version":1,"made-up":"high"}', 'digest-1')`,
      "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('judge-budget', 'judge-budget', 1, NULL, 1)",
      "INSERT INTO projects (id, name, repo, tenant, created_at, updated_at) VALUES ('acme-site', 'acme-site', NULL, 'acme', 1, 1)",
      "INSERT INTO project_folders (folder, project_id, kind) VALUES ('/example/home/jo/work/acme-site', 'acme-site', 'folder')",
    ]);
    const backup = join(stateDir, 'backup-events.sqlite');
    copyFileSync(paths.database, backup);
    // Since then, live: the folders narrowed, the budget lowered, the project removed — each the person's own act.
    write(paths.database, [
      `UPDATE agent_session_settings SET allowed_folders = '["/example/home/jo/work"]', updated_at = 2 WHERE singleton = 1`,
      `INSERT INTO judge_budget_versions (id, version, document, digest)
         VALUES ('judge-budget@2', 2, '{"budgetId":"judge-budget","version":2,"made-up":"low"}', 'digest-2')`,
      "UPDATE active_versions SET version = 2 WHERE kind = 'judge-budget'",
      "DELETE FROM projects WHERE id = 'acme-site'",
    ]);
    // The restore, as core does it: the live values read and carried in the note, then the backup's database put back.
    const kept = await readKeptLive(paths.database);
    assert.ok(kept !== null);
    writeNote(stateDir, { id: '0123456789abcdef', kept });
    for (const side of ['-wal', '-shm']) await rm(`${paths.database}${side}`, { force: true });
    copyFileSync(backup, paths.database);
    assert.match(JSON.stringify(rows(paths.database, 'SELECT allowed_folders FROM agent_session_settings')), /play/);
    await runOnce(stateDir, configDir, async () => undefined);
    assert.deepEqual(rows(paths.database, 'SELECT allowed_folders FROM agent_session_settings'), [
      { allowed_folders: '["/example/home/jo/work"]' },
    ]);
    assert.deepEqual(rows(paths.database, "SELECT version FROM active_versions WHERE kind = 'judge-budget'"), [
      { version: 2 },
    ]);
    assert.deepEqual(rows(paths.database, 'SELECT version FROM judge_budget_versions ORDER BY version'), [
      { version: 1 },
      { version: 2 },
    ]);
    assert.deepEqual(rows(paths.database, "SELECT id FROM projects WHERE id = 'acme-site'"), []);
    assert.deepEqual(rows(paths.database, 'SELECT folder FROM project_folders'), []);
    assert.equal(existsSync(join(paths.root, DISABLE_ON_START_FILE)), false);
    const audit = readdirSync(join(stateDir, 'audit'))
      .map((name) => readFileSync(join(stateDir, 'audit', name), 'utf8'))
      .join('');
    assert.match(audit, /"operation":"events\.restored-kept-live","outcome":"ok"/);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('a note that cannot be removed is acted on once: the next start does not switch everything off again', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-note-once-');
  let stuck: string | undefined;
  try {
    const configDir = await emptyConfigDir(stateDir);
    const paths = eventPaths(stateDir);
    await preparedDatabase(stateDir);
    await runOnce(stateDir, configDir, async () => undefined);
    // A note that is a folder holding one that cannot be emptied: taken to a handled name, then never removed.
    const note = join(paths.root, DISABLE_ON_START_FILE);
    mkdirSync(join(note, 'held'), { recursive: true });
    writeFileSync(join(note, 'held', 'made-up'), 'made up\n');
    chmodSync(join(note, 'held'), 0o500);
    await runOnce(stateDir, configDir, async (client) => {
      assert.equal(((await client.request('status')) as { enabled: boolean }).enabled, false);
    });
    const handled = readdirSync(paths.root).filter((name) => name.startsWith(HANDLED_NOTE_PREFIX));
    assert.equal(handled.length, 1, 'taken to a handled name, and still there');
    stuck = join(paths.root, handled[0] as string, 'held');
    assert.equal(existsSync(note), false);
    // The person switches collection on again; the next start leaves it so.
    write(paths.database, ['UPDATE event_settings SET enabled = 1 WHERE singleton = 1']);
    await runOnce(stateDir, configDir, async (client) => {
      assert.equal(((await client.request('status')) as { enabled: boolean }).enabled, true, 'not switched off again');
    });
  } finally {
    if (stuck !== undefined) chmodSync(stuck, 0o700);
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('counters never go backwards: after a restore of an older database, each key’s use count and each generation is at least what was used live', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-counters-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    const paths = eventPaths(stateDir);
    await preparedDatabase(stateDir);
    await runOnce(stateDir, configDir, async () => undefined);
    const count = (key: string) =>
      (
        rows(
          paths.database,
          `SELECT invocations FROM nonce_counters WHERE key_id = '${key}' AND table_name = 'decisions'`,
        )[0] as { invocations: number } | undefined
      )?.invocations;
    // The backup's day, made up: a key used 10 times, a key only the backup has (since retired and gone), generations.
    // Every key that counts is one not retired: a retired key never seals again, so its count cannot rise, and the
    // start deletes one no record and no kept backup needs, counts and all (backups design §2) — nothing can seal or
    // open under it after that, so there is no count left to keep from going back.
    write(paths.database, [
      "INSERT INTO event_secret_masters (key_id, secret_ref, created_at, retired_at) VALUES ('evt_made_up_live', 'event-secret:made-up-live', 1, NULL)",
      "INSERT INTO event_secret_masters (key_id, secret_ref, created_at, retired_at) VALUES ('evt_made_up_gone', 'event-secret:made-up-gone', 1, NULL)",
      "INSERT INTO nonce_counters (key_id, table_name, invocations) VALUES ('evt_made_up_live', 'decisions', 10)",
      "INSERT INTO nonce_counters (key_id, table_name, invocations) VALUES ('evt_made_up_gone', 'decisions', 7)",
      'UPDATE event_settings SET switch_generation = 3 WHERE singleton = 1',
      "INSERT INTO meta (key, value) VALUES ('reset_epoch', '2') ON CONFLICT(key) DO UPDATE SET value = '2'",
    ]);
    const backup = join(stateDir, 'backup-events.sqlite');
    copyFileSync(paths.database, backup);
    // Live since: the key used up to 50, the other key's rows gone with it, a key only live, generations moved on.
    write(paths.database, [
      "UPDATE nonce_counters SET invocations = 50 WHERE key_id = 'evt_made_up_live'",
      "DELETE FROM nonce_counters WHERE key_id = 'evt_made_up_gone'",
      "DELETE FROM event_secret_masters WHERE key_id = 'evt_made_up_gone'",
      "INSERT INTO event_secret_masters (key_id, secret_ref, created_at, retired_at) VALUES ('evt_made_up_new', 'event-secret:made-up-new', 2, NULL)",
      "INSERT INTO nonce_counters (key_id, table_name, invocations) VALUES ('evt_made_up_new', 'decisions', 5)",
      'UPDATE event_settings SET switch_generation = 9 WHERE singleton = 1',
      "INSERT INTO judge_kind_disable_generations (kind, generation, disabled_at) VALUES ('typesafe', 4, 1)",
      "UPDATE meta SET value = '6' WHERE key = 'reset_epoch'",
    ]);
    const kept = await readKeptLive(paths.database);
    assert.ok(kept?.counters !== undefined);
    writeNote(stateDir, { id: 'fedcba9876543210', kept });
    for (const side of ['-wal', '-shm']) await rm(`${paths.database}${side}`, { force: true });
    copyFileSync(backup, paths.database);
    assert.equal(count('evt_made_up_live'), 10, 'the backup’s count is lower');
    await runOnce(stateDir, configDir, async () => undefined);
    // The next nonce for the key is reserved above every one used live: its count is at least the live 50.
    assert.ok((count('evt_made_up_live') ?? 0) >= 50, `count ${count('evt_made_up_live')}`);
    assert.equal(count('evt_made_up_gone'), 7, 'a key only in the backup keeps its count');
    assert.equal(count('evt_made_up_new'), 5, 'a key only live keeps its count');
    const generation = rows(paths.database, 'SELECT switch_generation FROM event_settings')[0] as {
      switch_generation: number;
    };
    assert.ok(generation.switch_generation >= 9, `switch generation ${generation.switch_generation}`);
    const judge = rows(
      paths.database,
      "SELECT generation FROM judge_kind_disable_generations WHERE kind = 'typesafe'",
    )[0] as { generation: number } | undefined;
    assert.ok((judge?.generation ?? 0) >= 4);
    assert.deepEqual(rows(paths.database, "SELECT value FROM meta WHERE key = 'reset_epoch'"), [{ value: '6' }]);
    const audit = readdirSync(join(stateDir, 'audit'))
      .map((name) => readFileSync(join(stateDir, 'audit', name), 'utf8'))
      .join('');
    assert.match(audit, /"operation":"events\.restored-counters-kept"/);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('a restore that carried no live counts starts a new master key: nothing is sealed again under a key whose count may have gone back', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-counters-unknown-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    const paths = eventPaths(stateDir);
    await preparedDatabase(stateDir);
    await runOnce(stateDir, configDir, async () => undefined);
    const current = () =>
      rows(paths.database, 'SELECT key_id FROM event_secret_masters WHERE retired_at IS NULL').map(
        (row) => (row as { key_id: string }).key_id,
      );
    const before = current();
    // A note from before counters were carried: settings, no counts.
    writeNote(stateDir, { id: '0011223344556677', kept: { version: 1, tables: {} } });
    await runOnce(stateDir, configDir, async () => undefined);
    const after = current();
    assert.equal(after.length, 1, 'one current master');
    assert.ok(!before.includes(after[0] as string), 'a new one');
    const audit = readdirSync(join(stateDir, 'audit'))
      .map((name) => readFileSync(join(stateDir, 'audit', name), 'utf8'))
      .join('');
    assert.match(audit, /"operation":"events\.restored-counters-kept".*"rotated":"yes"/);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

/** A made-up settled judge reservation, as the judge budget ledger keeps one. */
function reservation(
  id: string,
  rule: [string, number],
  judge: [string, number],
  budget: number,
  tokens: number,
): string {
  return `INSERT INTO judge_budget_reservations
    (id, work_id, work_scope, source, account_id, event_id, rule_id, rule_version, judge_id, judge_version, judge_kind,
     test_work_id, budget_version, provider, global_ledger_key, state, estimated_input_tokens, actual_input_tokens,
     concurrency_owned, reserved_at, settled_at, switch_generation)
    VALUES ('${id}', 'work-${id}', 'source-owned', 'gmail', 'acct-made-up', 'evt-${id}', '${rule[0]}', ${rule[1]},
     '${judge[0]}', ${judge[1]}, 'typesafe', NULL, ${budget}, 'typesafe', 'installation', 'settled', 100, ${tokens}, 0,
     ${Date.now() - 60_000}, ${Date.now() - 59_000}, 0)`;
}

test('a restore of a database where a judge ran starts, keeps the live budget, and no usage or version number goes backwards', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-usage-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    const paths = eventPaths(stateDir);
    await preparedDatabase(stateDir);
    await runOnce(stateDir, configDir, async () => undefined);
    const recent = Date.now() - 60_000;
    // The backup's day, made up: a budget, a workflow version and a judge version, one reservation, usage.
    write(paths.database, [
      `INSERT INTO judge_budget_versions (id, version, document, digest) VALUES ('judge-budget@1', 1, '{"made-up":1}', 'digest-1')`,
      "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('judge-budget', 'judge-budget', 1, NULL, 1)",
      "INSERT INTO rule_versions (id, rule_id, version, document, digest) VALUES ('wf-a@1', 'wf-a', 1, '{}', 'digest-a1')",
      "INSERT INTO judge_versions (id, judge_id, version, document, digest) VALUES ('judge-a@1', 'judge-a', 1, '{}', 'digest-j1')",
      reservation('res-backup', ['wf-a', 1], ['judge-a', 1], 1, 80),
      `INSERT INTO workflow_effects (rule_id, kind, at) VALUES ('wf-a', 'run', ${recent})`,
      `INSERT INTO target_test_charges (target_id, charged_at) VALUES ('target-a', ${recent})`,
    ]);
    const backup = join(stateDir, 'backup-events.sqlite');
    copyFileSync(paths.database, backup);
    // Live since: the budget lowered as version 2, the workflow at version 5, a new workflow and judge that ran.
    write(paths.database, [
      `INSERT INTO judge_budget_versions (id, version, document, digest) VALUES ('judge-budget@2', 2, '{"made-up":2}', 'digest-2')`,
      "UPDATE active_versions SET version = 2 WHERE kind = 'judge-budget'",
      ...[2, 3, 4, 5].map(
        (version) =>
          `INSERT INTO rule_versions (id, rule_id, version, document, digest) VALUES ('wf-a@${version}', 'wf-a', ${version}, '{}', 'digest-a${version}')`,
      ),
      `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
         VALUES ('wf-new@1', 'wf-new', 1, '{}', 'digest-n1', 'active', 'ap_made_up', 'act-made-up', 1)`,
      "INSERT INTO judge_versions (id, judge_id, version, document, digest) VALUES ('judge-new@1', 'judge-new', 1, '{}', 'digest-jn1')",
      "UPDATE judge_budget_reservations SET actual_input_tokens = 95 WHERE id = 'res-backup'",
      reservation('res-live', ['wf-new', 1], ['judge-new', 1], 2, 70),
      `INSERT INTO judge_test_charges (judge_id, judge_version, charged_at, work_id) VALUES ('judge-new', 1, ${recent}, 'judge-test-1')`,
      `INSERT INTO workflow_effects (rule_id, kind, at) VALUES ('wf-a', 'run', ${recent + 1000})`,
      `INSERT INTO target_test_charges (target_id, charged_at) VALUES ('target-a', ${recent + 1000})`,
    ]);
    const kept = await readKeptLive(paths.database);
    writeNote(stateDir, { id: '1234567890abcdef', kept });
    for (const side of ['-wal', '-shm']) await rm(`${paths.database}${side}`, { force: true });
    copyFileSync(backup, paths.database);
    let started = false;
    await runOnce(stateDir, configDir, async (client) => {
      started = ((await client.request('status')) as { enabled: boolean }).enabled === false;
    });
    assert.ok(started, 'it starts, collection off');
    // The live budget's pointer, and every version a reservation names.
    assert.deepEqual(rows(paths.database, "SELECT version FROM active_versions WHERE kind = 'judge-budget'"), [
      { version: 2 },
    ]);
    assert.deepEqual(rows(paths.database, 'SELECT version FROM judge_budget_versions ORDER BY version'), [
      { version: 1 },
      { version: 2 },
    ]);
    // Usage: the live row wins, the one only live is there, and the logs hold both days.
    assert.deepEqual(
      rows(paths.database, 'SELECT id, actual_input_tokens FROM judge_budget_reservations ORDER BY id'),
      [
        { id: 'res-backup', actual_input_tokens: 95 },
        { id: 'res-live', actual_input_tokens: 70 },
      ],
    );
    assert.equal(rows(paths.database, "SELECT 1 FROM workflow_effects WHERE rule_id = 'wf-a'").length, 2);
    assert.equal(rows(paths.database, "SELECT 1 FROM target_test_charges WHERE target_id = 'target-a'").length, 2);
    assert.equal(rows(paths.database, "SELECT 1 FROM judge_test_charges WHERE work_id = 'judge-test-1'").length, 1);
    // What the live usage names comes in as history, never in use.
    assert.deepEqual(rows(paths.database, "SELECT state FROM rule_versions WHERE rule_id = 'wf-new'"), [
      { state: 'revoked' },
    ]);
    const judge = rows(paths.database, "SELECT revoked_at FROM judge_versions WHERE judge_id = 'judge-new'")[0] as {
      revoked_at: number | null;
    };
    assert.ok(judge.revoked_at !== null);
    // Version numbers: placeholders fill wf-a up to the live 5, though the restored database held only version 1 —
    // never approved, never saved, each repeating version 1's document under its own number.
    assert.deepEqual(
      rows(
        paths.database,
        "SELECT version, state, created_at, json_extract(document, '$.version') AS numbered FROM rule_versions WHERE rule_id = 'wf-a' ORDER BY version",
      ),
      [1, 2, 3, 4, 5].map((version) => ({
        version,
        state: null,
        created_at: null,
        numbered: version === 1 ? null : version,
      })),
    );
    const audit = readdirSync(join(stateDir, 'audit'))
      .map((name) => readFileSync(join(stateDir, 'audit', name), 'utf8'))
      .join('');
    assert.match(audit, /"operation":"events\.restored-versions-kept","outcome":"ok"/);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

/** An event, its decision and a delivered delivery for it, by `id` (made up), as the backup or the live database holds them. */
function delivered(id: string, at: number): string[] {
  return [
    `INSERT INTO ingest (event_id, installation_id, type, version, account_id, dedupe_key, occurred_at, observed_at, staged_at)
       VALUES ('event-${id}', 'install-made-up', 'gmail.message', 1, 'acc_madeupaccount01', 'dedupe-${id}', ${at}, ${at}, ${at})`,
    `INSERT INTO decisions (id, event_id, account_id, rule_id, rule_version, outcome, metadata_expires_at, metadata_state)
       VALUES ('decision-${id}', 'event-${id}', 'acc_madeupaccount01', 'wf-a', 1, 'deliver', ${at + 86_400_000}, 'kept')`,
    `INSERT INTO deliveries (id, decision_id, account_id, rule_id, rule_version, target_key, target_id, target_version, expires_at, state, switch_generation)
       VALUES ('delivery-${id}', 'decision-${id}', 'acc_madeupaccount01', 'wf-a', 1, 'target-a@1', 'target-a', 1, ${at + 86_400_000}, 'delivered', 1)`,
  ];
}

test('a restore never undoes a revocation or removal made since the backup, and keeps the cap charges its deliveries hold', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-revocations-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    const paths = eventPaths(stateDir);
    await preparedDatabase(stateDir);
    await runOnce(stateDir, configDir, async () => undefined);
    const recent = Date.now() - 60_000;
    const approved = "'ap_made_up', 'act-made-up', 1";
    // The backup's day, made up: a judge, a target, workflow versions superseded and never approved, an account
    // removed once, and a delivery.
    write(paths.database, [
      "INSERT INTO judge_versions (id, judge_id, version, document, digest) VALUES ('judge-a@1', 'judge-a', 1, '{}', 'digest-j1')",
      "INSERT INTO target_versions (id, target_id, version, document, digest) VALUES ('target-a@1', 'target-a', 1, '{}', 'digest-t1')",
      `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at, superseded_at)
         VALUES ('wf-b@1', 'wf-b', 1, '{}', 'digest-b1', 'superseded', ${approved}, 2)`,
      "INSERT INTO rule_versions (id, rule_id, version, document, digest) VALUES ('wf-c@1', 'wf-c', 1, '{}', 'digest-c1')",
      "INSERT INTO account_revocations (source, account_id, revoked_at) VALUES ('gmail', 'acc_madeupaccount02', 3)",
      ...delivered('backup', recent),
    ]);
    const backup = join(stateDir, 'backup-events.sqlite');
    copyFileSync(paths.database, backup);
    // Since, live — each the person's own act: the judge and the target removed, wf-b revoked, wf-c approved and
    // revoked, wf-gone removed, an account removed and the other removed again; and the cap charged for two deliveries,
    // one of them made since.
    write(paths.database, [
      "UPDATE judge_versions SET revoked_at = 5 WHERE id = 'judge-a@1'",
      "INSERT INTO object_revocations (kind, object_id, version, revoked_at) VALUES ('judge', 'judge-a', 1, 5)",
      "UPDATE target_versions SET revoked_at = 6 WHERE id = 'target-a@1'",
      "INSERT INTO object_revocations (kind, object_id, version, revoked_at) VALUES ('target', 'target-a', 1, 6)",
      "UPDATE rule_versions SET state = 'revoked', revoked_at = 7 WHERE id = 'wf-b@1'",
      `UPDATE rule_versions SET state = 'revoked', approval_id = 'ap_made_up_c', authorization_activation_id = 'act-made-up-c',
         activated_at = 4, revoked_at = 7 WHERE id = 'wf-c@1'`,
      "INSERT INTO workflow_removals (rule_id, removed_at) VALUES ('wf-gone', 8)",
      "INSERT INTO account_revocations (source, account_id, revoked_at) VALUES ('gmail', 'acc_madeupaccount01', 9)",
      "UPDATE account_revocations SET revoked_at = 10 WHERE account_id = 'acc_madeupaccount02'",
      ...delivered('live', recent),
      `INSERT INTO delivery_cap_charges (delivery_id, rule_id, rule_version, charged_at) VALUES ('delivery-backup', 'wf-a', 1, ${recent})`,
      `INSERT INTO delivery_cap_charges (delivery_id, rule_id, rule_version, charged_at) VALUES ('delivery-live', 'wf-a', 1, ${recent})`,
    ]);
    const kept = await readKeptLive(paths.database);
    writeNote(stateDir, { id: '2345678901abcdef', kept });
    for (const side of ['-wal', '-shm']) await rm(`${paths.database}${side}`, { force: true });
    copyFileSync(backup, paths.database);
    await runOnce(stateDir, configDir, async () => undefined);
    assert.deepEqual(rows(paths.database, "SELECT revoked_at FROM judge_versions WHERE id = 'judge-a@1'"), [
      { revoked_at: 5 },
    ]);
    assert.deepEqual(rows(paths.database, "SELECT revoked_at FROM target_versions WHERE id = 'target-a@1'"), [
      { revoked_at: 6 },
    ]);
    assert.deepEqual(rows(paths.database, 'SELECT kind, object_id FROM object_revocations ORDER BY kind'), [
      { kind: 'judge', object_id: 'judge-a' },
      { kind: 'target', object_id: 'target-a' },
    ]);
    assert.deepEqual(
      rows(
        paths.database,
        "SELECT id, state, revoked_at FROM rule_versions WHERE rule_id IN ('wf-b', 'wf-c') ORDER BY id",
      ),
      [
        { id: 'wf-b@1', state: 'revoked', revoked_at: 7 },
        { id: 'wf-c@1', state: 'revoked', revoked_at: 7 },
      ],
    );
    assert.deepEqual(rows(paths.database, 'SELECT rule_id FROM workflow_removals'), [{ rule_id: 'wf-gone' }]);
    assert.deepEqual(
      rows(paths.database, 'SELECT account_id, revoked_at FROM account_revocations ORDER BY account_id'),
      [
        { account_id: 'acc_madeupaccount01', revoked_at: 9 },
        { account_id: 'acc_madeupaccount02', revoked_at: 10 },
      ],
    );
    // The cap: the charge whose delivery the restored database holds is kept; the other cannot be, and is said.
    assert.deepEqual(rows(paths.database, 'SELECT delivery_id FROM delivery_cap_charges'), [
      { delivery_id: 'delivery-backup' },
    ]);
    const audit = readdirSync(join(stateDir, 'audit'))
      .map((name) => readFileSync(join(stateDir, 'audit', name), 'utf8'))
      .join('');
    assert.match(audit, /"operation":"events\.restored-revocations-kept","outcome":"ok"/);
    assert.match(audit, /1 passed over because what they name is not in the restored database/);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('a write-back that fails never stops the start: nothing reaches further than before, everything is switched off, and the note is acted on', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-writeback-fails-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    const paths = eventPaths(stateDir);
    await preparedDatabase(stateDir);
    await runOnce(stateDir, configDir, async () => undefined);
    write(paths.database, [
      'UPDATE event_settings SET enabled = 1 WHERE singleton = 1',
      `INSERT INTO agent_session_settings (singleton, relay_home, relay_port, allowed_folders, updated_at)
         VALUES (1, '/example/home/jo/relay', 7777, '["/example/home/jo/work"]', 1)`,
    ]);
    // Live values this schema refuses: a port no relay can have.
    writeNote(stateDir, {
      id: 'abcdefabcdef0123',
      kept: {
        version: 1,
        tables: {
          agent_session_settings: {
            columns: ['singleton', 'relay_home', 'relay_port', 'allowed_folders', 'updated_at'],
            rows: [[1, '/example/home/jo/relay', 70000, '[]', 2]],
          },
        },
        counters: {},
      },
    });
    await runOnce(stateDir, configDir, async (client) => {
      assert.equal(((await client.request('status')) as { enabled: boolean }).enabled, false, 'switched off');
    });
    // No trusted live values: the relay and the folders come back empty, never as the backup had them.
    assert.deepEqual(rows(paths.database, 'SELECT relay_port, allowed_folders FROM agent_session_settings'), []);
    assert.equal(existsSync(join(paths.root, DISABLE_ON_START_FILE)), false);
    assert.deepEqual(
      readdirSync(paths.root).filter((name) => name.startsWith(HANDLED_NOTE_PREFIX)),
      [],
      'acted on and removed',
    );
    assert.equal(rows(paths.database, "SELECT value FROM meta WHERE key = 'restore_notes_acted'").length, 1);
    const audit = readdirSync(join(stateDir, 'audit'))
      .map((name) => readFileSync(join(stateDir, 'audit', name), 'utf8'))
      .join('');
    assert.match(audit, /"operation":"events\.restored-kept-live","outcome":"failed"/);
    assert.match(audit, /"operation":"events\.restored-switched-off"/);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('a note no recorded restore wrote is acted on only to switch everything off: what it carries is ignored', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-unbound-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    const paths = eventPaths(stateDir);
    await preparedDatabase(stateDir);
    await runOnce(stateDir, configDir, async () => undefined);
    write(paths.database, [
      'UPDATE event_settings SET enabled = 1 WHERE singleton = 1',
      `INSERT INTO agent_session_settings (singleton, relay_home, relay_port, allowed_folders, updated_at)
         VALUES (1, '/example/home/jo/relay', 7777, '["/example/home/jo/work"]', 1)`,
    ]);
    write(paths.database, [
      `INSERT INTO judge_budget_versions (id, version, document, digest) VALUES ('judge-budget@1', 1, '{"made-up":1}', 'digest-1')`,
      "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('judge-budget', 'judge-budget', 1, NULL, 1)",
      "INSERT INTO projects (id, name, repo, tenant, created_at, updated_at) VALUES ('acme-site', 'acme-site', NULL, 'acme', 1, 1)",
    ]);
    // A forged note: it would widen the folders a session may work in.
    writeNote(
      stateDir,
      {
        id: '9999999999999999',
        kept: {
          version: 1,
          tables: {
            agent_session_settings: {
              columns: ['singleton', 'relay_home', 'relay_port', 'allowed_folders', 'updated_at'],
              rows: [[1, '/example/home/jo/relay', 7777, '["/example/home/jo"]', 2]],
            },
          },
          counters: {},
        },
      },
      { bound: false },
    );
    await runOnce(stateDir, configDir, async (client) => {
      assert.equal(((await client.request('status')) as { enabled: boolean }).enabled, false, 'switched off');
    });
    // Neither the note's wider folders nor the backup's: with nothing trusted, none, and no judge budget.
    assert.deepEqual(rows(paths.database, 'SELECT allowed_folders FROM agent_session_settings'), []);
    assert.deepEqual(rows(paths.database, "SELECT version FROM active_versions WHERE kind = 'judge-budget'"), []);
    assert.ok(rows(paths.database, 'SELECT 1 FROM projects').length === 1, 'the backup’s projects stay');
    const audit = readdirSync(join(stateDir, 'audit'))
      .map((name) => readFileSync(join(stateDir, 'audit', name), 'utf8'))
      .join('');
    assert.match(audit, /"operation":"events\.restore-note-unbound"/);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

const TARGET = { targetId: 'target-1', version: 1, kind: 'dry-run' as const, retentionMs: 86_400_000 };
const RULE = {
  ruleId: 'rule-1',
  version: 1,
  source: {
    channel: 'gmail' as const,
    accountIds: ['ibx_AAAAAAAAAAAAAAAA'],
    options: { channel: 'gmail' as const, labels: 'inbox' as const, includeSpamTrash: false },
  },
  event: { type: 'gmail.message.received', version: 1 },
  condition: { path: '/subject', op: 'exists' },
  mapping: { constant: 'safe' },
  targets: [TARGET],
  subscribers: [],
  judges: [],
  deliveryRateCap: 60,
  retention: {
    ingestMs: 604_800_000,
    holdMs: 604_800_000,
    deliveryMs: 604_800_000,
    dryrunMs: 86_400_000,
    sseReplayMs: 604_800_000,
    deadLetterMs: 604_800_000,
    decisionMetadataMs: 7_776_000_000,
  },
};

test('after a restore the next version a workflow is saved at, highest plus one, lands above the live highest', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-placeholders-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    const paths = eventPaths(stateDir);
    await preparedDatabase(stateDir);
    await runOnce(stateDir, configDir, async () => undefined);
    const saved = async (versions: readonly number[]) => {
      const database = await openEventDatabase({ stateDir });
      try {
        const store = new ImmutableVersions(database.database);
        for (const version of versions) {
          if (version === 1) store.createTarget(TARGET);
          store.createRule({ ...RULE, version }, Date.now());
        }
      } finally {
        database.close();
      }
    };
    await saved([1]);
    const backup = join(stateDir, 'backup-events.sqlite');
    copyFileSync(paths.database, backup);
    // Live since: saved three times more, up to version 4.
    await saved([2, 3, 4]);
    writeNote(stateDir, { id: '2468ace013579bdf', kept: await readKeptLive(paths.database) });
    for (const side of ['-wal', '-shm']) await rm(`${paths.database}${side}`, { force: true });
    copyFileSync(backup, paths.database);
    await runOnce(stateDir, configDir, async () => undefined);
    assert.deepEqual(
      rows(paths.database, "SELECT MAX(version) AS version FROM rule_versions WHERE rule_id = 'rule-1'"),
      [{ version: 4 }],
    );
    // The app's save: the highest plus one. It works, above every number the live database used; one below never does.
    const database = await openEventDatabase({ stateDir });
    try {
      const store = new ImmutableVersions(database.database);
      const highest = (
        database.database
          .prepare("SELECT MAX(version) AS version FROM rule_versions WHERE rule_id = 'rule-1'")
          .get() as {
          version: number;
        }
      ).version;
      const made = store.createRule({ ...RULE, version: highest + 1 }, Date.now());
      assert.equal(made.version, 5);
      assert.throws(() => store.createRule({ ...RULE, version: 3 }, Date.now()));
    } finally {
      database.close();
    }
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('a switch-off that fails through each part’s own path is done in plain SQL, and the start goes on', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-plain-switch-off-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    const paths = eventPaths(stateDir);
    await preparedDatabase(stateDir);
    let before = 0;
    await runOnce(stateDir, configDir, async (client) => {
      before = ((await client.request('status')) as { switchGeneration: number }).switchGeneration;
    });
    write(paths.database, [
      'UPDATE event_settings SET enabled = 1 WHERE singleton = 1',
      `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
         VALUES ('wf-made-up@1', 'wf-made-up', 1, '{}', 'made-up', 'active', 'ap_made_up', 'act-made-up', 1)`,
      "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', 'wf-made-up', 1, NULL, 1)",
      "INSERT INTO judge_kind_versions (id, kind, version, document, digest) VALUES ('jk-made-up', 'typesafe', 1, '{}', 'made-up')",
      "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('judge-kind', 'typesafe', 1, NULL, 1)",
      `INSERT INTO subscriber_versions (id, subscriber_id, version, document, digest, state, approval_id, activated_at)
         VALUES ('sv-made-up', 'sub-made-up', 1, '{}', 'made-up', 'active', 'ap_made_up_2', 1)`,
    ]);
    writeNote(stateDir, { id: '1357913579135791', kept: null, keptWhy: 'made up' });
    await runOnce(
      stateDir,
      configDir,
      async (client) => {
        const status = (await client.request('status')) as {
          enabled: boolean;
          switchGeneration: number;
          held?: unknown;
        };
        assert.equal(status.enabled, false);
        assert.ok(status.switchGeneration > before);
        assert.equal(status.held, undefined, 'not held: the plain switch-off worked');
      },
      {
        restoredSwitchOff: async () => {
          throw new Error('a made-up failure of the switch-off');
        },
      },
    );
    assert.deepEqual(rows(paths.database, "SELECT kind FROM active_versions WHERE kind IN ('rule', 'judge-kind')"), []);
    assert.deepEqual(
      rows(paths.database, "SELECT generation FROM judge_kind_disable_generations WHERE kind = 'typesafe'"),
      [{ generation: 1 }],
    );
    assert.deepEqual(
      rows(paths.database, "SELECT state FROM subscriber_versions WHERE subscriber_id = 'sub-made-up'"),
      [{ state: 'inert' }],
    );
    assert.equal(rows(paths.database, "SELECT value FROM meta WHERE key = 'restore_notes_acted'").length, 1);
    const audit = readdirSync(join(stateDir, 'audit'))
      .map((name) => readFileSync(join(stateDir, 'audit', name), 'utf8'))
      .join('');
    assert.match(audit, /"operation":"events\.restored-switched-off","outcome":"failed"[^\n]*plain SQL/);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('when neither switch-off works the service starts held: its socket answers, says why, and refuses the rest', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-held-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    const paths = eventPaths(stateDir);
    await preparedDatabase(stateDir);
    await runOnce(stateDir, configDir, async () => undefined);
    writeNote(stateDir, { id: '8642086420864208', kept: null, keptWhy: 'made up' });
    await runOnce(
      stateDir,
      configDir,
      async (client) => {
        const status = (await client.request('status')) as { held?: { reason: string; fix: string }; enabled: boolean };
        assert.match(String(status.held?.reason), /could not be switched off/);
        assert.match(String(status.held?.fix), /backup restore before-restore/);
        assert.equal(status.enabled, false);
        const refused = await client.request('pause').catch((error: unknown) => error);
        assert.match(JSON.stringify(refused) + String(refused), /held/);
      },
      {
        restoredSwitchOff: async () => {
          throw new Error('a made-up failure of the switch-off');
        },
        plainSwitchOff: () => {
          throw new Error('a made-up failure in plain SQL');
        },
      },
    );
    // Not acted on: the note waits, taken aside, for the next start.
    assert.equal(rows(paths.database, "SELECT value FROM meta WHERE key = 'restore_notes_acted'").length, 0);
    assert.equal(readdirSync(paths.root).filter((name) => name.startsWith(HANDLED_NOTE_PREFIX)).length, 1);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('an owner that starts clears the mark a restore left, with a note to act on or none: no undo of it is exact after', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-restored-mark-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    const paths = eventPaths(stateDir);
    await preparedDatabase(stateDir);
    await runOnce(stateDir, configDir, async () => undefined);
    for (const withNote of [true, false]) {
      write(paths.database, [
        "INSERT INTO meta (key, value) VALUES ('restored_by', '00112233aabbccdd') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ]);
      if (withNote) writeNote(stateDir, { id: '0f0f0f0f0f0f0f0f', kept: null, keptWhy: 'made up' });
      await runOnce(stateDir, configDir, async () => undefined);
      assert.deepEqual(
        rows(paths.database, "SELECT value FROM meta WHERE key = 'restored_by'"),
        [],
        `note: ${withNote}`,
      );
    }
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('the kept tables are the event database’s own, and so is every table named as checked', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-kept-schema-');
  try {
    const database = await openEventDatabase({ stateDir });
    try {
      const tables = new Set(
        (
          database.database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
        ).map((row) => row.name),
      );
      for (const kept of EVENTS_KEPT_LIVE) {
        assert.ok(tables.has(kept.table), `${kept.table} is a table`);
        if (kept.where !== undefined)
          database.database.prepare(`SELECT 1 FROM ${kept.table} WHERE ${kept.where}`).all();
      }
      for (const checked of EVENTS_NOT_KEPT) assert.ok(tables.has(checked.table), `${checked.table} is a table`);
      for (const usage of EVENTS_USAGE) {
        assert.ok(tables.has(usage.table), `${usage.table} is a table`);
        database.database
          .prepare(`SELECT ${[...usage.key, ...(usage.own ?? [])].join(', ')} FROM ${usage.table}`)
          .all();
      }
      for (const parent of EVENTS_USAGE_PARENTS) {
        assert.ok(tables.has(parent.table), `${parent.table} is a table`);
        for (const from of parent.from) {
          database.database.prepare(`SELECT ${from.columns.join(', ')} FROM ${from.table}`).all();
        }
      }
      for (const floor of EVENTS_VERSION_FLOORS) {
        database.database.prepare(`SELECT ${floor.object}, version FROM ${floor.table}`).all();
      }
      // Every foreign key into a kept table comes from a kept table, a merged one, or a usage table whose rows merge.
      const kept = new Set(EVENTS_KEPT_LIVE.map((entry) => entry.table));
      const handled = new Set([...kept, ...EVENTS_USAGE.map((usage) => usage.table), 'nonce_counters']);
      for (const table of tables) {
        const keys = database.database.prepare(`PRAGMA foreign_key_list("${table}")`).all() as { table: string }[];
        for (const key of keys) {
          if (!kept.has(key.table)) continue;
          assert.ok(handled.has(table), `${table} points at the kept ${key.table}, and is not handled`);
          const parent = EVENTS_KEPT_LIVE.find((entry) => entry.table === key.table);
          assert.ok(
            parent?.mode === 'merge' || (table === 'project_folders' && key.table === 'projects'),
            `${table} points at ${key.table}, which a restore would replace`,
          );
        }
      }
      for (const counter of EVENTS_COUNTERS) {
        assert.ok(tables.has(counter.table), `${counter.table} is a table`);
        database.database
          .prepare(
            `SELECT ${[...counter.key, counter.counter].join(', ')} FROM ${counter.table}${counter.where === undefined ? '' : ` WHERE ${counter.where}`}`,
          )
          .all();
      }
      for (const revocation of EVENTS_REVOCATIONS) {
        assert.ok(tables.has(revocation.table), `${revocation.table} is a table`);
        database.database
          .prepare(
            `SELECT ${[...revocation.key, ...(revocation.columns ?? []), ...(revocation.later === undefined ? [] : [revocation.later])].join(', ')} FROM ${revocation.table}${revocation.where === undefined ? '' : ` WHERE ${revocation.where}`}`,
          )
          .all();
      }
      for (const usage of EVENTS_USAGE) {
        if (usage.needs === undefined) continue;
        database.database.prepare(`SELECT ${usage.needs.key} FROM ${usage.needs.table}`).all();
        database.database.prepare(`SELECT ${usage.needs.column} FROM ${usage.table}`).all();
      }
      // Every table is classified — restored as the backup has it, kept live, or merged — so a new one cannot slip
      // through a restore unjudged: each named here is a table, and each restored one is in no other list.
      const merged = [
        ...EVENTS_KEPT_LIVE.map((entry) => entry.table),
        ...EVENTS_COUNTERS.map((entry) => entry.table),
        ...EVENTS_USAGE.map((entry) => entry.table),
        ...EVENTS_USAGE_PARENTS.map((entry) => entry.table),
        ...EVENTS_VERSION_FLOORS.map((entry) => entry.table),
        ...EVENTS_REVOCATIONS.map((entry) => entry.table),
        ...EVENTS_NOT_KEPT.map((entry) => entry.table),
        ...(EVENTS_KEPT_LIVE_META.length > 0 ? ['meta'] : []),
      ];
      const restored = EVENTS_RESTORED.map((entry) => entry.table);
      for (const table of restored) {
        assert.ok(tables.has(table), `${table} is a table`);
        assert.ok(!merged.includes(table), `${table} is restored and also kept live or merged`);
      }
      const classified = new Set([...merged, ...restored]);
      const unclassified = [...tables].filter((table) => !classified.has(table)).sort();
      assert.deepEqual(unclassified, [], `every table is classified in core's events-kept-live.ts`);
    } finally {
      database.close();
    }
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
