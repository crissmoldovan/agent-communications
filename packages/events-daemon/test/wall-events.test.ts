import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { CommsError, Config } from '@agentcomms/core';
import { canonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { B3TargetTestControl, TargetResumeControl } from '../src/runtime/b3-target-test-control.ts';
import { eventPaths } from '../src/runtime/paths.ts';
import { addActiveRuleTargetReferences } from '../src/runtime/target-version-references.ts';
import { buildCaseEvent, runCase } from '../src/runtime/workflow/case-run.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { placeItem } from '../src/store/tenant-items.ts';
import { sseSubscriber } from './support/events-owner.ts';
import { dryRun, rule as harnessRule, lane, RULE, readDatabase, setUp, withLaneOwner } from './support/lane-harness.ts';
import { freePort, issueCreated, withLiveEvents } from './support/live-events.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { testWriterQuiescer } from './support/writer-quiescer.ts';

/*
 * Raised events, chains, target test and test runs stay inside the workspace (design 2026-11-06-workspaces §5.1, §5.2). `acme`
 * and `northwind` are made-up organisations.
 */

const ACME = 'ibx_ACMEACMEACMEACME';
const NORTHWIND = 'ibx_NORTHNORTHNORTHN';

const configOf = () =>
  ({
    version: 2,
    inboxes: {
      'acme/gmail': { id: ACME, provider: 'gmail' },
      'northwind/gmail': { id: NORTHWIND, provider: 'gmail' },
    },
    accounts: {},
  }) as unknown as Config;

test('a chain naming a workflow of another workspace is refused at approval, and never starts', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    const on = { raised: ['northwind.upstream.*.*'], withinMs: 60_000 };
    const flow = {
      flowVersion: 1,
      start: 'tell',
      steps: { tell: { kind: 'notify', text: 'Chained', next: {} } },
      limits: {
        runsPerHour: 10,
        concurrentRuns: 2,
        sessionsPerHour: 2,
        worktreesPerDay: 5,
        linearWritesPerHour: 30,
        eventsPerHour: 120,
        runMs: 259_200_000,
      },
      on,
    };
    await harness.control.request('rule-create', { document: { ...harnessRule(1, []), flow } });
    const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
    try {
      writer
        .prepare(
          `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
           VALUES ('upstream@1', 'upstream', 1, ?, 'd', 'active', 'a', 'c', 1)`,
        )
        .run(
          JSON.stringify({
            ruleId: 'upstream',
            version: 1,
            source: { channel: 'gmail', accountIds: ['ibx_NOWHERENOWHERENOW'], options: {} },
            flow: { events: { namespace: 'northwind', workflow: 'upstream' } },
          }),
        );
      writer
        .prepare(
          "INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', 'upstream', 1, 'c', 1)",
        )
        .run();
    } finally {
      writer.close();
    }
    await assert.rejects(harness.approve(1), (error: unknown) => {
      assert.deepEqual((error as CommsError).details, { reason: 'WALL_CROSSED', kind: 'chain', step: null });
      return true;
    });
    harness.mailbox.send('A message');
    await harness.tick();
    await harness.tick();
    readDatabase(harness.stateDir, (database) => {
      assert.equal(database.prepare('SELECT 1 FROM active_versions WHERE object_id = ?').get(RULE), undefined);
      assert.deepEqual(database.prepare('SELECT id FROM workflow_runs').all(), [], 'no run starts');
    });
  });
});

test('a chain to a workflow of its own workspace is approved', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [lane(1)]);
    assert.ok(readDatabase(harness.stateDir, (database) => database.prepare('SELECT 1 FROM active_versions').get()));
  });
});

test('a test case’s message account must be in the workflow’s workspace', () => {
  const rule = harnessRule(1, []) as never;
  const message = {
    type: 'gmail.message.received',
    account: 'ibx_LANEOWNERLANE001',
    from: 'someone@example.test',
    subject: 'x',
    text: 'y',
    attachments: [],
    where: null,
  } as never;
  const ok = buildCaseEvent(rule, message, 1, new Map([['ibx_LANEOWNERLANE001', 'events']]));
  assert.equal((ok.account as { id: string }).id, 'ibx_LANEOWNERLANE001');
  assert.throws(
    () => buildCaseEvent(rule, message, 1, new Map([['ibx_LANEOWNERLANE001', null]])),
    /isn't in a workspace on this Mac/u,
  );
  const twoAccounts = {
    ...(rule as object),
    source: { channel: 'gmail', accountIds: ['ibx_LANEOWNERLANE001', 'ibx_OTHER'] },
  } as never;
  assert.throws(
    () =>
      buildCaseEvent(
        twoAccounts,
        message,
        1,
        new Map([
          ['ibx_LANEOWNERLANE001', 'events'],
          ['ibx_OTHER', 'northwind'],
        ]),
      ),
    /different workspaces/u,
  );
  // An account since removed disagrees with nothing.
  assert.doesNotThrow(() =>
    buildCaseEvent(
      twoAccounts,
      message,
      1,
      new Map([
        ['ibx_LANEOWNERLANE001', 'events'],
        ['ibx_OTHER', null],
      ]),
    ),
  );
  // With no way to ask, as a run the person starts on a draft, it is as it was.
  assert.doesNotThrow(() => buildCaseEvent(rule, message, 1));
});

test('a test run holds its case to the workspace it asks about', async () => {
  const kase = {
    name: 'A case',
    message: {
      type: 'gmail.message.received',
      account: 'ibx_LANEOWNERLANE001',
      from: 'someone@example.test',
      subject: 'x',
      text: 'y',
      attachments: [],
      where: null,
    },
    answers: {},
    expect: { kind: 'not-started' },
    source: { kind: 'conversation' },
  } as never;
  const result = await runCase({
    rule: canonicalFullRuleDocument(harnessRule(1, [dryRun])),
    kase,
    caseId: null,
    ranOn: { version: null, digest: '0'.repeat(64) },
    realJudges: false,
    judge: null,
    budget: { left: 1 },
    installationId: 'test-installation',
    now: () => 1,
    workspaceOf: async () => null,
  });
  assert.match(String(result.error), /isn't in a workspace on this Mac/u);
  assert.equal(result.passed, false);
});

test('the owner’s target test holds a target to its workspace', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    const target = lane(1);
    await setUp(harness, [target]);
    const targetId = target.targetId as string;
    const selector = { targetId, targetVersion: 1 };
    await harness.control.request('targetTest', selector);
    const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
    try {
      writer.prepare("UPDATE tenant_items SET tenant = 'northwind' WHERE kind = 'target' AND id = ?").run(targetId);
    } finally {
      writer.close();
    }
    await assert.rejects(harness.control.request('targetTest', selector), /in its workspace/u);
  });
});

async function withStore(work: (store: Awaited<ReturnType<typeof openEventDatabase>>) => Promise<void>): Promise<void> {
  const stateDir = await shortTempDir('aev-wall-events-');
  const store = await openEventDatabase({ stateDir });
  try {
    await work(store);
  } finally {
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

test('target test answers in the target’s workspace', { skip: WINDOWS_SKIP }, async () => {
  await withStore(async (store) => {
    store.database.exec('UPDATE event_settings SET enabled = 1, switch_generation = 7 WHERE singleton = 1');
    const target = { targetId: 'target-test', version: 1, kind: 'dry-run', retentionMs: 60_000 };
    const rule = (id: string, account: string) => ({
      ruleId: id,
      version: 1,
      source: { channel: 'gmail', accountIds: [account], options: {} },
      targets: [target],
    });
    store.database
      .prepare(
        "INSERT INTO target_versions (id, target_id, version, document, digest) VALUES ('t@1', 'target-test', 1, ?, 'd')",
      )
      .run(JSON.stringify(target));
    store.database
      .prepare(
        `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
         VALUES ('r@1', 'rule-other', 1, ?, 'd', 'active', 'a', 'c', 1)`,
      )
      .run(JSON.stringify(rule('rule-other', NORTHWIND)));
    addActiveRuleTargetReferences(store.database, {
      ruleId: 'rule-other',
      ruleVersion: 1,
      targets: [{ targetId: 'target-test', targetVersion: 1 }],
      createdAt: 1,
    });
    placeItem(store.database, 'target', 'target-test', 'acme', 1);
    const sent: string[] = [];
    const control = new B3TargetTestControl({
      store,
      ports: {
        quiescer: testWriterQuiescer(),
        secrets: {} as never,
        assertObjectSecretReady: async () => ({ ready: true as const }),
      } as never,
      transport: async ({ bytes }) => {
        sent.push(bytes);
      },
      config: { load: async () => configOf() },
    });
    const selector = { kind: 'active', targetId: 'target-test', targetVersion: 1 };
    // The only workflow naming it is in northwind, and the target is acme's.
    await assert.rejects(control.test(selector), /no active exact workflow reference in its workspace/u);
    assert.deepEqual(sent, []);
    store.database.prepare("UPDATE tenant_items SET tenant = 'northwind' WHERE id = 'target-test'").run();
    await control.test(selector);
    assert.ok(sent.length > 0);
  });
});

test('target resume: a binding of another workspace is not live for it', { skip: WINDOWS_SKIP }, async () => {
  await withStore(async (store) => {
    store.database.exec(`UPDATE event_settings SET enabled = 1, switch_generation = 9 WHERE singleton = 1;
      INSERT INTO target_versions (id, target_id, version, document, digest) VALUES ('target-resume@1', 'target-resume', 1, '{"targetId":"target-resume","version":1,"kind":"dry-run","retentionMs":60000}', 'd');
      INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
      VALUES ('rule-resume@1', 'rule-resume', 1, '{"source":{"channel":"gmail","accountIds":["${NORTHWIND}"]}}', 'd', 'active', 'a', 'c', 1);
      INSERT INTO system_reset_outbox (id, reset_epoch, target_id, target_version, encrypted_record, attempts, attempt_limit, expires_at, state, switch_generation, created_at)
      VALUES ('old-reset', 4, 'target-resume', 1, NULL, 20, 20, 86401000, 'dead-lettered', 9, 1000);
      INSERT INTO reset_barriers (reset_epoch, target_id, target_version, state, system_outbox_id, degraded_at)
      VALUES (4, 'target-resume', 1, 'degraded', 'old-reset', 2000);`);
    addActiveRuleTargetReferences(store.database, {
      ruleId: 'rule-resume',
      ruleVersion: 1,
      targets: [{ targetId: 'target-resume', targetVersion: 1 }],
      createdAt: 1,
    });
    placeItem(store.database, 'target', 'target-resume', 'acme', 1);
    const control = new TargetResumeControl({
      store,
      resetSealer: async ({ plaintext }) => Buffer.from(plaintext),
      ports: {
        quiescer: testWriterQuiescer(),
        secrets: {} as never,
        assertObjectSecretReady: async () => ({ ready: true as const }),
      },
      config: { load: async () => configOf() },
      now: () => 10_000,
      newId: () => 'fresh-reset',
    });
    await assert.rejects(control.resume({ targetId: 'target-resume', targetVersion: 1 }));
    store.database.prepare("UPDATE tenant_items SET tenant = 'northwind' WHERE id = 'target-resume'").run();
    assert.deepEqual(await control.resume({ targetId: 'target-resume', targetVersion: 1 }), {
      id: 'fresh-reset',
      resetEpoch: 4,
    });
  });
});

/** Raises one event to the harness's subscriber, placed as `place` says, and reads what became of its delivery. */
async function raisedTo(place: (writer: DatabaseSync) => void): Promise<{
  readonly state: string;
  readonly code: string | null;
  readonly frames: number;
}> {
  const port = await freePort();
  let seen: { state: string; code: string | null; frames: number } | undefined;
  await withLiveEvents([{ document: sseSubscriber({ port, patterns: ['acme.*.*.*'] }) }], async (harness) => {
    const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
    try {
      place(writer);
    } finally {
      writer.close();
    }
    const [eventId] = await harness.raise((run, workflow) => [issueCreated(run, workflow, Date.now())]);
    await harness.tick();
    const row = harness.database
      .prepare('SELECT state, last_error_code FROM event_deliveries WHERE event_id = ?')
      .get(eventId as string) as { state: string; last_error_code: string | null };
    const logged = harness.database.prepare('SELECT COUNT(*) AS n FROM event_stream_log').get() as { n: number };
    seen = { state: row.state, code: row.last_error_code, frames: logged.n };
  });
  assert.ok(seen !== undefined);
  return seen;
}

test('a raised event reaches a subscriber in its workspace', { skip: WINDOWS_SKIP }, async () => {
  const seen = await raisedTo(() => undefined);
  assert.equal(seen.state, 'delivered');
  assert.equal(seen.frames, 1);
});

test('a raised event reaches only a subscriber in its workspace', { skip: WINDOWS_SKIP }, async () => {
  const seen = await raisedTo((writer) => {
    writer.prepare("UPDATE tenant_items SET tenant = 'northwind' WHERE kind = 'subscriber'").run();
  });
  assert.deepEqual(seen, { state: 'cancelled', code: 'SUBSCRIBER_OTHER_WORKSPACE', frames: 0 });
});

test('before the first adoption, a subscriber from before the move waits for it, and receives nothing yet', {
  skip: WINDOWS_SKIP,
}, async () => {
  const seen = await raisedTo((writer) => {
    writer.prepare("DELETE FROM tenant_items WHERE kind = 'subscriber'").run();
    writer.prepare("DELETE FROM meta WHERE key = 'workspaces_settled'").run();
  });
  assert.deepEqual(seen, { state: 'retryable', code: 'WALL_AWAITS_ADOPTION', frames: 0 });
});

test('a subscriber with no workspace receives nothing', { skip: WINDOWS_SKIP }, async () => {
  const seen = await raisedTo((writer) => {
    writer.prepare("DELETE FROM tenant_items WHERE kind = 'subscriber'").run();
  });
  assert.deepEqual(seen, { state: 'cancelled', code: 'SUBSCRIBER_OTHER_WORKSPACE', frames: 0 });
});
