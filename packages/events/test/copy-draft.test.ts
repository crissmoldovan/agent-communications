import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyForTenant, draftCopyForTenant, type JsonObject } from '../src/index.ts';

/* A workflow copied to another workspace (design 2026-11-06-workspaces WS23). `acme` and `northwind` are made-up. */

const ACCOUNT = 'ibx_ACMEACMEACMEACME';
const CONNECTION = 'lnc_aaaaaaaaaaaaaaaa';
const FOLDER = '/example/work/acme/site';

const WORKFLOW: JsonObject = {
  ruleId: 'client-asks',
  version: 7,
  source: {
    channel: 'slack',
    accountIds: [ACCOUNT],
    options: { channel: 'slack', conversations: ['C0123ACME'] },
  },
  event: { type: 'slack.message.received', version: 1 },
  condition: { path: '/text', op: 'contains', value: 'please', caseSensitive: false },
  agentic: { judge: { judgeId: 'judge-a', version: 1 }, question: 'Is it asking for something?', inputs: ['/text'] },
  mapping: { text: { $path: '/text' }, note: 'Written by the first workspace’s author' },
  targets: [
    {
      targetId: 'acme-issues',
      version: 2,
      kind: 'linear',
      team: { id: 'team-acme', key: 'ACM' },
      connection: { id: CONNECTION, organization: 'org-acme' },
      labels: [{ id: 'label-acme', name: 'Asks' }],
      title: { text: '{{text}}' },
      description: { text: '{{text}}' },
      assignee: null,
    },
    { targetId: 'acme-lane', version: 1, kind: 'queue', retentionMs: 1, show: 'summary', lane: { name: 'acme-lane' } },
  ],
  subscribers: [{ subscriberId: 'acme-stream', version: 1 }],
  judges: [],
  deliveryRateCap: 60,
  retention: { ingestMs: 1, holdMs: 1, queueMs: 86_400_000 },
  flow: {
    flowVersion: 1,
    start: 'pick',
    steps: {
      pick: {
        kind: 'route',
        by: ['hints'],
        inputs: ['/text'],
        candidates: [{ projectId: 'acme-site', name: 'Acme site', folders: [FOLDER], worktreeRoot: null }],
        next: { chosen: 'make' },
        label: 'Which project?',
      },
      make: {
        kind: 'worktree',
        project: 'pick',
        base: 'default',
        branch: 'ac/x',
        cleanup: 'keep',
        next: { made: 'start' },
      },
      start: {
        kind: 'start-session',
        in: { worktree: 'make' },
        provider: 'claude',
        mode: 'plan',
        next: { started: 'give' },
      },
      find: { kind: 'find-session', in: { lane: 'acme-lane' }, provider: 'claude', next: {} },
      elsewhere: { kind: 'start-session', in: { folder: FOLDER }, provider: 'codex', mode: 'manual', next: {} },
      again: { kind: 'find-session', in: { thread: true }, provider: 'claude', next: {} },
      give: {
        kind: 'deliver',
        target: { targetId: 'acme-issues', version: 2 },
        to: { session: ['start'] },
        next: { done: 'tell' },
      },
      tell: { kind: 'notify', text: 'Filed it.', next: {} },
    },
    limits: { runsPerHour: 10 },
    events: { namespace: 'acme', workflow: 'client-asks', run: ['started'] },
    on: { raised: ['acme.upstream.*.*'], withinMs: 1 },
  },
};

const before = JSON.stringify(WORKFLOW);
const copy = draftCopyForTenant(WORKFLOW, 'client-asks-northwind');
const flow = copy.flow as JsonObject;
const steps = flow.steps as Record<string, JsonObject>;

test('it keeps the steps and the words', () => {
  assert.equal(copy.ruleId, 'client-asks-northwind');
  assert.equal(copy.version, 1);
  assert.deepEqual(Object.keys(steps).sort(), Object.keys((WORKFLOW.flow as JsonObject).steps as object).sort());
  assert.deepEqual(copy.condition, WORKFLOW.condition);
  assert.deepEqual(copy.mapping, WORKFLOW.mapping);
  assert.deepEqual(copy.agentic, WORKFLOW.agentic);
  assert.equal(steps.tell?.text, 'Filed it.');
  assert.equal(steps.pick?.label, 'Which project?');
  assert.deepEqual(steps.pick?.by, ['hints']);
  assert.deepEqual(steps.start?.in, { worktree: 'make' }, 'a step’s own worktree still means it');
  assert.deepEqual(steps.make?.project, 'pick');
  assert.deepEqual(steps.again?.in, { thread: true });
  assert.deepEqual(flow.limits, { runsPerHour: 10 });
});

test('it leaves out the trigger account and conversations', () => {
  assert.deepEqual(copy.source, { channel: 'slack', accountIds: [], options: { channel: 'slack', conversations: [] } });
});

test('each channel’s options lose what named an account', () => {
  const of = (source: JsonObject) => draftCopyForTenant({ ...WORKFLOW, source }, 'x').source;
  assert.deepEqual(
    of({ channel: 'gmail', accountIds: [ACCOUNT], options: { labels: ['Label_acme'], includeSpamTrash: true } }),
    { channel: 'gmail', accountIds: [], options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: true } },
  );
  assert.deepEqual(of({ channel: 'whatsapp', accountIds: [ACCOUNT], options: { chats: ['chat-acme'] } }), {
    channel: 'whatsapp',
    accountIds: [],
    options: { channel: 'whatsapp', chats: 'all-allowed' },
  });
  assert.deepEqual(of({ channel: 'resend', accountIds: [ACCOUNT], options: { kinds: ['status'] } }), {
    channel: 'resend',
    accountIds: [],
    options: { channel: 'resend', kinds: ['status'] },
  });
});

test('it leaves out the Linear connection, team and labels; candidates; lanes; targets', () => {
  assert.deepEqual(copy.targets, []);
  assert.deepEqual(copy.subscribers, []);
  assert.deepEqual(steps.pick?.candidates, []);
  assert.deepEqual(steps.find?.in, { folder: '' });
  assert.deepEqual(steps.elsewhere?.in, { folder: '' });
  assert.deepEqual(steps.give?.target, { targetId: '', version: 1 });
  assert.equal(Object.hasOwn(steps.give as object, 'to'), false);
  assert.equal(Object.hasOwn(flow, 'on'), false, 'a chain names another workflow of the first workspace');
  assert.deepEqual(flow.events, { namespace: '', workflow: 'client-asks-northwind', run: ['started'] });
  assert.equal(
    Object.hasOwn(copy.retention as object, 'queueMs'),
    false,
    'with no queue target it has no queue retention',
  );
});

test('it carries no id from the first workspace', () => {
  const text = JSON.stringify(copy);
  for (const word of [
    ACCOUNT,
    'ibx_',
    'acc_',
    CONNECTION,
    'lnc_',
    'org-acme',
    'team-acme',
    'label-acme',
    'acme-site',
    'acme-lane',
    'acme-issues',
    'acme-stream',
    FOLDER,
    'C0123ACME',
    'acme.upstream',
    '"acme"',
  ])
    assert.equal(text.includes(word), false, word);
});

test('it carries no case', () => {
  const withCases = draftCopyForTenant({ ...WORKFLOW, cases: [{ name: 'A real message' }] }, 'x');
  assert.equal(Object.hasOwn(withCases, 'cases'), false);
});

test('it changes nothing it was given', () => {
  assert.equal(JSON.stringify(WORKFLOW), before);
});

test('a straight-line workflow has no flow to copy', () => {
  const { flow: _flow, ...straight } = WORKFLOW;
  const draft = draftCopyForTenant(straight, 'x');
  assert.equal(Object.hasOwn(draft, 'flow'), false);
  assert.deepEqual(draft.targets, []);
});

// Ids sitting in the words (the wall's review, finding 11): WS23 leaves out the trigger account and conversations wherever they
// are. A domain, a branch and an address in a sentence are the words, and stay.

const WITH_IDS: JsonObject = {
  ...WORKFLOW,
  condition: {
    all: [
      { path: '/conversation', op: 'equals', value: 'C0123ACME', caseSensitive: true },
      { path: '/from', op: 'domainIs', value: 'client.acme.example', includeSubdomains: true },
      { not: { path: '/author', op: 'equals', value: 'U0123ACME', caseSensitive: true } },
      { path: '/chat', op: 'in', values: ['120363000000000@g.us', 'a word', 7] },
    ],
  },
  mapping: {
    text: { $path: '/text' },
    note: 'Acme contract 44',
    account: ACCOUNT,
    shape: { deep: 'acc_ABCDEFGHJKLMNPQR' },
  },
  flow: {
    flowVersion: 1,
    start: 'n',
    limits: {},
    steps: {
      n: {
        kind: 'condition',
        when: { path: '/fields/account', op: 'equals', value: ACCOUNT, caseSensitive: true },
        next: {},
      },
      w: {
        kind: 'worktree',
        project: 'r',
        base: { branch: 'acme/release' },
        branch: 'acme/{{run}}',
        cleanup: 'keep',
        next: {},
      },
      t: { kind: 'notify', text: 'Tell alice@acme.example', next: {} },
    },
  },
};

test('an id in a condition or a mapping is blanked, and the copy says where', () => {
  const { draft, leftOut } = copyForTenant(WITH_IDS, 'x');
  const text = JSON.stringify(draft);
  for (const id of [ACCOUNT, 'C0123ACME', 'U0123ACME', '120363000000000@g.us', 'acc_ABCDEFGHJKLMNPQR'])
    assert.equal(text.includes(id), false, id);
  assert.deepEqual(leftOut, [
    { at: '/condition/all/0/value', kind: 'slack-conversation' },
    { at: '/condition/all/2/not/value', kind: 'slack-person' },
    { at: '/condition/all/3/values/0', kind: 'whatsapp-chat' },
    { at: '/mapping/account', kind: 'account' },
    { at: '/mapping/shape/deep', kind: 'account' },
    { at: '/flow/steps/n/when/value', kind: 'account' },
  ]);
  assert.equal(JSON.stringify(leftOut).includes('ACME'), false, 'the list names where, and never the id');
});

test('what is left of the words stays, as WS23 says', () => {
  const { draft } = copyForTenant(WITH_IDS, 'x');
  const text = JSON.stringify(draft);
  for (const word of ['client.acme.example', 'acme/release', 'alice@acme.example', 'Acme contract 44', 'a word'])
    assert.equal(text.includes(word), true, word);
  assert.deepEqual(((draft.mapping as JsonObject).text as JsonObject).$path, '/text', 'a path is not a value');
  const values = ((draft.condition as JsonObject).all as JsonObject[])[3]?.values;
  assert.deepEqual(values, ['', 'a word', 7], 'it stays a list of the same length, with only the id gone');
});

test('a workflow with no id in its words has nothing to say', () => {
  assert.deepEqual(copyForTenant(WORKFLOW, 'x').leftOut, []);
  assert.deepEqual(copyForTenant(WORKFLOW, 'x').draft, draftCopyForTenant(WORKFLOW, 'x'));
});

test('words that only look a little like an id stay', () => {
  const { leftOut } = copyForTenant(
    {
      ...WORKFLOW,
      mapping: { a: 'CONTRACTS', b: 'C012', c: 'ibx_short', d: 'Uh oh', e: 'someone@example.com', f: 'cafe0123' },
    },
    'x',
  );
  assert.deepEqual(leftOut, []);
});

test('blanking changes nothing it was given', () => {
  const given = JSON.stringify(WITH_IDS);
  copyForTenant(WITH_IDS, 'x');
  assert.equal(JSON.stringify(WITH_IDS), given);
});
