/*
 * The keychain guard, checked from inside a package's own test run (2026-11-21). Core's and the event service's test
 * runs loaded the test preload, whose keychain guard swaps `@napi-rs/keyring` for a refusing stand-in; Gmail's, Slack's,
 * Resend's, WhatsApp's and the Gmail server's did not, so a test of theirs that opened the default store could reach the
 * person's real login Keychain. Each of those packages now loads it — the loopback seal's preload, or for Slack, whose
 * sign-in listens on `localhost`, the keychain guard's own — and runs this. It fails the run when neither preload is on
 * the process's own command line, the only place the guard is armed from, or when the keyring the package would load
 * is anything but the stand-in, and it proves an entry made with it is refused before any call. The refusal it causes
 * on purpose is taken back from the count the preload reads at exit.
 */

const ATTEMPTS = Symbol.for('agentcomms.test.keychain-attempts.v1');
const STACKS = Symbol.for('agentcomms.test.keychain-stacks.v1');
const GUARD =
  /^keychain guard: under test, .+ would have reached the system keychain: tests must use the file secret store or a stub keyring$/u;

/**
 * Throws unless this process runs under the test preload and `load` gives its refusing stand-in, never the native
 * keyring. `load` is how the package reaches the keyring: core's `loadKeyringModule`, or the package's own import.
 * A platform with no keyring package at all gives null, and has no keychain to reach.
 */
export async function assertKeychainRefused(load) {
  const armed = process.execArgv.some(
    (argument) => argument.includes('loopback-seal-preload.mjs') || argument.includes('keychain-guard-preload.mjs'),
  );
  if (!armed) {
    throw new Error(
      'this test run loads neither test/helpers/loopback-seal-preload.mjs nor keychain-guard-preload.mjs, so its keychain guard is off: add --import to the package’s test script',
    );
  }
  let module;
  try {
    module = await load();
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') return;
    throw error;
  }
  if (module === null || module === undefined) return;
  if (module.refusedByTestPreload !== true) {
    throw new Error('the keyring this test run loads is the native one: it could reach the system keychain');
  }
  let refusal;
  try {
    new module.AsyncEntry('agent-communications', 'guard:package');
  } catch (error) {
    refusal = error;
  } finally {
    globalThis[STACKS]?.splice(0);
    globalThis[ATTEMPTS]?.splice(0);
  }
  if (!(refusal instanceof Error) || !GUARD.test(refusal.message)) {
    throw new Error(`an entry made with the stand-in was not refused: ${String(refusal?.message ?? refusal)}`);
  }
}
