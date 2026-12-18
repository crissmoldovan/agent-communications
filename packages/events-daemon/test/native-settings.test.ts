import assert from 'node:assert/strict';
import { access, chmod, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { EventControlClient } from '../src/control/client.ts';
import { assertB3ControlContractVectorV1 } from '../src/operations/b3-contract.ts';
import { type NativeProgramV1, nativeProgramRows } from '../src/runtime/native-programs.ts';
import { NativeSessionRunner } from '../src/runtime/native-session-runner.ts';
import type { Directory } from '../src/runtime/subscription-judge.ts';
import { withLaneOwner } from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * Settings › Integrations › Agent sessions (design 2026-11-21 §9.4, §10): what `integration show agent-sessions` says of
 * native sessions — Claude Code's version, sign-in and status, Codex not offered, Start sessions, the limits of §7.7 and
 * this hour's turns. The program is a stand-in `claude` (`fixtures/native-claude.mjs`) under a throwaway home, never the
 * real one, and its sign-in is a made-up person's.
 */

const POSIX_ONLY: string | false = process.platform === 'win32' && 'native sessions run on macOS and Linux only';
const STAND_IN = pathToFileURL(join(import.meta.dirname, 'fixtures', 'native-claude.mjs')).href;
const NO_DIRECTORY: Directory = {
  dscl: () => Promise.reject(new Error('no directory in tests')),
  dsmemberutil: () => Promise.reject(new Error('no directory in tests')),
};
const PERSON = 'person-setup:terminal';

interface Rig {
  readonly root: string;
  readonly bin: string;
  readonly home: string;
  readonly work: string;
  readonly runner: NativeSessionRunner;
  readonly close: () => Promise<void>;
}

async function rig(options: { readonly program?: boolean } = {}): Promise<Rig> {
  const root = await realpath(await shortTempDir('aev-nset-'));
  await chmod(root, 0o700);
  const at = (name: string) => join(root, name);
  for (const name of ['bin', 'home', 'work']) await mkdir(at(name), { recursive: true, mode: 0o700 });
  await chmod(at('bin'), 0o755);
  if (options.program !== false)
    await writeFile(join(at('bin'), 'claude'), `#!${process.execPath}\nimport(${JSON.stringify(STAND_IN)});\n`, {
      mode: 0o755,
    });
  const runner = new NativeSessionRunner({
    env: { HOME: at('home'), PATH: at('bin'), USER: 'jo', LOGNAME: 'jo', LANG: 'en_GB.UTF-8' },
    temporary: [],
    candidates: [],
    directory: NO_DIRECTORY,
  });
  return {
    root,
    bin: at('bin'),
    home: at('home'),
    work: at('work'),
    runner,
    close: () => rm(root, { recursive: true, force: true }),
  };
}

async function scenario(r: Rig, value: Record<string, unknown>): Promise<void> {
  await writeFile(join(r.home, 'scenario.json'), JSON.stringify(value));
}

async function asked(r: Rig, what: 'auth' | 'versions'): Promise<number> {
  try {
    return (await readFile(join(r.home, what), 'utf8')).split('\n').filter((line) => line !== '').length;
  } catch {
    return 0;
  }
}

test('Claude Code for Settings: its version, and a sign-in asked only of a version sessions run on', {
  skip: POSIX_ONLY,
  timeout: 60_000,
}, async () => {
  const r = await rig();
  try {
    // Checked and signed in: only `loggedIn` is read, never who it names.
    await scenario(r, {});
    const ready = await r.runner.settingsCheck([r.work]);
    assert.deepEqual(ready, { version: '2.1.311', signedIn: true, reason: null });
    assert.ok(!JSON.stringify(ready).includes('example.com'), 'the account it names is not kept');
    assert.equal(await asked(r, 'auth'), 1);
    assert.deepEqual(nativeProgramRows(ready), [
      { id: 'claude', version: '2.1.311', signedIn: true, status: 'ready', checked: ['2.1.311', '2.1.332'] },
      { id: 'codex', version: null, signedIn: null, status: 'not-offered', checked: [] },
    ]);

    // Signed out: its exit status is an answer, and `loggedIn` says no.
    await scenario(r, { auth: { loggedIn: false }, authExit: 1 });
    const out = await r.runner.settingsCheck([r.work]);
    assert.deepEqual(out, { version: '2.1.311', signedIn: false, reason: null });
    assert.equal(nativeProgramRows(out)[0]?.status, 'not-signed-in');

    // An answer that cannot be read says nothing: not read as signed out.
    await scenario(r, { auth: 'Logged in as jo@example.com\n' });
    const unreadable = await r.runner.settingsCheck([r.work]);
    assert.deepEqual(unreadable, { version: '2.1.311', signedIn: null, reason: null });
    assert.equal(nativeProgramRows(unreadable)[0]?.status, 'ready');

    // A version not checked is asked nothing more (§7.6).
    const before = await asked(r, 'auth');
    await scenario(r, { version: '2.1.320 (Claude Code)' });
    const unchecked = await r.runner.settingsCheck([r.work]);
    assert.deepEqual(unchecked, { version: '2.1.320', signedIn: null, reason: 'PROGRAM_VERSION_NOT_CHECKED' });
    assert.equal(await asked(r, 'auth'), before, 'no sign-in asked of an unchecked version');
    assert.deepEqual(nativeProgramRows(unchecked)[0], {
      id: 'claude',
      version: '2.1.320',
      signedIn: null,
      status: 'not-checked',
      checked: ['2.1.311', '2.1.332'],
    });

    // A program inside a folder a session may work in is not one to trust: nothing of it is run, and it is said as on
    // this Mac but not trusted — never as not on this Mac (§9.4).
    const versions = await asked(r, 'versions');
    const inside = await r.runner.settingsCheck([r.root]);
    assert.deepEqual(inside, { version: null, signedIn: null, reason: 'PROGRAM_UNAVAILABLE', untrusted: true });
    assert.equal(await asked(r, 'versions'), versions);
    assert.equal(nativeProgramRows(inside)[0]?.status, 'not-trusted');
    // One in a folder anyone may change: the same, and nothing run.
    await chmod(r.bin, 0o777);
    const loose = await r.runner.settingsCheck([r.work]);
    assert.deepEqual(loose, { version: null, signedIn: null, reason: 'PROGRAM_UNAVAILABLE', untrusted: true });
    assert.equal(await asked(r, 'versions'), versions);
    assert.equal(nativeProgramRows(loose)[0]?.status, 'not-trusted');
    const check = await r.runner.check([r.work]);
    assert.deepEqual(check, { ok: false, reason: 'PROGRAM_UNAVAILABLE', version: null, untrusted: true });
    await chmod(r.bin, 0o755);
  } finally {
    await r.close();
  }
});

test('Claude Code not on this Mac: not on this Mac, and nothing is asked', { skip: POSIX_ONLY }, async () => {
  const r = await rig({ program: false });
  try {
    assert.deepEqual(await r.runner.settingsCheck([r.work]), {
      version: null,
      signedIn: null,
      reason: 'PROGRAM_UNAVAILABLE',
    });
  } finally {
    await r.close();
  }
});

const READY: readonly NativeProgramV1[] = nativeProgramRows({ version: '2.1.311', signedIn: true, reason: null });

test('integration show agent-sessions: the programs, Start sessions, the limits and this hour, each B3 v1’s', {
  skip: WINDOWS_SKIP,
}, async () => {
  let asks = 0;
  await withLaneOwner(
    async (harness) => {
      const person = new EventControlClient({ stateDir: harness.stateDir, clientName: PERSON });
      const show = async () => {
        const shown = (await person.request('integration-show', { integration: 'agent-sessions' })) as Record<
          string,
          unknown
        >;
        assertB3ControlContractVectorV1({
          name: 'integration-show-agent-sessions-native',
          request: { operation: 'integration-show', args: { integration: 'agent-sessions' } },
          result: shown,
        });
        return shown;
      };
      const shown = await show();
      assert.deepEqual(shown.programs, READY);
      assert.equal(shown.startSessions, 'off', 'off until the person turns it on (§7.9)');
      assert.deepEqual(shown.limits, {
        turnsPerWorkflowHour: 6,
        turnsPerHour: 20,
        turnsAtOnce: 3,
        turnsPerSenderHour: 3,
        waitingMax: 5,
        turnMinutes: 20,
      });
      assert.equal(shown.turnsThisHour, 0);
      // The relay's part stays until native sessions are tried (§11); the folders are the person's own list.
      assert.equal((shown.relay as { problem: unknown }).problem, 'CLAUDE_STREAM_OFF');
      assert.deepEqual((shown.settings as { allowedFolders: unknown }).allowedFolders, []);

      // A tightening from the person's terminal shows at once; asked again, the programs are asked again.
      await person.request('native-session', { action: 'settings', limits: { turnsAtOnce: 1, turnMinutes: 10 } });
      const after = await show();
      assert.equal((after.limits as { turnsAtOnce: number }).turnsAtOnce, 1);
      assert.equal((after.limits as { turnMinutes: number }).turnMinutes, 10);
      assert.equal(asks, 2);

      // `integration set`'s answer is the relay's settings, as before.
      const set = (await person.request('integration-set', {
        integration: 'agent-sessions',
        allowFolders: [harness.stateDir.replace(/\/state$/u, '/work')],
      })) as Record<string, unknown>;
      assert.equal(Object.hasOwn(set, 'programs'), false);
    },
    {
      agentSessions: {
        claudeStream: 'off',
        programs: async () => {
          asks += 1;
          return READY;
        },
      },
    },
  );
});

test('under the tests’ preload, an owner given no programs seam looks for no real program', {
  skip: POSIX_ONLY,
}, async () => {
  assert.equal(process.env.AGENTCOMMS_TEST_NO_REAL_HOME, '1', 'the preload refuses the real home');
  // A `claude` first on this process's PATH, which records being run: never run for Settings under test.
  const root = await realpath(await shortTempDir('aev-nset-path-'));
  const bin = join(root, 'bin');
  const ran = join(root, 'ran');
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'claude'), `#!/bin/sh\necho ran >> '${ran}'\necho '2.1.311 (Claude Code)'\n`, {
    mode: 0o755,
  });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path ?? ''}`;
  try {
    await withLaneOwner(
      async (harness) => {
        const person = new EventControlClient({ stateDir: harness.stateDir, clientName: PERSON });
        const shown = (await person.request('integration-show', { integration: 'agent-sessions' })) as Record<
          string,
          unknown
        >;
        assert.deepEqual(shown.programs, [
          { id: 'claude', version: null, signedIn: null, status: 'not-on-this-mac', checked: ['2.1.311', '2.1.332'] },
          { id: 'codex', version: null, signedIn: null, status: 'not-offered', checked: [] },
        ]);
      },
      { agentSessions: { claudeStream: 'off' } },
    );
    await assert.rejects(access(ran), 'nothing ran the program');
  } finally {
    process.env.PATH = path;
    await rm(root, { recursive: true, force: true });
  }
});
