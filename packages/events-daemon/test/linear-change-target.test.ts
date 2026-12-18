import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalJson, sha256Hex } from '@agentcomms/core';
import { FLOW_LIMIT_DEFAULTS } from '@agentcomms/events';
import {
  type ActivationDocumentV1,
  canonicalFullRuleDocument,
  canonicalTarget,
} from '../src/domain/activation-documents.ts';
import { EventDomainError } from '../src/domain/lifecycle.ts';
import { canonicalLinearChangeTarget, linearChangeTargetDisclosure } from '../src/domain/linear-change-target.ts';
import { renderB3ApprovalPreviewV1 } from '../src/operations/b3-contract.ts';

/*
 * The Linear change target's new slots (design 2026-11-22-describe-linear §8.2): a fixed priority, and an approved name
 * beside a user assignee. Both optional: a stored change keeps its bytes and its digest, taken here from the canonical
 * form before either existed. Ids are made up; nothing here reaches Linear.
 */

const TEAM = '0b6a6f0e-8a8e-4c55-9d7c-6a1c0f8b8c11';
const USER = '9c8b7a6d-5e4f-4321-8abc-def012345678';
const STORED = {
  document: {
    targetId: 'client-done',
    version: 2,
    kind: 'linear-change',
    team: { id: TEAM, key: 'ACME' },
    state: { id: '8e2d3c4b-5f6a-4b7c-9d8e-0f1a2b3c4d5e', name: 'Done', type: 'completed' },
    assignee: { id: USER },
  },
  digest: '3c0a4986790b17115c8ced1de11a369250e9a2d27d4e3c7e0a73adb1dbb42891',
};

const invalid = (error: unknown) => error instanceof EventDomainError && error.code === 'VERSION_DOCUMENT_INVALID';

test('§8.2: a stored Linear change without a priority or an assignee’s name keeps its bytes and its digest', () => {
  const canonical = canonicalJson(canonicalTarget(STORED.document));
  assert.equal(sha256Hex(canonical), STORED.digest);
  assert.doesNotMatch(canonical, /priority|"name":"Sam"/u);
});

test('§8.2: a fixed priority is kept, and is a change on its own; it moves the digest', () => {
  for (const priority of [0, 1, 2, 3, 4] as const) {
    const change = canonicalLinearChangeTarget({ ...STORED.document, priority });
    assert.equal(change.priority, priority);
    assert.notEqual(sha256Hex(canonicalJson(canonicalTarget({ ...STORED.document, priority }))), STORED.digest);
  }
  const alone = canonicalLinearChangeTarget({
    targetId: 'bump',
    version: 1,
    kind: 'linear-change',
    team: { id: TEAM, key: 'ACME' },
    priority: 2,
  });
  assert.deepEqual(alone, {
    targetId: 'bump',
    version: 1,
    kind: 'linear-change',
    team: { id: TEAM, key: 'ACME' },
    priority: 2,
  });
  for (const priority of [5, -1, 1.5, '1', null])
    assert.throws(() => canonicalLinearChangeTarget({ ...STORED.document, priority }), invalid, String(priority));
});

test('§8.2: the assignee carries an approved name, for the approval only, of 1 to 80 characters', () => {
  const change = canonicalLinearChangeTarget({ ...STORED.document, assignee: { id: USER, name: 'Sam' } });
  assert.deepEqual(change.assignee, { id: USER, name: 'Sam' });
  for (const name of ['', 'S'.repeat(81), 'Sam\nJo', 7])
    assert.throws(
      () => canonicalLinearChangeTarget({ ...STORED.document, assignee: { id: USER, name } }),
      invalid,
      JSON.stringify(name),
    );
  assert.throws(() => canonicalLinearChangeTarget({ ...STORED.document, assignee: { id: USER, email: 'x' } }), invalid);
});

test('§8.4: the approval names the priority and the assignee’s name, and says what it said before without them', () => {
  const named = linearChangeTargetDisclosure(
    canonicalLinearChangeTarget({ ...STORED.document, priority: 1, assignee: { id: USER, name: 'Sam' } }),
  );
  assert.match(named, /; sets its priority to urgent/u);
  assert.match(named, /assigns it to "Sam", the Linear user 9c8b7a6d-5e4f-4321-8abc-def012345678/u);
  const plain = linearChangeTargetDisclosure(canonicalLinearChangeTarget(STORED.document));
  assert.equal(
    plain,
    `Linear change client-done@2: on the issue this run created in team ACME (${TEAM}), and no other, through Linear's API (api.linear.app), with your Linear key, it moves it to the state "Done" (completed); assigns it to the Linear user ${USER}.`,
  );
  assert.match(
    linearChangeTargetDisclosure(canonicalLinearChangeTarget({ ...STORED.document, priority: 0 })),
    /; sets its priority to none/u,
  );
});

/*
 * The approval says on which issue a change acts (design 2026-11-22-describe-linear §6.2, §8.4): the issue its own run
 * created, as before, or the one a Find the thread's issue step found for this conversation, by that step's id.
 */
const DAY = 86_400_000;
const CONNECTION = { id: 'lnc_acmeACMEacmeACME', organization: '8f14e45f-ceea-4f0e-9d2b-3b1c0d9a7e21' };

function changeLines(steps: Record<string, unknown>, start: string, targets: Record<string, unknown>[]): string[] {
  const rule = canonicalFullRuleDocument({
    ruleId: 'client-done',
    version: 1,
    source: {
      channel: 'gmail',
      accountIds: ['ibx_CHANGEAPPROVAL001'],
      options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
    },
    event: { type: 'gmail.message.received', version: 1 },
    condition: { path: '/subject', op: 'exists' },
    mapping: { subject: { $path: '/subject' } },
    targets,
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
    flow: { flowVersion: 1, start, steps, limits: FLOW_LIMIT_DEFAULTS },
  });
  const view = renderB3ApprovalPreviewV1({
    kind: 'READY',
    approvalId: 'ap_00000000000000000000000001',
    digest: 'a'.repeat(64),
    preview: { documentVersion: 1, kind: 'rule', rule } as unknown as ActivationDocumentV1,
    challenge: {
      approvalId: 'ap_00000000000000000000000001',
      digest: 'a'.repeat(64),
      challenge: 'client-done',
      expiresAt: 1_000,
    },
  });
  return view.terminal.split('\n').filter((line) => line.startsWith('Linear change '));
}

const CHANGE = {
  targetId: 'client-done',
  version: 1,
  kind: 'linear-change',
  team: { id: TEAM, key: 'ACME' },
  connection: CONNECTION,
  priority: 1,
};

test('§8.4: a change on a found issue says so, by the find step; a change on its run’s own issue says what it did', () => {
  const found = changeLines(
    {
      find: {
        kind: 'find-issue',
        in: { connection: CONNECTION, team: { id: TEAM, key: 'ACME' } },
        withinDays: 30,
        next: { found: 'close' },
      },
      close: { kind: 'deliver', target: { targetId: 'client-done', version: 1 }, to: { issue: 'find' }, next: {} },
    },
    'find',
    [CHANGE],
  );
  assert.deepEqual(found, [
    `Linear change client-done@1: on the issue find found for this conversation in team ACME (${TEAM}), and no other, through Linear's API (api.linear.app), with the key of Linear connection lnc_acmeACMEacmeACME, it sets its priority to urgent.`,
  ]);
  const created = changeLines(
    {
      file: { kind: 'deliver', target: { targetId: 'client-issue', version: 1 }, next: { done: 'close' } },
      close: { kind: 'deliver', target: { targetId: 'client-done', version: 1 }, to: { issue: 'file' }, next: {} },
    },
    'file',
    [
      {
        targetId: 'client-issue',
        version: 1,
        kind: 'linear',
        team: { id: TEAM, key: 'ACME' },
        connection: CONNECTION,
        title: { text: '{{subject}}' },
        description: { text: '' },
        labels: [],
        assignee: null,
      },
      CHANGE,
    ],
  );
  // Both, when one step changes the run's own issue and another the one a find found.
  assert.match(
    linearChangeTargetDisclosure(canonicalLinearChangeTarget(CHANGE), ['find'], true),
    /: on the issue this run created or the issue find found for this conversation in team ACME/u,
  );
  assert.deepEqual(created, [
    `Linear change client-done@1: on the issue this run created in team ACME (${TEAM}), and no other, through Linear's API (api.linear.app), with the key of Linear connection lnc_acmeACMEacmeACME, it sets its priority to urgent.`,
  ]);
});
