import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CommsError, canonicalJson, type DesktopOrigin, sha256Hex } from '@agentcomms/core';
import type { FlowDocumentV1, FlowStep, JsonValue } from '@agentcomms/events';
import { type EventsCliStreams, run } from '../src/cli/program.ts';
import { type CanonicalFullRuleDocument, canonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { buildCaseEvent, type CaseJudgeFor, judgePath, runCases } from '../src/runtime/workflow/case-run.ts';
import {
  type CaseMessageV1,
  type CasesRunRequestV1,
  type CasesRunResultV1,
  parseCasesRunRequest,
  type WorkflowCaseInputV1,
  type WorkflowCasesListResultV1,
} from '../src/runtime/workflow/cases.ts';
import type { FlowTestResultV1 } from '../src/runtime/workflow/flow-test.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { WorkflowCaseStore } from '../src/store/workflow-cases.ts';
import { dryRun, RULE, readDatabase, setUp, withLaneOwner } from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { OWNER_EXAMPLE } from './support/step-context.ts';

/*
 * Running a test case (0.37.0 round 3, design 2026-10-29-describe-test-bench §2.3; plan T2): the trigger for real, a
 * condition for real both ways, a judge as the case says and then yes, the steps that look outside as the case says and
 * then their first outcome, `ends-at` with `through`, where a failed path went another way, one case's error leaving
 * the others to run, real judges counted and capped at 20 (a counting stand-in for the flow's judge call), `keep`, and
 * nothing written but a kept case's last result. The workflow is the spec's owner example on Slack, with a condition and
 * a judge before its Which project?; no model, mailbox or workspace is reached.
 */

const ask: Readonly<Record<string, unknown>> & { readonly question: string } = {
  ...(OWNER_EXAMPLE.agentic as unknown as { readonly question: string }),
  inputs: ['/text'],
};

/** The owner example, its trigger "a message saying please", with a condition and a judge in front of its flow. */
function workflow(extra: Readonly<Record<string, FlowStep>> = {}, start = 'urgent'): CanonicalFullRuleDocument {
  const example = structuredClone(OWNER_EXAMPLE) as unknown as Record<string, unknown> & { flow: FlowDocumentV1 };
  return canonicalFullRuleDocument({
    ...example,
    condition: { path: '/text', op: 'contains', value: 'please', caseSensitive: false },
    flow: {
      ...example.flow,
      start,
      steps: {
        ...example.flow.steps,
        urgent: {
          kind: 'condition',
          when: { path: '/fields/text', op: 'contains', value: 'site', caseSensitive: false },
          next: { yes: 'ask', no: 'tell' },
        },
        ask: { kind: 'judge', ask, next: { yes: 'route', otherwise: 'tell' } },
        ...extra,
      },
    },
  });
}

const message = (text: string, more: Partial<CaseMessageV1> = {}): CaseMessageV1 => ({
  type: 'slack.message.posted',
  from: 'Sam',
  where: 'acme-site',
  subject: null,
  text,
  attachments: [],
  account: null,
  ...more,
});

const kase = (text: string, more: Partial<WorkflowCaseInputV1> = {}): WorkflowCaseInputV1 => ({
  name: `case: ${text}`.slice(0, 80),
  message: message(text),
  answers: {},
  realJudges: false,
  expect: { kind: 'ends-at', step: 'tell', through: [] },
  source: { kind: 'written' },
  ...more,
});

/** A store holding the workflow as a stored version, byte for byte, so a case's result names its version. */
async function withWorkflow(
  rule: CanonicalFullRuleDocument,
  work: (store: EventDatabase) => Promise<void>,
): Promise<void> {
  const stateDir = await shortTempDir('aev-case-run-');
  const store = await openEventDatabase({ stateDir });
  try {
    const canonical = canonicalJson(rule);
    store.database
      .prepare('INSERT INTO rule_versions (id, rule_id, version, document, digest) VALUES (?, ?, ?, ?, ?)')
      .run(`${rule.ruleId}@${rule.version}`, rule.ruleId, rule.version, canonical, sha256Hex(canonical));
    await work(store);
  } finally {
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

const request = (cases: readonly WorkflowCaseInputV1[], more: Partial<CasesRunRequestV1> = {}): CasesRunRequestV1 => ({
  document: null,
  caseIds: null,
  cases,
  realJudges: false,
  keep: false,
  ...more,
});

function texts(parts: readonly { readonly text: string }[]): string {
  return parts.map((part) => part.text).join('');
}

const NOW = () => Date.parse('2026-10-29T10:00:00.000Z');

test('a case is the catalogue example with its fields set, fresh ids and every sender field neutralised', () => {
  const rule = workflow();
  const event = buildCaseEvent(
    rule,
    message('Please fix the site‮', { from: 'Sam​', attachments: ['brief.pdf'] }),
    NOW(),
  );
  assert.equal(event.type, 'slack.message.posted');
  assert.deepEqual(event.account, { name: 'Workspace', id: 'acme/slack', channel: 'slack' });
  assert.match(String(event.id), /^[0-9a-f]{32}$/u);
  assert.notEqual(event.id, '0123456789abcdef0123456789abcdef', "a case has fresh ids, not the example's");
  assert.deepEqual(event.channel, {
    id: (event.channel as { id: string }).id,
    name: 'acme-site',
    kind: 'public_channel',
  });
  assert.equal((event.author as { name: string }).name.includes('​'), false, 'the sender name is neutralised');
  assert.equal(String(event.text).includes('‮'), false, 'the text is neutralised');
  assert.deepEqual(
    (event.files as { name: string }[]).map((file) => file.name),
    ['brief.pdf'],
  );
  const dm = buildCaseEvent(rule, message('please', { where: null }), NOW());
  assert.equal((dm.channel as { kind: string }).kind, 'im', 'no place is a direct message');
});

test('the trigger runs for real: a message it does not match does not start, and passes a not-started case', {
  skip: WINDOWS_SKIP,
}, async () => {
  const rule = workflow();
  await withWorkflow(rule, async (store) => {
    const result = await runCases({
      store,
      request: request([
        kase('the site is down', { expect: { kind: 'not-started' } }),
        kase('the site is down', { name: 'should start but does not' }),
        kase('please look at the site', { expect: { kind: 'not-started' }, answers: { agentic: 'no' } }),
      ]),
      ruleId: rule.ruleId,
      judge: null,
      now: NOW,
    });
    const [quiet, expected, gated] = result.results;
    assert.deepEqual(
      [quiet?.started, quiet?.passed, quiet?.wentWrongAt, quiet?.path],
      [false, true, null, []],
      'no "please": the trigger does not match',
    );
    assert.deepEqual([expected?.started, expected?.passed, expected?.wentWrongAt], [false, false, 'trigger']);
    assert.deepEqual([gated?.started, gated?.passed], [false, true], "the workflow's own judge answered no");
    assert.deepEqual(quiet?.ranOn, { version: 5, digest: sha256Hex(canonicalJson(rule)) });
    assert.deepEqual([result.passed, result.failed, result.realJudgeCalls], [2, 1, 0]);
  });
});

test('a condition is evaluated for real both ways; a judge answers as the case says, then yes', {
  skip: WINDOWS_SKIP,
}, async () => {
  const rule = workflow();
  await withWorkflow(rule, async (store) => {
    const result = await runCases({
      store,
      request: request([
        kase('please, the site is down', { expect: { kind: 'ends-at', step: 'tell', through: ['route', 'give'] } }),
        kase('please call me', { expect: { kind: 'ends-at', step: 'tell', through: [] } }),
        kase('please fix the site', { answers: { ask: 'no', urgent: 'no' } }),
      ]),
      ruleId: rule.ruleId,
      judge: null,
      now: NOW,
    });
    const [site, call, refused] = result.results;
    assert.deepEqual(site?.path, ['urgent', 'ask', 'route', 'found', 'issue', 'find', 'give', 'wait', 'tell']);
    assert.equal(site?.steps[0]?.outcome, 'yes');
    assert.equal(texts(site?.steps[0]?.would ?? []), 'Answers yes', 'a condition answers for real');
    assert.equal(site?.steps[1]?.outcome, 'yes', 'a judge with no answer says yes');
    assert.equal(texts(site?.steps[1]?.would ?? []), 'Answers, as its first outcome, yes');
    assert.equal(site?.passed, true);
    assert.deepEqual(call?.path, ['urgent', 'tell'], 'no "site": the condition says no');
    assert.equal(call?.passed, true);
    // The case's answer for a condition is not used: it is evaluated for real. Its answer for the judge is.
    assert.deepEqual(refused?.path, ['urgent', 'ask', 'tell']);
    assert.equal(texts(refused?.steps[1]?.would ?? []), 'Answers, as asked, no');
    assert.ok(
      refused?.steps.some((step) => step.kind === 'notify' && texts(step.would).startsWith('Would have shown')),
      'a notice says would',
    );
  });
});

test('the steps that look outside answer as the case says, then with their first outcome', {
  skip: WINDOWS_SKIP,
}, async () => {
  const rule = workflow();
  await withWorkflow(rule, async (store) => {
    const result = await runCases({
      store,
      request: request([
        kase('please fix the site', { answers: { route: 'none' } }),
        kase('please fix the site', {
          answers: { find: 'none', another: 'none', tree: 'made', start: 'started', wait: 'done' },
          expect: { kind: 'ends-at', step: 'note', through: ['tree', 'start'] },
        }),
      ]),
      ruleId: rule.ruleId,
      judge: null,
      now: NOW,
    });
    const [noProject, fresh] = result.results;
    assert.deepEqual(noProject?.path, ['urgent', 'ask', 'route', 'tell']);
    assert.equal(texts(noProject?.steps[2]?.would ?? []), 'Answers, as asked, none');
    assert.deepEqual(fresh?.path, [
      'urgent',
      'ask',
      'route',
      'found',
      'issue',
      'find',
      'another',
      'tree',
      'start',
      'give',
      'wait',
      'note',
    ]);
    assert.equal(fresh?.passed, true);
    const route = fresh?.steps.find((step) => step.stepId === 'route');
    assert.match(texts(route?.would ?? []), /^Answers, as its first outcome, chosen: /u, "route's chosen is its first");
    const tree = fresh?.steps.find((step) => step.stepId === 'tree');
    assert.match(texts(tree?.would ?? []), /^Would have made a worktree/u, 'a worktree is a would, never made');
  });
});

test("ends-at with through fails where the path went another way, and one wrong answer is that case's error", {
  skip: WINDOWS_SKIP,
}, async () => {
  const rule = workflow();
  await withWorkflow(rule, async (store) => {
    const result = await runCases({
      store,
      request: request([
        // Expected at the note, after give: the run ends at tell, and it went another way at the wait.
        kase('please fix the site', { expect: { kind: 'ends-at', step: 'note', through: ['give'] } }),
        // Expected at tell, passing the worktree: it never makes one, and the find was the last step that could.
        kase('please fix the site', { expect: { kind: 'ends-at', step: 'tell', through: ['tree'] } }),
        // It reaches give, but goes on from it.
        kase('please fix the site', { expect: { kind: 'ends-at', step: 'give', through: [] } }),
        kase('please fix the site', { answers: { route: 'maybe' } }),
        kase('please fix the site', { expect: { kind: 'ends-at', step: 'nowhere', through: [] } }),
      ]),
      ruleId: rule.ruleId,
      judge: null,
      now: NOW,
    });
    const [note, tree, give, wrongAnswer, wrongStep] = result.results;
    assert.deepEqual([note?.passed, note?.wentWrongAt, note?.path.at(-1)], [false, 'wait', 'tell']);
    assert.deepEqual([tree?.passed, tree?.wentWrongAt], [false, 'find']);
    assert.deepEqual([give?.passed, give?.wentWrongAt], [false, 'give']);
    assert.match(wrongAnswer?.error ?? '', /^The answer for ".+" is maybe, but it answers chosen, none, unsure\.$/u);
    assert.equal(wrongAnswer?.passed, false);
    assert.equal(wrongStep?.error, 'This workflow has no step nowhere for the case to pass or end at.');
  });
});

test("one case's error doesn't stop the others: a type the trigger doesn't take, a document that doesn't read", {
  skip: WINDOWS_SKIP,
}, async () => {
  const rule = workflow();
  await withWorkflow(rule, async (store) => {
    const mixed = await runCases({
      store,
      request: request([
        kase('please fix the site'),
        kase('please fix the site', { message: { ...message('x'), type: 'gmail.message.received', subject: 'Hi' } }),
        kase('please fix the site', { message: message('please', { account: 'other/slack' }) }),
        kase('please call me'),
      ]),
      ruleId: rule.ruleId,
      judge: null,
      now: NOW,
    });
    assert.deepEqual(
      mixed.results.map((result) => [result.passed, result.error]),
      [
        [true, null],
        [
          false,
          'This workflow starts on slack.message.posted messages, and this case is a gmail.message.received message.',
        ],
        [false, "This workflow doesn't watch the account other/slack."],
        [true, null],
      ],
    );
    assert.deepEqual([mixed.passed, mixed.failed], [2, 2]);
    const unreadable = await runCases({
      store,
      request: request([kase('please fix the site'), kase('please call me')], { document: { ruleId: RULE } }),
      ruleId: null,
      judge: null,
      now: NOW,
    });
    assert.equal(unreadable.results.length, 2);
    for (const result of unreadable.results) {
      assert.equal(result.passed, false);
      assert.match(result.error ?? '', /^The workflow doesn't read, so no case can run on it: /u);
      assert.equal(result.ranOn.version, null);
    }
  });
});

test('real judges are counted and capped at 20; the rest answer as asked or yes, and say so', {
  skip: WINDOWS_SKIP,
}, async () => {
  const rule = workflow();
  await withWorkflow(rule, async (store) => {
    const asked: string[] = [];
    // A stand-in for the flow's judge call: it counts what reaches it, and answers no.
    const judge: CaseJudgeFor = ({ run, stepId }) => {
      assert.equal(run.ruleId, rule.ruleId);
      return async (askedOf, inputs) => {
        asked.push(`${stepId}:${String(inputs['/text'] as JsonValue)}`);
        assert.equal(askedOf.question, ask.question);
        return { kind: 'answer', said: 'no', score: 0.1 };
      };
    };
    const cases = Array.from({ length: 25 }, (_, index) =>
      kase(`please fix the site, ${index}`, {
        realJudges: true,
        expect: { kind: 'ends-at', step: 'tell', through: [] },
      }),
    );
    // Without the request's say-so, a case's realJudges asks nothing.
    const quiet = await runCases({ store, request: request(cases), ruleId: rule.ruleId, judge, now: NOW });
    assert.equal(quiet.realJudgeCalls, 0);
    assert.equal(asked.length, 0);
    const result = await runCases({
      store,
      request: request(cases, { realJudges: true }),
      ruleId: rule.ruleId,
      judge,
      now: NOW,
    });
    assert.equal(asked.length, 20, 'twenty real judge calls in one run of the cases');
    assert.equal(result.realJudgeCalls, 20);
    assert.deepEqual(
      result.results.map((entry) => entry.realJudgeCalls),
      [...Array.from({ length: 20 }, () => 1), 0, 0, 0, 0, 0],
    );
    const answeredForReal = result.results[0]?.steps.find((step) => step.stepId === 'ask');
    assert.deepEqual([answeredForReal?.outcome, texts(answeredForReal?.would ?? [])], ['no', 'Answers no']);
    const capped = result.results[20]?.steps.find((step) => step.stepId === 'ask');
    assert.equal(capped?.outcome, 'yes');
    assert.equal(
      texts(capped?.would ?? []),
      'Answers, as its first outcome, yes — not asked for real: this run used its 20 real judge calls',
    );
    // A draft that isn't saved asks no judge for real either: there is no version to charge.
    const draft = canonicalFullRuleDocument({ ...rule, version: 6 });
    const unsaved = await runCases({
      store,
      request: request(cases.slice(0, 1), { realJudges: true, document: draft as never }),
      ruleId: rule.ruleId,
      judge,
      now: NOW,
    });
    assert.equal(unsaved.results[0]?.ranOn.version, null);
    assert.equal(unsaved.realJudgeCalls, 0);
    assert.equal(asked.length, 20);
  });
});

test('L4: a run that asks the judges for real is refused as it is read, in plain words and with a closed reason', () => {
  // Security review of 0.37.0 round 3, L4: the path above is kept for a later release, unreachable from a request; a
  // case's own realJudges still says nothing without the run's.
  assert.throws(
    () => parseCasesRunRequest({ document: null, caseIds: null, cases: null, realJudges: true, keep: false }),
    (error: unknown) => {
      assert.ok(error instanceof CommsError);
      assert.equal(error.code, 'USAGE');
      assert.equal(error.message, "A test answers for the judges in this release; it doesn't ask them.");
      assert.deepEqual(error.details, { reason: 'REAL_JUDGES_NOT_IN_THIS_RELEASE' });
      return true;
    },
  );
  const read = parseCasesRunRequest({
    document: null,
    caseIds: null,
    cases: [kase('please fix the site', { realJudges: true })],
    realJudges: false,
    keep: false,
  });
  assert.equal(read.realJudges, false);
  assert.equal(read.cases?.[0]?.realJudges, true);
});

test('keep writes each kept case its last result; keep false and inline cases write nothing at all', {
  skip: WINDOWS_SKIP,
}, async () => {
  const rule = workflow();
  await withWorkflow(rule, async (store) => {
    const cases = new WorkflowCaseStore(store);
    const first = await cases.add(rule.ruleId, kase('please fix the site'));
    const second = await cases.add(rule.ruleId, kase('the site', { expect: { kind: 'not-started' } }));
    const counts = () =>
      Object.fromEntries(
        (
          store.database
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'workflow_test_cases'")
            .all() as { name: string }[]
        ).map(({ name }) => [
          name,
          (store.database.prepare(`SELECT COUNT(*) AS count FROM "${name}"`).get() as { count: number }).count,
        ]),
      );
    const before = counts();
    const unkept = await runCases({
      store,
      request: request([], { cases: null, keep: false }),
      ruleId: rule.ruleId,
      judge: null,
      now: NOW,
    });
    assert.equal(unkept.results.length, 2, 'null cases and null ids: every kept case');
    assert.equal((await cases.get(first.id))?.last, null, 'keep: false writes no last');
    const kept = await runCases({
      store,
      request: request([], { cases: null, caseIds: [second.id], keep: true }),
      ruleId: rule.ruleId,
      judge: null,
      now: NOW,
    });
    assert.deepEqual(
      kept.results.map((result) => result.caseId),
      [second.id],
    );
    assert.equal((await cases.get(first.id))?.last, null);
    assert.deepEqual((await cases.get(second.id))?.last, kept.results[0]);
    assert.deepEqual(counts(), before, 'nothing but a case is written: no run, delivery, event or effect');
    await assert.rejects(
      runCases({
        store,
        request: request([], { cases: null, caseIds: ['c_ffffffffffffffff'] }),
        ruleId: rule.ruleId,
        judge: null,
        now: NOW,
      }),
      /has no test case c_ffffffffffffffff/u,
    );
  });
});

test('judgePath: a not-started case that started went wrong at the trigger', () => {
  const rule = workflow();
  const tried: FlowTestResultV1 = { ruleId: rule.ruleId, version: rule.version, path: ['urgent'], steps: [] };
  assert.deepEqual(judgePath(rule, kase('x', { expect: { kind: 'not-started' } }), true, tried), {
    passed: false,
    wentWrongAt: 'trigger',
  });
});

const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: 'com.cueplusplus.agentcomms',
});

async function cli(
  args: readonly string[],
  stdinText = '',
  env: NodeJS.ProcessEnv = {},
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const stdin = new PassThrough();
  stdin.end(stdinText);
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
  const streams: EventsCliStreams = { stdin, stdout, stderr };
  const code = await run(args, { streams, env, desktopOrigin: ATTESTED });
  await new Promise((resolve) => setImmediate(resolve));
  return { code, stdout: out, stderr: err };
}

test('through a real owner: workflow cases run - writes the last result, and nothing else', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    await setUp(harness, [dryRun]);
    const gmailCase: WorkflowCaseInputV1 = {
      name: 'Sam writes',
      message: {
        type: 'gmail.message.received',
        from: 'Sam <sam@example.com>',
        where: null,
        subject: 'Hello',
        text: 'Hello there',
        attachments: [],
        account: null,
      },
      answers: {},
      realJudges: false,
      expect: { kind: 'not-started' },
      source: { kind: 'written' },
    };
    const added = await cli(
      ['--state-dir', harness.stateDir, '--json', 'workflow', 'cases', 'add', RULE, '-'],
      JSON.stringify(gmailCase),
    );
    assert.equal(added.code, 0, added.stderr);
    const tables = () =>
      readDatabase(harness.stateDir, (database) =>
        Object.fromEntries(
          ['rule_versions', 'workflow_runs', 'deliveries', 'workflow_events', 'dryrun_log', 'decisions'].map(
            (table) => [
              table,
              (database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count,
            ],
          ),
        ),
      );
    const before = tables();
    const ran = await cli(
      ['--state-dir', harness.stateDir, '--json', 'workflow', 'cases', 'run', '-', '--workflow', RULE],
      JSON.stringify({ document: null, caseIds: null, cases: null, realJudges: false, keep: true }),
    );
    assert.equal(ran.code, 0, ran.stderr);
    const result = JSON.parse(ran.stdout) as CasesRunResultV1;
    // The subject exists, so the workflow would start: a case that says it shouldn't fails at the trigger.
    assert.deepEqual(
      result.results.map((entry) => [entry.started, entry.passed, entry.wentWrongAt, entry.ranOn.version]),
      [[true, false, 'trigger', 1]],
    );
    assert.deepEqual(tables(), before, 'a run of the cases writes no run, delivery, event, dry run or decision');
    const listed = await cli(['--state-dir', harness.stateDir, '--json', 'workflow', 'cases', 'list', RULE]);
    assert.deepEqual((JSON.parse(listed.stdout) as WorkflowCasesListResultV1).cases[0]?.last, result.results[0]);
    // A bad request is the CLI's usage error (64), before the owner is asked.
    const bad = await cli(
      ['--state-dir', harness.stateDir, '--json', 'workflow', 'cases', 'run', '-', '--workflow', RULE],
      JSON.stringify({ document: null, caseIds: ['c_0'], cases: null, realJudges: false, keep: true }),
    );
    assert.equal(bad.code, 64, bad.stderr);
    const real = await cli(
      ['--state-dir', harness.stateDir, '--json', 'workflow', 'cases', 'run', '-', '--workflow', RULE],
      JSON.stringify({ document: null, caseIds: null, cases: null, realJudges: true, keep: true }),
    );
    assert.equal(real.code, 64, real.stderr);
    assert.match(real.stderr, /A test answers for the judges in this release; it doesn't ask them\./u);
    const agent = await cli(
      ['--state-dir', harness.stateDir, '--json', 'workflow', 'cases', 'run', '-', '--workflow', RULE],
      '{}',
      { CLAUDECODE: '1' },
    );
    assert.equal(agent.code, 10, agent.stderr);
  });
});
