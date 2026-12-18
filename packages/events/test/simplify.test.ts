import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  type AgenticConditionV1,
  checkFlow,
  type DescribableRuleDocument,
  describeStep,
  type FlowDocumentV1,
  type FlowStep,
  type SimplifiableRule,
  simplifyFlow,
} from '../src/index.ts';
import { PACKAGE_ROOT } from './support/realm.ts';

/**
 * A simpler version (0.37.0 round 3, design 2026-10-29-describe-test-bench §4.1; plan T4): each of the four rules found
 * on the spec's owner example with one thing added, the arrows into a removed step leading to its single next step, a
 * step whose output another reads kept, no reachable step with an outside effect ever removed, and every proposal and
 * `all` a flow `checkFlow` takes.
 */

type FlowRule = SimplifiableRule & DescribableRuleDocument & { flow: FlowDocumentV1 };

const owner = JSON.parse(
  readFileSync(join(PACKAGE_ROOT, 'test', 'fixtures', 'flows', 'owner-example.json'), 'utf8'),
) as FlowRule;

/** The owner example with these steps added or replaced, starting where it says. */
function withSteps(steps: Readonly<Record<string, FlowStep>>, start = owner.flow.start): FlowRule {
  const copy = structuredClone(owner) as FlowRule & { flow: { steps: Record<string, FlowStep>; start: string } };
  copy.flow.steps = { ...copy.flow.steps, ...steps };
  copy.flow.start = start;
  return copy;
}

const ask = { ...(owner as unknown as { agentic: AgenticConditionV1 }).agentic, inputs: ['/text'] };
const site = { path: '/fields/text', op: 'contains', value: 'site', caseSensitive: false };

/** A step in the words the canvas gives it (§1.9): what a proposal's reason names it by. */
const say = (rule: FlowRule, id: string) =>
  describeStep(rule, id)
    .map((part) => part.text)
    .join('');

function checks(rule: FlowRule, flow: FlowDocumentV1): boolean {
  const kinds = Object.fromEntries(rule.targets.map((entry) => [`${entry.targetId}@${entry.version}`, entry.kind]));
  const result = checkFlow(flow, kinds);
  return result.ok || assert.fail(JSON.stringify(result.problems));
}

test('the owner example as it is has nothing to simplify', () => {
  assert.deepEqual(simplifyFlow(owner), { proposals: [], all: null });
  const { flow: _flow, ...straight } = owner;
  assert.deepEqual(simplifyFlow(straight as FlowRule), { proposals: [], all: null }, 'nor has a workflow with no flow');
});

test('a step no path reaches goes', () => {
  const rule = withSteps({ orphan: { kind: 'condition', when: site, next: { yes: 'tell' } } as FlowStep });
  const { proposals, all } = simplifyFlow(rule);
  assert.deepEqual(
    proposals.map((proposal) => [proposal.rule, proposal.steps]),
    [['unreachable', ['orphan']]],
  );
  assert.equal(proposals[0]?.why, `Nothing leads to "${say(rule, 'orphan')}", so it never runs.`);
  assert.equal(Object.hasOwn(proposals[0]?.document.flow?.steps ?? {}, 'orphan'), false);
  assert.ok(all !== null && checks(rule, all.flow as FlowDocumentV1));
});

test('a condition or a judge whose every outcome goes to one step decides nothing: the arrows into it go there', () => {
  const rule = withSteps(
    {
      check: { kind: 'condition', when: site, next: { yes: 'route', no: 'route' } } as FlowStep,
      route: { ...(owner.flow.steps.route as FlowStep), next: { none: 'tell', otherwise: 'gate' } } as FlowStep,
      gate: { kind: 'judge', ask, next: { otherwise: 'found' } } as FlowStep,
    },
    'check',
  );
  const { proposals, all } = simplifyFlow(rule);
  assert.deepEqual(
    proposals.map((proposal) => [proposal.id, proposal.rule, proposal.steps]),
    [
      ['p1', 'decides-nothing', ['check']],
      ['p2', 'decides-nothing', ['gate']],
    ],
  );
  const [check, gate] = proposals;
  assert.equal(check?.document.flow?.start, 'route', 'the start moves to its one next step');
  assert.equal(
    check?.why,
    `"${say(rule, 'check')}" goes on to "${say(rule, 'route')}" whatever it answers, so it decides nothing.`,
  );
  assert.deepEqual(
    (gate?.document.flow?.steps.route as { next: unknown } | undefined)?.next,
    { none: 'tell', otherwise: 'found' },
    'the arrow into the judge goes to its single next step',
  );
  assert.match(gate?.why ?? '', /Leaving it out saves a call to the judge on every run\.$/u);
  assert.ok(all !== null);
  assert.equal(all?.flow?.start, 'route');
  assert.deepEqual(
    Object.keys(all?.flow?.steps ?? {}).filter((id) => id === 'check' || id === 'gate'),
    [],
  );
  assert.ok(checks(rule, all?.flow as FlowDocumentV1));
  for (const proposal of proposals) assert.ok(checks(rule, proposal.document.flow as FlowDocumentV1));
});

test('the second of two steps in a row asking the same thing goes; the first answers for both', () => {
  const rule = withSteps(
    {
      first: { kind: 'condition', when: site, next: { yes: 'again', no: 'tell' } } as FlowStep,
      again: { kind: 'condition', when: site, label: 'once more', next: { yes: 'route', no: 'note' } } as FlowStep,
    },
    'first',
  );
  const { proposals, all } = simplifyFlow(rule);
  assert.deepEqual(
    proposals.map((proposal) => [proposal.rule, proposal.steps]),
    [['repeated', ['again']]],
  );
  assert.deepEqual((proposals[0]?.document.flow?.steps.first as { next: unknown } | undefined)?.next, {
    yes: 'route',
    no: 'tell',
  });
  assert.equal(
    proposals[0]?.why,
    `"${say(rule, 'again')}" asks the same as "${say(rule, 'first')}" just before it, so it always answers the same.`,
  );
  assert.ok(all !== null && checks(rule, all.flow as FlowDocumentV1));
});

test('a split with one branch becomes that branch', () => {
  const rule = withSteps({ both: { kind: 'split', branches: ['route'] } as FlowStep }, 'both');
  const { proposals } = simplifyFlow(rule);
  assert.deepEqual(
    proposals.map((proposal) => [proposal.rule, proposal.steps, proposal.document.flow?.start]),
    [['one-branch-split', ['both'], 'route']],
  );
  assert.equal(
    proposals[0]?.why,
    `"${say(rule, 'both')}" has one branch, so it can simply go on to "${say(rule, 'route')}".`,
  );
});

test('a step whose output another reads, or that ticks events, stays', () => {
  const read = withSteps(
    {
      gate: { kind: 'judge', ask, next: { otherwise: 'sure' } } as FlowStep,
      sure: {
        kind: 'condition',
        when: { path: '/steps/gate/score', op: 'gte', value: 0.9 },
        next: { yes: 'route', no: 'tell' },
      } as FlowStep,
    },
    'gate',
  );
  assert.deepEqual(simplifyFlow(read).proposals, [], 'a later condition reads the judge’s score');
  const ticks = withSteps(
    { check: { kind: 'condition', when: site, emit: ['yes'], next: { otherwise: 'route' } } as unknown as FlowStep },
    'check',
  );
  assert.deepEqual(
    simplifyFlow(ticks).proposals.map((proposal) => proposal.steps),
    [],
    'a step that raises its events is not removed',
  );
});

test('never removes a reachable start-session, worktree, deliver, notify or raise', () => {
  const steps = owner.flow.steps as Readonly<Record<string, FlowStep>>;
  const rule = withSteps({
    // Each outside step's every outcome leads one way, and two notices and two raises stand in a row.
    tell: { kind: 'notify', text: 'Have a look', next: { sent: 'tell-again' } } as FlowStep,
    'tell-again': { kind: 'notify', text: 'Have a look', next: {} } as FlowStep,
    found: { ...(steps.found as FlowStep), next: { otherwise: 'found-again' } } as FlowStep,
    'found-again': {
      ...(steps.found as FlowStep),
      name: 'project-found-again',
      next: { otherwise: 'issue' },
    } as FlowStep,
    tree: { ...(steps.tree as FlowStep), next: { otherwise: 'start' } } as FlowStep,
    start: { ...(steps.start as FlowStep), next: { otherwise: 'give' } } as FlowStep,
    give: { ...(steps.give as FlowStep), next: { otherwise: 'wait' } } as FlowStep,
  });
  const removed = simplifyFlow(rule).proposals.flatMap((proposal) => proposal.steps);
  const kinds = new Set(removed.map((id) => (rule.flow.steps[id] as FlowStep).kind));
  for (const kind of ['start-session', 'worktree', 'deliver', 'notify', 'raise'] as const)
    assert.equal(kinds.has(kind), false, `no ${kind} is removed`);
});
