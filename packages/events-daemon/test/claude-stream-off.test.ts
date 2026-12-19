import assert from 'node:assert/strict';
import { mkdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CommsError } from '@agentcomms/core';
import { type FlowDocumentV1, type FlowStep, targetQueues } from '@agentcomms/events';
import { EventControlClient } from '../src/control/client.ts';
import type { CanonicalFullRuleDocument } from '../src/domain/activation-documents.ts';
import { DESCRIBE_GRAMMAR, DESCRIBE_GRAMMAR_NO_CLAUDE_STREAM } from '../src/domain/describe-grammar.ts';
import { EventDomainError } from '../src/domain/lifecycle.ts';
import { assertB3ControlContractVectorV1 } from '../src/operations/b3-contract.ts';
import { AgentSessionService } from '../src/runtime/agent-sessions.ts';
import { startEventOwner } from '../src/runtime/owner.ts';
import { claudeStreamOff, RelayError } from '../src/runtime/relay-client.ts';
import type { StepExecutor } from '../src/runtime/workflow/contracts.ts';
import { assertNeedsNoClaudeStream, startFolderCheck } from '../src/runtime/workflow/session-activation.ts';
import { createFindSessionExecutor } from '../src/runtime/workflow/steps/find-session.ts';
import { createStartSessionExecutor } from '../src/runtime/workflow/steps/start-session.ts';
import { createWaitExecutor } from '../src/runtime/workflow/steps/wait.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { emptyConfigDir } from './support/config-dir.ts';
import { FakeRelay } from './support/fake-relay.ts';
import {
  ACCOUNT,
  bindDavid,
  DAVID,
  DAY,
  type LaneHarness,
  RULE,
  readDatabase,
  rule,
  withLaneOwner,
} from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { standInSecrets } from './support/stand-ins.ts';
import { OWNER_EXAMPLE, stepContext } from './support/step-context.ts';

/*
 * No Claude Stream for now (design 2026-11-19): the event service's one switch for Claude Stream, off. Every relay here
 * is the loopback fake with its fake token, on a port of its own (never 4318), in a temporary relay home; every home is
 * a temporary or made-up one, and every session, window and mail is made up. The fake is running and set as the
 * person's relay throughout, so a test can show that nothing asked it anything.
 */

const PERSON = 'person-setup:terminal';
const OFF = { reason: 'CLAUDE_STREAM_OFF' };

const offRefusal = (error: unknown): boolean => {
  assert.ok(error instanceof RelayError, String(error));
  assert.equal(error.reason, 'CLAUDE_STREAM_OFF');
  assert.equal(error.code, 'CONFIG', 'a setting, never a failure to retry');
  return true;
};

test('SWITCH-OFF: the relay is refused before its home, token or port is read; the folders are the person’s alone', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = await realpath(await shortTempDir('aev-stream-off-'));
  const home = join(root, 'home');
  const mine = join(home, 'work', 'mine');
  const relayRoot = join(root, 'relay-root');
  for (const folder of [mine, relayRoot]) await mkdir(folder, { recursive: true });
  const relay = await new FakeRelay({ allowedRoots: [relayRoot] }).start();
  const store = await openEventDatabase({ stateDir: join(root, 'state') });
  try {
    await standInSecrets(store.database);
    const relayHome = await relay.writeHome(root);
    const off = new AgentSessionService({ store, homeDirectory: home, claudeStream: 'off' });
    assert.equal(off.claudeStream, 'off');
    // The person's relay is set, and running: with the switch off it is still never asked.
    const set = await off.set({ relayHome, allowFolders: [mine] }, PERSON);
    assert.deepEqual(set.settings, { relayHome, relayPort: null, allowedFolders: [mine] });

    await assert.rejects(off.relay(), offRefusal);
    await assert.rejects(off.foldersTicket(), offRefusal);
    assert.equal(await off.relayAllowedRoots(), null);
    assert.deepEqual(await off.sessionRoots(), [mine]);
    assert.deepEqual(await off.fileRoots(), [mine]);

    const shown = await off.show();
    assert.deepEqual(shown, {
      integration: 'agent-sessions',
      settings: { relayHome, relayPort: null, allowedFolders: [mine] },
      relay: {
        found: false,
        home: null,
        source: null,
        url: null,
        ready: false,
        version: null,
        allowedRoots: null,
        rootsIgnored: null,
        addFoldersLink: null,
        problem: 'CLAUDE_STREAM_OFF',
      },
      waiting: 0,
    });
    assertB3ControlContractVectorV1({
      name: 'integration-show-agent-sessions-off-result',
      request: { operation: 'integration-show', args: { integration: 'agent-sessions' } },
      result: shown,
    });

    // A session target found by its folder needs Claude Stream: refused as such when a version is approved, so its
    // folder is not weighed against roots that no longer count — the relay's least of all.
    const { flow: _flow, ...straight } = OWNER_EXAMPLE;
    const target = (folder: string) =>
      ({
        ...straight,
        targets: [
          { targetId: 'acme-session', version: 1, kind: 'session', find: { folder }, ifNone: 'start', context: [] },
        ],
      }) as unknown as CanonicalFullRuleDocument;
    await off.assertActivation(target(relayRoot));
    assert.throws(
      () => assertNeedsNoClaudeStream(target(relayRoot)),
      (error: unknown) =>
        error instanceof EventDomainError &&
        error.code === 'CLAUDE_STREAM_OFF' &&
        /acme-session is found by its folder, which needs Claude Stream: find it by lane instead/u.test(error.message),
    );
    assert.equal(relay.requests.length, 0, 'nothing was asked of the relay');

    // The same store with the switch on — as only a test turns it — does reach the relay: the setup above would have.
    const on = new AgentSessionService({ store, homeDirectory: home, claudeStream: 'on' });
    assert.deepEqual(await on.sessionRoots(), [relayRoot]);
    assert.ok(relay.requests.length > 0);
  } finally {
    store.close();
    await relay.stop();
    await rm(root, { recursive: true, force: true });
  }
});

/** The owner example with only the given steps in its flow, and only the given targets. */
function example(
  steps: Readonly<Record<string, unknown>>,
  targets: readonly unknown[] = [],
): CanonicalFullRuleDocument {
  return { ...OWNER_EXAMPLE, targets, flow: { ...OWNER_EXAMPLE.flow, steps } } as unknown as CanonicalFullRuleDocument;
}

const refusedOff = (words: RegExp) => (error: unknown) =>
  error instanceof EventDomainError && error.code === 'CLAUDE_STREAM_OFF' && words.test(error.message);

test('SWITCH-OFF: approval refuses what needs Claude Stream: its steps, and a session target not found by lane', async () => {
  const flow = OWNER_EXAMPLE.flow as FlowDocumentV1;
  for (const [id, words] of [
    ['start', /the step start starts a session through Claude Stream, which isn't used/u],
    ['find', /the step find finds a session through Claude Stream/u],
    ['wait', /the step wait waits for a session's turn to end through Claude Stream/u],
    ['free', /the step free waits for a session to be free through Claude Stream/u],
  ] as const)
    assert.throws(() => assertNeedsNoClaudeStream(example({ [id]: flow.steps[id] })), refusedOff(words), id);
  // A straight workflow's session target found by its folder, `queue-only` too: every match would end unmade.
  const { flow: _flow, ...straight } = OWNER_EXAMPLE;
  const byFolder = {
    targetId: 'acme-session',
    version: 1,
    kind: 'session',
    find: { folder: '/example/home/work/acme' },
  };
  for (const ifNone of ['start', 'queue-only'])
    assert.throws(
      () =>
        assertNeedsNoClaudeStream({
          ...straight,
          targets: [{ ...byFolder, ifNone, context: [] }],
        } as unknown as CanonicalFullRuleDocument),
      refusedOff(/the session target acme-session is found by its folder, which needs Claude Stream/u),
      ifNone,
    );
  // A flow's deliver step to the session the flow found.
  const prompt = OWNER_EXAMPLE.targets.find((target) => target.targetId === 'client-prompt');
  assert.throws(
    () => assertNeedsNoClaudeStream(example({ give: flow.steps.give }, [prompt])),
    refusedOff(/the session target client-prompt is the session the flow found, which needs Claude Stream/u),
  );
  // A session target found by lane stays allowed: its item waits in the lane for the session bound to it.
  const byLane = {
    targetId: 'david-session',
    version: 1,
    kind: 'session',
    find: { lane: 'david' },
    ifNone: 'queue-only',
  };
  assertNeedsNoClaudeStream({
    ...straight,
    targets: [{ ...byLane, context: [] }],
  } as unknown as CanonicalFullRuleDocument);
  // And so does what needs no Claude Stream: a Linear issue, a notice, a worktree, and a wait for a time.
  const issues = OWNER_EXAMPLE.targets.find((target) => target.targetId === 'client-issues');
  const later = { kind: 'wait', for: { time: { afterMs: 60_000 } }, timeoutMs: 120_000, next: {} };
  assertNeedsNoClaudeStream(
    example({ issue: flow.steps.issue, tell: flow.steps.tell, tree: flow.steps.tree, later }, [issues]),
  );
  // A start step's folder is not weighed against the roots while Claude Stream is off: it never runs, and a version
  // already on can still be narrowed. The home-folder and kept-out rules stand either way.
  const starting = example({ start: { ...flow.steps.start, in: { folder: '/example/home/work/acme' } } });
  const folderCheck = (claudeStream: 'off' | 'on', problem: 'home' | null = null) =>
    startFolderCheck({
      sessionRoots: async () => [],
      deniedFolders: () => [],
      sessionFolderProblem: async () => problem,
      claudeStream: () => claudeStream,
    });
  await folderCheck('off')(starting, {} as DatabaseSync);
  await assert.rejects(async () => folderCheck('on')(starting, {} as DatabaseSync), /cannot be checked/u);
  await assert.rejects(
    async () => folderCheck('off', 'home')(starting, {} as DatabaseSync),
    /your home folder itself/u,
  );
});

test('SWITCH-OFF: a run already at one of those steps stops there once, saying why, and asks the relay nothing', async () => {
  let asked = 0;
  const relay = async (): Promise<never> => {
    asked += 1;
    throw new Error('the relay was asked');
  };
  const deps = {
    relay,
    claudeStream: () => 'off' as const,
    sessionRoots: async () => [],
    deniedFolders: () => [],
    sessionFolderProblem: async () => null,
    laneBinding: () => null,
  };
  const stopped = { kind: 'failed', code: 'CLAUDE_STREAM_OFF' };
  const wake = { kind: 'relay', event: 'run-ended', key: 'run_1', detail: {} } as const;
  const at = (executor: StepExecutor, stepId: string) => {
    const ctx = stepContext({
      stepId,
      outputs: { give: { turn: 'run_1', session: 'sess_1' }, find: { session: 'sess_1' } },
    });
    return { run: executor.run(ctx), resume: executor.resume(ctx, wake), charged: ctx.charged };
  };
  const find = at(createFindSessionExecutor(deps), 'find');
  assert.deepEqual(await find.run, stopped);
  assert.deepEqual(await find.resume, stopped);
  const start = at(createStartSessionExecutor(deps), 'start');
  assert.deepEqual(await start.run, stopped);
  assert.deepEqual(await start.resume, stopped);
  assert.deepEqual(start.charged, [], 'no session start was charged');
  // A store that says only when a step started: none of these steps reads more of it.
  const store = { database: { prepare: () => ({ get: () => ({ started_at: null }) }) } } as never;
  const wait = createWaitExecutor({ store, cipher: {} as never, relay, claudeStream: deps.claudeStream });
  for (const stepId of ['wait', 'free']) {
    const waiting = at(wait, stepId);
    assert.deepEqual(await waiting.run, stopped, stepId);
    assert.deepEqual(await waiting.resume, stopped, stepId);
  }
  // A wait for a time is no Claude Stream's: it waits as before.
  const later = { kind: 'wait', for: { time: { afterMs: 60_000 } }, timeoutMs: 120_000, next: {} } as FlowStep;
  assert.equal((await wait.run(stepContext({ stepId: 'later', step: later }))).kind, 'wait');
  assert.equal(asked, 0, 'nothing was asked of the relay');
  // The refusal itself, wherever it meets a step, ends it at once too: it is never tried again.
  const refusing = createFindSessionExecutor({
    ...deps,
    claudeStream: undefined,
    relay: async () => {
      throw claudeStreamOff();
    },
  });
  const byLane = { kind: 'find-session', in: { lane: 'david' }, provider: 'claude', next: {} } as FlowStep;
  assert.deepEqual(await refusing.run(stepContext({ stepId: 'find', step: byLane })), stopped);
});

// Through a real owner: deliveries, the busy queue, and what the person's screens read.

const RETENTION = {
  ingestMs: 7 * DAY,
  holdMs: 7 * DAY,
  deliveryMs: 7 * DAY,
  dryrunMs: DAY,
  sseReplayMs: 7 * DAY,
  deadLetterMs: 7 * DAY,
  decisionMetadataMs: 90 * DAY,
};

const sessionTarget = (targetId: string, find: Record<string, unknown>): Record<string, unknown> => ({
  targetId,
  version: 1,
  kind: 'session',
  find,
  ifNone: 'lane' in find ? 'queue-only' : 'start',
  provider: 'claude',
});

const ruleWith = (targets: readonly Record<string, unknown>[], ruleId = RULE): Record<string, unknown> => ({
  ruleId,
  version: 1,
  source: {
    channel: 'gmail',
    accountIds: [ACCOUNT],
    options: { channel: 'gmail', labels: 'inbox', includeSpamTrash: false },
  },
  event: { type: 'gmail.message.received', version: 1 },
  condition: { path: '/subject', op: 'exists' },
  mapping: { from: { $path: '/from' }, subject: { $path: '/subject' }, messageId: { $path: '/messageId' } },
  targets,
  subscribers: [],
  judges: [],
  deliveryRateCap: 60,
  retention: targets.some(targetQueues) ? { ...RETENTION, queueMs: 7 * DAY } : RETENTION,
});

/** The person adds the targets and the workflow, approves it, and switches collection on. */
async function approveRule(harness: LaneHarness, targets: readonly Record<string, unknown>[]): Promise<void> {
  for (const target of targets) await harness.control.request('target-add', { document: target, tenant: 'events' });
  await harness.control.request('rule-create', { document: ruleWith(targets) });
  await harness.approve(1);
  const enabled = (await harness.control.request('enable-all')) as { approvalId: string };
  const challenge = (await harness.control.request('approve-challenge', { approvalId: enabled.approvalId })) as string;
  await harness.control.request('approve', { approvalId: enabled.approvalId, answer: challenge });
}

interface DeliveryState {
  readonly target_id: string;
  readonly state: string;
  readonly last_error_code: string | null;
}

function sessionDeliveries(harness: LaneHarness): readonly DeliveryState[] {
  return readDatabase(
    harness.stateDir,
    (database) =>
      database
        .prepare(
          "SELECT target_id, state, last_error_code FROM deliveries WHERE target_kind = 'session' ORDER BY rowid",
        )
        .all() as unknown as DeliveryState[],
  );
}

async function until(harness: LaneHarness, check: () => boolean, what: string, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await harness.tick();
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('SWITCH-OFF: a lane’s delivery wakes its window through the lane at once, and the screens say Claude Stream isn’t used', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = await realpath(await shortTempDir('aev-stream-off-lane-'));
  const mine = join(root, 'mine');
  const elsewhere = join(root, 'elsewhere');
  for (const folder of [mine, elsewhere]) await mkdir(folder);
  // The relay allows every folder under the root, and runs the session of the window bound to the lane.
  const relay = await new FakeRelay({ allowedRoots: [root] }).start();
  const relayHome = await relay.writeHome(root);
  try {
    await withLaneOwner(
      async (harness) => {
        const person = new EventControlClient({ stateDir: harness.stateDir, clientName: PERSON });
        await person.request('integration-set', { integration: 'agent-sessions', relayHome, allowFolders: [mine] });
        const session = relay.addSession({ cwd: DAVID.folder as string, nativeSessionId: DAVID.sessionId as string });
        // A session target found by its folder that starts one is a native session's now (design 2026-11-21 §5.1):
        // refused, while Start sessions is off, as every version that uses sessions is — never as needing Claude
        // Stream. One that never starts a session would only reach a session someone else runs there, which only
        // Claude Stream could type into: that one is still refused as needing it, before any approval.
        const byFolder = sessionTarget('acme-session', { folder: mine });
        await harness.control.request('target-add', { document: byFolder, tenant: 'events' });
        await harness.control.request('rule-create', { document: ruleWith([byFolder], 'acme-by-mail') });
        await assert.rejects(
          harness.control.request('rule-enable', { ruleId: 'acme-by-mail', version: 1 }),
          (error: unknown) => {
            assert.ok(error instanceof CommsError, String(error));
            assert.deepEqual(error.details, { reason: 'SESSIONS_OFF', step: 'acme-by-mail' });
            return true;
          },
        );
        const onlyFinds = { ...sessionTarget('acme-finds', { folder: mine }), ifNone: 'queue-only' };
        await harness.control.request('target-add', { document: onlyFinds, tenant: 'events' });
        await harness.control.request('rule-create', { document: ruleWith([onlyFinds], 'acme-finds-by-mail') });
        await assert.rejects(
          harness.control.request('rule-enable', { ruleId: 'acme-finds-by-mail', version: 1 }),
          (error: unknown) => {
            assert.ok(error instanceof CommsError, String(error));
            assert.deepEqual(error.details, OFF);
            assert.match(error.message, /acme-finds is found by its folder, which needs Claude Stream/u);
            return true;
          },
        );
        // One found by lane is approved: its item waits in the lane for the window bound to it.
        await approveRule(harness, [sessionTarget('david-session', { lane: 'david' })]);
        await bindDavid(harness, await harness.window(DAVID));
        harness.mailbox.send('To the lane, with Claude Stream off');
        await until(harness, () => sessionDeliveries(harness)[0]?.state === 'delivered', 'the lane item');
        assert.equal(sessionDeliveries(harness)[0]?.last_error_code, 'LEFT_IN_LANE');
        assert.equal(await harness.openCount(), 1, 'the bound window is woken through its lane');

        const shown = (await person.request('integration-show', { integration: 'agent-sessions' })) as {
          relay: Record<string, unknown>;
          waiting: number;
        };
        assert.deepEqual(shown.relay, {
          found: false,
          home: null,
          source: null,
          url: null,
          ready: false,
          version: null,
          allowedRoots: null,
          rootsIgnored: null,
          addFoldersLink: null,
          problem: 'CLAUDE_STREAM_OFF',
        });
        assert.equal(shown.waiting, 0);
        const listed = await person.request('relay-sessions-list', {});
        assert.deepEqual(listed, { relay: { ready: false, problem: 'CLAUDE_STREAM_OFF' }, sessions: [], more: false });
        assertB3ControlContractVectorV1({
          name: 'relay-sessions-list-off-test',
          request: { operation: 'relay-sessions-list', args: {} },
          result: JSON.parse(JSON.stringify(listed)),
        });
        for (const operation of ['relay-session-show', 'relay-session-events'])
          await assert.rejects(person.request(operation, { session: session.id }), (error: unknown) => {
            assert.ok(error instanceof CommsError, String(error));
            assert.deepEqual(error.details, OFF, operation);
            return true;
          });
        // A folder the relay would allow, but the person did not: outside, and the relay's roots are not what counts.
        assert.deepEqual(await person.request('project-folder', { path: elsewhere, tenant: 'events' }), {
          state: 'outside-roots',
          relayRoots: false,
        });
        assert.equal(relay.requests.length, 0, 'nothing was asked of the relay');
        assert.equal(relay.runs.length, 0);
      },
      { agentSessions: { homeDirectory: `${root}-no-home`, reconcileMs: 60_000, claudeStream: 'off' } },
    );
  } finally {
    await relay.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test('SWITCH-OFF: a match waiting for a busy session is let go once, to its lane or ended; a new one is never typed in', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = await realpath(await shortTempDir('aev-stream-off-busy-'));
  const folder = join(root, 'acme');
  await mkdir(folder);
  const relay = await new FakeRelay({ allowedRoots: [root] }).start();
  const relayHome = await relay.writeHome(root);
  const seams = { homeDirectory: `${root}-no-home`, reconcileMs: 60_000 };
  try {
    await withLaneOwner(
      async (harness) => {
        // First with Claude Stream on, as before this release: both sessions are busy, so both matches wait.
        const person = new EventControlClient({ stateDir: harness.stateDir, clientName: PERSON });
        await person.request('integration-set', { integration: 'agent-sessions', relayHome });
        const inFolder = relay.addSession({ cwd: folder });
        const bound = relay.addSession({ cwd: DAVID.folder as string, nativeSessionId: DAVID.sessionId as string });
        relay.startRunElsewhere(inFolder.id);
        relay.startRunElsewhere(bound.id);
        await approveRule(harness, [
          sessionTarget('acme-session', { folder }),
          sessionTarget('david-session', { lane: 'david' }),
        ]);
        await bindDavid(harness, await harness.window(DAVID));
        harness.mailbox.send('While both are busy');
        await until(
          harness,
          () =>
            sessionDeliveries(harness).length === 2 &&
            sessionDeliveries(harness).every((delivery) => delivery.last_error_code === 'SESSION_BUSY'),
          'the busy queue',
        );
        assert.equal(((await person.request('session-queue-list', {})) as { items: unknown[] }).items.length, 2);
        const runs = relay.runs.length;

        // The service starts again with Claude Stream off: what waited is let go at once, and nothing asks the relay.
        await harness.restart({ agentSessions: { ...seams, claudeStream: 'off' } });
        const asked = relay.requests.length;
        await until(
          harness,
          () => sessionDeliveries(harness).every((delivery) => delivery.state !== 'retryable'),
          'the waiting matches let go',
        );
        const [acme, david] = ['acme-session', 'david-session'].map((id) =>
          sessionDeliveries(harness).find((delivery) => delivery.target_id === id),
        );
        // The folder's target starts its own sessions, natively now (design 2026-11-21 §5.1): never the relay. With
        // Start sessions off the match ends, once, saying so.
        assert.deepEqual(
          { state: acme?.state, code: acme?.last_error_code },
          { state: 'dead-lettered', code: 'SESSIONS_OFF' },
          'a session no lane reaches is not typed into: the match ends, once, saying why',
        );
        assert.deepEqual(
          { state: david?.state, code: david?.last_error_code },
          { state: 'delivered', code: 'LEFT_IN_LANE' },
          'a lane’s match stays with its lane',
        );
        assert.equal(await harness.openCount(), 1);
        assert.deepEqual(await person.request('session-queue-list', {}), { items: [] });

        // A new match: the folder's is ended at once, never retried; the lane's goes to the lane.
        harness.mailbox.send('After the switch');
        await until(harness, () => sessionDeliveries(harness).length === 4, 'the new matches');
        await until(
          harness,
          () => sessionDeliveries(harness).every((delivery) => delivery.state !== 'queued'),
          'the new matches settled',
        );
        const settled = sessionDeliveries(harness).slice(2);
        assert.deepEqual(
          settled
            .map((delivery) => [delivery.target_id, delivery.state, delivery.last_error_code])
            .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
          [
            ['acme-session', 'dead-lettered', 'SESSIONS_OFF'],
            ['david-session', 'delivered', 'LEFT_IN_LANE'],
          ],
        );
        assert.equal(await harness.openCount(), 2);
        assert.equal(relay.requests.length, asked, 'nothing was asked of the relay once the switch was off');
        assert.equal(relay.runs.length, runs, 'nothing was typed into a session');
      },
      { agentSessions: seams },
    );
  } finally {
    await relay.stop();
    await rm(root, { recursive: true, force: true });
  }
});

const LIMITS = {
  runsPerHour: 10,
  concurrentRuns: 2,
  sessionsPerHour: 2,
  worktreesPerDay: 5,
  linearWritesPerHour: 30,
  eventsPerHour: 120,
  runMs: 259_200_000,
};

test('SWITCH-OFF: a workflow already on that starts a session can still be narrowed; any other new version is refused', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = await realpath(await shortTempDir('aev-stream-off-narrow-'));
  const folder = join(root, 'acme');
  await mkdir(folder);
  // Approved while Claude Stream set the folders: the start step's folder is inside the relay's roots, and not the
  // person's, who allowed none.
  const relay = await new FakeRelay({ allowedRoots: [root] }).start();
  const relayHome = await relay.writeHome(root);
  const seams = { homeDirectory: `${root}-no-home`, reconcileMs: 60_000 };
  const starting = (version: number, deliveryRateCap: number): Record<string, unknown> => ({
    ...rule(version, []),
    deliveryRateCap,
    flow: {
      flowVersion: 1,
      start: 'work',
      steps: { work: { kind: 'start-session', in: { folder }, provider: 'claude', mode: 'plan', next: {} } },
      limits: LIMITS,
    },
  });
  try {
    await withLaneOwner(
      async (harness) => {
        const person = new EventControlClient({ stateDir: harness.stateDir, clientName: PERSON });
        await person.request('integration-set', { integration: 'agent-sessions', relayHome });
        await harness.control.request('rule-create', { document: starting(1, 60) });
        await harness.approve(1);
        await harness.restart({ agentSessions: { ...seams, claudeStream: 'off' } });
        // A lower cap only narrows the version already on: a derived tightening, applied at once, not held back.
        await harness.control.request('rule-create', { document: starting(2, 30) });
        const narrowed = (await harness.control.request('rule-enable', { ruleId: RULE, version: 2 })) as {
          readonly derived?: boolean;
          readonly status?: string;
        };
        assert.deepEqual(
          { derived: narrowed.derived, status: narrowed.status },
          { derived: true, status: 'completed' },
        );
        const active = () =>
          readDatabase(harness.stateDir, (database) =>
            database.prepare("SELECT version FROM active_versions WHERE kind = 'rule' AND object_id = ?").get(RULE),
          ) as { version: number } | undefined;
        assert.equal(active()?.version, 2);
        // A version that is more than a narrowing asks for an approval: refused. With native sessions a start step no
        // longer needs Claude Stream, and one in a plain folder is refused for what it lacks (design 2026-11-21 §7.10).
        await harness.control.request('rule-create', { document: starting(3, 60) });
        await assert.rejects(harness.control.request('rule-enable', { ruleId: RULE, version: 3 }), (error: unknown) => {
          assert.ok(error instanceof CommsError, String(error));
          assert.deepEqual(error.details, { reason: 'NO_CHECKOUT', step: 'work' });
          assert.match(error.message, /a session works in a fresh worktree of a project’s checkout/u);
          return true;
        });
        assert.equal(active()?.version, 2);
      },
      { agentSessions: seams },
    );
  } finally {
    await relay.stop();
    await rm(root, { recursive: true, force: true });
  }
});

test('SWITCH-OFF: the event service as production starts it, with no switch given, reads no relay and drafts without it', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = await realpath(await shortTempDir('aev-stream-default-'));
  const home = join(root, 'home');
  // A relay where production looks for one by default — the Pilot app's home under the home folder — and running.
  const pilot = join(home, 'Library', 'Application Support', 'com.cueplusplus.claude-stream.pilot');
  await mkdir(pilot, { recursive: true });
  const relay = await new FakeRelay({ allowedRoots: [join(home, 'work')] }).start();
  await relay.writeHome(pilot);
  const stateDir = join(root, 'state');
  const configDir = await emptyConfigDir(root);
  // The file secret store, chosen as a test's database always chooses it: never the person's Keychain.
  const selected = await openEventDatabase({ stateDir });
  try {
    await standInSecrets(selected.database);
  } finally {
    selected.close();
  }
  const read = async () => {
    const person = new EventControlClient({ stateDir, clientName: PERSON });
    const shown = (await person.request('integration-show', { integration: 'agent-sessions' })) as {
      readonly relay: { readonly found: boolean; readonly source: string | null; readonly problem: string | null };
    };
    const brief = (await person.request('workflow-describe-brief', {
      request: { words: 'When a client writes, hand it to the session in their lane.' },
    })) as { readonly system: string };
    return { relay: shown.relay, system: brief.system };
  };
  try {
    // No `agentSessions` at all: what `agent-events run` gives the owner, but for a home of its own.
    const production = await startEventOwner({ stateDir, configDir, homeDirectory: home, tickMs: 60_000 });
    try {
      const { relay: shown, system } = await read();
      assert.deepEqual(shown, { ...shown, found: false, source: null, problem: 'CLAUDE_STREAM_OFF' });
      assert.ok(system.endsWith(DESCRIBE_GRAMMAR_NO_CLAUDE_STREAM), 'Describe it drafts in the grammar without it');
      assert.doesNotMatch(system, /find a session|start a session/u);
      assert.equal(relay.requests.length, 0, 'no relay home was read, and nothing asked of the relay');
    } finally {
      await production.stop();
    }
    // The same owner with the switch on, as only a test turns it, finds that relay and asks it: so the above would too.
    const on = await startEventOwner({
      stateDir,
      configDir,
      homeDirectory: home,
      tickMs: 60_000,
      agentSessions: { claudeStream: 'on' },
    });
    try {
      const { relay: shown, system } = await read();
      assert.deepEqual({ found: shown.found, source: shown.source }, { found: true, source: 'pilot' });
      assert.ok(system.endsWith(DESCRIBE_GRAMMAR));
      assert.ok(relay.requests.length > 0);
    } finally {
      await on.stop();
    }
  } finally {
    await relay.stop();
    await rm(root, { recursive: true, force: true });
  }
});
