import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { afterEach, test } from 'node:test';
import {
  type AppOriginCheck,
  asV2,
  DESKTOP_RELEASE_IDENTIFIER,
  type DesktopOrigin,
  desktopAppOrigin,
  EXIT_CODES,
} from '@agentcomms/core';
import { startedBy } from '../../../test/helpers/desktop-origins.mjs';
import { openFlowStore } from '../src/auth/flow.ts';
import { run } from '../src/cli/program.ts';
import { slackHandoffs } from './support/handoffs.ts';
import { type Harness, newHarness, TEST_CLIENT_ID } from './support/harness.ts';
import { LISTENER_COMMAND, stopListeners } from './support/listener.ts';

/*
 * A post, reaction, edit or deletion an agent prepared, approved in the desktop app on a Mac (0.37.0, screens rework §8,
 * DA18): Slack's `approve <id> --app-show` reads it back as the terminal's `approve` does and renders its preview with a
 * code; `--app-answer <digest>` takes the code the person typed there, on stdin, `approvedVia: 'app'`. Each only in a
 * process the app started (core's `desktopAppOrigin`, handed in here: a test is never the signed app). Nothing here
 * posts: Slack is a script of replies, and every workspace is made up.
 */

const ATTESTED: AppOriginCheck = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: DESKTOP_RELEASE_IDENTIFIER,
});
const NOT_THE_APP: AppOriginCheck = async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'not-agent-comms' });

type FakeFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

interface Envelope {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { code: string; message: string; hint?: string; details?: Record<string, unknown> };
}

/** Slack as a script of replies by method, counting what it was asked. */
function scripted(script: Record<string, unknown>) {
  const asked: string[] = [];
  const read: FakeFetch = async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = url.split('/api/')[1]?.split('?')[0] ?? '';
    asked.push(method);
    return new Response(JSON.stringify(script[method] ?? { ok: false, error: 'unknown_method' }));
  };
  return { read, count: (method: string) => asked.filter((name) => name === method).length };
}

async function cli(
  harness: Harness,
  argv: string[],
  options: { read: FakeFetch; appOrigin?: AppOriginCheck; env?: NodeJS.ProcessEnv; stdin?: string },
): Promise<{ code: number; envelope: Envelope; stdout: string }> {
  let stdout = '';
  const out = new PassThrough();
  out.on('data', (chunk) => {
    stdout += String(chunk);
  });
  const input = new PassThrough();
  if (options.stdin !== undefined) input.end(options.stdin);
  const code = await run(argv, {
    core: harness.core,
    env: { ...harness.env, ...options.env },
    platform: 'darwin',
    exchange: (params) => harness.exchange(params),
    streams: {
      stdout: Object.assign(out, { isTTY: false }),
      stderr: Object.assign(new PassThrough(), { isTTY: false }),
      stdin: Object.assign(input, { isTTY: false }),
    },
    openBrowser: () => undefined,
    probe: (request, init) => harness.probe(request, init),
    read: options.read,
    listenerCommand: LISTENER_COMMAND,
    ...(options.appOrigin === undefined ? {} : { appOrigin: options.appOrigin }),
  });
  return { code, stdout, envelope: JSON.parse(stdout.trim().split('\n')[0] ?? '{}') as Envelope };
}

const REACT = ['react', '--workspace', 'acme', '--channel', 'C1', '--ts', '1.1', '--emoji', 'tada'];

/**
 * The preview `--app-show` gives the app never holds the code it issued (0.37.0, DA18): shown again with a new code,
 * the preview is the same text inside its envelope, so no code is in it; a code it holds anyway is the message's own
 * words, there with either code.
 */
function assertPreviewCarriesNoCode(
  first: { readonly preview: string; readonly challenge: string | null },
  again: { readonly preview: string; readonly challenge: string | null },
): void {
  const inside = (preview: string) =>
    preview.replace(/^<untrusted-content [^>]*>\n([\s\S]*)\n<\/untrusted-content boundary="[^"]*">$/u, '$1');
  assert.equal(inside(again.preview), inside(first.preview), 'the same preview, whichever code was issued with it');
  for (const shown of [first, again]) {
    const other = shown === first ? again : first;
    const code = shown.challenge ?? '';
    assert.match(code, /^[A-Z]{4}$/u);
    assert.ok(
      !shown.preview.includes(code) || (code !== other.challenge && other.preview.includes(code)),
      'the preview holds no code',
    );
    assert.doesNotMatch(shown.preview, /type the code|code to approve/iu);
  }
}

for (const [app, origin, approvedBy, inWords] of [
  ['the Agent Comms app', ATTESTED, 'desktop-app', 'the desktop app'],
  ['the Session Board app', startedBy('session-board', desktopAppOrigin), 'session-board', 'the Session Board app'],
] as const) {
  test(`a reaction under confirm is shown in the app with its code, approved there, and made only by the reaction — ${app}`, async () => {
    const harness = await newHarness();
    await harness.addWorkspace({ alias: 'acme', mode: 'send', sendPolicy: 'confirm' });
    const slack = scripted({ 'reactions.add': { ok: true } });
    const held = await cli(harness, ['--json', ...REACT], { read: slack.read });
    assert.equal(held.code, EXIT_CODES.APPROVAL, held.stdout);
    const approvalId = String(held.envelope.error?.details?.approvalId);

    const refused = await cli(harness, ['--json', 'approve', approvalId, '--app-show'], {
      read: slack.read,
      appOrigin: NOT_THE_APP,
    });
    assert.equal(refused.envelope.error?.code, 'APPROVAL_REQUIRED', refused.stdout);
    const agent = await cli(harness, ['--json', 'approve', approvalId, '--app-show'], {
      read: slack.read,
      appOrigin: origin,
      env: { CLAUDECODE: '1' },
    });
    assert.equal(agent.envelope.error?.details?.reason, 'AGENT_MARKER', agent.stdout);

    const shown = await cli(harness, ['--json', 'approve', approvalId, '--app-show'], {
      read: slack.read,
      appOrigin: origin,
    });
    assert.equal(shown.code, EXIT_CODES.OK, shown.stdout);
    const data = shown.envelope.data as { kind: string; digest: string; preview: string; challenge: string };
    assert.equal(data.kind, 'send');
    assert.match(data.preview, /Add :tada: to the message at 1\.1 in C1/);
    assert.match(data.challenge, /^[A-Z]{4}$/);
    // A Slack act's preview never holds its code: shown again, the same text with a new code.
    const again = (
      await cli(harness, ['--json', 'approve', approvalId, '--app-show'], { read: slack.read, appOrigin: origin })
    ).envelope.data as { preview: string; challenge: string };
    assertPreviewCarriesNoCode(data, again);
    data.challenge = again.challenge;

    const approved = await cli(harness, ['--json', 'approve', approvalId, '--app-answer', data.digest], {
      read: slack.read,
      appOrigin: origin,
      stdin: JSON.stringify({ code: data.challenge }),
    });
    assert.equal(approved.code, EXIT_CODES.OK, approved.stdout);
    const record = asV2(await harness.core.approvals.get(approvalId));
    assert.equal(record?.state, 'approved');
    assert.equal(record?.approvedVia, 'app');
    assert.equal(record?.approvedBy, approvedBy);
    assert.deepEqual(
      (await harness.core.audit.tail({ limit: 100 }))
        .filter((line) => line.operation === 'slack.approve')
        .map((line) => [line.outcome, line.surface, line.approvalId, line.approvedBy, line.reason]),
      [['ok', 'app', approvalId, approvedBy, `approved in ${inWords}`]],
    );
    assert.equal(slack.count('reactions.add'), 0, 'approving does not react');

    const made = await cli(harness, ['--json', ...REACT, '--approval', approvalId], { read: slack.read });
    assert.equal(made.code, EXIT_CODES.OK, made.stdout);
    assert.equal(slack.count('reactions.add'), 1);
  });
}

// ── An own app's client secret, typed in the app (item 4) ───────────────────────────────────────────────────────────

/** A made-up client secret: never a real one. */
const SECRET = 'fake-client-secret-0123456789abcdef';
const UNATTESTED: AppOriginCheck = async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'unattested-platform' });

let strays: number[] = [];
afterEach(async () => {
  const started = strays;
  strays = [];
  await stopListeners(started);
});

test("an own app's client secret typed in the app comes on stdin, only from the app itself, and is never echoed", async () => {
  const harness = await newHarness();
  const slack = scripted({});
  const words = [
    '--json',
    'workspace',
    'add',
    'acme',
    '--client-id',
    TEST_CLIENT_ID,
    '--port',
    '43180',
    '--with-client-secret',
    '--secret-stdin',
    '--start',
    '--no-browser',
  ];
  for (const [origin, env, reason] of [
    [UNATTESTED, {}, 'ORIGIN_UNATTESTED'],
    [NOT_THE_APP, {}, 'not-agent-comms'],
    [ATTESTED, { CLAUDECODE: '1' }, 'AGENT_MARKER'],
  ] as const) {
    const refused = await cli(harness, words, { read: slack.read, appOrigin: origin, env, stdin: SECRET });
    assert.notEqual(refused.code, EXIT_CODES.OK, refused.stdout);
    assert.equal(refused.envelope.error?.details?.reason, reason, refused.stdout);
    assert.ok(!refused.stdout.includes(SECRET), 'the secret is never echoed');
    assert.equal(harness.calls.length, 0, 'nothing reached Slack');
  }
  const alone = await cli(
    harness,
    words.filter((word) => word !== '--with-client-secret'),
    { read: slack.read, appOrigin: ATTESTED, stdin: SECRET },
  );
  assert.equal(alone.envelope.error?.code, 'USAGE', alone.stdout);

  const started = await cli(harness, words, { read: slack.read, appOrigin: ATTESTED, stdin: `${SECRET}\n` });
  assert.equal(started.code, EXIT_CODES.OK, started.stdout);
  assert.ok(!started.stdout.includes(SECRET), 'the secret is never echoed');
  const flowId = String(started.envelope.data?.flowId);
  const flow = await openFlowStore(
    harness.core.paths.stateDir,
    () => new Date(),
    slackHandoffs(harness.core.paths),
  ).peek(flowId);
  if (flow?.listenerPid) strays.push(flow.listenerPid);
  assert.ok(flow?.clientSecretRef, 'the flow says where its secret is kept');
  assert.equal(await (await harness.core.secrets('file')).get(flow.clientSecretRef as string), SECRET);
});
