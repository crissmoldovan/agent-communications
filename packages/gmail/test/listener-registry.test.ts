import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listenerStopFile } from '../src/auth/flows.ts';
import {
  LISTENER_REGISTRY_ENV,
  LISTENER_TEST_FILE_ENV,
  LISTENER_TEST_NAME_ENV,
  liveRegisteredListeners,
  stopRegisteredListeners,
} from './support/detached-listeners.ts';

test('the Gmail listener preload registers a spawned oauth-listen process while it is alive', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-gmail-listener-registry-'));
  const registry = join(directory, 'listeners.jsonl');
  const previousRegistry = process.env[LISTENER_REGISTRY_ENV];
  const previousTestFile = process.env[LISTENER_TEST_FILE_ENV];
  const previousTestName = process.env[LISTENER_TEST_NAME_ENV];
  process.env[LISTENER_REGISTRY_ENV] = registry;
  process.env[LISTENER_TEST_FILE_ENV] = 'test/listener-registry.test.ts';
  process.env[LISTENER_TEST_NAME_ENV] = 'records listener provenance';
  const preload = new URL('./support/detached-listener-preload.ts', import.meta.url).href;
  const stateDir = join(directory, 'state');
  const flowId = 'fl_RegistryTestAAAAAAAAAA';
  const stopFile = listenerStopFile(stateDir, flowId);
  await mkdir(join(stateDir, 'flows'), { recursive: true });
  /*
   * A stand-in for the listener: it ends itself on its flow's stop file, through core's watch, as the product's does,
   * and has nothing else to do. The registry records where that stop file is, and stopping asks through it.
   */
  const standIn = `
    import { watchForStop } from '@agentcomms/core';
    const watch = watchForStop({ stopFile: ${JSON.stringify(stopFile)} });
    const up = setInterval(() => undefined, 1000);
    await watch.asked;
    clearInterval(up);
  `;
  const child = spawn(
    process.execPath,
    [
      '--experimental-strip-types',
      '--disable-warning=ExperimentalWarning',
      '--import',
      preload,
      '--input-type=module',
      '--eval',
      standIn,
      'oauth-listen',
      flowId,
    ],
    {
      env: {
        ...process.env,
        AGENT_COMMS_STATE_DIR: stateDir,
        [LISTENER_REGISTRY_ENV]: registry,
        [LISTENER_TEST_FILE_ENV]: 'test/listener-registry.test.ts',
        [LISTENER_TEST_NAME_ENV]: 'records listener provenance',
      },
      stdio: 'ignore',
    },
  );
  try {
    let live = await liveRegisteredListeners();
    for (let waited = 0; live.length === 0 && waited < 5_000; waited += 25) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      live = await liveRegisteredListeners();
    }
    assert.deepEqual(
      live,
      [
        {
          pid: child.pid,
          flowId,
          testFile: 'test/listener-registry.test.ts',
          testName: 'records listener provenance',
          stopFile,
        },
      ],
      'the preload must record the live listener PID, its flow id and its flow’s stop file',
    );
  } finally {
    // By PID and flow only, as the harness names one: the stop file is found in the registry.
    await stopRegisteredListeners(child.pid === undefined ? [] : [{ pid: child.pid, flowId }]);
    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) resolve();
      else child.once('exit', () => resolve());
    });
    await rm(directory, { recursive: true, force: true });
    if (previousRegistry === undefined) delete process.env[LISTENER_REGISTRY_ENV];
    else process.env[LISTENER_REGISTRY_ENV] = previousRegistry;
    if (previousTestFile === undefined) delete process.env[LISTENER_TEST_FILE_ENV];
    else process.env[LISTENER_TEST_FILE_ENV] = previousTestFile;
    if (previousTestName === undefined) delete process.env[LISTENER_TEST_NAME_ENV];
    else process.env[LISTENER_TEST_NAME_ENV] = previousTestName;
  }
});

test('a recorded listener PID that another process now holds is neither a leak nor ever stopped', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-gmail-listener-reuse-'));
  const registry = join(directory, 'listeners.jsonl');
  const previousRegistry = process.env[LISTENER_REGISTRY_ENV];
  process.env[LISTENER_REGISTRY_ENV] = registry;
  // Not a listener: what holds a finished listener's PID once Windows has handed it on.
  const other = spawn(process.execPath, ['--eval', 'setInterval(() => undefined, 1000)'], { stdio: 'ignore' });
  try {
    assert.ok(other.pid !== undefined, 'the stand-in process started');
    const entry = {
      pid: other.pid,
      flowId: 'flow_reused_pid',
      testFile: 'test/listener-registry.test.ts',
      testName: 'a reused PID',
    };
    await writeFile(registry, `${JSON.stringify(entry)}\n`);
    assert.deepEqual(await liveRegisteredListeners(), [], 'a PID running something else is not a live listener');
    await stopRegisteredListeners([entry]);
    assert.equal(other.exitCode, null, 'the process that holds the PID now is not stopped in the listener’s name');
    assert.equal(other.signalCode, null, 'and is sent no signal');
  } finally {
    other.kill();
    await new Promise<void>((resolve) => {
      if (other.exitCode !== null || other.signalCode !== null) resolve();
      else other.once('exit', () => resolve());
    });
    await rm(directory, { recursive: true, force: true });
    if (previousRegistry === undefined) delete process.env[LISTENER_REGISTRY_ENV];
    else process.env[LISTENER_REGISTRY_ENV] = previousRegistry;
  }
});
