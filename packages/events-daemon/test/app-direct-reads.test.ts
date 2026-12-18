import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CommsError, ERROR_REGISTRY, escapeForDisplay, isDangerous } from '@agentcomms/core';
import { run } from '../src/cli/program.ts';
import { EventControlClient, requestControl } from '../src/control/client.ts';
import { verifyPrivateSocketDirectory } from '../src/control/endpoint.ts';
import { newInstanceRecord, readInstance, writeInstance } from '../src/control/instance.ts';
import { startControlServer } from '../src/control/server.ts';
import { OWNER_CONTROL_WIRE_OPERATIONS } from '../src/runtime/control-operation-registry.ts';
import { ensureEventPaths, ensureEventSocketDirectory, eventPaths } from '../src/runtime/paths.ts';
import { VERSION } from '../src/version.ts';
import { sseSubscriber } from './support/events-owner.ts';
import { FAKE_LINEAR_KEY, FAKE_TEAM, startFakeLinear } from './support/fake-linear.ts';
import { deliver, dryRun, lane, RULE, setUp, withLaneOwner } from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

/**
 * The reads the desktop app asks the running event service for itself (design 2026-11-15-app-reads-from-service, R1 and
 * R3). The app sends each row's `operation` with its `args` (`apps/desktop/src-tauri/src/direct_reads.rs`, which reads
 * the same file); these tests hold that to what the events CLI does for the row's `words`: it sends that one request
 * and prints its reply's data unchanged, or its failure as the app shows it; and a real owner with something in every
 * list answers the row the same to the CLI, to the app and to the person's own origin.
 */

interface Row {
  readonly call: { readonly kind: string };
  readonly words: readonly string[];
  readonly operation: string;
  readonly args: Record<string, unknown>;
}

interface Table {
  readonly checkedAgainst: string;
  readonly reads: readonly Row[];
  readonly exits: Readonly<Record<string, number>>;
  readonly dangerous: readonly (readonly [number, number])[];
}

async function table(): Promise<Table> {
  return JSON.parse(
    await readFile(join(import.meta.dirname, '../../../apps/desktop/direct-reads.json'), 'utf8'),
  ) as Table;
}

interface Folders {
  readonly stateDir: string;
  readonly configDir: string;
  readonly dataDir: string;
  readonly secretsDir: string;
}

/** The row's command as the app runs it: its words, `--json`, then the four folder pins (`runner::argv`). */
async function cli(pinned: Folders, words: readonly string[]): Promise<{ code: number; out: string; err: string }> {
  const stdin = Object.assign(new PassThrough(), { isTTY: false });
  stdin.end();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = '';
  let err = '';
  stdout.on('data', (chunk) => {
    out += chunk;
  });
  stderr.on('data', (chunk) => {
    err += chunk;
  });
  const code = await run(
    [
      ...words,
      '--json',
      '--config-dir',
      pinned.configDir,
      '--state-dir',
      pinned.stateDir,
      '--data-dir',
      pinned.dataDir,
      '--secrets-dir',
      pinned.secretsDir,
    ],
    {
      env: {},
      streams: {
        stdin,
        stdout: Object.assign(stdout, { isTTY: false }),
        stderr: Object.assign(stderr, { isTTY: false }),
      },
    },
  );
  await new Promise((resolve) => setImmediate(resolve));
  return { code, out, err };
}

test('APP-DIRECT-R1: the table names each call once, each wire is a desktop call, and it holds to core and this release', async () => {
  const { reads, exits, checkedAgainst, dangerous } = await table();
  assert.ok(reads.length > 0);
  assert.deepEqual(
    exits,
    Object.fromEntries(Object.entries(ERROR_REGISTRY).map(([code, spec]) => [code, spec.exit])),
    'a failure the service gives comes with the exit the CLI ends with',
  );
  const wires = new Map(OWNER_CONTROL_WIRE_OPERATIONS.map((entry) => [entry.wireOperation as string, entry]));
  for (const row of reads) assert.equal(wires.get(row.operation)?.desktopCallable, true, row.operation);
  assert.equal(new Set(reads.map((row) => JSON.stringify(row.call))).size, reads.length);
  // The rows were checked against this release: a later one has them checked again, and the table says so.
  assert.equal(
    VERSION.split(/[-+]/u)[0]?.split('.').slice(0, 2).join('.'),
    checkedAgainst,
    `the events service is ${VERSION}: check every row against it, then set checkedAgainst`,
  );
  // The app writes a failure's words as the CLI does: every character core calls dangerous, and only those.
  for (let point = 0; point <= 0x10ffff; point += 1) {
    const inTable = dangerous.some(([from, to]) => point >= from && point <= to);
    if (inTable !== isDangerous(point))
      assert.fail(`U+${point.toString(16)}: in the table ${inTable}, core ${!inTable}`);
  }
});

test('APP-DIRECT-R1: each row’s command sends that one request, prints its reply’s data unchanged, and shows its failure', {
  skip: WINDOWS_SKIP,
}, async () => {
  const { reads, exits } = await table();
  const root = await shortTempDir('aev-direct-thin-');
  const pinned = {
    stateDir: join(root, 'state'),
    configDir: join(root, 'config'),
    dataDir: join(root, 'data'),
    secretsDir: join(root, 'secrets'),
  };
  // A reply no real wire gives: the CLI can only print it if it passes the data through. The bidi override is written
  // as its escape, and reads back as itself.
  const answer = (operation: string) => ({
    answeredBy: 'a fake event service',
    operation,
    nested: [1, 'two', null, { three: true }],
    text: 'caf\u00e9 \u202e',
  });
  // A failure whose words hold an escape sequence and a bidi override, as a service might report what it was given.
  const MESSAGE = 'the event service is busy \u001b[2J';
  const HINT = 'Try again \u202ein a moment.';
  let failing = false;
  const seen: { operation: string; args: Record<string, unknown>; origin: string }[] = [];
  try {
    const paths = await ensureEventPaths(eventPaths(pinned.stateDir));
    await ensureEventSocketDirectory(paths);
    const token = randomBytes(32).toString('hex');
    await writeFile(paths.controlToken, `${token}\n`, { mode: 0o600 });
    const server = await startControlServer({
      endpoint: paths.controlSocket,
      token,
      verifyEndpoint: () => verifyPrivateSocketDirectory(paths),
      handle: async (request) => {
        seen.push({ operation: request.operation, args: request.args, origin: request.origin });
        if (failing) throw new CommsError('TRANSIENT', MESSAGE, { hint: HINT });
        return answer(request.operation);
      },
    });
    try {
      await chmod(paths.controlSocket, 0o600);
      await writeInstance(paths, newInstanceRecord(paths.controlSocket, token));
      for (const row of reads) {
        const command = row.words.join(' ');
        failing = false;
        seen.length = 0;
        const printed = await cli(pinned, row.words);
        assert.equal(printed.code, 0, `${command}: ${printed.err}`);
        assert.deepEqual(seen, [{ operation: row.operation, args: row.args, origin: 'events-cli' }], command);
        assert.deepEqual(JSON.parse(printed.out), answer(row.operation), command);
        // The same request failing: the CLI ends with the exit the table gives the code, and writes the words escaped,
        // which is what the app shows (direct_reads.rs `answered`, whose tests hold the same two escapes).
        failing = true;
        const failed = await cli(pinned, row.words);
        assert.equal(failed.code, exits.TRANSIENT, command);
        assert.equal(failed.out, '', command);
        assert.equal(failed.err, `${escapeForDisplay(MESSAGE)}\n${escapeForDisplay(HINT)}\n`, command);
      }
      assert.equal(escapeForDisplay(MESSAGE), 'the event service is busy <U+001B>[2J');
      assert.equal(escapeForDisplay(HINT), 'Try again <U+202E>in a moment.');
    } finally {
      await server.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

/** TypeSafe's hosted Jev, as the README's `judge.json` has it. */
const JEV = {
  judgeId: 'jev',
  version: 1,
  kind: 'typesafe',
  provider: 'typesafe',
  model: 'jev-1.13.0',
  endpoint: 'https://api.typesafe.ai/v1/systemone',
  promptTemplate: 'typesafe-jev-noul-v1',
  protocol: 'noul',
} as const;

/** The client names a row is asked as: the CLI's, the app's, and the person's own attested origin. */
const CLIENTS = ['events-cli', 'desktop-app', 'person-setup:desktop-app'] as const;

function listOf(value: unknown, key?: string): readonly unknown[] {
  const list = key === undefined ? value : (value as Record<string, unknown> | null)?.[key];
  assert.ok(Array.isArray(list), `${key ?? 'the reply'} is a list`);
  return list;
}

/** What each row's answer must hold for the comparison to mean something: nothing compared is empty. */
const FILLED: Readonly<Record<string, (data: unknown) => boolean>> = {
  status: (data) => (data as { owner?: unknown }).owner === 'running',
  'rules-list': (data) => JSON.stringify(listOf(data)).includes(RULE),
  deliveriesList: (data) => listOf(data).length > 0,
  'targets-list': (data) => listOf(data).length >= 2,
  subscribersList: (data) => listOf(data).length > 0,
  'workflow-events-list': (data) => JSON.stringify(data).length > 2,
  judgesList: (data) => listOf(data).some((judge) => (judge as { judgeId?: unknown }).judgeId === JEV.judgeId),
  judgeKindsList: (data) => listOf(data).length > 0,
  judgeModelStatus: (data) => typeof data === 'object' && data !== null && Object.keys(data).length > 0,
  'provider-list': (data) => listOf(data, 'providers').length > 0,
  'queue-counts': (data) => ((data as { open?: unknown }).open as number) > 0,
  'lane-list': (data) => listOf(data, 'lanes').length > 0,
  'ai-accounts-list': (data) => listOf(data, 'accounts').length > 0,
  'linear-connections-list': (data) => listOf(data, 'connections').length > 0,
};

test('APP-DIRECT-R3: a real owner with something in every list answers each row the same to the CLI, the app and the person', {
  skip: WINDOWS_SKIP,
}, async () => {
  const { reads } = await table();
  assert.deepEqual(Object.keys(FILLED).sort(), reads.map((row) => row.operation).sort(), 'every row is held filled');
  const root = await shortTempDir('aev-direct-same-');
  // The owner's own core reads these for the folders no option pins, so nothing it opens is in a real home.
  const names = ['AGENT_COMMS_CONFIG_DIR', 'AGENT_COMMS_DATA_DIR'] as const;
  const saved = names.map((name) => [name, process.env[name]] as const);
  process.env.AGENT_COMMS_CONFIG_DIR = join(root, 'env-config');
  process.env.AGENT_COMMS_DATA_DIR = join(root, 'data');
  const fake = await startFakeLinear();
  try {
    await mkdir(join(root, 'data'), { recursive: true });
    await withLaneOwner(
      async (harness) => {
        const pinned: Folders = {
          stateDir: harness.stateDir,
          configDir: harness.configDir,
          dataDir: join(root, 'data'),
          secretsDir: join(root, 'secrets'),
        };
        // A lane and a dry-run target, a workflow that sends to both, switched on, and one mail through it: rules,
        // targets, deliveries, the queue and a lane.
        await setUp(harness, [lane(1), dryRun]);
        await deliver(harness, 'Direct reads: one mail through the workflow');
        await harness.control.request('addSubscriber', {
          document: sseSubscriber({ subscriberId: 'direct-reads-stream' }),
          tenant: 'events',
        });
        await harness.control.request('addJudge', { document: JEV });
        // A Linear connection, which only the person makes, against the loopback fake of Linear.
        await new EventControlClient({ stateDir: harness.stateDir, clientName: 'person-setup:terminal' }).request(
          'linear-connection-add',
          { tenant: 'events', name: 'example-north', teamIds: [FAKE_TEAM.id], hidden: FAKE_LINEAR_KEY },
        );
        const paths = eventPaths(harness.stateDir);
        const record = await readInstance(paths);
        assert.ok(record, 'the owner wrote its instance record');
        const token = (await readFile(paths.controlToken, 'utf8')).trim();
        const as = (client: string, operation: string, args: Record<string, unknown>) =>
          requestControl(record, token, client, operation, args);
        for (const row of reads) {
          const command = row.words.join(' ');
          const answers: unknown[] = [];
          for (const client of CLIENTS) answers.push(await as(client, row.operation, row.args));
          for (const [index, answer] of answers.entries())
            assert.deepEqual(answer, answers[0], `${command}: ${CLIENTS[index]} is answered as events-cli is`);
          assert.ok(
            FILLED[row.operation]?.(answers[0]),
            `${command} has something in it: ${JSON.stringify(answers[0])}`,
          );
          const printed = await cli(pinned, row.words);
          assert.equal(printed.code, 0, `${command}: ${printed.err}`);
          // The app reads a reply with no data as the CLI prints it: null.
          assert.deepEqual(JSON.parse(printed.out), answers[0] ?? null, command);
        }
        // A request a row's wire refuses is refused the same, whoever asks.
        for (const client of CLIENTS) {
          await assert.rejects(as(client, 'rules-list', { removed: 'yes' }), (error: unknown) => {
            assert.ok(error instanceof CommsError, client);
            assert.equal(error.code, 'USAGE', client);
            assert.equal(error.message, 'removed is true or false', client);
            return true;
          });
        }
      },
      { linearClient: fake.clientOptions(), dataDir: join(root, 'data') },
    );
  } finally {
    await fake.close();
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  }
});
