// @vitest-environment node
/*
 * Describe it, with Linear (design 2026-11-22-describe-linear, plan Track A1): what the app reads at its edge for the
 * two new step kinds, a try's grown issue, a question marked as a team pick, and one Linear team's lists. All made up:
 * Acme Studio, ACME, Sam and every id are nobody's.
 */
import { describe, expect, test } from 'vitest';
import { readLinearTeam } from '../integrations.ts';
import type { JsonObject } from '../rule-editor/model.ts';
import { readDescribeV2 } from '../screens/workflows/conversation/read-describe-v2.ts';
import { runSteps } from '../workflows/run-graph.ts';
import { readFlowTest, readRunShow, STEP_KINDS, UnknownShapeError } from '../workflows/types.ts';
import flowFixture from './fixtures/describe-linear-flow.json';
import runShowFixture from './fixtures/run-show.v036.json';
import describeV036 from './fixtures/workflow-describe.v036.json';
import describeV037 from './fixtures/workflow-describe.v037.json';
import tryFixture from './fixtures/workflow-test-flow.v036.json';

const TEAM_ID = '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11';

/** A try's step, made up, on the Linear step's path. */
const issueStep = (issue: unknown) => ({
  stepId: 'issue-acme',
  kind: 'deliver',
  outcome: 'done',
  would: [{ text: 'would make an issue in ACME', kind: 'plain' }],
  issue,
  events: [],
});

const FULL_ISSUE = {
  title: 'Checkout shows a blank page',
  description: 'From Jo, in #support (Slack)\n\nCheckout shows a blank page.',
  team: 'ACME',
  project: 'Website',
  state: 'Triage',
  priority: { value: 1, rule: 0 },
  labels: ['Bug', 'Client'],
  assignee: 'Sam',
  due: '2026-11-24',
};

describe('the two new kinds, read (§6)', () => {
  test('a run and a try may hold a Which team? and a Find the thread’s issue step', () => {
    // In the event service's order: team after route, find-issue after find-session.
    expect(STEP_KINDS.indexOf('team')).toBe(STEP_KINDS.indexOf('route') + 1);
    expect(STEP_KINDS.indexOf('find-issue')).toBe(STEP_KINDS.indexOf('find-session') + 1);
    const run = {
      ...runShowFixture,
      steps: [
        { ...runShowFixture.steps[0], stepId: 'pick', kind: 'team', outcome: 'acme' },
        { ...runShowFixture.steps[0], stepId: 'find', kind: 'find-issue', outcome: 'found' },
      ],
    };
    expect(readRunShow(run).steps.map((step) => step.kind)).toEqual(['team', 'find-issue']);
    const tried = readFlowTest({
      ...tryFixture,
      path: ['pick'],
      steps: [{ stepId: 'pick', kind: 'team', outcome: 'acme', would: [], events: [] }],
    });
    expect(tried.steps[0]?.kind).toBe('team');
  });
});

describe('a run’s line for each (§6.1, §6.2)', () => {
  const record = (stepId: string, kind: string, outcome: string, output: Record<string, unknown>) => ({
    ...runShowFixture.steps[0],
    stepId,
    kind,
    state: 'done',
    outcome,
    output,
  });
  const lines = (steps: unknown[]) =>
    Object.fromEntries(
      runSteps(flowFixture as unknown as JsonObject, readRunShow({ ...runShowFixture, steps }), {
        time: () => '10:42',
        home: null,
      }).map((step) => [step.stepId, step.line]),
    );

  test('Which team? says the team by its key, and the judge’s yes; none and unsure in words', () => {
    expect(lines([record('pick', 'team', 'acme', { teamKey: 'ACME', reason: 'judge', score: 0.82 })]).pick).toBe(
      'ACME, the judge said yes at 0.82',
    );
    expect(lines([record('pick', 'team', 'none', {})]).pick).toBe('No team fitted');
    expect(lines([record('pick', 'team', 'unsure', {})]).pick).toBe('Not sure which team');
  });

  test('Find the thread’s issue says the issue it found, or that there was none', () => {
    const issue = {
      id: '0f000000-0000-4000-8000-000000000001',
      identifier: 'ACME-12',
      url: 'https://linear.example/ACME-12',
    };
    expect(lines([record('find', 'find-issue', 'found', { issue, teamKey: 'ACME' })]).find).toBe('Found ACME-12');
    expect(lines([record('find', 'find-issue', 'none', { issue: null, teamKey: 'ACME' })]).find).toBe(
      'No issue made for this conversation',
    );
  });
});

describe('a try’s issue, every part (§9)', () => {
  test('it reads every part the event service sends', () => {
    const read = readFlowTest({ ...tryFixture, steps: [issueStep(FULL_ISSUE)] });
    expect(read.steps[0]?.issue).toEqual(FULL_ISSUE);
  });

  test('a part not set is null, and labels may be none', () => {
    const bare = { ...FULL_ISSUE, project: null, state: null, priority: null, labels: [], assignee: null, due: null };
    expect(readFlowTest({ ...tryFixture, steps: [issueStep(bare)] }).steps[0]?.issue).toEqual(bare);
  });

  test('an event service before it sends the title and description alone: read as they are', () => {
    const read = readFlowTest(tryFixture);
    expect(read.steps[1]?.issue).toEqual({ title: 'A change to the booking form', description: 'Asked by a client.' });
  });

  test('a part of the wrong shape, or some parts without the rest, is not a shape the app knows', () => {
    const broken = [
      { ...FULL_ISSUE, priority: { value: 5, rule: null } },
      { ...FULL_ISSUE, priority: { value: 2, rule: -1 } },
      { ...FULL_ISSUE, labels: ['Bug', 3] },
      { ...FULL_ISSUE, due: 3 },
      (({ due: _due, ...rest }) => rest)(FULL_ISSUE),
    ];
    for (const issue of broken)
      expect(() => readFlowTest({ ...tryFixture, steps: [issueStep(issue)] })).toThrow(UnknownShapeError);
  });
});

describe('a question marked as a team pick (§5.3)', () => {
  const withQuestions = (questions: unknown[]) => readDescribeV2({ ...describeV037, questions });
  const question = (more: Record<string, unknown>) => ({
    id: 'teams',
    step: 'issue',
    question: 'Which teams get the issues?',
    why: '',
    choices: [],
    case: null,
    ...more,
  });

  test('`pick` is read: linear-teams, or null', () => {
    const read = withQuestions([question({ pick: 'linear-teams' }), question({ id: 'where', pick: null })]);
    expect(read.questions.map((each) => each.pick)).toEqual(['linear-teams', null]);
    // A pick question may have no choices: the app lists the teams.
    expect(read.questions[0]?.choices).toEqual([]);
  });

  test('an answer kept from before, with no `pick`, reads as null; so does a version 1 answer', () => {
    expect(readDescribeV2(describeV037).questions[0]?.pick).toBeNull();
    expect(readDescribeV2(describeV036).questions.every((each) => each.pick === null)).toBe(true);
  });

  test('a mark the app does not know, or a second pick in one answer, asks as a plain question', () => {
    const read = withQuestions([
      question({ pick: 'linear-projects' }),
      question({ id: 'first', pick: 'linear-teams' }),
      question({ id: 'second', pick: 'linear-teams' }),
    ]);
    expect(read.questions.map((each) => each.pick)).toEqual([null, 'linear-teams', null]);
  });
});

describe('one Linear team, as `integration show linear --connection --team` reads it (§4.1)', () => {
  const RESULT = {
    integration: 'linear',
    connected: true,
    workspace: 'Acme Studio',
    teams: [{ id: TEAM_ID, key: 'ACME', name: 'Acme Studio' }],
    labels: [
      { id: '1c7b7f1f-9b9f-4d66-8e8d-7b2d1f9c9d01', name: 'Bug' },
      { id: '1c7b7f1f-9b9f-4d66-8e8d-7b2d1f9c9d02', name: 'Client' },
    ],
    states: [
      { id: '7e3a0000-0000-4000-8000-000000000001', name: 'Triage', type: 'triage', position: 0 },
      { id: '7e3a0000-0000-4000-8000-000000000002', name: 'In Progress', type: 'started', position: 1 },
    ],
    projects: [{ id: '5d2c0000-0000-4000-8000-000000000001', name: 'Website', state: 'started' }],
    members: [
      { id: '9f000000-0000-4000-8000-000000000001', name: 'Sam', active: true },
      { id: '9f000000-0000-4000-8000-000000000002', name: 'Lee', active: false },
    ],
  };

  test('its labels, statuses, projects and people', () => {
    const read = readLinearTeam(RESULT);
    expect(read?.labels?.map((each) => each.name)).toEqual(['Bug', 'Client']);
    expect(read?.states).toEqual(RESULT.states);
    expect(read?.projects).toEqual(RESULT.projects);
    expect(read?.members).toEqual(RESULT.members);
  });

  test('a status of a type Linear does not have, or an entry of no shape, is left out', () => {
    const read = readLinearTeam({
      ...RESULT,
      states: [...RESULT.states, { id: 'x', name: 'Duplicate', type: 'duplicate', position: 2 }, 'nothing'],
      members: [...RESULT.members, { id: 'y', name: 'Someone' }],
    });
    expect(read?.states?.map((each) => each.name)).toEqual(['Triage', 'In Progress']);
    expect(read?.members?.map((each) => each.name)).toEqual(['Sam', 'Lee']);
  });

  test('an event service before it says no lists but labels: those it says nothing of are null', () => {
    const { states: _s, projects: _p, members: _m, ...older } = RESULT;
    const read = readLinearTeam(older);
    expect(read?.labels).toHaveLength(2);
    expect(read?.states).toBeNull();
    expect(read?.projects).toBeNull();
    expect(read?.members).toBeNull();
  });

  test('an answer that is no Linear view is not read', () => {
    expect(readLinearTeam({ integration: 'agent-sessions' })).toBeNull();
    expect(readLinearTeam(null)).toBeNull();
  });
});
