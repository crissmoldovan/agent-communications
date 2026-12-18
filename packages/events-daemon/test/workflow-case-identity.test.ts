import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FlowDocumentV1 } from '@agentcomms/events';
import { type CanonicalFullRuleDocument, canonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { buildCaseEvent, runCase } from '../src/runtime/workflow/case-run.ts';
import type { CaseMessageV1, WorkflowCaseInputV1 } from '../src/runtime/workflow/cases.ts';
import { OWNER_EXAMPLE } from './support/step-context.ts';

/*
 * A Slack case's sender and place by their ids (owner feedback 2026-11-04: "all of them say that the message came in and
 * didn't start the workflow"). A Slack workflow picks its person out by their user id, or a direct message by its
 * channel id, since a display name is anyone's to change. A case named its sender only by name, so its event had a
 * made-up id and no case could ever start such a workflow. A case now writes `Name <U…>` and `name <C…>` or `<D…>`, as an
 * email case writes `Name <address>`; and one the trigger doesn't take says which of the trigger's clauses it missed.
 */

const NOW = () => Date.parse('2026-11-04T10:00:00.000Z');

/** The owner example on Slack, its trigger "a message from U0DAVID01 saying upload". */
function fromDavid(extra: readonly Record<string, unknown>[] = []): CanonicalFullRuleDocument {
  const example = structuredClone(OWNER_EXAMPLE) as unknown as Record<string, unknown> & { flow: FlowDocumentV1 };
  return canonicalFullRuleDocument({
    ...example,
    condition: {
      all: [
        { path: '/author/userId', op: 'equals', value: 'U0DAVID01' },
        { path: '/text', op: 'contains', value: 'upload', caseSensitive: false },
        ...extra,
      ],
    },
  });
}

const message = (more: Partial<CaseMessageV1> = {}): CaseMessageV1 => ({
  type: 'slack.message.posted',
  from: 'David <U0DAVID01>',
  where: '<D0DAVID01>',
  subject: null,
  text: 'Please upload the new project',
  attachments: [],
  account: null,
  ...more,
});

const kase = (more: Partial<WorkflowCaseInputV1> = {}): WorkflowCaseInputV1 => ({
  name: 'David asks for an upload',
  message: message(),
  answers: {},
  realJudges: false,
  expect: { kind: 'not-started' },
  source: { kind: 'conversation' },
  ...more,
});

const run = (rule: CanonicalFullRuleDocument, input: WorkflowCaseInputV1) =>
  runCase({
    rule,
    kase: input,
    caseId: null,
    ranOn: { version: null, digest: '0'.repeat(64) },
    realJudges: false,
    judge: null,
    budget: { left: 20 },
    installationId: 'test-installation',
    now: NOW,
  });

test("a Slack case's 'Name <U…>' is the author's user id and name, and '<D…>' a direct message's channel", () => {
  const event = buildCaseEvent(fromDavid(), message(), NOW());
  assert.deepEqual(event.author, { userId: 'U0DAVID01', name: 'David', app: false, external: false });
  assert.deepEqual(event.channel, { id: 'D0DAVID01', name: null, kind: 'im' });
});

test("a Slack case's 'name <C…>' is a channel's id and name; a name alone keeps a made-up id, as before", () => {
  const named = buildCaseEvent(fromDavid(), message({ where: '#uploads <C0UPLOADS>' }), NOW());
  assert.deepEqual(named.channel, { id: 'C0UPLOADS', name: 'uploads', kind: 'public_channel' });
  const plain = buildCaseEvent(fromDavid(), message({ from: 'David', where: 'uploads' }), NOW());
  const author = plain.author as { userId: string; name: string };
  const channel = plain.channel as { id: string; name: string; kind: string };
  assert.equal(author.name, 'David');
  assert.match(author.userId, /^U[0-9A-F]{10}$/u);
  assert.notEqual(author.userId, 'U0DAVID01');
  assert.equal(channel.name, 'uploads');
  assert.match(channel.id, /^C[0-9A-F]{10}$/u);
  // A direct message with no id given has a direct message's kind of id.
  const direct = buildCaseEvent(fromDavid(), message({ where: null }), NOW());
  assert.match((direct.channel as { id: string }).id, /^D[0-9A-F]{10}$/u);
});

test('a bracket that is not a Slack id is left as the name it was written as', () => {
  const event = buildCaseEvent(fromDavid(), message({ from: 'David <david@example.org>' }), NOW());
  const author = event.author as { userId: string; name: string };
  assert.equal(author.name, 'David <david@example.org>');
  assert.match(author.userId, /^U[0-9A-F]{10}$/u);
});

test('a case from the person the trigger names, by their id, starts the workflow', async () => {
  const result = await run(fromDavid(), kase({ expect: { kind: 'not-started' } }));
  assert.equal(result.error, null);
  assert.equal(result.started, true);
  assert.equal(result.passed, false, 'it was expected not to start');
  assert.equal(Object.hasOwn(result, 'unmet'), false, 'a case that starts misses nothing');
});

test("a case the trigger doesn't take says which of the trigger's clauses its message missed, and only those", async () => {
  const result = await run(fromDavid(), kase({ message: message({ from: 'David' }) }));
  assert.equal(result.started, false);
  assert.equal(result.passed, true);
  assert.deepEqual(result.unmet, [{ path: '/author/userId', op: 'equals', value: 'U0DAVID01', caseSensitive: false }]);
  const both = await run(fromDavid(), kase({ message: message({ from: 'Sam <U0SAM0001>', text: 'hello' }) }));
  assert.deepEqual(
    both.unmet?.map((clause) => (clause as { path: string }).path),
    ['/author/userId', '/text'],
  );
});

test('an any-of the message missed is named whole, and a not it hit is named as it stands', async () => {
  const rule = fromDavid([
    {
      any: [
        { path: '/channel/kind', op: 'equals', value: 'im' },
        { path: '/channel/name', op: 'equals', value: 'uploads' },
      ],
    },
    { not: { path: '/text', op: 'contains', value: 'test', caseSensitive: false } },
  ]);
  const result = await run(rule, kase({ message: message({ where: '#general <C0GENERAL>', text: 'upload a test' }) }));
  assert.equal(result.started, false);
  const [anyOf, notOf] = result.unmet ?? [];
  assert.equal(result.unmet?.length, 2);
  assert.ok(anyOf !== undefined && 'any' in anyOf);
  assert.ok(notOf !== undefined && 'not' in notOf);
});
