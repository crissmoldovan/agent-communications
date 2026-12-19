import assert from 'node:assert/strict';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { type Config, emptyConfig, type SecretStore } from '@agentcomms/core';
import { gmailMessageReceivedV1 } from '@agentcomms/events';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { canonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { JUDGE_ROUTES } from '../src/domain/judge-routes.ts';
import type { CanonicalJudgeDocument } from '../src/domain/judges.ts';
import { registerLayaEnablementInputs, TYPESAFE_SYSTEM_ONE_ENDPOINT } from '../src/domain/judges.ts';
import { ImmutableVersions } from '../src/domain/versions.ts';
import { assertJudgeAccount } from '../src/runtime/ai-keys.ts';
import { EventEvaluator } from '../src/runtime/evaluate.ts';
import { JudgeCoordinator } from '../src/runtime/judge-coordinator.ts';
import { JudgeTestControl } from '../src/runtime/judge-test.ts';
import { JudgeTransport } from '../src/runtime/judge-transport.ts';
import { runCase } from '../src/runtime/workflow/case-run.ts';
import { composeWorkflows } from '../src/runtime/workflow/compose.ts';
import type { StepContext } from '../src/runtime/workflow/contracts.ts';
import { flowJudge } from '../src/runtime/workflow/judge-call.ts';
import { createRunInTransaction, prepareFlowRun, readRun, runViewOf } from '../src/runtime/workflow/runs.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { openEventSecretStore, selectEventSecretStore } from '../src/store/event-secrets.ts';
import { EventRecordCipher } from '../src/store/records.ts';
import { LAYA, layaRig, macPlatform, syntheticLaya } from './support/laya-artifacts.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { MemorySecretStore } from './support/stand-ins.ts';
import { testWriterQuiescer } from './support/writer-quiescer.ts';

assertLoopbackSeal();

/*
 * A judge is asked only where its AI account is enabled (design 2026-11-06-workspaces WS20.3, §5.2): at each of the three
 * places that ask one, for a hosted, a local and a Laya judge, the last two with no key in play, and on the test runs,
 * whose fence is a no-op. Every refusal here happens with the real `assertJudgeAccount` over a stand-in configuration.
 * `acme` and `northwind` are made-up organisations.
 */

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const ACME_ACCOUNT = 'ibx_ACMEJUDGETEST';
const NORTHWIND_ACCOUNT = 'ibx_NORTHWINDJUDGE';
const OWN_EVENT = 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1';

const [ROUTE] = JUDGE_ROUTES;
assert.ok(ROUTE, 'the routes table has a row');

const HOSTED = {
  judgeId: 'judge-hosted',
  version: 1,
  kind: ROUTE.kind,
  provider: ROUTE.provider,
  model: ROUTE.model,
  endpoint: ROUTE.endpoint,
  promptTemplate: 'decide-v1',
  protocol: 'noul',
} as unknown as CanonicalJudgeDocument;

const LOCAL = {
  judgeId: 'judge-local',
  version: 1,
  kind: 'local-endpoint',
  provider: 'ollama',
  model: 'nimble',
  endpoint: 'http://127.0.0.1:11434/v1/systemone',
  approvedAddressSet: ['127.0.0.1'],
  promptTemplate: 'ollama-noul-v1',
  protocol: 'noul',
} as unknown as CanonicalJudgeDocument;

function configWith(aiAccounts: unknown): { load(): Promise<Config> } {
  const config = {
    ...emptyConfig(2),
    inboxes: {
      'acme/gmail': { id: ACME_ACCOUNT, provider: 'gmail' },
      'northwind/gmail': { id: NORTHWIND_ACCOUNT, provider: 'gmail' },
    },
    aiAccounts,
  } as unknown as Config;
  return { load: async () => config };
}

function ask(judge: CanonicalJudgeDocument): Record<string, unknown> {
  return {
    judge,
    question: 'Is this person asking for a change?',
    inputs: ['/subject'],
    threshold: 0.5,
    onUncertain: 'no-match',
    callsPerRollingHour: 10,
    inputTokensPerRolling30Days: 100_000,
    concurrency: 1,
    maxInputTokens: 10_000,
    maxOutputTokens: 64,
  };
}

const LIMITS = {
  runsPerHour: 10,
  concurrentRuns: 2,
  sessionsPerHour: 2,
  worktreesPerDay: 5,
  linearWritesPerHour: 30,
  eventsPerHour: 120,
  runMs: 259_200_000,
};

/** A workflow with the judge at its gate and in one flow step, and these trigger accounts. */
function ruleDocument(judge: CanonicalJudgeDocument, accountIds: readonly string[], ruleId = 'rule-ai-accounts') {
  return {
    ruleId,
    version: 1,
    source: {
      channel: 'gmail' as const,
      accountIds,
      options: { channel: 'gmail' as const, labels: 'inbox' as const, includeSpamTrash: false },
    },
    event: { type: 'gmail.message.received', version: 1 },
    condition: { path: '/subject', op: 'exists' as const },
    agentic: ask(judge),
    mapping: { subject: { $path: '/subject' } },
    targets: [],
    subscribers: [],
    judges: [],
    deliveryRateCap: 10,
    retention: {
      ingestMs: HOUR,
      holdMs: HOUR,
      deliveryMs: HOUR,
      dryrunMs: HOUR,
      sseReplayMs: HOUR,
      deadLetterMs: HOUR,
      decisionMetadataMs: HOUR,
    },
    flow: {
      flowVersion: 1,
      start: 'ask',
      steps: { ask: { kind: 'judge', ask: ask(judge), next: {} } },
      limits: LIMITS,
    },
  };
}

const EVENT_FOR = (accountId: string) => ({
  ...gmailMessageReceivedV1.examples[1],
  id: OWN_EVENT,
  account: { name: 'Synthetic', id: accountId, channel: 'gmail' as const },
  subject: 'Please change the banner',
});

interface Rig {
  readonly store: EventDatabase;
  readonly judge: CanonicalJudgeDocument;
  readonly close: () => Promise<void>;
}

/** The judge, its kind and a budget active, and a workflow naming it active, on a plain database. */
async function plainRig(judge: CanonicalJudgeDocument, accountIds: readonly string[]): Promise<Rig> {
  const stateDir = await shortTempDir('events-ai-judges-');
  const store = await openEventDatabase({ stateDir });
  store.database.exec('UPDATE event_settings SET enabled = 1, switch_generation = 7 WHERE singleton = 1');
  const versions = new ImmutableVersions(store.database);
  versions.createJudge(judge);
  versions.createJudgeKind({
    id: `judge-kind:${judge.kind}`,
    kind: judge.kind,
    version: 1,
    ...(judge.kind === 'typesafe' ? { endpoint: TYPESAFE_SYSTEM_ONE_ENDPOINT } : {}),
  } as never);
  const ceiling = { callsPerRollingHour: 10, inputTokensPerRolling30Days: 100_000, concurrency: 1 };
  versions.createJudgeBudget({
    budgetId: 'judge-budget',
    version: 1,
    global: ceiling,
    providers: [{ provider: judge.provider, ...ceiling }],
  });
  versions.createRule(ruleDocument(judge, accountIds));
  store.database.exec(
    `INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('judge-kind', '${judge.kind}', 1, 'kind', ${NOW});
     INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('judge-budget', 'judge-budget', 1, 'budget', ${NOW});
     INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', 'rule-ai-accounts', 1, 'cutover', ${NOW});
     UPDATE rule_versions SET state = 'active', approval_id = 'approval', authorization_activation_id = 'activation', activated_at = ${NOW} WHERE rule_id = 'rule-ai-accounts' AND version = 1;`,
  );
  store.database
    .prepare(
      `INSERT INTO ingest (event_id, installation_id, type, version, account_id, dedupe_key, occurred_at, observed_at, staged_at) VALUES (?, ?, ?, 1, ?, 'dedupe', ?, ?, ?)`,
    )
    .run(OWN_EVENT, store.installationId, gmailMessageReceivedV1.type, accountIds[0] as string, NOW, NOW, NOW);
  return {
    store,
    judge,
    close: async () => {
      store.close();
      await rm(stateDir, { recursive: true, force: true });
    },
  };
}

/** The same with a Laya judge, on the E2 rig: Laya offered and enabled, and no executor, so nothing could answer. */
async function layaKindRig(accountIds: readonly string[]): Promise<Rig> {
  const laya = await syntheticLaya();
  const platform = macPlatform();
  const rig = await layaRig({ laya, platform });
  const unregister = registerLayaEnablementInputs(rig.store.database, {
    layaAssetSource: laya.assets,
    layaPlatformProbe: platform,
  });
  await rig.enable();
  const judge = {
    judgeId: 'judge-laya',
    version: 1,
    kind: LAYA,
    provider: LAYA,
    model: laya.manifestId,
    promptTemplate: 'laya-noul-v1',
  } as unknown as CanonicalJudgeDocument;
  const versions = new ImmutableVersions(rig.store.database);
  versions.createJudge(judge);
  const ceiling = { callsPerRollingHour: 10, inputTokensPerRolling30Days: 100_000, concurrency: 1 };
  versions.createJudgeBudget({
    budgetId: 'judge-budget',
    version: 1,
    global: ceiling,
    providers: [{ provider: LAYA, ...ceiling }],
  });
  versions.createRule(ruleDocument(judge, accountIds));
  rig.store.database.exec(
    `INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('judge-budget', 'judge-budget', 1, 'budget', ${NOW});
     INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('rule', 'rule-ai-accounts', 1, 'cutover', ${NOW});
     UPDATE rule_versions SET state = 'active', approval_id = 'approval', authorization_activation_id = 'activation', activated_at = ${NOW} WHERE rule_id = 'rule-ai-accounts' AND version = 1;`,
  );
  return {
    store: rig.store,
    judge,
    close: async () => {
      unregister();
      await rig.close();
    },
  };
}

const RIGS = {
  hosted: (accounts: readonly string[]) => plainRig(HOSTED, accounts),
  local: (accounts: readonly string[]) => plainRig(LOCAL, accounts),
  laya: (accounts: readonly string[]) => layaKindRig(accounts),
} as const;

function reservations(store: EventDatabase): number {
  return (store.database.prepare('SELECT COUNT(*) AS count FROM judge_budget_reservations').get() as { count: number })
    .count;
}

function answeringSocket(requests: Buffer[], answerName: string) {
  const listeners = new Map<string, (value?: Buffer | Error) => void>();
  return {
    write(bytes: Uint8Array) {
      requests.push(Buffer.from(bytes));
      queueMicrotask(() => {
        listeners.get('data')?.(
          Buffer.from(
            `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{"answers":{"${answerName}":{"type":"noul","noul":0.75}},"model":"nimble","usage":{"input_tokens":3,"output_tokens":2}}`,
          ),
        );
        listeners.get('end')?.();
      });
      return true;
    },
    destroy() {},
    once(event: string, listener: (value?: Buffer | Error) => void) {
      listeners.set(event, listener);
      return this;
    },
    on(event: string, listener: (value?: Buffer | Error) => void) {
      listeners.set(event, listener);
      return this;
    },
  };
}

/** A transport that counts every connection, and answers when given a name to answer under. */
function countingTransport(answerName?: string): { transport: JudgeTransport; calls: Buffer[] } {
  const calls: Buffer[] = [];
  const refuse = async (): Promise<never> => {
    calls.push(Buffer.alloc(0));
    throw new Error('this judge may not be asked');
  };
  const transport = new JudgeTransport(
    answerName === undefined
      ? ({ tcpConnect: refuse, tlsConnect: refuse } as never)
      : ({ tcpConnect: async () => answeringSocket(calls, answerName) } as never),
  );
  return { transport, calls };
}

function coordinatorOn(rig: Rig, config: { load(): Promise<Config> }, transport: JudgeTransport) {
  const reads: unknown[] = [];
  const taints: unknown[] = [];
  const coordinator = new JudgeCoordinator({
    store: rig.store,
    now: () => NOW,
    newId: () => 'reservation-coordinator',
    taint: { record: async (input) => void taints.push(input) },
    transport,
    judgeAccount: (input) => assertJudgeAccount(config, input),
    hostedApiKeyFor: async (input) => {
      reads.push(input);
      return { generation: 1, material: 'fake-key' };
    },
  });
  return { coordinator, reads, taints };
}

function evaluateOn(rig: Rig, coordinator: JudgeCoordinator, accountId: string) {
  const rule = canonicalFullRuleDocument(ruleDocument(rig.judge, [accountId]));
  return coordinator.evaluate({
    eventId: OWN_EVENT,
    accountId,
    rule,
    ruleId: rule.ruleId,
    ruleVersion: rule.version,
    event: EVENT_FOR(accountId),
    switchGeneration: 7,
  });
}

function flowCall(
  rig: Rig,
  config: { load(): Promise<Config> },
  transport: JudgeTransport,
  accountId: string,
): { call: StepContext['judge']; reads: unknown[] } {
  const reads: unknown[] = [];
  const call = flowJudge({
    store: rig.store,
    attempt: {
      run: {
        id: 'wfr_00000000000000000000000000',
        accountId,
        eventId: OWN_EVENT,
        ruleId: 'rule-ai-accounts',
        ruleVersion: 1,
      } as never,
      stepId: 'ask',
      attemptId: 'attempt-1',
      switchGeneration: 7,
      source: 'gmail',
    },
    transport,
    now: () => NOW,
    judgeAccount: (input) => assertJudgeAccount(config, input),
    hostedApiKeyFor: async (input) => {
      reads.push(input);
      return { generation: 1, material: 'fake-key' };
    },
  });
  return { call, reads };
}

function judgeTestOn(rig: Rig, config: { load(): Promise<Config> }, transport: JudgeTransport) {
  const reads: unknown[] = [];
  const control = new JudgeTestControl({
    store: rig.store,
    now: () => NOW,
    newId: () => 'reservation-judge-test',
    taint: { record: async () => undefined },
    transport,
    judgeAccount: (input) => assertJudgeAccount(config, input),
    hostedApiKeyFor: async (input) => {
      reads.push(input);
      return { generation: 1, material: 'fake-key' };
    },
  });
  return { control, reads };
}

const NOT_ENABLED = configWith({});

for (const [name, open] of Object.entries(RIGS)) {
  test(`${name}: the coordinator refuses, with nothing reserved`, { skip: WINDOWS_SKIP }, async () => {
    const rig = await open([ACME_ACCOUNT]);
    try {
      const { transport, calls } = countingTransport();
      const { coordinator, reads, taints } = coordinatorOn(rig, NOT_ENABLED, transport);
      assert.deepEqual(await evaluateOn(rig, coordinator, ACME_ACCOUNT), {
        kind: 'closed',
        reason: 'ai-account-not-enabled',
        reservationId: null,
      });
      assert.equal(reservations(rig.store), 0);
      assert.equal(calls.length, 0);
      assert.equal(reads.length, 0, 'no key is read');
      assert.equal(taints.length, 0, 'nothing reached a model, so nothing is written about it');
    } finally {
      await rig.close();
    }
  });

  test(`${name}: a flow's judge step fails closed`, { skip: WINDOWS_SKIP }, async () => {
    const rig = await open([ACME_ACCOUNT]);
    try {
      const { transport, calls } = countingTransport();
      const { call, reads } = flowCall(rig, NOT_ENABLED, transport, ACME_ACCOUNT);
      assert.deepEqual(await call(ask(rig.judge) as never, { '/subject': 'Please change the banner' }), {
        kind: 'failed',
        code: 'AI_ACCOUNT_NOT_ENABLED',
      });
      assert.equal(reservations(rig.store), 0);
      assert.equal(calls.length, 0);
      assert.equal(reads.length, 0, 'no key is read');
    } finally {
      await rig.close();
    }
  });

  test(`${name}: judge test refuses`, { skip: WINDOWS_SKIP }, async () => {
    const rig = await open([ACME_ACCOUNT]);
    try {
      const { transport, calls } = countingTransport();
      const { control, reads } = judgeTestOn(rig, NOT_ENABLED, transport);
      assert.deepEqual(await control.test({ judgeId: rig.judge.judgeId, version: rig.judge.version }), {
        kind: 'refused',
        judgeId: rig.judge.judgeId,
        version: rig.judge.version,
        code: 'AI_ACCOUNT_NOT_ENABLED',
      });
      assert.equal(reservations(rig.store), 0);
      assert.equal(calls.length, 0);
      assert.equal(reads.length, 0, 'no key is read');
    } finally {
      await rig.close();
    }
  });
}

test('enabled in the run’s workspace, the coordinator asks', { skip: WINDOWS_SKIP }, async () => {
  const rig = await plainRig(LOCAL, [ACME_ACCOUNT]);
  try {
    // The projection a live event keeps: a source-owned reservation's authority.
    rig.store.database
      .prepare(`INSERT INTO ingest_rules (event_id, rule_id, rule_version, decision_deadline, encrypted_projection)
        VALUES (?, 'rule-ai-accounts', 1, ?, ?)`)
      .run(OWN_EVENT, NOW + HOUR, Buffer.from('sealed'));
    const { transport, calls } = countingTransport('decision');
    const { coordinator } = coordinatorOn(rig, configWith({ ollama: { in: ['acme'] } }), transport);
    const result = await evaluateOn(rig, coordinator, ACME_ACCOUNT);
    assert.equal(result.kind, 'completed', JSON.stringify(result));
    assert.equal(calls.length, 1, 'the transport is called once');
    assert.equal(reservations(rig.store), 1);
  } finally {
    await rig.close();
  }
});

test('enabled in the run’s workspace, a hosted judge reads its key and goes on', { skip: WINDOWS_SKIP }, async () => {
  const rig = await plainRig(HOSTED, [ACME_ACCOUNT]);
  try {
    const { transport } = countingTransport();
    const enabled = configWith({ [HOSTED.provider]: { in: ['acme'] } });
    const { coordinator, reads } = coordinatorOn(rig, enabled, transport);
    const result = await evaluateOn(rig, coordinator, ACME_ACCOUNT);
    assert.notDeepEqual(result, { kind: 'closed', reason: 'ai-account-not-enabled', reservationId: null });
    assert.equal(reads.length, 1, 'the key is read');
  } finally {
    await rig.close();
  }
});

test('enabled only in another workspace, it refuses', { skip: WINDOWS_SKIP }, async () => {
  const rig = await plainRig(LOCAL, [NORTHWIND_ACCOUNT]);
  try {
    const acmeOnly = configWith({ ollama: { in: ['acme'] } });
    const { transport, calls } = countingTransport('decision');
    const { coordinator } = coordinatorOn(rig, acmeOnly, transport);
    assert.deepEqual(await evaluateOn(rig, coordinator, NORTHWIND_ACCOUNT), {
      kind: 'closed',
      reason: 'ai-account-not-enabled',
      reservationId: null,
    });
    const { call } = flowCall(rig, acmeOnly, transport, NORTHWIND_ACCOUNT);
    assert.deepEqual(await call(ask(LOCAL) as never, { '/subject': 'x' }), {
      kind: 'failed',
      code: 'AI_ACCOUNT_NOT_ENABLED',
    });
    assert.equal(calls.length, 0);
    assert.equal(reservations(rig.store), 0);
  } finally {
    await rig.close();
  }
});

test('an account this file no longer has is in no workspace, even with all', { skip: WINDOWS_SKIP }, async () => {
  const rig = await plainRig(LOCAL, ['ibx_GONE']);
  try {
    const everywhere = configWith({ ollama: { in: 'all' } });
    const { transport, calls } = countingTransport('decision');
    const { coordinator } = coordinatorOn(rig, everywhere, transport);
    assert.equal((await evaluateOn(rig, coordinator, 'ibx_GONE')).kind, 'closed');
    assert.equal(calls.length, 0);
  } finally {
    await rig.close();
  }
});

test('a configuration that cannot be read refuses, and does not throw', { skip: WINDOWS_SKIP }, async () => {
  const rig = await plainRig(LOCAL, [ACME_ACCOUNT]);
  try {
    const broken = {
      load: async (): Promise<Config> => {
        throw new Error('the file cannot be read');
      },
    };
    const { transport, calls } = countingTransport('decision');
    const { coordinator } = coordinatorOn(rig, broken, transport);
    assert.deepEqual(await evaluateOn(rig, coordinator, ACME_ACCOUNT), {
      kind: 'closed',
      reason: 'ai-account-not-enabled',
      reservationId: null,
    });
    const { control } = judgeTestOn(rig, broken, transport);
    assert.equal(
      (await control.test({ judgeId: LOCAL.judgeId, version: LOCAL.version })).kind,
      'refused',
      'a judge test too',
    );
    assert.equal(calls.length, 0);
  } finally {
    await rig.close();
  }
});

test('judge test takes its authority rule’s workspace: the active rule', { skip: WINDOWS_SKIP }, async () => {
  const rig = await plainRig(LOCAL, [ACME_ACCOUNT]);
  try {
    const { transport, calls } = countingTransport('judge-test');
    const elsewhere = judgeTestOn(rig, configWith({ ollama: { in: ['northwind'] } }), transport);
    assert.equal(
      (await elsewhere.control.test({ judgeId: LOCAL.judgeId, version: LOCAL.version })).kind,
      'refused',
      'enabled in another workspace',
    );
    assert.equal(calls.length, 0);
    const here = judgeTestOn(rig, configWith({ ollama: { in: ['acme'] } }), transport);
    assert.equal((await here.control.test({ judgeId: LOCAL.judgeId, version: LOCAL.version })).kind, 'completed');
    assert.equal(calls.length, 1);
  } finally {
    await rig.close();
  }
});

test('judge test takes its authority rule’s workspace: a pending rule', { skip: WINDOWS_SKIP }, async () => {
  const rig = await plainRig(LOCAL, [ACME_ACCOUNT]);
  try {
    const { transport, calls } = countingTransport('judge-test');
    const authority = {
      activationId: 'activation-pending',
      ruleId: 'rule-ai-accounts',
      ruleVersion: 1,
      accountIds: [ACME_ACCOUNT],
      judge: LOCAL,
      question: 'Is it?',
      maxInputTokens: 10_000,
      maxOutputTokens: 64,
    };
    const elsewhere = judgeTestOn(rig, configWith({ ollama: { in: ['northwind'] } }), transport);
    assert.deepEqual(await elsewhere.control.testPending(authority), {
      kind: 'refused',
      judgeId: LOCAL.judgeId,
      version: LOCAL.version,
      code: 'AI_ACCOUNT_NOT_ENABLED',
    });
    // Past the gate it meets the pending rule's own authority, which this rig has none of: so it is not this refusal.
    const here = judgeTestOn(rig, configWith({ ollama: { in: ['acme'] } }), transport);
    const passed = await here.control.testPending(authority);
    assert.equal(passed.kind, 'refused');
    assert.notEqual((passed as { code: string }).code, 'AI_ACCOUNT_NOT_ENABLED');
    assert.equal(calls.length, 0);
  } finally {
    await rig.close();
  }
});

test('a rule whose accounts span two workspaces has no workspace, so its judge test is refused', {
  skip: WINDOWS_SKIP,
}, async () => {
  const rig = await plainRig(LOCAL, [ACME_ACCOUNT, NORTHWIND_ACCOUNT]);
  try {
    const { transport, calls } = countingTransport('judge-test');
    const everywhere = judgeTestOn(rig, configWith({ ollama: { in: 'all' } }), transport);
    assert.deepEqual(await everywhere.control.test({ judgeId: LOCAL.judgeId, version: LOCAL.version }), {
      kind: 'refused',
      judgeId: LOCAL.judgeId,
      version: LOCAL.version,
      code: 'AI_ACCOUNT_NOT_ENABLED',
    });
    assert.equal(calls.length, 0);
  } finally {
    await rig.close();
  }
});

test('enabled in the run’s workspace, a flow’s judge asks', { skip: WINDOWS_SKIP }, async () => {
  const rig = await plainRig(LOCAL, [ACME_ACCOUNT]);
  try {
    await selectEventSecretStore(rig.store.database, 'file');
    const secrets = await openEventSecretStore({
      database: rig.store.database,
      paths: rig.store.paths,
      configDir: '/example/config',
      stores: { file: new MemorySecretStore('file') as SecretStore as never },
    });
    const cipher = new EventRecordCipher(rig.store.database, secrets, testWriterQuiescer());
    const rule = canonicalFullRuleDocument(ruleDocument(LOCAL, [ACME_ACCOUNT]));
    rig.store.database
      .prepare(
        `INSERT INTO decisions (id, event_id, account_id, rule_id, rule_version, outcome, metadata_expires_at, metadata_state)
         VALUES ('decision-ai', ?, ?, 'rule-ai-accounts', 1, 'matched', ?, 'retained')`,
      )
      .run(OWN_EVENT, ACME_ACCOUNT, NOW + HOUR);
    const prepared = await prepareFlowRun({
      cipher,
      rule,
      data: { subject: 'Please change the banner' },
      createdAt: NOW,
    });
    assert.ok(prepared);
    rig.store.immediate(() =>
      createRunInTransaction(rig.store.database, {
        runId: prepared.runId,
        decisionId: 'decision-ai',
        rule,
        accountId: ACME_ACCOUNT,
        eventId: OWN_EVENT,
        sealedRecord: prepared.sealedRecord,
        now: NOW,
      }),
    );
    rig.store.database.prepare("UPDATE workflow_runs SET state = 'running' WHERE id = ?").run(prepared.runId);
    const row = readRun(rig.store.database, prepared.runId);
    assert.ok(row);
    const { transport, calls } = countingTransport('decision');
    const call = flowJudge({
      store: rig.store,
      attempt: {
        run: runViewOf(row),
        stepId: 'ask',
        attemptId: 'attempt-1',
        switchGeneration: 7,
        source: 'gmail',
      },
      transport,
      now: () => NOW,
      judgeAccount: (input) => assertJudgeAccount(configWith({ ollama: { in: ['acme'] } }), input),
    });
    const answered = await call(ask(LOCAL) as never, { '/subject': 'Please change the banner' });
    assert.equal(answered.kind, 'answer');
    assert.equal(calls.length, 1, 'the transport is called once');
  } finally {
    await rig.close();
  }
});

test('a test case with real judges is refused, through the no-op fence', { skip: WINDOWS_SKIP }, async () => {
  const rig = await plainRig(LOCAL, [ACME_ACCOUNT]);
  try {
    const { transport, calls } = countingTransport('decision');
    const rule = canonicalFullRuleDocument(ruleDocument(LOCAL, [ACME_ACCOUNT]));
    const answers: unknown[] = [];
    const result = await runCase({
      rule,
      kase: {
        name: 'A banner change',
        message: {
          type: 'gmail.message.received',
          from: 'Jo <jo@example.com>',
          where: null,
          subject: 'Please change the banner',
          text: 'Please change the banner',
          attachments: [],
          account: ACME_ACCOUNT,
        } as never,
        answers: { agentic: 'yes' },
        realJudges: true,
        expect: { kind: 'not-started' },
        source: { kind: 'conversation' },
      } as never,
      caseId: null,
      ranOn: { version: 1, digest: '0'.repeat(64) },
      realJudges: true,
      judge: ({ run, stepId, source }) => {
        const asked = flowJudge({
          store: rig.store,
          attempt: { run, stepId, attemptId: 'attempt-case', switchGeneration: 7, source },
          transport,
          now: () => NOW,
          judgeAccount: (input) => assertJudgeAccount(NOT_ENABLED, input),
        });
        return async (...args) => {
          const answer = await asked(...args);
          answers.push(answer);
          return answer;
        };
      },
      budget: { left: 5 },
      installationId: rig.store.installationId,
      now: () => NOW,
    });
    assert.equal(result.error, null);
    assert.deepEqual(answers, [{ kind: 'failed', code: 'AI_ACCOUNT_NOT_ENABLED' }], 'the judge step reached the gate');
    assert.equal(calls.length, 0);
    assert.equal(reservations(rig.store), 0);
  } finally {
    await rig.close();
  }
});

test('workflow test-retained is refused, through the no-op fence', { skip: WINDOWS_SKIP }, async () => {
  const rig = await plainRig(LOCAL, [ACME_ACCOUNT]);
  try {
    const { transport, calls } = countingTransport('decision');
    const answers: unknown[] = [];
    const engine = composeWorkflows(
      {
        store: rig.store,
        cipher: {} as never,
        approvals: { get: async () => undefined } as never,
        config: { load: async () => ({}) } as never,
        notifier: async () => ({ raised: false, reason: 'a test' }),
        judgeFor: (attempt) => {
          const asked = flowJudge({
            store: rig.store,
            attempt,
            transport,
            now: () => NOW,
            judgeAccount: (input) => assertJudgeAccount(NOT_ENABLED, input),
          });
          return async (...args) => {
            const answer = await asked(...args);
            answers.push(answer);
            return answer;
          };
        },
      },
      [],
    );
    const rule = canonicalFullRuleDocument(ruleDocument(LOCAL, [ACME_ACCOUNT]));
    const tried = await engine.tryRetained({ rule, event: EVENT_FOR(ACME_ACCOUNT), eventId: OWN_EVENT });
    assert.ok(tried);
    assert.deepEqual(answers, [{ kind: 'failed', code: 'AI_ACCOUNT_NOT_ENABLED' }], 'the judge step reached the gate');
    assert.equal(calls.length, 0);
    assert.equal(reservations(rig.store), 0);
  } finally {
    await rig.close();
  }
});

/** Every source file of the event service, by its path under `src`. */
async function sourceFiles(): Promise<readonly { readonly path: string; readonly text: string }[]> {
  const root = join(import.meta.dirname, '../src');
  const found: { path: string; text: string }[] = [];
  const walk = async (folder: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = `${prefix}${entry.name}`;
      if (entry.isDirectory()) await walk(join(folder, entry.name), `${path}/`);
      else if (entry.name.endsWith('.ts')) found.push({ path, text: await readFile(join(folder, entry.name), 'utf8') });
    }
  };
  await walk(root, '');
  return found;
}

test('every place the service makes something that asks a judge gives it the real check', async () => {
  const sources = await sourceFiles();
  const makers = /new JudgeCoordinator\(\{|new JudgeTestControl\(\{|flowJudge\(\{/gu;
  const made = sources.flatMap(({ path, text }) => (text.match(makers) ?? []).map(() => path)).sort();
  // Each of the four, by file: a control that finds nothing would pass what follows.
  assert.deepEqual(made, [
    'runtime/evaluate.ts',
    'runtime/owner.ts',
    'runtime/owner.ts',
    'runtime/source-owner-work.ts',
  ]);
  const given = sources.flatMap(({ path, text }) =>
    [...text.matchAll(/^\s*judgeAccount: ([^\n]*(?:\n[^\n]*){0,3})/gmu)].map((match) => ({
      path,
      code: match[1] as string,
    })),
  );
  assert.equal(given.length, made.length, 'each is given one');
  for (const { path, code } of given) assert.match(code, /assertJudgeAccount\(/u, path);
});

/** An evaluator on its own default coordinator, over a real sealed projection of this event. */
async function defaultEvaluator(rig: Rig, config: { load(): Promise<Config> } | undefined) {
  await selectEventSecretStore(rig.store.database, 'file');
  const secrets = await openEventSecretStore({
    database: rig.store.database,
    paths: rig.store.paths,
    configDir: '/example/config',
    stores: { file: new MemorySecretStore('file') as SecretStore as never },
  });
  const cipher = new EventRecordCipher(rig.store.database, secrets, testWriterQuiescer());
  const fence = async () =>
    ({ approvalId: 'approval', authorizationActivationId: 'activation', usedAt: 'now', switchGeneration: 7 }) as never;
  return new EventEvaluator({
    store: rig.store,
    cipher,
    taint: { record: async () => undefined },
    now: () => NOW,
    fence,
    ...(config === undefined ? {} : { config: config as never }),
  });
}

for (const [name, config] of [
  ['with no configuration to read', undefined],
  ['with the account enabled nowhere', NOT_ENABLED],
] as const) {
  test(`an evaluator's own coordinator refuses a judge ${name}`, { skip: WINDOWS_SKIP }, async () => {
    const rig = await plainRig(LOCAL, [ACME_ACCOUNT]);
    try {
      const evaluator = await defaultEvaluator(rig, config);
      const event = EVENT_FOR(ACME_ACCOUNT);
      assert.equal(
        await evaluator.admit({
          event,
          eventId: OWN_EVENT,
          ruleId: 'rule-ai-accounts',
          ruleVersion: 1,
          stagedAt: NOW,
        }),
        'terminal',
      );
      assert.equal(reservations(rig.store), 0, 'no judge was asked');
      const decision = rig.store.database.prepare('SELECT outcome FROM decisions WHERE event_id = ?').get(OWN_EVENT) as
        | { outcome: string }
        | undefined;
      assert.equal(decision?.outcome, 'no-match');
    } finally {
      await rig.close();
    }
  });
}
