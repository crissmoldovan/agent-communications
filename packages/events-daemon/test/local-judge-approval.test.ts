import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { createServer as createTcpServer } from 'node:net';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CommsError, type DesktopOrigin } from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { run } from '../src/cli/program.ts';
import {
  assertLocalJudgeDocumentStaysHere,
  assertLocalJudgesStayHere,
  type LocalModelState,
  localJudgesNotChecked,
  localModelRemote,
  type readLocalModelStatus,
} from '../src/runtime/local-model-status.ts';
import { ACCOUNT, type LaneHarness, readDatabase, withLaneOwner } from './support/lane-harness.ts';
import { WINDOWS_SKIP } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * A local judge is described as staying on this Mac, and its model's name can't show that: the local server may run a plain
 * name somewhere else (keys review, finding 5). So approval asks the server, beside its other checks. Every server here is a
 * stand-in on loopback.
 */

const LOCAL_MODEL = { name: 'nimble:latest', model: 'nimble:latest' };
const REMOTE_MODEL = {
  name: 'quiet:latest',
  model: 'quiet:latest',
  remote_host: 'https://models.example.com:443',
  remote_model: 'elsewhere',
};

function respond(response: ServerResponse, value: unknown): void {
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(value));
}

/** What the stand-in lists at `/api/tags`; a test may change it, as a server may start running a model elsewhere. */
interface Tags {
  models: readonly object[];
}

async function withOllama(
  work: (url: string, asked: string[], tags: Tags) => Promise<void>,
  version = '0.41.0',
): Promise<void> {
  const asked: string[] = [];
  const tags: Tags = { models: [LOCAL_MODEL, REMOTE_MODEL] };
  const server: Server = createServer((request: IncomingMessage, response) => {
    request.resume();
    request.on('end', () => {
      asked.push(request.url ?? '');
      if (request.url === '/api/version') respond(response, { version });
      else if (request.url === '/api/tags') respond(response, { models: tags.models });
      else respond(response, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked, tags);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const judgeOn = (url: string, model: string, judgeId = 'local-one') => ({
  judgeId,
  version: 1,
  kind: 'local-endpoint',
  provider: 'ollama',
  model,
  endpoint: `${url}/v1/systemone`,
  approvedAddressSet: ['127.0.0.1'],
  promptTemplate: 'ollama-noul-v1',
  protocol: 'noul',
});

const target = { targetId: 'dry-one', version: 1, kind: 'dry-run', retentionMs: 86_400_000 };
const documentWith = (judge: ReturnType<typeof judgeOn>) => ({
  ruleId: 'david-by-mail',
  version: 1,
  source: {
    channel: 'gmail',
    accountIds: [ACCOUNT],
    options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
  },
  event: { type: 'gmail.message.received', version: 1 },
  condition: { path: '/subject', op: 'exists' },
  agentic: {
    judge,
    question: 'Does this need attention?',
    inputs: ['/subject'],
    threshold: 0.5,
    onUncertain: 'no-match',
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
    ingestMs: 86_400_000,
    holdMs: 86_400_000,
    deliveryMs: 86_400_000,
    dryrunMs: 86_400_000,
    sseReplayMs: 86_400_000,
    deadLetterMs: 86_400_000,
    decisionMetadataMs: 86_400_000,
  },
});

const prepare = async (harness: LaneHarness, judge: ReturnType<typeof judgeOn>, afterAdd = () => {}) => {
  // The kind on, as the person's `judge setup` turns it on: it says nothing about the model this workflow names.
  await runAsPerson(harness, [
    'judge',
    'setup',
    'local-endpoint',
    '--url',
    judge.endpoint.slice(0, -'/v1/systemone'.length),
    '--model',
    'nimble',
  ]);
  await harness.control.request('addJudge', { document: judge });
  afterAdd();
  await harness.control.request('target-add', { document: target, tenant: 'events' });
  await harness.control.request('rule-create', { document: documentWith(judge) });
  const { approvalId } = (await harness.control.request('rule-enable', { ruleId: 'david-by-mail', version: 1 })) as {
    approvalId: string;
  };
  const { digest } = readDatabase(
    harness.stateDir,
    (database) =>
      database.prepare('SELECT digest FROM activation_intents WHERE approval_id = ?').get(approvalId) as {
        digest: string;
      },
  );
  return { approvalId, digest };
};

const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: 'com.cueplusplus.agentcomms',
});

async function runAsPerson(harness: LaneHarness, argv: readonly string[]): Promise<string> {
  const stdin = Object.assign(new PassThrough(), { isTTY: false });
  stdin.end('');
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
  const code = await run(['--state-dir', harness.stateDir, '--config-dir', harness.configDir, ...argv], {
    streams: { stdin, stdout, stderr },
    env: { HOME: join(harness.configDir, '..'), PATH: '' },
    desktopOrigin: ATTESTED,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(code, 0, err);
  return out;
}

const approvalViewAtTerminal = (harness: LaneHarness, approvalId: string, digest: string): Promise<string> =>
  runAsPerson(harness, ['approval', 'view', approvalId, '--digest', digest]);

const pending = (harness: LaneHarness): number =>
  readDatabase(
    harness.stateDir,
    (database) =>
      (database.prepare("SELECT COUNT(*) AS n FROM activation_intents WHERE status = 'pending'").get() as { n: number })
        .n,
  );

test(
  'a model the local server starts running elsewhere after the judge was added is refused at approval, and nothing was sent to it',
  { skip: WINDOWS_SKIP },
  () =>
    withOllama(async (url, asked, tags) => {
      // On this Mac when the judge is added, which asks too; elsewhere by the time the workflow is approved.
      tags.models = [LOCAL_MODEL, { name: 'quiet:latest', model: 'quiet:latest' }];
      const elsewhere = () => {
        tags.models = [LOCAL_MODEL, REMOTE_MODEL];
      };
      await withLaneOwner(async (harness) => {
        await assert.rejects(prepare(harness, judgeOn(url, 'quiet'), elsewhere), (error: unknown) => {
          assert.ok(error instanceof CommsError);
          assert.equal(error.code, 'CONFIG');
          assert.deepEqual(error.details, { reason: 'LOCAL_MODEL_REMOTE' });
          assert.doesNotMatch(error.message, /models\.example\.com|elsewhere/u, 'it says nothing the server said');
          return true;
        });
        assert.equal(pending(harness), 0, 'no approval is waiting');
        assert.ok(asked.includes('/api/tags'), 'it asked the server');
        assert.ok(!asked.includes('/v1/systemone'), 'and put no question to the model');
      });
    }),
);

test('a model on this Mac is approved as before, and the approval says nothing extra', { skip: WINDOWS_SKIP }, () =>
  withOllama(async (url) => {
    await withLaneOwner(async (harness) => {
      const prepared = await prepare(harness, judgeOn(url, 'nimble'));
      assert.equal(pending(harness), 1);
      const view = await approvalViewAtTerminal(harness, prepared.approvalId, prepared.digest);
      assert.doesNotMatch(view, /not checked|did not answer/u);
    });
  }),
);

test('a server that can’t be reached is said to be so: not refused, not passed as fine, and no long wait', {
  skip: WINDOWS_SKIP,
}, async () => {
  // Accepts and never answers: the slowest thing a server can do here.
  const sockets: Socket[] = [];
  const silent = createTcpServer((socket) => {
    sockets.push(socket);
  });
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(silent.address() as AddressInfo).port}`;
  try {
    await withLaneOwner(async (harness) => {
      const started = Date.now();
      const prepared = await prepare(harness, judgeOn(url, 'nimble'));
      assert.ok(Date.now() - started < 30_000, 'bounded by the status read’s own deadline, on a loaded Mac too');
      assert.equal(pending(harness), 1, 'the person can still decide');
      const view = await approvalViewAtTerminal(harness, prepared.approvalId, prepared.digest);
      assert.match(view, new RegExp(`The model server at ${url} did not answer`, 'u'));
      assert.match(view, /nothing checked that it runs nimble on this Mac/u);
    });
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => silent.close(resolve));
  }
});

test('every local judge of a flow is asked, each address and model once, and at the same time', async () => {
  await withOllama(async (url, asked) => {
    // Only as much of a rule as the check reads: the gate's judge, and a flow step's.
    const rule = {
      agentic: { judge: judgeOn(url, 'nimble') },
      flow: { steps: { first: { kind: 'judge', ask: { judge: judgeOn(url, 'quiet', 'local-two') } } } },
    } as never;
    await assert.rejects(assertLocalJudgesStayHere(rule), { code: 'CONFIG' });
    assert.deepEqual(await localJudgesNotChecked(rule), []);
    assert.ok(asked.filter((path) => path === '/api/tags').length >= 2, 'the flow’s judge is asked too');
  });
});

/** A status read that says `state` and records what it was asked, for the add's own check, with no server at all. */
function standInRead(state: LocalModelState, asked: unknown[]): typeof readLocalModelStatus {
  return async (input) => {
    asked.push(input);
    return {
      state,
      address: String(input.url),
      model: String(input.model),
      version: '0.41.0',
      minimumVersion: '0.35.0',
    };
  };
}

const HOSTED_JUDGE = {
  judgeId: 'jev',
  version: 1,
  kind: 'typesafe',
  provider: 'typesafe',
  model: 'jev-1.13.0',
  endpoint: 'https://api.typesafe.ai/v1/systemone',
  promptTemplate: 'typesafe-jev-noul-v1',
  protocol: 'noul',
};

test('a judge’s add asks the server as setup does: a model it runs elsewhere is refused in setup’s words, nothing else is', async () => {
  const asked: unknown[] = [];
  const local = judgeOn('http://127.0.0.1:11434', 'quiet');
  await assert.rejects(
    assertLocalJudgeDocumentStaysHere(local, standInRead('model-remote', asked)),
    (error: unknown) => {
      assert.ok(error instanceof CommsError);
      assert.equal(error.code, 'CONFIG');
      assert.deepEqual(error.details, { reason: 'LOCAL_MODEL_REMOTE' });
      assert.equal(error.message, localModelRemote('quiet').message);
      return true;
    },
  );
  assert.deepEqual(asked, [{ url: 'http://127.0.0.1:11434', model: 'quiet' }], 'its address and its model, once');
  // A server that cannot be asked, or that says anything else, does not stop the add: approval asks again.
  for (const state of ['ready', 'nothing-answering', 'unrecognised', 'too-old', 'model-missing'] as const)
    await assertLocalJudgeDocumentStaysHere(local, standInRead(state, asked));
  await assertLocalJudgeDocumentStaysHere(local, async () => {
    throw new Error('the stand-in cannot be asked');
  });
  // A hosted judge, and a document that is no judge at all, ask nothing: the version store refuses the second itself.
  asked.length = 0;
  await assertLocalJudgeDocumentStaysHere(HOSTED_JUDGE, standInRead('model-remote', asked));
  await assertLocalJudgeDocumentStaysHere({ ...local, endpoint: 'not a url' }, standInRead('model-remote', asked));
  assert.deepEqual(asked, []);
});

test(
  'a judge’s add and update ask the server: one it runs elsewhere is refused before it is stored, over the control',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withOllama(async (url, asked) => {
      await withLaneOwner(async (harness) => {
        const refusedAsRemote = (error: unknown) => {
          assert.ok(error instanceof CommsError);
          assert.equal(error.code, 'CONFIG');
          assert.deepEqual(error.details, { reason: 'LOCAL_MODEL_REMOTE' });
          return true;
        };
        await assert.rejects(harness.control.request('addJudge', { document: judgeOn(url, 'quiet') }), refusedAsRemote);
        assert.deepEqual(await harness.control.request('judgesList', {}), [], 'nothing was stored');
        assert.ok(asked.includes('/api/tags'), 'it asked the server');
        await harness.control.request('addJudge', { document: judgeOn(url, 'nimble') });
        await assert.rejects(
          harness.control.request('updateJudge', { document: { ...judgeOn(url, 'quiet'), version: 2 } }),
          refusedAsRemote,
        );
        const listed = (await harness.control.request('judgesList', {})) as { version: number; model: string }[];
        assert.deepEqual(
          listed.map(({ version, model }) => ({ version, model })),
          [{ version: 1, model: 'nimble' }],
        );
        // Where nothing answers, the add goes ahead, as setup and approval do.
        const closed = createTcpServer();
        await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
        const nowhere = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
        await new Promise((resolve) => closed.close(resolve));
        await harness.control.request('addJudge', { document: judgeOn(nowhere, 'quiet', 'local-two') });
        assert.ok(!asked.includes('/v1/systemone'), 'and no question was put to a model');
      });
    }),
);
