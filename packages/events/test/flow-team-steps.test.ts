import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  canonicalJson,
  checkFlow,
  draftCopyForTenant,
  eventForOutcome,
  eventsFor,
  type FlowDocumentV1,
  type FlowStep,
  flowWallRefs,
  type JsonObject,
  outcomesOf,
  STEP_KINDS,
  STEP_REFS,
  teamOutcome,
} from '../src/index.ts';

/*
 * Which team? and Find the thread's issue (design 2026-11-22-describe-linear §6, plan Task 0): their shape in a flow,
 * their outcomes, their events, what they reach outside, and what a copy for another workspace leaves behind.
 */

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const owner = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'test/fixtures/flows/owner-example.json'), 'utf8')) as {
  flow: FlowDocumentV1;
};
const targetKinds: Readonly<Record<string, string>> = {
  'client-issues@1': 'linear',
  'client-prompt@2': 'session',
  'client-done@1': 'linear-change',
};

const ACME = {
  outcome: 'acme',
  connection: { id: 'lnc_acmeACMEacmeACME', organization: '8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21' },
  team: { id: '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11', key: 'ACME' },
  about: 'Bugs in the website and the app',
};
const CLI = {
  outcome: 'cli',
  connection: { id: 'lnc_clientCLIclientC', organization: '9a25f56a-dfeb-4b1f-8e3e-4c2d0eaf8b32' },
  team: { id: '1c7b7f1f-9b9f-4d66-8e8d-7b2d1f9c9d22', key: 'CLI' },
  about: 'Requests from clients',
};

type Step = Record<string, unknown>;
/** The steps these tests change are always there (`withTeams` makes them): `pick` and `lookup` are named. */
type Editable = { start: string; steps: Record<string, Step> & { pick: Step; lookup: Step } } & Record<string, unknown>;

/** The owner example with a Which team? step after route's `none`, and a find on one of its outcomes. */
function withTeams(): Editable {
  const f = JSON.parse(canonicalJson(owner.flow)) as Editable;
  const judge = (f.steps.route as { judge: unknown }).judge;
  f.steps.route = { ...f.steps.route, next: { none: 'pick', otherwise: 'found' } };
  f.steps.pick = {
    kind: 'team',
    candidates: [ACME, CLI],
    judge,
    inputs: ['/text'],
    next: { acme: 'issue', cli: 'lookup', none: 'tell', unsure: 'tell' },
  };
  f.steps.lookup = {
    kind: 'find-issue',
    in: { connection: CLI.connection, team: CLI.team },
    withinDays: 30,
    next: { found: 'tell' },
  };
  return f;
}

test('the two kinds are step kinds, after route and after find-session', () => {
  assert.deepEqual(STEP_KINDS.slice(0, 6), ['condition', 'judge', 'route', 'team', 'find-session', 'find-issue']);
});

test('a Which team? step and a find are accepted; the team step’s arrows are its candidates’ words', () => {
  const r = checkFlow(withTeams(), targetKinds);
  assert.ok(r.ok, JSON.stringify(!r.ok && r.problems));
  const pick = r.flow.steps.pick as Extract<FlowStep, { kind: 'team' }>;
  assert.deepEqual(outcomesOf(pick), ['acme', 'cli', 'none', 'unsure']);
  assert.deepEqual(pick.candidates, [ACME, CLI]);
  const lookup = r.flow.steps.lookup as Extract<FlowStep, { kind: 'find-issue' }>;
  assert.deepEqual(outcomesOf(lookup), ['found', 'none']);
  assert.equal(lookup.withinDays, 30);
});

for (const [name, change, words] of [
  [
    'an arrow to an outcome no team has',
    (f) => ((f.steps.pick.next as Record<string, string>).ops = 'tell'),
    'ops is not an outcome',
  ],
  ['one team', (f) => (f.steps.pick.candidates = [ACME]), '2 to 8 teams'],
  [
    'nine teams',
    (f) =>
      (f.steps.pick.candidates = Array.from({ length: 9 }, (_, n) => ({
        ...ACME,
        outcome: `t${n}`,
        team: { ...ACME.team, id: `0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c1${n}` },
      }))),
    '2 to 8 teams',
  ],
  ['a duplicate outcome', (f) => (f.steps.pick.candidates = [ACME, { ...CLI, outcome: 'acme' }]), 'outcome acme once'],
  ['a reserved outcome', (f) => (f.steps.pick.candidates = [ACME, { ...CLI, outcome: 'none' }]), "the step's own"],
  // `then →` is the text's otherwise, so a team outcome `then` could not be written back (merge, 2026-11-22).
  ['the outcome then', (f) => (f.steps.pick.candidates = [ACME, { ...CLI, outcome: 'then' }]), "the step's own"],
  ['an outcome with _', (f) => (f.steps.pick.candidates = [ACME, { ...CLI, outcome: 'cli_x' }]), 'lowercase letter'],
  [
    'an outcome starting with a digit',
    (f) => (f.steps.pick.candidates = [ACME, { ...CLI, outcome: '9ops' }]),
    'lowercase letter',
  ],
  ['the same team twice', (f) => (f.steps.pick.candidates = [ACME, { ...ACME, outcome: 'again' }]), 'team ACME once'],
  ['an empty about', (f) => (f.steps.pick.candidates = [ACME, { ...CLI, about: '' }]), 'about words'],
  ['an about over 200', (f) => (f.steps.pick.candidates = [ACME, { ...CLI, about: 'x'.repeat(201) }]), 'about words'],
  [
    'a team named by a Linear name',
    (f) => (f.steps.pick.candidates = [ACME, { ...CLI, name: 'Client requests' }]),
    'exactly',
  ],
  [
    'a connection that is no connection',
    (f) =>
      (f.steps.pick.candidates = [
        ACME,
        { ...CLI, connection: { id: 'x', organization: CLI.connection.organization } },
      ]),
    'lnc_',
  ],
  ['a find 0 days back', (f) => (f.steps.lookup.withinDays = 0), '1 to 90 days'],
  ['a find 91 days back', (f) => (f.steps.lookup.withinDays = 91), '1 to 90 days'],
  ['a find with no team', (f) => (f.steps.lookup.in = { connection: CLI.connection }), 'exactly'],
] as const satisfies readonly (readonly [string, (f: Editable) => unknown, string])[])
  test(`checkFlow refuses ${name}`, () => {
    const f = withTeams();
    change(f);
    const r = checkFlow(f, targetKinds);
    assert.ok(!r.ok);
    assert.ok(
      r.problems.some((problem) => problem.message.includes(words)),
      `${words}: ${JSON.stringify(r.problems.map((problem) => problem.message))}`,
    );
  });

test('teamOutcome: lowercase, _ as -, a leading digit after t-, a clash numbered', () => {
  assert.equal(teamOutcome('ACME', new Set()), 'acme');
  assert.equal(teamOutcome('MY_TEAM', new Set()), 'my-team');
  assert.equal(teamOutcome('9OPS', new Set()), 't-9ops');
  assert.equal(teamOutcome('ACME', new Set(['acme'])), 'acme-2');
  assert.equal(teamOutcome('ACME', new Set(['acme', 'acme-2'])), 'acme-3');
  assert.equal(teamOutcome('NONE', new Set()), 'none-2');
  const long = teamOutcome('A'.repeat(32), new Set(['a'.repeat(32)]));
  assert.equal(long.length, 32);
  assert.ok(long.endsWith('-2'));
});

test('the catalogue: a team step is matched by any of its teams; a find is found or not-found', () => {
  assert.deepEqual(eventsFor('step.team').slice(-3), ['matched', 'none', 'unsure']);
  assert.equal(eventForOutcome('step.team', 'acme'), 'matched');
  assert.equal(eventForOutcome('step.team', 'none'), 'none');
  assert.equal(eventForOutcome('step.team', 'unsure'), 'unsure');
  assert.ok(eventsFor('step.find-issue').includes('not-found'));
  assert.equal(eventForOutcome('step.find-issue', 'found'), 'found');
  assert.equal(eventForOutcome('step.find-issue', 'none'), 'not-found');
});

test('what they reach outside: each team’s connection, the judge, and the find’s connection', () => {
  assert.deepEqual(STEP_REFS.team, ['linear', 'judge']);
  assert.deepEqual(STEP_REFS['find-issue'], ['linear']);
  const r = checkFlow(withTeams(), targetKinds);
  assert.ok(r.ok);
  const linear = flowWallRefs(r.flow).filter((ref) => ref.kind === 'linear');
  assert.deepEqual(linear, [
    { kind: 'linear', connection: CLI.connection, team: CLI.team, step: 'lookup' },
    { kind: 'linear', connection: ACME.connection, team: ACME.team, step: 'pick' },
    { kind: 'linear', connection: CLI.connection, team: CLI.team, step: 'pick' },
  ]);
  assert.ok(flowWallRefs(r.flow).some((ref) => ref.kind === 'judge' && ref.step === 'pick'));
});

test('a copy for another workspace leaves the teams and the find’s connection behind', () => {
  const r = checkFlow(withTeams(), targetKinds);
  assert.ok(r.ok);
  const copy = draftCopyForTenant({ ruleId: 'client-asks', version: 3, flow: r.flow } as unknown as JsonObject, 'x');
  const steps = (copy.flow as { steps: Record<string, Record<string, unknown>> }).steps;
  assert.deepEqual(steps.pick?.candidates, []);
  assert.deepEqual(steps.lookup?.in, { connection: { id: '', organization: '' }, team: { id: '', key: '' } });
  assert.equal(JSON.stringify(steps).includes('lnc_'), false);
});
