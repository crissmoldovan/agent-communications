import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { STEP_KINDS } from '@agentcomms/events';
import {
  type CanonicalFullRuleDocument,
  RULE_DOCUMENT_KEYS,
  type TargetDocument,
} from '../src/domain/activation-documents.ts';
import { aiAccountsUsedBy } from '../src/domain/ai-accounts.ts';
import { WALL_KEYS, type WallRef, wallRefs } from '../src/domain/wall-refs.ts';

/*
 * `wallRefs` (design 2026-11-06-workspaces WS20.1, §5.1): one test per row of the design's table, then what holds it total.
 * `acme` and `northwind` are made-up organisations, and these documents are written by hand: nothing here runs them.
 */

const LOCAL_JUDGE = { judgeId: 'judge-a', version: 1, kind: 'local-endpoint', provider: 'x' };
const HOSTED_JUDGE = { judgeId: 'judge-b', version: 1, kind: 'typesafe', provider: 'typesafe' };
const ask = (judge: unknown) => ({ judge, question: 'Is it?', inputs: ['/subject'] });

function rule(over: Record<string, unknown> = {}): CanonicalFullRuleDocument {
  return {
    ruleId: 'rule-a',
    version: 1,
    source: { channel: 'gmail', accountIds: ['acc_a'], options: {} },
    targets: [],
    subscribers: [],
    judges: [],
    ...over,
  } as unknown as CanonicalFullRuleDocument;
}

const flow = (steps: Record<string, unknown>, more: Record<string, unknown> = {}) => ({
  flow: { flowVersion: 1, start: 'a', steps, limits: {}, ...more },
});

/** The references past the trigger accounts every workflow has. */
const refs = (over: Record<string, unknown>): readonly WallRef[] => wallRefs(rule(over)).slice(1);

const target = (kind: string, more: Record<string, unknown> = {}): TargetDocument =>
  ({ targetId: `t-${kind}`, version: 2, kind, ...more }) as unknown as TargetDocument;
const own = (id: string, step: string | null = null): WallRef => ({ kind: 'target', targetId: id, version: 2, step });

const CANDIDATES = [
  { projectId: 'site', name: 'Site', folders: ['/example/work/acme/site'], worktreeRoot: null },
  {
    projectId: 'tools',
    name: 'Tools',
    folders: ['/example/work/acme/tools', '/example/work/acme/tools-wt'],
    worktreeRoot: null,
  },
];
const route = { kind: 'route', by: ['hints'], inputs: [], candidates: CANDIDATES, next: {} };
/** A Linear connection and team a step names itself (design 2026-11-22-describe-linear §6). */
const ACME_LINEAR = {
  connection: { id: 'lnc_acmeACMEacmeACME', organization: '8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21' },
  team: { id: '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11', key: 'ACME' },
};
const team = {
  kind: 'team',
  candidates: [
    { outcome: 'acme', ...ACME_LINEAR, about: 'Bugs in the site' },
    {
      outcome: 'ops',
      ...ACME_LINEAR,
      team: { id: '1c7b7f1f-9b9f-4d66-8e8d-7b2d1f9c9d22', key: 'OPS' },
      about: 'Outages',
    },
  ],
  judge: ask(LOCAL_JUDGE),
  inputs: ['/subject'],
  next: {},
};
const findIssue = { kind: 'find-issue', in: ACME_LINEAR, withinDays: 30, next: {} };
const projectRefs = (step: string, makesWorktree = false): readonly WallRef[] =>
  CANDIDATES.map(({ projectId, folders }) => ({
    kind: 'project',
    projectId,
    folders,
    worktreeRoots: makesWorktree ? folders.map((folder) => `${folder}-wt`) : [],
    step,
  }));

test('trigger accounts', () => {
  assert.deepEqual(wallRefs(rule({ source: { accountIds: ['acc_a', 'ibx_b'] } })), [
    { kind: 'trigger-accounts', accountIds: ['acc_a', 'ibx_b'] },
  ]);
});

test('webhook and SSE targets', () => {
  assert.deepEqual(refs({ targets: [target('webhook')] }), [own('t-webhook')]);
  assert.deepEqual(refs({ targets: [target('sse')] }), [own('t-sse')]);
});

test('subscribers bound by SSE targets', () => {
  assert.deepEqual(refs({ subscribers: [{ subscriberId: 'stream', version: 3 }] }), [
    { kind: 'subscriber', subscriberId: 'stream', version: 3 },
  ]);
});

test('queue target’s lane', () => {
  assert.deepEqual(refs({ targets: [target('queue')] }), [own('t-queue')]);
  assert.deepEqual(refs({ targets: [target('queue', { lane: { name: 'billing' } })] }), [
    own('t-queue'),
    { kind: 'lane', lane: 'billing', step: null },
  ]);
});

const session = (find: unknown, context: unknown[] = []) =>
  target('session', { find, provider: 'codex', mode: 'manual', context });
const sessionAccount: WallRef = { kind: 'ai-account', account: 'codex', via: 'session', step: null };

test('find.folder and Place folder', () => {
  assert.deepEqual(refs({ targets: [session({ folder: '/example/work/acme/site' })] }), [
    own('t-session'),
    { kind: 'folder', path: '/example/work/acme/site', via: 'session-target', step: null },
    sessionAccount,
  ]);
  const start = {
    kind: 'start-session',
    in: { folder: '/example/work/acme/site' },
    provider: 'claude',
    mode: 'plan',
    next: {},
  };
  assert.deepEqual(refs(flow({ s: start })), [
    { kind: 'ai-account', account: 'claude', via: 'session', step: 's' },
    { kind: 'folder', path: '/example/work/acme/site', via: 'place', step: 's' },
  ]);
});

test('find.lane and Place lane', () => {
  assert.deepEqual(refs({ targets: [session({ lane: 'billing' })] }), [
    own('t-session'),
    { kind: 'lane', lane: 'billing', step: null },
    sessionAccount,
  ]);
  const find = { kind: 'find-session', in: { lane: 'billing' }, provider: 'claude', next: {} };
  assert.deepEqual(refs(flow({ s: find })), [
    { kind: 'ai-account', account: 'claude', via: 'session', step: 's' },
    { kind: 'lane', lane: 'billing', step: 's' },
  ]);
});

test('a session target the flow chose has no folder or lane of its own', () => {
  assert.deepEqual(refs({ targets: [session({ flow: true })] }), [own('t-session'), sessionAccount]);
});

test('file parts', () => {
  assert.deepEqual(refs({ targets: [session({ flow: true }, [{ file: '/example/work/acme/notes.md' }])] }), [
    own('t-session'),
    sessionAccount,
    { kind: 'folder', path: '/example/work/acme/notes.md', via: 'file', step: null },
  ]);
});

test('session, find and start providers', () => {
  const find = { kind: 'find-session', in: { thread: true }, provider: 'claude', next: {} };
  const start = { kind: 'start-session', in: { thread: true }, provider: 'codex', mode: 'manual', next: {} };
  assert.deepEqual(refs({ ...flow({ f: find, s: start }), targets: [session({ flow: true })] }), [
    own('t-session'),
    sessionAccount,
    { kind: 'ai-account', account: 'claude', via: 'session', step: 'f' },
    { kind: 'ai-account', account: 'codex', via: 'session', step: 's' },
  ]);
});

test('generate parts', () => {
  const generate = { provider: 'anthropic', model: 'm', instruction: 'Sum it up.', from: [] };
  assert.deepEqual(refs({ targets: [session({ flow: true }, [{ text: 'x' }, { generate }])] }), [
    own('t-session'),
    sessionAccount,
    { kind: 'ai-account', account: 'anthropic', via: 'generate', step: null },
  ]);
});

test('gate, flow and route judges', () => {
  assert.deepEqual(refs({ agentic: ask(LOCAL_JUDGE) }), [
    { kind: 'ai-account', account: 'ollama', via: 'judge', step: null },
  ]);
  assert.deepEqual(refs(flow({ ask: { kind: 'judge', ask: ask(HOSTED_JUDGE), next: {} } })), [
    { kind: 'ai-account', account: 'typesafe', via: 'judge', step: 'ask' },
  ]);
  assert.deepEqual(refs(flow({ pick: { ...route, candidates: [], by: ['judge'], judge: ask(LOCAL_JUDGE) } })), [
    { kind: 'ai-account', account: 'ollama', via: 'judge', step: 'pick' },
  ]);
});

test('Linear and Linear change', () => {
  const team = { id: 'team-1', key: 'ENG' };
  const connection = { id: 'lnc_aaaaaaaaaaaaaaaa', organization: 'org-1' };
  assert.deepEqual(refs({ targets: [target('linear', { team })] }), [
    own('t-linear'),
    { kind: 'linear', targetId: 't-linear', version: 2, teamId: 'team-1', connection: null, step: null },
  ]);
  assert.deepEqual(refs({ targets: [target('linear-change', { team, connection })] }), [
    own('t-linear-change'),
    {
      kind: 'linear',
      targetId: 't-linear-change',
      version: 2,
      teamId: 'team-1',
      connection: 'lnc_aaaaaaaaaaaaaaaa',
      step: null,
    },
  ]);
});

test('route candidates and Place project', () => {
  const start = { kind: 'start-session', in: { project: 'pick' }, provider: 'claude', mode: 'plan', next: {} };
  assert.deepEqual(refs(flow({ pick: route, s: start })), [
    ...projectRefs('pick'),
    { kind: 'ai-account', account: 'claude', via: 'session', step: 's' },
    ...projectRefs('s'),
  ]);
});

test('Place worktree and a worktree step resolve to their route’s candidates', () => {
  const worktree = { kind: 'worktree', project: 'pick', next: {} };
  const start = { kind: 'start-session', in: { worktree: 'make' }, provider: 'claude', mode: 'acceptEdits', next: {} };
  assert.deepEqual(refs(flow({ pick: route, make: worktree, s: start })), [
    ...projectRefs('make', true),
    ...projectRefs('pick'),
    { kind: 'ai-account', account: 'claude', via: 'session', step: 's' },
    ...projectRefs('s', true),
  ]);
});

test('flow.on.raised', () => {
  const notify = { kind: 'notify', text: 'x', next: {} };
  assert.deepEqual(refs(flow({ a: notify }, { on: { raised: ['acme.*'], withinMs: 1 } })), [
    { kind: 'chain', pattern: 'acme.*' },
  ]);
});

test('Place thread, notify, condition, wait, split and a dry-run target give nothing', () => {
  assert.deepEqual(
    refs({
      targets: [target('dry-run')],
      ...flow({
        a: { kind: 'condition', when: {}, next: {} },
        b: { kind: 'wait', for: { time: { afterMs: 1 } }, timeoutMs: 1, next: {} },
        c: { kind: 'notify', text: 'x', next: {} },
        d: { kind: 'split', branches: ['a', 'b'] },
        e: { kind: 'raise', name: 'x', next: {} },
        f: { kind: 'deliver', target: { targetId: 't-dry-run', version: 2 }, next: {} },
      }),
    }),
    [],
  );
  const find = { kind: 'find-session', in: { thread: true }, provider: 'claude', next: {} };
  assert.deepEqual(refs(flow({ a: find })), [{ kind: 'ai-account', account: 'claude', via: 'session', step: 'a' }]);
});

test('a target a deliver step names is read once, under that step', () => {
  const deliver = (id: string) => ({ kind: 'deliver', target: { targetId: id, version: 2 }, next: {} });
  assert.deepEqual(
    refs({
      targets: [target('queue', { lane: { name: 'billing' } }), target('webhook')],
      ...flow({ give: deliver('t-queue'), also: deliver('t-queue') }),
    }),
    [own('t-queue', 'also'), { kind: 'lane', lane: 'billing', step: 'also' }, own('t-webhook')],
  );
});

test('a deliver step whose target the document does not hold is still a reference', () => {
  assert.deepEqual(refs(flow({ give: { kind: 'deliver', target: { targetId: 'gone', version: 2 }, next: {} } })), [
    { kind: 'target', targetId: 'gone', version: 2, step: 'give' },
  ]);
});

test('each place once', () => {
  const generate = { provider: 'openrouter', model: 'm', instruction: 'x', from: [] };
  const twice = target('session', { find: { flow: true }, provider: 'claude', context: [{ generate }, { generate }] });
  assert.equal(
    wallRefs(rule({ targets: [twice] })).filter((ref) => ref.kind === 'ai-account' && ref.via === 'generate').length,
    1,
  );
});

// Totality.

test('every RULE_DOCUMENT_KEYS key is classified', () => {
  assert.deepEqual(Object.keys(WALL_KEYS).sort(), [...RULE_DOCUMENT_KEYS].sort());
});

test('a field’s classification holds what it gave', () => {
  const everything = rule({
    agentic: ask(LOCAL_JUDGE),
    subscribers: [{ subscriberId: 'stream', version: 1 }],
    targets: [
      target('queue', { lane: { name: 'billing' } }),
      target('session', { find: { folder: '/example/f' }, provider: 'claude', context: [] }),
      target('linear', { team: { id: 't', key: 'T' } }),
    ],
  });
  const declared = new Set([...WALL_KEYS.source, ...WALL_KEYS.agentic, ...WALL_KEYS.subscribers, ...WALL_KEYS.targets]);
  for (const ref of wallRefs(everything)) assert.ok(declared.has(ref.kind), ref.kind);
  for (const kind of declared)
    assert.ok(
      wallRefs(everything).some((ref) => ref.kind === kind),
      `${kind} was given`,
    );
});

test('every step kind is classified', () => {
  // Each kind reaches the visitor, and only an unknown one throws.
  for (const kind of STEP_KINDS) {
    const step =
      kind === 'route'
        ? route
        : kind === 'worktree'
          ? { kind, project: 'pick', next: {} }
          : kind === 'deliver'
            ? { kind, target: { targetId: 't', version: 1 }, next: {} }
            : kind === 'judge'
              ? { kind, ask: ask(LOCAL_JUDGE), next: {} }
              : kind === 'team'
                ? team
                : kind === 'find-issue'
                  ? findIssue
                  : kind === 'find-session' || kind === 'start-session'
                    ? { kind, in: { thread: true }, provider: 'claude', next: {} }
                    : { kind, next: {} };
    assert.doesNotThrow(() => wallRefs(rule(flow({ pick: route, a: step }))), kind);
  }
});

test('Which team? and Find the thread’s issue reach their own Linear connection and team, and the team step’s judge', () => {
  const refs = wallRefs(rule(flow({ pick: route, a: team, b: findIssue })));
  const linear = refs.filter((ref) => ref.kind === 'linear-team');
  assert.deepEqual(linear, [
    { kind: 'linear-team', ...ACME_LINEAR, step: 'a' },
    {
      kind: 'linear-team',
      connection: ACME_LINEAR.connection,
      team: { id: '1c7b7f1f-9b9f-4d66-8e8d-7b2d1f9c9d22', key: 'OPS' },
      step: 'a',
    },
    { kind: 'linear-team', ...ACME_LINEAR, step: 'b' },
  ]);
  assert.ok(refs.some((ref) => ref.kind === 'ai-account' && ref.via === 'judge' && ref.step === 'a'));
  assert.ok(WALL_KEYS.flow.includes('linear-team'));
});

test('an unknown target kind, step kind, context part or Place throws', () => {
  const session = (context: unknown[]) => target('session', { find: { flow: true }, provider: 'claude', context });
  const cases = [
    { targets: [{ kind: 'later', targetId: 'x', version: 1 }] },
    flow({ a: { kind: 'later' } }),
    { targets: [session([{ later: true }])] },
    flow({ a: { kind: 'find-session', in: { later: true }, provider: 'claude', next: {} } }),
    { targets: [target('session', { find: { later: true }, provider: 'claude', context: [] })] },
  ];
  for (const over of cases) assert.throws(() => wallRefs(rule(over)), TypeError, JSON.stringify(over));
});

test('aiAccountsUsedBy agrees with wallRefs', async () => {
  const document = rule({
    agentic: ask(HOSTED_JUDGE),
    targets: [target('session', { find: { flow: true }, provider: 'codex', context: [] })],
    ...flow({ find: { kind: 'find-session', in: { lane: 'billing' }, provider: 'claude', next: {} } }),
  });
  const fromRefs = wallRefs(document).flatMap((ref) =>
    ref.kind === 'ai-account' ? [{ account: ref.account, via: ref.via, step: ref.step }] : [],
  );
  assert.equal(fromRefs.length, 3);
  assert.deepEqual(aiAccountsUsedBy(document), fromRefs);
  // One derives from the other: the source says so, so there can be no second walk of a document to drift.
  const source = await readFile(new URL('../src/domain/ai-accounts.ts', import.meta.url), 'utf8');
  assert.match(source, /wallRefs\(rule\)\.flatMap/u);
  assert.doesNotMatch(source, /function (partUses|targetUses|stepUses)/u);
});
