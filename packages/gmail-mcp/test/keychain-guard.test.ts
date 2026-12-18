import { test } from 'node:test';
import { assertKeychainRefused } from '../../../test/helpers/keychain-guard-check.mjs';

/*
 * The keychain guard (2026-11-21): this package's tests run under the test preload, so the keyring it would load (its
 * optional `@napi-rs/keyring`) is the preload's refusing stand-in and no test here can reach the system keychain. Fails
 * if the test script stops loading it.
 */

test('KEYCHAIN: this package’s test run loads the test preload, and the keyring it would load is its refusing stand-in', async () => {
  await assertKeychainRefused(() => import('@napi-rs/keyring'));
});
