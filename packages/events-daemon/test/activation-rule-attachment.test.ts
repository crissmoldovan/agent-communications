import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { ApprovalStore, CommsError, ConfigStore, emptyConfig } from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { ImmutableVersions } from '../src/domain/versions.ts';
import {
  ActivationRuntime,
  type PreparedActivation,
  type RuleActivationAttachment,
} from '../src/runtime/activations.ts';
import { MailboxLock } from '../src/sources/mailbox-lock.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * What a rule's activation records once approved — a native session's instruction files (design 2026-11-21 §7.5;
 * security review H2) — is read when the version is prepared, kept with that one activation, and written only when the
 * person's approval commits. An agent's `rule enable` prepares and writes nothing; a declined approval leaves what was;
 * a change between preparing and the yes voids the approval. The attachment here is a stand-in that reads a value the
 * test changes; the approval store, the configuration and the mailbox are made up.
 */

const ACCOUNT = 'ibx_ATTACHMENT000001';

function gmailRule(ruleId: string): Record<string, unknown> {
  return {
    ruleId,
    version: 1,
    source: {
      channel: 'gmail',
      accountIds: [ACCOUNT],
      options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
    },
    event: { type: 'gmail.message.received', version: 1 },
    condition: { path: '/subject', op: 'exists' },
    mapping: { constant: 'safe' },
    targets: [{ targetId: 'dry', version: 1, kind: 'dry-run', retentionMs: 86_400_000 }],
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
}

interface Rig {
  readonly runtime: ActivationRuntime;
  readonly store: Awaited<ReturnType<typeof openEventDatabase>>;
  /** What the stand-in attachment reads now: the test changes it as a repository's HEAD would move. */
  read: string;
  /** What it recorded: only ever at a commit. */
  readonly recorded: unknown[];
  prepare(): Promise<{ readonly prepared: PreparedActivation; readonly answer: string }>;
}

async function withRig(work: (rig: Rig) => Promise<void>): Promise<void> {
  const root = await shortTempDir('aev-attach-');
  const configDir = join(root, 'config');
  await mkdir(configDir, { recursive: true });
  const config = emptyConfig();
  config.inboxes['events/gmail'] = {
    id: ACCOUNT,
    provider: 'gmail',
    email: 'events@example.test',
    identity: 'oidc',
    client: 'client-1',
    tier: 'read',
    contacts: false,
    grantedScopes: [],
    secretRef: `gmail:none:${ACCOUNT}`,
    internalDomains: [],
    createdAt: '2026-11-21T08:00:00.000Z',
  };
  await writeFile(join(configDir, 'config.json'), `${JSON.stringify(config)}\n`);
  const store = await openEventDatabase({ stateDir: join(root, 'state') });
  const configStore = new ConfigStore(configDir);
  const approvals = new ApprovalStore(join(root, 'approvals'), { loadConfig: () => configStore.load() });
  let ordinal = 0;
  const rig: Rig = {
    runtime: undefined as unknown as ActivationRuntime,
    store,
    read: 'instructions-one',
    recorded: [],
    async prepare() {
      const prepared = (await rig.runtime.prepareRule({ ruleId: 'asks', version: 1 })) as PreparedActivation;
      return { prepared, answer: await rig.runtime.issueChallenge(prepared.approvalId) };
    },
  };
  const attachment: RuleActivationAttachment = {
    prepare: async () => ({ read: rig.read }),
    recheck: async (_rule, kept) => {
      if ((kept as { read?: unknown } | undefined)?.read !== rig.read)
        throw new CommsError('APPROVAL_VOID', 'changed', { details: { reason: 'INSTRUCTIONS_CHANGED' } });
    },
    commit: (_database, _rule, kept) => {
      rig.recorded.push(kept);
    },
  };
  (rig as { runtime: ActivationRuntime }).runtime = new ActivationRuntime({
    store,
    approvals,
    config: configStore,
    newIntentId: () => {
      ordinal += 1;
      return `act_${String(ordinal).padStart(32, '0')}`;
    },
    gmailSourceFor: async () => ({
      getProfile: async () => ({
        emailAddress: 'events@example.test',
        messagesTotal: 1,
        threadsTotal: 1,
        historyId: '202',
      }),
      listHistory: async () => {
        throw new Error('activation baselines must not scan history');
      },
      getMessageMetadata: async () => {
        throw new Error('activation baselines must not read message metadata');
      },
    }),
    encryptBaseline: async (_intentId, _accountId, position) => Buffer.from(JSON.stringify(position)),
    decryptBaseline: async (_intentId, _accountId, stored) => JSON.parse(Buffer.from(stored).toString('utf8')),
    encryptPoint: async (input) => Buffer.from(JSON.stringify(input.position)),
    decryptPoint: async ({ stored }) => JSON.parse(Buffer.from(stored).toString('utf8')),
    mailboxLock: new MailboxLock(),
    ruleAttachment: attachment,
  });
  const versions = new ImmutableVersions(store.database);
  versions.createTarget({ targetId: 'dry', version: 1, kind: 'dry-run', retentionMs: 86_400_000 });
  versions.createRule(gmailRule('asks') as never);
  try {
    await work(rig);
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
}

const effectOf = (rig: Rig, intentId: string): unknown =>
  JSON.parse(
    (
      rig.store.database.prepare('SELECT effect FROM activation_intents WHERE id = ?').get(intentId) as {
        effect: string;
      }
    ).effect,
  );

test('preparing records nothing, a second preparation changes nothing, and the yes records what its own preparation read', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withRig(async (rig) => {
    const first = await rig.prepare();
    assert.deepEqual((effectOf(rig, first.prepared.intentId) as { attachment?: unknown }).attachment, {
      read: 'instructions-one',
    });
    assert.deepEqual(rig.recorded, [], 'nothing is written when a version is only prepared');
    // An agent's `rule enable` while the person's approval waits: kept with its own activation, recorded nowhere.
    const agents = await rig.runtime.prepareRule({ ruleId: 'asks', version: 1 });
    assert.equal(agents.status, 'pending');
    assert.deepEqual(rig.recorded, []);
    const completed = await rig.runtime.approve({ approvalId: first.prepared.approvalId, answer: first.answer });
    assert.equal(completed.status, 'completed');
    assert.deepEqual(rig.recorded, [{ read: 'instructions-one' }], 'what the approved preparation read');
  });
});

test('a change between preparing and the yes voids the approval: nothing is recorded and the activation fails', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withRig(async (rig) => {
    const { prepared, answer } = await rig.prepare();
    rig.read = 'instructions-two';
    await assert.rejects(
      rig.runtime.approve({ approvalId: prepared.approvalId, answer }),
      (error: unknown) =>
        error instanceof CommsError &&
        (error.details as { reason?: unknown } | undefined)?.reason === 'INSTRUCTIONS_CHANGED',
    );
    assert.deepEqual(rig.recorded, []);
    const row = rig.store.database
      .prepare('SELECT status, failure_code FROM activation_intents WHERE id = ?')
      .get(prepared.intentId) as { status: string; failure_code: string | null };
    assert.deepEqual({ ...row }, { status: 'failed', failure_code: 'APPROVAL_BINDING_DRIFT' });
    const active = rig.store.database.prepare("SELECT 1 FROM active_versions WHERE object_id = 'asks'").get();
    assert.equal(active, undefined, 'the version is not turned on');
  });
});

test('a version whose view could not show its session lines is refused: no challenge approves it (review, low)', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withRig(async (rig) => {
    const { prepared, answer } = await rig.prepare();
    await rig.runtime.refuseUnshown(prepared.approvalId);
    await assert.rejects(rig.runtime.approve({ approvalId: prepared.approvalId, answer }));
    const row = rig.store.database
      .prepare('SELECT status, failure_code FROM activation_intents WHERE id = ?')
      .get(prepared.intentId) as { status: string; failure_code: string | null };
    assert.deepEqual({ ...row }, { status: 'cancelled', failure_code: 'APPROVAL_BINDING_DRIFT' });
    assert.deepEqual(rig.recorded, [], 'nothing is recorded');
    const active = rig.store.database.prepare("SELECT 1 FROM active_versions WHERE object_id = 'asks'").get();
    assert.equal(active, undefined, 'the version is not turned on');
    // Once settled, a second refusal changes nothing; a fresh preparation can still be approved.
    await rig.runtime.refuseUnshown(prepared.approvalId);
    const again = await rig.prepare();
    const completed = await rig.runtime.approve({ approvalId: again.prepared.approvalId, answer: again.answer });
    assert.equal(completed.status, 'completed');
  });
});
