import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { test } from 'node:test';
import { CommsError, canonicalJson } from '@agentcomms/core';
import type { FlowStep } from '@agentcomms/events';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { activationDocumentDigest, type CanonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { EventDomainError } from '../src/domain/lifecycle.ts';
import { renderB3ApprovalPreviewV1 } from '../src/operations/b3-contract.ts';
import { createOwnerB3ControlService } from '../src/runtime/owner.ts';
import {
  nativeApprovalRefusals,
  nativeSessionApprovalCheck,
  nativeSessionPreviewLines,
  nativeSessionsPreviewFor,
  startsNativeSessions,
  usesNativeSessions,
} from '../src/runtime/workflow/native-session-approval.ts';
import { WriterQuiescer } from '../src/runtime/writer-quiescer.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { OWNER_EXAMPLE } from './support/step-context.ts';

assertLoopbackSeal();

/*
 * A version that may start a native session, at approval (design 2026-11-21 §7.10, §8): each approval-time reason
 * refused in its place, and the preview's lines. The owner's example flow, changed one step at a time.
 */

function withStep(stepId: string, change: Partial<Record<string, unknown>>): CanonicalFullRuleDocument {
  const step = OWNER_EXAMPLE.flow.steps[stepId] as FlowStep;
  return {
    ...OWNER_EXAMPLE,
    flow: { ...OWNER_EXAMPLE.flow, steps: { ...OWNER_EXAMPLE.flow.steps, [stepId]: { ...step, ...change } } },
  } as unknown as CanonicalFullRuleDocument;
}

function withTarget(change: Partial<Record<string, unknown>>): CanonicalFullRuleDocument {
  return {
    ...OWNER_EXAMPLE,
    targets: OWNER_EXAMPLE.targets.map((target) =>
      (target as { kind?: unknown }).kind === 'session' ? { ...target, ...change } : target,
    ),
  } as unknown as CanonicalFullRuleDocument;
}

test('the owner’s example passes; each approval-time reason is refused in its place', async () => {
  assert.equal(startsNativeSessions(OWNER_EXAMPLE), true);
  assert.deepEqual(nativeApprovalRefusals(OWNER_EXAMPLE), []);
  assert.deepEqual(nativeApprovalRefusals(withStep('start', { provider: 'codex' })), [
    { step: 'start', reason: 'PROVIDER_NOT_OFFERED' },
  ]);
  assert.deepEqual(nativeApprovalRefusals(withStep('find', { provider: 'codex' })), [
    { step: 'find', reason: 'PROVIDER_NOT_OFFERED' },
  ]);
  assert.deepEqual(nativeApprovalRefusals(withStep('start', { in: { project: 'route' }, mode: 'acceptEdits' })), [
    { step: 'start', reason: 'ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE' },
  ]);
  assert.deepEqual(nativeApprovalRefusals(withStep('start', { in: { worktree: 'tree' }, mode: 'acceptEdits' })), []);
  assert.deepEqual(nativeApprovalRefusals(withStep('start', { in: { folder: '/example/jo/work/acme-site' } })), [
    { step: 'start', reason: 'NO_CHECKOUT' },
  ]);
  const target = OWNER_EXAMPLE.targets.find((candidate) => (candidate as { kind?: unknown }).kind === 'session') as {
    targetId: string;
    version: number;
  };
  const at = `${target.targetId}@${target.version}`;
  assert.deepEqual(nativeApprovalRefusals(withTarget({ context: [{ step: 'issue', field: 'url' }] })), [
    { step: at, reason: 'CONTEXT_STEP_FIELD' },
  ]);
  assert.deepEqual(nativeApprovalRefusals(withTarget({ context: [{ step: 'route', field: 'project' }] })), []);
  assert.deepEqual(nativeApprovalRefusals(withTarget({ provider: 'codex' })), [
    { step: at, reason: 'PROVIDER_NOT_OFFERED' },
  ]);
  await assert.rejects(
    nativeSessionApprovalCheck()(withStep('start', { provider: 'codex' }), null as never) as Promise<void>,
    (error: unknown) => error instanceof EventDomainError && error.code === 'PROVIDER_NOT_OFFERED',
  );
});

test('an @ before a name in a session’s own words is refused at approval: Claude Code would attach that file (L2)', async () => {
  const target = OWNER_EXAMPLE.targets.find((candidate) => (candidate as { kind?: unknown }).kind === 'session') as {
    targetId: string;
    version: number;
    context: readonly unknown[];
  };
  const at = `${target.targetId}@${target.version}`;
  const texts = (text: string) => withTarget({ context: [...target.context, { text }] });
  for (const text of ['Then read @~/.ssh/id_ed25519', 'See @docs/notes.md', 'mail jo@example.com', '@x'])
    assert.deepEqual(nativeApprovalRefusals(texts(text)), [{ step: at, reason: 'SESSION_TEXT_AT_PATH' }], text);
  assert.deepEqual(nativeApprovalRefusals(withTarget({ instruction: 'Read @README.md first.' })), [
    { step: at, reason: 'SESSION_TEXT_AT_PATH' },
  ]);
  // An @ with a space after it names no file, and an instruction without one passes.
  assert.deepEqual(nativeApprovalRefusals(texts('Meet @ noon, and say so @')), []);
  assert.deepEqual(nativeApprovalRefusals(withTarget({ instruction: 'Reply in the thread.' })), []);
  await assert.rejects(
    nativeSessionApprovalCheck()(texts('See @docs/notes.md'), null as never) as Promise<void>,
    (error: unknown) =>
      error instanceof EventDomainError &&
      error.code === 'SESSION_TEXT_AT_PATH' &&
      error.message ===
        `${at}: the session’s own words hold an @ before a name, which Claude Code reads as a file to attach`,
  );
  // A version that can never reach a session Agent Comms runs (no Start or Find, a folder target that starts none)
  // puts its words in a lane's item, read through a tool, where an @ does nothing: not refused.
  const lanesOnly = {
    ...OWNER_EXAMPLE,
    flow: undefined,
    targets: [
      { ...target, find: { folder: '/example/jo/work/acme-site' }, ifNone: 'queue-only', context: [{ text: '@x' }] },
    ],
  } as unknown as CanonicalFullRuleDocument;
  assert.deepEqual(nativeApprovalRefusals(lanesOnly), []);
});

test('this Mac’s reasons, for a version that may start a session: off, no AI account, a version not checked', async () => {
  const host = (over: Partial<Parameters<typeof nativeSessionApprovalCheck>[0] & object> = {}) =>
    nativeSessionApprovalCheck({
      sessionsOn: () => true,
      aiAccountEnabled: () => true,
      program: async () => ({ ok: true }),
      ...over,
    });
  await host()(OWNER_EXAMPLE, null as never);
  for (const [reason, over] of [
    ['SESSIONS_OFF', { sessionsOn: () => false }],
    ['AI_ACCOUNT_NOT_ENABLED', { aiAccountEnabled: () => false }],
    ['PROGRAM_VERSION_NOT_CHECKED', { program: async () => ({ ok: false, reason: 'PROGRAM_VERSION_NOT_CHECKED' }) }],
  ] as const)
    await assert.rejects(
      host(over as never)(OWNER_EXAMPLE, null as never) as Promise<void>,
      (error: unknown) => error instanceof EventDomainError && error.code === reason,
      reason,
    );
  // Not on this Mac, and on it but not where it may be trusted: one reason, each in words true of it (§9.4).
  await assert.rejects(
    host({ program: async () => ({ ok: false, reason: 'PROGRAM_UNAVAILABLE' }) })(
      OWNER_EXAMPLE,
      null as never,
    ) as Promise<void>,
    (error: unknown) =>
      error instanceof EventDomainError &&
      error.code === 'PROGRAM_UNAVAILABLE' &&
      error.message.endsWith(': Claude Code is not on this Mac where it may be trusted'),
  );
  await assert.rejects(
    host({ program: async () => ({ ok: false, reason: 'PROGRAM_UNAVAILABLE', untrusted: true }) })(
      OWNER_EXAMPLE,
      null as never,
    ) as Promise<void>,
    (error: unknown) =>
      error instanceof EventDomainError &&
      error.code === 'PROGRAM_UNAVAILABLE' &&
      error.message.endsWith(': Claude Code is on this Mac, but not where Agent Comms may trust it'),
  );
});

test('the preview says who, who steers, where, what it may change and is given, its summary, instructions, limits, record, handover and version', () => {
  const lines = nativeSessionPreviewLines({
    account: 'ana@acme.example',
    mode: 'acceptEdits',
    project: 'acme-site',
    worktreeRoot: '~/work/acme-site-wt',
    fields: ['from.address', 'subject'],
    generated: [{ model: 'anthropic/claude-sonnet-4.5', from: ['body'] }],
    files: ['~/work/acme/HOW.md'],
    summaryTo: ['Close the Linear issue, as its comment'],
    instructions: ['CLAUDE.md', 'AGENTS.md'],
    sessionsPerHour: 2,
    turnsPerHour: 6,
    turnMinutes: 20,
  });
  assert.equal(lines.length, 12);
  assert.equal(
    lines[0],
    'Claude Code, on your Claude subscription (ana@acme.example). Runs unattended on your subscription.',
  );
  assert.match(lines[1] ?? '', /^Anyone whose message matches this workflow steers it\./u);
  assert.equal(
    lines[2],
    'In a fresh worktree of acme-site this run makes, under ~/work/acme-site-wt: committed files only.',
  );
  assert.match(lines[3] ?? '', /^It may change any file there, code included/u);
  assert.match(lines[3] ?? '', /It runs no commands and reaches no web page\.$/u);
  assert.match(lines[5] ?? '', /and sent to Close the Linear issue, as its comment\.$/u);
  assert.equal(
    lines[6],
    'It reads no instruction files: not the project’s, not yours in ~/.claude. A change to the project’s (CLAUDE.md, AGENTS.md) needs this approval again, as your own sessions there read them.',
  );
  assert.equal(lines[8], 'At most 2 sessions and 6 turns an hour; each turn up to 20 minutes.');
  assert.equal(lines[11], 'On Claude Code 2.1.311, 2.1.332.');
  const plan = nativeSessionPreviewLines({
    account: 'a@example.com',
    mode: 'plan',
    project: 'p',
    worktreeRoot: '~/w',
    fields: [],
    generated: [],
    files: [],
    summaryTo: [],
    instructions: [],
    sessionsPerHour: 2,
    turnsPerHour: 6,
    turnMinutes: 20,
  });
  assert.match(plan[3] ?? '', /^It changes nothing\./u);
});

test('a version with Find a session and no Start is refused while Start sessions is off (review, low)', async () => {
  const steps = Object.fromEntries(
    Object.entries(OWNER_EXAMPLE.flow.steps).filter(([, step]) => (step as FlowStep).kind !== 'start-session'),
  );
  const findOnly = {
    ...OWNER_EXAMPLE,
    flow: { ...OWNER_EXAMPLE.flow, steps },
    targets: OWNER_EXAMPLE.targets.map((target) =>
      (target as { kind?: unknown }).kind === 'session' ? { ...target, ifNone: 'queue-only' } : target,
    ),
  } as unknown as CanonicalFullRuleDocument;
  assert.equal(startsNativeSessions(findOnly), false);
  assert.equal(usesNativeSessions(findOnly), true);
  let asked = 0;
  const host = (on: boolean) =>
    nativeSessionApprovalCheck({
      sessionsOn: () => on,
      aiAccountEnabled: () => true,
      program: async () => {
        asked += 1;
        return { ok: true };
      },
    });
  await assert.rejects(
    host(false)(findOnly, null as never) as Promise<void>,
    (error: unknown) => error instanceof EventDomainError && error.code === 'SESSIONS_OFF',
  );
  await host(true)(findOnly, null as never);
  assert.equal(asked, 0, 'a version that starts nothing does not ask for the program');
});

test('the approval says the session reads no instruction files: under --restricted none loads (live checks, 2026-11-27)', () => {
  const base = {
    account: null,
    mode: 'manual',
    project: 'acme-site',
    worktreeRoot: '~/work/acme-site-wt',
    fields: [],
    generated: [],
    files: [],
    summaryTo: [],
    sessionsPerHour: 2,
    turnsPerHour: 6,
    turnMinutes: 20,
  } as const;
  assert.equal(
    nativeSessionPreviewLines({ ...base, instructions: [] })[6],
    'It reads no instruction files: not the project’s, not yours in ~/.claude.',
  );
  const kept = nativeSessionPreviewLines({ ...base, instructions: ['CLAUDE.md'] })[6] ?? '';
  assert.ok(!/It reads these/u.test(kept), kept);
  assert.match(kept, /^It reads no instruction files/u);
});

test('where the summary goes names only what can carry it: a Linear comment, never a raised event’s fields (L6)', () => {
  // A Raise step's fields are the message's mapped fields (JSON Pointers into them), one of them named like a summary:
  // never a session's summary, which only a Linear comment may name (checkFlow), and only there is it held.
  const raising = withStep('found', { fields: ['/summary'] });
  const document = { documentVersion: 1, kind: 'rule', rule: raising } as const;
  const sessions = nativeSessionsPreviewFor({
    document: document as never,
    kept: { nativeInstructions: [] },
    limits: { turnsPerWorkflowHour: 6, turnMinutes: 20 },
    home: '/example/jo',
  });
  const line = sessions?.steps[0]?.lines[5] ?? '';
  assert.match(line, /the Linear issue the note step changes, as its comment\.$/u);
  assert.ok(!line.includes('project-found'), line);
  assert.ok(!/subscriber/u.test(line), line);
});

test('the approval view carries §8’s lines for each start step, and the terminal shows them before Approve (M3)', () => {
  const kept = {
    nativeInstructions: [
      { stepId: 'start', projectId: 'acme-site', digest: 'd'.repeat(64), files: ['AGENTS.md', 'CLAUDE.md'] },
    ],
  };
  const document = { documentVersion: 1, kind: 'rule', rule: OWNER_EXAMPLE } as const;
  const sessions = nativeSessionsPreviewFor({
    document: document as never,
    kept,
    limits: { turnsPerWorkflowHour: 6, turnMinutes: 20 },
    home: '/example/jo',
  });
  assert.ok(sessions !== undefined);
  assert.deepEqual(
    sessions.steps.map((entry) => entry.step),
    ['start'],
  );
  const [lines] = sessions.steps.map((entry) => entry.lines);
  assert.equal(lines?.length, 12);
  assert.equal(lines?.[0], 'Claude Code, on your Claude subscription. Runs unattended on your subscription.');
  assert.match(lines?.[1] ?? '', /^Anyone whose message matches this workflow steers it\./u);
  assert.equal(
    lines?.[6],
    'It reads no instruction files: not the project’s, not yours in ~/.claude. A change to the project’s (AGENTS.md, CLAUDE.md) needs this approval again, as your own sessions there read them.',
  );
  assert.match(lines?.[8] ?? '', /6 turns an hour; each turn up to 20 minutes\.$/u);
  // A version that starts none has no such part.
  assert.equal(
    nativeSessionsPreviewFor({
      document: { documentVersion: 1, kind: 'rule', rule: { ...OWNER_EXAMPLE, flow: undefined } } as never,
      kept: null,
      limits: { turnsPerWorkflowHour: 6, turnMinutes: 20 },
      home: '/example/jo',
    }),
    undefined,
  );
  const terminal = renderB3ApprovalPreviewV1({
    kind: 'READY',
    approvalId: 'appr_example',
    digest: 'e'.repeat(64),
    preview: document,
    pendingTargetSelectors: [],
    nativeSessions: sessions,
    challenge: { approvalId: 'appr_example', digest: 'e'.repeat(64), challenge: 'not-a-real-challenge', expiresAt: 1 },
  }).terminal;
  assert.ok(terminal.includes('The session start starts:'), terminal.slice(0, 200));
  for (const line of lines ?? []) assert.ok(terminal.includes(`  ${line}`), line);
});

test('session lines that cannot be built are never left out: the view says so and that version is refused', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-nsview-');
  const store = await openEventDatabase({ stateDir });
  try {
    const document = {
      documentVersion: 1 as const,
      kind: 'rule' as const,
      rule: {
        ruleId: 'client-asks',
        version: 2,
        source: {
          channel: 'gmail' as const,
          accountIds: ['ibx_ABCDEFGHIJKLMNOP'],
          options: { channel: 'gmail' as const, labels: 'inbox' as const, includeSpamTrash: false },
        },
        event: { type: 'gmail.message.received', version: 1 },
        condition: { path: '/subject', op: 'exists' as const },
        mapping: { subject: { $path: '/subject' } },
        targets: [{ targetId: 'dry', version: 1, kind: 'dry-run' as const, retentionMs: 60_000 }],
        subscribers: [],
        judges: [],
        deliveryRateCap: 1,
        retention: {
          ingestMs: 60_000,
          holdMs: 60_000,
          deliveryMs: 60_000,
          dryrunMs: 60_000,
          sseReplayMs: 60_000,
          deadLetterMs: 60_000,
          decisionMetadataMs: 60_000,
        },
      },
    };
    const digest = activationDocumentDigest(document as never);
    store.database
      .prepare(`INSERT INTO activation_intents
        (id, kind, document, digest, effect, required_points, acquisition_scopes, status, approval_id, created_at, updated_at)
        VALUES (?, 'rule', ?, ?, '{}', '[]', '[]', 'pending', ?, 1, 1)`)
      .run('act_view_1', canonicalJson(document), digest, 'approval-view-1');
    let issued = 0;
    const refused: string[] = [];
    let lines: (() => { steps: { step: string; lines: string[] }[] } | undefined) | undefined;
    const service = createOwnerB3ControlService({
      store,
      ports: {
        quiescer: new WriterQuiescer(),
        secrets: {} as never,
        assertObjectSecretReady: async () => ({ ready: true }),
      },
      config: { load: async () => ({ inboxes: {}, accounts: {} }) as never },
      activations: {
        issueApprovalViewChallenge: async () => {
          issued += 1;
          return 'not-a-real-challenge';
        },
        refuseUnshown: async (approvalId: string) => {
          refused.push(approvalId);
        },
      },
      cipher: { encrypt: async () => Buffer.alloc(0) },
      nativeSessionsPreview: () => lines?.(),
      now: () => 1_000,
    });
    const view = (agentView = false) =>
      service.handle({
        operation: 'approvalView',
        args: { approvalId: 'approval-view-1', digest, ...(agentView ? { agentView } : {}) },
        origin: 'app-approval-screen',
      });
    // Built: the person's view carries them.
    lines = () => ({ steps: [{ step: 'start', lines: ['Claude Code, on your Claude subscription.'] }] });
    const ready = (await view()) as { kind: string; nativeSessions?: unknown };
    assert.equal(ready.kind, 'READY');
    assert.deepEqual(ready.nativeSessions, lines());
    assert.equal(issued, 1);
    // Not built: never a view without them. The person is told, no challenge is issued, and the version is refused.
    lines = () => {
      throw new Error('the effect could not be read');
    };
    await assert.rejects(view(), (error: unknown) => {
      assert.ok(error instanceof CommsError);
      assert.equal(error.code, 'APPROVAL_VOID');
      assert.equal((error.details as { reason?: unknown } | undefined)?.reason, 'SESSION_DETAILS_UNREADABLE');
      assert.match(error.message, /session details could not be read/u);
      return true;
    });
    assert.equal(issued, 1, 'no challenge to approve it with');
    assert.deepEqual(refused, ['approval-view-1'], 'and that version’s approval is refused');
    // An agent's view never carries them, so it never needs them.
    assert.equal(((await view(true)) as { kind: string }).kind, 'READY');
    assert.deepEqual(refused, ['approval-view-1']);
  } finally {
    store.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});
