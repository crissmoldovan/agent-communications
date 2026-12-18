import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkFlow, type JsonObject, parseRuleText, printRuleText, ruleTextRawSites } from '../src/index.ts';
import { PACKAGE_ROOT } from './support/realm.ts';

/**
 * The workflow text's `flow` section (workflows design §4.4, W17): steps, arrows, events, Raise and chains. A flow's
 * text parses to its document and prints back to the same text; the fixtures under `fixtures/flows/` are pairs, and
 * the owner's example (`owner-example.json`, written with the flow contracts) is the source of truth for the words.
 */

const FLOWS = join(PACKAGE_ROOT, 'test', 'fixtures', 'flows');
const read = (name: string) => readFileSync(join(FLOWS, name), 'utf8');
const readJson = (name: string) => JSON.parse(read(name)) as JsonObject;

type Doc = Record<string, unknown> & {
  flow: Record<string, unknown> & { steps: Record<string, Record<string, unknown>> };
};

function parsed(text: string): Doc {
  const result = parseRuleText(text);
  assert.ok(result.ok, `the text parses:\n${text}\n${JSON.stringify(result)}`);
  return result.doc as unknown as Doc;
}

function errors(text: string) {
  const result = parseRuleText(text);
  assert.equal(result.ok, false, `the text is refused:\n${text}`);
  return result.ok ? [] : result.errors;
}

/** The kinds of a document's targets, as `checkFlow` takes them. */
function kindsOf(doc: { targets: readonly { targetId: string; version: number; kind: string }[] }) {
  return Object.fromEntries(doc.targets.map((target) => [`${target.targetId}@${target.version}`, target.kind]));
}

const HEAD = [
  'workflow client-asks, version 5',
  '',
  'when a Slack message is posted in acme/slack, in conversation C0123',
  'match text exists',
  '',
];
const TAIL = ['', 'keep text', 'at most 60 an hour', ''];
const workflow = (...flow: string[]) => [...HEAD, ...flow, ...TAIL].join('\n');

test('the owner example parses to its JSON and prints back to its text, byte for byte', () => {
  const doc = parsed(read('owner-example.txt'));
  assert.deepEqual(doc, readJson('owner-example.json'));
  assert.equal(printRuleText(doc), read('owner-example.txt'));
  assert.equal(checkFlow(doc.flow, kindsOf(doc as never)).ok, true);
});

for (const name of ['split', 'chained', 'raise-fields', 'straight-with-events', 'thread', 'linear-teams'])
  test(`the ${name} flow parses to its JSON, prints back to its text, and checkFlow accepts it`, () => {
    const doc = parsed(read(`${name}.txt`));
    assert.deepStrictEqual(doc, readJson(`${name}.json`));
    assert.equal(printRuleText(readJson(`${name}.json`)), read(`${name}.txt`));
    assert.deepEqual(ruleTextRawSites(read(`${name}.txt`)), [], 'the words say all of it: no raw');
    const checked = checkFlow(doc.flow, kindsOf(doc as never));
    assert.ok(checked.ok, JSON.stringify(checked));
    assert.deepStrictEqual(checked.flow, doc.flow, 'the fixture is the canonical flow');
  });

test('a workflow without the Linear words of 0.37 prints as it did, byte for byte', () => {
  // The owner example's text as 0.36 printed it (sha-256 of the bytes): no new line or word reaches an old document.
  const printed = printRuleText(readJson('owner-example.json'));
  assert.equal(
    createHash('sha256').update(printed).digest('hex'),
    '08cb2418ec4e2bd0942366dd465a74c86f6fcf6b4da7b324c2d2a447db678753',
  );
  assert.doesNotMatch(printed, /\n {4}(?:priority|due) /u);
});

/** The Linear teams fixture's ids, for the lines below. */
const ACME = {
  connection: { id: 'lnc_acmeACMEacmeACME', organization: '8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21' },
  team: { id: '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11', key: 'ACME' },
};
const CLI = {
  connection: { id: 'lnc_clientCLIclientC', organization: '9a25f56a-dfeb-4b1f-8e3e-4c2d0eaf8b32' },
  team: { id: '1c7b7f1f-9b9f-4d66-8e8d-7b2d1f9c9d22', key: 'CLI' },
};
const connectionWords = (place: typeof ACME) =>
  `connection ${place.connection.id}, in Linear workspace ${place.connection.organization}`;
const SAM = '4d3c2b1a-0f9e-4d8c-8b7a-6a5f4e3d2c1b';

/** A Which team? step's lines, its teams as `[key, outcome, place]`, with no judge's lines of its own. */
const teamStep = (teams: readonly (readonly [key: string, outcome: string, place: typeof ACME])[], ...rest: string[]) =>
  workflow(
    'flow',
    `  step pick: choose a Linear team among ${teams.map(([key]) => key).join(' and ')}, by jev version 2 via typesafe`,
    '    looking at text',
    ...teams.flatMap(([key, outcome, place]) => [
      `    team ${key} as ${outcome}, id ${place.team.id}, "For ${key}"`,
      `      ${connectionWords(place)}`,
    ]),
    ...rest,
    '  step tell: tell me "x"',
  );

test('choose a Linear team among …: each team its outcome, id, about words and connection; arrows by outcome (§6.1)', () => {
  const text = teamStep(
    [
      ['ACME', 'acme', ACME],
      ['ACME', 'acme-2', { ...CLI, team: { ...CLI.team, key: 'ACME' } }],
    ],
    '    acme → tell',
    '    acme-2 → end',
    '    unsure → tell',
  );
  const doc = parsed(text);
  assert.deepStrictEqual(doc.flow.steps.pick, {
    kind: 'team',
    candidates: [
      { outcome: 'acme', ...ACME, about: 'For ACME' },
      { outcome: 'acme-2', connection: CLI.connection, team: { id: CLI.team.id, key: 'ACME' }, about: 'For ACME' },
    ],
    judge: { judge: { judgeId: 'jev', version: 2, provider: 'typesafe' } },
    inputs: ['/text'],
    next: { acme: 'tell', 'acme-2': 'end', unsure: 'tell', otherwise: 'tell' },
  });
  assert.equal(printRuleText(doc), text, 'two teams with one key in two connections stay two outcomes');
  // `looking at nothing`, no judge yet, and a team whose connection is not said yet: the event service refuses those.
  const bare = workflow(
    'flow',
    '  step pick: choose a Linear team among ACME and CLI',
    '    looking at nothing',
    `    team ACME as acme, id ${ACME.team.id}, "Bugs, \\"all of them\\""`,
    `    team CLI as cli, id ${CLI.team.id}, "Requests"`,
    `      ${connectionWords(CLI)}`,
  );
  const steps = parsed(bare).flow.steps;
  assert.deepStrictEqual(steps.pick, {
    kind: 'team',
    candidates: [
      { outcome: 'acme', team: ACME.team, about: 'Bugs, "all of them"' },
      { outcome: 'cli', ...CLI, about: 'Requests' },
    ],
    inputs: [],
    next: {},
  });
  assert.equal(printRuleText(parsed(bare)), bare);
});

test('find the issue made for this conversation in team …: its connection and team id, 90 days when not said (§6.2)', () => {
  const lines = (head: string) =>
    workflow(
      'flow',
      `  step find: ${head}`,
      `    ${connectionWords(ACME)}`,
      `    team id ${ACME.team.id}`,
      '    found → close',
      '  step close: linear change client-done, version 1, in team ACME, on find',
      '    comment "Fixed, they say"',
    );
  const doc = parsed(lines('find the issue made for this conversation in team ACME'));
  assert.deepStrictEqual(doc.flow.steps.find, {
    kind: 'find-issue',
    in: ACME,
    withinDays: 90,
    next: { found: 'close', otherwise: 'close' },
  });
  assert.deepStrictEqual(doc.flow.steps.close?.to, { issue: 'find' });
  assert.equal(printRuleText(doc), lines('find the issue made for this conversation in team ACME'));
  const one = lines('find the issue made for this conversation in team ACME, in the last 1 day');
  assert.equal(parsed(one).flow.steps.find?.withinDays, 1);
  assert.equal(printRuleText(parsed(one)), one);
  const thirty = lines('find the issue made for this conversation in team ACME, in the last 30 days');
  assert.equal(parsed(thirty).flow.steps.find?.withinDays, 30);
  assert.equal(printRuleText(parsed(thirty)), thirty);
});

/** One Linear issue step with the lines given under it, and its target as parsed. */
function issueWith(line: string, ...below: string[]): { text: string; target: Record<string, unknown> } {
  const text = workflow(
    'flow',
    `  step issue: linear issue client-acme, version 1, in team ACME${line}`,
    `    team id ${ACME.team.id}`,
    ...below,
    '    title "{{text}}"',
  );
  const doc = parsed(text) as Doc & { targets: Record<string, unknown>[] };
  assert.equal(printRuleText(doc), text, `prints back:\n${text}`);
  return { text, target: doc.targets[0] as Record<string, unknown> };
}

test("a Linear issue's project, state, priority, due and named assignee (§8.1)", () => {
  const { target } = issueWith(
    `, assigned to "Sam", id ${SAM}`,
    '    project Website, id 5d2c7e1a-3b4f-4c5d-9e6f-7a8b9c0d1e2f',
    '    state Todo, an unstarted state',
    '    state id 7e3a9b4c-5d6e-4f7a-9b8c-9c0d1e2f3a4b',
    '    priority high',
    "    due 2 days after it's made",
  );
  assert.deepStrictEqual(target.project, { id: '5d2c7e1a-3b4f-4c5d-9e6f-7a8b9c0d1e2f', name: 'Website' });
  assert.deepStrictEqual(target.state, { id: '7e3a9b4c-5d6e-4f7a-9b8c-9c0d1e2f3a4b', name: 'Todo', type: 'unstarted' });
  assert.deepStrictEqual(target.priority, { rules: [], otherwise: 2 }, 'no rules: otherwise only');
  assert.deepStrictEqual(target.due, { afterDays: 2 });
  assert.deepStrictEqual(target.assignee, { id: SAM, name: 'Sam' });
  assert.deepStrictEqual(issueWith('', "    due 1 day after it's made").target.due, { afterDays: 1 });
  assert.deepStrictEqual(issueWith('', '    state Triage, a triage state').target.state, {
    name: 'Triage',
    type: 'triage',
  });
  // Each priority word is its number in Linear: none 0, urgent 1, high 2, medium 3, low 4.
  for (const [word, value] of [
    ['none', 0],
    ['urgent', 1],
    ['high', 2],
    ['medium', 3],
    ['low', 4],
  ] as const)
    assert.deepStrictEqual(issueWith('', `    priority ${word}`).target.priority, { rules: [], otherwise: value });
  // Today's forms still read, and print as they did.
  assert.deepStrictEqual(issueWith(`, assigned to user ${SAM}`).target.assignee, { id: SAM });
  assert.equal(issueWith(', assigned to me').target.assignee, 'me');
});

test('a priority rule is a condition on a kept field, checked in order; the first that holds sets it (§8.1)', () => {
  const rule = (when: Record<string, unknown>, value: number) => ({ when, value });
  const contains = (value: string, caseSensitive = false) => ({
    path: '/fields/text',
    op: 'contains',
    value,
    caseSensitive,
  });
  assert.deepStrictEqual(
    issueWith('', '    priority urgent if fields.text contains "urgent", otherwise medium').target.priority,
    { rules: [rule(contains('urgent'), 1)], otherwise: 3 },
  );
  assert.deepStrictEqual(
    issueWith(
      '',
      '    priority urgent if fields.text contains "down", matching case, high if not fields.kind is one of "a", "b", low if fields.count is more than 3, none if fields.tag exists, otherwise medium',
    ).target.priority,
    {
      rules: [
        rule(contains('down', true), 1),
        rule({ not: { path: '/fields/kind', op: 'in', values: ['a', 'b'] } }, 2),
        rule({ path: '/fields/count', op: 'gt', value: 3 }, 4),
        rule({ path: '/fields/tag', op: 'exists' }, 0),
      ],
      otherwise: 3,
    },
  );
});

test("a Linear change's priority and named assignee (§8.2)", () => {
  const text = workflow(
    'flow',
    '  step issue: linear issue client-acme, version 1, in team ACME',
    '    title "{{text}}"',
    `  step note: linear change client-done, version 1, in team ACME, assigned to "Jo \\"JJ\\"", id ${SAM}, on issue`,
    '    comment "Done"',
    '    priority urgent',
  );
  const doc = parsed(text) as Doc & { targets: Record<string, unknown>[] };
  assert.equal(doc.targets[1]?.priority, 1);
  assert.deepStrictEqual(doc.targets[1]?.assignee, { id: SAM, name: 'Jo "JJ"' });
  assert.equal(printRuleText(doc), text);
});

test('refused: a team outcome twice, outside the arrows’ pattern, reserved, or not the line’s key; a rule off fields', () => {
  const at = (text: string) => errors(text).map(({ line, message }) => ({ line, message }));
  assert.deepEqual(
    at(
      teamStep([
        ['ACME', 'acme', ACME],
        ['CLI', 'acme', CLI],
      ]),
    ),
    [{ line: 11, message: 'a team step names the outcome acme once' }],
  );
  for (const outcome of ['Acme', '9ops', 'a_b', 'x'.repeat(33)])
    assert.deepEqual(
      at(
        teamStep([
          ['ACME', outcome, ACME],
          ['CLI', 'cli', CLI],
        ]),
      ),
      [
        {
          line: 9,
          message: `a team's outcome is a lowercase letter, then up to 31 lowercase letters, digits and -; found ${JSON.stringify(outcome)}`,
        },
      ],
      outcome,
    );
  for (const outcome of ['none', 'unsure', 'otherwise', 'end'])
    assert.deepEqual(
      at(
        teamStep([
          ['ACME', outcome, ACME],
          ['CLI', 'cli', CLI],
        ]),
      ),
      [{ line: 9, message: `${outcome} is not a team's outcome: it is the step's own` }],
      outcome,
    );
  // The teams' lines follow the step's line, one for each key, in its order.
  assert.deepEqual(
    at(
      workflow(
        'flow',
        '  step pick: choose a Linear team among ACME and CLI',
        `    team CLI as cli, id ${CLI.team.id}, "Requests"`,
        `    team ACME as acme, id ${ACME.team.id}, "Bugs"`,
      ),
    ),
    [{ line: 8, message: "a team step's team lines follow its line's keys: the 1st is ACME, found CLI" }],
  );
  assert.deepEqual(
    at(
      workflow(
        'flow',
        '  step pick: choose a Linear team among ACME and CLI',
        `    team ACME as acme, id ${ACME.team.id}, "Bugs"`,
      ),
    ),
    [{ line: 7, message: "a team step's line names 2 teams, and 1 team line follows it" }],
  );
  // An arrow names a team's outcome, or none, unsure and otherwise.
  assert.match(
    at(
      teamStep(
        [
          ['ACME', 'acme', ACME],
          ['CLI', 'cli', CLI],
        ],
        '    acm → tell',
      ),
    ).at(0)?.message ?? '',
    /^acm is not an outcome of a team step: it has acme, cli, none and unsure, and otherwise; did you mean "acme"\?$/u,
  );
  // A priority rule reads the fields the workflow keeps, never the message itself.
  assert.deepEqual(
    at(
      workflow(
        'flow',
        '  step issue: linear issue client-acme, version 1, in team ACME',
        '    priority urgent if text contains "urgent", otherwise medium',
      ),
    ),
    [
      {
        line: 8,
        message: 'a priority rule reads a field the workflow keeps, as fields.<name>; found text',
      },
    ],
  );
  assert.match(
    at(
      workflow(
        'flow',
        '  step issue: linear issue client-acme, version 1, in team ACME',
        '    priority urgent if fields.text contains "urgent"',
      ),
    ).at(0)?.message ?? '',
    /a priority with rules says what it is otherwise, at the end: otherwise <priority>/u,
  );
  assert.match(
    at(workflow('flow', '  step issue: linear issue client-acme, version 1, in team ACME', '    priority 1')).at(0)
      ?.message ?? '',
    /a priority is none, urgent, high, medium or low; found "1"/u,
  );
});

test('a team step or target the words cannot say is raw in its place, and comes back whole', () => {
  const doc = readJson('linear-teams.json') as unknown as Doc & { targets: JsonObject[] };
  // An outcome `then` has no arrow the words can write (`then →` is otherwise): the step is raw.
  const pick = doc.flow.steps.pick as JsonObject & { candidates: JsonObject[]; next: JsonObject };
  const thenOutcome = {
    ...doc,
    flow: {
      ...doc.flow,
      steps: {
        ...doc.flow.steps,
        pick: {
          ...pick,
          candidates: [{ ...pick.candidates[0], outcome: 'then' }, pick.candidates[1]],
          next: Object.fromEntries([
            ['then', 'issue-acme'],
            ['cli', 'issue-cli'],
            ['otherwise', 'tell'],
          ]),
        },
      },
    },
  } as unknown as JsonObject;
  const text = printRuleText(thenOutcome);
  assert.match(text, /\n {2}step pick: raw \{/u);
  assert.deepStrictEqual(parsed(text), thenOutcome);
  // A rule on a field outside `fields`, which the event service refuses, still comes back whole, as a raw target.
  const [, acme] = doc.targets as [JsonObject, JsonObject & { priority: { rules: JsonObject[] } }];
  const off = { ...acme, priority: { ...acme.priority, rules: [{ value: 1, when: { path: '/text', op: 'exists' } }] } };
  const offText = printRuleText({ ...doc, targets: [doc.targets[0], off, doc.targets[2]] } as unknown as JsonObject);
  assert.match(offText, /\n {2}step issue-acme: deliver client-acme, version 1\n/u);
  assert.deepStrictEqual(parsed(offText).targets, [doc.targets[0], off, doc.targets[2]]);
});

test('a straight line needs no arrows, and -> reads as →', () => {
  const text = workflow(
    'flow',
    '  step note: tell me "first"',
    '  step log: dry run client-log, version 1',
    '  step tell: tell me "last"',
  );
  const doc = parsed(text);
  assert.deepEqual(doc.flow.steps.note?.next, { otherwise: 'log' }, 'a step goes on to the next one written');
  assert.deepEqual(doc.flow.steps.log?.next, { otherwise: 'tell' });
  assert.deepEqual(doc.flow.steps.tell?.next, {}, 'the last step goes nowhere else');
  assert.equal(doc.flow.start, 'note', 'the first step written is where the flow starts');
  assert.deepEqual(doc.targets, [{ targetId: 'client-log', version: 1, kind: 'dry-run' }]);
  assert.equal(printRuleText(doc), text, 'the printer writes no arrow it can leave out');
  const arrows = (arrow: string) =>
    workflow(
      'flow',
      '  step find: find a session in lane triage, with claude-code',
      `    idle ${arrow} tell`,
      `    otherwise ${arrow} end`,
      '  step tell: tell me "found one"',
    );
  assert.deepEqual(parsed(arrows('->')), parsed(arrows('→')));
  assert.deepEqual(parsed(arrows('->')).flow.steps.find?.next, { idle: 'tell', otherwise: 'end' });
});

test('a step that writes arrows but no otherwise still goes on to the next step; then stop says it goes nowhere', () => {
  const doc = parsed(
    workflow(
      'flow',
      '  step check: if fields.text contains "urgent"',
      '    no → end',
      '  step tell: tell me "urgent"',
      '    then stop',
      '  step log: dry run client-log, version 1',
    ),
  );
  assert.deepEqual(doc.flow.steps.check?.next, { no: 'end', otherwise: 'tell' });
  assert.deepEqual(doc.flow.steps.tell?.next, {}, 'then stop: no otherwise');
  const printed = printRuleText({
    ...doc,
    flow: {
      ...doc.flow,
      start: 'check',
      steps: {
        check: { ...doc.flow.steps.check, next: { yes: 'tell', no: 'log' } },
        tell: { kind: 'notify', text: 'urgent', next: {} },
        log: { ...doc.flow.steps.log, next: {} },
      },
    },
  } as JsonObject);
  assert.match(
    printed,
    /\n {2}step check: if fields\.text contains "urgent"\n {4}yes → tell\n {4}no → log\n {4}otherwise stop\n/,
  );
  assert.match(printed, /\n {2}step tell: tell me "urgent"\n {4}then stop\n {2}step log: /);
  assert.deepEqual(parsed(printed).flow.steps.check?.next, { yes: 'tell', no: 'log' });
});

test('workflow and rule headers parse to one document; the printer writes workflow', () => {
  const text = read('owner-example.txt');
  assert.ok(text.startsWith('workflow client-asks, version 5\n'));
  const asRule = text.replace(/^workflow /u, 'rule ');
  assert.deepEqual(parsed(asRule), parsed(text));
  assert.equal(printRuleText(parsed(asRule)), text);
  const straight = parsed(
    [
      'rule invoices, version 1',
      'when a new message arrives in cue/gmail, in the inbox',
      'match subject exists',
      'then',
      '  dry run log, version 1',
    ].join('\n'),
  );
  assert.match(printRuleText(straight), /^workflow invoices, version 1\n/u);
  assert.equal(Object.hasOwn(straight, 'flow'), false, 'a workflow without a flow stays the straight line it is');
  assert.match(errors(`${text}rule client-asks, version 5\n`).at(0)?.message ?? '', /names it once/);
});

test('emits, events in … as …, raise and on raised … within parse to emit, flow.events, raise and flow.on', () => {
  const doc = parsed(
    workflow(
      'flow, at most 6 runs an hour, 3 at a time, 1 session an hour, 4 worktrees a day, 20 Linear writes an hour, 300 events an hour, each run up to 2 days, in shadow',
      '  events in acme as client-asks, run emits finished and failed',
      '  on raised acme.client-asks.issue.created and acme.client-asks.*.failed, within 3 hours',
      '  step found: raise project-found',
      '    fields text, author.name',
      '    label "Project found"',
      '  step tell: tell me "found"',
      '    emits notified',
    ),
  );
  assert.deepEqual(doc.flow.events, { namespace: 'acme', workflow: 'client-asks', run: ['finished', 'failed'] });
  assert.deepEqual(doc.flow.on, {
    raised: ['acme.client-asks.issue.created', 'acme.client-asks.*.failed'],
    withinMs: 3 * 3_600_000,
  });
  assert.deepEqual(doc.flow.limits, {
    runsPerHour: 6,
    concurrentRuns: 3,
    sessionsPerHour: 1,
    worktreesPerDay: 4,
    linearWritesPerHour: 20,
    eventsPerHour: 300,
    runMs: 2 * 86_400_000,
  });
  assert.equal(doc.flow.shadow, true);
  assert.deepEqual(doc.flow.steps.found, {
    kind: 'raise',
    name: 'project-found',
    fields: ['/text', '/author/name'],
    label: 'Project found',
    next: { otherwise: 'tell' },
  });
  assert.deepEqual(doc.flow.steps.tell?.emit, ['notified']);
  const defaults = parsed(workflow('flow', '  on raised acme.client-asks.issue.created', '  step tell: tell me "x"'));
  assert.deepEqual(
    defaults.flow.on,
    { raised: ['acme.client-asks.issue.created'], withinMs: 86_400_000 },
    'within 1 day',
  );
  assert.deepEqual(defaults.flow.limits, {
    runsPerHour: 10,
    concurrentRuns: 2,
    sessionsPerHour: 2,
    worktreesPerDay: 5,
    linearWritesPerHour: 30,
    eventsPerHour: 120,
    runMs: 259_200_000,
  });
  const canonical = checkFlow(doc.flow, {});
  assert.ok(canonical.ok, JSON.stringify(canonical));
  const again = printRuleText({ ...doc, flow: canonical.flow } as unknown as JsonObject);
  assert.match(
    again,
    /^flow, at most 6 runs an hour, 3 at a time, 1 session an hour, 4 worktrees a day, 20 Linear writes an hour, 300 events an hour, each run up to 2 days, in shadow$/m,
  );
  assert.match(again, /^ {2}events in acme as client-asks, run emits failed and finished$/m);
  assert.match(
    again,
    /^ {2}on raised acme\.client-asks\.\*\.failed and acme\.client-asks\.issue\.created, within 3 hours$/m,
  );
});

test('a give part `from step issue identifier` parses to { step: "issue", field: "identifier" }', () => {
  const doc = parsed(
    workflow(
      'flow',
      '  step find: find a session in lane triage, with claude-code',
      '  step give: session client-prompt, version 2, with claude-code, to find',
      '    give',
      '      fields text',
      '      from step issue identifier',
    ),
  );
  assert.deepEqual((doc.targets as JsonObject[])[0]?.context, [
    { fields: ['/text'] },
    { step: 'issue', field: 'identifier' },
  ]);
  assert.deepEqual(doc.flow.steps.give?.to, { session: ['find'] });
  assert.match(printRuleText(doc), /\n {6}from step issue identifier\n/);
});

test('find the session that took this conversation, with claude-code parses to in { thread: true } and prints back', () => {
  const text = workflow(
    'flow',
    '  step thread: find the session that took this conversation, with claude-code',
    '    idle → tell',
    '    otherwise → end',
    '  step tell: tell me "it has a session"',
  );
  const doc = parsed(text);
  assert.deepEqual(doc.flow.steps.thread, {
    kind: 'find-session',
    in: { thread: true },
    provider: 'claude',
    next: { idle: 'tell', otherwise: 'end' },
  });
  assert.equal(printRuleText(doc), text);
  const thread = parsed(read('thread.txt'));
  assert.deepEqual(thread.flow.steps.thread?.in, { thread: true });
  assert.equal(thread.flow.steps.thread?.next && (thread.flow.steps.thread.next as JsonObject).none, 'route');
  assert.deepEqual(thread.flow.steps.find?.in, { project: 'route' }, "then the project's find, on none");
  const idle = workflow('flow', '  step thread: find the idle session that took this conversation, with claude-code');
  assert.deepEqual(parsed(idle).flow.steps.thread?.only, 'idle');
  assert.equal(printRuleText(parsed(idle)), idle);
});

test('flow and then together are refused at the second', () => {
  const flowFirst = workflow('flow', '  step tell: tell me "x"', 'then', '  dry run log, version 1');
  const [atThen] = errors(flowFirst);
  assert.match(atThen?.message ?? '', /flow/);
  assert.equal(atThen?.line, 8);
  const thenFirst = workflow('then', '  dry run log, version 1', 'flow', '  step tell: tell me "x"');
  const [atFlow] = errors(thenFirst);
  assert.match(atFlow?.message ?? '', /flow/);
  assert.equal(atFlow?.line, 8);
});

test('an unknown step phrase names the closest one', () => {
  assert.match(
    errors(workflow('flow', '  step x: fnd a session in lane a, with claude-code')).at(0)?.message ?? '',
    /did you mean "find a session"/,
  );
  assert.match(errors(workflow('flow', '  step x: tel me "x"')).at(0)?.message ?? '', /did you mean "tell me"/);
  const [outcome] = errors(workflow('flow', '  step x: tell me "x"', '    snet → end'));
  assert.match(
    outcome?.message ?? '',
    /snet is not an outcome of a tell me step: it has sent, and otherwise; did you mean "sent"\?/,
  );
  assert.equal(outcome?.line, 8);
  const [step] = errors(workflow('flow', '  stp x: tell me "x"'));
  assert.match(step?.message ?? '', /did you mean "step"/);
  assert.match(errors(workflow('flow')).at(0)?.message ?? '', /a flow needs its steps/);
  const [twice] = errors(workflow('flow', '  step x: tell me "a"', '  step x: tell me "b"'));
  assert.match(twice?.message ?? '', /a flow has one step x; it is already on line 7/);
});

test('every kind of step has its phrase, and each prints back as it was written', () => {
  const text = [
    ...HEAD,
    'flow',
    '  events in acme as client-asks',
    '  step check: if any',
    '    fields.text contains "change"',
    '    steps.route.project is "acme-site"',
    '    no → end',
    '  step judge: ask jev, version 2, via typesafe',
    '    question "Is it urgent?"',
    '    looking at fields.text',
    '    yes at 0.7, if unsure drop',
    '    yes → route',
    '    otherwise → end',
    '  step route: choose a project among acme-site, by jev version 2',
    '    looking at text',
    '    project acme-site, id acme, in /example/home/work/acme and /example/home/work/acme-api, worktrees in /example/home/work/acme-wt',
    '    asking',
    '      question "Is this message about this project?"',
    '    emits matched',
    '  step tree: make a worktree of route\'s project, branch "ac/{{run}}", from main, removed if clean',
    '  step start: start a session in tree, with codex, mode plan',
    '  step both: split into give and pause',
    '  step give: deliver client-prompt, version 2, to start',
    '    report done',
    '    then stop',
    '  step pause: wait for 10 minutes, up to 1 hour',
    '',
    'keep text',
    'at most 60 an hour',
    '',
    'raw /targets = []',
    '',
  ].join('\n');
  const doc = parsed(text);
  assert.deepEqual(doc.flow.steps.tree, {
    kind: 'worktree',
    project: 'route',
    branch: 'ac/{{run}}',
    base: { branch: 'main' },
    cleanup: 'remove-if-clean',
    next: { otherwise: 'start' },
  });
  assert.deepEqual(doc.flow.steps.start, {
    kind: 'start-session',
    in: { worktree: 'tree' },
    provider: 'codex',
    mode: 'plan',
    next: { otherwise: 'both' },
  });
  assert.deepEqual(doc.flow.steps.both, { kind: 'split', branches: ['give', 'pause'] });
  assert.deepEqual(doc.flow.steps.give, {
    kind: 'deliver',
    target: { targetId: 'client-prompt', version: 2 },
    to: { session: ['start'] },
    report: ['done'],
    next: {},
  });
  assert.deepEqual(doc.flow.steps.pause, {
    kind: 'wait',
    for: { time: { afterMs: 600_000 } },
    timeoutMs: 3_600_000,
    next: {},
  });
  assert.deepEqual((doc.flow.steps.route?.candidates as JsonObject[] | undefined)?.[0], {
    projectId: 'acme',
    name: 'acme-site',
    folders: ['/example/home/work/acme', '/example/home/work/acme-api'],
    worktreeRoot: '/example/home/work/acme-wt',
  });
  assert.deepEqual(doc.flow.steps.route?.by, ['judge']);
  assert.deepEqual(doc.targets, [], 'a step that names its target by id leaves the targets to raw /targets');
  assert.equal(printRuleText(doc), text);
});

test('a target the words cannot say on its step names every target by id, and raw /targets gives them', () => {
  const owner = readJson('owner-example.json') as unknown as Doc & { targets: JsonObject[] };
  const odd = { ...owner, targets: [...owner.targets, { targetId: 'unused', version: 1, kind: 'dry-run' }] };
  const text = printRuleText(odd as unknown as JsonObject);
  assert.match(text, /\n {2}step issue: deliver client-issues, version 1\n/);
  assert.match(
    text,
    /\n {2}step give: deliver client-prompt, version 2, to find, another or start\n {4}report done and needs-the-person\n/,
  );
  assert.match(text, /\nraw \/targets = \[/);
  assert.deepStrictEqual(parseRuleText(text).ok && parseRuleText(text), { ok: true, doc: odd });
  const mixed = read('owner-example.txt').replace(
    /step issue: linear issue client-issues, version 1, in team ACME, assigned to me\n( {4}.*\n)+?( {4}emits created)/u,
    'step issue: deliver client-issues, version 1\n$2',
  );
  assert.match(mixed, /step issue: deliver client-issues, version 1\n {4}emits created\n/);
  assert.match(errors(mixed).at(0)?.message ?? '', /names its target by id, while other steps write theirs in full/);
});

test('a Linear issue and the change on it say their connection in words, on their steps (WS26)', () => {
  const connection = { id: 'lnc_acmeACMEacmeACME', organization: '8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21' };
  const words = `connection ${connection.id}, in Linear workspace ${connection.organization}`;
  const team = { id: '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11', key: 'ACME' };
  const owner = readJson('owner-example.json') as unknown as Doc & { targets: JsonObject[] };
  const targets = owner.targets.map((target) => (target.kind === 'linear' ? { ...target, connection } : target));
  const issue = { ...owner, targets } as unknown as JsonObject;
  const text = printRuleText(issue);
  assert.match(
    text,
    new RegExp(
      `\\n {2}step issue: linear issue client-issues, version 1, in team ACME, assigned to me\\n {4}${words}\\n`,
      'u',
    ),
  );
  assert.deepEqual(ruleTextRawSites(text), []);
  assert.deepStrictEqual(parsed(text), issue);
  assert.equal(printRuleText(parsed(text) as unknown as JsonObject), text);
  // A change names the connection of the issue it changes, as its line under the step.
  const lines = [
    ...HEAD,
    'flow',
    '  step issue: linear issue client-issues, version 1, in team ACME',
    `    ${words}`,
    `    team id ${team.id}`,
    '    title "{{text}}"',
    '  step note: linear change client-done, version 1, in team ACME, on issue',
    `    ${words}`,
    `    team id ${team.id}`,
    '    comment "Done"',
  ].join('\n');
  const doc = parsed(lines) as Doc & { targets: JsonObject[] };
  assert.deepStrictEqual(
    doc.targets.map((target) => target.connection),
    [connection, connection],
  );
  const again = printRuleText(doc as unknown as JsonObject);
  assert.deepEqual(ruleTextRawSites(again), []);
  assert.match(
    again,
    new RegExp(`\\n {2}step note: linear change client-done, version 1, in team ACME, on issue\\n {4}${words}\\n`, 'u'),
  );
  assert.deepStrictEqual(parsed(again), doc);
});

test('a step the words cannot say is raw JSON in its place, and a flow they cannot say at all is raw /flow', () => {
  const owner = readJson('owner-example.json') as unknown as Doc;
  const steps = { ...owner.flow.steps, tell: { ...owner.flow.steps.tell, colour: 'red' } };
  const text = printRuleText({ ...owner, flow: { ...owner.flow, steps } } as unknown as JsonObject);
  assert.match(text, /\n {2}step tell: raw \{"colour":"red","kind":"notify","next":\{\},"text":"A message for/);
  assert.deepStrictEqual(parsed(text).flow.steps.tell, steps.tell);
  const unsayable = { ...owner, flow: { ...owner.flow, start: 'nowhere' } };
  const raw = printRuleText(unsayable as unknown as JsonObject);
  assert.match(raw, /\nthen\n {2}linear issue client-issues, version 1/);
  assert.match(raw, /\nraw \/flow = \{/);
  assert.deepStrictEqual(parsed(raw), unsayable);
});
