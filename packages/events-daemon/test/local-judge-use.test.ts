import assert from 'node:assert/strict';
import { readdir, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { type SecretStore, TaintStore } from '@agentcomms/core';
import { gmailMessageReceivedV1 } from '@agentcomms/events';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { ImmutableVersions } from '../src/domain/versions.ts';
import { EventEvaluator } from '../src/runtime/evaluate.ts';
import { JudgeCoordinator } from '../src/runtime/judge-coordinator.ts';
import { JudgeTransport } from '../src/runtime/judge-transport.ts';
import { LOCAL_MODEL_READY_MS, LocalModelCheck } from '../src/runtime/local-judge-check.ts';
import {
  assertLocalJudgesStayHere,
  type LocalModelState,
  localJudgesNotChecked,
  type readLocalModelStatus,
} from '../src/runtime/local-model-status.ts';
import { recordEventTaint } from '../src/runtime/untrusted.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { openEventSecretStore, selectEventSecretStore } from '../src/store/event-secrets.ts';
import { EventRecordCipher } from '../src/store/records.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { testWriterQuiescer } from './support/writer-quiescer.ts';

assertLoopbackSeal();

/*
 * Approval asks a local judge's server once, so a server that was down then, or that starts passing a plain name on after
 * it, was never asked again before a case's fields went to it (keys review, finding 5). Every judging call now asks first,
 * keeps only a `ready` answer, for ten minutes, and sends nothing to a model the server runs elsewhere. Every server here
 * is a stand-in on loopback.
 */

const ACCOUNT = 'ibx_LOCALJUDGEUSE';
const NOW = 1_800_000_000_000;
const SUBJECT = 'sender@example.test asks for the quarterly figures';

// ── The check on its own, with a stand-in read and clock: no server at all ──────────────────────────────────────

function countingRead(states: Readonly<Record<string, LocalModelState>>) {
  const asked: { url: unknown; model: unknown }[] = [];
  const read: typeof readLocalModelStatus = async (input) => {
    asked.push({ url: input.url, model: input.model });
    const state = states[String(input.model)] ?? 'model-missing';
    return {
      state,
      address: String(input.url),
      model: String(input.model),
      version: '0.41.0',
      minimumVersion: '0.35.0',
    };
  };
  return { asked, read };
}

const at = (port: number, model: string) => ({ endpoint: `http://127.0.0.1:${port}/v1/systemone`, model });

test('a ready model is asked once in ten minutes, per address and model, and asked again after them', async () => {
  let now = NOW;
  const { asked, read } = countingRead({ nimble: 'ready' });
  const check = new LocalModelCheck({ read, now: () => now });
  for (let call = 0; call < 5; call += 1) assert.equal(await check.staysHere(at(11434, 'nimble')), true);
  assert.deepEqual(asked, [{ url: 'http://127.0.0.1:11434', model: 'nimble' }], 'its address and model, once');
  now += LOCAL_MODEL_READY_MS - 1;
  assert.equal(await check.staysHere(at(11434, 'nimble')), true);
  assert.equal(asked.length, 1, 'still inside the window');
  // Another address, or another model at the same one, is its own question.
  await check.staysHere(at(11435, 'nimble'));
  await check.staysHere(at(11434, 'other'));
  assert.equal(asked.length, 3);
  now += 1;
  assert.equal(await check.staysHere(at(11434, 'nimble')), true);
  assert.equal(asked.length, 4, 'ten minutes on, it is asked again');
  // A clock that went back is no reason to believe an old answer.
  now -= 60_000;
  await check.staysHere(at(11434, 'nimble'));
  assert.equal(asked.length, 5);
});

test('a model the server runs elsewhere is refused every time, and asked every time: a refusal is never kept', async () => {
  const { asked, read } = countingRead({ quiet: 'model-remote' });
  const check = new LocalModelCheck({ read, now: () => NOW });
  for (let call = 0; call < 3; call += 1) assert.equal(await check.staysHere(at(11434, 'quiet')), false);
  assert.equal(asked.length, 3);
});

test('a server that cannot be asked is not refused, and it is asked again the next time', async () => {
  for (const state of ['nothing-answering', 'unrecognised', 'too-old', 'model-missing'] as const) {
    const { asked, read } = countingRead({ nimble: state });
    const check = new LocalModelCheck({ read, now: () => NOW });
    assert.equal(await check.staysHere(at(11434, 'nimble')), true, state);
    assert.equal(await check.staysHere(at(11434, 'nimble')), true, state);
    assert.equal(asked.length, 2, `${state} is not kept`);
  }
  let reads = 0;
  const throwing = new LocalModelCheck({
    read: async () => {
      reads += 1;
      throw new Error('the stand-in cannot be asked');
    },
  });
  assert.equal(await throwing.staysHere(at(11434, 'nimble')), true);
  assert.equal(await throwing.staysHere(at(11434, 'nimble')), true);
  assert.equal(reads, 2);
});

test('calls for one model at the same moment wait on one read', async () => {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  const check = new LocalModelCheck({
    read: async (input) => {
      reads += 1;
      await gate;
      return {
        state: 'ready',
        address: String(input.url),
        model: String(input.model),
        version: '0.41.0',
        minimumVersion: '0.35.0',
      };
    },
    now: () => NOW,
  });
  const together = Promise.all([1, 2, 3].map(() => check.staysHere(at(11434, 'nimble'))));
  release();
  assert.deepEqual(await together, [true, true, true]);
  assert.equal(reads, 1);
});

test('every judging call in the service goes through the checked request, never the bare one', async () => {
  const root = join(import.meta.dirname, '..', 'src');
  const files: { path: string; text: string }[] = [];
  const walk = async (folder: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = `${prefix}${entry.name}`;
      if (entry.isDirectory()) await walk(join(folder, entry.name), `${path}/`);
      else if (entry.name.endsWith('.ts') || entry.name.endsWith('.mts'))
        files.push({ path, text: await readFile(join(folder, entry.name), 'utf8') });
    }
  };
  await walk(root, '');
  const callers = (pattern: RegExp) =>
    files
      .filter(({ text }) => pattern.test(text))
      .map(({ path }) => path)
      .sort();
  // The bare request is made in the transport, for the transport, and in the one place that checks before it.
  assert.deepEqual(callers(/\bprepareJudgeTransportRequest\s*\(/u), [
    'runtime/judge-transport.ts',
    'runtime/local-judge-check.ts',
  ]);
  // A control: the three that ask a judge are found, each through the checked one.
  assert.deepEqual(callers(/\bprepareJudgeRequestHere\s*\(/u), [
    'runtime/judge-coordinator.ts',
    'runtime/judge-test.ts',
    'runtime/local-judge-check.ts',
    'runtime/workflow/judge-call.ts',
  ]);
});

// ── A gate's judge, end to end, over the real transport to a stand-in Ollama ─────────────────────────────────────

interface Asked {
  readonly method: string;
  readonly url: string;
  readonly body: string;
}

const LOCAL_MODEL = { name: 'nimble:latest', model: 'nimble:latest' };
const REMOTE_MODEL = {
  name: 'quiet:latest',
  model: 'quiet:latest',
  remote_host: 'https://models.example.com:443',
  remote_model: 'elsewhere',
};

function respond(response: ServerResponse, value: unknown): void {
  const body = JSON.stringify(value);
  response.writeHead(200, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    Connection: 'close',
  });
  response.end(body);
}

/**
 * How the stand-in behaves, which a test may change as it goes: `down` drops every connection before a byte is read, as a
 * server that has stopped; `version` is what `/api/version` says; `tagsReadable` false answers `/api/tags` with nothing it
 * can read. Every other route answers as a model that has judged, so whatever is put to it is seen.
 */
interface Behaviour {
  down: boolean;
  version: string;
  tagsReadable: boolean;
  /** Connections dropped while down: each one something that tried to reach it. */
  dropped: number;
}

async function withOllama(work: (port: number, asked: Asked[], behaviour: Behaviour) => Promise<void>): Promise<void> {
  const asked: Asked[] = [];
  const behaviour: Behaviour = { down: false, version: '0.41.0', tagsReadable: true, dropped: 0 };
  const server: Server = createServer((request: IncomingMessage, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      asked.push({
        method: request.method ?? '',
        url: request.url ?? '',
        body: Buffer.concat(chunks).toString('utf8'),
      });
      if (request.url === '/api/version') respond(response, { version: behaviour.version });
      else if (request.url === '/api/tags' && !behaviour.tagsReadable) response.socket?.destroy();
      else if (request.url === '/api/tags') respond(response, { models: [LOCAL_MODEL, REMOTE_MODEL] });
      else
        respond(response, {
          answers: { decision: { type: 'noul', noul: 0.75 } },
          model: 'nimble',
          usage: { input_tokens: 9, output_tokens: 1 },
        });
    });
  });
  server.on('connection', (socket: Socket) => {
    if (!behaviour.down) return;
    behaviour.dropped += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await work((server.address() as AddressInfo).port, asked, behaviour);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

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

const target = { targetId: 'target-local-use', version: 1, kind: 'dry-run' as const, retentionMs: 60_000 };

function judgeOn(port: number, model: string) {
  return {
    judgeId: 'judge-local-use',
    version: 1,
    kind: 'local-endpoint' as const,
    provider: 'ollama',
    model,
    endpoint: `http://127.0.0.1:${port}/v1/systemone`,
    approvedAddressSet: ['127.0.0.1'] as const,
    promptTemplate: 'ollama-noul-v1',
    protocol: 'noul' as const,
  };
}

function ruleOn(judge: ReturnType<typeof judgeOn>) {
  return {
    ruleId: 'rule-local-use',
    version: 1,
    source: {
      channel: 'gmail' as const,
      accountIds: [ACCOUNT],
      options: { channel: 'gmail' as const, labels: 'inbox' as const, includeSpamTrash: false },
    },
    event: { type: 'gmail.message.received', version: 1 },
    condition: { path: '/subject', op: 'exists' },
    agentic: {
      judge,
      question: 'Does this message ask for figures?',
      inputs: ['/subject'],
      threshold: 0.5,
      onUncertain: 'no-match' as const,
      callsPerRollingHour: 10,
      inputTokensPerRolling30Days: 10_000,
      concurrency: 1,
      maxInputTokens: 10_000,
      maxOutputTokens: 64,
    },
    mapping: { subject: { $path: '/subject' } },
    targets: [target],
    subscribers: [],
    judges: [],
    deliveryRateCap: 10,
    retention: {
      ingestMs: 60_000,
      holdMs: 60_000,
      deliveryMs: 60_000,
      dryrunMs: 60_000,
      sseReplayMs: 60_000,
      deadLetterMs: 60_000,
      decisionMetadataMs: 60_000,
    },
  };
}

/** A database with one active workflow whose gate asks this local judge, and an evaluator over the real transport. */
async function rig(port: number, model: string, check: LocalModelCheck) {
  const stateDir = await shortTempDir('events-local-use-');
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
  const judge = judgeOn(port, model);
  versions.createTarget(target);
  versions.createJudge(judge);
  versions.createJudgeKind({ id: 'judge-kind:local-endpoint', kind: 'local-endpoint', version: 1 });
  versions.createJudgeBudget({
    budgetId: 'judge-budget',
    version: 1,
    global: { callsPerRollingHour: 10, inputTokensPerRolling30Days: 10_000, concurrency: 1 },
    providers: [{ provider: 'ollama', callsPerRollingHour: 10, inputTokensPerRolling30Days: 10_000, concurrency: 1 }],
  });
  versions.createRule(ruleOn(judge));
  store.database.exec(
    `INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('judge-kind', 'local-endpoint', 1, 'kind-local-use', ${NOW}); INSERT INTO active_versions (kind, object_id, version, current_cutover_id, activated_at) VALUES ('judge-budget', 'judge-budget', 1, 'budget-local-use', ${NOW}); UPDATE rule_versions SET state = 'active', approval_id = 'approval', authorization_activation_id = 'activation', activated_at = ${NOW} WHERE rule_id = 'rule-local-use' AND version = 1;`,
  );
  const taintStore = new TaintStore(stateDir, () => new Date(NOW));
  const taint = {
    record: (input: Parameters<typeof recordEventTaint>[2]) =>
      recordEventTaint(taintStore, { ownAddresses: [], internalDomains: [] }, input),
  };
  let sequence = 0;
  const evaluator = new EventEvaluator({
    store,
    cipher,
    now: () => NOW,
    newId: () => `local-use-${++sequence}`,
    fence: async () => ({
      approvalId: 'approval',
      authorizationActivationId: 'activation',
      usedAt: 'now',
      switchGeneration: 7,
    }),
    taint,
    judgeCoordinator: new JudgeCoordinator({
      judgeAccount: async () => undefined,
      store,
      now: () => NOW,
      newId: () => `reservation-${++sequence}`,
      taint,
      transport: new JudgeTransport(),
      localModels: check,
    }),
  });
  /** One message of this account through the gate: what admitting it came to, and its decision's outcome, if any. */
  const admitOne = async (index: number): Promise<{ admitted: string; outcome: string | null }> => {
    const eventId = `${String(index).padStart(2, '0')}${'e'.repeat(30)}`;
    (
      store.database.prepare(
        `INSERT INTO ingest (event_id, installation_id, type, version, account_id, dedupe_key, occurred_at, observed_at, staged_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`,
      ) as unknown as { run(...values: unknown[]): void }
    ).run(eventId, store.installationId, 'gmail.message.received', ACCOUNT, `local-use-${index}`, NOW, NOW, NOW);
    const event = {
      ...gmailMessageReceivedV1.examples[1],
      id: eventId,
      account: { name: 'Synthetic', id: ACCOUNT, channel: 'gmail' as const },
      subject: SUBJECT,
      from: { address: 'sender@example.test', name: 'Synthetic Sender' },
    };
    const admitted = await evaluator.admit({ event, eventId, ruleId: 'rule-local-use', ruleVersion: 1, stagedAt: NOW });
    const decision = store.database.prepare('SELECT outcome FROM decisions WHERE event_id = ?').get(eventId) as
      | { outcome: string }
      | undefined;
    return { admitted: String(admitted), outcome: decision?.outcome ?? null };
  };
  /** One message of this account through the gate, decided there: its decision's outcome. */
  const judgeOne = async (index: number): Promise<string> => {
    const { admitted, outcome } = await admitOne(index);
    assert.equal(admitted, 'terminal');
    assert.ok(outcome !== null, 'a terminal admit records a decision');
    return outcome;
  };
  const count = (table: 'judge_budget_reservations' | 'deliveries') =>
    (store.database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;
  const close = async () => {
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  };
  return { admitOne, judgeOne, count, close };
}

const posts = (asked: readonly Asked[]) => asked.filter(({ method }) => method === 'POST');
const carriesTheCase = (asked: readonly Asked[]) =>
  asked.filter(({ url, body }) => `${url} ${body}`.includes('quarterly figures'));

test(
  'a model the server runs elsewhere is sent no case: no question reaches it, and the gate closes as no-match',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withOllama(async (port, asked) => {
      const setup = await rig(port, 'quiet', new LocalModelCheck());
      try {
        assert.equal(await setup.judgeOne(1), 'no-match');
        assert.equal(await setup.judgeOne(2), 'no-match');
        assert.deepEqual(
          asked.map(({ method, url }) => `${method} ${url}`),
          ['GET /api/version', 'GET /api/tags', 'GET /api/version', 'GET /api/tags'],
          'the server was asked each time, as a refusal is never kept, and put no question',
        );
        assert.deepEqual(carriesTheCase(asked), [], 'nothing it received carries the message');
        assert.equal(setup.count('judge_budget_reservations'), 0, 'closed before a reservation, so nothing is charged');
        assert.equal(setup.count('deliveries'), 0);
      } finally {
        await setup.close();
      }
    }),
);

test(
  'a model on this Mac is judged as before, its server asked once for the window, and asked again after it',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withOllama(async (port, asked) => {
      let now = NOW;
      const setup = await rig(port, 'nimble', new LocalModelCheck({ now: () => now }));
      try {
        assert.equal(await setup.judgeOne(1), 'matched');
        assert.equal(await setup.judgeOne(2), 'matched');
        assert.equal(asked.filter(({ url }) => url === '/api/tags').length, 1, 'asked once inside ten minutes');
        assert.equal(posts(asked).length, 2, 'and each message judged');
        assert.equal(carriesTheCase(asked).length, 2, 'the control: the message does reach a model on this Mac');
        now += LOCAL_MODEL_READY_MS;
        assert.equal(await setup.judgeOne(3), 'matched');
        assert.equal(asked.filter(({ url }) => url === '/api/tags').length, 2, 'ten minutes on, asked again');
        assert.equal(posts(asked).length, 3);
      } finally {
        await setup.close();
      }
    }),
);

// ── What the review left open: a server down at approval, and a server too old for decision models ─────────────────

test(
  'a server down when the workflow was approved is sent nothing while down, and asked again once it is up: a model it then runs elsewhere is sent no case',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withOllama(async (port, asked, behaviour) => {
      behaviour.down = true;
      const rule = ruleOn(judgeOn(port, 'quiet')) as never;
      // At approval: a server that can't be asked doesn't refuse, and the approval says nothing checked it.
      await assertLocalJudgesStayHere(rule);
      assert.deepEqual(await localJudgesNotChecked(rule), [{ address: `http://127.0.0.1:${port}`, model: 'quiet' }]);
      const setup = await rig(port, 'quiet', new LocalModelCheck());
      try {
        const droppedBefore = behaviour.dropped;
        await setup.admitOne(1);
        assert.ok(
          behaviour.dropped - droppedBefore >= 2,
          'the control: the status read and the judging call both tried to reach it while it was down',
        );
        assert.deepEqual(asked, [], 'and it read nothing: no request, so no field of the message');
        assert.deepEqual(carriesTheCase(asked), []);
        // Up again, running the model elsewhere: "nothing answering" was never kept, so it is asked before anything goes.
        behaviour.down = false;
        assert.equal(await setup.judgeOne(2), 'no-match');
        assert.deepEqual(
          asked.map(({ method, url }) => `${method} ${url}`),
          ['GET /api/version', 'GET /api/tags'],
          'asked, and put no question',
        );
        assert.deepEqual(carriesTheCase(asked), [], 'nothing it received carries the message');
        assert.equal(setup.count('deliveries'), 0);
      } finally {
        await setup.close();
      }
    }),
);

test(
  'a server older than decision models need is still read for where the model runs: one it runs elsewhere is sent no case',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withOllama(async (port, asked, behaviour) => {
      behaviour.version = '0.34.9';
      const setup = await rig(port, 'quiet', new LocalModelCheck());
      try {
        assert.equal(await setup.judgeOne(1), 'no-match');
        assert.deepEqual(
          asked.map(({ method, url }) => `${method} ${url}`),
          ['GET /api/version', 'GET /api/tags'],
          'its model list was read, old as it is, and no question was put',
        );
        assert.deepEqual(carriesTheCase(asked), []);
        assert.equal(setup.count('judge_budget_reservations'), 0);
      } finally {
        await setup.close();
      }
    }),
);

test(
  'a server too old for decision models whose model list can’t be read is not passed as checked: approval says nothing checked it',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withOllama(async (port, asked, behaviour) => {
      behaviour.version = '0.34.9';
      behaviour.tagsReadable = false;
      const rule = ruleOn(judgeOn(port, 'quiet')) as never;
      // As for any server that can't be asked where the model runs: not refused, and said so, never "Nothing leaves it".
      await assertLocalJudgesStayHere(rule);
      assert.deepEqual(await localJudgesNotChecked(rule), [{ address: `http://127.0.0.1:${port}`, model: 'quiet' }]);
      assert.ok(
        asked.some(({ url }) => url === '/api/tags'),
        'the control: its model list was asked for, and could not be read',
      );
    }),
);
