import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { AI_ACCOUNTS, JUDGE_ROUTE_IDS, judgeRouteAccount, SUBSCRIPTION_JUDGE_ROUTE_IDS } from '@agentcomms/core';
import type { CanonicalFullRuleDocument, TargetDocument } from '../src/domain/activation-documents.ts';
import { aiAccountOf, aiAccountsUsedBy } from '../src/domain/ai-accounts.ts';
import { ANALYSE_CHOICES } from '../src/domain/analyse-model.ts';
import { DESCRIBE_PROVIDERS } from '../src/domain/describe-brief.ts';
import { flowJudgeDocuments } from '../src/domain/flow.ts';
import {
  JUDGE_JOB_ROUTE_IDS,
  JUDGE_LOCAL_ROUTE,
  JUDGE_ROUTES,
  JUDGE_SUBSCRIPTION_ROUTES,
} from '../src/domain/judge-routes.ts';
import type { CanonicalJudgeDocument } from '../src/domain/judges.ts';
import { EVENT_SECRET_PROVIDERS } from '../src/domain/providers.ts';
import { SESSION_PROVIDERS } from '../src/domain/session-target.ts';
import { judgeRoutes } from '../src/operations/judges.ts';

/*
 * One mapping from a job to its AI account (design 2026-11-06-workspaces WS27), held against the routes table and the
 * lists it answers to. `acme` is a made-up organisation.
 */

const KNOWN = new Set(AI_ACCOUNTS.map(({ id }) => id));

function judgeOn(route: (typeof JUDGE_ROUTES)[number]): CanonicalJudgeDocument {
  return {
    judgeId: 'judge-a',
    version: 1,
    kind: route.kind,
    provider: route.provider,
    model: route.model,
    endpoint: route.endpoint,
    promptTemplate: 'decide',
    protocol: 'noul',
  } as CanonicalJudgeDocument;
}

const LOCAL = {
  judgeId: 'judge-local',
  version: 1,
  kind: 'local-endpoint',
  provider: 'someone-named-this',
  model: 'tiny',
  endpoint: 'http://127.0.0.1:11434/v1/chat/completions',
  approvedAddressSet: ['127.0.0.1'],
  promptTemplate: 'decide',
  protocol: 'noul',
} as unknown as CanonicalJudgeDocument;

const LAYA = {
  judgeId: 'judge-laya',
  version: 1,
  kind: 'laya',
  provider: 'laya',
  model: 'entry',
  promptTemplate: 'classify',
} as unknown as CanonicalJudgeDocument;

const ask = (judge: CanonicalJudgeDocument) => ({ judge, question: 'Is it?', inputs: ['/subject'] });

function session(over: Partial<Extract<TargetDocument, { kind: 'session' }>> = {}): TargetDocument {
  return {
    targetId: 'target-session',
    version: 1,
    kind: 'session',
    find: { folder: '/example/work/acme' },
    ifNone: 'start',
    provider: 'codex',
    mode: 'manual',
    ifBusy: 'queue',
    context: [],
    ...over,
  } as TargetDocument;
}

function rule(over: Record<string, unknown>): CanonicalFullRuleDocument {
  return { source: { accountIds: [] }, targets: [], subscribers: [], ...over } as unknown as CanonicalFullRuleDocument;
}

test('each route’s judge maps to its provider, for both hosted kinds', () => {
  assert.ok(JUDGE_ROUTES.some((route) => route.kind === 'typesafe'));
  assert.ok(JUDGE_ROUTES.some((route) => route.kind === 'decision-model'));
  for (const route of JUDGE_ROUTES) assert.equal(aiAccountOf({ judge: judgeOn(route) }), route.provider, route.id);
});

test('a local-endpoint judge is ollama, whatever it calls its provider', () => {
  assert.equal(aiAccountOf({ judge: LOCAL }), 'ollama');
});

test('a Laya judge is laya', () => {
  assert.equal(aiAccountOf({ judge: LAYA }), 'laya');
});

test('claude-cli is claude', () => {
  assert.equal(aiAccountOf({ describe: 'claude-cli' }), 'claude');
  assert.equal(aiAccountOf({ describe: 'openrouter' }), 'openrouter');
  assert.equal(aiAccountOf({ describe: 'anthropic' }), 'anthropic');
});

test('a session is its provider; a generate part and Analyse are theirs', () => {
  assert.equal(aiAccountOf({ session: 'claude' }), 'claude');
  assert.equal(aiAccountOf({ session: 'codex' }), 'codex');
  assert.equal(aiAccountOf({ generate: 'openrouter' }), 'openrouter');
  assert.equal(aiAccountOf({ analyse: 'anthropic' }), 'anthropic');
});

test('a document of a kind this release does not have is no account: it throws, and callers read that as refused', () => {
  assert.throws(() => aiAccountOf({ judge: { kind: 'later' } as unknown as CanonicalJudgeDocument }));
  assert.throws(() => aiAccountOf({ describe: 'later' as 'claude-cli' }));
});

test('every account a mapping can give is in AI_ACCOUNTS', () => {
  const given = [
    ...JUDGE_ROUTES.map((route) => aiAccountOf({ judge: judgeOn(route) })),
    aiAccountOf({ judge: LOCAL }),
    aiAccountOf({ judge: LAYA }),
    ...SESSION_PROVIDERS.map((provider) => aiAccountOf({ session: provider })),
    ...DESCRIBE_PROVIDERS.map((provider) => aiAccountOf({ describe: provider })),
    ...ANALYSE_CHOICES.map((choice) => aiAccountOf({ analyse: choice })),
    aiAccountOf({ generate: 'openrouter' }),
    aiAccountOf({ generate: 'anthropic' }),
  ];
  assert.ok(given.length > 0);
  for (const account of given) assert.ok(KNOWN.has(account), account);
  // And the list has nothing no job can run on.
  assert.deepEqual([...KNOWN].sort(), [...new Set(given)].sort());
});

test('every key slot but Linear’s is an AI account, and Linear is not one', () => {
  for (const provider of EVENT_SECRET_PROVIDERS) assert.equal(KNOWN.has(provider), provider !== 'linear', provider);
});

test('the Rust allow-list’s key words are the same accounts, less Linear', async () => {
  const allowlist = await readFile(
    join(import.meta.dirname, '../../../apps/desktop/src-tauri/src/allowlist.rs'),
    'utf8',
  );
  const block = /impl KeyProvider \{[\s\S]*?pub fn word\(self\)[\s\S]*?\n {4}\}/u.exec(allowlist)?.[0];
  assert.ok(block, 'KeyProvider has its word()');
  const words = [...block.matchAll(/=> "([a-z-]+)"/gu)].map((match) => match[1] as string);
  assert.ok(words.includes('linear'), 'the search must find Linear, or finding nothing would pass');
  for (const word of words) assert.equal(KNOWN.has(word), word !== 'linear', word);
});

test('used by: the gate judge', () => {
  const [route] = JUDGE_ROUTES;
  assert.ok(route);
  assert.deepEqual(aiAccountsUsedBy(rule({ agentic: ask(judgeOn(route)) })), [
    { account: route.provider, via: 'judge', step: null },
  ]);
});

test('used by: flow judges and route judges, by their step', () => {
  const [route] = JUDGE_ROUTES;
  assert.ok(route);
  const flow = {
    steps: {
      ask: { kind: 'judge', ask: ask(judgeOn(route)), next: {} },
      choose: { kind: 'route', candidates: [], by: ['judge'], judge: ask(LOCAL), inputs: [], next: {} },
      hints: { kind: 'route', candidates: [], by: ['hints'], inputs: [], next: {} },
    },
  };
  const uses = aiAccountsUsedBy(rule({ flow }));
  assert.deepEqual(uses, [
    { account: route.provider, via: 'judge', step: 'ask' },
    { account: 'ollama', via: 'judge', step: 'choose' },
  ]);
  // The document lists the same judges as the rest of the event service reads them.
  assert.deepEqual(
    flowJudgeDocuments(rule({ flow }) as Pick<CanonicalFullRuleDocument, 'flow'>).map((judge) =>
      aiAccountOf({ judge }),
    ),
    uses.map(({ account }) => account),
  );
});

test('used by: session targets and their generate parts', () => {
  const target = session({
    provider: 'codex',
    context: [
      { text: 'Look at this.' },
      { generate: { provider: 'anthropic', model: 'm', instruction: 'Sum it up.', from: ['/subject'] } },
    ],
  } as Partial<Extract<TargetDocument, { kind: 'session' }>>);
  assert.deepEqual(aiAccountsUsedBy(rule({ targets: [target] })), [
    { account: 'codex', via: 'session', step: null },
    { account: 'anthropic', via: 'generate', step: null },
  ]);
});

test('used by: find and start steps', () => {
  const flow = {
    steps: {
      find: { kind: 'find-session', in: { thread: true }, provider: 'claude', next: {} },
      start: { kind: 'start-session', in: { thread: true }, provider: 'codex', mode: 'manual', next: {} },
    },
  };
  assert.deepEqual(aiAccountsUsedBy(rule({ flow })), [
    { account: 'claude', via: 'session', step: 'find' },
    { account: 'codex', via: 'session', step: 'start' },
  ]);
});

test('used by: targets that run no model, and steps that ask none, use none', () => {
  const flow = {
    steps: {
      a: { kind: 'condition', next: {} },
      b: { kind: 'worktree', project: 'h', next: {} },
      c: { kind: 'deliver', target: { targetId: 'hook', version: 1 }, next: {} },
      d: { kind: 'wait', next: {} },
      e: { kind: 'notify', next: {} },
      f: { kind: 'split', branches: [] },
      g: { kind: 'raise', next: {} },
      h: { kind: 'route', candidates: [], by: ['hints'], inputs: [], next: {} },
    },
  };
  const targets = ['dry-run', 'webhook', 'sse', 'queue', 'linear', 'linear-change'].map((kind) => ({
    kind,
    team: { id: 'team-1', key: 'ENG' },
  }));
  assert.deepEqual(aiAccountsUsedBy(rule({ flow, targets })), []);
});

test('used by: each place once', () => {
  const generate = { generate: { provider: 'openrouter', model: 'm', instruction: 'Sum it up.', from: [] } };
  const target = session({ provider: 'claude', context: [generate, generate] } as never);
  assert.deepEqual(aiAccountsUsedBy(rule({ targets: [target, { ...target, targetId: 'another' }] })), [
    { account: 'claude', via: 'session', step: null },
    { account: 'openrouter', via: 'generate', step: null },
  ]);
});

test('a stored step of a kind this release does not have refuses rather than using nothing', () => {
  assert.throws(() => aiAccountsUsedBy(rule({ flow: { steps: { later: { kind: 'later' } } } })));
  assert.throws(() => aiAccountsUsedBy(rule({ targets: [{ kind: 'later' }] })));
  assert.throws(() => aiAccountsUsedBy(rule({ targets: [session({ context: [{ later: true }] } as never)] })));
});

test('every route’s id says its account, as core reads it with no table', () => {
  assert.ok(JUDGE_ROUTES.length > 0);
  for (const route of JUDGE_ROUTES) assert.equal(judgeRouteAccount(route.id), route.provider, route.id);
  // This Mac's route runs on the local AI account, as a local-endpoint judge does.
  assert.equal(judgeRouteAccount(JUDGE_LOCAL_ROUTE.id), 'ollama');
  assert.equal(JUDGE_LOCAL_ROUTE.id, 'this-mac-ollama');
  for (const bad of ['', 'no-such-provider', 'NOT A WORD', 'jev-1.14-linear', 'jev-1.14-claude'])
    assert.equal(judgeRouteAccount(bad), null, bad);
  // Core can't read the table, so it holds its own list, and this holds the two together: a new route fails here first.
  assert.deepEqual([...JUDGE_ROUTE_IDS].sort(), [...JUDGE_JOB_ROUTE_IDS].sort());
  assert.deepEqual(JUDGE_JOB_ROUTE_IDS, [
    ...JUDGE_ROUTES.map(({ id }) => id),
    ...JUDGE_SUBSCRIPTION_ROUTES.map(({ id }) => id),
    JUDGE_LOCAL_ROUTE.id,
  ]);
  // A subscription's route runs on that subscription (owner decision 2026-11-18), and core marks it as one.
  for (const route of JUDGE_SUBSCRIPTION_ROUTES) assert.equal(judgeRouteAccount(route.id), route.provider, route.id);
  assert.deepEqual([...SUBSCRIPTION_JUDGE_ROUTE_IDS].sort(), JUDGE_SUBSCRIPTION_ROUTES.map(({ id }) => id).sort());
  for (const crafted of [
    'not-a-route-at-all-openrouter',
    'x-anthropic',
    'jev-9.99-openrouter',
    'jev-1.14-ollama',
    'x-ollama',
    'this-mac-laya',
    'laya',
    // A subscription is an account only on its own route: an id that merely ends with its word is none.
    'x-claude',
    'jev-1.14-claude',
    'subscription-ollama',
    'this-mac-codex',
  ])
    assert.equal(judgeRouteAccount(crafted), null, crafted);
});

test('judge routes says each route’s AI account', async () => {
  const { routes } = await judgeRoutes();
  assert.ok(routes.length > 0);
  for (const route of routes) assert.equal(route.aiAccount, route.provider, route.id);
  assert.equal(routes.find((route) => route.id === JUDGE_LOCAL_ROUTE.id)?.aiAccount, 'ollama');
  // The account `aiAccountOf` gives a local-endpoint judge is the one this route names.
  assert.equal(aiAccountOf({ judge: { kind: 'local-endpoint' } as CanonicalJudgeDocument }), 'ollama');
});
