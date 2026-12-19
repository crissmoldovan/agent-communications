import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { DesktopOrigin } from '@agentcomms/core';
import { type EventsCliStreams, run } from '../src/cli/program.ts';
import { createOwnerB3ControlService } from '../src/runtime/owner.ts';
import { WriterQuiescer } from '../src/runtime/writer-quiescer.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { MCP_SERVER_MARKER } from '../src/targets/queue.ts';
import { WINDOWS_SKIP } from './support/short-temp.ts';

/*
 * A subscriber's or target's secret from the attested desktop app (screens rework §8; events design D2's note of
 * 2026-11-16): the person in the app, as at a terminal, and nobody else. Sentinels stand in for every secret, and each
 * test proves where they never go: argv, stderr, a result or an audit line.
 */

const GENERATED = 'whsec_sentinel-generated-not-a-secret-4f2a';
const ADDRESS = 'https://hooks.invalid/sentinel-address-not-a-secret-9b1e';

const RELEASE: DesktopOrigin = { ok: true, build: 'release', identifier: 'com.cueplusplus.agentcomms' };

/** The app's pipes: nothing is a TTY, and what the app writes is on stdin. */
function appStreams(input?: string): EventsCliStreams & { readonly out: () => string; readonly err: () => string } {
  const stdin = new PassThrough();
  stdin.end(input);
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = '';
  let err = '';
  stdout.on('data', (chunk) => {
    out += String(chunk);
  });
  stderr.on('data', (chunk) => {
    err += String(chunk);
  });
  return { stdin, stdout, stderr, out: () => out, err: () => err };
}

async function fromApp(
  argv: readonly string[],
  options: {
    readonly input?: string;
    readonly origin?: DesktopOrigin;
    readonly env?: NodeJS.ProcessEnv;
    readonly answer?: (request: Record<string, unknown>) => unknown;
  } = {},
) {
  const streams = appStreams(options.input);
  const seen: Record<string, unknown>[] = [];
  let asked = 0;
  const code = await run(['--json', ...argv], {
    streams,
    env: options.env ?? {},
    desktopOrigin: async () => {
      asked += 1;
      return options.origin ?? RELEASE;
    },
    b3Registrar: {
      owner: {
        async handle(request) {
          seen.push(request as unknown as Record<string, unknown>);
          return options.answer?.(request as unknown as Record<string, unknown>) ?? {};
        },
      },
    },
    readSecret: async () => {
      throw new Error('the app never reaches the terminal reader');
    },
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  return { code, seen, asked, out: streams.out(), err: streams.err() };
}

test('a generated secret goes to the attested app once, as one JSON line, labelled as the app', {
  skip: WINDOWS_SKIP,
}, async () => {
  for (const [argv, operation, args] of [
    [
      ['subscriber', 'token', 'create', 'events-dashboard', '--version', '2'],
      'subscriberTokenCreate',
      { subscriberId: 'events-dashboard', version: 2 },
    ],
    [
      ['subscriber', 'token', 'rotate', 'events-dashboard', '--version', '2'],
      'subscriberTokenRotate',
      { subscriberId: 'events-dashboard', version: 2 },
    ],
    [
      ['subscriber', 'secret', 'create', 'billing-hook', '--version', '1'],
      'subscriberSecretCreate',
      { subscriberId: 'billing-hook', version: 1 },
    ],
    [
      ['subscriber', 'secret', 'rotate', 'billing-hook', '--version', '1'],
      'subscriberSecretRotate',
      { subscriberId: 'billing-hook', version: 1 },
    ],
    [
      ['target', 'secret', 'create', 'build-alerts', '--version', '1'],
      'targetSecretCreate',
      { targetId: 'build-alerts', version: 1 },
    ],
    [
      ['target', 'secret', 'rotate', 'build-alerts', '--version', '1'],
      'targetSecretRotate',
      { targetId: 'build-alerts', version: 1 },
    ],
  ] as const) {
    const result = await fromApp(argv, {
      answer: () => ({ receipt: { kind: 'secret', generation: 1 }, terminalReveal: GENERATED }),
    });
    assert.equal(result.code, 0, `${argv.join(' ')}: ${result.err}`);
    assert.equal(result.asked, 1, 'the app is attested before anything is asked of the owner');
    assert.deepEqual(result.seen, [{ operation, args, origin: 'person-setup:desktop-app' }]);
    const lines = result.out.trim().split('\n');
    assert.equal(lines.length, 1, 'one JSON line on the pipe the app opened');
    assert.deepEqual(JSON.parse(lines[0] ?? ''), { receipt: { kind: 'secret', generation: 1 }, shownOnce: GENERATED });
    assert.equal((result.out.match(new RegExp(GENERATED, 'gu')) ?? []).length, 1, 'shown once');
    assert.doesNotMatch(result.err, /sentinel/u, 'never on stderr');
    assert.doesNotMatch(result.out, /Generated credential/u, 'never a terminal’s words');
  }
});

test('a secret address comes from the app’s stdin, never argv, and only its authority comes back', {
  skip: WINDOWS_SKIP,
}, async () => {
  const subscriber = await fromApp(['subscriber', 'url', 'set', 'billing-hook', '--version', '3'], {
    input: `${ADDRESS}\n`,
    answer: () => ({ scheme: 'https', host: 'hooks.invalid', port: 443, sha256: 'a'.repeat(64) }),
  });
  assert.equal(subscriber.code, 0, subscriber.err);
  assert.deepEqual(subscriber.seen, [
    {
      operation: 'subscriberUrlSet',
      args: { subscriberId: 'billing-hook', version: 3, hidden: ADDRESS },
      origin: 'person-setup:desktop-app',
    },
  ]);
  assert.doesNotMatch(subscriber.out + subscriber.err, /sentinel/u);
  const target = await fromApp(
    ['target', 'url', 'set', 'build-alerts', '--predecessor-version', '1', '--new-version', '2'],
    { input: ADDRESS, answer: () => ({ scheme: 'https', host: 'hooks.invalid', port: 443, sha256: 'b'.repeat(64) }) },
  );
  assert.equal(target.code, 0, target.err);
  assert.deepEqual(target.seen, [
    {
      operation: 'targetUrlSet',
      args: { targetId: 'build-alerts', predecessorVersion: 1, newVersion: 2, hidden: ADDRESS },
      origin: 'person-setup:desktop-app',
    },
  ]);
  for (const [input, message] of [
    ['', /required, on stdin/u],
    [`${ADDRESS}\n${ADDRESS}\n`, /one line/u],
    [`https://hooks.invalid/${'a'.repeat(8200)}`, /at most 8192 bytes/u],
  ] as const) {
    const refused = await fromApp(['subscriber', 'url', 'set', 'billing-hook', '--version', '3'], { input });
    assert.notEqual(refused.code, 0);
    assert.match(refused.err, message);
    assert.deepEqual(refused.seen, [], 'nothing reaches the owner');
    assert.doesNotMatch(refused.err, /sentinel/u, 'a refusal never repeats the address');
  }
});

test('nothing but the person reaches a secret: an agent, the MCP server, an app nothing attests, a test build elsewhere', {
  skip: WINDOWS_SKIP,
}, async () => {
  const token = ['subscriber', 'token', 'create', 'events-dashboard', '--version', '2'];
  const url = ['subscriber', 'url', 'set', 'billing-hook', '--version', '3'];
  for (const [name, options, reason] of [
    ['agent marker', { env: { CLAUDECODE: '1' } }, /only a person/u],
    ['MCP server', { env: { [MCP_SERVER_MARKER]: '1' } }, /MCP|server/u],
    ['not the app', { origin: { ok: false, reason: 'not-agent-comms' } as DesktopOrigin }, /only a person can/u],
    [
      'Windows or Linux',
      { origin: { ok: false, reason: 'unattested-platform' } as DesktopOrigin },
      /at your terminal, with the event service's subscriber (token create|url set)/u,
    ],
    ['a busy Mac', { origin: { ok: false, reason: 'check-timed-out' } as DesktopOrigin }, /too busy to check in time/u],
  ] as const) {
    for (const argv of [token, url]) {
      const refused = await fromApp(argv, {
        ...options,
        input: ADDRESS,
        answer: () => ({ terminalReveal: GENERATED }),
      });
      assert.notEqual(refused.code, 0, `${name}: ${argv.join(' ')}`);
      assert.match(refused.err, reason, `${name}: ${refused.err}`);
      assert.deepEqual(refused.seen, [], `${name}: nothing reaches the owner`);
      assert.doesNotMatch(refused.out + refused.err, /sentinel/u, `${name}: no secret anywhere`);
    }
  }
});

test('a hosted judge’s key and the secret store’s migration stay the terminal’s, from the app too', {
  skip: WINDOWS_SKIP,
}, async () => {
  for (const argv of [
    ['judge', 'key', 'set', 'judge-1', '--version', '1'],
    ['secrets', 'migrate', '--to', 'file'],
  ]) {
    const refused = await fromApp(argv, { input: ADDRESS });
    assert.notEqual(refused.code, 0, argv.join(' '));
    assert.equal(refused.asked, 0, 'the app is not even asked about');
    assert.deepEqual(refused.seen, []);
  }
});

test('the owner takes the eight from the attested app’s origin, never a hosted judge’s key or the migration', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'aev-app-secret-'));
  const opened = await openEventDatabase({ stateDir });
  const audit: Record<string, unknown>[] = [];
  let calls = 0;
  const secrets = new Proxy(
    {},
    {
      get: () => async () => {
        calls += 1;
        return { receipt: { kind: 'secret' }, terminalReveal: GENERATED };
      },
    },
  );
  const owner = (testProfile: boolean) =>
    createOwnerB3ControlService({
      store: opened,
      ports: {
        quiescer: new WriterQuiescer(),
        secrets: secrets as never,
        assertObjectSecretReady: async () => ({ ready: true as const }),
      },
      config: { load: async () => ({ inboxes: {}, accounts: {} }) as never },
      activations: { issueApprovalViewChallenge: async () => null },
      cipher: { encrypt: async () => Buffer.alloc(0) },
      audit: { append: async (line: Record<string, unknown>) => void audit.push(line) } as never,
      testProfile: () => testProfile,
    });
  const unavailable = { kind: 'unavailable', code: 'APP_SECRET_CAPABILITY_UNAVAILABLE' };
  try {
    const eight = [
      ['targetSecretCreate', { targetId: 'build-alerts', version: 1 }],
      ['targetSecretRotate', { targetId: 'build-alerts', version: 1 }],
      ['targetUrlSet', { targetId: 'build-alerts', predecessorVersion: 1, newVersion: 2, hidden: ADDRESS }],
      ['subscriberTokenCreate', { subscriberId: 'events-dashboard', version: 1 }],
      ['subscriberTokenRotate', { subscriberId: 'events-dashboard', version: 1 }],
      ['subscriberSecretCreate', { subscriberId: 'billing-hook', version: 1 }],
      ['subscriberSecretRotate', { subscriberId: 'billing-hook', version: 1 }],
      ['subscriberUrlSet', { subscriberId: 'billing-hook', version: 2, hidden: ADDRESS }],
    ] as const;
    for (const [operation, args] of eight) {
      const before = calls;
      assert.notDeepEqual(
        await owner(false).handle({ operation, args, origin: 'person-setup:desktop-app' }),
        unavailable,
        `${operation} from the attested app`,
      );
      assert.equal(calls, before + 1);
      for (const origin of ['person-setup:desktop-app-unattested', 'person-setup:terminal', 'app', 'secrets']) {
        assert.deepEqual(await owner(false).handle({ operation, args, origin }), unavailable, `${operation} ${origin}`);
      }
      assert.deepEqual(
        await owner(false).handle({ operation, args, origin: 'person-setup:desktop-app-test-build' }),
        unavailable,
        'the test build only in its own test profile',
      );
      assert.notDeepEqual(
        await owner(true).handle({ operation, args, origin: 'person-setup:desktop-app-test-build' }),
        unavailable,
      );
      assert.equal(calls, before + 2, `${operation}: only the attested origins reached the secret control`);
    }
    for (const [operation, args] of [
      ['judgeKeySet', { judgeId: 'judge-1', version: 1, hidden: ADDRESS }],
      ['judgeKeyRotate', { judgeId: 'judge-1', version: 1, hidden: ADDRESS }],
      ['migrateSecrets', { to: 'file' }],
    ] as const) {
      const before = calls;
      assert.deepEqual(await owner(true).handle({ operation, args, origin: 'person-setup:desktop-app' }), unavailable);
      assert.equal(calls, before, `${operation} stays the terminal's`);
    }
    const app = audit.filter((line) => line.surface === 'app');
    assert.equal(app.length, 16, 'each attested-app answer says it was the app');
    assert.ok(app.every((line) => line.outcome === 'ok'));
    const text = JSON.stringify(audit);
    assert.doesNotMatch(text, /sentinel/u, 'no audit line holds a secret or an address');
  } finally {
    opened.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});
