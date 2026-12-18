import assert from 'node:assert/strict';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { askToStop } from '@agentcomms/core';
import { listenerStopFile, type OAuthFlow } from '../src/auth/flows.ts';
import { GmailContext } from '../src/context.ts';
import { clientAdd } from '../src/operations/clients.ts';
import { runOauthListener } from '../src/operations/oauth-listen.ts';
import { finishSignIn, startSignIn } from '../src/operations/signin.ts';
import { newHarness, TEST_CLIENT_ID, TEST_CLIENT_SECRET, tempDir } from './support/harness.ts';

/*
 * The sign-in's detached listener ends itself: on its flow's stop file, when its flow is gone, or at the flow's end. It
 * is never sent a signal (the owner's decision, 2026-11-28): the pid a flow file holds is only a number by then.
 *
 * These run the listener in this process, as the detached one runs it, so its pid is this process's own: the code before
 * this change never signalled its own pid, and nothing here sends a signal either way.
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

/**
 * A flow, as `startSignIn` writes it, and its listener running here: once it has its port, the flow names it. Each
 * lasts seconds, not ten minutes, so a listener that does not end when asked still ends, and the file with it.
 */
async function listening(options: { expiresInMs?: number } = { expiresInMs: 8_000 }) {
  const harness = await newHarness();
  const context = new GmailContext({ core: harness.core, env: harness.env });
  let flow: OAuthFlow = await context.flows.create({
    mode: 'add',
    alias: 'work',
    clientName: 'default',
    tier: 'organize',
    contacts: true,
    scopes: ['openid'],
    state: 'state-of-this-flow',
    codeVerifier: 'verifier-of-this-flow',
    redirectUri: '',
    port: 0,
    expect: {},
  });
  const record = join(context.flows.directory, `${flow.flowId}.json`);
  flow = { ...flow, expiresAt: new Date(Date.now() + (options.expiresInMs ?? 8_000)).toISOString() };
  await writeFile(record, `${JSON.stringify(flow, null, 2)}\n`, { mode: 0o600 });
  const ended = runOauthListener(context, flow.flowId).then(() => 'ended' as const);
  void ended.catch(() => undefined);
  let ready = await context.flows.get(flow.flowId);
  for (let waited = 0; ready.port === 0 && waited < 5_000; waited += 20) {
    await new Promise((settle) => setTimeout(settle, 20));
    ready = await context.flows.get(flow.flowId);
  }
  assert.ok(ready.port > 0, 'the listener took a port');
  return { harness, context, flow: ready, ended };
}

/** Whether something still answers at `url`. */
async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2_000) });
    return true;
  } catch {
    return false;
  }
}

test('the listener ends itself once its stop file is there, lets go of its port, and leaves the flow alone', async () => {
  const { harness, context, flow, ended } = await listening();
  assert.equal(await within(ended, 300), 'waiting', 'it waits for the browser');
  assert.equal(await answers(flow.redirectUri), true);
  await askToStop(listenerStopFile(harness.core.paths.stateDir, flow.flowId));
  assert.equal(await within(ended, 2_000), 'ended', 'ended within two seconds of being asked');
  assert.equal(await answers(flow.redirectUri), false, 'its port is free');
  // The flow is whoever asked's to finish or discard: the listener wrote no outcome and removed nothing.
  assert.equal(await context.flows.readOutcome(flow.flowId), null);
  assert.equal((await context.flows.get(flow.flowId)).flowId, flow.flowId);
  await context.flows.discard(flow.flowId);
  assert.deepEqual(await readdir(context.flows.directory), [], 'discarding takes the stop file too');
});

test('the listener ends itself once its flow is discarded', async () => {
  const { context, flow, ended } = await listening();
  await context.flows.discard(flow.flowId);
  assert.equal(await within(ended, 2_000), 'ended');
  assert.equal(await answers(flow.redirectUri), false);
});

test('the listener ends itself at its flow’s end, with nobody asking', async () => {
  const { context, flow, ended } = await listening({ expiresInMs: 1_500 });
  assert.equal(await within(ended, 4_000), 'ended');
  assert.equal(await answers(flow.redirectUri), false);
  assert.equal(await context.flows.readOutcome(flow.flowId), null, 'nothing came back, so nothing is written');
});

test('a finish asks the listener to end, even one that failed: its port is free within two seconds', async () => {
  const { context, flow, ended } = await listening();
  // An address pasted back, as on a machine with no browser: the listener never sees it, so it is still waiting. The
  // code is one Google never gave, so the finish fails after it has claimed the sign-in.
  const pasted = new URL(flow.redirectUri);
  pasted.searchParams.set('state', flow.state);
  pasted.searchParams.set('code', 'a-code-google-never-gave');
  await assert.rejects(finishSignIn(context, { flowId: flow.flowId, url: pasted.href }));
  assert.equal(await within(ended, 2_000), 'ended');
  assert.equal(await answers(flow.redirectUri), false);
  assert.deepEqual(await readdir(context.flows.directory), [], 'nothing of the sign-in is left');
});

/** Whether a process with this id is there: signal 0, which sends nothing. */
function there(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('a finish ends the detached listener, which frees its port within two seconds', async () => {
  const harness = await newHarness({ accounts: [{ sub: 'sub-1', email: 'jo@example.test' }] });
  const context = new GmailContext({ core: harness.core, env: harness.env });
  const secrets = join(tempDir(), 'client_secret.json');
  await writeFile(
    secrets,
    JSON.stringify({ installed: { client_id: TEST_CLIENT_ID, client_secret: TEST_CLIENT_SECRET, project_id: 'proj' } }),
  );
  await clientAdd(context, { path: secrets, store: 'file' });
  const started = await startSignIn(context, {
    mode: 'add',
    alias: 'work',
    listenerCommand: {
      command: process.execPath,
      args: [
        '--experimental-strip-types',
        '--disable-warning=ExperimentalWarning',
        fileURLToPath(new URL('../src/cli.ts', import.meta.url)),
      ],
    },
  });
  const pid = (await context.flows.get(started.flowId)).listenerPid;
  assert.ok(pid !== undefined && there(pid), 'the detached listener runs');
  assert.equal(await answers(started.redirectUri), true);
  // Pasted back: the listener never sees the browser, so only the finish can end it before its ten minutes.
  const result = await finishSignIn(context, { flowId: started.flowId, url: harness.google.consent(started.authUrl) });
  assert.equal(result.inbox.email, 'jo@example.test');
  const deadline = Date.now() + 2_000;
  while (there(pid) && Date.now() < deadline) await new Promise((settle) => setTimeout(settle, 25));
  assert.equal(there(pid), false, 'the listener ended itself');
  assert.equal(await answers(started.redirectUri), false, 'its port is free');
  assert.deepEqual(await readdir(context.flows.directory), []);
});

test('the stop file is the flow’s own, beside its record, and refuses what is not a flow id', async () => {
  const harness = await newHarness();
  const context = new GmailContext({ core: harness.core, env: harness.env });
  const flowId = 'fl_AAAAAAAAAAAAAAAAAAAAAA';
  assert.equal(listenerStopFile(harness.core.paths.stateDir, flowId), join(context.flows.directory, `${flowId}.stop`));
  assert.throws(() => listenerStopFile(harness.core.paths.stateDir, '../fl_AAAAAAAAAAAAAAAAAAAAAA'));
});
