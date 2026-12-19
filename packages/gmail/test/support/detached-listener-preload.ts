import { appendFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { LISTENER_REGISTRY_ENV, LISTENER_TEST_FILE_ENV, LISTENER_TEST_NAME_ENV } from './detached-listeners.ts';

const command = process.argv.indexOf('oauth-listen');
if (command !== -1) {
  const registry = process.env[LISTENER_REGISTRY_ENV];
  const testFile = process.env[LISTENER_TEST_FILE_ENV];
  const testName = process.env[LISTENER_TEST_NAME_ENV];
  const flowId = process.argv[command + 1];
  if (!registry) throw new Error(`${LISTENER_REGISTRY_ENV} is missing from a Gmail test listener`);
  if (!testFile) throw new Error(`${LISTENER_TEST_FILE_ENV} is missing from a Gmail test listener`);
  if (!testName) throw new Error(`${LISTENER_TEST_NAME_ENV} is missing from a Gmail test listener`);
  if (!flowId) throw new Error('the Gmail test listener has no flow id');
  /*
   * The stop file the product's own listener watches (`listenerStopFile`), recorded so a test can ask through it, as
   * the product does: a test never signals a listener on the owner's Mac (owner's rule, 2026-11-27). Loaded here, not at
   * the top: every process of the suite runs this preload, and only a listener needs it.
   */
  const stateDir = process.env.AGENT_COMMS_STATE_DIR;
  let stopFile: string | undefined;
  if (stateDir) {
    const { listenerStopFile } = await import('../../src/auth/flows.ts');
    try {
      stopFile = listenerStopFile(stateDir, flowId);
    } catch {
      // Not a flow id: a stand-in's, which has no stop file of the product's.
    }
  }
  appendFileSync(
    registry,
    `${JSON.stringify({ pid: process.pid, flowId, testFile, testName, ...(stopFile ? { stopFile } : {}) })}\n`,
    { encoding: 'utf8' },
  );
  // A listener whose suite has gone ends: the run's registry folder removed means nobody is coming back for it. Never
  // the reason a listener stays up, nor how a test stops one: that is the product's stop file.
  const folder = dirname(registry);
  setInterval(() => {
    if (!existsSync(folder)) process.exit(0);
  }, 100).unref();
}
