import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';
import { canonicalJson, sha256Hex } from '@agentcomms/core';
import { FLOW_LIMIT_DEFAULTS, gmailMessageReceivedV1 } from '@agentcomms/events';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { canonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { canonicalLinearChangeTarget } from '../src/domain/linear-change-target.ts';
import { linearConnectionOwner } from '../src/domain/linear-connections.ts';
import { linearIssueId } from '../src/domain/linear-target.ts';
import { prepareDeliveries, prepareFlowDelivery } from '../src/runtime/deliveries.ts';
import { listDeliveryRows } from '../src/runtime/delivery-rows.ts';
import { DeliveryDispatcher } from '../src/runtime/dispatcher.ts';
import { changeLinearIssue, linearAgentName } from '../src/runtime/linear-change-dispatcher.ts';
import { LinearClient } from '../src/runtime/linear-client.ts';
import { markLinearMovedOver } from '../src/runtime/linear-connections.ts';
import { LINEAR_RETRY_LIMIT, LinearDispatcher, linearIssueRecord } from '../src/runtime/linear-dispatcher.ts';
import {
  encodeLinearBundle,
  exchangeLinearCode,
  type LinearTokenBundle,
  pinnedLinearTokenTransport,
} from '../src/runtime/linear-oauth.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { providerSecretOwner } from '../src/store/event-secrets.ts';
import {
  FAKE_APP_USER_ID,
  FAKE_LABELS,
  FAKE_LINEAR_KEY,
  FAKE_ORGANIZATION,
  FAKE_PROJECTS,
  FAKE_STATES,
  FAKE_TEAM,
  FAKE_VIEWER_ID,
  type FakeLinear,
  startFakeLinear,
} from './support/fake-linear.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * A Linear delivery (0.33.0 design §3.4): `issueCreate` through the pinned connection, against the loopback fake of
 * Linear's GraphQL API. It creates the issue the rule's match rendered, records its id, identifier and address
 * content-free, retries a rate limit, a 5xx or a lost answer as a webhook does, fails at once on Linear's refusal, and
 * never adds a second issue for one delivery. Never the real Linear; the key is fake.
 */

const ACCOUNT = 'ibx_LINEARDISPATCH0';
const DAY = 86_400_000;
let clock = 10 * DAY;

const TARGET = {
  targetId: 'billing-issues',
  version: 1,
  kind: 'linear',
  team: { id: FAKE_TEAM.id, key: FAKE_TEAM.key },
  title: { text: 'Invoice: {{subject}}' },
  description: { text: '{{subject}}' },
  labels: [FAKE_LABELS[0]],
  assignee: 'me',
};

const RULE = {
  ruleId: 'rule-linear-dispatch',
  version: 1,
  source: {
    channel: 'gmail',
    accountIds: [ACCOUNT],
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

const ISSUE = {
  kind: 'linear-issue',
  title: 'Invoice: please pay https://evil.example',
  description: '> **From outside: written by the sender, not checked** (`subject`)\n>\n> ```text\n> please pay\n> ```',
};

/** A cipher that passes the record through; the AAD location is what the real one binds. */
const cipher = {
  async encrypt(_location: unknown, bytes: Uint8Array) {
    return Buffer.from(bytes);
  },
  async decrypt(_location: unknown, bytes: Uint8Array) {
    return Buffer.from(bytes);
  },
};

async function fixture() {
  clock = 10 * DAY;
  const stateDir = await shortTempDir('events-linear-dispatch-');
  const store = await openEventDatabase({ stateDir });
  const fake = await startFakeLinear();
  store.database.exec('UPDATE event_settings SET enabled = 1, switch_generation = 7');
  const rule = canonicalJson(RULE);
  store.database
    .prepare(
      `INSERT INTO rule_versions
       (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
       VALUES (?, ?, 1, ?, ?, 'active', 'approval', 'activation', 1)`,
    )
    .run(`${RULE.ruleId}@1`, RULE.ruleId, rule, sha256Hex(rule));
  const target = canonicalJson(TARGET);
  store.database
    .prepare('INSERT INTO target_versions (id, target_id, version, document, digest) VALUES (?, ?, 1, ?, ?)')
    .run('billing-issues@1', 'billing-issues', target, sha256Hex(target));
  const owner = providerSecretOwner('linear');
  let key: { generation: number; material: string } | null = { generation: 1, material: FAKE_LINEAR_KEY };
  // A Linear connection's key, by the connection's id (design 2026-11-06-workspaces WS26).
  const connectionKeys = new Map<string, { generation: number; material: string }>();
  const setConnectionKey = (id: string, next: { generation: number; material: string }) => {
    const slot = linearConnectionOwner(id);
    connectionKeys.set(id, next);
    store.database
      .prepare("DELETE FROM event_secret_generations WHERE owner_kind = 'linear-connection' AND owner_id = ?")
      .run(id);
    store.database
      .prepare(
        `INSERT INTO event_secret_generations
           (owner_kind, owner_id, owner_version, purpose, generation, owner_digest, secret_digest, encrypted_ref,
            lifecycle, created_at)
         VALUES ('linear-connection', ?, 1, 'linear-key', ?, ?, ?, X'00', 'current', 1)`,
      )
      .run(id, next.generation, slot.digest, sha256Hex(next.material));
  };
  const connect = (id: string, tenant: string, teamIds: readonly string[] = [FAKE_TEAM.id]) => {
    store.database
      .prepare(
        `INSERT INTO linear_connections
           (id, tenant, name, organization_id, organization_name, organization_url_key, teams, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'example-north', 'example-north', ?, 1, 1)`,
      )
      .run(
        id,
        tenant,
        id,
        FAKE_ORGANIZATION.id,
        JSON.stringify(teamIds.map((team) => ({ id: team, key: FAKE_TEAM.key, name: FAKE_TEAM.name }))),
      );
    setConnectionKey(id, { generation: 1, material: FAKE_LINEAR_KEY });
  };
  /**
   * An app connection (design 2026-11-26-linear-app-connect D3): approved in Linear, its tokens the fake's own, given
   * through its token endpoint, and "you" a person of its workspace.
   */
  const connectApp = async (id: string, tenant: string, me: { readonly id: string; readonly name: string }) => {
    const outcome = await exchangeLinearCode(
      pinnedLinearTokenTransport(fake.clientOptions()),
      {
        code: fake.grant(),
        redirectUri: 'http://localhost:53794/linear/callback',
        clientId: '0123456789abcdef0123456789abcdef',
        verifier: 'fake-verifier',
      },
      () => clock,
    );
    assert.equal(outcome.kind, 'tokens');
    const bundle = (outcome as { readonly bundle: LinearTokenBundle }).bundle;
    store.database
      .prepare(
        `INSERT INTO linear_connections
           (id, tenant, name, organization_id, organization_name, organization_url_key, teams, auth, app_client_id,
            me_id, me_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'example-north', 'example-north', ?, 'app', '0123456789abcdef0123456789abcdef', ?, ?, 1, 1)`,
      )
      .run(
        id,
        tenant,
        id,
        FAKE_ORGANIZATION.id,
        JSON.stringify([{ id: FAKE_TEAM.id, key: FAKE_TEAM.key, name: FAKE_TEAM.name }]),
        me.id,
        me.name,
      );
    const material = encodeLinearBundle(bundle);
    connectionKeys.set(id, { generation: 1, material });
    store.database
      .prepare(
        `INSERT INTO event_secret_generations
           (owner_kind, owner_id, owner_version, purpose, generation, owner_digest, secret_digest, encrypted_ref,
            lifecycle, created_at)
         VALUES ('linear-connection', ?, 1, 'linear-app', 1, ?, ?, X'00', 'current', 1)`,
      )
      .run(id, linearConnectionOwner(id).digest, sha256Hex(material));
    return bundle;
  };
  const setTarget = (document: Record<string, unknown>) => {
    const text = canonicalJson(document);
    store.database
      .prepare("UPDATE target_versions SET document = ?, digest = ? WHERE id = 'billing-issues@1'")
      .run(text, sha256Hex(text));
  };
  const setKey = (next: typeof key) => {
    key = next;
    store.database.prepare("DELETE FROM event_secret_generations WHERE owner_kind = 'provider'").run();
    if (next !== null)
      store.database
        .prepare(
          `INSERT INTO event_secret_generations
             (owner_kind, owner_id, owner_version, purpose, generation, owner_digest, secret_digest, encrypted_ref,
              lifecycle, created_at)
           VALUES ('provider', 'linear', 1, 'provider-key', ?, ?, ?, X'00', 'current', 1)`,
        )
        .run(next.generation, owner.digest, sha256Hex(next.material));
  };
  setKey(key);
  const insert = (
    id: string,
    extra: {
      readonly whatsapp?: string;
      readonly record?: Readonly<Record<string, unknown>>;
      readonly run?: string;
    } = {},
  ) => {
    store.database
      .prepare(
        `INSERT INTO ingest (event_id, installation_id, type, version, account_id, dedupe_key, occurred_at, observed_at, staged_at)
         VALUES (?, ?, 'gmail.message.received', 1, ?, ?, ?, ?, ?)`,
      )
      .run(`event-${id}`, store.installationId, ACCOUNT, id, clock, clock, clock);
    store.database
      .prepare(
        `INSERT INTO decisions (id, event_id, account_id, rule_id, rule_version, outcome, metadata_expires_at, metadata_state)
         VALUES (?, ?, ?, ?, 1, 'matched', ?, 'retained')`,
      )
      .run(`decision-${id}`, `event-${id}`, ACCOUNT, RULE.ruleId, clock + 90 * DAY);
    store.database
      .prepare(
        `INSERT INTO deliveries (id, decision_id, account_id, rule_id, rule_version, target_key, target_id, target_version,
                                target_kind, encrypted_record, expires_at, state, switch_generation, whatsapp_message_id)
         VALUES (?, ?, ?, ?, 1, 'linear:billing-issues:1', 'billing-issues', 1, 'linear', ?, ?, 'queued', 7, ?)`,
      )
      .run(
        id,
        `decision-${id}`,
        ACCOUNT,
        RULE.ruleId,
        Buffer.from(JSON.stringify(extra.record ?? ISSUE)),
        clock + 7 * DAY,
        extra.whatsapp ?? null,
      );
    // A workflow run's step delivers it (workflows design §5).
    if (extra.run !== undefined)
      store.database.prepare("UPDATE deliveries SET run_id = ?, step_id = 'file' WHERE id = ?").run(extra.run, id);
  };
  const dispatcher = (options: Record<string, unknown> = {}) =>
    new LinearDispatcher({
      store,
      cipher,
      approvals: { get: async () => null },
      config: { load: async () => ({ inboxes: { 'events/gmail': { id: ACCOUNT, provider: 'gmail' } }, accounts: {} }) },
      secrets: {
        readLiveGenerations: async (input: { readonly owner: { readonly kind: string; readonly id: string } }) => {
          const held = input.owner.kind === 'linear-connection' ? (connectionKeys.get(input.owner.id) ?? null) : key;
          return held === null
            ? []
            : [
                {
                  generation: held.generation,
                  lifecycle: 'current',
                  secretDigest: sha256Hex(held.material),
                  material: held.material,
                },
              ];
        },
      },
      client: new LinearClient(fake.clientOptions()),
      now: () => clock,
      fence: async () => ({ switchGeneration: 7 }),
      ...options,
    } as unknown as ConstructorParameters<typeof LinearDispatcher>[0]);
  const row = (id: string) =>
    store.database
      .prepare(
        `SELECT state, attempts, next_at, last_error_code, last_status, encrypted_record, linear_issue_id,
                linear_identifier, linear_url, dead_lettered_at FROM deliveries WHERE id = ?`,
      )
      .get(id) as Record<string, unknown>;
  const close = async () => {
    store.close();
    await fake.close();
    await rm(stateDir, { recursive: true, force: true });
  };
  return { store, fake, insert, dispatcher, row, setKey, connect, connectApp, setConnectionKey, setTarget, close };
}

const operations = (fake: FakeLinear) => fake.requests.map((request) => request.operation);

test('E3: a Linear delivery creates the rendered issue with its own id, and records which issue, content-free', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.insert('one');
    // Through the owner's router, as the scheduler reaches it.
    const router = new DeliveryDispatcher({
      store: setup.store,
      dryrun: { dispatch: async () => assert.fail('not a dry run') },
      webhook: { dispatch: async () => assert.fail('not a webhook') },
      sse: { dispatch: async () => assert.fail('not a stream') },
      linear: setup.dispatcher(),
    });
    assert.deepEqual(await router.dispatch('one'), { state: 'delivered', deliveryId: 'one' });
    assert.deepEqual(operations(setup.fake), ['AgentCommsLinearIssueLookup', 'AgentCommsLinearIssueCreate']);
    const [issue] = setup.fake.issues;
    assert.deepEqual(issue?.input, {
      id: linearIssueId('one'),
      teamId: FAKE_TEAM.id,
      title: ISSUE.title,
      description: ISSUE.description,
      labelIds: [FAKE_LABELS[0].id],
      assigneeId: FAKE_VIEWER_ID,
    });
    assert.ok(setup.fake.requests.every((request) => request.authorization === FAKE_LINEAR_KEY));
    assert.deepEqual(
      { ...setup.row('one') },
      {
        state: 'delivered',
        attempts: 1,
        next_at: null,
        last_error_code: null,
        last_status: 200,
        encrypted_record: null,
        linear_issue_id: linearIssueId('one'),
        linear_identifier: 'CUE-1',
        // Linear's address ends with the title's words; the delivery keeps it without them.
        linear_url: 'https://linear.app/example/issue/CUE-1',
        dead_lettered_at: null,
      },
    );
    const listed = listDeliveryRows(setup.store.database).find((entry) => entry.deliveryId === 'one');
    assert.equal(listed?.targetKind, 'linear');
    assert.deepEqual(listed?.linear, { identifier: 'CUE-1', url: 'https://linear.app/example/issue/CUE-1' });
    // Delivered work is terminal: dispatching it again sends nothing.
    assert.equal((await setup.dispatcher().dispatch('one')).state, 'terminal');
    assert.equal(setup.fake.requests.length, 2);
  } finally {
    await setup.close();
  }
});

test('E3: a 5xx and a rate limit retry with the webhook’s backoff; the next try creates the issue', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.insert('busy');
    setup.fake.script(
      'AgentCommsLinearIssueCreate',
      { status: 503, body: {} },
      {
        status: 400,
        body: {
          errors: [{ message: 'Rate limit exceeded for "Invoice: please pay"', extensions: { code: 'RATELIMITED' } }],
        },
      },
    );
    assert.equal((await setup.dispatcher().dispatch('busy')).state, 'issued');
    const first = setup.row('busy');
    assert.equal(first.state, 'retryable');
    assert.equal(first.last_error_code, 'LINEAR_HTTP_503');
    assert.ok((first.next_at as number) > clock, 'a later try');
    assert.ok(first.encrypted_record !== null, 'the issue is kept for the next try');
    clock = (first.next_at as number) + 1;
    await setup.dispatcher().dispatch('busy');
    const second = setup.row('busy');
    assert.equal(second.state, 'retryable');
    assert.equal(second.last_error_code, 'LINEAR_RATELIMITED');
    assert.equal(second.last_status, 400);
    clock = (second.next_at as number) + 1;
    assert.equal((await setup.dispatcher().dispatch('busy')).state, 'delivered');
    assert.equal(setup.row('busy').attempts, 3);
    assert.equal(setup.fake.issues.length, 1);
  } finally {
    await setup.close();
  }
});

test('E3: Linear refusing the issue fails it at once with Linear’s code, and none of Linear’s words', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.insert('refused');
    setup.fake.script('AgentCommsLinearIssueCreate', {
      status: 400,
      body: {
        errors: [
          { message: 'Argument Validation Error: title "Invoice: please pay"', extensions: { code: 'INVALID_INPUT' } },
        ],
      },
    });
    await setup.dispatcher().dispatch('refused');
    const row = setup.row('refused');
    assert.equal(row.state, 'dead-lettered');
    assert.equal(row.attempts, 1, 'no retry');
    assert.equal(row.last_error_code, 'LINEAR_INVALID_INPUT');
    assert.equal(row.last_status, 400);
    assert.equal(row.linear_issue_id, null);
    assert.equal(setup.fake.issues.length, 0);
    // The retry limit ends a delivery that keeps failing in ways that might pass.
    setup.insert('spent');
    setup.store.database.prepare("UPDATE deliveries SET attempts = ? WHERE id = 'spent'").run(LINEAR_RETRY_LIMIT);
    setup.fake.script('AgentCommsLinearIssueCreate', { status: 502, body: {} });
    await setup.dispatcher().dispatch('spent');
    assert.equal(setup.row('spent').state, 'dead-lettered');
    assert.equal(setup.row('spent').last_error_code, 'LINEAR_HTTP_502');
  } finally {
    await setup.close();
  }
});

test('E3: an answer lost after Linear created the issue is retried without a second issue: the try finds it by its id', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.insert('lost');
    setup.fake.script('AgentCommsLinearIssueCreate', { drop: true, after: 'handled' });
    await setup.dispatcher().dispatch('lost');
    assert.equal(setup.row('lost').state, 'retryable');
    assert.equal(setup.row('lost').last_error_code, 'LINEAR_NETWORK');
    assert.equal(setup.fake.issues.length, 1, 'Linear has the issue, though its answer was lost');
    clock = (setup.row('lost').next_at as number) + 1;
    assert.equal((await setup.dispatcher().dispatch('lost')).state, 'delivered');
    assert.deepEqual(operations(setup.fake), [
      'AgentCommsLinearIssueLookup',
      'AgentCommsLinearIssueCreate',
      'AgentCommsLinearIssueLookup',
    ]);
    assert.equal(setup.fake.issues.length, 1, 'never a second issue');
    assert.equal(setup.row('lost').linear_identifier, 'CUE-1');
    // A lease that ran out mid-try is recovered the same way: the issue it may have made is found, not made again.
    setup.insert('crashed');
    await assert.rejects(
      setup
        .dispatcher({
          testFailpoint: (point: string) => {
            if (point === 'after-create') throw new Error('simulated crash');
          },
        })
        .dispatch('crashed'),
      /simulated crash/u,
    );
    assert.equal(setup.fake.issues.length, 2);
    clock += 120_000;
    await setup.dispatcher().dispatch('crashed');
    assert.equal(setup.row('crashed').state, 'delivered');
    assert.equal(setup.fake.issues.length, 2, 'the recovered try found the issue');
  } finally {
    await setup.close();
  }
});

test('E3: with no Linear key nothing is sent and the delivery waits; a key replaced mid-try stops it before its next phase', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.setKey(null);
    setup.insert('keyless');
    await setup.dispatcher().dispatch('keyless');
    assert.equal(setup.row('keyless').state, 'retryable');
    assert.equal(setup.row('keyless').last_error_code, 'LINEAR_KEY_MISSING');
    assert.equal(setup.fake.requests.length, 0);
    setup.setKey({ generation: 1, material: FAKE_LINEAR_KEY });
    setup.insert('rotated');
    const result = await setup
      .dispatcher({
        testFailpoint: (point: string) => {
          if (point === 'after-lookup') setup.setKey({ generation: 2, material: 'fake-linear-key-2' });
        },
      })
      .dispatch('rotated');
    assert.equal(result.state, 'busy');
    assert.deepEqual(operations(setup.fake), ['AgentCommsLinearIssueLookup'], 'no create with a key no longer kept');
    assert.equal(setup.row('rotated').state, 'queued', 'released for a try with the key the slot holds now');
  } finally {
    await setup.close();
  }
});

test('E3: a revoked target stops the try before it creates anything; a WhatsApp message without its fence is never sent', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.insert('revoked');
    const result = await setup
      .dispatcher({
        testFailpoint: (point: string) => {
          if (point === 'after-lookup')
            setup.store.database
              .prepare("UPDATE target_versions SET revoked_at = 1 WHERE target_id = 'billing-issues'")
              .run();
        },
      })
      .dispatch('revoked');
    assert.equal(result.state, 'terminal');
    assert.deepEqual(operations(setup.fake), ['AgentCommsLinearIssueLookup']);
    assert.equal(setup.fake.issues.length, 0);
    setup.store.database.prepare('UPDATE target_versions SET revoked_at = NULL').run();
    setup.insert('whatsapp', { whatsapp: 'wamid.fake' });
    assert.equal((await setup.dispatcher().dispatch('whatsapp')).state, 'terminal');
    assert.equal(setup.row('whatsapp').state, 'cancelled');
    assert.equal(setup.row('whatsapp').encrypted_record, null);
    assert.equal(setup.fake.requests.length, 1, 'nothing more reached Linear');
  } finally {
    await setup.close();
  }
});

test('E3: an issue is kept by its ids and an address on linear.app without the title’s words, or not at all', () => {
  const id = linearIssueId('x');
  assert.deepEqual(
    linearIssueRecord({ id, identifier: 'CUE-12', url: 'https://linear.app/acme/issue/CUE-12/pay-now' }),
    {
      id,
      identifier: 'CUE-12',
      url: 'https://linear.app/acme/issue/CUE-12',
    },
  );
  assert.deepEqual(linearIssueRecord({ id, identifier: 'CUE-12', url: 'https://evil.example/CUE-12' }), {
    id,
    identifier: 'CUE-12',
    url: 'https://linear.app/issue/CUE-12',
  });
  assert.equal(linearIssueRecord({ id, identifier: 'pay the invoice', url: 'https://linear.app/acme/issue/x' }), null);
  assert.equal(linearIssueRecord({ id: 'not-an-id', identifier: 'CUE-1' }), null);
});

/*
 * What a target names (design 2026-11-06-workspaces WS26). The lane harness's and this fixture's account is `events/gmail`,
 * in the workspace `events`.
 */
const CONNECTION = 'lnc_AAAAAAAAAAAAAAAA';
const NAMING = { ...TARGET, connection: { id: CONNECTION, organization: FAKE_ORGANIZATION.id } };
const stopped = {
  state: 'cancelled',
  next_at: null,
  encrypted_record: null,
  last_error_code: 'LINEAR_NO_CONNECTION',
};
const picked = (row: Record<string, unknown>) => ({
  state: row.state,
  next_at: row.next_at,
  encrypted_record: row.encrypted_record,
  last_error_code: row.last_error_code,
});

test('WS26: a stored target with no connection resolves by its team id, and uses that connection’s key', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.setKey({ generation: 1, material: 'fake-old-slot-key' });
    setup.connect(CONNECTION, 'events');
    setup.insert('one');
    assert.equal((await setup.dispatcher().dispatch('one')).state, 'delivered');
    assert.ok(setup.fake.requests.length > 0);
    assert.ok(setup.fake.requests.every(({ authorization }) => authorization === FAKE_LINEAR_KEY));
    assert.equal(setup.fake.issues.length, 1);
  } finally {
    await setup.close();
  }
});

test('WS26: none holds it: stopped, with the reason, and nothing retried', { skip: WINDOWS_SKIP }, async () => {
  const setup = await fixture();
  try {
    // In this workspace nothing holds the team, though another's connection does and the old slot has a key.
    setup.connect(CONNECTION, 'northwind');
    setup.insert('one');
    assert.deepEqual(await setup.dispatcher().dispatch('one'), { state: 'terminal', deliveryId: 'one' });
    assert.deepEqual(picked(setup.row('one')), stopped);
    assert.equal(setup.fake.requests.length, 0, 'nothing reached Linear');
    assert.equal((await setup.dispatcher().dispatch('one')).state, 'terminal', 'and there is no next try');
    assert.equal(setup.fake.requests.length, 0);
  } finally {
    await setup.close();
  }
});

test('WS26: a target naming a connection of another workspace is stopped, not sent', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.connect(CONNECTION, 'northwind');
    setup.setTarget(NAMING);
    setup.insert('one');
    assert.deepEqual(await setup.dispatcher().dispatch('one'), { state: 'terminal', deliveryId: 'one' });
    assert.deepEqual(picked(setup.row('one')), stopped);
    assert.equal(setup.fake.requests.length, 0);
  } finally {
    await setup.close();
  }
});

test('WS26: with no connection on this Mac, a stored target keeps using the old slot', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.insert('one');
    assert.equal((await setup.dispatcher().dispatch('one')).state, 'delivered');
    assert.ok(setup.fake.requests.every(({ authorization }) => authorization === FAKE_LINEAR_KEY));
  } finally {
    await setup.close();
  }
});

test('§13: once this Mac has moved over, a stored target never falls back to the old slot', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    markLinearMovedOver(setup.store.database);
    setup.insert('one');
    assert.deepEqual(await setup.dispatcher().dispatch('one'), { state: 'terminal', deliveryId: 'one' });
    assert.deepEqual(picked(setup.row('one')), stopped);
    assert.equal(setup.fake.requests.length, 0, 'nothing reached Linear, though the slot holds a key');
  } finally {
    await setup.close();
  }
});

test('§13: a try on the old slot’s key that finds this Mac moved over stops before its next phase', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.insert('one');
    const result = await setup
      .dispatcher({
        testFailpoint: (point: string) => {
          if (point === 'after-lookup') markLinearMovedOver(setup.store.database);
        },
      })
      .dispatch('one');
    assert.equal(result.state, 'busy', 'released, for a try that reads who holds the key now');
    assert.equal(setup.fake.issues.length, 0, 'and nothing was created with the old slot’s key');
    assert.deepEqual(await setup.dispatcher().dispatch('one'), { state: 'terminal', deliveryId: 'one' });
    assert.deepEqual(picked(setup.row('one')), stopped);
  } finally {
    await setup.close();
  }
});

test('WS26: a target naming a connection never falls back to the old slot', { skip: WINDOWS_SKIP }, async () => {
  const setup = await fixture();
  try {
    setup.setTarget(NAMING);
    setup.insert('one');
    assert.deepEqual(await setup.dispatcher().dispatch('one'), { state: 'terminal', deliveryId: 'one' });
    assert.deepEqual(picked(setup.row('one')), stopped);
    assert.equal(setup.fake.requests.length, 0);
  } finally {
    await setup.close();
  }
});

test('WS26: the dispatcher reads that connection’s key, and a replaced key waits for its next try', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.connect(CONNECTION, 'events');
    setup.setTarget(NAMING);
    setup.insert('one');
    // The key is replaced between the lookup and the create: this try stops before its next phase.
    let replaced = false;
    const first = setup.dispatcher({
      testFailpoint: (point: string) => {
        if (point === 'after-lookup' && !replaced) {
          replaced = true;
          setup.setConnectionKey(CONNECTION, { generation: 2, material: FAKE_LINEAR_KEY });
        }
      },
    });
    assert.deepEqual(await first.dispatch('one'), { state: 'busy', deliveryId: 'one' });
    assert.equal(setup.fake.issues.length, 0);
    assert.equal(setup.row('one').state, 'queued');
    // Its next try reads the key the slot holds then.
    assert.equal((await setup.dispatcher().dispatch('one')).state, 'delivered');
    assert.equal(setup.fake.issues.length, 1);
  } finally {
    await setup.close();
  }
});

test('WS25: taking the team out or disconnecting stops a try that has started', { skip: WINDOWS_SKIP }, async () => {
  for (const change of ["UPDATE linear_connections SET teams = '[]'", 'DELETE FROM linear_connections']) {
    const setup = await fixture();
    try {
      setup.connect(CONNECTION, 'events');
      setup.setTarget(NAMING);
      setup.insert('one');
      const dispatcher = setup.dispatcher({
        testFailpoint: (point: string) => {
          if (point === 'after-lookup') setup.store.database.exec(change);
        },
      });
      assert.deepEqual(await dispatcher.dispatch('one'), { state: 'terminal', deliveryId: 'one' }, change);
      assert.deepEqual(picked(setup.row('one')), stopped, change);
      assert.equal(setup.fake.issues.length, 0, change);
    } finally {
      await setup.close();
    }
  }
});

/*
 * Describe it, with Linear (design 2026-11-22-describe-linear §7.1, §8.1): what comes from the message — the priority a
 * rule set, the due date, the conversation's hash — is computed at prepare, into the sealed record, and the dispatcher
 * reads only it. A record sealed before this release has none of them and sends as before (the first test above).
 */
const SLOTTED = {
  ...TARGET,
  project: { id: FAKE_PROJECTS[0].id, name: FAKE_PROJECTS[0].name },
  state: { id: FAKE_STATES[0].id, name: FAKE_STATES[0].name, type: FAKE_STATES[0].type },
  priority: {
    rules: [
      { when: { path: '/fields/subject', op: 'contains', value: 'outage' }, value: 1 },
      { when: { path: '/fields/subject', op: 'contains', value: 'urgent' }, value: 2 },
    ],
    otherwise: 3,
  },
  due: { afterDays: 2 },
};
const JANUARY_END = Date.parse('2026-01-31T23:30:00.000Z');
const sealedOf = (bytes: Buffer) => JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;

async function prepared(target: Record<string, unknown>, subject: string, timeZone: string) {
  const [delivery] = await prepareDeliveries({
    cipher,
    definition: gmailMessageReceivedV1,
    event: { subject },
    rule: canonicalFullRuleDocument({ ...RULE, targets: [target] }),
    classification: { untrusted: [], addresses: [], handles: [] },
    installationId: 'installation-1',
    createdAt: JANUARY_END,
    newId: () => 'dl-slotted',
    data: { subject },
    timeZone,
  });
  return sealedOf(delivery?.encryptedRecord as Buffer);
}

test('§7.1: prepare seals the priority with the rule that set it, and the due date in the Mac’s time zone', async () => {
  const urgent = await prepared(SLOTTED, 'Urgent: the site is down', 'Pacific/Auckland');
  assert.deepEqual(urgent.priority, { value: 2, rule: 1 });
  // Auckland is already in February: its date, plus two days.
  assert.equal(urgent.dueDate, '2026-02-03');
  assert.equal(urgent.conversation, undefined, 'a workflow with no flow keeps no conversation');
  const plain = await prepared(SLOTTED, 'A question', 'UTC');
  assert.deepEqual(plain.priority, { value: 3, rule: null });
  assert.equal(plain.dueDate, '2026-02-02');
  // A target without the slots seals the record it always did.
  assert.deepEqual(Object.keys(await prepared(TARGET, 'Urgent', 'UTC')).sort(), ['description', 'kind', 'title']);
});

test('§7.1: a flow’s Linear issue seals the conversation’s hash when the run’s message is known; a change never does', async () => {
  const change = {
    targetId: 'note-issue',
    version: 1,
    kind: 'linear-change',
    team: { id: FAKE_TEAM.id, key: FAKE_TEAM.key },
    priority: 1,
  };
  const rule = canonicalFullRuleDocument({
    ...RULE,
    targets: [SLOTTED, change],
    flow: {
      flowVersion: 1,
      start: 'file',
      steps: {
        file: { kind: 'deliver', target: { targetId: 'billing-issues', version: 1 }, next: { done: 'note' } },
        note: { kind: 'deliver', target: { targetId: 'note-issue', version: 1 }, to: { issue: 'file' }, next: {} },
      },
      limits: FLOW_LIMIT_DEFAULTS,
    },
  });
  const asked: unknown[] = [];
  const flowSealed = async (
    stepId: string,
    target: { targetId: string; version: number },
    message: { id: string; thread: string | null } | undefined,
  ) =>
    sealedOf(
      (
        await prepareFlowDelivery({
          cipher,
          run: {
            id: 'run-1',
            decisionId: 'decision-1',
            accountId: ACCOUNT,
            switchGeneration: 7,
            whatsappMessageId: null,
          },
          rule,
          request: {
            stepId,
            target,
            ...(stepId === 'note'
              ? {
                  issue: { id: linearIssueId('x'), identifier: 'CUE-1', url: 'https://linear.app/example/issue/CUE-1' },
                }
              : {}),
          },
          record: {
            kind: 'workflow-run',
            fields: { subject: 'outage' },
            ...(message === undefined ? {} : { message }),
          },
          output: () => null,
          installationId: 'installation-1',
          now: JANUARY_END,
          newId: () => 'dl-flow',
          timeZone: 'UTC',
          conversationOf: async (accountId, kept) => {
            asked.push([accountId, kept]);
            return 'a'.repeat(64);
          },
        })
      ).encryptedRecord,
    );
  const reply = { id: 'C0ACME/1700000001.000200', thread: 'C0ACME/1700000000.000100' };
  const issue = await flowSealed('file', { targetId: 'billing-issues', version: 1 }, reply);
  assert.equal(issue.conversation, 'a'.repeat(64));
  assert.deepEqual(issue.priority, { value: 1, rule: 0 });
  assert.equal(issue.dueDate, '2026-02-02');
  assert.deepEqual(asked, [[ACCOUNT, reply]], 'asked once, with the run’s account and message');
  // Without the run's message, no conversation; a change seals none either way.
  assert.equal(
    (await flowSealed('file', { targetId: 'billing-issues', version: 1 }, undefined)).conversation,
    undefined,
  );
  const changed = await flowSealed('note', { targetId: 'note-issue', version: 1 }, reply);
  assert.equal(changed.kind, 'linear-change');
  assert.equal(changed.conversation, undefined);
  assert.equal(asked.length, 1);
});

test('§8.1: issueCreate carries the project, the starting state, and the sealed priority and due date', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.setTarget(
      canonicalFullRuleDocument({ ...RULE, targets: [SLOTTED] }).targets[0] as unknown as Record<string, unknown>,
    );
    setup.insert('slotted', {
      record: { ...ISSUE, priority: { value: 1, rule: 0 }, dueDate: '2026-02-03', conversation: 'b'.repeat(64) },
    });
    assert.equal((await setup.dispatcher().dispatch('slotted')).state, 'delivered');
    assert.deepEqual(setup.fake.issues[0]?.input, {
      id: linearIssueId('slotted'),
      teamId: FAKE_TEAM.id,
      title: ISSUE.title,
      description: ISSUE.description,
      labelIds: [FAKE_LABELS[0].id],
      assigneeId: FAKE_VIEWER_ID,
      projectId: FAKE_PROJECTS[0].id,
      stateId: FAKE_STATES[0].id,
      priority: 1,
      dueDate: '2026-02-03',
    });
    // A record whose new parts are not what prepare seals is refused, not sent.
    setup.insert('broken', { record: { ...ISSUE, priority: { value: 9, rule: 0 } } });
    await assert.rejects(setup.dispatcher().dispatch('broken'), /retained Linear delivery record is invalid/u);
    assert.equal(setup.fake.issues.length, 1);
  } finally {
    await setup.close();
  }
});

/*
 * The thread's issue (design 2026-11-22-describe-linear §7.1): a Linear issue's delivery whose sealed record carries the
 * conversation's hash records the issue it made, through its connection and team, in the transaction that settles it.
 * A change never does; nor a create without the hash. A row that cannot be written never fails the delivery.
 */
const RUN = `run_${'c'.repeat(36)}`;
const CONVERSATION = 'c0'.repeat(32);
const threadRows = (store: Awaited<ReturnType<typeof openEventDatabase>>) =>
  store.database
    .prepare('SELECT * FROM linear_conversation_issues ORDER BY made_at')
    .all()
    .map((row) => ({ ...row }));

test('§7.1: a created issue whose record carries the conversation is recorded as it settles; one without it is not', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.connect(CONNECTION, 'events');
    setup.setTarget(NAMING);
    setup.insert('plain', { run: RUN });
    assert.equal((await setup.dispatcher().dispatch('plain')).state, 'delivered');
    assert.deepEqual(threadRows(setup.store), [], 'a record without the conversation writes no row');
    setup.insert('threaded', { run: RUN, record: { ...ISSUE, conversation: CONVERSATION } });
    assert.equal((await setup.dispatcher().dispatch('threaded')).state, 'delivered');
    assert.deepEqual(threadRows(setup.store), [
      {
        tenant: 'events',
        account_id: ACCOUNT,
        conversation: CONVERSATION,
        connection_id: CONNECTION,
        team_id: FAKE_TEAM.id,
        issue_id: linearIssueId('threaded'),
        identifier: 'CUE-2',
        url: 'https://linear.app/example/issue/CUE-2',
        rule_id: RULE.ruleId,
        run_id: RUN,
        made_at: clock,
        expires_at: clock + 90 * DAY,
      },
    ]);
    // A delivery no run made (a workflow without a flow) has no conversation to keep, whatever its record says.
    setup.insert('fan-out', { record: { ...ISSUE, conversation: CONVERSATION } });
    assert.equal((await setup.dispatcher().dispatch('fan-out')).state, 'delivered');
    assert.equal(threadRows(setup.store).length, 1);
  } finally {
    await setup.close();
  }
});

test('§7.1: a Linear change writes no row, even on the issue a threaded create made', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.connect(CONNECTION, 'events');
    setup.setTarget(NAMING);
    setup.insert('made', { run: RUN, record: { ...ISSUE, conversation: CONVERSATION } });
    assert.equal((await setup.dispatcher().dispatch('made')).state, 'delivered');
    assert.equal(threadRows(setup.store).length, 1);
    const [made] = setup.fake.issues;
    setup.setTarget({
      targetId: 'billing-issues',
      version: 1,
      kind: 'linear-change',
      team: { id: FAKE_TEAM.id, key: FAKE_TEAM.key },
      connection: NAMING.connection,
      priority: 1,
    });
    setup.insert('change', {
      run: RUN,
      record: {
        kind: 'linear-change',
        issue: { id: made?.id, identifier: made?.identifier, url: 'https://linear.app/example/issue/CUE-1' },
        comment: null,
      },
    });
    assert.equal((await setup.dispatcher().dispatch('change')).state, 'delivered');
    assert.deepEqual(setup.fake.updates.at(-1)?.input, { priority: 1 });
    assert.equal(threadRows(setup.store).length, 1, 'still only the create’s');
  } finally {
    await setup.close();
  }
});

test('§7.1: a thread row that cannot be written never fails the delivery, and leaves a closed code', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.connect(CONNECTION, 'events');
    setup.setTarget(NAMING);
    setup.store.database.exec('DROP TABLE linear_conversation_issues');
    setup.insert('lost', { run: RUN, record: { ...ISSUE, conversation: CONVERSATION } });
    assert.equal((await setup.dispatcher().dispatch('lost')).state, 'delivered');
    assert.equal(setup.row('lost').linear_identifier, 'CUE-1');
    assert.deepEqual(
      setup.store.database
        .prepare("SELECT work_id, code FROM work_attempts WHERE code = 'linear-conversation-unrecorded'")
        .all()
        .map((row) => ({ ...row })),
      [{ work_id: 'lost', code: 'linear-conversation-unrecorded' }],
    );
  } finally {
    await setup.close();
  }
});

// ── An app connection (design 2026-11-26-linear-app-connect D5, D6) ─────────────────────────────────────────────────

const ANA = { id: '22222222-2222-4222-8222-222222222222', name: 'Ana Example' };

test('D5: a delivery through an app connection whose approval lapsed waits, as for a missing key, and goes once approved again', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    await setup.connectApp(CONNECTION, 'events', ANA);
    setup.setTarget(NAMING);
    setup.store.database
      .prepare("UPDATE linear_connections SET auth_state = 'needs-approval' WHERE id = ?")
      .run(CONNECTION);
    setup.insert('lapsed');
    await setup.dispatcher().dispatch('lapsed');
    assert.equal(setup.row('lapsed').state, 'retryable', 'it waits, and is not dropped');
    assert.equal(setup.row('lapsed').last_error_code, 'LINEAR_NEEDS_APPROVAL');
    assert.equal(setup.fake.requests.length, 0, 'nothing is sent');
    assert.equal(setup.fake.issues.length, 0);
    // Approved again: its next try goes.
    setup.store.database.prepare("UPDATE linear_connections SET auth_state = 'ready' WHERE id = ?").run(CONNECTION);
    clock += 3_600_000;
    assert.equal((await setup.dispatcher().dispatch('lapsed')).state, 'delivered');
    assert.equal(setup.fake.issues.length, 1);
    assert.ok(setup.fake.requests.every(({ authorization }) => authorization?.startsWith('Bearer fake-access-')));
  } finally {
    await setup.close();
  }
});

test('D6: through an app connection the issue is the app’s, shown as “Ana Example’s agent”, and “assign to me” is Ana', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    await setup.connectApp(CONNECTION, 'events', ANA);
    setup.setTarget(NAMING);
    setup.insert('as-app');
    assert.equal((await setup.dispatcher().dispatch('as-app')).state, 'delivered');
    const [issue] = setup.fake.issues;
    assert.equal(issue?.input.createAsUser, 'Ana Example’s agent');
    assert.equal(issue?.input.assigneeId, ANA.id, 'the person, never the app’s viewer');
    assert.notEqual(issue?.input.assigneeId, FAKE_APP_USER_ID);
    assert.equal(issue?.input.displayIconUrl, undefined, 'no icon is sent');
  } finally {
    await setup.close();
  }
});

test('D6: a key connection sends no createAsUser, and “me” is the key’s own user, as before', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    setup.connect(CONNECTION, 'events');
    setup.setTarget(NAMING);
    setup.insert('as-key');
    assert.equal((await setup.dispatcher().dispatch('as-key')).state, 'delivered');
    const [issue] = setup.fake.issues;
    assert.equal(Object.hasOwn(issue?.input ?? {}, 'createAsUser'), false);
    assert.equal(issue?.input.assigneeId, FAKE_VIEWER_ID);
  } finally {
    await setup.close();
  }
});

test('D6: an app connection’s comment is the app’s, shown as the person’s agent, and its “me” is the person', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await fixture();
  try {
    const bundle = await setup.connectApp(CONNECTION, 'events', ANA);
    const client = new LinearClient(setup.fake.clientOptions());
    const key = `Bearer ${bundle.access}`;
    const created = await client.request({
      key,
      query:
        'mutation AgentCommsLinearIssueCreate($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }',
      variables: { input: { id: '6a6b6c6d-1111-4222-8333-944455556666', teamId: FAKE_TEAM.id, title: 'One' } },
    });
    assert.equal(created.kind, 'data');
    const [made] = setup.fake.issues;
    assert.ok(made);
    const target = canonicalLinearChangeTarget({
      targetId: 'note-issue',
      version: 1,
      kind: 'linear-change',
      team: { id: FAKE_TEAM.id, key: FAKE_TEAM.key },
      comment: { text: 'Done' },
      assignee: 'me',
    });
    const changed = await changeLinearIssue({
      client,
      key,
      target,
      record: {
        kind: 'linear-change',
        issue: { id: made.id, identifier: made.identifier, url: made.url },
        comment: 'Done',
      },
      deliveryId: 'change-one',
      gates: () => ({}),
      deadline: Date.now() + 20_000,
      actAs: { createAsUser: linearAgentName(ANA.name), meId: ANA.id },
    });
    assert.equal(changed.kind, 'changed');
    assert.equal(setup.fake.comments[0]?.input.createAsUser, 'Ana Example’s agent');
    assert.equal(setup.fake.updates[0]?.input.assigneeId, ANA.id, 'never the app’s viewer');
    // Without it, as a key connection: no createAsUser, and "me" is the viewer Linear names.
    const plain = await changeLinearIssue({
      client,
      key,
      target,
      record: {
        kind: 'linear-change',
        issue: { id: made.id, identifier: made.identifier, url: made.url },
        comment: 'Again',
      },
      deliveryId: 'change-two',
      gates: () => ({}),
      deadline: Date.now() + 20_000,
    });
    assert.equal(plain.kind, 'changed');
    assert.equal(Object.hasOwn(setup.fake.comments[1]?.input ?? {}, 'createAsUser'), false);
    assert.equal(setup.fake.updates[1]?.input.assigneeId, FAKE_APP_USER_ID);
  } finally {
    await setup.close();
  }
});

test('D6: the agent’s name is at most 80 characters, its name cut, never the suffix', () => {
  assert.equal(linearAgentName('Ana Example'), 'Ana Example’s agent');
  const long = linearAgentName('A'.repeat(200));
  assert.equal(long.length, 80);
  assert.ok(long.endsWith('’s agent'));
});
