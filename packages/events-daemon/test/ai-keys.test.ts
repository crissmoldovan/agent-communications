import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';
import { CommsError, type Config, emptyConfig, type SecretStore } from '@agentcomms/core';
import { buildSessionPrompt } from '@agentcomms/events';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { JUDGE_ROUTES } from '../src/domain/judge-routes.ts';
import type { CanonicalJudgeDocument } from '../src/domain/judges.ts';
import { ImmutableVersions } from '../src/domain/versions.ts';
import { AiKeys, judgeKeyReader, workspaceOf } from '../src/runtime/ai-keys.ts';
import { B3SecretControl } from '../src/runtime/b3-secret-control.ts';
import { contextGenerator } from '../src/runtime/context-generate.ts';
import { resolveContextParts } from '../src/runtime/session-context.ts';
import { keptParts } from '../src/runtime/session-dispatcher.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import {
  type EventSecretStore,
  openEventSecretStore,
  providerSecretOwner,
  selectEventSecretStore,
} from '../src/store/event-secrets.ts';
import { EventRecordCipher } from '../src/store/records.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { MemorySecretStore } from './support/stand-ins.ts';
import { testWriterQuiescer } from './support/writer-quiescer.ts';

assertLoopbackSeal();

/*
 * `AiKeys`: the only reader of an AI key (design 2026-11-06-workspaces WS20.4, §5.2, §5.3), asked with a workspace, which
 * refuses before it reads anything. Keys here are fake, and the secret store is a stand-in. `acme` and `northwind` are
 * made-up organisations.
 */

const ACME_ACCOUNT = 'ibx_ACMEAIKEYSTEST';
const FAKE_KEY = 'fake-openrouter-key';

const ROUTE = JUDGE_ROUTES.find((route) => route.provider === 'openrouter');
assert.ok(ROUTE, 'the routes table has an OpenRouter row');

const JUDGE = {
  judgeId: 'judge-keys',
  version: 1,
  kind: ROUTE.kind,
  provider: ROUTE.provider,
  model: ROUTE.model,
  endpoint: ROUTE.endpoint,
  promptTemplate: 'decide-v1',
  protocol: 'noul',
} as unknown as CanonicalJudgeDocument;

function configWith(aiAccounts: unknown): { load(): Promise<Config> } {
  const config = {
    ...emptyConfig(2),
    inboxes: { 'acme/gmail': { id: ACME_ACCOUNT, provider: 'gmail' } },
    aiAccounts,
  } as unknown as Config;
  return { load: async () => config };
}

interface Rig {
  readonly store: EventDatabase;
  readonly secrets: EventSecretStore;
  readonly cipher: EventRecordCipher;
  readonly control: B3SecretControl;
  /** How many times the stand-in store was asked for a generation: 0 means nothing was read. */
  readonly reads: () => number;
  readonly close: () => Promise<void>;
}

async function rig(): Promise<Rig> {
  const stateDir = await shortTempDir('events-ai-keys-');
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
  const control = new B3SecretControl({ database: store.database, paths: store.paths, secrets, cipher, quiescer });
  let reads = 0;
  const original = secrets.readLiveGenerations.bind(secrets);
  (secrets as { readLiveGenerations: typeof original }).readLiveGenerations = async (input) => {
    reads += 1;
    return original(input);
  };
  return {
    store,
    secrets,
    cipher,
    control,
    reads: () => reads,
    close: async () => {
      store.close();
      await rm(stateDir, { recursive: true, force: true });
    },
  };
}

function keysOn(setup: Rig, config: { load(): Promise<Config> }): AiKeys {
  return new AiKeys({ secrets: setup.secrets, cipher: setup.cipher, config, database: setup.store.database });
}

const isNotEnabled = (error: unknown): boolean =>
  error instanceof CommsError &&
  error.code === 'APPROVAL_VOID' &&
  (error.details as { reason?: unknown } | undefined)?.reason === 'AI_ACCOUNT_NOT_ENABLED';

async function setProviderKey(setup: Rig): Promise<void> {
  const { HumanSecret } = await import('../src/domain/human-secret.ts');
  await setup.control.providerKeySet({ provider: 'openrouter', hidden: HumanSecret.fromTrustedInput(FAKE_KEY) });
}

test('provider refuses an account not enabled, before reading', { skip: WINDOWS_SKIP }, async () => {
  const setup = await rig();
  try {
    await setProviderKey(setup);
    const before = setup.reads();
    const keys = keysOn(setup, configWith({ openrouter: { in: ['northwind'] } }));
    await assert.rejects(() => keys.provider({ tenant: 'acme', account: 'openrouter' }), isNotEnabled);
    await assert.rejects(() => keys.provider({ tenant: null, account: 'openrouter' }), isNotEnabled);
    assert.equal(setup.reads(), before, 'no readLiveGenerations call');
  } finally {
    await setup.close();
  }
});

test('provider gives Linear’s slot to nobody: it is no AI account', { skip: WINDOWS_SKIP }, async () => {
  const setup = await rig();
  try {
    const before = setup.reads();
    const keys = keysOn(setup, configWith({ linear: { in: 'all' } }));
    await assert.rejects(() => keys.provider({ tenant: 'acme', account: 'linear' }), isNotEnabled);
    assert.equal(setup.reads(), before);
  } finally {
    await setup.close();
  }
});

test('an enabled account gets its key', { skip: WINDOWS_SKIP }, async () => {
  const setup = await rig();
  try {
    await setProviderKey(setup);
    const keys = keysOn(setup, configWith({ openrouter: { in: ['acme'] } }));
    assert.equal(await keys.provider({ tenant: 'acme', account: 'openrouter' }), FAKE_KEY);
  } finally {
    await setup.close();
  }
});

test('an enabled account with no key is null, not a refusal', { skip: WINDOWS_SKIP }, async () => {
  const setup = await rig();
  try {
    const keys = keysOn(setup, configWith({ openrouter: { in: 'all' } }));
    assert.equal(await keys.provider({ tenant: 'acme', account: 'openrouter' }), null);
  } finally {
    await setup.close();
  }
});

async function withJudge(setup: Rig): Promise<void> {
  const versions = new ImmutableVersions(setup.store.database);
  versions.createJudge(JUDGE);
  await setProviderKey(setup);
  assert.equal(
    await setup.control.syncJudgeKeyFromProvider({ judgeId: JUDGE.judgeId, version: 1, provider: 'openrouter' }),
    'unchanged',
  );
}

const judgeInput = { judgeId: JUDGE.judgeId, version: 1, document: JUDGE };

test('judge refuses likewise, before reading', { skip: WINDOWS_SKIP }, async () => {
  const setup = await rig();
  try {
    await withJudge(setup);
    const before = setup.reads();
    const keys = keysOn(setup, configWith({ openrouter: { in: ['northwind'] } }));
    await assert.rejects(() => keys.judge({ tenant: 'acme', judge: judgeInput }), isNotEnabled);
    await assert.rejects(() => keys.judge({ tenant: null, judge: judgeInput }), isNotEnabled);
    assert.equal(setup.reads(), before);
  } finally {
    await setup.close();
  }
});

test('an enabled judge gets its own copy of the key', { skip: WINDOWS_SKIP }, async () => {
  const setup = await rig();
  try {
    await withJudge(setup);
    const keys = keysOn(setup, configWith({ openrouter: { in: ['acme'] } }));
    const credential = await keys.judge({ tenant: 'acme', judge: judgeInput });
    assert.equal(credential?.material, FAKE_KEY);
    assert.ok((credential?.generation ?? 0) >= 1);
  } finally {
    await setup.close();
  }
});

test('a document naming another provider than its stored version gets no key', { skip: WINDOWS_SKIP }, async () => {
  const setup = await rig();
  try {
    await withJudge(setup);
    const keys = keysOn(setup, configWith({ openrouter: { in: 'all' }, typesafe: { in: 'all' } }));
    const other = { ...JUDGE, provider: 'typesafe' } as unknown as CanonicalJudgeDocument;
    assert.equal(await keys.judge({ tenant: 'acme', judge: { ...judgeInput, document: other } }), null);
  } finally {
    await setup.close();
  }
});

test('a judge version that is not stored, or was revoked, has no key', { skip: WINDOWS_SKIP }, async () => {
  const setup = await rig();
  try {
    await withJudge(setup);
    const keys = keysOn(setup, configWith({ openrouter: { in: 'all' } }));
    assert.equal(await keys.judge({ tenant: 'acme', judge: { ...judgeInput, version: 9 } }), null);
    setup.store.database.exec(`UPDATE judge_versions SET revoked_at = 1 WHERE judge_id = '${JUDGE.judgeId}'`);
    assert.equal(await keys.judge({ tenant: 'acme', judge: judgeInput }), null);
  } finally {
    await setup.close();
  }
});

test('what it cannot read allows less: a stored version it cannot parse, or a document of no known kind', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await rig();
  try {
    await withJudge(setup);
    const keys = keysOn(setup, configWith({ openrouter: { in: 'all' } }));
    await assert.rejects(
      () =>
        keys.judge({
          tenant: 'acme',
          judge: { ...judgeInput, document: { kind: 'later' } as unknown as CanonicalJudgeDocument },
        }),
      isNotEnabled,
    );
    setup.store.database.exec(`UPDATE judge_versions SET document = 'not json' WHERE judge_id = '${JUDGE.judgeId}'`);
    assert.equal(await keys.judge({ tenant: 'acme', judge: judgeInput }), null);
  } finally {
    await setup.close();
  }
});

test('copyForJudgeSetup asks nothing: Mac-wide setup, a sealed copy, with no workspace', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await rig();
  try {
    assert.equal(await keysOn(setup, configWith({})).copyForJudgeSetup({ provider: 'openrouter' }), null);
    await setProviderKey(setup);
    const copied = await keysOn(setup, configWith({})).copyForJudgeSetup({ provider: 'openrouter' });
    assert.equal(copied?.material, FAKE_KEY);
    assert.ok((copied?.generation ?? 0) >= 1);
    assert.equal(typeof copied?.secretDigest, 'string');
  } finally {
    await setup.close();
  }
});

test('the judge reader takes the workspace of the account it works for', { skip: WINDOWS_SKIP }, async () => {
  const setup = await rig();
  try {
    await withJudge(setup);
    const here = configWith({ openrouter: { in: ['acme'] } });
    const elsewhere = configWith({ openrouter: { in: ['northwind'] } });
    const input = { judgeId: JUDGE.judgeId, judgeVersion: 1, judge: JUDGE };
    const read = judgeKeyReader(keysOn(setup, here), here);
    assert.equal((await read({ ...input, accountId: ACME_ACCOUNT }))?.material, FAKE_KEY);
    assert.equal((await read({ ...input, accountIds: [ACME_ACCOUNT] }))?.material, FAKE_KEY);
    await assert.rejects(() => read({ ...input, accountId: 'ibx_GONE' }), isNotEnabled);
    await assert.rejects(() => read({ ...input, accountIds: [ACME_ACCOUNT, 'ibx_GONE'] }), isNotEnabled);
    const refused = judgeKeyReader(keysOn(setup, elsewhere), elsewhere);
    await assert.rejects(() => refused({ ...input, accountId: ACME_ACCOUNT }), isNotEnabled);
  } finally {
    await setup.close();
  }
});

const GENERATE_PART = { provider: 'openrouter', model: 'some/model', instruction: 'Sum it up.', from: ['/subject'] };

test('a generate part with its account not enabled says not-enabled, and the record stays readable', {
  skip: WINDOWS_SKIP,
}, async () => {
  const setup = await rig();
  try {
    await setProviderKey(setup);
    const config = configWith({ openrouter: { in: ['northwind'] } });
    const keys = keysOn(setup, config);
    const generate = contextGenerator({
      key: async ({ accountId, provider }) =>
        keys.provider({ tenant: await workspaceOf(config, { accountId }), account: provider }),
      transport: { call: async () => assert.fail('no model is asked') },
    });
    const parts = await resolveContextParts({
      parts: [{ generate: GENERATE_PART } as never],
      values: { '/subject': 'x' },
      fileRoots: [],
      generate: (call) => generate({ ...call, accountId: ACME_ACCOUNT }),
    });
    assert.deepEqual(parts, [
      { kind: 'generate-failed', provider: 'openrouter', model: 'some/model', reason: 'not-enabled' },
    ]);
    // A sealed session record keeps its parts; one this release wrote must read back.
    assert.deepEqual(keptParts(parts), parts);
    // And the frame says why in words of its own, naming no other workspace.
    const prompt = buildSessionPrompt({
      ruleId: 'rule-a',
      channel: 'gmail',
      account: 'acme/gmail',
      workspace: 'acme',
      parts,
      envelope: (text) => text,
    });
    assert.ok(prompt.ok);
    assert.match(prompt.value, /not enabled/u);
    assert.doesNotMatch(prompt.value, /northwind/u);
  } finally {
    await setup.close();
  }
});

test('a generate part enabled in its delivery’s workspace is asked', { skip: WINDOWS_SKIP }, async () => {
  const setup = await rig();
  try {
    await setProviderKey(setup);
    const config = configWith({ openrouter: { in: ['acme'] } });
    const keys = keysOn(setup, config);
    const asked: unknown[] = [];
    const generate = contextGenerator({
      key: async ({ accountId, provider }) =>
        keys.provider({ tenant: await workspaceOf(config, { accountId }), account: provider }),
      transport: {
        call: async (_route, request) => {
          asked.push(request);
          return { kind: 'answer', text: 'A note.' } as never;
        },
      },
    });
    const outcome = await generate({
      part: GENERATE_PART as never,
      values: { '/subject': 'x' },
      accountId: ACME_ACCOUNT,
    });
    assert.deepEqual(outcome, { ok: true, text: 'A note.' });
    assert.equal(asked.length, 1);
  } finally {
    await setup.close();
  }
});

test('the provider slot is the one the event service has always read', () => {
  assert.deepEqual(providerSecretOwner('openrouter').kind, 'provider');
});
