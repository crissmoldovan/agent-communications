import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { createDeliverExecutor, SUMMARY_HELD_POLL_MS } from '../src/runtime/workflow/steps/deliver.ts';
import type { EventDatabase } from '../src/store/database.ts';
import { STEP_CONTEXT_NOW, stepContext } from './support/step-context.ts';

assertLoopbackSeal();

/*
 * The summary check where a summary leaves (native sessions design 2026-11-21 §5.3): the owner's example closes its
 * Linear issue with the session's summary as the comment, so that deliver step asks the hold first. The store's own
 * gate (secret patterns, release, drop) is tried in native-sessions-store.test.ts.
 */

const OUTPUTS = {
  issue: {
    delivery: 'd-1',
    issue: { id: 'i-1', identifier: 'ACME-1', url: 'https://linear.app/example/issue/ACME-1' },
  },
};

test('a held summary keeps the step waiting as Needs you; a released or clean one goes on', async () => {
  const asked: string[][] = [];
  let answer: 'send' | 'held' | 'dropped' = 'held';
  const executor = createDeliverExecutor({
    store: {} as EventDatabase,
    summaryHold: async (_ctx, waits) => {
      asked.push([...waits]);
      return answer;
    },
  });
  const ctx = stepContext({ stepId: 'note', outputs: OUTPUTS });
  const held = await executor.run(ctx);
  assert.deepEqual(held, {
    kind: 'wait',
    wait: 'time',
    key: null,
    wakeAt: STEP_CONTEXT_NOW + SUMMARY_HELD_POLL_MS,
    output: { held: 'SUMMARY_HELD' },
  });
  assert.deepEqual(asked, [['wait']], 'the summary of the wait step the comment names');
  answer = 'send';
  assert.equal((await executor.resume(ctx, { kind: 'time' })).kind, 'deliver');
  answer = 'dropped';
  assert.equal((await executor.run(ctx)).kind, 'deliver', 'dropped: it goes, empty');
  // A deliver step whose target carries no summary never asks.
  asked.length = 0;
  await executor.run(stepContext({ stepId: 'issue', outputs: OUTPUTS }));
  assert.deepEqual(asked, []);
});
