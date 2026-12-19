import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { afterEach, test } from 'node:test';
import { type AppOriginCheck, DESKTOP_RELEASE_IDENTIFIER, type DesktopOrigin, EXIT_CODES } from '@agentcomms/core';
import { openFlowStore } from '../src/auth/flow.ts';
import { run } from '../src/cli/program.ts';
import { slackHandoffs } from './support/handoffs.ts';
import { type Harness, newHarness } from './support/harness.ts';
import { LISTENER_COMMAND, stopListeners } from './support/listener.ts';
import { newOrganisationHarness } from './support/organisation.ts';

/*
 * The desktop app's own approval in Slack's CLI (screens rework §9): `--app-approval <id>`, as core's commands take it.
 * The app prepares the change with `--json` and no terminal, shows its preview, and on the person's press runs the same
 * command with the approval it was given: on macOS only when the app itself started the command (core's
 * `desktopAppOrigin`), which these tests hand in, since a test is never the signed app. Refused where nothing attests
 * the app, to an agent's shell, beside `--approval`, and on a finish. Nothing here posts: every workspace is made up,
 * and Slack is the harness's own fake.
 */

const ATTESTED: AppOriginCheck = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: DESKTOP_RELEASE_IDENTIFIER,
});
const UNATTESTED: AppOriginCheck = async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'unattested-platform' });

interface Envelope {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { code: string; message: string; hint?: string; details?: Record<string, unknown> };
}

/** The CLI as the app runs it: `--json`, no terminal, no agent's marker; the origin handed in. */
async function cli(
  harness: Harness,
  argv: readonly string[],
  options: { appOrigin?: AppOriginCheck; env?: NodeJS.ProcessEnv } = {},
): Promise<{ code: number; envelope: Envelope; stdout: string }> {
  let stdout = '';
  const out = new PassThrough();
  out.on('data', (chunk) => {
    stdout += String(chunk);
  });
  const code = await run(['--json', ...argv], {
    core: harness.core,
    env: { ...harness.env, ...options.env },
    exchange: (params) => harness.exchange(params),
    streams: {
      stdout: Object.assign(out, { isTTY: false }),
      stderr: Object.assign(new PassThrough(), { isTTY: false }),
      stdin: Object.assign(new PassThrough(), { isTTY: false }),
    },
    openBrowser: () => {
      throw new Error('the CLI opened a browser itself');
    },
    probe: (input, init) => harness.probe(input, init),
    platform: 'darwin',
    listenerCommand: LISTENER_COMMAND,
    ...(options.appOrigin === undefined ? {} : { appOrigin: options.appOrigin }),
  });
  return { code, stdout, envelope: JSON.parse(stdout) as Envelope };
}

function pendingApproval(run: { code: number; envelope: Envelope; stdout: string }): string {
  assert.equal(run.code, EXIT_CODES.APPROVAL, run.stdout);
  assert.equal(run.envelope.error?.code, 'APPROVAL_PENDING', run.stdout);
  return String(run.envelope.error?.details?.approvalId);
}

async function approvedVia(harness: Harness, approvalId: string): Promise<string | undefined> {
  const record = (await harness.core.approvals.list()).find(
    (one) => one.form === 'v2' && one.record.approvalId === approvalId,
  );
  assert.ok(record, `approval ${approvalId} is there`);
  return record.form === 'v2' ? record.record.approvedVia : undefined;
}

/** A started sign-in's listener, stopped when the test ends: `--start` leaves one holding a port for ten minutes. */
let strays: number[] = [];
afterEach(async () => {
  const started = strays;
  strays = [];
  await stopListeners(started);
});

async function keepListener(harness: Harness, flowId: string): Promise<void> {
  const flow = await openFlowStore(
    harness.core.paths.stateDir,
    () => new Date(),
    slackHandoffs(harness.core.paths),
  ).peek(flowId);
  if (flow?.listenerPid) strays.push(flow.listenerPid);
}

let nextPort = 43_100;

test('a workspace that sends is connected from the app once the person approved it there, and the CLI opens nothing', async () => {
  const harness = await newOrganisationHarness({ port: nextPort++, readAppId: 'A0READ', sendAppId: 'A0SEND' });
  const words = ['workspace', 'add', 'rgc/slack', '--mode', 'send', '--start', '--no-browser'];
  const approvalId = pendingApproval(await cli(harness, words));
  const started = await cli(harness, [...words, '--app-approval', approvalId], { appOrigin: ATTESTED });
  assert.equal(started.code, EXIT_CODES.OK, started.stdout);
  const flowId = String(started.envelope.data?.flowId);
  await keepListener(harness, flowId);
  assert.match(String(started.envelope.data?.authUrl), /^https:\/\/slack\.com\/oauth\/v2\/authorize\?/);
  assert.equal(await approvedVia(harness, approvalId), 'app');
});

test("the app's approval of a sign-in is refused where nothing attests the app and to an agent, and never on a finish", async () => {
  const harness = await newOrganisationHarness({ port: nextPort++, readAppId: 'A0READ', sendAppId: 'A0SEND' });
  const words = ['workspace', 'add', 'rgc/slack', '--mode', 'send', '--start', '--no-browser'];
  for (const [origin, env] of [
    [UNATTESTED, {}],
    [ATTESTED, { CLAUDECODE: '1' }],
  ] as const) {
    const approvalId = pendingApproval(await cli(harness, words));
    const refused = await cli(harness, [...words, '--app-approval', approvalId], { appOrigin: origin, env });
    assert.equal(refused.code, EXIT_CODES.APPROVAL, refused.stdout);
    assert.equal(refused.envelope.error?.code, 'APPROVAL_REQUIRED');
    assert.notEqual(await approvedVia(harness, approvalId), 'app');
  }
  const finish = await cli(
    harness,
    [
      'workspace',
      'add',
      'rgc/slack',
      '--finish',
      'sfl_AAAAAAAAAAAAAAAAAAAAAA',
      '--app-approval',
      'ap_00000000000000000000000000',
    ],
    { appOrigin: ATTESTED },
  );
  assert.equal(finish.code, EXIT_CODES.USAGE, finish.stdout);
  assert.match(finish.envelope.error?.message ?? '', /--finish collects a sign-in already started/);
});

test('a looser policy is made from the app once approved there; a tighter one, and a report, take no approval', async () => {
  const harness = await newHarness();
  await harness.addWorkspace({ alias: 'acme' });
  const tighter = await cli(harness, ['workspace', 'policy', 'acme', '--send', 'never', '--change', 'confirm']);
  assert.equal(tighter.code, EXIT_CODES.OK, tighter.stdout);
  for (const words of [
    ['workspace', 'policy', 'acme', '--send', 'chat'],
    ['workspace', 'policy', 'acme', '--change', 'chat'],
  ]) {
    const approvalId = pendingApproval(await cli(harness, words));
    const made = await cli(harness, [...words, '--app-approval', approvalId], { appOrigin: ATTESTED });
    assert.equal(made.code, EXIT_CODES.OK, made.stdout);
    assert.equal(await approvedVia(harness, approvalId), 'app');
  }
  const account = (await harness.core.config.load()).accounts.acme as { sendPolicy?: string; changePolicy?: string };
  assert.deepEqual([account.sendPolicy, account.changePolicy], ['chat', 'chat']);
  const report = await cli(harness, ['workspace', 'policy', 'acme', '--app-approval', 'ap_00000000000000000000000000']);
  assert.equal(report.code, EXIT_CODES.USAGE, report.stdout);
  // The mode's report and its steps approve nothing: the app's approval is refused there, never dropped.
  const mode = await cli(harness, ['workspace', 'mode', 'acme', '--app-approval', 'ap_00000000000000000000000000']);
  assert.equal(mode.code, EXIT_CODES.USAGE, mode.stdout);
  assert.match(mode.envelope.error?.message ?? '', /takes no --app-approval/);
});

test('disconnecting a workspace is approved in the app, and refused there where nothing attests it', async () => {
  const harness = await newHarness();
  await harness.addWorkspace({ alias: 'acme' });
  const words = ['workspace', 'remove', 'acme'];
  const first = pendingApproval(await cli(harness, words));
  const refused = await cli(harness, [...words, '--app-approval', first], { appOrigin: UNATTESTED });
  assert.equal(refused.code, EXIT_CODES.APPROVAL, refused.stdout);
  assert.ok((await harness.core.config.load()).accounts.acme, 'still connected');
  const approvalId = pendingApproval(await cli(harness, words));
  const removed = await cli(harness, [...words, '--app-approval', approvalId], { appOrigin: ATTESTED });
  assert.equal(removed.code, EXIT_CODES.OK, removed.stdout);
  assert.equal((await harness.core.config.load()).accounts.acme, undefined);
  assert.equal(await approvedVia(harness, approvalId), 'app');
});
