import { test } from 'node:test';
import { loadKeyringModule } from '@agentcomms/core';
import { assertKeychainRefused } from '../../../test/helpers/keychain-guard-check.mjs';

/*
 * The keychain guard (2026-11-21): this package's tests run under the test preload, so the keyring core loads for them is
 * its refusing stand-in and no test here can reach the system keychain. Fails if the test script stops loading it.
 */

test('KEYCHAIN: this package’s test run loads the test preload, and the keyring core would load is its refusing stand-in', async () => {
  await assertKeychainRefused(loadKeyringModule);
});
