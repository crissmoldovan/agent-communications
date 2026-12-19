import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';
import { FLOW_LIMIT_DEFAULTS, type FlowStep } from '@agentcomms/events';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { canonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { EventDomainError } from '../src/domain/lifecycle.ts';
import { ConversationIssues } from '../src/runtime/workflow/conversation-issues.ts';
import { tryFlow } from '../src/runtime/workflow/flow-test.ts';
import { createDeliverExecutor } from '../src/runtime/workflow/steps/deliver.ts';
import { createFindIssueExecutor } from '../src/runtime/workflow/steps/find-issue.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { STEP_CONTEXT_NOW, stepContext } from './support/step-context.ts';

assertLoopbackSeal();

/*
 * Find the thread's issue (design 2026-11-22-describe-linear §6.2): the newest issue a workflow of this workspace made
 * for this run's conversation, through the step's own connection and team, within its days; and a Linear change on
 * it. Every database is a fresh one in a temporary folder; nothing here reaches Linear. Ids are made up.
 */

const DAY = 86_400_000;
const ACCOUNT = 'ibx_FINDISSUEACCOUNT';
const ORGANIZATION = '8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21';
const ACME_CONNECTION = { id: 'lnc_acmeACMEacmeACME', organization: ORGANIZATION };
const ACME_TEAM = { id: '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11', key: 'ACME' };
const OTHER_TEAM = { id: '1c7b7f1f-9b9f-4d66-8e8d-7b2d1f9c9d22', key: 'CLI' };
const PARENT = { id: '18c0ffee00000001', thread: '18c0ffee00000001' };
const REPLY = { id: '18c0ffee0123abcd', thread: '18c0ffee00000001' };
const ISSUE = {
  id: '0f3c2b1a-9e8d-4c7b-8a6f-5e4d3c2b1a09',
  identifier: 'ACME-7',
  url: 'https://linear.app/acme/issue/ACME-7',
};

/** A cipher that passes the key through: the event service's real one seals it (`conversation-issues.test.ts`). */
const cipher = {
  encrypt: async (_location: unknown, bytes: Uint8Array) => Buffer.from(bytes),
  decrypt: async (_location: unknown, bytes: unknown) => Buffer.from(bytes as Uint8Array),
};

const find = (team = ACME_TEAM, withinDays = 30): FlowStep =>
  ({ kind: 'find-issue', in: { connection: ACME_CONNECTION, team }, withinDays, next: {} }) as unknown as FlowStep;

async function withIssues(
  work: (rig: { issues: ConversationIssues; store: Awaited<ReturnType<typeof openEventDatabase>> }) => Promise<void>,
): Promise<void> {
  const stateDir = await shortTempDir('events-find-issue-');
  const store = await openEventDatabase({ stateDir });
  try {
    await work({ issues: new ConversationIssues(store, cipher), store });
  } finally {
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

test(
  '§6.2: a reply’s run finds the issue its thread’s first message made, with the create’s own shape and the key',
  {
    skip: WINDOWS_SKIP,
  },
  () =>
    withIssues(async ({ issues }) => {
      issues.record({
        tenant: 'acme',
        accountId: ACCOUNT,
        conversation: await issues.conversationOf(ACCOUNT, PARENT),
        connectionId: ACME_CONNECTION.id,
        teamId: ACME_TEAM.id,
        issue: ISSUE,
        ruleId: 'client-issues',
        runId: 'run-parent',
        now: STEP_CONTEXT_NOW - 3 * DAY,
      });
      const tenants: string[] = [];
      const executor = createFindIssueExecutor({
        conversations: issues,
        tenantOf: async (accountId) => {
          tenants.push(accountId);
          return accountId === ACCOUNT ? 'acme' : null;
        },
      });
      const ran = (step: FlowStep, message: { id: string; thread: string | null } | null, accountId = ACCOUNT) =>
        executor.run(stepContext({ stepId: 'find', step, message, run: { accountId } }));
      assert.deepEqual(await ran(find(), REPLY), {
        kind: 'settled',
        outcome: 'found',
        output: { issue: ISSUE, teamKey: 'ACME' },
      });
      assert.deepEqual(tenants, [ACCOUNT], 'the workspace is the run’s account’s');
      const none = { kind: 'settled', outcome: 'none', output: { issue: null, teamKey: 'ACME' } };
      // Another team, a run that kept no message, an account in no workspace, another conversation, too long ago.
      assert.deepEqual(await ran(find(OTHER_TEAM), REPLY), { ...none, output: { issue: null, teamKey: 'CLI' } });
      assert.deepEqual(await ran(find(), null), none);
      assert.deepEqual(await ran(find(), REPLY, 'ibx_NOWORKSPACE00000'), none);
      assert.deepEqual(await ran(find(), { id: '18c0ffee09999999', thread: null }), none);
      assert.deepEqual(await ran(find(ACME_TEAM, 2), REPLY), none);
    }),
);

/** A workflow that finds the thread's issue and, when found, changes it. */
function findAndChange(change: Record<string, unknown> = {}, findStep: Record<string, unknown> = {}) {
  return {
    ruleId: 'client-done',
    version: 1,
    source: {
      channel: 'gmail',
      accountIds: [ACCOUNT],
      options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
    },
    event: { type: 'gmail.message.received', version: 1 },
    condition: { path: '/subject', op: 'exists' },
    mapping: { subject: { $path: '/subject' } },
    targets: [
      {
        targetId: 'client-done',
        version: 1,
        kind: 'linear-change',
        team: ACME_TEAM,
        connection: ACME_CONNECTION,
        comment: { text: 'The client says: {{subject}}' },
        ...change,
      },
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
      start: 'find',
      steps: {
        find: {
          kind: 'find-issue',
          in: { connection: ACME_CONNECTION, team: ACME_TEAM },
          withinDays: 30,
          next: { found: 'close' },
          ...findStep,
        },
        close: { kind: 'deliver', target: { targetId: 'client-done', version: 1 }, to: { issue: 'find' }, next: {} },
      },
      limits: FLOW_LIMIT_DEFAULTS,
    },
  };
}

test('§6.2: a Linear change may name a find as its issue, through the find’s own connection and team', () => {
  const rule = canonicalFullRuleDocument(findAndChange());
  assert.equal(rule.flow?.steps.close?.kind, 'deliver');
  const refused = (code: string) => (error: unknown) => error instanceof EventDomainError && error.code === code;
  assert.throws(
    () =>
      canonicalFullRuleDocument(
        findAndChange({ connection: { id: 'lnc_otherOTHERotherO', organization: ORGANIZATION } }),
      ),
    refused('LINEAR_CONNECTION_MISMATCH'),
  );
  assert.throws(() => canonicalFullRuleDocument(findAndChange({ team: OTHER_TEAM })), refused('FLOW_INVALID'));
  // A change with no connection cannot be on a find: the find names one.
  const { connection: _none, ...bare } = findAndChange().targets[0] as Record<string, unknown>;
  assert.throws(
    () => canonicalFullRuleDocument({ ...findAndChange(), targets: [bare] }),
    refused('LINEAR_CONNECTION_MISMATCH'),
  );
});

test('§6.2: a change on a found issue changes that issue', { skip: WINDOWS_SKIP }, () =>
  withIssues(async ({ store }) => {
    const rule = canonicalFullRuleDocument(findAndChange());
    const ctx = stepContext({
      rule,
      stepId: 'close',
      outputs: { find: { issue: ISSUE, teamKey: 'ACME' } },
    });
    const result = await createDeliverExecutor({ store }).run(ctx);
    assert.equal(result.kind, 'deliver');
    assert.deepEqual(result.kind === 'deliver' ? result.delivery.issue : null, ISSUE);
    assert.deepEqual(ctx.charged, ['linear-write']);
    // Not found: no issue to change, and nothing is delivered.
    const missing = await createDeliverExecutor({ store }).run(
      stepContext({ rule, stepId: 'close', outputs: { find: { issue: null, teamKey: 'ACME' } } }),
    );
    assert.deepEqual(missing, { kind: 'settled', outcome: 'failed', output: { delivery: null } });
  }),
);

test('§6.3: a test of the flow answers none for a find, unless the case names found: then the test issue', async () => {
  const rule = canonicalFullRuleDocument(findAndChange());
  const walk = (outcomes?: Record<string, string>) =>
    tryFlow({
      rule,
      data: { subject: 'Fixed, thanks' },
      ...(outcomes === undefined ? {} : { outcomes }),
      installationId: 'installation-1',
      now: () => 1_000,
      workspaceOf: async () => 'acme',
    });
  const plain = await walk();
  assert.deepEqual(plain.path, ['find']);
  assert.equal(plain.steps[0]?.outcome, 'none');
  const found = await walk({ find: 'found' });
  assert.deepEqual(found.path, ['find', 'close']);
  assert.equal(found.steps[0]?.outcome, 'found');
  assert.match(found.steps[1]?.would.map((part) => part.text).join('') ?? '', /on the issue the step find found/u);
});
