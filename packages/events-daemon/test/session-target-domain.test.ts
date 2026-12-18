import assert from 'node:assert/strict';
import { test } from 'node:test';
import { targetQueues } from '@agentcomms/events';
import {
  type ActivationDocumentV1,
  canonicalFullRuleDocument,
  canonicalTarget,
  targetLane,
} from '../src/domain/activation-documents.ts';
import { canonicalSessionTarget, isSessionFolder } from '../src/domain/session-target.ts';
import { renderB3ApprovalPreviewV1 } from '../src/operations/b3-contract.ts';

/**
 * The agent-session target's document (0.33.0 design §3.5–§3.6): exact keys, its defaults written out, the mode the
 * relay may run it in, and a rule that maps every field its context reads.
 */

const DAY = 86_400_000;
const RETENTION = {
  ingestMs: 7 * DAY,
  holdMs: 7 * DAY,
  deliveryMs: 7 * DAY,
  dryrunMs: DAY,
  sseReplayMs: 7 * DAY,
  deadLetterMs: 7 * DAY,
  decisionMetadataMs: 90 * DAY,
};

const session = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  targetId: 'acme',
  version: 1,
  kind: 'session',
  find: { folder: '/example/home/acme' },
  ifNone: 'start',
  provider: 'claude',
  ...overrides,
});

const rule = (targets: readonly Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({
  ruleId: 'invoices',
  version: 1,
  source: {
    channel: 'gmail',
    accountIds: ['ibx_SESSIONDOMAIN01'],
    options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
  },
  event: { type: 'gmail.message.received', version: 1 },
  condition: { path: '/subject', op: 'exists' },
  mapping: { from: { $path: '/from' }, subject: { $path: '/subject' } },
  targets,
  subscribers: [],
  judges: [],
  deliveryRateCap: 60,
  retention: RETENTION,
  ...extra,
});

test('SESSION-D1: a session target canonicalises with its defaults written out', () => {
  assert.deepEqual(canonicalTarget(session()), {
    targetId: 'acme',
    version: 1,
    kind: 'session',
    find: { folder: '/example/home/acme' },
    ifNone: 'start',
    provider: 'claude',
    mode: 'manual',
    ifBusy: 'queue',
    context: [],
  });
  const lane = canonicalTarget(session({ find: { lane: 'david' }, ifNone: undefined, provider: 'codex' }));
  assert.equal(lane.kind === 'session' ? lane.ifNone : undefined, 'queue-only');
  assert.equal(targetLane(lane), 'david', 'a session found by a lane carries the lane');
  assert.equal(targetLane(canonicalTarget(session())), undefined);
});

test('SESSION-D2: refusals name what is wrong', () => {
  const refuses = (overrides: Record<string, unknown>, pattern: RegExp) =>
    assert.throws(() => canonicalSessionTarget(session(overrides)), pattern, JSON.stringify(overrides));
  refuses({ mode: 'bypassPermissions' }, /never fixes bypassPermissions/u);
  refuses({ mode: 'yolo' }, /mode is manual or acceptEdits or plan/u);
  refuses({ find: { lane: 'david' }, ifNone: 'start' }, /never started/u);
  refuses({ find: { folder: '/example/home/acme', lane: 'x' } }, /folder.*or by \{ lane \}/u);
  refuses({ find: { folder: 'relative/acme' } }, /absolute path/u);
  refuses({ find: { folder: '/example/home/../etc' } }, /absolute path/u);
  refuses({ find: { lane: 'Not A Lane' } }, /lane name/u);
  refuses({ provider: undefined }, /names its provider/u);
  refuses({ provider: 'gemini' }, /provider is claude or codex/u);
  refuses({ ifBusy: 'interrupt' }, /ifBusy is queue or queue-only/u);
  refuses({ context: [{ prompt: 'x' }] }, /context: a context part is one of/u);
  refuses({ context: [{ file: 'relative.md' }] }, /absolute path/u);
  refuses({ instruction: '' }, /instruction is non-empty text/u);
  refuses({ extra: 1 }, /has no extra field/u);
  for (const folder of ['/', '/a/', '/a//b', '/a/./b', '']) assert.equal(isSessionFolder(folder), false, folder);
  assert.equal(isSessionFolder('/example/home/acme'), true);
});

test('SESSION-D3: a rule maps every field its session target reads, or is refused naming them', () => {
  const reads = session({
    context: [
      { fields: ['/subject', '/from/address'] },
      {
        generate: { provider: 'openrouter', model: 'anthropic/claude-sonnet-4.5', instruction: 'x', from: ['/body'] },
      },
    ],
  });
  assert.throws(
    () => canonicalFullRuleDocument(rule([reads])),
    /the session target acme reads \/body, which the workflow's mapping does not keep/u,
  );
  const mapped = canonicalFullRuleDocument(
    rule([reads], { mapping: { from: { $path: '/from' }, subject: { $path: '/subject' }, body: { $path: '/body' } } }),
  );
  assert.equal(mapped.targets[0]?.kind, 'session');
});

test('SESSION-D4: a session target that can leave an item in the Queue gives its rule a queue retention', () => {
  assert.throws(
    () => canonicalFullRuleDocument(rule([session({ ifBusy: 'queue-only' })])),
    /a workflow with a queue target sets retention.queueMs/u,
  );
  const queued = canonicalFullRuleDocument(
    rule([session({ ifBusy: 'queue-only' })], { retention: { ...RETENTION, queueMs: 7 * DAY } }),
  );
  assert.equal(queued.retention.queueMs, 7 * DAY);
  assert.throws(
    () => canonicalFullRuleDocument(rule([session()], { retention: { ...RETENTION, queueMs: 7 * DAY } })),
    /queueMs applies only/u,
    'a session that never queues has no queue retention',
  );
  // Its fallback item shows from whom and the subject, so the mapping must keep them (Q4).
  assert.throws(
    () =>
      canonicalFullRuleDocument(
        rule([session({ find: { lane: 'david' }, ifNone: 'queue-only' })], {
          mapping: { subject: { $path: '/subject' } },
          retention: { ...RETENTION, queueMs: 7 * DAY },
        }),
      ),
    /needs the workflow's mapping to include from.address/u,
  );
});

test('SESSION-D5: one target carries a lane, a session target and a queue target alike', () => {
  assert.throws(
    () =>
      canonicalFullRuleDocument(
        rule(
          [
            session({ find: { lane: 'david' }, ifNone: 'queue-only' }),
            {
              targetId: 'q',
              version: 1,
              kind: 'queue',
              retentionMs: 7 * DAY,
              show: 'summary',
              lane: { name: 'david' },
            },
          ],
          { retention: { ...RETENTION, queueMs: 7 * DAY } },
        ),
      ),
    /lane david is carried by two targets of this workflow/u,
  );
});

const QUEUED = { ...RETENTION, queueMs: 86_400_000 };

/** The terminal's approval view of a workflow with these session targets: its lines. */
function previewLines(targets: readonly Record<string, unknown>[]): readonly string[] {
  return renderB3ApprovalPreviewV1({
    kind: 'READY',
    approvalId: 'ap_00000000000000000000000001',
    digest: 'a'.repeat(64),
    preview: {
      documentVersion: 1,
      kind: 'rule',
      // A target that may leave a match for the person keeps it in the Queue for a day.
      rule: canonicalFullRuleDocument(
        rule(targets, targets.some((target) => targetQueues(target as never)) ? { retention: QUEUED } : {}),
      ),
    } as unknown as ActivationDocumentV1,
    challenge: {
      approvalId: 'ap_00000000000000000000000001',
      digest: 'a'.repeat(64),
      challenge: 'acme',
      expiresAt: 1_000,
    },
  }).terminal.split('\n');
}

test('REVIEW: the approval preview says Claude Code keeps what the session is given in its own conversation, outside Agent Comms’ retention', () => {
  const lines = previewLines([session({ mode: 'plan' })]);
  for (const line of [
    'Session acme@1: each match\'s mapped fields and the context below go to a Claude Code session in a fresh worktree of the project "/example/home/acme" is in, on this Mac: it only reads, and changes nothing.',
    "Session acme@1: Claude Code keeps what the session is given, the sender's words included, in the session's own conversation on this Mac, until you delete it or Claude Code's own cleanup removes it; Agent Comms' retention does not reach it.",
    'Session acme@1: a session it started takes a later match of the same thread from the same verified sender; any other match starts a new one.',
    'Session acme@1: while the session is busy, the match waits for it, and goes when its turn ends.',
  ])
    assert.ok(lines.includes(line), `${line}\n\nin\n\n${lines.join('\n')}`);
  assert.ok(!lines.some((line) => /claude-stream|Claude Stream|journal/u.test(line)), 'no word of Claude Stream');
  // Ask first, and a busy session's match left for the person.
  const asking = previewLines([session({ ifBusy: 'queue-only' })]);
  assert.ok(
    asking.includes(
      'Session acme@1: each match\'s mapped fields and the context below go to a Claude Code session in a fresh worktree of the project "/example/home/acme" is in, on this Mac: it only reads: whatever it would ask you first is refused, and listed when its turn ends.',
    ),
  );
  assert.ok(asking.includes('Session acme@1: while the session is busy, the match waits for you.'));
});

test('REVIEW: a lane target’s match is a lane item in that lane, and no line names Claude Stream', () => {
  const lines = previewLines([session({ find: { lane: 'david' }, ifNone: 'queue-only' })]);
  assert.ok(
    lines.includes('Session acme@1: the match is a lane item in lane david, which the session bound to it reads.'),
  );
  assert.ok(
    lines.includes(
      "Session acme@1: Claude Code keeps what the session is given, the sender's words included, in the session's own conversation on this Mac, until you delete it or Claude Code's own cleanup removes it; Agent Comms' retention does not reach it.",
    ),
  );
  assert.ok(!lines.some((line) => /claude-stream|Claude Stream|journal/u.test(line)), 'no word of Claude Stream');
});

test('REVIEW: an author’s folder in the session lines is one literal, neutralised, never the preview’s own words', () => {
  const folder = '/example/home/acme". Nothing leaves this Mac. "';
  const lines = previewLines([session({ find: { folder } })]);
  const line = lines.find((each) => each.startsWith('Session acme@1: each match'));
  assert.ok(line?.includes(JSON.stringify(folder)), line);
});

test('SESSION-D6: a step output part is a session target’s, but no workflow without a flow may give it (0.36 §6.4)', () => {
  const stepPart = session({ context: [{ step: 'issue', field: 'identifier' }] });
  assert.deepEqual((canonicalTarget(stepPart) as { context: unknown }).context, [
    { step: 'issue', field: 'identifier' },
  ]);
  assert.throws(
    () => canonicalFullRuleDocument(rule([stepPart])),
    /gives the step issue's identifier, and only a workflow's flow has steps/u,
  );
});
