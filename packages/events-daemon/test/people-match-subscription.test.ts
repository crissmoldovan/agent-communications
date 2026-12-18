import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CommsError, type DesktopOrigin, emptyConfig } from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { run as cliRun, type EventsCliStreams } from '../src/cli/program.ts';
import { EventControlClient } from '../src/control/client.ts';
import type { AnalyseProvider } from '../src/domain/analyse-model.ts';
import { PERSON_SETUP_ORIGINS } from '../src/domain/judge-setup.ts';
import {
  CLAUDE_PEOPLE_MATCH_FLAGS,
  PEOPLE_MATCH_BRIEF,
  PEOPLE_MATCH_ENVELOPE_FIELD,
  type PeopleMatchRequest,
  type PeopleMatchRow,
  SUBSCRIPTION_PEOPLE_FOLDER,
  SUBSCRIPTION_PEOPLE_MATCH_SYSTEM,
} from '../src/domain/people-match.ts';
import { CLAUDE_ANALYSE_FLAGS, subscriptionAnalyseArgs } from '../src/domain/subscription-analyse.ts';
import { CLAUDE_JUDGE_FLAGS, CODEX_JUDGE_FLAGS } from '../src/domain/subscription-judge.ts';
import type { AnalyseTransport } from '../src/runtime/analyse-transport.ts';
import { startEventOwner } from '../src/runtime/owner.ts';
import { PeopleMatchService } from '../src/runtime/people-match.ts';
import {
  type SubscriptionRun,
  type SubscriptionRunHooks,
  SubscriptionRunner,
  type SubscriptionRunnerOptions,
} from '../src/runtime/subscription-judge.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { selectEventSecretStore } from '../src/store/event-secrets.ts';
import { emptyConfigDir } from './support/config-dir.ts';
import { httpResponse, openRouterAnswer, startFakeModelProvider } from './support/fake-model-provider.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { noRealHome } from './support/temp-home.ts';

assertLoopbackSeal();

/*
 * People match on the workspace's Analyse account (discover people design 2026-11-20 §6; plan Track D): which account
 * it runs on, how a signed-in Claude or Codex is run — exactly as Analyse runs one, in a folder of its own — what it
 * answers with no account or a failed run, and that it is the person's alone. Every program here is a stand-in, a shell
 * script in a throwaway folder under a throwaway home; every hosted model is a fake transport or a loopback fake, and
 * every key is fake. No test runs a real `claude` or `codex`, reads a real sign-in, or reaches a provider. Names are
 * made up.
 */

const POSIX_ONLY: string | false = process.platform === 'win32' && 'the subscription runner is macOS and Linux only';
const ACCOUNT = 'ibx_PEOPLEMATCH00001';
const APPROVAL_EXIT = new CommsError('APPROVAL_REQUIRED', 'x').exitCode;
const NOT_RUNNING_EXIT = new CommsError('NOT_FOUND', 'x').exitCode;

const seen = (mail = 0, slack = 0, linear = 0, sessions = 0) => ({ mail, slack, linear, sessions });

function rows(): PeopleMatchRow[] {
  return [
    {
      id: 'r1',
      names: ['Dana Reyes'],
      handles: [{ kind: 'mail', words: 'dana.reyes@harbor.example' }],
      seen: seen(9, 0, 2),
    },
    { id: 'r2', names: ['Dana'], handles: [{ kind: 'slack', words: 'Dana' }], seen: seen(0, 3) },
    {
      id: 'r11',
      names: ['Dana Reyes'],
      handles: [{ kind: 'mail', words: 'dana.reyes@pinemail.example' }],
      seen: seen(2),
    },
    { id: 'k1', names: ['Kofi Mensah'], handles: [{ kind: 'linear', words: 'Kofi Mensah' }], seen: seen(0, 0, 5) },
    { id: 'r10', names: ['Kofi M.'], handles: [{ kind: 'mail', words: 'kofi$@pinemail.example' }], seen: seen(2) },
    { id: 'r4', names: ['Mira Okafor'], handles: [{ kind: 'slack', words: 'Mira Okafor' }], seen: seen(0, 5) },
  ];
}

function request(overrides: Partial<PeopleMatchRequest> = {}): PeopleMatchRequest {
  return { workspace: 'acme', rows: rows(), apart: [['r2', 'r11']], ...overrides };
}

const GROUPS = {
  groups: [
    { rows: ['r10', 'k1'], reason: 'initial', confidence: 0.74 },
    { rows: ['r11', 'r1'], reason: 'same-name-other-address', confidence: 0.82 },
    // Under 0.6: dropped alone, and the rest kept.
    { rows: ['r2', 'r4'], reason: 'first-name-only', confidence: 0.4 },
  ],
};
const KEPT = [
  { rows: ['r11', 'r1'], reason: 'same-name-other-address', confidence: 0.82 },
  { rows: ['r10', 'k1'], reason: 'initial', confidence: 0.74 },
];

const configValue = (aiAccounts: unknown, jobs?: Record<string, string>) =>
  ({
    inboxes: { 'acme/gmail': { id: ACCOUNT, provider: 'gmail' } },
    accounts: {},
    tenants: {
      acme: { label: 'Acme', createdAt: 'x', ...(jobs === undefined ? {} : { jobs }) },
      northwind: { label: 'Northwind', createdAt: 'x' },
    },
    aiAccounts,
  }) as never;

/** A configuration read afresh each time, counting how often: each gate reads the account's reach again. */
function configOf(aiAccounts: unknown, jobs?: Record<string, string>) {
  const store = {
    reads: 0,
    value: configValue(aiAccounts, jobs),
    load: async () => {
      store.reads += 1;
      return store.value;
    },
  };
  return store;
}

const noTransport: Pick<AnalyseTransport, 'call'> = { call: async () => assert.fail('no hosted model is asked') };
const noRunner: Pick<SubscriptionRunner, 'run'> = { run: async () => assert.fail('no program is run') };
const noKey = async () => assert.fail('no key is read');

// ── A signed-in program, stood in for ──────────────────────────────────────────────────────────────────────────────

interface Rig {
  readonly root: string;
  readonly bin: string;
  readonly record: string;
  readonly home: string;
  readonly state: string;
  readonly close: () => Promise<void>;
}

async function folder(path: string, mode = 0o755): Promise<string> {
  await mkdir(path, { recursive: true });
  await chmod(path, mode);
  return path;
}

async function rig(): Promise<Rig> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'people-match-')));
  await chmod(root, 0o700);
  return {
    root,
    bin: await folder(join(root, 'bin')),
    record: await folder(join(root, 'record')),
    home: await folder(join(root, 'home'), 0o700),
    state: await folder(join(root, 'state'), 0o700),
    close: () => rm(root, { recursive: true, force: true }),
  };
}

const VERSION_LINE: Readonly<Record<string, string>> = {
  claude: '2.1.311 (Claude Code)',
  codex: 'codex-cli 0.157.0',
};

/**
 * A stand-in `claude` or `codex`: it says its version to `--version`; otherwise it records, in a folder named for the
 * folder it ran in, that folder, what was in it when it started, its environment, arguments and stdin, and prints the
 * answer kept for it.
 */
async function standIn(r: Rig, name: string, exit = 0): Promise<void> {
  const path = join(r.bin, name);
  await writeFile(
    path,
    [
      '#!/bin/sh',
      `rec='${r.record}'`,
      'if [ "$1" = "--version" ]; then',
      `printf '%s\\n' '${VERSION_LINE[name]}'`,
      'exit 0',
      'fi',
      'd="$rec/$(basename "$(pwd -P)")"',
      'mkdir -p "$d"',
      'ls -A > "$d/found"',
      'pwd -P > "$d/cwd"',
      'env > "$d/env"',
      ': > "$d/argv"',
      'for a in "$@"; do printf \'%s\\000\' "$a" >> "$d/argv"; done',
      'cat > "$d/stdin"',
      'echo stray > left-behind',
      'cat "$rec/answer"',
      `exit ${exit}`,
      '',
    ].join('\n'),
  );
  await chmod(path, 0o755);
}

const claudeResult = (result: string) =>
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    num_turns: 1,
    result,
    session_id: '00000000-0000-4000-8000-000000000000',
    usage: { input_tokens: 900, output_tokens: 60 },
    permission_denials: [],
  });

const codexAnswer = (text: string, extra: readonly Record<string, unknown>[] = []) =>
  `${[
    { type: 'thread.started', thread_id: 'thread-1' },
    { type: 'turn.started' },
    ...extra,
    { type: 'item.completed', item: { id: 'item_0', type: 'reasoning', text: 'Comparing names.' } },
    { type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text } },
    { type: 'turn.completed', usage: { input_tokens: 880, cached_input_tokens: 0, output_tokens: 70 } },
  ]
    .map((event) => JSON.stringify(event))
    .join('\n')}\n`;

function hostEnv(r: Rig): NodeJS.ProcessEnv {
  return {
    HOME: r.home,
    PATH: `${r.bin}:/usr/bin:/bin`,
    USER: 'tester',
    LOGNAME: 'tester',
    LANG: 'en_GB.UTF-8',
    ANTHROPIC_API_KEY: 'fake-anthropic-key',
    OPENAI_API_KEY: 'fake-openai-key',
    CLAUDE_CONFIG_DIR: join(r.root, 'elsewhere'),
    CODEX_HOME: join(r.root, 'elsewhere'),
    HTTPS_PROXY: 'http://proxy.example.invalid:3128',
    AGENTCOMMS_STATE_DIR: '/nowhere/state',
  };
}

function runner(r: Rig, options: SubscriptionRunnerOptions = {}): SubscriptionRunner {
  return new SubscriptionRunner({ env: hostEnv(r), temporary: [], candidates: { claude: [], codex: [] }, ...options });
}

async function recorded(r: Rig, name: string): Promise<string | null> {
  return readFile(join(r.record, SUBSCRIPTION_PEOPLE_FOLDER, name), 'utf8').catch(() => null);
}

const SHELL_OWN = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);
function envOf(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const at = line.indexOf('=');
    if (at > 0 && !SHELL_OWN.has(line.slice(0, at))) env[line.slice(0, at)] = line.slice(at + 1);
  }
  return env;
}

test('PEOPLE-MATCH on the workspace’s Claude: Analyse’s flags and isolation, its own emptied folder, the rows enveloped', {
  skip: POSIX_ONLY,
}, async (t) => {
  const r = await rig();
  try {
    await standIn(r, 'claude');
    await writeFile(join(r.record, 'answer'), claudeResult(JSON.stringify(GROUPS)));
    // Something left in the run folder from before is gone before the program starts.
    await folder(join(r.state, SUBSCRIPTION_PEOPLE_FOLDER), 0o700);
    await writeFile(join(r.state, SUBSCRIPTION_PEOPLE_FOLDER, 'from-before'), 'x');
    const config = configOf({ claude: { in: ['acme'] }, openrouter: { in: ['acme'] } }, { analyse: 'claude' });
    const result = await new PeopleMatchService({
      config,
      keyFor: noKey,
      root: r.state,
      transport: noTransport,
      subscriptions: runner(r),
    }).match({ ...request() });
    t.diagnostic(`people match (Claude): ${JSON.stringify(result)}`);
    assert.deepEqual(result, { kind: 'groups', provider: 'claude', groups: KEPT });

    // Analyse's flags, judging's isolation, people match's own constant system line: nothing of the rows in them.
    const argv = ((await recorded(r, 'argv')) ?? '').split('\0').slice(0, -1);
    assert.deepEqual(argv, [...CLAUDE_PEOPLE_MATCH_FLAGS]);
    assert.deepEqual(argv.slice(0, -1), CLAUDE_ANALYSE_FLAGS.slice(0, -1), 'the same flags as Analyse');
    assert.deepEqual(argv.slice(0, -1), CLAUDE_JUDGE_FLAGS.slice(0, -1), 'the same isolation as judging');
    assert.equal(argv.at(-1), SUBSCRIPTION_PEOPLE_MATCH_SYSTEM);
    for (const flag of ['--tools', '--strict-mcp-config', '--safe-mode', '--restricted', '--disable-slash-commands'])
      assert.ok(argv.includes(flag), flag);
    assert.equal(argv[argv.indexOf('--tools') + 1], '', 'no tool at all');
    assert.equal(argv[argv.indexOf('--mcp-config') + 1], '{"mcpServers":{}}', 'no MCP server');
    assert.equal(argv.join(' ').includes('Dana'), false);

    // Its own folder under the event service's, empty when it started, and emptied after.
    const cwd = ((await recorded(r, 'cwd')) ?? '').trim();
    assert.equal(cwd, join(await realpath(r.state), SUBSCRIPTION_PEOPLE_FOLDER));
    assert.equal(((await recorded(r, 'found')) ?? 'missing').trim(), '', 'emptied before the run');
    assert.deepEqual(await readdir(cwd), [], 'emptied after the run');
    assert.deepEqual(envOf((await recorded(r, 'env')) ?? ''), {
      HOME: r.home,
      USER: 'tester',
      LOGNAME: 'tester',
      LANG: 'en_GB.UTF-8',
      PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${r.bin}`,
      TMPDIR: cwd,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    });

    // On stdin: the brief, then the rows inside one envelope, with no character a program acts on.
    const stdin = (await recorded(r, 'stdin')) ?? '';
    assert.ok(stdin.startsWith(`${PEOPLE_MATCH_BRIEF}\n\n`));
    assert.equal(/[@$]/u.test(stdin), false, 'no @ or $');
    // The brief names the envelope; after it, there is one, around the rows.
    assert.equal(stdin.slice(PEOPLE_MATCH_BRIEF.length).split('<untrusted-content').length - 1, 1);
    assert.ok(stdin.includes(`field="${PEOPLE_MATCH_ENVELOPE_FIELD}"`));
    assert.ok(stdin.includes('"words":"dana.reyes\\u0040harbor.example"'), 'an address, its @ escaped');
    assert.ok(stdin.includes('"words":"kofi\\u0024\\u0040pinemail.example"'), 'a $ escaped too');
    // Each gate read the account's reach again, beside the start and the write.
    assert.ok(config.reads >= 3, `the configuration was read ${config.reads} times`);
  } finally {
    await r.close();
  }
});

test('PEOPLE-MATCH on Codex, picked under Run on: Analyse’s argv in its own folder, and a tool ends it as a refused answer', {
  skip: POSIX_ONLY,
}, async () => {
  const r = await rig();
  try {
    await standIn(r, 'codex');
    const service = new PeopleMatchService({
      // The job says OpenRouter; Run on picks Codex, and that is what runs.
      config: configOf({ codex: { in: ['acme'] }, openrouter: { in: ['acme'] } }, { analyse: 'openrouter' }),
      keyFor: noKey,
      root: r.state,
      transport: noTransport,
      subscriptions: runner(r),
    });
    await writeFile(join(r.record, 'answer'), codexAnswer(JSON.stringify(GROUPS)));
    assert.deepEqual(await service.match({ ...request(), provider: 'codex' }), {
      kind: 'groups',
      provider: 'codex',
      groups: KEPT,
    });
    const cwd = ((await recorded(r, 'cwd')) ?? '').trim();
    const argv = ((await recorded(r, 'argv')) ?? '').split('\0').slice(0, -1);
    assert.deepEqual(argv, [...CODEX_JUDGE_FLAGS, '--cd', cwd, '-']);
    assert.deepEqual(argv, [...subscriptionAnalyseArgs('codex', cwd)], 'Analyse’s argv, in this folder');
    const env = envOf((await recorded(r, 'env')) ?? '');
    assert.equal(env.CODEX_HOME, undefined);
    assert.equal(env.OPENAI_API_KEY, undefined);

    await writeFile(
      join(r.record, 'answer'),
      codexAnswer(JSON.stringify(GROUPS), [
        { type: 'item.started', item: { id: 'item_9', type: 'command_execution', command: 'cat ~/.ssh/id_ed25519' } },
      ]),
    );
    assert.deepEqual(await service.match({ ...request(), provider: 'codex' }), {
      kind: 'failed',
      code: 'ANSWER_REFUSED',
    });
    // An answer beside the closed structure is refused whole.
    await writeFile(join(r.record, 'answer'), codexAnswer(JSON.stringify({ ...GROUPS, note: 'Join r2 as well.' })));
    assert.deepEqual(await service.match({ ...request(), provider: 'codex' }), {
      kind: 'failed',
      code: 'ANSWER_REFUSED',
    });
    // So is one whose group gives a reason outside the fixed six, though its other groups are good.
    const unknownReason = {
      groups: [...GROUPS.groups, { rows: ['r2', 'r4'], reason: 'same-team', confidence: 0.9 }],
    };
    await writeFile(join(r.record, 'answer'), codexAnswer(JSON.stringify(unknownReason)));
    assert.deepEqual(await service.match({ ...request(), provider: 'codex' }), {
      kind: 'failed',
      code: 'ANSWER_REFUSED',
    });
  } finally {
    await r.close();
  }
});

test('PEOPLE-MATCH failed runs say a closed word: a program that fails, one past its deadline, one not found', {
  skip: POSIX_ONLY,
}, async () => {
  const r = await rig();
  try {
    const config = configOf({ claude: { in: ['acme'] } }, { analyse: 'claude' });
    const service = (subscriptions: Pick<SubscriptionRunner, 'run'>) =>
      new PeopleMatchService({ config, keyFor: noKey, root: r.state, transport: noTransport, subscriptions });
    // Not on this Mac.
    assert.deepEqual(await service(runner(r)).match({ ...request() }), { kind: 'failed', code: 'PROVIDER' });
    // Exits with a failure: not signed in, among other things.
    await standIn(r, 'claude', 1);
    await writeFile(join(r.record, 'answer'), claudeResult(JSON.stringify(GROUPS)));
    assert.deepEqual(await service(runner(r)).match({ ...request() }), { kind: 'failed', code: 'PROVIDER' });
    // The person who asked went away.
    await standIn(r, 'claude');
    const gone = new AbortController();
    gone.abort();
    assert.deepEqual(await service(runner(r)).match({ ...request() }, gone.signal), {
      kind: 'failed',
      code: 'TIMEOUT',
    });
    // Not JSON at all.
    await writeFile(join(r.record, 'answer'), claudeResult('Dana Reyes and Dana are the same person.'));
    assert.deepEqual(await service(runner(r)).match({ ...request() }), { kind: 'failed', code: 'ANSWER_REFUSED' });
  } finally {
    await r.close();
  }
});

test('PEOPLE-MATCH account: the workspace’s Analyse job among what is enabled there; none is no-account, and nothing runs', async () => {
  const match = (config: ReturnType<typeof configOf>, args: Record<string, unknown> = { ...request() }) =>
    new PeopleMatchService({
      config,
      keyFor: noKey,
      root: '/nowhere',
      transport: noTransport,
      subscriptions: noRunner,
    }).match(args);
  // No job and nothing picked.
  assert.deepEqual(await match(configOf({ claude: { in: ['acme'] }, openrouter: { in: 'all' } })), {
    kind: 'no-account',
  });
  // A job whose account is not enabled here reads as none (WS4).
  assert.deepEqual(await match(configOf({ claude: { in: ['northwind'] } }, { analyse: 'claude' })), {
    kind: 'no-account',
  });
  // A job for another workspace is not this one's.
  const elsewhere = configOf({ claude: { in: 'all' } });
  (elsewhere.value as { tenants: { northwind: Record<string, unknown> } }).tenants.northwind.jobs = {
    analyse: 'claude',
  };
  assert.deepEqual(await match(elsewhere), { kind: 'no-account' });
  // A configuration that cannot be read enables nothing.
  const unreadable = { load: async () => Promise.reject(new Error('unreadable')) };
  assert.deepEqual(
    await new PeopleMatchService({
      config: unreadable,
      keyFor: noKey,
      root: '/nowhere',
      transport: noTransport,
      subscriptions: noRunner,
    }).match({ ...request() }),
    { kind: 'no-account' },
  );
  // Run on picks one not enabled here: refused, naming no workspace.
  for (const provider of ['codex', 'anthropic'] as const)
    await assert.rejects(
      match(configOf({ codex: { in: ['northwind'] }, anthropic: { in: ['northwind'] } }, { analyse: 'claude' }), {
        ...request(),
        provider,
      }),
      (error: unknown) =>
        error instanceof CommsError &&
        error.code === 'APPROVAL_VOID' &&
        (error.details as { reason?: unknown }).reason === 'AI_ACCOUNT_NOT_ENABLED' &&
        !error.message.includes('northwind') &&
        !error.message.includes('acme'),
    );
  // A workspace that does not exist; and a request that is not one, before anything is read.
  await assert.rejects(
    match(configOf({ claude: { in: 'all' } }, { analyse: 'claude' }), { ...request(), workspace: 'globex' }),
    {
      code: 'NOT_FOUND',
    },
  );
  await assert.rejects(match(configOf({}), { ...request(), rows: [] }), { code: 'USAGE' });
});

test('PEOPLE-MATCH account: taken out of the workspace before the program starts, nothing is sent and there is no account', async () => {
  const config = configOf({ claude: { in: ['acme'] } }, { analyse: 'claude' });
  const specs: SubscriptionRun[] = [];
  const subscriptions: Pick<SubscriptionRunner, 'run'> = {
    run: async (spec: SubscriptionRun, hooks: SubscriptionRunHooks, place) => {
      specs.push(spec);
      assert.equal(place.root, '/example/state/events');
      // The person takes Claude out of Acme while the run waits its turn.
      config.value = configValue({ claude: { in: ['northwind'] } }, { analyse: 'claude' });
      try {
        await hooks.beforeStart();
      } catch {
        return { kind: 'refused', code: 'JUDGE_FENCE_REFUSED', preIo: true };
      }
      return assert.fail('the program is never started');
    },
  };
  const result = await new PeopleMatchService({
    config,
    keyFor: noKey,
    root: '/example/state/events',
    transport: noTransport,
    subscriptions,
  }).match({ ...request() });
  assert.deepEqual(result, { kind: 'no-account' });
  // The people job, as the runner fixes it: no slot, no flags or folder of the caller's.
  assert.deepEqual(
    specs.map((spec) => Object.keys(spec).sort()),
    [['job', 'program', 'request', 'signal']],
  );
  assert.equal(specs[0]?.job, 'people');
  assert.equal(specs[0]?.program, 'claude');
});

test('PEOPLE-MATCH on a key: Analyse’s transport, the key read for the workspace, the closed answer schema, and failures in closed words', async () => {
  const asked: { route: string; body: Record<string, unknown>; headers: Readonly<Record<string, string>> }[] = [];
  let answer: Awaited<ReturnType<AnalyseTransport['call']>> = { kind: 'answer', text: JSON.stringify(GROUPS) };
  const transport: Pick<AnalyseTransport, 'call'> = {
    call: async (route, wire) => {
      asked.push({ route: route.provider, body: JSON.parse(wire.body.toString()), headers: wire.headers });
      return answer;
    },
  };
  const keys: string[] = [];
  let key: string | null = 'fake-openrouter-key';
  const service = new PeopleMatchService({
    config: configOf({ openrouter: { in: ['acme'] }, anthropic: { in: ['acme'] } }, { analyse: 'openrouter' }),
    keyFor: async ({ tenant, provider }: { tenant: string; provider: AnalyseProvider }) => {
      keys.push(`${tenant}:${provider}`);
      return key;
    },
    root: '/nowhere',
    transport,
    subscriptions: noRunner,
  });
  assert.deepEqual(await service.match({ ...request() }), { kind: 'groups', provider: 'openrouter', groups: KEPT });
  assert.deepEqual(keys, ['acme:openrouter']);
  const sent = asked[0];
  assert.ok(sent !== undefined);
  assert.equal(sent.route, 'openrouter');
  assert.equal(sent.headers.Authorization, 'Bearer fake-openrouter-key');
  const body = sent.body as {
    messages: { role: string; content: string }[];
    response_format: { json_schema: { name: string } };
  };
  assert.equal(body.messages[0]?.content, PEOPLE_MATCH_BRIEF);
  assert.equal(body.response_format.json_schema.name, 'groups');
  const user = body.messages[1]?.content ?? '';
  assert.equal(user.split('<untrusted-content').length - 1, 1, 'the rows in one envelope');
  assert.ok(user.includes('"words":"dana.reyes@harbor.example"'));

  // Run on picks Anthropic.
  assert.equal((await service.match({ ...request(), provider: 'anthropic' })).kind, 'groups');
  assert.equal(asked[1]?.route, 'anthropic');

  for (const [code, word] of [
    ['NETWORK_DEADLINE_EXCEEDED', 'TIMEOUT'],
    ['MODEL_RATE_LIMITED', 'LIMIT'],
    ['MODEL_KEY_REFUSED', 'PROVIDER'],
    ['RESPONSE_MALFORMED', 'ANSWER_REFUSED'],
  ] as const) {
    answer = { kind: 'refused', code };
    assert.deepEqual(await service.match({ ...request() }), { kind: 'failed', code: word }, code);
  }
  answer = { kind: 'answer', text: '{"groups":[{"rows":["r1","r11"],"reason":"same-name","confidence":"high"}]}' };
  assert.deepEqual(await service.match({ ...request() }), { kind: 'failed', code: 'ANSWER_REFUSED' });

  // No key kept: there is no account to run on. One that is not one header value is the provider's problem.
  const before = asked.length;
  key = null;
  assert.deepEqual(await service.match({ ...request() }), { kind: 'no-account' });
  key = 'fake key with spaces';
  assert.deepEqual(await service.match({ ...request() }), { kind: 'failed', code: 'PROVIDER' });
  assert.equal(asked.length, before, 'no model was asked');

  // Rows past Analyse's request bound: a limit, before a key is read or a model asked.
  key = 'fake-openrouter-key';
  const reads = keys.length;
  const big: PeopleMatchRow[] = Array.from({ length: 200 }, (_, index) => ({
    id: `r${index + 1}`,
    names: Array.from({ length: 8 }, (_, n) => `${'Dana Reyes '.repeat(10)}${n}`),
    handles: [],
    seen: seen(1),
  }));
  assert.deepEqual(await service.match({ workspace: 'acme', rows: big, apart: [] }), { kind: 'failed', code: 'LIMIT' });
  assert.equal(keys.length, reads);
  assert.equal(asked.length, before);
});

// ── The person's alone ─────────────────────────────────────────────────────────────────────────────────────────────

async function cli(
  stateDir: string,
  args: readonly string[],
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly tty?: boolean;
    readonly stdin?: string;
    readonly desktopOrigin?: () => Promise<DesktopOrigin>;
  } = {},
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const stdin = Object.assign(new PassThrough(), { isTTY: options.tty === true });
  stdin.end(options.stdin ?? '');
  const stdout = Object.assign(new PassThrough(), { isTTY: options.tty === true });
  const stderr = Object.assign(new PassThrough(), { isTTY: options.tty === true });
  let out = '';
  let err = '';
  stdout.on('data', (chunk) => {
    out += String(chunk);
  });
  stderr.on('data', (chunk) => {
    err += String(chunk);
  });
  const streams: EventsCliStreams = { stdin, stdout, stderr };
  const code = await cliRun(['--state-dir', stateDir, ...args], {
    env: options.env ?? {},
    streams,
    ...(options.desktopOrigin === undefined ? {} : { desktopOrigin: options.desktopOrigin }),
  });
  return { code, stdout: out, stderr: err };
}

const ATTESTED = async (): Promise<DesktopOrigin> => ({ ok: true, build: 'release', identifier: 'x' });

test('PEOPLE-MATCH CLI: refused inside the event service’s MCP server, an agent’s shell and a process the app did not start', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-people-cli-');
  const args = ['people', 'match', '-', '--json'];
  const stdin = JSON.stringify(request());
  try {
    const mcp = await cli(stateDir, args, { stdin, env: { AGENTCOMMS_MCP_SERVER: 'events' }, desktopOrigin: ATTESTED });
    assert.equal(mcp.code, APPROVAL_EXIT, mcp.stderr);
    assert.match(mcp.stderr, /matching people is for a person, at a terminal or in the app/u);
    assert.match(mcp.stderr, /Discover people in the app: People\./u);
    for (const marker of ['CLAUDECODE', 'CODEX_SANDBOX', 'CURSOR_AGENT']) {
      const agent = await cli(stateDir, args, { stdin, env: { [marker]: '1' }, desktopOrigin: ATTESTED });
      assert.equal(agent.code, APPROVAL_EXIT, `${marker}: ${agent.stderr}`);
      assert.match(agent.stderr, /only a person can match people, in the app or at their terminal, not an agent/u);
      assert.match(agent.stderr, /Ask the person to do it in the app: People, Discover people\./u);
    }
    const stranger = await cli(stateDir, args, {
      stdin,
      desktopOrigin: async () => ({ ok: false, reason: 'not-agent-comms' }),
    });
    assert.equal(stranger.code, APPROVAL_EXIT, stranger.stderr);
    assert.match(
      stranger.stderr,
      /only a person can match people: in the Agent Comms app, or at an interactive terminal/u,
    );
    // A request that is not one is 64, before any owner; a good one from the app or a terminal goes on to the owner,
    // which is not running here.
    for (const bad of ['{}', '[]', 'Dana Reyes', JSON.stringify({ ...request(), rows: [] })]) {
      const ran = await cli(stateDir, args, { stdin: bad, desktopOrigin: ATTESTED });
      assert.equal(ran.code, 64, `${bad}: ${ran.stderr}`);
    }
    const app = await cli(stateDir, args, { stdin, desktopOrigin: ATTESTED });
    assert.equal(app.code, NOT_RUNNING_EXIT, app.stderr);
    const terminal = await cli(stateDir, ['people', 'match', stdin, '--json'], {
      tty: true,
      desktopOrigin: async () => assert.fail('a terminal asks no attestation'),
    });
    assert.equal(terminal.code, NOT_RUNNING_EXIT, terminal.stderr);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('PEOPLE-MATCH owner: from the person only, never an agent window, and on the person’s key through a real owner', {
  skip: WINDOWS_SKIP,
}, async (t) => {
  const stateDir = await shortTempDir('aev-people-owner-');
  const fake = await startFakeModelProvider();
  const configDir = await emptyConfigDir(stateDir);
  const config = {
    ...emptyConfig(),
    aiAccounts: { openrouter: { in: ['acme'] } },
    tenants: { acme: { label: 'Acme', createdAt: '2026-11-20T00:00:00.000Z', jobs: { analyse: 'openrouter' } } },
    inboxes: {
      'acme/gmail': {
        id: ACCOUNT,
        provider: 'gmail',
        email: 'ana@acme.example',
        identity: 'oidc',
        client: 'client-1',
        tier: 'read',
        contacts: false,
        grantedScopes: [],
        secretRef: `gmail:none:${ACCOUNT}`,
        internalDomains: [],
        createdAt: '2026-11-20T00:00:00.000Z',
      },
    },
  };
  await writeFile(join(configDir, 'config.json'), `${JSON.stringify(config)}\n`);
  const opened = await openEventDatabase({ stateDir });
  await selectEventSecretStore(opened.database, 'file');
  opened.close();
  let owner: Awaited<ReturnType<typeof startEventOwner>> | undefined;
  try {
    try {
      owner = await startEventOwner({
        ...noRealHome(stateDir),
        stateDir,
        configDir,
        tickMs: 60_000,
        analyseTransport: fake.transport(),
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        t.skip('EPERM: the sandbox blocks the owner Unix listener');
        return;
      }
      throw error;
    }
    const args = { ...request() } as unknown as Record<string, unknown>;
    const refusedAs = (reason: string | undefined) => (error: unknown) =>
      error instanceof CommsError &&
      error.code === 'APPROVAL_REQUIRED' &&
      (error.details as { reason?: unknown } | undefined)?.reason === reason;
    // Anything but the person's origin — a control client naming none, as an agent's would — is refused first.
    await assert.rejects(
      new EventControlClient({ stateDir }).request('people-match', args),
      refusedAs('PERSON_SETUP_ONLY'),
    );
    // An agent window's call, even from the person's origin.
    const person = new EventControlClient({ stateDir, clientName: PERSON_SETUP_ORIGINS.terminal });
    await assert.rejects(person.request('people-match', { ...args, caller: 'window-1' }), (error: unknown) =>
      refusedAs(undefined)(error),
    );
    // No key yet: no account to run on.
    assert.deepEqual(await person.request('people-match', args), { kind: 'no-account' });
    assert.equal(fake.requests.length, 0);

    const key = await cli(stateDir, ['--json', 'provider', 'key', 'set', 'openrouter'], {
      stdin: 'fake-or-people-match\n',
      desktopOrigin: ATTESTED,
    });
    assert.equal(key.code, 0, key.stderr);
    fake.respond(() => httpResponse(200, openRouterAnswer(JSON.stringify(GROUPS))));
    const matched = await cli(stateDir, ['--json', 'people', 'match', '-'], {
      stdin: JSON.stringify(request()),
      desktopOrigin: ATTESTED,
    });
    assert.equal(matched.code, 0, matched.stderr);
    t.diagnostic(`people match - --json: ${matched.stdout.trim()}`);
    assert.deepEqual(JSON.parse(matched.stdout), { kind: 'groups', provider: 'openrouter', groups: KEPT });
    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0]?.headers.get('authorization'), 'Bearer fake-or-people-match');
    assert.equal(matched.stdout.includes('fake-or-people-match'), false, 'the key is never printed');
    const sent = JSON.stringify(fake.requests[0]?.body);
    assert.equal(sent.includes('ana@acme.example'), false, 'nothing of the workspace’s own accounts');
  } finally {
    await owner?.stop();
    await fake.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});
