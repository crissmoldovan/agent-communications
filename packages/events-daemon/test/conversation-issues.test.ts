import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';
import { type Config, canonicalJson, emptyConfig, type SecretStore, sha256Hex } from '@agentcomms/core';
import { FLOW_LIMIT_DEFAULTS } from '@agentcomms/events';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { canonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { EventExpiry } from '../src/runtime/expiry.ts';
import { LinearClient } from '../src/runtime/linear-client.ts';
import { LinearConnections, usesLinearConnection } from '../src/runtime/linear-connections.ts';
import { CONVERSATION_ISSUE_DAYS, ConversationIssues } from '../src/runtime/workflow/conversation-issues.ts';
import { keepsMessage, runMessageOf, threadPointers } from '../src/runtime/workflow/run-message.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { openEventSecretStore, selectEventSecretStore } from '../src/store/event-secrets.ts';
import { EventRecordCipher } from '../src/store/records.ts';
import { FAKE_LINEAR_KEY, FAKE_ORGANIZATION, FAKE_TEAM, startFakeLinear } from './support/fake-linear.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { MemorySecretStore } from './support/stand-ins.ts';
import { testWriterQuiescer } from './support/writer-quiescer.ts';

assertLoopbackSeal();

/*
 * The thread's issue (design 2026-11-22-describe-linear §7): a keyed record of the issue a workflow made for a
 * conversation, so a later message in it finds that issue. Every database here is a fresh one in a temporary folder,
 * sealed by the event service's own cipher over the file secret store; Linear is the loopback fake, and nothing here
 * reaches the real one. Ids are made up.
 */

const DAY = 86_400_000;
const NOW = 100 * DAY;
const ACCOUNT = 'slk_ACMECONVERSATION';
const OTHER_ACCOUNT = 'slk_OTHERCONVERSATI';
const CONNECTION = 'lnc_acmeACMEacmeACME';
const OTHER_CONNECTION = 'lnc_clientCLIclientC';
const TEAM = FAKE_TEAM.id;
const OTHER_TEAM = '1c7b7f1f-9b9f-4d66-8e8d-7b2d1f9c9d22';
const PARENT = { id: 'C0ACME/1700000000.000100', thread: null };
const REPLY = { id: 'C0ACME/1700000005.000300', thread: 'C0ACME/1700000000.000100' };
const ISSUE = {
  id: '0f3c2b1a-9e8d-4c7b-8a6f-5e4d3c2b1a09',
  identifier: 'ACME-7',
  url: 'https://linear.app/acme/issue/ACME-7',
};

interface Rig {
  readonly store: Awaited<ReturnType<typeof openEventDatabase>>;
  readonly cipher: EventRecordCipher;
  readonly issues: ConversationIssues;
}

async function withRig(work: (rig: Rig) => Promise<void>): Promise<void> {
  const stateDir = await shortTempDir('events-conversation-issues-');
  const store = await openEventDatabase({ stateDir });
  try {
    await selectEventSecretStore(store.database, 'file');
    const secrets = await openEventSecretStore({
      database: store.database,
      paths: store.paths,
      configDir: '/example/config',
      stores: { file: new MemorySecretStore('file') as SecretStore as never },
    });
    const cipher = new EventRecordCipher(store.database, secrets, testWriterQuiescer());
    await work({ store, cipher, issues: new ConversationIssues(store, cipher) });
  } finally {
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

const record = (
  issues: ConversationIssues,
  conversation: string,
  overrides: Partial<Parameters<ConversationIssues['record']>[0]> = {},
) =>
  issues.record({
    tenant: 'acme',
    accountId: ACCOUNT,
    conversation,
    connectionId: CONNECTION,
    teamId: TEAM,
    issue: ISSUE,
    ruleId: 'client-issues',
    runId: 'run-parent',
    now: NOW,
    ...overrides,
  });

const find = (
  issues: ConversationIssues,
  conversation: string,
  overrides: Partial<Parameters<ConversationIssues['find']>[0]> = {},
) =>
  issues.find({
    tenant: 'acme',
    accountId: ACCOUNT,
    conversation,
    connectionId: CONNECTION,
    teamId: TEAM,
    withinDays: 30,
    now: NOW + DAY,
    ...overrides,
  });

test(
  '§7.3: a reply in the thread finds the issue its parent made: the key is thread ?? id on both sides',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withRig(async ({ issues }) => {
      const parent = await issues.conversationOf(ACCOUNT, PARENT);
      const reply = await issues.conversationOf(ACCOUNT, REPLY);
      assert.match(parent, /^[0-9a-f]{64}$/u);
      assert.equal(reply, parent, 'a reply’s thread is its parent’s own id');
      // A Gmail message's thread is its thread id, whatever the message's own id.
      assert.equal(
        await issues.conversationOf(ACCOUNT, { id: '18c0ffee0123abcd', thread: '18c0ffee00000001' }),
        await issues.conversationOf(ACCOUNT, { id: '18c0ffee00000001', thread: '18c0ffee00000001' }),
      );
      // Another message, or the same one from another account, is another conversation.
      assert.notEqual(await issues.conversationOf(ACCOUNT, { id: 'C0ACME/1700000009.000900', thread: null }), parent);
      assert.notEqual(await issues.conversationOf(OTHER_ACCOUNT, PARENT), parent);
      assert.equal(find(issues, reply), null, 'nothing until an issue is made');
      record(issues, parent);
      assert.deepEqual(find(issues, reply), ISSUE);
    }),
);

test(
  '§7.2: another account, workspace, connection or team finds nothing; nor an issue older than withinDays',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withRig(async ({ issues }) => {
      const conversation = await issues.conversationOf(ACCOUNT, PARENT);
      record(issues, conversation);
      assert.deepEqual(find(issues, conversation), ISSUE);
      assert.equal(find(issues, conversation, { accountId: OTHER_ACCOUNT }), null);
      assert.equal(find(issues, conversation, { tenant: 'northwind' }), null);
      assert.equal(find(issues, conversation, { connectionId: OTHER_CONNECTION }), null);
      assert.equal(find(issues, conversation, { teamId: OTHER_TEAM }), null);
      assert.equal(find(issues, await issues.conversationOf(ACCOUNT, { id: 'C0ACME/1.2', thread: null })), null);
      // Made 31 days before: outside 30 days, inside 32.
      assert.equal(find(issues, conversation, { now: NOW + 31 * DAY, withinDays: 30 }), null);
      assert.deepEqual(find(issues, conversation, { now: NOW + 31 * DAY, withinDays: 32 }), ISSUE);
      // The newest of two wins.
      const later = {
        id: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
        identifier: 'ACME-9',
        url: 'https://linear.app/acme/issue/ACME-9',
      };
      record(issues, conversation, { issue: later, runId: 'run-later', now: NOW + 2 * DAY });
      assert.deepEqual(find(issues, conversation, { now: NOW + 3 * DAY }), later);
    }),
);

test('§7.2: the expiry sweep removes a row once its 90 days are over, and not before', { skip: WINDOWS_SKIP }, () =>
  withRig(async ({ store, issues }) => {
    const conversation = await issues.conversationOf(ACCOUNT, PARENT);
    record(issues, conversation);
    const end = NOW + CONVERSATION_ISSUE_DAYS * DAY;
    assert.equal(issues.sweep(end - 1), 0);
    const count = () =>
      (store.database.prepare('SELECT COUNT(*) AS n FROM linear_conversation_issues').get() as { n: number }).n;
    assert.equal(count(), 1);
    // The event service's own sweep takes it, in its one transaction.
    new EventExpiry(store, () => end).sweep();
    assert.equal(count(), 0);
    assert.equal(find(issues, conversation, { now: end - 1, withinDays: 90 }), null);
  }),
);

test(
  '§7.1: the key is made once for the database and sealed: two instances agree, and no key bytes are kept in clear',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withRig(async ({ store, cipher, issues }) => {
      const [first, second] = await Promise.all([
        issues.conversationOf(ACCOUNT, PARENT),
        new ConversationIssues(store, cipher).conversationOf(ACCOUNT, PARENT),
      ]);
      assert.equal(first, second);
      assert.equal(await new ConversationIssues(store, cipher).conversationOf(ACCOUNT, PARENT), first);
      const rows = store.database.prepare('SELECT singleton, encrypted_key FROM linear_conversation_key').all() as {
        singleton: number;
        encrypted_key: Uint8Array;
      }[];
      assert.equal(rows.length, 1);
      const sealed = Buffer.from(rows[0]?.encrypted_key as Uint8Array);
      const key = await cipher.decrypt(
        { table: 'linear_conversation_key', column: 'encryptedKey', key: [{ type: 'integer', value: 1 }] },
        sealed,
      );
      assert.equal(key.length, 32);
      assert.equal(sealed.includes(key), false, 'the key is not in the sealed bytes');
      for (const name of ['linear_conversation_issues', 'linear_conversation_key'])
        for (const row of store.database.prepare(`SELECT * FROM ${name}`).all())
          for (const value of Object.values(row as Record<string, unknown>))
            if (value instanceof Uint8Array) assert.equal(Buffer.from(value).includes(key), false);
      // A database of its own has a key of its own.
      await withRig(async (other) => {
        assert.notEqual(await other.issues.conversationOf(ACCOUNT, PARENT), first);
      });
    }),
);

/** A workflow whose flow holds these steps, switched on in the store, as the connections' own tests do. */
function activeRule(
  store: Rig['store'],
  ruleId: string,
  steps: Readonly<Record<string, unknown>>,
  start: string,
): void {
  const document = canonicalJson(
    canonicalFullRuleDocument({
      ruleId,
      version: 1,
      source: {
        channel: 'gmail',
        accountIds: ['ibx_CONVERSATIONUSES'],
        options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
      },
      event: { type: 'gmail.message.received', version: 1 },
      condition: { path: '/subject', op: 'exists' },
      mapping: { subject: { $path: '/subject' } },
      targets: [],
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
      flow: { flowVersion: 1, start, steps, limits: FLOW_LIMIT_DEFAULTS },
    }),
  );
  store.database
    .prepare(
      `INSERT INTO rule_versions
         (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
       VALUES (?, ?, 1, ?, ?, 'active', 'approval', 'activation', 1)`,
    )
    .run(`${ruleId}@1`, ruleId, document, sha256Hex(document));
  store.database
    .prepare(
      `INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at)
       VALUES ('rule', ?, 1, ?, 1)`,
    )
    .run(ruleId, `cut-${ruleId}`);
}

const LINEAR_PLACE = (connection: string, team: { id: string; key: string } = { id: TEAM, key: FAKE_TEAM.key }) => ({
  connection: { id: connection, organization: FAKE_ORGANIZATION.id },
  team,
});

test('§6.3: a workflow uses a connection through a team step’s candidate, a find or a target, by its team', () => {
  const flowRule = (steps: Readonly<Record<string, unknown>>, targets: readonly unknown[] = []) =>
    ({ targets, flow: { steps } }) as unknown as Parameters<typeof usesLinearConnection>[0];
  const connection = { id: CONNECTION, teams: [{ id: TEAM }, { id: OTHER_TEAM }] };
  const team = flowRule({
    pick: {
      kind: 'team',
      candidates: [
        { outcome: 'cue', ...LINEAR_PLACE(CONNECTION), about: 'Bugs' },
        { outcome: 'ops', ...LINEAR_PLACE(CONNECTION, { id: OTHER_TEAM, key: 'OPS' }), about: 'Outages' },
      ],
    },
  });
  assert.equal(usesLinearConnection(team, connection), true);
  assert.equal(usesLinearConnection(team, connection, [OTHER_TEAM]), true);
  assert.equal(usesLinearConnection(team, connection, ['00000000-0000-4000-8000-000000000001']), false);
  assert.equal(usesLinearConnection(team, { ...connection, id: OTHER_CONNECTION }), false);
  const find = flowRule({ find: { kind: 'find-issue', in: LINEAR_PLACE(CONNECTION), withinDays: 30 } });
  assert.equal(usesLinearConnection(find, connection), true);
  assert.equal(usesLinearConnection(find, connection, [OTHER_TEAM]), false);
  assert.equal(usesLinearConnection(find, { ...connection, id: OTHER_CONNECTION }), false);
  // A target, as before: one naming the connection, or naming none with a team the connection holds.
  const target = (fields: Record<string, unknown>) => flowRule({}, [{ kind: 'linear', team: { id: TEAM }, ...fields }]);
  assert.equal(usesLinearConnection(target({ connection: { id: CONNECTION } }), connection), true);
  assert.equal(usesLinearConnection(target({}), connection), true);
  assert.equal(usesLinearConnection(target({ connection: { id: OTHER_CONNECTION } }), connection), false);
  assert.equal(usesLinearConnection(flowRule({}), connection), false);
});

test(
  '§6.3, §7.2: a connection’s uses count a find; removing the connection removes its rows',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withRig(async ({ store, cipher, issues }) => {
      const fake = await startFakeLinear();
      try {
        const secrets = await openEventSecretStore({
          database: store.database,
          paths: store.paths,
          configDir: '/example/config',
          stores: { file: new MemorySecretStore('file') as SecretStore as never },
        });
        const config = {
          load: async () =>
            ({
              ...emptyConfig(2),
              inboxes: { 'acme/gmail': { id: 'ibx_CONVERSATIONUSES', provider: 'gmail' } },
              tenants: { acme: { label: 'Acme', createdAt: 'x' } },
            }) as unknown as Config,
        };
        const connections = new LinearConnections({
          database: store.database,
          secrets,
          cipher,
          client: new LinearClient(fake.clientOptions()),
          quiescer: testWriterQuiescer(),
          config,
        });
        const added = await connections.add({
          tenant: 'acme',
          name: 'example',
          key: FAKE_LINEAR_KEY,
          teamIds: [FAKE_TEAM.id],
          person: true,
        });
        const find = (connection: string) => ({
          find: { kind: 'find-issue', in: LINEAR_PLACE(connection), withinDays: 30, next: {} },
        });
        activeRule(store, 'find-it', find(added.id), 'find');
        activeRule(store, 'elsewhere', find(OTHER_CONNECTION), 'find');
        assert.deepEqual(connections.uses(added.id), [{ ruleId: 'find-it' }]);
        assert.deepEqual(connections.uses(added.id, [FAKE_TEAM.id]), [{ ruleId: 'find-it' }]);
        assert.deepEqual(connections.uses(added.id, [OTHER_TEAM]), []);

        const conversation = await issues.conversationOf(ACCOUNT, PARENT);
        record(issues, conversation, { connectionId: added.id });
        record(issues, conversation, { connectionId: OTHER_CONNECTION });
        assert.equal(issues.removeConnection('lnc_AAAAAAAAAAAAAAAA'), 0);
        await connections.remove(added.id);
        const left = store.database.prepare('SELECT connection_id FROM linear_conversation_issues').all() as {
          connection_id: string;
        }[];
        assert.deepEqual(
          left.map(({ connection_id }) => connection_id),
          [OTHER_CONNECTION],
          'only the removed connection’s rows went',
        );
      } finally {
        await fake.close();
      }
    }),
);

test('§7.3: a flow keeps its message when it finds a session by thread, makes a Linear issue or finds one; a straight line never', () => {
  const rule = (
    steps: Readonly<Record<string, unknown>>,
    targets: readonly Record<string, unknown>[] = [],
    flow = true,
  ) =>
    canonicalFullRuleDocument({
      ruleId: 'r',
      version: 1,
      source: {
        channel: 'gmail',
        accountIds: ['ibx_KEEPSMESSAGE0001'],
        options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
      },
      event: { type: 'gmail.message.received', version: 1 },
      condition: { path: '/subject', op: 'exists' },
      mapping: { subject: { $path: '/subject' } },
      targets,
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
      ...(flow ? { flow: { flowVersion: 1, start: Object.keys(steps)[0], steps, limits: FLOW_LIMIT_DEFAULTS } } : {}),
    });
  const issue = {
    targetId: 'issue',
    version: 1,
    kind: 'linear',
    team: { id: TEAM, key: FAKE_TEAM.key },
    title: { text: '{{subject}}' },
    description: { text: '' },
    labels: [],
    assignee: null,
  };
  const deliver = { file: { kind: 'deliver', target: { targetId: 'issue', version: 1 }, next: {} } };
  const dryRun = { targetId: 'look', version: 1, kind: 'dry-run', retentionMs: DAY };
  const looking = { look: { kind: 'deliver', target: { targetId: 'look', version: 1 }, next: {} } };
  const event = { messageId: '18c0ffee0123abcd', threadId: '18c0ffee00000001', subject: 'Hello' };
  for (const [what, document, keeps] of [
    ['a Linear issue in a flow', rule(deliver, [issue]), true],
    [
      'a find of the thread’s issue',
      rule({ find: { kind: 'find-issue', in: LINEAR_PLACE(CONNECTION), withinDays: 30, next: {} } }),
      true,
    ],
    ['a straight line with a Linear issue', rule({}, [issue], false), false],
    ['a flow with neither', rule(looking, [dryRun]), false],
  ] as const) {
    assert.equal(keepsMessage(document), keeps, what);
    assert.equal(threadPointers(document).includes('/threadId'), keeps, `${what}: the projection keeps the thread`);
    assert.deepEqual(
      runMessageOf(document, event),
      keeps ? { id: '18c0ffee0123abcd', thread: '18c0ffee00000001' } : undefined,
      `${what}: the run's message`,
    );
  }
});
