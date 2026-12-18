import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import {
  type Config,
  canonicalJson,
  type DesktopOrigin,
  emptyConfig,
  type SecretStore,
  sha256Hex,
} from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { run } from '../src/cli/program.ts';
import { EventControlClient } from '../src/control/client.ts';
import { canonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { HumanSecret } from '../src/domain/human-secret.ts';
import { B3SecretControl } from '../src/runtime/b3-secret-control.ts';
import { LinearClient } from '../src/runtime/linear-client.ts';
import { hasLinearConnections, LinearConnections } from '../src/runtime/linear-connections.ts';
import { LinearDispatcher } from '../src/runtime/linear-dispatcher.ts';
import { assertWall, wallContext, wallProblems } from '../src/runtime/wall.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { openEventSecretStore, providerSecretOwner, selectEventSecretStore } from '../src/store/event-secrets.ts';
import { EventRecordCipher } from '../src/store/records.ts';
import { placeItem } from '../src/store/tenant-items.ts';
import {
  FAKE_LABELS,
  FAKE_LINEAR_KEY,
  FAKE_ORGANIZATION,
  FAKE_TEAM,
  type FakeLinear,
  startFakeLinear,
} from './support/fake-linear.ts';
import { type LaneHarness, readDatabase, setUp, withLaneOwner } from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { MemorySecretStore } from './support/stand-ins.ts';
import { testWriterQuiescer } from './support/writer-quiescer.ts';

assertLoopbackSeal();

/*
 * Disconnecting means what it says (design 2026-11-06-workspaces §13, WS25). Once this Mac has had a connection the old slot
 * decides nothing, in the wall, in the dispatcher's choice of key, or at activation, and the slot's key goes with the last
 * disconnect and with `linear key`. Every Linear here is the loopback fake, and every key is fake. `acme` and `northwind` are
 * made-up organisations.
 */

const LINEAR = {
  targetId: 'billing-issues',
  version: 1,
  kind: 'linear',
  team: { id: FAKE_TEAM.id, key: FAKE_TEAM.key },
  title: { text: 'Mail: {{subject}}' },
  description: { text: 'Check it.\n\n{{subject}}' },
  labels: [FAKE_LABELS[0]],
  assignee: 'me',
};
const REPLACEMENT = 'fake-linear-replacement-key';

const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: 'com.cueplusplus.agentcomms',
});

async function asPerson(
  harness: LaneHarness,
  argv: readonly string[],
  options: { readonly stdin?: string } = {},
): Promise<{ code: number; out: string; err: string; json<T>(): T }> {
  const stdin = Object.assign(new PassThrough(), { isTTY: false });
  stdin.end(options.stdin ?? '');
  const stdout = Object.assign(new PassThrough(), { isTTY: false });
  const stderr = Object.assign(new PassThrough(), { isTTY: false });
  let out = '';
  let err = '';
  stdout.on('data', (chunk) => {
    out += chunk;
  });
  stderr.on('data', (chunk) => {
    err += chunk;
  });
  const code = await run(['--state-dir', harness.stateDir, '--config-dir', harness.configDir, '--json', ...argv], {
    streams: { stdin, stdout, stderr },
    env: { HOME: join(harness.configDir, '..'), PATH: '' },
    desktopOrigin: ATTESTED,
    localModelAnswers: async () => false,
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { code, out, err, json: <T>() => JSON.parse(out) as T };
}

/** As `asPerson`, with no --json: what a person reads at a terminal. */
async function runPlain(
  harness: LaneHarness,
  argv: readonly string[],
  input = '',
): Promise<{ code: number; err: string }> {
  const stdin = Object.assign(new PassThrough(), { isTTY: false });
  stdin.end(input);
  const stdout = Object.assign(new PassThrough(), { isTTY: false });
  const stderr = Object.assign(new PassThrough(), { isTTY: false });
  let err = '';
  stdout.resume();
  stderr.on('data', (chunk) => {
    err += chunk;
  });
  const code = await run(['--state-dir', harness.stateDir, '--config-dir', harness.configDir, ...argv], {
    streams: { stdin, stdout, stderr },
    env: { HOME: join(harness.configDir, '..'), PATH: '' },
    desktopOrigin: ATTESTED,
    localModelAnswers: async () => false,
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { code, err };
}

function onLinearOwner(work: (harness: LaneHarness, fake: FakeLinear) => Promise<void>): Promise<void> {
  return (async () => {
    const fake = await startFakeLinear({
      workspaces: [{ key: REPLACEMENT, organization: FAKE_ORGANIZATION, teams: [FAKE_TEAM] }],
    });
    try {
      await withLaneOwner((harness) => work(harness, fake), { linearClient: fake.clientOptions() });
    } finally {
      await fake.close();
    }
  })();
}

const slotKey = (harness: LaneHarness) =>
  new EventControlClient({ stateDir: harness.stateDir, clientName: 'person-setup:desktop-app' }).request(
    'provider-key-set',
    { provider: 'linear', hidden: FAKE_LINEAR_KEY },
  );

const deliveryLocationOf = (id: string) => ({
  table: 'deliveries',
  column: 'encryptedRecord',
  key: [{ type: 'text' as const, value: id }],
});

const onlyConnection = async (harness: LaneHarness): Promise<string> => {
  const [only] = (await asPerson(harness, ['linear', 'list'])).json<{ connections: { id: string }[] }>().connections;
  assert.ok(only !== undefined, 'one connection');
  return only.id;
};

const slotHasKey = async (harness: LaneHarness): Promise<boolean> =>
  (await asPerson(harness, ['provider', 'list']))
    .json<{ providers: { id: string; hasKey: boolean }[] }>()
    .providers.some(({ id, hasKey }) => id === 'linear' && hasKey);

async function settle(harness: LaneHarness): Promise<readonly { state: string; code: string | null }[]> {
  for (let index = 0; index < 12; index += 1) await harness.tick();
  return readDatabase(harness.stateDir, (database) =>
    database
      .prepare(
        "SELECT state, last_error_code AS code FROM deliveries WHERE target_kind IN ('linear', 'linear-change') ORDER BY rowid",
      )
      .all()
      .map((row) => ({ ...(row as { state: string; code: string | null }) })),
  );
}

function filesHolding(root: string, needle: string): readonly string[] {
  const found: string[] = [];
  const walk = (folder: string) => {
    for (const name of readdirSync(folder)) {
      const at = join(folder, name);
      const stat = statSync(at, { throwIfNoEntry: false });
      if (stat === undefined) continue;
      if (stat.isDirectory()) walk(at);
      else if (stat.isFile() && readFileSync(at).includes(needle)) found.push(at.slice(root.length + 1));
    }
  };
  walk(root);
  return found.sort();
}

test(
  'the last disconnect stops Linear: no issue is made, the key has gone, and adoption does not bring it back',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    onLinearOwner(async (harness, fake) => {
      await slotKey(harness);
      await setUp(harness, [LINEAR]);
      const adopted = await asPerson(harness, ['workspace', 'adopt']);
      assert.equal(adopted.code, 0, adopted.err);
      assert.equal(adopted.json<{ linear: { tenant: string } }>().linear.tenant, 'events');
      const id = await onlyConnection(harness);
      harness.mailbox.send('first, while connected');
      assert.deepEqual(await settle(harness), [{ state: 'delivered', code: null }]);
      assert.equal(fake.issues.length, 1);

      const removed = await asPerson(harness, ['linear', 'remove', id]);
      assert.equal(removed.code, 0, removed.err);
      assert.equal(await slotHasKey(harness), false, 'the old slot holds no key');

      const issues = fake.issues.length;
      fake.requests.length = 0;
      harness.mailbox.send('second, after the person disconnected');
      const deliveries = await settle(harness);
      assert.equal(fake.issues.length, issues, 'no issue is made after a disconnect');
      assert.equal(fake.requests.length, 0, 'nothing reached Linear at all');
      assert.equal(deliveries.length, 1, 'the message made no delivery to try again');
      const outcomes = readDatabase(harness.stateDir, (database) =>
        database
          .prepare('SELECT outcome FROM decisions ORDER BY rowid')
          .all()
          .map((row) => (row as { outcome: string }).outcome),
      );
      assert.equal(outcomes.at(-1), 'wall-stopped', 'it stopped at the wall, as a stop does (WS22)');

      fake.requests.length = 0;
      const again = await asPerson(harness, ['workspace', 'adopt']);
      assert.equal(again.code, 0, again.err);
      assert.equal(again.json<{ linear: unknown }>().linear, null);
      assert.deepEqual((await asPerson(harness, ['linear', 'list'])).json(), { connections: [] });
      assert.equal(fake.requests.length, 0, 'running adoption again asks Linear nothing');
      assert.deepEqual(filesHolding(join(harness.stateDir, '..'), FAKE_LINEAR_KEY), [], 'no file holds the key');
    }),
);

test(
  'linear key retires the old slot: nothing holds the replaced key, and a disconnect after it sends no key at all',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    onLinearOwner(async (harness, fake) => {
      await slotKey(harness);
      await setUp(harness, [LINEAR]);
      assert.equal((await asPerson(harness, ['workspace', 'adopt'])).code, 0);
      const id = await onlyConnection(harness);
      const root = join(harness.stateDir, '..');

      const replaced = await asPerson(harness, ['linear', 'key', id], { stdin: `${REPLACEMENT}\n` });
      assert.equal(replaced.code, 0, replaced.err);
      assert.deepEqual(filesHolding(root, FAKE_LINEAR_KEY), [], 'no file holds the key the person replaced');
      assert.equal(await slotHasKey(harness), false);

      fake.requests.length = 0;
      harness.mailbox.send('still connected, with the new key');
      assert.deepEqual(await settle(harness), [{ state: 'delivered', code: null }]);
      assert.ok(fake.requests.length > 0);
      assert.ok(
        fake.requests.every(({ authorization }) => authorization === REPLACEMENT),
        'Linear sees only the key that replaced it',
      );

      assert.equal((await asPerson(harness, ['linear', 'remove', id])).code, 0);
      fake.requests.length = 0;
      const issues = fake.issues.length;
      harness.mailbox.send('after replacing and disconnecting');
      await settle(harness);
      assert.equal(fake.requests.length, 0, 'Linear hears nothing, with either key');
      assert.equal(fake.issues.length, issues);
    }),
);

test(
  'a key put back in the old slot after a disconnect connects only if the person names a workspace',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    onLinearOwner(async (harness, fake) => {
      await slotKey(harness);
      await setUp(harness, [LINEAR]);
      assert.equal((await asPerson(harness, ['workspace', 'adopt'])).code, 0);
      assert.equal((await asPerson(harness, ['linear', 'remove', await onlyConnection(harness)])).code, 0);
      await slotKey(harness);

      fake.requests.length = 0;
      const unasked = await asPerson(harness, ['workspace', 'adopt']);
      assert.equal(unasked.code, 0, unasked.err);
      assert.equal(unasked.json<{ linear: unknown }>().linear, null);
      assert.deepEqual((await asPerson(harness, ['linear', 'list'])).json(), { connections: [] });
      assert.equal(fake.requests.length, 0, 'it asks Linear nothing to decide that');

      // Back in the slot, the key decides nothing either: a mail still makes no issue.
      const issues = fake.issues.length;
      harness.mailbox.send('with a key back in the old slot');
      await settle(harness);
      assert.equal(fake.issues.length, issues);

      const asked = await asPerson(harness, ['workspace', 'adopt', '--linear-workspace', 'events']);
      assert.equal(asked.code, 0, asked.err);
      assert.equal(asked.json<{ linear: { tenant: string } }>().linear.tenant, 'events');
      assert.equal(
        (await asPerson(harness, ['linear', 'list'])).json<{ connections: unknown[] }>().connections.length,
        1,
      );
    }),
);

test(
  'provider key remove linear says how many connections keep a key, and the CLI says what that means',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    onLinearOwner(async (harness, fake) => {
      await slotKey(harness);
      await setUp(harness, [LINEAR]);
      assert.equal((await asPerson(harness, ['workspace', 'adopt'])).code, 0);
      const removed = await asPerson(harness, ['provider', 'key', 'remove', 'linear']);
      assert.equal(removed.code, 0, removed.err);
      assert.deepEqual(removed.json(), { provider: 'linear', hasKey: false, judges: 0, connectionsWithKey: 1 });

      // And it is true: the connection's copy goes on working.
      const issues = fake.issues.length;
      harness.mailbox.send('after provider key remove linear');
      assert.ok((await settle(harness)).some(({ state }) => state === 'delivered'));
      assert.equal(fake.issues.length, issues + 1);

      // A person reading it, with no --json, is told so.
      const plain = await runPlain(harness, ['provider', 'key', 'set', 'linear'], `${FAKE_LINEAR_KEY}\n`);
      assert.equal(plain.code, 0, plain.err);
      const again = await runPlain(harness, ['provider', 'key', 'remove', 'linear']);
      assert.equal(again.code, 0, again.err);
      assert.match(again.err, /1 Linear connection keeps a key of its own, so what uses it goes on adding issues/u);

      assert.equal((await asPerson(harness, ['linear', 'remove', await onlyConnection(harness)])).code, 0);
      const none = await asPerson(harness, ['provider', 'key', 'remove', 'linear']);
      assert.deepEqual(none.json(), { provider: 'linear', hasKey: false, judges: 0, connectionsWithKey: 0 });
      assert.doesNotMatch((await runPlain(harness, ['provider', 'key', 'remove', 'linear'])).err, /keeps a key/u);
    }),
);

test('another provider’s result is as it was', { skip: WINDOWS_SKIP }, () =>
  onLinearOwner(async (harness) => {
    const removed = await asPerson(harness, ['provider', 'key', 'remove', 'openrouter']);
    assert.equal(removed.code, 0, removed.err);
    assert.deepEqual(removed.json(), { provider: 'openrouter', hasKey: false, judges: 0 });
  }),
);

/** A real connection store, secret store and dispatcher, on this test's own database, with the real wall at its fence. */
async function wallRig(
  work: (rig: {
    readonly connections: LinearConnections;
    readonly control: B3SecretControl;
    readonly database: Awaited<ReturnType<typeof openEventDatabase>>['database'];
    readonly fake: FakeLinear;
    readonly problems: () => Promise<readonly string[]>;
    readonly dispatch: (id: string) => Promise<{ state: string }>;
    readonly slot: () => unknown;
  }) => Promise<void>,
): Promise<void> {
  const NORTHWIND = 'ibx_NORTHNORTHNORTHN';
  const ACME = 'ibx_ACMEACMEACMEACME';
  const DAY = 86_400_000;
  const clock = 10 * DAY;
  const config = {
    ...emptyConfig(2),
    inboxes: {
      'northwind/gmail': { id: NORTHWIND, provider: 'gmail' },
      'acme/gmail': { id: ACME, provider: 'gmail' },
    },
    tenants: { acme: { label: 'Acme', createdAt: 'x' }, northwind: { label: 'Northwind', createdAt: 'x' } },
  } as unknown as Config;
  const TARGET = {
    targetId: 'stored-issues',
    version: 1,
    kind: 'linear',
    team: { id: FAKE_TEAM.id, key: FAKE_TEAM.key },
    title: { text: 'Invoice: {{subject}}' },
    description: { text: '{{subject}}' },
    labels: [FAKE_LABELS[0]],
    assignee: 'me',
  };
  const RULE = {
    ruleId: 'north-flow',
    version: 1,
    source: {
      channel: 'gmail',
      accountIds: [NORTHWIND],
      options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
    },
    event: { type: 'gmail.message.received', version: 1 },
    condition: { path: '/subject', op: 'exists' },
    mapping: { subject: { $path: '/subject' } },
    targets: [TARGET],
    subscribers: [],
    judges: [],
    deliveryRateCap: 60,
    retention: {
      ingestMs: 7 * DAY,
      holdMs: 7 * DAY,
      deliveryMs: 7 * DAY,
      dryrunMs: DAY,
      sseReplayMs: 7 * DAY,
      deadLetterMs: 7 * DAY,
      decisionMetadataMs: 90 * DAY,
    },
  };
  const stateDir = await shortTempDir('events-linear-disconnect-');
  const store = await openEventDatabase({ stateDir });
  await selectEventSecretStore(store.database, 'file');
  const secrets = await openEventSecretStore({
    database: store.database,
    paths: store.paths,
    configDir: '/example/config',
    stores: { file: new MemorySecretStore('file') as SecretStore as never },
  });
  const quiescer = testWriterQuiescer();
  const cipher = new EventRecordCipher(store.database, secrets, quiescer);
  const fake = await startFakeLinear();
  const client = new LinearClient(fake.clientOptions());
  const connections = new LinearConnections({
    database: store.database,
    secrets,
    cipher,
    client,
    quiescer,
    config: { load: async () => config },
  });
  const control = new B3SecretControl({ database: store.database, paths: store.paths, secrets, cipher, quiescer });
  const database = store.database;
  database.exec('UPDATE event_settings SET enabled = 1, switch_generation = 7');
  const ruleText = canonicalJson(RULE as never);
  database
    .prepare(
      `INSERT INTO rule_versions (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
       VALUES ('north-flow@1', 'north-flow', 1, ?, ?, 'active', 'approval', 'activation', 1)`,
    )
    .run(ruleText, sha256Hex(ruleText));
  database
    .prepare("INSERT INTO active_versions (kind, object_id, version, activated_at) VALUES ('rule', 'north-flow', 1, 1)")
    .run();
  const targetText = canonicalJson(TARGET as never);
  database
    .prepare('INSERT INTO target_versions (id, target_id, version, document, digest) VALUES (?, ?, 1, ?, ?)')
    .run('stored-issues@1', 'stored-issues', targetText, sha256Hex(targetText));
  // The target is placed in northwind, the workflow's own workspace. The only Linear connection will be acme's.
  placeItem(database, 'target', 'stored-issues', 'northwind', 1);
  const rule = canonicalFullRuleDocument(RULE);
  const context = () => wallContext(database, config);
  try {
    await work({
      connections,
      control,
      database,
      fake,
      problems: async () => (await wallProblems(rule, context())).map(({ why }) => why),
      dispatch: async (id) => {
        database
          .prepare(
            `INSERT INTO ingest (event_id, installation_id, type, version, account_id, dedupe_key, occurred_at, observed_at, staged_at)
             VALUES (?, ?, 'gmail.message.received', 1, ?, ?, ?, ?, ?)`,
          )
          .run(`event-${id}`, store.installationId, NORTHWIND, id, clock, clock, clock);
        database
          .prepare(
            `INSERT INTO decisions (id, event_id, account_id, rule_id, rule_version, outcome, metadata_expires_at, metadata_state)
             VALUES (?, ?, ?, 'north-flow', 1, 'matched', ?, 'retained')`,
          )
          .run(`decision-${id}`, `event-${id}`, NORTHWIND, clock + 90 * DAY);
        const record = await cipher.encrypt(
          deliveryLocationOf(id) as never,
          Buffer.from(
            JSON.stringify({ kind: 'linear-issue', title: 'Client mail from northwind', description: 'words' }),
          ),
        );
        database
          .prepare(
            `INSERT INTO deliveries (id, decision_id, account_id, rule_id, rule_version, target_key, target_id, target_version,
                                     target_kind, encrypted_record, expires_at, state, switch_generation)
             VALUES (?, ?, ?, 'north-flow', 1, 'linear:stored-issues:1', 'stored-issues', 1, 'linear', ?, ?, 'queued', 7)`,
          )
          .run(id, `decision-${id}`, NORTHWIND, record, clock + 7 * DAY);
        return new LinearDispatcher({
          store,
          cipher,
          approvals: { get: async () => null },
          config: { load: async () => config },
          secrets,
          client,
          now: () => clock,
          // The real wall, as `assertDisclosable` calls it. Only the approval lineage is a stand-in.
          fence: async () => {
            await assertWall(rule, context());
            return { switchGeneration: 7 };
          },
        } as never).dispatch(id);
      },
      slot: () =>
        database
          .prepare(
            `SELECT generation FROM event_secret_generations
              WHERE owner_kind = 'provider' AND owner_id = ? AND lifecycle = 'current'`,
          )
          .get(providerSecretOwner('linear').id),
    });
  } finally {
    await fake.close();
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

test('a stopped workflow in another workspace stays stopped after the disconnect', { skip: WINDOWS_SKIP }, () =>
  wallRig(async ({ connections, control, fake, problems, dispatch, slot }) => {
    await control.providerKeySet({ provider: 'linear', hidden: HumanSecret.fromTrustedInput(FAKE_LINEAR_KEY) });
    const acme = await connections.add({
      tenant: 'acme',
      name: 'example',
      key: FAKE_LINEAR_KEY,
      teamIds: [FAKE_TEAM.id],
      person: true,
    });
    fake.requests.length = 0;
    assert.deepEqual(await problems(), ['no-connection'], 'acme’s connection is not northwind’s');
    assert.equal((await dispatch('before')).state, 'terminal');
    assert.equal(fake.issues.length, 0);

    await connections.remove(acme.id);
    assert.equal(slot(), undefined, 'the old slot’s key went with the last connection');
    assert.deepEqual(await problems(), ['no-connection'], 'and the wall is as it was');
    assert.equal((await dispatch('after')).state, 'terminal');
    assert.equal(fake.issues.length, 0, 'Linear got nothing from northwind');
    assert.equal(fake.requests.length, 0);
  }),
);

test(
  'moved over is for good, and a connection that could not be sealed does not move this Mac over',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    wallRig(async ({ connections, database }) => {
      assert.equal(hasLinearConnections(database), false);
      const added = await connections.add({
        tenant: 'acme',
        name: 'example',
        key: FAKE_LINEAR_KEY,
        teamIds: [FAKE_TEAM.id],
        person: true,
      });
      assert.equal(hasLinearConnections(database), true);
      await connections.remove(added.id);
      assert.equal(hasLinearConnections(database), true, 'with none left, it has still moved over');
      assert.ok(
        database.prepare("SELECT 1 AS present FROM meta WHERE key = 'linear_moved_over'").get() !== undefined,
        'and a row says so',
      );
      // A row from before that marker counts too, and its removal writes what was missing.
      database.prepare("DELETE FROM meta WHERE key = 'linear_moved_over'").run();
      assert.equal(hasLinearConnections(database), false);
      const legacy = await connections.add({
        tenant: 'acme',
        name: 'example-2',
        key: FAKE_LINEAR_KEY,
        teamIds: [FAKE_TEAM.id],
        person: true,
      });
      database.prepare("DELETE FROM meta WHERE key = 'linear_moved_over'").run();
      assert.equal(hasLinearConnections(database), true, 'a row in the table is enough');
      await connections.remove(legacy.id);
      assert.equal(hasLinearConnections(database), true);
    }),
);

test('a connection whose key cannot be sealed leaves this Mac as it was', { skip: WINDOWS_SKIP }, async () => {
  const stateDir = await shortTempDir('events-linear-seal-');
  const store = await openEventDatabase({ stateDir });
  const fake = await startFakeLinear();
  try {
    const connections = new LinearConnections({
      database: store.database,
      secrets: {
        storeGeneration: async () => {
          throw new Error('the store refused');
        },
      } as never,
      cipher: {} as never,
      client: new LinearClient(fake.clientOptions()),
      quiescer: testWriterQuiescer(),
      config: {
        load: async () =>
          ({ ...emptyConfig(2), tenants: { acme: { label: 'Acme', createdAt: 'x' } } }) as unknown as Config,
      },
    });
    await assert.rejects(
      connections.add({ tenant: 'acme', name: 'example', key: FAKE_LINEAR_KEY, teamIds: [FAKE_TEAM.id], person: true }),
      /the store refused/u,
    );
    assert.equal(hasLinearConnections(store.database), false);
  } finally {
    await fake.close();
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});
