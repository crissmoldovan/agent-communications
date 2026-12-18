import assert from 'node:assert/strict';
import { chmod, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { FlowStep } from '@agentcomms/events';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { NativeSessionStore } from '../src/runtime/native-sessions.ts';
import type { ProjectionCipher } from '../src/runtime/projections.ts';
import type { StepExecutor } from '../src/runtime/workflow/contracts.ts';
import { createNativeWaitExecutor } from '../src/runtime/workflow/steps/native-wait.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { stepContext } from './support/step-context.ts';

assertLoopbackSeal();

/*
 * Wait, natively (design 2026-11-21 §5.4): a started session's turn's end and its being free; a time and any other
 * session left to the wait step's own executor. A throwaway database; no program runs.
 */

const PLAIN: ProjectionCipher = {
  encrypt: async (_location: unknown, plaintext: Uint8Array) => Buffer.from(plaintext),
  decrypt: async (_location: unknown, stored: unknown) => Buffer.from(stored as Uint8Array),
} as unknown as ProjectionCipher;

const FALLBACK: StepExecutor<'wait'> = {
  kind: 'wait',
  run: async () => ({ kind: 'settled', outcome: 'elapsed', output: { for: 'time', reported: null } }),
  resume: async () => ({ kind: 'settled', outcome: 'elapsed', output: { for: 'time', reported: null } }),
};

test('a turn’s end, its reported word, a free session, and a handed-over one that is never free', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = await shortTempDir('aev-nwait-');
  await chmod(root, 0o700);
  const store = await openEventDatabase({ stateDir: join(root, 'state') });
  try {
    store.database.prepare('UPDATE workflow_settings SET native_sessions_on = 1 WHERE singleton = 1').run();
    const sessions = new NativeSessionStore(store, PLAIN);
    const made = sessions.recordSession(
      {
        runId: 'wfr_0123456789abcdefghjkmnpqrs',
        stepId: 'start',
        ruleId: 'client-asks',
        ruleVersion: 5,
        accountId: 'acme/slack',
        workspace: 'acme',
        projectId: 'acme-site',
        checkout: '/example/jo/work/acme-site',
        worktree: '/example/jo/work/acme-site-wt/ns-0123',
        worktreeKind: 'detached',
        mode: 'plan',
        threadKey: null,
        senderHash: null,
        senderVerified: false,
      },
      1,
    );
    sessions.sessionReady(made.id, { walkAll: 'w', walkGuarded: 'g', instructions: 'i' }, 1);
    sessions.recordTurn(
      {
        deliveryId: 'dlv_1',
        sessionId: made.id,
        runId: 'wfr_0123456789abcdefghjkmnpqrs',
        stepId: 'give',
        ruleId: 'client-asks',
        senderHash: null,
        report: ['done', 'needs-the-person'],
      },
      1,
    );
    const executor = createNativeWaitExecutor({ store, cipher: PLAIN, sessions }, FALLBACK);
    const turnEnd = stepContext({
      stepId: 'wait',
      outputs: { give: { delivery: 'dlv_1', session: made.id, turn: 'dlv_1', ahead: 0 } },
    });
    const waiting = await executor.run(turnEnd);
    assert.equal(waiting.kind === 'wait' && waiting.key, 'dlv_1');
    assert.ok(sessions.startTurn('dlv_1', 2));
    sessions.turnEnded(
      'dlv_1',
      {
        outcome: 'completed',
        reason: null,
        reported: 'needs-the-person',
        changed: [],
        denials: [],
        transcript: null,
        walk: null,
      },
      3,
    );
    const ended = await executor.resume(turnEnd, { kind: 'relay', event: 'run-ended', key: 'dlv_1', detail: {} });
    assert.deepEqual(ended.kind === 'settled' && [ended.outcome, ended.output.reported], [
      'needs-the-person',
      'needs-the-person',
    ]);
    const freeStep = {
      kind: 'wait',
      for: { sessionIdle: 'start' },
      timeoutMs: 60_000,
      next: {},
    } as unknown as FlowStep;
    const idle = stepContext({ stepId: 'free', step: freeStep, outputs: { start: { session: made.id } } });
    assert.equal(((await executor.run(idle)) as { outcome?: string }).outcome, 'free');
    sessions.recordTurn(
      {
        deliveryId: 'dlv_2',
        sessionId: made.id,
        runId: 'r',
        stepId: 'give',
        ruleId: 'client-asks',
        senderHash: null,
        report: null,
      },
      4,
    );
    assert.equal((await executor.run(idle)).kind, 'wait', 'a turn waiting: not free');
    assert.ok(sessions.handOver(made.id, 5));
    assert.equal(((await executor.run(idle)) as { outcome?: string }).outcome, 'timed-out', 'handed over: never free');
    // A session it did not start, and a time, are the wait step's own.
    const relay = stepContext({ stepId: 'free', step: freeStep, outputs: { start: { session: 'sess_x' } } });
    assert.equal(((await executor.run(relay)) as { outcome?: string }).outcome, 'elapsed');
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('a turn that did not complete settles failed, whatever word it holds, and its summary goes nowhere (M3)', {
  skip: WINDOWS_SKIP,
}, async () => {
  const root = await shortTempDir('aev-nwait-');
  await chmod(root, 0o700);
  const store = await openEventDatabase({ stateDir: join(root, 'state') });
  try {
    store.database.prepare('UPDATE workflow_settings SET native_sessions_on = 1 WHERE singleton = 1').run();
    const sessions = new NativeSessionStore(store, PLAIN);
    const made = sessions.recordSession(
      {
        runId: 'wfr_0123456789abcdefghjkmnpqrs',
        stepId: 'start',
        ruleId: 'client-asks',
        ruleVersion: 5,
        accountId: 'acme/slack',
        workspace: 'acme',
        projectId: 'acme-site',
        checkout: '/example/jo/work/acme-site',
        worktree: '/example/jo/work/acme-site-wt/ns-0123',
        worktreeKind: 'detached',
        mode: 'plan',
        threadKey: null,
        senderHash: null,
        senderVerified: false,
      },
      1,
    );
    sessions.sessionReady(made.id, { walkAll: 'w', walkGuarded: 'g', instructions: 'i' }, 1);
    const executor = createNativeWaitExecutor({ store, cipher: PLAIN, sessions }, FALLBACK);
    let at = 10;
    for (const [outcome, reason] of [
      ['failed', 'GUARDED_FILE_CHANGED'],
      ['failed', 'FOLDER_TOO_LARGE'],
      ['stopped', 'STOPPED_BY_YOU'],
    ] as const) {
      const id = `dlv_${outcome}_${reason.toLowerCase()}`;
      at += 10;
      sessions.recordTurn(
        {
          deliveryId: id,
          sessionId: made.id,
          runId: 'wfr_0123456789abcdefghjkmnpqrs',
          stepId: 'give',
          ruleId: 'client-asks',
          senderHash: null,
          report: ['done', 'needs-the-person'],
        },
        at,
      );
      assert.ok(sessions.startTurn(id, at + 1));
      sessions.turnEnded(
        id,
        { outcome, reason, reported: 'done', changed: [], denials: [], transcript: null, walk: null },
        at + 2,
      );
      // As a row from before this held it: the word kept on a turn that did not complete. The wait still says failed.
      store.database.prepare("UPDATE native_turns SET reported = 'done' WHERE id = ?").run(id);
      await sessions.putItem(
        { sessionId: made.id, turnId: id, content: { item: 'x', prompt: 'p', summary: 'secret-looking words' } },
        at + 3,
      );
      const step = stepContext({ stepId: 'wait', outputs: { give: { delivery: id, session: made.id, turn: id } } });
      const settled = await executor.resume(step, { kind: 'relay', event: 'run-ended', key: id, detail: {} });
      assert.equal(settled.kind === 'settled' && settled.outcome, 'failed', reason);
      assert.equal(settled.kind === 'settled' && settled.output.reported, null, reason);
    }
  } finally {
    store.close();
    await rm(root, { recursive: true, force: true });
  }
});
