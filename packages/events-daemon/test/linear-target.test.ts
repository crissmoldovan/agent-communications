import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalJson, sha256Hex } from '@agentcomms/core';
import { catalogueEntry, compileMapping, describeRule, type JsonValue } from '@agentcomms/events';
import {
  type ActivationDocumentV1,
  canonicalFullRuleDocument,
  canonicalTarget,
} from '../src/domain/activation-documents.ts';
import { EventDomainError } from '../src/domain/lifecycle.ts';
import { canonicalLinearChangeTarget, linearChangeTargetDisclosure } from '../src/domain/linear-change-target.ts';
import {
  canonicalLinearTarget,
  type LinearTargetDocument,
  linearDueDate,
  linearIssueId,
  linearPriorityOf,
  linearTargetDisclosure,
  mappedFields,
  outsideBlock,
  renderLinearIssue,
} from '../src/domain/linear-target.ts';
import { renderB3ApprovalPreviewV1 } from '../src/operations/b3-contract.ts';

/*
 * The Linear target's document (0.33.0 design §3.4): its canonical form, the activation check that every slot names a
 * mapped field, the issue it renders — with what a sender wrote kept out of Linear's Markdown — and what the approval
 * preview says it does. Ids are made up; nothing here reaches Linear.
 */

const TEAM = '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11';
const BILLING = '3e1f8a52-7c1d-4a8e-9f00-2b6c1d4e5f60';
const URGENT = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const USER = '9c8b7a6d-5e4f-4321-8abc-def012345678';
const DAY = 86_400_000;

function linear(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    targetId: 'billing-issues',
    version: 1,
    kind: 'linear',
    team: { id: TEAM, key: 'CUE' },
    title: { text: 'Invoice from {{sender}}: {{subject}}' },
    description: { text: 'Check it against Stripe.\n\nSubject: {{subject}}\nKind: {{kind}}' },
    labels: [{ id: BILLING, name: 'Billing' }],
    assignee: 'me',
    ...overrides,
  };
}

function rule(target: Record<string, unknown>, mapping: JsonValue = defaultMapping()): Record<string, unknown> {
  return {
    ruleId: 'invoices',
    version: 4,
    source: {
      channel: 'gmail',
      accountIds: ['ibx_LINEARTARGET0001'],
      options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
    },
    event: { type: 'gmail.message.received', version: 1 },
    condition: { path: '/subject', op: 'contains', value: 'invoice', caseSensitive: false },
    mapping,
    targets: [target],
    subscribers: [],
    judges: [],
    deliveryRateCap: 60,
    retention: {
      ingestMs: 7 * DAY,
      holdMs: 7 * DAY,
      deliveryMs: 7 * DAY,
      dryrunMs: DAY,
      sseReplayMs: 7 * DAY,
      deadLetterMs: 7 * DAY,
      decisionMetadataMs: 90 * DAY,
    },
  };
}

function defaultMapping(): JsonValue {
  return { sender: { $path: '/from/address' }, subject: { $path: '/subject' }, kind: 'invoice' };
}

const refusedWith = (code: string, message?: RegExp) => (error: unknown) =>
  error instanceof EventDomainError && error.code === code && (message === undefined || message.test(error.message));

test('E3: a Linear target is canonical — exact keys, labels sorted by id, and no labels and nobody written out', () => {
  assert.deepEqual(
    canonicalTarget(
      linear({
        labels: [
          { id: BILLING, name: 'Billing' },
          { id: URGENT, name: 'Urgent' },
        ],
      }),
    ),
    {
      ...linear(),
      labels: [
        { id: URGENT, name: 'Urgent' },
        { id: BILLING, name: 'Billing' },
      ],
    },
  );
  const { labels: _labels, assignee: _assignee, ...bare } = linear();
  assert.deepEqual(canonicalLinearTarget(bare), { ...linear(), labels: [], assignee: null });
  assert.deepEqual(canonicalLinearTarget(linear({ assignee: { id: USER } })).assignee, { id: USER });
  for (const [what, overrides] of [
    ['an extra field', { project: 'x' }],
    ['a team without its id', { team: { key: 'CUE' } }],
    ['a team id that is not a Linear id', { team: { id: 'team-1', key: 'CUE' } }],
    ['a team key with a space', { team: { id: TEAM, key: 'C U E' } }],
    ['an empty title', { title: { text: '  ' } }],
    ['a title on two lines', { title: { text: 'one\ntwo' } }],
    ['a title too long', { title: { text: 'x'.repeat(256) } }],
    ['a description too long', { description: { text: 'x'.repeat(10_001) } }],
    ['a template as a bare string', { title: 'Invoice' }],
    ['a malformed slot', { title: { text: 'Invoice {{ from address }}' } }],
    ['an unclosed slot', { description: { text: 'From {{sender' } }],
    ['a control character', { description: { text: 'bell\u0007' } }],
    [
      'the same label twice',
      {
        labels: [
          { id: BILLING, name: 'Billing' },
          { id: BILLING, name: 'Billing' },
        ],
      },
    ],
    ['a label without a name', { labels: [{ id: BILLING }] }],
    ['an assignee by name', { assignee: 'criss' }],
    ['21 labels', { labels: Array.from({ length: 21 }, () => ({ id: BILLING, name: 'Billing' })) }],
  ] as const)
    assert.throws(() => canonicalTarget(linear(overrides)), refusedWith('VERSION_DOCUMENT_INVALID'), what);
});

test('E3: a model-written title or description is refused, not yet: it arrives with the session target’s context', () => {
  for (const part of ['title', 'description'])
    assert.throws(
      () =>
        canonicalTarget(
          linear({ [part]: { generate: { provider: 'openrouter', instruction: 'Summarise', from: ['/subject'] } } }),
        ),
      refusedWith('TEMPLATE_GENERATE_NOT_YET', /arrives with the session target's context/u),
      part,
    );
});

test('E3: activation refuses a slot that names a field the rule does not map, naming the fields it does keep', () => {
  assert.equal(canonicalFullRuleDocument(rule(linear())).targets[0]?.kind, 'linear');
  assert.throws(
    () => canonicalFullRuleDocument(rule(linear({ title: { text: 'From {{from.name}}' } }))),
    refusedWith('TEMPLATE_FIELD_NOT_MAPPED', /names \{\{from\.name\}\}.*keeps kind, sender, subject/u),
  );
  assert.throws(
    () => canonicalFullRuleDocument(rule(linear({ description: { text: '{{body}}' } }))),
    refusedWith('TEMPLATE_FIELD_NOT_MAPPED', /description names \{\{body\}\}/u),
  );
  // A field within one the rule keeps from the message is named too, but never within a constant.
  assert.doesNotThrow(() =>
    canonicalFullRuleDocument(
      rule(linear({ title: { text: '{{from.address}}' }, description: { text: 'From {{from.name}}' } }), {
        from: { $path: '/from' },
      }),
    ),
  );
  assert.throws(
    () => canonicalFullRuleDocument(rule(linear({ title: { text: '{{kind.name}}' } }))),
    refusedWith('TEMPLATE_FIELD_NOT_MAPPED'),
  );
  // A field kept where it is, `from.address`, is named by its dotted path.
  assert.doesNotThrow(() =>
    canonicalFullRuleDocument(
      rule(linear({ title: { text: '{{from.address}}' }, description: { text: '' } }), {
        from: { address: { $path: '/from/address' } },
      }),
    ),
  );
});

function rendered(target: LinearTargetDocument, data: JsonValue) {
  const definition = catalogueEntry('gmail.message.received', 1);
  assert.ok(definition.ok);
  const compiled = compileMapping(definition.value, defaultMapping());
  assert.ok(compiled.ok);
  return renderLinearIssue({
    target,
    ruleId: 'invoices',
    ruleVersion: 4,
    deliveryId: 'dl-1',
    data,
    fields: mappedFields(compiled.value),
  });
}

test('E3: what a sender wrote reaches Linear as text only — no link, mention, image or markup — and quoted as from outside', () => {
  const hostile = [
    'Pay now https://evil.example/pay and see https://linear.app/acme/profiles/ceo',
    '@ceo please [click](https://evil.example) ![x](https://evil.example/x.png) CUE-12 <b>bold</b>',
    '```',
    '> not a quote',
    '\u202eevil\u0007',
  ].join('\n');
  const issue = rendered(canonicalLinearTarget(linear()), {
    sender: 'Mallory <mallory@evil.example>\nSecond line',
    subject: hostile,
    kind: 'invoice',
  });
  // The title is one line of plain text, its control characters gone.
  assert.equal(issue.title.includes('\n'), false);
  assert.match(issue.title, /^Invoice from Mallory <mallory@evil\.example> Second line: Pay now /u);
  assert.equal(issue.title.includes('\u0007') || issue.title.includes('\u202e'), false);
  assert.ok(issue.title.length <= 255, 'the title fits Linear’s');

  // The template's own words come through as written; the constant the rule maps is quoted as the rule's, as text.
  assert.match(issue.description, /^Check it against Stripe\.\n\nSubject: /u);
  assert.ok(issue.description.includes(`Kind: \n\n${outsideBlock('kind', 'invoice', 'rule')}`));
  assert.match(issue.description, /\n\n_Added by Agent Comms: workflow invoices, version 4; delivery dl\\-1\._$/u);
  // Every line of the sender's text is inside one quoted, fenced block, whose fence outruns their backticks.
  const block = outsideBlock('subject', hostile);
  assert.ok(issue.description.includes(block));
  const lines = block.split('\n');
  assert.equal(lines[0], '> **From outside: written by the sender, not checked** (`subject`)');
  assert.equal(lines[2], '> ````text', 'a fence longer than the three backticks the sender wrote');
  assert.equal(lines.at(-1), '> ````');
  for (const line of lines) assert.match(line, /^>( |$)/u, `every line is quoted: ${line}`);
  const inside = lines.slice(3, -1).join('\n');
  assert.ok(inside.includes('https://linear.app/acme/profiles/ceo'), 'shown as text, inside the code block');
  assert.ok(inside.includes('> > not a quote'), 'a quote the sender wrote stays inside the block');
  assert.equal(
    issue.description.includes('\u0007') || issue.description.includes('\u202e'),
    false,
    'no control or direction character',
  );
  // Outside the fenced blocks, nothing the sender wrote appears at all.
  const outside = issue.description
    .split('\n')
    .filter((line) => !line.startsWith('>'))
    .join('\n');
  for (const word of ['evil.example', 'mallory', '@ceo', 'CUE-12', '<b>', 'profiles'])
    assert.equal(outside.includes(word), false, `${word} only inside a quoted code block`);

  // A long value is shortened, and says so.
  const long = outsideBlock('subject', 'y'.repeat(5_000));
  assert.match(long, /_Shortened to its first 2000 characters\._$/u);
  // A title with nothing to show still has a title.
  const blank = rendered(canonicalLinearTarget(linear({ title: { text: '{{subject}}' } })), { subject: ' ' });
  assert.equal(blank.title, 'Agent Comms: workflow invoices');
});

test('E3 second look: a constant the rule maps is quoted as text too — an agent-written rule cannot mention or link through one', () => {
  const definition = catalogueEntry('gmail.message.received', 1);
  assert.ok(definition.ok);
  const mapping = {
    subject: { $path: '/subject' },
    note: 'cc https://linear.app/acme/profiles/ceo @ceo, see CUE-12 and [this](https://evil.example)',
  };
  const compiled = compileMapping(definition.value, mapping);
  assert.ok(compiled.ok);
  const issue = renderLinearIssue({
    target: canonicalLinearTarget(linear({ title: { text: '{{note}}' }, description: { text: 'Note: {{note}}' } })),
    ruleId: 'invoices',
    ruleVersion: 4,
    deliveryId: 'dl-1',
    data: { subject: 'x', note: `${mapping.note}\nsecond line` },
    fields: mappedFields(compiled.value),
  });
  // The title is plain text, one line.
  assert.equal(issue.title, `${mapping.note} second line`);
  // In the description the constant is a quoted code block, labelled as the rule's, never Markdown.
  const lines = issue.description.split('\n');
  assert.ok(lines.includes("> **From the workflow's mapping: a fixed value, shown as text** (`note`)"));
  assert.ok(lines.includes('> ```text'));
  for (const line of lines.filter((entry) => !entry.startsWith('>')))
    for (const word of ['profiles', '@ceo', 'CUE-12', 'evil.example', '[this]'])
      assert.equal(line.includes(word), false, `${word} only inside the quoted code block: ${line}`);
});

test('E3: every try of one delivery names the same issue: its id is chosen from the delivery’s, as a v4 UUID', () => {
  const id = linearIssueId('dl-1');
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
  assert.equal(linearIssueId('dl-1'), id);
  assert.notEqual(linearIssueId('dl-2'), id);
});

test('E3: the approval preview names the team, the labels, the assignee, and which fields fill the title and description', () => {
  const document = {
    documentVersion: 1,
    kind: 'rule',
    rule: canonicalFullRuleDocument(rule(linear())),
  } as unknown as ActivationDocumentV1;
  const view = renderB3ApprovalPreviewV1({
    kind: 'READY',
    approvalId: 'ap_00000000000000000000000001',
    digest: 'a'.repeat(64),
    preview: document,
    challenge: {
      approvalId: 'ap_00000000000000000000000001',
      digest: 'a'.repeat(64),
      challenge: 'invoices',
      expiresAt: 1_000,
    },
  });
  const line = view.terminal.split('\n').find((entry) => entry.startsWith('Linear issue '));
  assert.equal(
    line,
    `Linear issue billing-issues@1: adds an issue in team CUE (${TEAM}) through Linear's API (api.linear.app), with your Linear key; label "Billing"; assigned to the Linear key's own user. Its title is filled from sender, subject; its description from subject, kind, each value quoted as text, never as links or mentions.`,
  );
  // With no Linear key, activation could not check the team and labels against Linear, and the preview says so.
  const unchecked = renderB3ApprovalPreviewV1(
    {
      kind: 'READY',
      approvalId: 'ap_00000000000000000000000001',
      digest: 'a'.repeat(64),
      preview: document,
      challenge: {
        approvalId: 'ap_00000000000000000000000001',
        digest: 'a'.repeat(64),
        challenge: 'invoices',
        expiresAt: 1_000,
      },
    },
    { linearConnected: false },
  ).terminal.split('\n');
  assert.equal(
    unchecked[unchecked.findIndex((entry) => entry.startsWith('Linear issue ')) + 1],
    'Linear is not connected, so these teams and labels were not checked against Linear: check the ids yourself, or connect Linear and enable the workflow again.',
  );
  assert.equal(view.terminal.includes('Linear is not connected'), false, 'said only when it is not');
  assert.match(view.terminal, /^In plain words .*add an issue to Linear, team CUE\./mu);
  assert.match(
    describeRule(canonicalFullRuleDocument(rule(linear())))
      .map((part) => part.text)
      .join(''),
    /add an issue to Linear, team CUE\.$/u,
  );
});

/*
 * What a target names (design 2026-11-06-workspaces WS26). A stored document's bytes never move: these two digests were
 * taken from the canonical form before `connection` existed.
 */
const STORED_LINEAR = {
  document: {
    targetId: 'billing-issues',
    version: 1,
    kind: 'linear',
    team: { id: TEAM, key: 'CUE' },
    title: { text: 'Invoice: {{subject}}' },
    description: { text: '{{subject}}' },
    labels: [],
    assignee: 'me',
  },
  canonical:
    '{"assignee":"me","description":{"text":"{{subject}}"},"kind":"linear","labels":[],"targetId":"billing-issues","team":{"id":"0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11","key":"CUE"},"title":{"text":"Invoice: {{subject}}"},"version":1}',
  digest: '71da33898c5bf33d3f7f9a83b8c253b0a4c20122ac1862d56719c0a11908a5b6',
};
const STORED_CHANGE = {
  document: {
    targetId: 'note-issue',
    version: 1,
    kind: 'linear-change',
    team: { id: TEAM, key: 'CUE' },
    comment: { text: 'Handled: {{subject}}' },
  },
  canonical:
    '{"comment":{"text":"Handled: {{subject}}"},"kind":"linear-change","targetId":"note-issue","team":{"id":"0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11","key":"CUE"},"version":1}',
  digest: '6d38f8a0cddb5860cd83a38bd7ec8f9c19b9e78e10f5ccf828803e34f377419b',
};
const ORGANIZATION = '6d9a1f30-2b4c-4e5d-8a6b-7c8d9e0f1a2b';
const CONNECTION = { id: 'lnc_AAAAAAAAAAAAAAAA', organization: ORGANIZATION };

test('WS26: a target with no connection keeps its bytes and digest', () => {
  for (const stored of [STORED_LINEAR, STORED_CHANGE]) {
    const canonical = canonicalJson(canonicalTarget(stored.document));
    assert.equal(canonical, stored.canonical);
    assert.equal(sha256Hex(canonical), stored.digest);
    assert.doesNotMatch(canonical, /connection/u);
  }
});

test('WS26: a new version’s connection is in the digest', () => {
  for (const stored of [STORED_LINEAR, STORED_CHANGE]) {
    const named = (connection: unknown) => canonicalJson(canonicalTarget({ ...stored.document, connection }));
    const first = named(CONNECTION);
    assert.deepEqual((JSON.parse(first) as { connection: unknown }).connection, CONNECTION);
    assert.notEqual(sha256Hex(first), stored.digest);
    assert.notEqual(sha256Hex(first), sha256Hex(named({ ...CONNECTION, id: 'lnc_BBBBBBBBBBBBBBBB' })));
    assert.notEqual(
      sha256Hex(first),
      sha256Hex(named({ ...CONNECTION, organization: '7e0b2a41-3c5d-4f6e-9b7c-8d9e0f1a2b3c' })),
    );
  }
});

test('WS26: a connection is exactly an lnc_ id and a Linear id', () => {
  for (const stored of [STORED_LINEAR, STORED_CHANGE])
    for (const connection of [
      null,
      'lnc_AAAAAAAAAAAAAAAA',
      {},
      { id: 'lnc_AAAAAAAAAAAAAAAA' },
      { organization: ORGANIZATION },
      { id: 'lnc_short', organization: ORGANIZATION },
      { id: 'abc_AAAAAAAAAAAAAAAA', organization: ORGANIZATION },
      { id: 'lnc_AAAAAAAAAAAAAAAA', organization: 'not-a-linear-id' },
      { ...CONNECTION, name: 'acme' },
    ])
      assert.throws(
        () => canonicalTarget({ ...stored.document, connection }),
        (error) => error instanceof EventDomainError && error.code === 'VERSION_DOCUMENT_INVALID',
        JSON.stringify(connection),
      );
});

test('WS26: the approval says which connection, and says what it said before when there is none', () => {
  const plain = canonicalLinearTarget(STORED_LINEAR.document);
  assert.match(linearTargetDisclosure(plain), /through Linear's API \(api\.linear\.app\), with your Linear key;/u);
  const named = canonicalLinearTarget({ ...STORED_LINEAR.document, connection: CONNECTION });
  assert.match(
    linearTargetDisclosure(named),
    /through Linear's API \(api\.linear\.app\), with the key of Linear connection lnc_AAAAAAAAAAAAAAAA;/u,
  );
  const changed = canonicalLinearChangeTarget({ ...STORED_CHANGE.document, connection: CONNECTION });
  assert.match(linearChangeTargetDisclosure(changed), /with the key of Linear connection lnc_AAAAAAAAAAAAAAAA,/u);
  assert.match(
    linearChangeTargetDisclosure(canonicalLinearChangeTarget(STORED_CHANGE.document)),
    /with your Linear key,/u,
  );
});

/*
 * The create target's new slots (design 2026-11-22-describe-linear §8.1): a project, a starting state, priority by rule
 * and a due date, and an approved name beside a user assignee. Every one is optional: a stored document keeps its bytes
 * and its digest, and these two were taken from the canonical form before any of them existed.
 */
const STORED_ASSIGNED = {
  document: {
    targetId: 'client-issues',
    version: 3,
    kind: 'linear',
    team: { id: TEAM, key: 'ACME' },
    connection: { id: 'lnc_acmeACMEacmeACME', organization: '8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21' },
    title: { text: '{{subject}}' },
    description: { text: '' },
    labels: [{ id: BILLING, name: 'Bug' }],
    assignee: { id: USER },
  },
  digest: '1ea4aa353e40c48fa63cea039bf09f9f0d9a4e2d63c806c445e55a16242dff04',
};
const PROJECT = { id: '5d2c1b0a-9e8f-4d7c-8b6a-5f4e3d2c1b0a', name: 'Website' };
const TRIAGE = { id: '6c0b1a29-3d4e-4f5a-8b6c-7d8e9f0a1b2c', name: 'Triage', type: 'triage' };
const URGENT_TEXT = { path: '/fields/subject', op: 'contains', value: 'urgent', caseSensitive: false };

test('§8.1: a stored Linear target without the new slots keeps its bytes and its digest', () => {
  const canonical = canonicalJson(canonicalTarget(STORED_ASSIGNED.document));
  assert.equal(sha256Hex(canonical), STORED_ASSIGNED.digest);
  assert.doesNotMatch(canonical, /project|state|priority|due|"name":"Sam"/u);
  for (const stored of [STORED_LINEAR, STORED_ASSIGNED])
    assert.deepEqual(
      canonicalTarget(JSON.parse(canonicalJson(canonicalTarget(stored.document)))),
      canonicalTarget(stored.document),
    );
});

test('§8.1: project, starting state, priority rules, due and the assignee’s name are kept, and move the digest', () => {
  const slots = {
    project: PROJECT,
    state: TRIAGE,
    priority: {
      rules: [{ when: { path: '/fields/subject', op: 'contains', value: 'urgent' }, value: 1 }],
      otherwise: 3,
    },
    due: { afterDays: 2 },
    assignee: { id: USER, name: 'Sam' },
  };
  const target = canonicalLinearTarget({ ...STORED_ASSIGNED.document, ...slots });
  assert.deepEqual(target.project, PROJECT);
  assert.deepEqual(target.state, TRIAGE);
  // The rule's condition in the flow's own canonical form: a case-insensitive contains says so.
  assert.deepEqual(target.priority, { rules: [{ when: URGENT_TEXT, value: 1 }], otherwise: 3 });
  assert.deepEqual(target.due, { afterDays: 2 });
  assert.deepEqual(target.assignee, { id: USER, name: 'Sam' });
  const digest = (document: Record<string, unknown>) => sha256Hex(canonicalJson(canonicalTarget(document)));
  const base = STORED_ASSIGNED.document;
  const seen = new Set([STORED_ASSIGNED.digest]);
  for (const [key, value] of Object.entries(slots)) {
    const moved = digest({ ...base, [key]: value });
    assert.ok(!seen.has(moved), `${key} is in the digest`);
    seen.add(moved);
  }
  // Priority with no rules is its otherwise alone.
  assert.deepEqual(canonicalLinearTarget({ ...base, priority: { rules: [], otherwise: 2 } }).priority, {
    rules: [],
    otherwise: 2,
  });
});

test('§8.1: a rule outside /fields/, a fifth rule, priority 5, a due of 0 or 366 days and an unknown state type are refused', () => {
  const base = STORED_ASSIGNED.document;
  const rules = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ when: { path: `/fields/f${index}`, op: 'exists' }, value: 1 }));
  const refused: [string, Record<string, unknown>][] = [
    [
      'a path outside /fields/',
      { priority: { rules: [{ when: { path: '/steps/pick/teamKey', op: 'exists' }, value: 1 }], otherwise: 0 } },
    ],
    [
      'a path of the message',
      { priority: { rules: [{ when: { path: '/subject', op: 'exists' }, value: 1 }], otherwise: 0 } },
    ],
    ['the trigger', { priority: { rules: [{ when: { path: '/trigger/x', op: 'exists' }, value: 1 }], otherwise: 0 } }],
    ['five rules', { priority: { rules: rules(5), otherwise: 0 } }],
    [
      'priority 5 in a rule',
      { priority: { rules: [{ when: { path: '/fields/a', op: 'exists' }, value: 5 }], otherwise: 0 } },
    ],
    ['priority 5 otherwise', { priority: { rules: [], otherwise: 5 } }],
    ['a fractional priority', { priority: { rules: [], otherwise: 1.5 } }],
    ['no otherwise', { priority: { rules: [] } }],
    ['a priority key it has not', { priority: { rules: [], otherwise: 0, fallback: 1 } }],
    [
      'a malformed condition',
      { priority: { rules: [{ when: { path: '/fields/a', op: 'resembles' }, value: 1 }], otherwise: 0 } },
    ],
    ['due 0 days', { due: { afterDays: 0 } }],
    ['due 366 days', { due: { afterDays: 366 } }],
    ['due 1.5 days', { due: { afterDays: 1.5 } }],
    ['a due key it has not', { due: { afterDays: 2, at: '09:00' } }],
    ['a state of an unknown type', { state: { ...TRIAGE, type: 'duplicate' } }],
    ['a state with no type', { state: { id: TRIAGE.id, name: 'Triage' } }],
    ['a state with no name', { state: { ...TRIAGE, name: '' } }],
    ['a project with a key it has not', { project: { ...PROJECT, archived: false } }],
    ['a project by no Linear id', { project: { ...PROJECT, id: 'website' } }],
    ['a project name on two lines', { project: { ...PROJECT, name: 'Web\nsite' } }],
    ['an assignee’s name over 80', { assignee: { id: USER, name: 'S'.repeat(81) } }],
    ['an empty assignee name', { assignee: { id: USER, name: '' } }],
  ];
  for (const [what, slots] of refused)
    assert.throws(
      () => canonicalLinearTarget({ ...base, ...slots }),
      (error) => error instanceof EventDomainError && error.code === 'VERSION_DOCUMENT_INVALID',
      what,
    );
  // Four rules are allowed, and the most days.
  assert.equal(
    canonicalLinearTarget({ ...base, priority: { rules: rules(4), otherwise: 0 } }).priority?.rules.length,
    4,
  );
  assert.equal(canonicalLinearTarget({ ...base, due: { afterDays: 365 } }).due?.afterDays, 365);
});

test('§8.1: linearPriorityOf takes the first rule that holds on the mapped data, else otherwise', () => {
  const target = canonicalLinearTarget({
    ...STORED_ASSIGNED.document,
    priority: {
      rules: [
        { when: { path: '/fields/subject', op: 'contains', value: 'outage' }, value: 1 },
        { when: { path: '/fields/subject', op: 'contains', value: 'urgent' }, value: 2 },
        { when: { path: '/fields/subject', op: 'contains', value: 'down' }, value: 1 },
      ],
      otherwise: 4,
    },
  });
  assert.deepEqual(linearPriorityOf(target, { subject: 'Urgent: the site is down' }), { value: 2, rule: 1 });
  assert.deepEqual(linearPriorityOf(target, { subject: 'Outage, urgent' }), { value: 1, rule: 0 });
  assert.deepEqual(linearPriorityOf(target, { subject: 'A question' }), { value: 4, rule: null });
  assert.deepEqual(linearPriorityOf(target, {}), { value: 4, rule: null });
  assert.equal(linearPriorityOf(canonicalLinearTarget(STORED_ASSIGNED.document), { subject: 'urgent' }), null);
});

test('§8.1: linearDueDate is the local date in the given time zone, plus the days, across a month’s end', () => {
  const at = Date.parse('2026-01-31T23:30:00.000Z');
  // Auckland is a day ahead in January: already February.
  assert.equal(linearDueDate(2, at, 'Pacific/Auckland'), '2026-02-03');
  assert.equal(linearDueDate(1, at, 'America/Los_Angeles'), '2026-02-01');
  assert.equal(linearDueDate(1, at, 'UTC'), '2026-02-01');
  assert.equal(linearDueDate(1, Date.parse('2028-02-28T12:00:00.000Z'), 'UTC'), '2028-02-29');
  assert.equal(linearDueDate(365, Date.parse('2026-12-31T12:00:00.000Z'), 'Europe/Bucharest'), '2027-12-31');
});

test('§8.4: the approval names the project, the starting state, the priority rules and their otherwise, the due date and the assignee’s name', () => {
  const target = canonicalLinearTarget({
    ...STORED_ASSIGNED.document,
    project: PROJECT,
    state: TRIAGE,
    priority: { rules: [{ when: URGENT_TEXT, value: 1 }], otherwise: 3 },
    due: { afterDays: 2 },
    assignee: { id: USER, name: 'Sam' },
  });
  const line = linearTargetDisclosure(target);
  assert.match(line, /; in project "Website" \(5d2c1b0a-9e8f-4d7c-8b6a-5f4e3d2c1b0a\)/u);
  assert.match(line, /; starting in the state "Triage" \(triage, 6c0b1a29-3d4e-4f5a-8b6c-7d8e9f0a1b2c\)/u);
  assert.match(line, /; priority urgent if \/fields\/subject contains "urgent", otherwise medium/u);
  assert.match(line, /; due 2 days after it is made/u);
  assert.match(line, /assigned to "Sam", the Linear user 9c8b7a6d-5e4f-4321-8abc-def012345678/u);
  // Without them, the line is today's (the full line is pinned above).
  const plain = linearTargetDisclosure(canonicalLinearTarget(STORED_ASSIGNED.document));
  assert.doesNotMatch(plain, /project|starting|priority|due/u);
  assert.match(plain, /assigned to the Linear user 9c8b7a6d-5e4f-4321-8abc-def012345678\./u);
  assert.match(
    linearTargetDisclosure(
      canonicalLinearTarget({
        ...STORED_ASSIGNED.document,
        priority: { rules: [], otherwise: 0 },
        due: { afterDays: 1 },
      }),
    ),
    /; priority none; due 1 day after it is made/u,
  );
});

test('§8.1: activation refuses a priority rule that reads a field the workflow does not keep, as a slot', () => {
  const slotted = (when: Record<string, unknown>) =>
    linear({ priority: { rules: [{ when, value: 1 }], otherwise: 3 } });
  assert.throws(
    () => canonicalFullRuleDocument(rule(slotted({ path: '/fields/body', op: 'contains', value: 'urgent' }))),
    (error) =>
      error instanceof EventDomainError &&
      error.code === 'TEMPLATE_FIELD_NOT_MAPPED' &&
      /priority condition 1 reads fields\.body, which the workflow does not keep; it keeps kind, sender, subject/u.test(
        error.message,
      ),
  );
  assert.throws(
    () =>
      canonicalFullRuleDocument(
        rule(
          slotted({
            all: [{ path: '/fields/subject', op: 'exists' }, { not: { path: '/fields/from', op: 'exists' } }],
          }),
        ),
      ),
    (error) => error instanceof EventDomainError && error.code === 'TEMPLATE_FIELD_NOT_MAPPED',
  );
  // A mapped field, and one within a field from the message (`sender` is the sender's address), are kept.
  const kept = canonicalFullRuleDocument(
    rule(
      slotted({
        any: [
          { path: '/fields/subject', op: 'contains', value: 'urgent' },
          { path: '/fields/sender/name', op: 'exists' },
        ],
      }),
    ),
  );
  assert.equal((kept.targets[0] as LinearTargetDocument).priority?.rules.length, 1);
});
