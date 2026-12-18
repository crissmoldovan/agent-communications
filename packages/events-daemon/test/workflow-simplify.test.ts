import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RuleCheckResultV1 } from '../src/runtime/workflow/flow-test.ts';
import type { WorkflowSimplifyResultV1 } from '../src/runtime/workflow/simplify.ts';
import { cli, DAVID, rule, structured, tool, withLaneOwner } from './support/lane-harness.ts';
import { WINDOWS_SKIP } from './support/short-temp.ts';

/*
 * A simpler version through a real owner (0.37.0 round 3, design 2026-10-29-describe-test-bench §4.3; plan T4): the
 * person's `workflow simplify -` and an agent's `events_rule_simplify` answer the same, every proposal and `all` read as
 * the event service reads a document, and nothing is written. The rules themselves are `@agentcomms/events`' tests.
 */

const LIMITS = {
  runsPerHour: 10,
  concurrentRuns: 2,
  sessionsPerHour: 2,
  worktreesPerDay: 5,
  linearWritesPerHour: 30,
  eventsPerHour: 120,
  runMs: 259_200_000,
};

/** The harness's workflow with a flow whose first check decides nothing: whatever it answers, it tells the person. */
const document = () => ({
  ...rule(1, []),
  flow: {
    flowVersion: 1,
    start: 'check',
    steps: {
      check: { kind: 'condition', when: { path: '/fields/subject', op: 'exists' }, next: { yes: 'tell', no: 'tell' } },
      tell: { kind: 'notify', text: 'A mail came in', next: {} },
    },
    limits: LIMITS,
  },
});

test('workflow simplify - and events_rule_simplify answer the same, and every document reads', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    const before = await harness.control.request('rules-list');
    const person = await cli(harness.stateDir, ['--json', 'workflow', 'simplify', JSON.stringify(document())]);
    assert.equal(person.code, 0, person.err);
    const fromCli = JSON.parse(person.out) as WorkflowSimplifyResultV1;
    assert.deepEqual(
      fromCli.proposals.map((proposal) => [proposal.id, proposal.rule, proposal.steps, proposal.document.flow?.start]),
      [['p1', 'decides-nothing', ['check'], 'tell']],
    );
    assert.match(fromCli.proposals[0]?.why ?? '', / whatever it answers, so it decides nothing\.$/u);
    assert.deepEqual(fromCli.all?.flow?.steps, { tell: { kind: 'notify', text: 'A mail came in', next: {} } });
    const window = await harness.window(DAVID);
    const fromMcp = structured(await tool(window, 'events_rule_simplify', { document: document() }));
    assert.deepEqual(fromMcp, fromCli, 'the agent is answered as the person is');
    const checked = await cli(harness.stateDir, ['--json', 'workflow', 'check', JSON.stringify(fromCli.all)]);
    assert.deepEqual(JSON.parse(checked.out) as RuleCheckResultV1, { ok: true, problems: [] });
    const unreadable = await cli(harness.stateDir, ['--json', 'workflow', 'simplify', '{"ruleId":"x"}']);
    assert.equal(unreadable.code, 65, 'a document that does not read is bad data, not a misused command');
    assert.deepEqual(await harness.control.request('rules-list'), before, 'nothing is saved');
  });
});
