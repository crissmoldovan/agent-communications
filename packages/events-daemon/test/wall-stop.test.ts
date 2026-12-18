import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CommsError, type Config, type ConfigStore, type SecretStore } from '@agentcomms/core';
import { gmailMessageReceivedV1, targetQueues } from '@agentcomms/events';
import { WALL_DECISION_OUTCOMES } from '../src/domain/messages.ts';
import { ImmutableVersions } from '../src/domain/versions.ts';
import { DeliveryDispatcher, type DeliveryDispatchHandler, DryRunDispatcher } from '../src/runtime/dispatcher.ts';
import { EventEvaluator } from '../src/runtime/evaluate.ts';
import type { JudgeCoordinator } from '../src/runtime/judge-coordinator.ts';
import { LinearGateRefused } from '../src/runtime/linear-client.ts';
import { LinearDispatcher } from '../src/runtime/linear-dispatcher.ts';
import { eventPaths } from '../src/runtime/paths.ts';
import { QueueDispatcher } from '../src/runtime/queue-dispatcher.ts';
import { SessionDispatcher } from '../src/runtime/session-dispatcher.ts';
import { SseDispatcher } from '../src/runtime/sse-dispatcher.ts';
import { tenantAdoptApply } from '../src/runtime/tenant-control.ts';
import {
  assertWall,
  isWallAwaitingAdoption,
  isWallStopped,
  wallAwaitsAdoption,
  wallContext,
  wallRefusal,
} from '../src/runtime/wall.ts';
import { WebhookDispatcher } from '../src/runtime/webhook-dispatcher.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { openEventSecretStore, selectEventSecretStore } from '../src/store/event-secrets.ts';
import { EventRecordCipher } from '../src/store/records.ts';
import { sseSubscriber } from './support/events-owner.ts';
import {
  cli,
  dryRun,
  rule as harnessRule,
  lane,
  RULE,
  readDatabase,
  setUp,
  withLaneOwner,
} from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { testWriterQuiescer } from './support/writer-quiescer.ts';

/*
 * What stops means (design 2026-11-06-workspaces WS22): a state worked out at the fence, with nothing revoked. A message that
 * arrives while stopped is decided content-free, a run in flight ends at its next fence, and a delivery claimed but not sent
 * ends cancelled. Fix the gap, and the next message goes through. `acme` is a made-up organisation.
 */

const NOW = 1_800_000_000_000;
const ACCOUNT = 'ibx_WALLSTOPWALLSTOP1';

class MemorySecretStore implements SecretStore {
  readonly kind = 'file' as const;
  readonly #values = new Map<string, string>();
  async get(ref: string): Promise<string | null> {
    return this.#values.get(ref) ?? null;
  }
  async set(ref: string, value: string): Promise<void> {
    this.#values.set(ref, value);
  }
  async delete(ref: string): Promise<boolean> {
    return this.#values.delete(ref);
  }
  invalidate(): void {}
}

const RETENTION = {
  ingestMs: 60_000,
  holdMs: 60_000,
  deliveryMs: 60_000,
  dryrunMs: 60_000,
  sseReplayMs: 60_000,
  deadLetterMs: 60_000,
  decisionMetadataMs: 60_000,
};

const passing = async () => ({
  approvalId: 'approval',
  authorizationActivationId: 'activation',
  usedAt: 'now',
  switchGeneration: 7,
});

const CONFIG = {
  load: async () =>
    ({
      version: 2,
      inboxes: { 'acme/gmail': { id: ACCOUNT, provider: 'gmail' } },
      accounts: {},
    }) as unknown as Config,
} as Pick<ConfigStore, 'load'>;

const APPROVALS = { get: async () => null };

/** One active workflow, its one message evaluated with a fence that passes: a delivery, waiting. */
async function waiting(target: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const stateDir = await shortTempDir('aev-wall-stop-');
  const store = await openEventDatabase({ stateDir });
  store.database.exec('UPDATE event_settings SET enabled = 1, switch_generation = 7 WHERE singleton = 1');
  await selectEventSecretStore(store.database, 'file');
  const secrets = await openEventSecretStore({
    database: store.database,
    paths: store.paths,
    configDir: '/srv/config',
    stores: { file: new MemorySecretStore() },
  });
  const cipher = new EventRecordCipher(store.database, secrets, testWriterQuiescer());
  const versions = new ImmutableVersions(store.database);
  versions.createTarget(target as never);
  const queued = targetQueues(target as never);
  const sse = target.kind === 'sse' ? sseSubscriber({ subscriberId: 'stream', events: false }) : null;
  if (sse !== null) versions.createSubscriber(sse as never);
  versions.createRule({
    ruleId: 'rule-stop',
    version: 1,
    source: {
      channel: 'gmail',
      accountIds: [ACCOUNT],
      options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
    },
    event: { type: 'gmail.message.received', version: 1 },
    condition: { path: '/subject', op: 'exists' },
    mapping: {
      from: { $path: '/from' },
      subject: { $path: '/subject' },
      snippet: { $path: '/snippet' },
      messageId: { $path: '/messageId' },
    },
    targets: [target],
    subscribers: sse === null ? [] : [sse],
    judges: [],
    deliveryRateCap: 10,
    retention: queued ? { ...RETENTION, queueMs: 86_400_000 } : RETENTION,
    ...extra,
  });
  store.database.exec(
    `UPDATE rule_versions SET state = 'active', approval_id = 'approval', authorization_activation_id = 'activation', activated_at = ${NOW} WHERE rule_id = 'rule-stop' AND version = 1;
     INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', 'rule-stop', 1, 'c', ${NOW});`,
  );
  const event = {
    ...gmailMessageReceivedV1.examples[1],
    id: 'e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7',
    account: { name: 'Synthetic', id: ACCOUNT, channel: 'gmail' as const },
    subject: 'A synthetic subject',
  };
  (
    store.database.prepare(
      `INSERT INTO ingest (event_id, installation_id, type, version, account_id, dedupe_key, occurred_at, observed_at, staged_at) VALUES (?, ?, ?, 1, ?, 'dedupe', ?, ?, ?)`,
    ) as unknown as { run(...values: unknown[]): void }
  ).run(event.id, store.installationId, event.type, ACCOUNT, NOW, NOW, NOW);
  const evaluator = new EventEvaluator({
    store,
    cipher,
    now: () => NOW,
    fence: passing,
    taint: { record: async () => undefined },
    judgeCoordinator: {} as JudgeCoordinator,
  });
  return { stateDir, store, cipher, event, evaluator };
}

/** A fence that lets `pass` calls through, and then meets the wall. */
function fenceAfter(pass: number) {
  let calls = 0;
  const fence = async () => {
    calls += 1;
    if (calls > pass) throw wallRefusal('target', null);
    return passing();
  };
  return { fence, calls: () => calls };
}

const row = (store: { database: DatabaseSync }, table: string, columns: string) =>
  ({ ...(store.database.prepare(`SELECT ${columns} FROM ${table} LIMIT 1`).get() as object) }) as Record<
    string,
    unknown
  >;

// One case per dispatcher, each stopped before its claim, after it, and at its last fence if it has one: before anything left.
// That last fence is only a WhatsApp row's: it appends inside D's live-list gate, which asks the fence once more (D6).

const RECHECKING = async (_input: unknown, recheck: () => Promise<void>, commit: () => unknown) => {
  await recheck();
  return commit();
};
const LIVE_LIST_GATE = {
  withCurrentDryRunVisibility: RECHECKING,
  withCurrentSseFrameVisibility: RECHECKING,
} as never;

interface DispatcherCase {
  readonly name: string;
  readonly target: Record<string, unknown>;
  readonly extra?: Record<string, unknown>;
  readonly dispatcher: (input: {
    readonly store: Awaited<ReturnType<typeof openEventDatabase>>;
    readonly cipher: EventRecordCipher;
    readonly fence: () => Promise<unknown>;
    readonly attempts: { count: number };
  }) => { dispatch(id: string): Promise<{ readonly state: string }> };
  readonly afterClaim?: number;
  /** A dispatcher that asks the fence a third time, right before it writes. */
  readonly lastFence?: true;
}

const WEBHOOK = {
  targetId: 'target-stop',
  version: 1,
  kind: 'webhook',
  url: { kind: 'plain', value: 'https://hook.example.com/in' },
  approvedAddressSet: ['93.184.216.34'],
  signing: 'standard-webhooks',
  ordering: 'strict',
  retryLimit: 3,
  representation: 'plain',
};

const EVERY_DISPATCHER: readonly DispatcherCase[] = [
  {
    name: 'dry-run',
    lastFence: true,
    target: { targetId: 'target-stop', version: 1, kind: 'dry-run', retentionMs: 60_000 },
    dispatcher: ({ store, cipher, fence }) =>
      new DryRunDispatcher({
        store,
        cipher,
        approvals: APPROVALS as never,
        config: CONFIG,
        fence,
        whatsappVisibilityFence: LIVE_LIST_GATE,
        now: () => NOW,
      }),
  },
  {
    name: 'webhook',
    target: WEBHOOK,
    dispatcher: ({ store, cipher, fence, attempts }) =>
      new WebhookDispatcher({
        store,
        cipher,
        approvals: APPROVALS as never,
        config: CONFIG,
        fence,
        now: () => NOW,
        secretReader: async ({ purpose }) =>
          purpose === 'webhook-signing'
            ? [{ generation: 1, lifecycle: 'current', secretDigest: 'd', material: 'whsec_ZmFrZS1zaWduaW5n' }]
            : ([] as never),
        resolver: {
          resolve: async () => {
            attempts.count += 1;
            return ['93.184.216.34'];
          },
        } as never,
        tcpConnect: async () => {
          attempts.count += 1;
          throw new Error('nothing connects here');
        },
      }),
  },
  {
    name: 'Linear',
    target: {
      targetId: 'target-stop',
      version: 1,
      kind: 'linear',
      team: { id: '11111111-1111-4111-8111-111111111111', key: 'ENG' },
      title: { text: '{{subject}}' },
      description: { text: '{{subject}}' },
      labels: [],
      assignee: null,
    },
    dispatcher: ({ store, cipher, fence, attempts }) =>
      new LinearDispatcher({
        store,
        cipher,
        approvals: APPROVALS as never,
        config: CONFIG,
        fence,
        now: () => NOW,
        secrets: {
          readLiveGenerations: async () => [
            { generation: 1, lifecycle: 'current', secretDigest: 'd', material: 'fake-linear-key' },
          ],
        } as never,
        client: {
          request: async (input: { gates: { beforeGate(phase: string): Promise<void> } }) => {
            // As the real client does: the awaited fences before any phase's action, and a refusal wrapped.
            await input.gates.beforeGate('dns').catch((cause: unknown) => {
              throw new LinearGateRefused('dns' as never, cause);
            });
            attempts.count += 1;
            throw new Error('nothing reaches Linear here');
          },
        } as never,
      }),
  },
  {
    name: 'queue',
    lastFence: true,
    target: { targetId: 'target-stop', version: 1, kind: 'queue', retentionMs: 86_400_000, show: 'summary' },
    dispatcher: ({ store, cipher, fence }) =>
      new QueueDispatcher({
        store,
        cipher,
        approvals: APPROVALS as never,
        config: CONFIG,
        fence,
        whatsappVisibilityFence: LIVE_LIST_GATE,
        now: () => NOW,
        laneRefusal: async () => null,
      }),
  },
  {
    name: 'session',
    target: {
      targetId: 'target-stop',
      version: 1,
      kind: 'session',
      find: { folder: '/example/work/acme/site' },
      ifNone: 'start',
      provider: 'claude',
      mode: 'manual',
      ifBusy: 'queue',
      context: [{ text: 'Look at this.' }],
    },
    dispatcher: ({ store, cipher, fence, attempts }) =>
      new SessionDispatcher({
        store,
        cipher,
        approvals: APPROVALS as never,
        config: CONFIG,
        fence,
        now: () => NOW,
        sessions: {
          // The dispatcher's next look at the fence, as `#refence` makes before anything leaves.
          relay: async () => {
            await fence();
            attempts.count += 1;
            throw new Error('nothing reaches the relay here');
          },
        } as never,
        follower: { notify: () => undefined } as never,
        generate: (async () => {
          attempts.count += 1;
          throw new Error('nothing asks a model here');
        }) as never,
      }),
  },
  {
    name: 'SSE',
    lastFence: true,
    target: {
      targetId: 'target-stop',
      version: 1,
      kind: 'sse',
      subscriberId: 'stream',
      subscriberVersion: 1,
      representation: 'plain',
    },
    dispatcher: ({ store, cipher, fence }) =>
      new SseDispatcher({
        store,
        cipher,
        approvals: APPROVALS as never,
        config: CONFIG,
        fence,
        visibilityGate: LIVE_LIST_GATE,
        hasConcreteWhatsAppVisibilityFence: true,
        now: () => NOW,
      }),
  },
];

for (const each of EVERY_DISPATCHER) {
  for (const pass of each.lastFence === true ? [0, 1, 2] : [0, 1]) {
    const when = ['before its claim', 'once claimed', 'at its last fence'][pass];
    test(`${each.name}: a delivery ${when} ends cancelled, not retried, with no attempt sent`, {
      skip: WINDOWS_SKIP,
    }, async () => {
      const setup = await waiting(each.target, each.extra ?? {});
      try {
        const { store, cipher, event, evaluator } = setup;
        const outcome = await evaluator.admit({
          event,
          eventId: event.id,
          ruleId: 'rule-stop',
          ruleVersion: 1,
          stagedAt: NOW,
        });
        assert.equal(outcome, 'terminal');
        const { id } = store.database.prepare('SELECT id FROM deliveries').get() as { id: string };
        if (pass === 2)
          store.database.prepare('UPDATE deliveries SET whatsapp_message_id = ? WHERE id = ?').run('wamid-stop', id);
        const gate = fenceAfter(pass);
        const attempts = { count: 0 };
        const dispatcher = each.dispatcher({ store, cipher, fence: gate.fence, attempts });
        const result = await dispatcher.dispatch(id);
        assert.equal(result.state, 'terminal');
        assert.ok(gate.calls() > pass, 'the wall was met');
        assert.deepEqual(row(store, 'deliveries', 'state, encrypted_record, next_at, lease_until, last_error_code'), {
          state: 'cancelled',
          encrypted_record: null,
          next_at: null,
          lease_until: null,
          last_error_code: 'WALL',
        });
        assert.equal(attempts.count, 0, 'nothing left');
      } finally {
        setup.store.close();
        await rm(setup.stateDir, { recursive: true, force: true });
      }
    });
  }
}

// Between migration 40 and the first adoption (finding 5). A delivery stopped only by what adoption settles waits: nothing is
// sent, nothing ends, and its content stays.

for (const each of EVERY_DISPATCHER) {
  test(`${each.name}: a delivery waiting for adoption stays queued, with its content and no attempt`, {
    skip: WINDOWS_SKIP,
  }, async () => {
    const setup = await waiting(each.target, each.extra ?? {});
    try {
      const { store, cipher, event, evaluator } = setup;
      assert.equal(
        await evaluator.admit({ event, eventId: event.id, ruleId: 'rule-stop', ruleVersion: 1, stagedAt: NOW }),
        'terminal',
      );
      const { id } = store.database.prepare('SELECT id FROM deliveries').get() as { id: string };
      const attempts = { count: 0 };
      const dispatcher = each.dispatcher({
        store,
        cipher,
        fence: async () => {
          throw wallAwaitsAdoption();
        },
        attempts,
      });
      await assert.rejects(dispatcher.dispatch(id), isWallAwaitingAdoption);
      assert.deepEqual(row(store, 'deliveries', 'state, next_at, lease_until, last_error_code, attempts'), {
        state: 'queued',
        next_at: 0,
        lease_until: null,
        last_error_code: null,
        attempts: 0,
      });
      assert.notEqual(row(store, 'deliveries', 'encrypted_record').encrypted_record, null, 'its content is kept');
      assert.equal(attempts.count, 0, 'nothing left');
    } finally {
      setup.store.close();
      await rm(setup.stateDir, { recursive: true, force: true });
    }
  });
}

const QUEUE_TARGET = { version: 1, kind: 'queue', retentionMs: 86_400_000, show: 'summary' } as const;
const ADOPTION_CONFIG = {
  load: async () =>
    ({
      version: 2,
      inboxes: { 'acme/gmail': { id: ACCOUNT, provider: 'gmail' } },
      accounts: {},
      tenants: { acme: { label: 'Acme' }, northwind: { label: 'Northwind' } },
    }) as unknown as Config,
} as Pick<ConfigStore, 'load'>;

/** A delivery queued before the move, on a store as migration 40 left it, behind the real wall and the one router. */
async function queuedBeforeTheMove(targetId: string) {
  const setup = await waiting({ ...QUEUE_TARGET, targetId });
  const { store, cipher, event, evaluator } = setup;
  assert.equal(
    await evaluator.admit({ event, eventId: event.id, ruleId: 'rule-stop', ruleVersion: 1, stagedAt: NOW }),
    'terminal',
  );
  store.database.prepare("DELETE FROM meta WHERE key = 'workspaces_settled'").run();
  const { id } = store.database.prepare('SELECT id FROM deliveries').get() as { id: string };
  const stored = store.database.prepare("SELECT document FROM rule_versions WHERE rule_id = 'rule-stop'").get() as {
    document: string;
  };
  let clock = NOW;
  const fence = async () => {
    await assertWall(
      JSON.parse(stored.document) as never,
      wallContext(store.database, await ADOPTION_CONFIG.load()),
      'at-use',
    );
    return passing();
  };
  const unused: DeliveryDispatchHandler = { dispatch: async () => assert.fail('not this kind') };
  const router = new DeliveryDispatcher({
    store,
    dryrun: unused,
    webhook: unused,
    sse: unused,
    queue: new QueueDispatcher({
      store,
      cipher,
      approvals: APPROVALS as never,
      config: ADOPTION_CONFIG,
      fence,
      whatsappVisibilityFence: LIVE_LIST_GATE,
      now: () => clock,
      laneRefusal: async () => null,
    }),
    now: () => clock,
  });
  const adopt = () =>
    tenantAdoptApply(
      {
        database: store.database,
        immediate: (work) => store.immediate(work),
        config: ADOPTION_CONFIG,
        connections: { list: () => [], check: async () => assert.fail(), addSeen: async () => assert.fail() },
        slot: { linearSlotKey: async () => null, withLinearSlotKey: async () => null },
      },
      { dryRun: false },
    );
  return { ...setup, id, router, adopt, later: (ms: number) => (clock += ms) };
}

const items = (store: { database: DatabaseSync }) =>
  (store.database.prepare('SELECT COUNT(*) AS n FROM queue_items').get() as { n: number }).n;

test('a delivery queued before the move waits, and goes out after adoption', { skip: WINDOWS_SKIP }, async () => {
  const setup = await queuedBeforeTheMove('target-stop');
  try {
    const { store, id, router, adopt } = setup;
    assert.deepEqual(await router.dispatch(id), { state: 'waiting-adoption', deliveryId: id });
    assert.equal(row(store, 'deliveries', 'state').state, 'queued');
    assert.notEqual(row(store, 'deliveries', 'encrypted_record').encrypted_record, null);
    assert.equal(items(store), 0, 'nothing went out');
    // It steps out of the way of the batch for a while, rather than filling it.
    assert.equal(row(store, 'deliveries', 'next_at').next_at, NOW + 60_000);
    assert.deepEqual(
      (await adopt()).placed.map(({ id: placed, tenant }) => [placed, tenant]),
      [['target-stop', 'acme']],
    );
    assert.deepEqual(await router.dispatch(id), { state: 'delivered', deliveryId: id });
    assert.equal(row(store, 'deliveries', 'state').state, 'delivered');
    assert.equal(items(store), 1, 'it went out');
  } finally {
    setup.store.close();
    await rm(setup.stateDir, { recursive: true, force: true });
  }
});

test('a delivery adoption finds crossing stops rather than goes out', { skip: WINDOWS_SKIP }, async () => {
  const setup = await queuedBeforeTheMove('northwind-hook');
  try {
    const { store, id, router, adopt } = setup;
    assert.equal((await router.dispatch(id)).state, 'waiting-adoption');
    assert.equal(items(store), 0);
    const adopted = await adopt();
    assert.deepEqual(adopted.crossing, [{ ruleId: 'rule-stop', kind: 'target', step: null }]);
    assert.deepEqual(await router.dispatch(id), { state: 'terminal', deliveryId: id });
    assert.deepEqual(row(store, 'deliveries', 'state, encrypted_record, last_error_code'), {
      state: 'cancelled',
      encrypted_record: null,
      last_error_code: 'WALL',
    });
    assert.equal(items(store), 0, 'nothing went out');
  } finally {
    setup.store.close();
    await rm(setup.stateDir, { recursive: true, force: true });
  }
});

test('a batch of deliveries waiting for adoption holds back none behind them', { skip: WINDOWS_SKIP }, async () => {
  const setup = await queuedBeforeTheMove('target-stop');
  try {
    const { store, id, router, later } = setup;
    const due = (now: number) =>
      store.database
        .prepare(
          "SELECT id FROM deliveries WHERE state IN ('queued', 'retryable') AND (next_at IS NULL OR next_at <= ?)",
        )
        .all(now);
    assert.equal(due(NOW).length, 1);
    await router.dispatch(id);
    assert.equal(due(NOW).length, 0, 'the query the scheduler batches by moves past it');
    assert.equal(due(later(60_000)).length, 1, 'and it is asked about again');
  } finally {
    setup.store.close();
    await rm(setup.stateDir, { recursive: true, force: true });
  }
});

// Through a real owner. The harness's mail account is events/gmail; moving the target's row to `personal` opens a gap, and
// moving it back fixes it.

const write = (stateDir: string, sql: string, ...values: (string | number)[]): void => {
  const writer = new DatabaseSync(eventPaths(stateDir).database);
  try {
    writer.prepare(sql).run(...values);
  } finally {
    writer.close();
  }
};

const QUEUE = lane(1);
const QUEUE_ID = QUEUE.targetId as string;
const crossTheWall = (stateDir: string) =>
  write(stateDir, "UPDATE tenant_items SET tenant = 'personal' WHERE kind = 'target' AND id = ?", QUEUE_ID);
const fixTheGap = (stateDir: string) =>
  write(stateDir, "UPDATE tenant_items SET tenant = 'events' WHERE kind = 'target' AND id = ?", QUEUE_ID);

const decisions = (stateDir: string, ruleId = RULE) =>
  readDatabase(stateDir, (database) =>
    (
      database.prepare('SELECT outcome, event_id FROM decisions WHERE rule_id = ? ORDER BY rowid').all(ruleId) as {
        outcome: string;
        event_id: string;
      }[]
    ).map(({ outcome, event_id }) => ({ outcome, event_id })),
  );

test('a message while stopped decides wall-stopped, content-free', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [QUEUE]);
    crossTheWall(harness.stateDir);
    harness.mailbox.send('Invoice while stopped');
    await harness.tick();
    await harness.tick();
    const seen = decisions(harness.stateDir);
    assert.deepEqual(
      seen.map(({ outcome }) => outcome),
      ['wall-stopped'],
    );
    readDatabase(harness.stateDir, (database) => {
      assert.equal(
        (database.prepare('SELECT COUNT(*) AS n FROM deliveries').get() as { n: number }).n,
        0,
        'no deliveries',
      );
      assert.equal(
        (database.prepare('SELECT COUNT(*) AS n FROM ingest_rules WHERE rule_id = ?').get(RULE) as { n: number }).n,
        0,
        'its projection is gone',
      );
      const decision = database.prepare('SELECT * FROM decisions WHERE rule_id = ?').get(RULE) as Record<
        string,
        unknown
      >;
      assert.equal(decision.encrypted_record ?? null, null, 'nothing of the message is kept');
      assert.doesNotMatch(JSON.stringify(decision), /Invoice/u);
    });
  });
});

test('the fix brings it back with nothing renewed', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [QUEUE]);
    const version = () =>
      readDatabase(harness.stateDir, (database) => ({
        ...(database
          .prepare('SELECT digest, approval_id, state FROM rule_versions WHERE rule_id = ?')
          .get(RULE) as object),
      }));
    const before = version();
    crossTheWall(harness.stateDir);
    harness.mailbox.send('While stopped');
    await harness.tick();
    await harness.tick();
    assert.deepEqual(
      decisions(harness.stateDir).map(({ outcome }) => outcome),
      ['wall-stopped'],
    );
    assert.deepEqual(version(), before, 'nothing was revoked');
    fixTheGap(harness.stateDir);
    harness.mailbox.send('After the fix');
    await harness.tick();
    await harness.tick();
    assert.deepEqual(
      decisions(harness.stateDir).map(({ outcome }) => outcome),
      ['wall-stopped', 'matched'],
    );
    assert.deepEqual(version(), before, 'and nothing was renewed');
    assert.equal(
      readDatabase(
        harness.stateDir,
        (database) =>
          (database.prepare("SELECT COUNT(*) AS n FROM deliveries WHERE state = 'delivered'").get() as { n: number }).n,
      ),
      1,
    );
  });
});

test('another workflow on the same mailbox keeps deciding', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [QUEUE]);
    await harness.control.request('target-add', { document: dryRun });
    const other = { ...harnessRule(1, [dryRun]), ruleId: 'other-on-this-mailbox' };
    await harness.control.request('rule-create', { document: other });
    const prepared = (await harness.control.request('rule-enable', {
      ruleId: 'other-on-this-mailbox',
      version: 1,
    })) as { approvalId: string };
    const challenge = (await harness.control.request('approve-challenge', {
      approvalId: prepared.approvalId,
    })) as string;
    await harness.control.request('approve', { approvalId: prepared.approvalId, answer: challenge });
    crossTheWall(harness.stateDir);
    harness.mailbox.send('For both');
    for (let index = 0; index < 4; index += 1) await harness.tick();
    assert.deepEqual(
      decisions(harness.stateDir).map(({ outcome }) => outcome),
      ['wall-stopped'],
    );
    assert.deepEqual(
      decisions(harness.stateDir, 'other-on-this-mailbox').map(({ outcome }) => outcome),
      ['matched'],
      'its neighbour on the mailbox decided, in the same scan',
    );
  });
});

test('the source boundary never throws the wall', { skip: WINDOWS_SKIP }, async () => {
  const source = await readFile(new URL('../src/runtime/disclosure-fence.ts', import.meta.url), 'utf8');
  assert.match(source, /if \(request\.boundary !== 'source'\)\s+await assertWall\(/u);
  // And the scan moves past a stopped workflow's message: the same mail is not read twice.
  await withLaneOwner(async (harness) => {
    await setUp(harness, [QUEUE]);
    crossTheWall(harness.stateDir);
    harness.mailbox.send('Scanned past');
    await harness.tick();
    await harness.tick();
    await harness.tick();
    assert.equal(decisions(harness.stateDir).length, 1, 'one message, one decision, however many scans');
  });
});

test('enable-all refuses a version that crosses', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [QUEUE]);
    await harness.control.request('disable-all');
    crossTheWall(harness.stateDir);
    const enabled = (await harness.control.request('enable-all')) as { approvalId: string };
    const challenge = (await harness.control.request('approve-challenge', {
      approvalId: enabled.approvalId,
    })) as string;
    await assert.rejects(
      harness.control.request('approve', { approvalId: enabled.approvalId, answer: challenge }),
      (error: unknown) => isWallStopped(error) || /reaches outside its workspace/u.test(String(error)),
    );
  });
});

test('nothing is retried', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [QUEUE]);
    harness.mailbox.send('Delivered, then the gap');
    await harness.tick();
    crossTheWall(harness.stateDir);
    harness.mailbox.send('While stopped');
    await harness.tick();
    await harness.tick();
    readDatabase(harness.stateDir, (database) => {
      const waitingRows = database
        .prepare("SELECT id FROM deliveries WHERE state IN ('queued', 'retryable') OR next_at IS NOT NULL")
        .all();
      assert.deepEqual(waitingRows, []);
    });
  });
});

test('workflows list says which is stopped, by kind and step, and nothing is stored', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [QUEUE]);
    const listed = async () =>
      ((await harness.control.request('rules-list')) as Record<string, unknown>[]).filter(
        (each) => each.rule_id === RULE,
      );
    assert.deepEqual(
      (await listed()).map((each) => each.stopped),
      [null],
    );
    const before = (await listed())[0]?.digest;
    crossTheWall(harness.stateDir);
    const [row] = await listed();
    assert.deepEqual(row?.stopped, { kind: 'target', step: null });
    assert.equal(row?.digest, before, 'no digest moves');
    assert.doesNotMatch(JSON.stringify(row), /personal/u, 'and it names nothing else');
    readDatabase(harness.stateDir, (database) => {
      const columns = database.prepare("SELECT name FROM pragma_table_info('rule_versions')").all() as {
        name: string;
      }[];
      assert.ok(columns.some(({ name }) => name === 'digest'));
      assert.ok(!columns.some(({ name }) => /stop/u.test(name)), 'no column holds it');
    });
    fixTheGap(harness.stateDir);
    assert.deepEqual(
      (await listed()).map((each) => each.stopped),
      [null],
    );
    const terminal = await cli(harness.stateDir, ['--json', 'workflows', 'list']);
    assert.equal(terminal.code, 0, terminal.err);
  });
});

test('the message story names wall-stopped', async () => {
  assert.deepEqual(WALL_DECISION_OUTCOMES, ['wall-stopped']);
  const schema = await readFile(
    new URL('../src/operations/contracts/b3-control-v1.schema.json', import.meta.url),
    'utf8',
  );
  assert.ok(schema.includes('"wall-stopped"'));
  assert.ok(schema.includes('"not-chained"'), 'the search must find its neighbour, or finding nothing would pass');
  const read = await readFile(new URL('../../../apps/desktop/src/messages/read.ts', import.meta.url), 'utf8');
  assert.match(read, /wall-stopped/u);
});

test('a stand-in fence does not meet the wall, and that is only ever a test', async () => {
  const scheduler = await readFile(new URL('../src/runtime/scheduler.ts', import.meta.url), 'utf8');
  // The one no-op in production is the materialiser's, which writes content-free state inside a scan. Evaluation, which
  // holds the message, has the real fence: the scheduler gives it no stand-in.
  assert.equal(scheduler.match(/assertDisclosable: async \(\) => undefined/gu)?.length, 1);
  const evaluator = /new EventEvaluator\(\{[\s\S]*?\n {4}\}\);/u.exec(scheduler)?.[0];
  assert.ok(evaluator, 'the scheduler composes an evaluator');
  assert.doesNotMatch(evaluator, /\bfence:/u);
  assert.match(evaluator, /approvals:/u);
});

test('a removed account still purges', { skip: WINDOWS_SKIP }, async () => {
  const setup = await waiting({ targetId: 'target-stop', version: 1, kind: 'dry-run', retentionMs: 60_000 });
  try {
    const { store, cipher, event } = setup;
    const evaluator = new EventEvaluator({
      store,
      cipher,
      now: () => NOW,
      fence: async () => {
        throw new CommsError('NOT_FOUND', 'the account has gone', { details: { reason: 'ACCOUNT_REMOVED' } });
      },
      taint: { record: async () => undefined },
      judgeCoordinator: {} as JudgeCoordinator,
    });
    assert.equal(
      await evaluator.admit({ event, eventId: event.id, ruleId: 'rule-stop', ruleVersion: 1, stagedAt: NOW }),
      'terminal',
    );
    assert.equal(
      (
        store.database.prepare("SELECT COUNT(*) AS n FROM decisions WHERE outcome = 'wall-stopped'").get() as {
          n: number;
        }
      ).n,
      0,
    );
    const evaluate = await readFile(new URL('../src/runtime/evaluate.ts', import.meta.url), 'utf8');
    const removed = evaluate.indexOf('isRemovedAccountError(error)');
    const wall = evaluate.indexOf('isWallStopped(error)');
    assert.ok(removed > 0 && wall > removed, 'a removed account is asked first');
  } finally {
    setup.store.close();
    await rm(setup.stateDir, { recursive: true, force: true });
  }
});

test('a run in flight ends at its next fence, code WALL', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    const flow = {
      flowVersion: 1,
      start: 'hold',
      steps: {
        hold: { kind: 'wait', for: { time: { afterMs: 3_600_000 } }, timeoutMs: 7_200_000, next: { elapsed: 'give' } },
        give: { kind: 'deliver', target: { targetId: QUEUE_ID, version: 1 }, next: {} },
      },
      limits: {
        runsPerHour: 10,
        concurrentRuns: 2,
        sessionsPerHour: 2,
        worktreesPerDay: 5,
        linearWritesPerHour: 30,
        eventsPerHour: 120,
        runMs: 259_200_000,
      },
      events: { namespace: 'events', workflow: 'held', run: ['started'] },
    };
    await harness.control.request('target-add', { document: QUEUE, tenant: 'events' });
    await harness.control.request('rule-create', { document: { ...harnessRule(1, [QUEUE]), flow } });
    await harness.approve(1);
    const enabled = (await harness.control.request('enable-all')) as { approvalId: string };
    const challenge = (await harness.control.request('approve-challenge', {
      approvalId: enabled.approvalId,
    })) as string;
    await harness.control.request('approve', { approvalId: enabled.approvalId, answer: challenge });
    harness.mailbox.send('Starts a run');
    await harness.tick();
    await harness.tick();
    const run = () =>
      readDatabase(harness.stateDir, (database) => ({
        ...(database.prepare('SELECT id, state, end_code FROM workflow_runs').get() as object),
      })) as { id: string; state: string; end_code: string | null };
    assert.equal(run().state, 'waiting');
    crossTheWall(harness.stateDir);
    write(harness.stateDir, 'UPDATE workflow_waits SET wake_at = 1 WHERE run_id = ?', run().id);
    await harness.tick();
    await harness.tick();
    assert.equal(run().state, 'cancelled');
    assert.equal(run().end_code, 'WALL');
    readDatabase(harness.stateDir, (database) => {
      assert.deepEqual(
        database.prepare("SELECT id FROM deliveries WHERE state IN ('queued', 'retryable', 'disclosing')").all(),
        [],
      );
      assert.deepEqual(database.prepare("SELECT id FROM workflow_events WHERE state = 'open'").all(), []);
    });
  });
});
