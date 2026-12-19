import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { askToStop } from '@agentcomms/core';
import { listenerStopFile, newFlowId, type SlackFlow } from '../src/auth/flow.ts';
import { finishSignIn, runSignInListener, startSignIn } from '../src/operations/signin.ts';
import { newHarness, TEST_CLIENT_ID } from './support/harness.ts';
import { fetchListener, LISTENER_COMMAND, running, stopListeners } from './support/listener.ts';

/*
 * The sign-in's detached listener ends itself: on its flow's stop file, when its flow is gone, or at the flow's end. It
 * is never sent a signal (the owner's decision, 2026-11-28): the pid a flow file holds is only a number by then.
 *
 * Most of these run the listener in this process, as the detached one runs it, so the pid it records is this process's
 * own: the code before this change never signalled its own pid, and nothing here sends a signal either way.
 */

/** Whether `promise` settles within `ms`: its value, or `'waiting'`. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | 'waiting'> {
  let timer: NodeJS.Timeout | undefined;
  const waiting = new Promise<'waiting'>((settle) => {
    timer = setTimeout(() => settle('waiting'), ms);
  });
  try {
    return await Promise.race([promise, waiting]);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether something still answers at `url`. */
async function answers(url: string): Promise<boolean> {
  try {
    await fetchListener(url, { signal: AbortSignal.timeout(2_000) });
    return true;
  } catch {
    return false;
  }
}

/**
 * A flow, as `startSignIn` saves it, and its listener running here, on a port of its own: once it has bound, the flow
 * names its address. Each lasts seconds, not ten minutes, so a listener that does not end when asked still ends.
 */
let nextManifestPort = 49_910;
async function listening(expiresInMs = 8_000) {
  const harness = await newHarness();
  const context = harness.context();
  const now = Date.now();
  // The app's manifest port, as a sign-in records it; the harness has the listener bind any free one instead.
  const port = nextManifestPort++;
  const flow: SlackFlow = {
    flowId: newFlowId(),
    alias: 'acme',
    clientId: TEST_CLIENT_ID,
    mode: 'read',
    state: 'state-of-this-flow',
    verifier: 'verifier-of-this-flow',
    port,
    redirectUrl: `http://localhost:${port}/slack/callback`,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + expiresInMs).toISOString(),
  };
  await context.flows.save(flow);
  const ended = runSignInListener(context, flow.flowId).then(() => 'ended' as const);
  void ended.catch(() => undefined);
  // `peek`, not `get`: on Windows a read that meets the listener replacing the record fails for a moment, and `get`
  // reads that as no flow at all. The last good read stands until the next one.
  let ready = flow;
  for (let waited = 0; ready.listenerPid === undefined && waited < 5_000; waited += 20) {
    await new Promise((settle) => setTimeout(settle, 20));
    ready = (await context.flows.peek(flow.flowId)) ?? ready;
  }
  assert.ok(ready.listenerPid !== undefined, 'the listener took a port');
  return { harness, context, flow: ready, ended };
}

test('the listener ends itself once its stop file is there, lets go of its port, and leaves the flow alone', async () => {
  const { harness, context, flow, ended } = await listening();
  assert.equal(await within(ended, 300), 'waiting', 'it waits for the browser');
  assert.equal(await answers(flow.redirectUrl), true);
  await askToStop(listenerStopFile(harness.core.paths.stateDir, flow.flowId));
  assert.equal(await within(ended, 2_000), 'ended', 'ended within two seconds of being asked');
  assert.equal(await answers(flow.redirectUrl), false, 'its port is free');
  // The flow is whoever asked's to finish or discard: the listener wrote no outcome and removed nothing.
  assert.equal(await context.flows.readOutcome(flow.flowId), null);
  assert.equal((await context.flows.get(flow.flowId)).flowId, flow.flowId);
  await context.flows.discard(flow.flowId);
  assert.deepEqual(
    (await readdir(join(harness.core.paths.stateDir, 'slack', 'flows'))).filter((name) => name.startsWith(flow.flowId)),
    [],
    'discarding takes the stop file too',
  );
});

test('the listener ends itself once its flow is discarded', async () => {
  const { context, flow, ended } = await listening();
  await context.flows.discard(flow.flowId);
  assert.equal(await within(ended, 2_000), 'ended');
  assert.equal(await answers(flow.redirectUrl), false);
});

test('the listener ends itself at its flow’s end, with nobody asking, and ends the flow', async () => {
  const { context, flow, ended } = await listening(1_500);
  assert.equal(await within(ended, 4_000), 'ended');
  assert.equal(await answers(flow.redirectUrl), false);
  assert.equal(await context.flows.peek(flow.flowId), null);
});

test('a finish asks the listener to end: its port is free within two seconds', async () => {
  const { harness, context, flow, ended } = await listening();
  // An address pasted back, as on a machine with no browser: the listener never sees it, so it is still waiting.
  const pasted = new URL(flow.redirectUrl);
  pasted.searchParams.set('state', flow.state);
  pasted.searchParams.set('code', 'fake-code');
  const view = await finishSignIn(context, { flowId: flow.flowId, url: pasted.href });
  assert.equal(view.alias, 'acme');
  assert.equal(await within(ended, 2_000), 'ended');
  assert.equal(await answers(flow.redirectUrl), false);
  assert.deepEqual(
    (await readdir(join(harness.core.paths.stateDir, 'slack', 'flows'))).filter((name) => name.startsWith(flow.flowId)),
    [],
    'nothing of the sign-in is left',
  );
});

test('a finish ends the detached listener, which frees its port within two seconds', async (t) => {
  const harness = await newHarness();
  const context = harness.context();
  const started = await startSignIn(context, {
    mode: 'read',
    alias: 'acme',
    clientId: TEST_CLIENT_ID,
    port: 49_900,
    listenerCommand: LISTENER_COMMAND,
  });
  const flow = await context.flows.get(started.flowId);
  const pid = flow.listenerPid;
  assert.ok(pid !== undefined && running(pid), 'the detached listener runs');
  t.after(() => stopListeners([pid]));
  assert.equal(await answers(flow.redirectUrl), true);
  // Pasted back: the listener never sees the browser, so only the finish can end it before its ten minutes.
  const pasted = new URL(flow.redirectUrl);
  pasted.searchParams.set('state', flow.state);
  pasted.searchParams.set('code', 'fake-code');
  await finishSignIn(context, { flowId: flow.flowId, url: pasted.href });
  const deadline = Date.now() + 2_000;
  while (running(pid) && Date.now() < deadline) await new Promise((settle) => setTimeout(settle, 25));
  assert.equal(running(pid), false, 'the listener ended itself');
  assert.equal(await answers(flow.redirectUrl), false, 'its port is free');
});

test('the stop file is the flow’s own, beside its record, and refuses what is not a flow id', async () => {
  const harness = await newHarness();
  const flowId = newFlowId();
  assert.equal(
    listenerStopFile(harness.core.paths.stateDir, flowId),
    join(harness.core.paths.stateDir, 'slack', 'flows', `${flowId}.stop`),
  );
  assert.throws(() => listenerStopFile(harness.core.paths.stateDir, `../${flowId}`));
});
