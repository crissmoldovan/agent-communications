import assert from 'node:assert/strict';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadKeyringModule } from '@agentcomms/core';
import { startEventOwner } from '../src/runtime/owner.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { openEventSecretStore } from '../src/store/event-secrets.ts';
import { emptyConfigDir } from './support/config-dir.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { noRealHome } from './support/temp-home.ts';

/*
 * The keychain guard in the event service (2026-11-20): its tests had written 185 master keys into the person's real
 * login Keychain, each from an owner whose database had chosen no secret store, so it took the system keychain, its
 * default. Every owner a test starts through `noRealHome` now has its database choose the file store, under the test's
 * own state folder; and under the test preload an event secret store left to the keychain is refused before any key is
 * made. Every refusal this file causes on purpose is taken back from the count the preload reads at exit.
 */

const ATTEMPTS = Symbol.for('agentcomms.test.keychain-attempts.v1');
const STACKS = Symbol.for('agentcomms.test.keychain-stacks.v1');

function taken(): string[] {
  const store = globalThis as unknown as Record<symbol, string[] | undefined>;
  store[STACKS]?.splice(0);
  return store[ATTEMPTS]?.splice(0) ?? [];
}

/** The secret store the database at `stateDir` has chosen, read on a connection of its own. */
async function chosenStore(stateDir: string): Promise<{ value: string } | undefined> {
  const opened = await openEventDatabase({ stateDir });
  try {
    return opened.database.prepare("SELECT value FROM meta WHERE key = 'event_secret_store'").get() as
      | { value: string }
      | undefined;
  } finally {
    opened.close();
  }
}

test('KEYCHAIN: an owner a test starts keeps its master key in the file store, under the test’s own state folder', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-keychain-file-');
  try {
    const owner = await startEventOwner({
      ...noRealHome(stateDir),
      stateDir,
      configDir: await emptyConfigDir(stateDir),
      tickMs: 60_000,
    });
    await owner.stop();
    assert.deepEqual({ ...(await chosenStore(stateDir)) }, { value: 'file' });
    // Opened with nothing handed in, as the owner opens it: the database's own choice, so a master key is a file.
    const opened = await openEventDatabase({ stateDir });
    try {
      const secrets = await openEventSecretStore({
        database: opened.database,
        paths: opened.paths,
        configDir: join(stateDir, 'config'),
      });
      assert.equal(secrets.kind, 'file');
      await secrets.currentMaster();
      assert.ok(opened.paths.secretsDir.startsWith(stateDir), opened.paths.secretsDir);
      assert.equal((await readdir(opened.paths.secretsDir)).length, 1);
    } finally {
      opened.close();
    }
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
  assert.deepEqual(taken(), []);
});

test('KEYCHAIN: an event secret store left to its default, the system keychain, is refused before any key is made', {
  skip: WINDOWS_SKIP,
}, async () => {
  // The stand-in first: without the preload this test would reach the keychain, so it goes no further.
  const keyring = await loadKeyringModule();
  assert.equal(
    (keyring as unknown as { refusedByTestPreload?: unknown } | null)?.refusedByTestPreload,
    true,
    'the test preload hands out its refusing stand-in, never the native keyring',
  );
  const stateDir = await shortTempDir('aev-keychain-default-');
  try {
    const opened = await openEventDatabase({ stateDir });
    try {
      const secrets = await openEventSecretStore({
        database: opened.database,
        paths: opened.paths,
        configDir: join(stateDir, 'config'),
      });
      assert.equal(secrets.kind, 'keychain', 'the keychain is the default');
      await assert.rejects(secrets.currentMaster(), (error: unknown) => {
        assert.ok(error instanceof Error, String(error));
        assert.match(
          error.message,
          /^keychain guard: under test, a keychain entry for "agent-communications" would have reached the system keychain: tests must use the file secret store or a stub keyring$/u,
        );
        return true;
      });
      const masters = opened.database.prepare('SELECT COUNT(*) AS count FROM event_secret_masters').get() as {
        count: number;
      };
      assert.equal(masters.count, 0, 'no master key was made');
    } finally {
      opened.close();
    }
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
  assert.deepEqual(taken(), ['a keychain entry for "agent-communications"']);
});
