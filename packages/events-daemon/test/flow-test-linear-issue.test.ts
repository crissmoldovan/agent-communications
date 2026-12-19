import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FLOW_LIMIT_DEFAULTS } from '@agentcomms/events';
import { canonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { assertB3ControlContractVectorV1 } from '../src/operations/b3-contract.ts';
import { parseCaseAnswers } from '../src/runtime/workflow/cases.ts';
import { tryFlow } from '../src/runtime/workflow/flow-test.ts';

/*
 * The preview from a real example (design 2026-11-22-describe-linear §9): a try through a Linear step shows every part
 * of the issue it would make — its title and description as Linear would get them, its team, project, starting state,
 * the priority and the rule that set it, its labels, its assignee and its due date, by the try's own clock and time
 * zone — and the B3 contract carries it. Ids and names are made up.
 */

const DAY = 86_400_000;
const JANUARY_END = Date.parse('2026-01-31T23:30:00.000Z');
const ORGANIZATION = '8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21';
const ACME_CONNECTION = { id: 'lnc_acmeACMEacmeACME', organization: ORGANIZATION };
const ACME = { id: '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11', key: 'ACME' };
const CLI = { id: '1c7b7f1f-9b9f-4d66-8e8d-7b2d1f9c9d22', key: 'CLI' };
const ACME_2 = { id: '2d8c8a2a-0cac-4e77-9f8e-8c3e2a0d0e33', key: 'ACME' };

const JUDGE = {
  judgeId: 'judge-team',
  version: 1,
  kind: 'local-endpoint' as const,
  provider: 'ollama',
  model: 'nimble',
  endpoint: 'http://127.0.0.1:11434/v1/systemone',
  approvedAddressSet: ['127.0.0.1'],
  promptTemplate: 'ollama-noul-v1',
  protocol: 'noul' as const,
};

const issueTarget = (team: { id: string; key: string }, targetId: string, slots: Record<string, unknown> = {}) => ({
  targetId,
  version: 1,
  kind: 'linear',
  team,
  connection: ACME_CONNECTION,
  title: { text: 'From the site: {{subject}}' },
  description: { text: 'They wrote:\n\n{{subject}}' },
  labels: [{ id: '3e1f8a52-7c1d-4a8e-9f00-2b6c1d4e5f60', name: 'Bug' }],
  assignee: null,
  ...slots,
});

/** Which team? among ACME, CLI and a second ACME (acme-2), each to its own issue; ACME's with every new slot. */
const RULE = canonicalFullRuleDocument({
  ruleId: 'client-issues',
  version: 1,
  source: {
    channel: 'gmail',
    accountIds: ['ibx_PREVIEWISSUE0001'],
    options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
  },
  event: { type: 'gmail.message.received', version: 1 },
  condition: { path: '/subject', op: 'exists' },
  mapping: { subject: { $path: '/subject' } },
  targets: [
    issueTarget(ACME, 'issue-acme', {
      project: { id: '5d2c1b0a-9e8f-4d7c-8b6a-5f4e3d2c1b0a', name: 'Website' },
      state: { id: '6c0b1a29-3d4e-4f5a-8b6c-7d8e9f0a1b2c', name: 'Triage', type: 'triage' },
      priority: {
        rules: [
          { when: { path: '/fields/subject', op: 'contains', value: 'down' }, value: 1 },
          { when: { path: '/fields/subject', op: 'contains', value: 'slow' }, value: 2 },
        ],
        otherwise: 3,
      },
      due: { afterDays: 2 },
      assignee: { id: '9c8b7a6d-5e4f-4321-8abc-def012345678', name: 'Sam' },
    }),
    issueTarget(CLI, 'issue-cli', { assignee: 'me' }),
    issueTarget(ACME_2, 'issue-acme-2'),
  ],
  subscribers: [],
  judges: [],
  deliveryRateCap: 10,
  retention: {
    ingestMs: 7 * DAY,
    holdMs: 7 * DAY,
    deliveryMs: 7 * DAY,
    dryrunMs: DAY,
    sseReplayMs: 7 * DAY,
    deadLetterMs: 7 * DAY,
    decisionMetadataMs: 90 * DAY,
  },
  flow: {
    flowVersion: 1,
    start: 'pick',
    steps: {
      pick: {
        kind: 'team',
        candidates: [
          { outcome: 'acme', connection: ACME_CONNECTION, team: ACME, about: 'Bugs in the website and the app' },
          { outcome: 'cli', connection: ACME_CONNECTION, team: CLI, about: 'Requests from clients' },
          { outcome: 'acme-2', connection: ACME_CONNECTION, team: ACME_2, about: 'The second site' },
        ],
        judge: {
          judge: JUDGE,
          question: 'Is this message for one of our teams?',
          inputs: ['/subject'],
          threshold: 0.7,
          onUncertain: 'no-match',
          callsPerRollingHour: 10,
          inputTokensPerRolling30Days: 100_000,
          concurrency: 1,
          maxInputTokens: 10_000,
          maxOutputTokens: 64,
        },
        inputs: ['/subject'],
        next: { acme: 'file-acme', cli: 'file-cli', 'acme-2': 'file-acme-2' },
      },
      'file-acme': { kind: 'deliver', target: { targetId: 'issue-acme', version: 1 }, next: {} },
      'file-cli': { kind: 'deliver', target: { targetId: 'issue-cli', version: 1 }, next: {} },
      'file-acme-2': { kind: 'deliver', target: { targetId: 'issue-acme-2', version: 1 }, next: {} },
    },
    limits: FLOW_LIMIT_DEFAULTS,
  },
});

const walk = (subject: string, outcomes: Record<string, string> = {}, timeZone = 'Pacific/Auckland') =>
  tryFlow({
    rule: RULE,
    data: { subject },
    outcomes,
    installationId: 'installation-1',
    now: () => JANUARY_END,
    timeZone,
    workspaceOf: async () => 'acme',
  });

test('§9: a try through a Linear step shows every part of the issue, and which rule set its priority', async () => {
  const tried = await walk('The site is down');
  assert.deepEqual(tried.path, ['pick', 'file-acme']);
  const issue = tried.steps[1]?.issue;
  assert.ok(issue !== undefined);
  assert.equal(issue.title, 'From the site: The site is down');
  // The description as Linear would get it, its slot quoted as from outside.
  assert.match(
    issue.description,
    /^They wrote:\n\n> \*\*From outside: written by the sender, not checked\*\* \(`subject`\)/u,
  );
  assert.deepEqual(
    { ...issue, title: undefined, description: undefined },
    {
      title: undefined,
      description: undefined,
      team: 'ACME',
      project: 'Website',
      state: 'Triage',
      priority: { value: 1, rule: 0 },
      labels: ['Bug'],
      assignee: 'Sam',
      // Auckland is a day ahead: its 1 February, plus two days.
      due: '2026-02-03',
    },
  );
  assert.deepEqual((await walk('It is slow')).steps[1]?.issue?.priority, { value: 2, rule: 1 });
  assert.deepEqual((await walk('A question')).steps[1]?.issue?.priority, { value: 3, rule: null });
  assert.equal((await walk('The site is down', {}, 'UTC')).steps[1]?.issue?.due, '2026-02-02');
  // A target without the new slots shows them as not set; `me` is the key's own user.
  const plain = (await walk('Hello', { pick: 'cli' })).steps[1]?.issue;
  assert.deepEqual(
    { ...plain, title: undefined, description: undefined },
    {
      title: undefined,
      description: undefined,
      team: 'CLI',
      project: null,
      state: null,
      priority: null,
      labels: ['Bug'],
      assignee: 'me',
      due: null,
    },
  );
});

test('§9: the B3 contract carries a try’s team step and its issue’s every part, and refuses one part missing', async () => {
  const tried = await walk('The site is down', { pick: 'acme-2' });
  assert.deepEqual(tried.path, ['pick', 'file-acme-2']);
  const vector = (result: unknown) => ({
    name: 'rule-test-flow-linear-issue',
    request: { operation: 'ruleTest', args: { document: RULE, outcomes: { pick: 'acme-2' } } },
    result,
  });
  assert.doesNotThrow(() => assertB3ControlContractVectorV1(vector(tried)));
  const [pick, file] = tried.steps;
  const { due: _due, ...missing } = file?.issue ?? {};
  assert.throws(() =>
    assertB3ControlContractVectorV1(vector({ ...tried, steps: [pick, { ...file, issue: missing }] })),
  );
});

test('§9: a case answers a team step with any of its outcomes, digits and all', () => {
  assert.deepEqual(parseCaseAnswers({ pick: 'acme-2', check: 'yes' }), { pick: 'acme-2', check: 'yes' });
  assert.deepEqual(parseCaseAnswers({ pick: 't-9ops' }), { pick: 't-9ops' });
  assert.throws(() => parseCaseAnswers({ pick: 'Acme' }));
  assert.throws(() => parseCaseAnswers({ pick: '9ops' }));
});
