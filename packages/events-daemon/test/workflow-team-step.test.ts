import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';
import { type Config, emptyConfig, type SecretStore } from '@agentcomms/core';
import { FLOW_LIMIT_DEFAULTS, type FlowStep, type JsonValue } from '@agentcomms/events';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { canonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { boundFlowJudges, flowJudgeDocuments } from '../src/domain/flow.ts';
import { EventDomainError } from '../src/domain/lifecycle.ts';
import { LinearClient } from '../src/runtime/linear-client.ts';
import { LinearConnections } from '../src/runtime/linear-connections.ts';
import { LinearIntegration } from '../src/runtime/linear-integration.ts';
import type { JudgeAnswer } from '../src/runtime/workflow/contracts.ts';
import { tryFlow } from '../src/runtime/workflow/flow-test.ts';
import { createTeamExecutor, teamQuestion } from '../src/runtime/workflow/steps/team.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { openEventSecretStore, selectEventSecretStore } from '../src/store/event-secrets.ts';
import { EventRecordCipher } from '../src/store/records.ts';
import { startFakeLinear } from './support/fake-linear.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { MemorySecretStore } from './support/stand-ins.ts';
import { stepContext } from './support/step-context.ts';
import { testWriterQuiescer } from './support/writer-quiescer.ts';

assertLoopbackSeal();

/*
 * Which team? (design 2026-11-22-describe-linear §6.1): route's judging, one yes or no per team about the person's
 * approved words only, the highest yes winning; and what activation holds it to. Linear is the loopback fake, every id
 * is made up, and every sender value carries SENTINEL.
 */

const DAY = 86_400_000;
const ACCOUNT = 'ibx_TEAMSTEPACCOUNT0';
const ORGANIZATION = '8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21';
const ACME_KEY = 'fake-acme-linear-key';
const ACME = { id: '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11', key: 'ACME', name: 'Acme Studio' };
const CLI = { id: '1c7b7f1f-9b9f-4d66-8e8d-7b2d1f9c9d22', key: 'CLI', name: 'Client Requests' };
const OPS = { id: '2d8c8a2a-0cac-4e77-9f8e-8c3e2a0d0e33', key: 'OPS', name: 'Operations' };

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
const ASK = {
  judge: JUDGE,
  question: 'Is this message for one of our teams?',
  inputs: ['/text'],
  threshold: 0.7,
  onUncertain: 'no-match',
  callsPerRollingHour: 10,
  inputTokensPerRolling30Days: 100_000,
  concurrency: 1,
  maxInputTokens: 10_000,
  maxOutputTokens: 64,
};

const connectionOf = (id: string) => ({ id, organization: ORGANIZATION });
const ABOUT: Readonly<Record<string, string>> = {
  acme: 'Bugs in the website and the app',
  cli: 'Requests from clients',
  ops: 'Outages and the servers',
};
const candidate = (team: { id: string; key: string }, connection = 'lnc_acmeACMEacmeACME') => ({
  outcome: team.key.toLowerCase(),
  connection: connectionOf(connection),
  team: { id: team.id, key: team.key },
  about: ABOUT[team.key.toLowerCase()] as string,
});

function teamStep(candidates = [candidate(ACME), candidate(CLI)], next: Record<string, string> = {}): FlowStep {
  return { kind: 'team', candidates, judge: ASK, inputs: ['/text'], next } as unknown as FlowStep;
}

/** A judge that answers per team, by the about words in its question. */
function judgeBy(answers: Readonly<Record<string, JudgeAnswer>>) {
  return (_ask: unknown, _inputs: unknown, question?: string): JudgeAnswer => {
    const outcome = Object.keys(ABOUT).find((key) => question === teamQuestion(ABOUT[key] as string));
    return (outcome === undefined ? undefined : answers[outcome]) ?? { kind: 'answer', said: 'no', score: 0.1 };
  };
}
const yes = (score: number): JudgeAnswer => ({ kind: 'answer', said: 'yes', score });
const no = (score: number): JudgeAnswer => ({ kind: 'answer', said: 'no', score });

const FIELDS = { text: 'SENTINEL the site is down', author: { name: 'SENTINEL-AUTHOR' } };
const run = (step: FlowStep, judge: ReturnType<typeof judgeBy>) => {
  const ctx = stepContext({ stepId: 'pick', step, fields: FIELDS, judge });
  return { ctx, result: createTeamExecutor().run(ctx) };
};

test('§6.1: the highest yes wins, and its output is the team’s key, the judge’s word and the score', async () => {
  const { ctx, result } = run(teamStep(), judgeBy({ acme: yes(0.92), cli: yes(0.71) }));
  assert.deepEqual(await result, {
    kind: 'settled',
    outcome: 'acme',
    output: { teamKey: 'ACME', reason: 'judge', score: 0.92 },
  });
  assert.equal(ctx.fenced.count, 1, 'authority is checked before anything reaches the judge');
  // Each call asks of the person's approved words only.
  assert.deepEqual(
    ctx.judged.map((call) => call.question),
    [
      'Is this message for this team: Bugs in the website and the app?',
      'Is this message for this team: Requests from clients?',
    ],
  );
});

test('§6.1: two yeses within 0.05 are unsure; no yes is none; an unsure or failed judge is unsure', async () => {
  assert.deepEqual(await run(teamStep(), judgeBy({ acme: yes(0.9), cli: yes(0.86) })).result, {
    kind: 'settled',
    outcome: 'unsure',
    output: { teamKey: null, reason: 'judge', score: 0.9 },
  });
  assert.deepEqual(await run(teamStep(), judgeBy({ acme: no(0.2), cli: no(0.4) })).result, {
    kind: 'settled',
    outcome: 'none',
    output: { teamKey: null, reason: 'judge', score: 0.4 },
  });
  assert.deepEqual(
    await run(teamStep(), judgeBy({ acme: no(0.2), cli: { kind: 'answer', said: 'unsure', score: 0.5 } })).result,
    { kind: 'settled', outcome: 'unsure', output: { teamKey: null, reason: 'judge', score: 0.5 } },
  );
  assert.deepEqual(await run(teamStep(), judgeBy({ acme: { kind: 'failed', code: 'JUDGE_UNAVAILABLE' } })).result, {
    kind: 'settled',
    outcome: 'unsure',
    output: { teamKey: null, reason: 'judge', score: null },
  });
  // A judge's budget spent waits for it, and starts the step again when it frees.
  assert.deepEqual(await run(teamStep(), judgeBy({ acme: { kind: 'wait', until: 5_000 } })).result, {
    kind: 'wait',
    wait: 'limit',
    key: null,
    wakeAt: 5_000,
  });
});

test('§6.1: at most 8 judge calls, one per team; and no Linear name, key, id or connection reaches the judge', async () => {
  const teams = Array.from({ length: 8 }, (_, index) => ({
    outcome: `t-${index}`,
    connection: connectionOf(`lnc_team${index}TEAMteamTEAM`.slice(0, 20)),
    team: { id: `${String(index).repeat(8)}-0000-4000-8000-000000000000`, key: `T${index}` },
    about: `Work of kind ${index}`,
  }));
  const ctx = stepContext({ stepId: 'pick', step: teamStep(teams as never), fields: FIELDS, judge: () => no(0.1) });
  assert.equal((await createTeamExecutor().run(ctx)).kind, 'settled');
  assert.equal(ctx.judged.length, 8);
  const asked = JSON.stringify(ctx.judged);
  for (const each of teams) {
    assert.ok(!asked.includes(each.connection.id), 'no connection id');
    assert.ok(!asked.includes(each.team.id), 'no team id');
    assert.ok(!asked.includes(`"${each.team.key}"`) && !asked.includes(` ${each.team.key}?`), 'no team key');
  }
  assert.ok(!asked.includes(ORGANIZATION), 'no Linear workspace');
  for (const name of [ACME.name, CLI.name, OPS.name]) assert.ok(!asked.includes(name), 'no Linear name');
  // What reaches it of the message is the step's inputs, and nothing else.
  assert.deepEqual(ctx.judged[0]?.inputs, { '/text': FIELDS.text });
});

/** A workflow whose Which team? step leads each team to its own Linear issue. */
function teamRule(
  overrides: { readonly steps?: Record<string, unknown>; readonly targets?: Record<string, unknown>[] } = {},
): Record<string, unknown> {
  const issue = (team: { id: string; key: string }, connection = 'lnc_acmeACMEacmeACME') => ({
    targetId: `issue-${team.key.toLowerCase()}`,
    version: 1,
    kind: 'linear',
    team: { id: team.id, key: team.key },
    connection: connectionOf(connection),
    title: { text: '{{text}}' },
    description: { text: '' },
    labels: [],
    assignee: null,
  });
  return {
    ruleId: 'pick-team',
    version: 1,
    source: {
      channel: 'gmail',
      accountIds: [ACCOUNT],
      options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
    },
    event: { type: 'gmail.message.received', version: 1 },
    condition: { path: '/subject', op: 'exists' },
    mapping: { text: { $path: '/subject' } },
    targets: overrides.targets ?? [issue(ACME), issue(CLI)],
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
        pick: teamStep(undefined, { acme: 'file-acme', cli: 'file-cli' }),
        'file-acme': { kind: 'deliver', target: { targetId: 'issue-acme', version: 1 }, next: {} },
        'file-cli': { kind: 'deliver', target: { targetId: 'issue-cli', version: 1 }, next: {} },
        ...overrides.steps,
      },
      limits: FLOW_LIMIT_DEFAULTS,
    },
  };
}

const flowInvalid = (step: string) => (error: unknown) =>
  error instanceof EventDomainError &&
  error.code === 'FLOW_INVALID' &&
  new RegExp(`\\b${step}\\b`, 'u').test(error.message);

test('§6.1: each team’s arrow leads to a Linear issue in that team, through its connection, or the flow is refused', () => {
  assert.doesNotThrow(() => canonicalFullRuleDocument(teamRule()));
  // Swapped: ACME's arrow to CLI's issue.
  assert.throws(
    () =>
      canonicalFullRuleDocument(
        teamRule({ steps: { pick: teamStep(undefined, { acme: 'file-cli', cli: 'file-acme' }) } }),
      ),
    flowInvalid('pick'),
  );
  // A team with no arrow of its own, or one to a step that makes no Linear issue.
  assert.throws(
    () =>
      canonicalFullRuleDocument(
        teamRule({
          steps: {
            pick: teamStep(undefined, { acme: 'file-acme' }),
            'file-cli': { kind: 'deliver', target: { targetId: 'issue-cli', version: 1 }, next: {} },
          },
        }),
      ),
    flowInvalid('pick'),
  );
  assert.throws(
    () =>
      canonicalFullRuleDocument(
        teamRule({
          steps: {
            pick: teamStep(undefined, { acme: 'file-acme', cli: 'note' }),
            note: { kind: 'notify', text: 'For clients', next: { otherwise: 'file-cli' } },
          },
        }),
      ),
    flowInvalid('pick'),
  );
  // The issue goes through another connection than the team's.
  const elsewhere = teamRule().targets as Record<string, unknown>[];
  assert.throws(
    () =>
      canonicalFullRuleDocument(
        teamRule({
          targets: [
            elsewhere[0] as Record<string, unknown>,
            { ...elsewhere[1], connection: connectionOf('lnc_otherOTHERotherO') },
          ],
        }),
      ),
    flowInvalid('pick'),
  );
});

test('§6.1: the team step’s judge is bound as a route’s: canonical, and in the approval beside the gate’s', () => {
  const rule = canonicalFullRuleDocument(teamRule());
  const step = rule.flow?.steps.pick as Extract<FlowStep, { kind: 'team' }>;
  assert.deepEqual(flowJudgeDocuments(rule), [step.judge.judge]);
  assert.deepEqual(
    boundFlowJudges(rule).map((judge) => `${judge.judgeId}@${judge.version}`),
    ['judge-team@1'],
  );
});

test('§6.1: a condition on the team’s key compares it with the step’s own keys, and a slot may name it', () => {
  const later = (when: JsonValue) => ({
    pick: teamStep(undefined, { acme: 'file-acme', cli: 'file-cli' }),
    'file-acme': { kind: 'deliver', target: { targetId: 'issue-acme', version: 1 }, next: { done: 'check' } },
    check: { kind: 'condition', when, next: { yes: 'told' } },
    told: { kind: 'notify', text: 'Filed for {{steps.pick.teamKey}}', next: {} },
  });
  assert.doesNotThrow(() =>
    canonicalFullRuleDocument(teamRule({ steps: later({ path: '/steps/pick/teamKey', op: 'equals', value: 'ACME' }) })),
  );
  assert.throws(
    () =>
      canonicalFullRuleDocument(
        teamRule({ steps: later({ path: '/steps/pick/teamKey', op: 'equals', value: 'NOPE' }) }),
      ),
    (error) => error instanceof EventDomainError && error.code === 'FLOW_TO_KIND',
  );
});

test('§6.3: a test of the flow answers the team named, else the first team', async () => {
  const rule = canonicalFullRuleDocument(teamRule());
  const walk = (outcomes?: Record<string, string>) =>
    tryFlow({
      rule,
      data: { text: 'SENTINEL' },
      ...(outcomes === undefined ? {} : { outcomes }),
      installationId: 'installation-1',
      now: () => 1_000,
      workspaceOf: async () => 'acme',
    });
  const first = await walk();
  assert.deepEqual(first.path, ['pick', 'file-acme']);
  assert.equal(first.steps[0]?.outcome, 'acme');
  const named = await walk({ pick: 'cli' });
  assert.deepEqual(named.path, ['pick', 'file-cli']);
  assert.equal((await walk({ pick: 'none' })).path.length, 1);
});

/*
 * Activation (§6.1): each team's connection is one of the workflow's workspace's, and may use that team; a find's too.
 */
test('§6.1: activation refuses a team whose connection is not this workspace’s, or may not use the team', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('events-team-activation-');
  const store = await openEventDatabase({ stateDir });
  const fake = await startFakeLinear({
    workspaces: [
      {
        key: ACME_KEY,
        organization: { id: ORGANIZATION, name: 'Acme Linear', urlKey: 'acme' },
        teams: [ACME, CLI, OPS],
      },
    ],
  });
  try {
    await selectEventSecretStore(store.database, 'file');
    const secrets = await openEventSecretStore({
      database: store.database,
      paths: store.paths,
      configDir: '/example/config',
      stores: { file: new MemorySecretStore('file') as SecretStore as never },
    });
    const quiescer = testWriterQuiescer();
    const cipher = new EventRecordCipher(store.database, secrets, quiescer);
    const config = {
      load: async () =>
        ({
          ...emptyConfig(2),
          inboxes: {
            'acme/gmail': { id: ACCOUNT, provider: 'gmail' },
            'northwind/gmail': { id: 'ibx_NORTHWINDTEAMSTP', provider: 'gmail' },
          },
          tenants: { acme: { label: 'Acme', createdAt: 'x' }, northwind: { label: 'Northwind', createdAt: 'x' } },
        }) as unknown as Config,
    };
    const client = new LinearClient(fake.clientOptions());
    const connections = new LinearConnections({ database: store.database, secrets, cipher, client, quiescer, config });
    const integration = new LinearIntegration({
      secrets: { readLiveGenerations: async () => [] },
      cipher,
      client,
      connections,
      config,
    });
    const added = await connections.add({
      tenant: 'acme',
      name: 'acme-linear',
      key: ACME_KEY,
      teamIds: [ACME.id, CLI.id],
      person: true,
    });
    // Only the team step names a connection: its issues name none, and resolve by their team in the workflow's
    // workspace, so each refusal below can come from the team step's own check alone.
    const through = (id: string, teams = [ACME, CLI], accountId = ACCOUNT) => {
      const issue = (team: { id: string; key: string }) => ({
        targetId: `issue-${team.key.toLowerCase()}`,
        version: 1,
        kind: 'linear',
        team: { id: team.id, key: team.key },
        title: { text: '{{text}}' },
        description: { text: '' },
        labels: [],
        assignee: null,
      });
      const file = (team: { key: string }) => `file-${team.key.toLowerCase()}`;
      const base = teamRule({ targets: teams.map(issue) });
      return canonicalFullRuleDocument({
        ...base,
        source: { ...(base.source as Record<string, unknown>), accountIds: [accountId] },
        flow: {
          ...(base.flow as Record<string, unknown>),
          steps: {
            pick: teamStep(
              teams.map((team) => candidate(team, id)),
              Object.fromEntries(teams.map((team) => [team.key.toLowerCase(), file(team)])),
            ),
            ...Object.fromEntries(
              teams.map((team) => [
                file(team),
                { kind: 'deliver', target: { targetId: `issue-${team.key.toLowerCase()}`, version: 1 }, next: {} },
              ]),
            ),
          },
        },
      });
    };
    const refused = (code: string) => (error: unknown) => error instanceof EventDomainError && error.code === code;
    assert.equal(await integration.assertActivation(through(added.id)), 'checked');
    await assert.rejects(
      integration.assertActivation(through(added.id, [ACME, OPS])),
      refused('LINEAR_TEAM_NOT_ALLOWED'),
    );
    await assert.rejects(
      integration.assertActivation(through('lnc_AAAAAAAAAAAAAAAA')),
      refused('LINEAR_NO_CONNECTION'),
    );
    await assert.rejects(
      integration.assertActivation(through(added.id, [ACME, CLI], 'ibx_NORTHWINDTEAMSTP')),
      refused('LINEAR_NO_CONNECTION'),
    );
    // A workflow that only finds the thread's issue has no Linear target: its find is checked all the same.
    const findOnly = (id: string, team: { id: string; key: string } = ACME) =>
      canonicalFullRuleDocument({
        ...teamRule(),
        targets: [],
        flow: {
          flowVersion: 1,
          start: 'find',
          steps: {
            find: {
              kind: 'find-issue',
              in: { connection: connectionOf(id), team: { id: team.id, key: team.key } },
              withinDays: 30,
              next: {},
            },
          },
          limits: FLOW_LIMIT_DEFAULTS,
        },
      });
    assert.equal(await integration.assertActivation(findOnly(added.id)), 'checked');
    await assert.rejects(integration.assertActivation(findOnly(added.id, OPS)), refused('LINEAR_TEAM_NOT_ALLOWED'));
    await assert.rejects(
      integration.assertActivation(findOnly('lnc_AAAAAAAAAAAAAAAA')),
      refused('LINEAR_NO_CONNECTION'),
    );
  } finally {
    await fake.close();
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});
