import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openCore } from '../src/core.ts';
import { CommsError } from '../src/errors.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import { type KeyringModule, loadKeyringModule, openSecretStore, probeKeychain } from '../src/secrets.ts';
import { CHILD_NODE_FLAGS, TEST_PRELOAD } from './helpers/cli-child.ts';
import { coreHandoffs } from './helpers/handoffs.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * The keychain guard (2026-11-20): the event service's tests had written 185 master keys, and three other items, into
 * the person's real login Keychain. Under the test preload `@napi-rs/keyring` — what every keychain store here is made
 * over — is a stand-in whose entries refuse as they are made, and a refusal swallowed fails the process at exit.
 *
 * Each test first proves the stand-in is what was loaded, and goes no further if it is not: this file can never reach
 * the keychain itself. Every refusal it causes on purpose is taken back from the count the preload reads at exit.
 */

const ATTEMPTS = Symbol.for('agentcomms.test.keychain-attempts.v1');
const STACKS = Symbol.for('agentcomms.test.keychain-stacks.v1');
const PRELOAD = fileURLToPath(new URL('../../../test/helpers/loopback-seal-preload.mjs', import.meta.url));
const SECRETS = fileURLToPath(new URL('../src/secrets.ts', import.meta.url));
const ENTRY = 'a keychain entry for "agent-communications"';
/** Core's own handoffs, as `openCore({ caller })` hands its stores: a refusal that names a command needs them. */
const HANDOFFS = coreHandoffs({
  configDir: '/pins/config',
  stateDir: '/pins/state',
  dataDir: '/pins/data',
  secretsDir: '/pins/secrets',
  downloadsDir: '/pins/downloads',
});

/** Takes back the refusals this test caused on purpose, so the preload's exit check sees only the ones nobody meant. */
function taken(): string[] {
  const store = globalThis as unknown as Record<symbol, string[] | undefined>;
  store[STACKS]?.splice(0);
  return store[ATTEMPTS]?.splice(0) ?? [];
}

/** The keyring core loads, after checking it is the preload's stand-in rather than the native module. */
async function standIn(): Promise<KeyringModule> {
  const module = await loadKeyringModule();
  assert.ok(module !== null, 'the keyring module resolves under the preload');
  assert.equal(
    (module as unknown as { refusedByTestPreload?: unknown }).refusedByTestPreload,
    true,
    'the test preload hands out its refusing stand-in, never the native keyring',
  );
  return module;
}

const GUARD =
  /^keychain guard: under test, .+ would have reached the system keychain: tests must use the file secret store or a stub keyring$/u;

/** A write or a delete: the guard's refusal, as it is. */
const refused = (error: unknown) => {
  assert.ok(error instanceof Error, String(error));
  assert.match(error.message, GUARD);
  return true;
};

/**
 * A read: the store makes its entry inside its own asynchronous call, so the refusal reaches the caller as the store's
 * own "the keychain refused", with the guard's refusal as its cause.
 */
const readRefused = (error: unknown) => {
  assert.ok(error instanceof CommsError, String(error));
  assert.equal(error.code, 'SECRET_STORE_UNAVAILABLE');
  return refused(error.cause);
};

test('KEYCHAIN: under the test preload the keyring is a stand-in, and an entry made with it is refused', async () => {
  const keyring = await standIn();
  assert.throws(() => new keyring.AsyncEntry('agent-communications', 'guard:ref'), refused);
  assert.deepEqual(taken(), [ENTRY]);
});

test('KEYCHAIN: core’s keychain store, opened as production opens it, is refused before it reads or writes', async () => {
  await standIn();
  const store = await openSecretStore('keychain', { secretsDir: tempDir(), namespace: 'guard', handoffs: HANDOFFS });
  assert.equal(store.kind, 'keychain');
  await assert.rejects(store.get('client:default:secret'), readRefused);
  await assert.rejects(store.set('client:default:secret', 'not-a-secret'), refused);
  await assert.rejects(store.delete('client:default:secret'), refused);
  assert.deepEqual(taken(), [ENTRY, ENTRY, ENTRY]);
});

test('KEYCHAIN: a configuration that has chosen no store opens the keychain, and that is refused; so is the doctor’s probe', async () => {
  await standIn();
  const home = tempDir('comms-keychain-guard-');
  const core = openCore({ env: { AGENT_COMMS_CONFIG_DIR: home, HOME: home, USERPROFILE: home }, caller: CORE_CALLER });
  const secrets = await core.secrets();
  assert.equal(secrets.kind, 'keychain', 'the keychain is the default');
  await assert.rejects(secrets.get('gmail:refresh:acc_AAAAAAAAAAAAAAAA'), readRefused);
  const probe = await probeKeychain(null, 'probe', HANDOFFS);
  assert.equal(probe.ok, false);
  assert.match(
    probe.reason ?? '',
    /^keychain guard: under test, .+ tests must use the file secret store or a stub keyring$/u,
  );
  assert.deepEqual(taken(), [ENTRY, ENTRY]);
});

test('KEYCHAIN: a stub keyring a test hands in, and the file store, are what they say; nothing is refused', async () => {
  const items = new Map<string, string>();
  const stub: KeyringModule = {
    AsyncEntry: class {
      readonly #account: string;
      constructor(_service: string, account: string) {
        this.#account = account;
      }
      async getPassword(): Promise<string | undefined> {
        return items.get(this.#account);
      }
      async setPassword(password: string): Promise<void> {
        items.set(this.#account, password);
      }
      async deletePassword(): Promise<boolean> {
        return items.delete(this.#account);
      }
    } as unknown as KeyringModule['AsyncEntry'],
  };
  const keychain = await openSecretStore('keychain', { secretsDir: tempDir(), namespace: 'guard', keyring: stub });
  await keychain.set('ref', 'value');
  assert.equal(await keychain.get('ref'), 'value');
  assert.deepEqual([...items.keys()], ['guard:ref']);
  const file = await openSecretStore('file', { secretsDir: tempDir(), namespace: 'guard' });
  await file.set('ref', 'value');
  assert.equal(await file.get('ref'), 'value');
  assert.deepEqual(taken(), []);
});

test('KEYCHAIN: a process that catches the refusal and goes on still fails, at exit, saying what it asked for', () => {
  const script = [
    // The same on Windows for import(): an absolute path is not a URL, so it goes as file://.
    `const { loadKeyringModule } = await import(${JSON.stringify(pathToFileURL(SECRETS).href)});`,
    'const keyring = await loadKeyringModule();',
    // Not the stand-in: stop before an entry is made.
    "if (keyring?.refusedByTestPreload !== true) { process.stdout.write('not the stand-in\\n'); process.exit(3); }",
    "try { new keyring.AsyncEntry('agent-communications', 'guard:swallowed'); } catch {}",
    "process.stdout.write('went on\\n');",
  ].join('\n');
  const child = spawnSync(
    process.execPath,
    [
      '--import',
      // On Windows an absolute path is not a URL the ESM loader takes: --import needs file://.
      pathToFileURL(PRELOAD).href,
      '--experimental-strip-types',
      '--disable-warning=ExperimentalWarning',
      '--input-type=module',
      '-e',
      script,
    ],
    { encoding: 'utf8', env: { ...process.env, HOME: tempDir('comms-home-') } },
  );
  assert.equal(child.stdout, 'went on\n', child.stderr);
  assert.equal(child.status, 1, child.stderr);
  assert.match(
    child.stderr,
    /keychain guard: this process asked for a keychain entry for "agent-communications" in the system keychain; tests must use the file secret store or a stub keyring/u,
  );
});

// ── Core's CLI as a child process (2026-11-21) ─────────────────────────────────────────────────────────────────

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

/** A throwaway home for a child, with this `config.json` text, or none. */
function childHome(config: string | undefined): Record<string, string> {
  const home = tempDir('comms-keychain-child-');
  const configDir = join(home, 'config');
  mkdirSync(configDir, { mode: 0o700 });
  if (config !== undefined) writeFileSync(join(configDir, 'config.json'), config, { mode: 0o600 });
  return {
    PATH: process.env.PATH ?? '',
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    AGENT_COMMS_CONFIG_DIR: configDir,
    AGENT_COMMS_DATA_DIR: join(home, 'data'),
    AGENT_COMMS_CLIENT_CLI_DIRS: '',
    NO_COLOR: '1',
    AGENT_COMMS_UPDATE_CHECK: 'off',
  };
}

/** Proves, in a child started as the CLI tests start theirs, that the keyring it loads is the stand-in; else stops. */
function childLoadsTheStandIn(env: Record<string, string>): void {
  const script = [
    `const { loadKeyringModule } = await import(${JSON.stringify(pathToFileURL(SECRETS).href)});`,
    'const keyring = await loadKeyringModule();',
    "process.stdout.write(keyring?.refusedByTestPreload === true ? 'stand-in\\n' : 'not the stand-in\\n');",
  ].join('\n');
  const child = spawnSync(process.execPath, [...CHILD_NODE_FLAGS, '--input-type=module', '-e', script], {
    encoding: 'utf8',
    env,
  });
  assert.equal(
    child.stdout,
    'stand-in\n',
    `the child must load the stand-in before anything else runs: ${child.stderr}`,
  );
}

function doctorChild(env: Record<string, string>) {
  const child = spawnSync(process.execPath, [...CHILD_NODE_FLAGS, CLI, 'doctor', '--json'], { encoding: 'utf8', env });
  const [line = ''] = child.stdout.split('\n');
  const checks = (JSON.parse(line) as { data: { checks: { name: string; ok: boolean; detail: string }[] } }).data
    .checks;
  return { child, keychain: checks.find((check) => check.name === 'system keychain') };
}

test('KEYCHAIN: core’s CLI started as a child, as the CLI tests start it, carries the guard too', () => {
  assert.equal(CHILD_NODE_FLAGS[0], '--import');
  assert.equal(CHILD_NODE_FLAGS[1], TEST_PRELOAD);
  assert.ok(TEST_PRELOAD.startsWith('file:'), 'a file URL, as --import takes it on Windows too');
  childLoadsTheStandIn(childHome(undefined));
});

test('KEYCHAIN: a child’s doctor never probes the keychain when secrets are kept in files, or the configuration cannot be read', () => {
  const files = childHome(`${JSON.stringify({ version: 2, secrets: { store: 'file' } })}\n`);
  childLoadsTheStandIn(files);
  const inFiles = doctorChild(files);
  assert.doesNotMatch(inFiles.child.stderr, /keychain guard/u, 'nothing asked for the keychain');
  assert.deepEqual(
    { ok: inFiles.keychain?.ok, detail: inFiles.keychain?.detail },
    { ok: true, detail: 'not used: secrets are kept in files' },
  );
  const broken = childHome('{ not json\n');
  const unread = doctorChild(broken);
  assert.equal(unread.child.status, 78, 'the configuration fails, as it did');
  assert.doesNotMatch(unread.child.stderr, /keychain guard/u, 'nothing asked for the keychain');
  assert.deepEqual(
    { ok: unread.keychain?.ok, detail: unread.keychain?.detail },
    { ok: true, detail: 'not checked: the configuration cannot be read' },
  );
});

test('KEYCHAIN: a child whose secrets would be in the keychain has its doctor’s probe refused before it reaches it, and fails at exit', () => {
  const keychain = childHome(undefined);
  childLoadsTheStandIn(keychain);
  const { child, keychain: check } = doctorChild(keychain);
  assert.equal(child.status, 1, 'the guard fails the child at its exit');
  assert.match(
    child.stderr,
    /keychain guard: this process asked for a keychain entry for "agent-communications" in the system keychain; tests must use the file secret store or a stub keyring/u,
  );
  assert.equal(check?.ok, false);
  assert.match(check?.detail ?? '', /^unavailable: keychain guard: under test, /u);
});
