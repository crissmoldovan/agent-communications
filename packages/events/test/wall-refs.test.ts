import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type ContextPart,
  contextPartWallRefs,
  FLOW_FIELDS,
  type FlowDocumentV1,
  flowWallRefs,
  STEP_KINDS,
  STEP_REFS,
} from '../src/index.ts';

/* What a workflow's flow reaches outside itself (design 2026-11-06-workspaces §5.1). Made-up names only. */

const JUDGE = { judge: { judgeId: 'judge-a', version: 1 }, question: 'Is it?', inputs: ['/subject'] };

const flow = (steps: Readonly<Record<string, unknown>>, more: Readonly<Record<string, unknown>> = {}) =>
  ({ flowVersion: 1, start: 'a', steps, limits: {}, ...more }) as unknown as FlowDocumentV1;

const route = {
  kind: 'route',
  by: ['hints'],
  inputs: [],
  candidates: [
    { projectId: 'site', name: 'Site', folders: ['/example/work/acme/site'], worktreeRoot: null },
    { projectId: 'console', name: 'Console', folders: ['/example/work/acme/console'], worktreeRoot: null },
  ],
  next: {},
};

const projectRefs = (step: string, makesWorktree = false) => [
  {
    kind: 'project',
    projectId: 'site',
    folders: ['/example/work/acme/site'],
    worktreeRoots: makesWorktree ? ['/example/work/acme/site-wt'] : [],
    step,
  },
  {
    kind: 'project',
    projectId: 'console',
    folders: ['/example/work/acme/console'],
    worktreeRoots: makesWorktree ? ['/example/work/acme/console-wt'] : [],
    step,
  },
];

test('a route step reaches its candidates, and its judge when it has one', () => {
  assert.deepEqual(flowWallRefs(flow({ choose: route })), projectRefs('choose'));
  assert.deepEqual(flowWallRefs(flow({ choose: { ...route, judge: JUDGE } })), [
    ...projectRefs('choose'),
    { kind: 'judge', judge: JUDGE, step: 'choose' },
  ]);
});

test('a judge step reaches its judge', () => {
  assert.deepEqual(flowWallRefs(flow({ ask: { kind: 'judge', ask: JUDGE, next: {} } })), [
    { kind: 'judge', judge: JUDGE, step: 'ask' },
  ]);
});

for (const kind of ['find-session', 'start-session']) {
  const step = (place: unknown) => ({ kind, in: place, provider: 'codex', mode: 'manual', next: {} });
  const session = (id: string) => ({ kind: 'session', provider: 'codex', step: id });

  test(`${kind}: a folder place`, () => {
    assert.deepEqual(flowWallRefs(flow({ s: step({ folder: '/example/work/acme/site' }) })), [
      session('s'),
      { kind: 'folder', path: '/example/work/acme/site', via: 'place', step: 's' },
    ]);
  });

  test(`${kind}: a lane place`, () => {
    assert.deepEqual(flowWallRefs(flow({ s: step({ lane: 'billing' }) })), [
      session('s'),
      { kind: 'lane', lane: 'billing', step: 's' },
    ]);
  });

  test(`${kind}: a project place resolves to its route's candidates`, () => {
    assert.deepEqual(flowWallRefs(flow({ choose: route, s: step({ project: 'choose' }) })), [
      ...projectRefs('choose'),
      session('s'),
      ...projectRefs('s'),
    ]);
  });

  test(`${kind}: a worktree place resolves to its route's candidates`, () => {
    const worktree = { kind: 'worktree', project: 'choose', next: {} };
    assert.deepEqual(flowWallRefs(flow({ choose: route, make: worktree, s: step({ worktree: 'make' }) })), [
      ...projectRefs('choose'),
      ...projectRefs('make', true),
      session('s'),
      ...projectRefs('s', true),
    ]);
  });

  test(`${kind}: a thread place reaches only its session's provider`, () => {
    assert.deepEqual(flowWallRefs(flow({ s: step({ thread: true }) })), [session('s')]);
  });
}

test('a worktree step resolves to its route’s candidates', () => {
  const worktree = { kind: 'worktree', project: 'choose', next: {} };
  assert.deepEqual(flowWallRefs(flow({ choose: route, make: worktree })), [
    ...projectRefs('choose'),
    ...projectRefs('make', true),
  ]);
});

test('a worktree step reaches the root its candidate names, or the default beside its folder', () => {
  const named = {
    ...route,
    candidates: [
      {
        projectId: 'site',
        name: 'Site',
        folders: ['/example/work/acme/site'],
        worktreeRoot: '/example/work/acme/trees',
      },
    ],
  };
  const worktree = { kind: 'worktree', project: 'choose', next: {} };
  assert.deepEqual(flowWallRefs(flow({ choose: named, make: worktree })), [
    {
      kind: 'project',
      projectId: 'site',
      folders: ['/example/work/acme/site'],
      worktreeRoots: [],
      step: 'choose',
    },
    {
      kind: 'project',
      projectId: 'site',
      folders: ['/example/work/acme/site'],
      worktreeRoots: ['/example/work/acme/trees'],
      step: 'make',
    },
  ]);
});

test('a deliver step reaches its target', () => {
  const deliver = { kind: 'deliver', target: { targetId: 'hook', version: 2 }, next: {} };
  assert.deepEqual(flowWallRefs(flow({ give: deliver })), [
    { kind: 'target', targetId: 'hook', version: 2, step: 'give' },
  ]);
});

test('flow.on.raised is a chain, one reference each', () => {
  assert.deepEqual(
    flowWallRefs(
      flow({ a: { kind: 'notify', text: 'x', next: {} } }, { on: { raised: ['acme.*', 'acme.bill'], withinMs: 1 } }),
    ),
    [
      { kind: 'chain', pattern: 'acme.*' },
      { kind: 'chain', pattern: 'acme.bill' },
    ],
  );
});

test('condition, wait, notify, split and raise reach nothing', () => {
  const steps = {
    a: { kind: 'condition', when: {}, next: {} },
    b: { kind: 'wait', for: { time: { afterMs: 1 } }, timeoutMs: 1, next: {} },
    c: { kind: 'notify', text: 'x', next: {} },
    d: { kind: 'split', branches: ['a', 'b'] },
    e: { kind: 'raise', name: 'x', next: {} },
  };
  assert.deepEqual(flowWallRefs(flow(steps)), []);
});

test('context parts: a file is a folder, generate names its provider, and the rest reach nothing', () => {
  const generate = { provider: 'openrouter', model: 'm', instruction: 'Sum it up.', from: [] };
  assert.deepEqual(contextPartWallRefs({ file: '/example/work/acme/notes.md' }), [
    { kind: 'folder', path: '/example/work/acme/notes.md', via: 'file', step: null },
  ]);
  assert.deepEqual(contextPartWallRefs({ generate } as ContextPart), [
    { kind: 'generate', provider: 'openrouter', step: null },
  ]);
  for (const part of [{ text: 'x' }, { fields: ['/subject'] }, { step: 'a', field: 'b' }] as ContextPart[])
    assert.deepEqual(contextPartWallRefs(part), []);
});

test('every step kind is classified, with nothing beside it', () => {
  assert.deepEqual(Object.keys(STEP_REFS).sort(), [...STEP_KINDS].sort());
  for (const kind of STEP_KINDS) assert.ok(kind in STEP_REFS, kind);
});

test('the flow’s fields are classified, and on is the only chain', () => {
  assert.deepEqual(
    Object.entries(FLOW_FIELDS)
      .filter(([, where]) => where !== 'nothing')
      .map(([key]) => key)
      .sort(),
    ['on', 'steps'],
  );
});

test('a reference of a kind its step does not declare would fail: the declared lists hold what each step gave', () => {
  const steps: Readonly<Record<string, unknown>> = {
    ask: { kind: 'judge', ask: JUDGE, next: {} },
    choose: { ...route, judge: JUDGE },
    give: { kind: 'deliver', target: { targetId: 'hook', version: 2 }, next: {} },
    make: { kind: 'worktree', project: 'choose', next: {} },
    start: { kind: 'start-session', in: { folder: '/example/f' }, provider: 'claude', mode: 'plan', next: {} },
    find: { kind: 'find-session', in: { lane: 'billing' }, provider: 'claude', next: {} },
  };
  for (const ref of flowWallRefs(flow(steps))) {
    assert.ok('step' in ref && ref.step !== null);
    const kind = (steps[ref.step] as { kind: keyof typeof STEP_REFS }).kind;
    assert.ok(STEP_REFS[kind].includes(ref.kind), `${kind} gave ${ref.kind}`);
  }
});

test('an unknown step kind, context part or place throws, rather than reaching nothing', () => {
  assert.throws(() => flowWallRefs(flow({ a: { kind: 'later', next: {} } })), TypeError);
  assert.throws(() => contextPartWallRefs({ later: true } as never), TypeError);
  assert.throws(
    () => flowWallRefs(flow({ a: { kind: 'find-session', in: { later: true }, provider: 'claude', next: {} } })),
    TypeError,
  );
});

test('a place that names no such step throws', () => {
  const find = (place: unknown) => ({ kind: 'find-session', in: place, provider: 'claude', next: {} });
  assert.throws(() => flowWallRefs(flow({ a: find({ project: 'nowhere' }) })), TypeError);
  assert.throws(() => flowWallRefs(flow({ a: find({ worktree: 'nowhere' }) })), TypeError);
  assert.throws(() => flowWallRefs(flow({ a: { kind: 'worktree', project: 'nowhere', next: {} } })), TypeError);
  assert.throws(
    () => flowWallRefs(flow({ c: { kind: 'notify', text: 'x', next: {} }, a: find({ project: 'c' }) })),
    TypeError,
  );
});
