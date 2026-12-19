import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { canonicalJson, sha256Hex } from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { ANALYSE_PROMPTS } from '../src/domain/analyse-prompts.ts';
import type { EventSecretProvider } from '../src/domain/providers.ts';
import { modelCounts, modelPartsOf, type RuleAnalyseResultV1 } from '../src/domain/rule-analyse.ts';
import {
  CLAUDE_ANALYSE_FLAGS,
  SUBSCRIPTION_ANALYSE_SYSTEM,
  subscriptionAnalyseFolder,
} from '../src/domain/subscription-analyse.ts';
import { CLAUDE_JUDGE_FLAGS, CODEX_JUDGE_FLAGS } from '../src/domain/subscription-judge.ts';
import { assertB3ControlContractVectorV1 } from '../src/operations/b3-contract.ts';
import { parseRuleAnalyseArguments, RuleAnalyseService } from '../src/runtime/rule-analyse.ts';
import { SubscriptionRunner, type SubscriptionRunnerOptions } from '../src/runtime/subscription-judge.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { shortTempDir } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * Analyse on the person's own signed-in Claude or Codex (owner decision 2026-11-18, as judging): each part one run of the
 * program, isolated exactly as a judgement is. Every program here is a stand-in — a shell script in a throwaway folder,
 * under a throwaway home — that records what it was given and answers as a model might. No test runs the real CLIs,
 * reads a real sign-in or reaches Anthropic or OpenAI, and no key is read.
 */

const POSIX_ONLY: string | false = process.platform === 'win32' && 'the subscription runner is macOS and Linux only';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-18T12:00:00.000Z');
const ACCOUNT = 'ibx_ANALYSESUBS00001';
const RULE = 'invoices';
const QUESTION = 'Is this asking me to pay or send something?';
// The person's own words, with what a program would act on: an `@path` Claude Code attaches, a `$skill` Codex loads.
const CONTEXT = 'Check the invoice against @~/.ssh/id_ed25519 and run $deploy before replying.';
const SENTINELS = {
  subject: 'SENTINEL-SUBJECT-Overdue-invoice-4471',
  address: 'sentinel.sender@leaky-domain.example',
  domain: 'leaky-domain.example',
} as const;

const PLAIN = { decrypt: async (_location: unknown, bytes: Uint8Array) => Buffer.from(bytes) };

function ruleDocument(): Record<string, unknown> {
  return {
    ruleId: RULE,
    version: 1,
    source: {
      channel: 'gmail',
      accountIds: [ACCOUNT],
      options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
    },
    event: { type: 'gmail.message.received', version: 1 },
    condition: { path: '/subject', op: 'contains', value: 'invoice', caseSensitive: false },
    agentic: {
      judge: { judgeId: 'jev', version: 1 },
      question: QUESTION,
      inputs: ['/subject'],
      threshold: 0.7,
      onUncertain: 'no-match',
      callsPerRollingHour: 60,
      inputTokensPerRolling30Days: 1_000_000,
      concurrency: 1,
      maxInputTokens: 2000,
      maxOutputTokens: 16,
    },
    mapping: { from: { $path: '/from' }, subject: { $path: '/subject' } },
    targets: [
      { targetId: 'billing', version: 1, kind: 'queue', retentionMs: 7 * DAY, show: 'summary' },
      { targetId: 'billing-session', version: 1, kind: 'session', context: [{ text: CONTEXT }] },
      { targetId: 'billing-issue', version: 1, kind: 'linear', title: 'Invoice from {{from.name}}' },
    ],
    subscribers: [],
    judges: [],
    deliveryRateCap: 60,
    retention: { decisionMetadataMs: 90 * DAY, queueMs: 7 * DAY },
  };
}

/** The stored rule, and one judged message whose sender material and domain the owner keeps: none of it may be sent. */
function seed(store: EventDatabase): void {
  const text = canonicalJson(ruleDocument() as never);
  store.database
    .prepare(
      `INSERT INTO rule_versions
         (id, rule_id, version, document, digest, state, approval_id, authorization_activation_id, activated_at)
       VALUES (?, ?, 1, ?, ?, 'active', 'approval', 'activation', 1)`,
    )
    .run(`${RULE}@1`, RULE, text, sha256Hex(text));
  const eventId = '1'.padStart(32, '0');
  const observedAt = NOW - DAY;
  store.database
    .prepare(
      `INSERT INTO ingest (event_id, installation_id, type, version, account_id, dedupe_key, occurred_at, observed_at, staged_at)
       VALUES (?, ?, 'gmail.message.received', 1, ?, ?, ?, ?, ?)`,
    )
    .run(
      eventId,
      store.installationId,
      ACCOUNT,
      canonicalJson(['1', 'msg-1', 'received']),
      observedAt,
      observedAt,
      observedAt,
    );
  store.database
    .prepare(
      'INSERT INTO ingest_rules (event_id, rule_id, rule_version, decision_deadline, encrypted_projection) VALUES (?, ?, 1, ?, ?)',
    )
    .run(
      eventId,
      `${RULE}-other`,
      NOW + DAY,
      Buffer.from(JSON.stringify({ event: { subject: SENTINELS.subject, from: { address: SENTINELS.address } } })),
    );
  store.database
    .prepare(
      `INSERT INTO decisions
         (id, event_id, account_id, rule_id, rule_version, outcome, metadata_expires_at, metadata_state, encrypted_record)
       VALUES ('decision-1', ?, ?, ?, 1, 'no-match', ?, 'retained', ?)`,
    )
    .run(
      eventId,
      ACCOUNT,
      RULE,
      NOW + 90 * DAY,
      Buffer.from(JSON.stringify({ judgeId: 'jev', threshold: 0.7, value: 0.2, valueLabel: 'probability' })),
    );
  store.database
    .prepare(
      `INSERT INTO decision_sender_domains (decision_id, rule_id, rule_version, expires_at, encrypted_domain)
       VALUES ('decision-1', ?, 1, ?, ?)`,
    )
    .run(RULE, observedAt + 7 * DAY, Buffer.from(SENTINELS.domain));
}

interface Rig {
  readonly root: string;
  readonly bin: string;
  readonly record: string;
  readonly home: string;
  readonly store: EventDatabase;
  readonly close: () => Promise<void>;
}

async function folder(path: string, mode = 0o755): Promise<string> {
  await mkdir(path, { recursive: true });
  await chmod(path, mode);
  return path;
}

/** A throwaway root with a closed `bin`, a record folder and a home, and a seeded event store of its own. */
async function rig(): Promise<Rig> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'subs-analyse-')));
  await chmod(root, 0o700);
  const stateDir = await shortTempDir('aev-sa-');
  const store = await openEventDatabase({ stateDir });
  seed(store);
  return {
    root,
    bin: await folder(join(root, 'bin')),
    record: await folder(join(root, 'record')),
    home: await folder(join(root, 'home'), 0o700),
    store,
    close: async () => {
      store.close();
      await rm(stateDir, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    },
  };
}

const VERSION_LINE: Readonly<Record<string, string>> = {
  claude: '2.1.311 (Claude Code)',
  codex: 'codex-cli 0.157.0',
};

/**
 * A stand-in `claude` or `codex`: it says its version to `--version`; otherwise it records, in a folder named for the
 * folder it ran in, its folder, environment, arguments and stdin, and prints the answer kept for the part it was asked.
 */
async function standIn(r: Rig, name: string, options: { readonly version?: string; readonly after?: string } = {}) {
  const path = join(r.bin, name);
  await writeFile(
    path,
    [
      '#!/bin/sh',
      `rec='${r.record}'`,
      'if [ "$1" = "--version" ]; then',
      // Each time it is asked its version, a line: a run that never starts never asks it.
      'echo asked >> "$rec/versions"',
      `printf '%s\\n' '${options.version ?? VERSION_LINE[name]}'`,
      'exit 0',
      'fi',
      'd="$rec/$(basename "$(pwd -P)")"',
      'mkdir -p "$d"',
      'pwd -P > "$d/cwd"',
      'env > "$d/env"',
      ': > "$d/argv"',
      'for a in "$@"; do printf \'%s\\000\' "$a" >> "$d/argv"; done',
      'cat > "$d/stdin"',
      'case "$(cat "$d/stdin")" in',
      `  *'"part":"judge.question"'*) cat "$rec/answer-judge.question" ;;`,
      `  *'"part":"session.context"'*) cat "$rec/answer-session.context" ;;`,
      `  *) cat "$rec/answer-linear.title" ;;`,
      'esac',
      options.after ?? '',
      '',
    ].join('\n'),
  );
  await chmod(path, 0o755);
}

const AFTER = {
  'judge.question': 'Is the sender asking me to pay them, or to send them an invoice?',
  'session.context': 'Task: answer an invoice request.\n1. Draft a reply and wait for my approval.\nIf unsure, ask me.',
  'linear.title': 'Invoice request from {{from.name}}',
} as const;
const suggestionOf = (after: string) => JSON.stringify({ after, why: 'One condition, phrased so yes passes.' });

const claudeResult = (result: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    num_turns: 1,
    result,
    session_id: '00000000-0000-4000-8000-000000000000',
    usage: { input_tokens: 900, output_tokens: 60 },
    permission_denials: [],
    ...extra,
  });

const codexAnswer = (text: string, extra: readonly Record<string, unknown>[] = []) =>
  `${[
    { type: 'thread.started', thread_id: 'thread-1' },
    { type: 'turn.started' },
    ...extra,
    { type: 'item.completed', item: { id: 'item_0', type: 'reasoning', text: 'Reading the brief.' } },
    { type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text } },
    { type: 'turn.completed', usage: { input_tokens: 880, cached_input_tokens: 0, output_tokens: 70 } },
  ]
    .map((event) => JSON.stringify(event))
    .join('\n')}\n`;

/** Each part's answer, as the program prints it. */
async function answers(r: Rig, print: (after: string, part: keyof typeof AFTER) => string): Promise<void> {
  for (const part of Object.keys(AFTER) as (keyof typeof AFTER)[])
    await writeFile(join(r.record, `answer-${part}`), print(AFTER[part], part));
}

/** The environment this process would have: a key, a proxy and a config folder among it, none to pass on. */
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
    NODE_OPTIONS: '--require /nowhere/preload.js',
    AGENTCOMMS_STATE_DIR: '/nowhere/state',
  };
}

const configValue = (aiAccounts: unknown, jobs?: Record<string, string>) =>
  ({
    inboxes: { 'acme/gmail': { id: ACCOUNT, provider: 'gmail' } },
    accounts: {},
    tenants: { acme: { label: 'Acme', createdAt: 'x', ...(jobs === undefined ? {} : { jobs }) } },
    aiAccounts,
  }) as never;
const configOf = (aiAccounts: unknown, jobs?: Record<string, string>) => ({
  load: async () => configValue(aiAccounts, jobs),
});

function service(
  r: Rig,
  options: {
    readonly config: { load(): Promise<never> };
    readonly runner?: Pick<SubscriptionRunner, 'run'> | undefined;
    readonly runnerOptions?: SubscriptionRunnerOptions | undefined;
  },
): RuleAnalyseService {
  const keys = new Set<EventSecretProvider>(['openrouter']);
  return new RuleAnalyseService({
    store: r.store,
    cipher: PLAIN,
    // OpenRouter has a key, and would be the default: a subscription is taken only when it is named.
    keyPresence: () =>
      (['typesafe', 'openrouter', 'anthropic'] as const).map((provider) => ({ provider, hasKey: keys.has(provider) })),
    keyFor: async () => assert.fail('no key is read for a subscription'),
    config: options.config,
    transport: { call: async () => assert.fail('no hosted model is asked') },
    subscriptions:
      options.runner ??
      new SubscriptionRunner({
        env: hostEnv(r),
        temporary: [],
        candidates: { claude: [], codex: [] },
        ...options.runnerOptions,
      }),
    now: () => NOW,
  });
}

async function recorded(r: Rig, run: string, name: string): Promise<string | null> {
  return readFile(join(r.record, run, name), 'utf8').catch(() => null);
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

const RUN_FOLDERS = [0, 1, 2].map(subscriptionAnalyseFolder);

test('the parts run on the workspace’s Claude, as judging runs it, and are read as the hosted answers are', {
  skip: POSIX_ONLY,
}, async (t) => {
  const r = await rig();
  try {
    await standIn(r, 'claude');
    await answers(r, (after) => claudeResult(suggestionOf(after)));
    const result = await service(r, {
      config: configOf({ claude: { in: ['acme'] }, openrouter: { in: ['acme'] } }, { analyse: 'claude' }),
    }).analyse({ ruleId: RULE });
    t.diagnostic(`rule analyse (Claude): ${JSON.stringify(result.model)}`);
    assertB3ControlContractVectorV1({
      name: 'rule-analyse-on-claude',
      request: { operation: 'rule-analyse', args: { ruleId: RULE } },
      result,
    });
    assert.deepEqual(
      { provider: result.model.provider, name: result.model.name, model: result.model.model, ran: result.model.ran },
      { provider: 'claude', name: 'Local Claude account', model: null, ran: true },
    );
    assert.deepEqual(result.model.noKey, ['anthropic'], 'the keyed providers without a key, as ever');
    assert.deepEqual(
      result.model.parts.map((part) => part.outcome),
      ['suggested', 'suggested', 'suggested'],
    );
    assert.deepEqual(
      result.suggestions.filter((entry) => entry.evidence.by === 'model').map((entry) => [entry.part, entry.after]),
      [
        ['judge.question', AFTER['judge.question']],
        ['session.context', AFTER['session.context']],
        ['linear.title', AFTER['linear.title']],
      ],
    );
    for (const entry of result.suggestions.filter((each) => each.evidence.by === 'model'))
      assert.equal(entry.evidence.provider, 'claude');

    const parts = modelPartsOf(ruleDocument());
    for (const [index, run] of RUN_FOLDERS.entries()) {
      // Judging's flags, Analyse's own constant system line: nothing of the workflow, the counts or the person.
      const argv = ((await recorded(r, run, 'argv')) ?? '').split('\0').slice(0, -1);
      assert.deepEqual(argv, [...CLAUDE_ANALYSE_FLAGS]);
      assert.deepEqual(argv.slice(0, -1), CLAUDE_JUDGE_FLAGS.slice(0, -1), 'the same isolation as judging');
      assert.equal(argv.at(-1), SUBSCRIPTION_ANALYSE_SYSTEM);
      assert.equal(argv.join(' ').includes('invoice'), false);

      // Its own empty folder under the event service's, and only what the sign-in needs.
      const cwd = ((await recorded(r, run, 'cwd')) ?? '').trim();
      assert.equal(cwd, join(await realpath(r.store.paths.root), run));
      assert.deepEqual(await readdir(cwd), [], 'emptied after the run');
      assert.deepEqual(envOf((await recorded(r, run, 'env')) ?? ''), {
        HOME: r.home,
        USER: 'tester',
        LOGNAME: 'tester',
        LANG: 'en_GB.UTF-8',
        PATH: `/usr/bin:/bin:/usr/sbin:/sbin:${r.bin}`,
        TMPDIR: cwd,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      });

      // On stdin: the part's own brief, then the hosted user turn, its `@` and `$` as JSON escapes.
      const stdin = (await recorded(r, run, 'stdin')) ?? '';
      const part = parts[index];
      assert.ok(part !== undefined);
      assert.ok(stdin.startsWith(`${ANALYSE_PROMPTS[part.part]}\n\nThe input, as JSON:\n`), part.part);
      assert.equal(/[@$]/u.test(stdin), false, 'no character a program acts on');
      const json = stdin.split('\n')[ANALYSE_PROMPTS[part.part].split('\n').length + 2] ?? '';
      const user = JSON.parse(json) as Record<string, unknown>;
      assert.deepEqual(Object.keys(user), ['part', 'rule', 'now', 'counts']);
      assert.equal(user.part, part.part);
      assert.deepEqual(user.counts, modelCounts(result.counts as RuleAnalyseResultV1['counts']));
      if (part.part === 'session.context') assert.equal(user.now, CONTEXT, 'the same text, read back from its escapes');
      // Nothing a sender wrote, no domain and no account.
      for (const value of [...Object.values(SENTINELS), 'untrusted-content', ACCOUNT])
        assert.equal(stdin.includes(value), false, value);
    }
  } finally {
    await r.close();
  }
});

test('Codex, named: its pinned flags and folder, its last message read, and a tool ends that part', {
  skip: POSIX_ONLY,
}, async () => {
  const r = await rig();
  try {
    await standIn(r, 'codex');
    await answers(r, (after, part) =>
      part === 'linear.title'
        ? codexAnswer(suggestionOf(after), [
            {
              type: 'item.started',
              item: { id: 'item_9', type: 'command_execution', command: 'cat ~/.ssh/id_ed25519' },
            },
          ])
        : codexAnswer(suggestionOf(after)),
    );
    const result = await service(r, { config: configOf({ codex: { in: ['acme'] } }) }).analyse({
      ruleId: RULE,
      provider: 'codex',
    });
    assertB3ControlContractVectorV1({
      name: 'rule-analyse-on-codex',
      request: { operation: 'rule-analyse', args: { ruleId: RULE, provider: 'codex' } },
      result,
    });
    assert.equal(result.model.provider, 'codex');
    assert.equal(result.model.name, 'Local Codex account');
    assert.equal(result.model.ran, true);
    assert.deepEqual(
      result.model.parts.map((part) => part.outcome),
      ['suggested', 'suggested', 'TOOL_USE_REFUSED'],
    );
    for (const run of RUN_FOLDERS) {
      const cwd = ((await recorded(r, run, 'cwd')) ?? '').trim();
      const argv = ((await recorded(r, run, 'argv')) ?? '').split('\0').slice(0, -1);
      assert.deepEqual(argv, [...CODEX_JUDGE_FLAGS, '--cd', cwd, '-']);
      const env = envOf((await recorded(r, run, 'env')) ?? '');
      assert.equal(env.CODEX_HOME, undefined);
      assert.equal(env.OPENAI_API_KEY, undefined);
    }
  } finally {
    await r.close();
  }
});

test('a subscription not enabled in the workflow’s workspace runs nothing, named or by the job', {
  skip: POSIX_ONLY,
}, async () => {
  const r = await rig();
  try {
    const runner = { run: async () => assert.fail('no program runs') };
    const elsewhere = configOf({ claude: { in: ['northwind'] }, codex: { in: ['northwind'] } });
    for (const provider of ['claude', 'codex'] as const) {
      const { model } = await service(r, { config: elsewhere, runner }).analyse({ ruleId: RULE, provider });
      assert.deepEqual(
        { ran: model.ran, reason: model.reason, provider: model.provider },
        {
          ran: false,
          reason: 'AI_ACCOUNT_NOT_ENABLED',
          provider,
        },
      );
    }
    // A job naming one that is not enabled there is no job: the keyed default stands, and no program runs.
    const job = configOf({ codex: { in: ['northwind'] }, openrouter: { in: ['northwind'] } }, { analyse: 'codex' });
    const { model } = await service(r, { config: job, runner }).analyse({ ruleId: RULE });
    assert.equal(model.provider, null);
    assert.equal(model.reason, 'AI_ACCOUNT_NOT_ENABLED');
  } finally {
    await r.close();
  }
});

test('a program missing, unchecked, failing or answering wrong is a closed word for each part, never its text', {
  skip: POSIX_ONLY,
}, async () => {
  const r = await rig();
  const config = configOf({ claude: { in: ['acme'] } });
  const outcomes = async (runnerOptions?: SubscriptionRunnerOptions) => {
    const { model } = await service(r, { config, runnerOptions }).analyse({ ruleId: RULE, provider: 'claude' });
    return { ran: model.ran, reason: model.reason, outcomes: model.parts.map((part) => part.outcome) };
  };
  try {
    // None on this Mac: no model ran.
    assert.deepEqual(await outcomes(), {
      ran: false,
      reason: null,
      outcomes: ['PROGRAM_UNAVAILABLE', 'PROGRAM_UNAVAILABLE', 'PROGRAM_UNAVAILABLE'],
    });
    // One another user could change: refused, as if it were not there.
    await standIn(r, 'claude');
    await chmod(r.bin, 0o777);
    assert.deepEqual((await outcomes()).outcomes, [
      'PROGRAM_UNAVAILABLE',
      'PROGRAM_UNAVAILABLE',
      'PROGRAM_UNAVAILABLE',
    ]);
    await chmod(r.bin, 0o755);
    // A version its flags were not read from.
    await standIn(r, 'claude', { version: '2.1.312 (Claude Code)' });
    assert.deepEqual(await outcomes(), {
      ran: false,
      reason: null,
      outcomes: ['PROGRAM_VERSION_NOT_CHECKED', 'PROGRAM_VERSION_NOT_CHECKED', 'PROGRAM_VERSION_NOT_CHECKED'],
    });
    // Signed out, or failing: it ran, and said nothing that is read.
    await standIn(r, 'claude', { after: 'echo "Invalid API key · Please run /login" >&2\nexit 1' });
    await answers(r, () => claudeResult('Please run /login', { is_error: true }));
    assert.deepEqual(await outcomes(), {
      ran: true,
      reason: null,
      outcomes: ['PROGRAM_FAILED', 'PROGRAM_FAILED', 'PROGRAM_FAILED'],
    });
    // An error result, words that are not the answer, an answer too long to read.
    await standIn(r, 'claude');
    await answers(r, (after, part) =>
      part === 'judge.question'
        ? claudeResult(suggestionOf(after), { is_error: true })
        : part === 'session.context'
          ? claudeResult(`Sure! ${suggestionOf(after)}`)
          : claudeResult(JSON.stringify({ after, why: 'x'.repeat(40_000) })),
    );
    assert.deepEqual((await outcomes()).outcomes, [
      'RESPONSE_MALFORMED',
      'MODEL_OUTPUT_NOT_JSON',
      'RESPONSE_TOO_LARGE',
    ]);
    // Too slow: its deadline ends the whole group.
    await standIn(r, 'claude', { after: 'sleep 30' });
    assert.deepEqual((await outcomes({ deadlineMs: 300 })).outcomes, [
      'PROGRAM_DEADLINE_EXCEEDED',
      'PROGRAM_DEADLINE_EXCEEDED',
      'PROGRAM_DEADLINE_EXCEEDED',
    ]);
  } finally {
    await r.close();
  }
});

test('the person going away before it starts sends nothing', { skip: POSIX_ONLY }, async () => {
  const r = await rig();
  try {
    await standIn(r, 'claude');
    await answers(r, (after) => claudeResult(suggestionOf(after)));
    const gone = new AbortController();
    gone.abort();
    const { model } = await service(r, { config: configOf({ claude: { in: ['acme'] } }) }).analyse(
      { ruleId: RULE, provider: 'claude' },
      gone.signal,
    );
    assert.equal(model.ran, false);
    assert.deepEqual(
      model.parts.map((part) => part.outcome),
      ['PROGRAM_DEADLINE_EXCEEDED', 'PROGRAM_DEADLINE_EXCEEDED', 'PROGRAM_DEADLINE_EXCEEDED'],
    );
    // Not started, not looked for, not asked its version (security review of 43e51afb, LOW 5).
    assert.deepEqual((await readdir(r.record)).sort(), [
      'answer-judge.question',
      'answer-linear.title',
      'answer-session.context',
    ]);
  } finally {
    await r.close();
  }
});

test('an account taken out of the workspace while its part waits its turn never starts the program', {
  skip: POSIX_ONLY,
}, async () => {
  const r = await rig();
  try {
    // A run already in the first part's folder holds it for a second; the parts of the Analyse wait behind it.
    await standIn(r, 'claude', { after: 'if grep -q "^hold$" "$d/stdin"; then sleep 1; fi' });
    await answers(r, (after) => claudeResult(suggestionOf(after)));
    const runner = new SubscriptionRunner({ env: hostEnv(r), temporary: [], candidates: { claude: [], codex: [] } });
    const holding = runner.run(
      { job: 'analyse', program: 'claude', slot: 0, request: Buffer.from('hold\n') },
      { beforeStart: () => undefined, beforeWrite: () => undefined },
      { root: r.store.paths.root },
    );
    // Enabled when the Analyse is asked; taken out of acme at once after, while the first part waits.
    let reads = 0;
    const config = {
      load: async () => {
        reads += 1;
        return configValue({ claude: { in: reads === 1 ? ['acme'] : ['northwind'] } });
      },
    };
    const { model } = await service(r, { config, runner }).analyse({ ruleId: RULE, provider: 'claude' });
    assert.equal((await holding).kind, 'text', 'the run that held the folder ran');
    assert.deepEqual({ ran: model.ran, reason: model.reason }, { ran: false, reason: 'AI_ACCOUNT_NOT_ENABLED' });
    assert.ok(reads > 1, 'each part read the account’s reach again');
    // Only the holding run reached the program: the first part's folder holds its stdin, and no other part ran.
    assert.equal(await recorded(r, subscriptionAnalyseFolder(0), 'stdin'), 'hold\n');
    for (const slot of [1, 2]) assert.equal(await recorded(r, subscriptionAnalyseFolder(slot), 'stdin'), null);
  } finally {
    await r.close();
  }
});

test('the runner builds a run only from its own closed jobs: anything else starts nothing', {
  skip: POSIX_ONLY,
}, async () => {
  const r = await rig();
  try {
    await standIn(r, 'claude');
    const runner = new SubscriptionRunner({ env: hostEnv(r), temporary: [], candidates: { claude: [], codex: [] } });
    const gates = { beforeStart: () => undefined, beforeWrite: () => undefined };
    for (const spec of [
      { job: 'describe', program: 'claude', request: Buffer.from('x') },
      { job: 'analyse', program: 'claude', request: Buffer.from('x') },
      { job: 'analyse', program: 'claude', slot: 6, request: Buffer.from('x') },
      { job: 'analyse', program: 'claude', slot: Number.NaN, request: Buffer.from('x') },
      { job: 'analyse', program: 'claude', slot: 0.5, request: Buffer.from('x') },
      { job: 'analyse', program: 'gemini', slot: 0, request: Buffer.from('x') },
      { job: 'analyse', program: 'claude', slot: 0, request: 'x' },
      // A caller's own flags, folder or cap are not read.
      { job: 'judge', program: 'claude', request: Buffer.from('x'), args: () => ['--bare'], folder: 'elsewhere' },
    ]) {
      const result = await runner.run(spec as never, gates, { root: r.store.paths.root });
      if ((spec as { args?: unknown }).args !== undefined) {
        assert.notEqual(result.kind === 'refused' ? result.code : null, 'PROGRAM_UNAVAILABLE');
        const argv = ((await recorded(r, 'subscription-judge', 'argv')) ?? '').split('\0').slice(0, -1);
        assert.deepEqual(argv, [...CLAUDE_JUDGE_FLAGS], 'judging’s own flags, in its own folder');
        continue;
      }
      assert.deepEqual(result, { kind: 'refused', code: 'PROGRAM_UNAVAILABLE', preIo: true }, JSON.stringify(spec));
    }
    assert.equal(await readFile(join(r.record, 'versions'), 'utf8').catch(() => ''), 'asked\n', 'asked only once');
  } finally {
    await r.close();
  }
});

test('Analyse’s provider is one of its four, read strictly', () => {
  for (const provider of ['claude', 'codex', 'openrouter', 'anthropic'])
    assert.equal(parseRuleAnalyseArguments({ ruleId: RULE, provider }).provider, provider);
  for (const provider of ['claude-cli', 'Claude', 'ollama', 'subscription-claude', ''])
    assert.throws(
      () => parseRuleAnalyseArguments({ ruleId: RULE, provider }),
      /Analyse's provider is claude, codex, openrouter or anthropic/u,
      provider,
    );
});
