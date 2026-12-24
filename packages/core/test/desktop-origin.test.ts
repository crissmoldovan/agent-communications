import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  appApproverOf,
  appsThatMay,
  DESKTOP_RELEASE_IDENTIFIER,
  DESKTOP_RELEASE_REQUIREMENT,
  DESKTOP_TEST_IDENTIFIER,
  DESKTOP_TEST_REQUIREMENT,
  desktopAppOrigin,
  type ExecFn,
  ORIGIN_CHECK_MS,
  SESSION_BOARD_IDENTIFIER,
  SESSION_BOARD_REFUSED,
  SESSION_BOARD_REQUIREMENT,
  sessionBoardMayNot,
  TEST_PROFILE_MARKER,
} from '../src/desktop-origin.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * 0.32.0, after the release's security reviews (2026-10-26): what the desktop app's own approvals rest on. On macOS the
 * running process that started this one must verify, by its pid, as Agent Comms — the release, signed by the owner's
 * team, or the local test build, ad-hoc signed, only for a test profile. A speed bump against agents, not a boundary
 * against code running as the person. The unit tests stand in for `ps` and `codesign`; nothing reads a real app.
 */

const RELEASE_APP = '/Applications/Agent Comms.app/Contents/MacOS/agentcomms-desktop';
/** The real default config folder, as core resolves it with no pin, and a test profile's, marked as the script marks it. */
const REAL_CONFIG = '/example/home/.config/agent-communications';
/** The account's own home, as `os.userInfo()` would name it, and its config folder: never the real ones in a test. */
const REAL = { realHome: '/example/home', defaultConfigDir: REAL_CONFIG };
function testProfile(marked = true): string {
  const dir = tempDir('origin-profile-');
  if (marked) writeFileSync(join(dir, TEST_PROFILE_MARKER), '');
  return dir;
}

/** A machine: what `ps` says the parent calls itself, and which requirements its running code satisfies. */
function machine(options: { parent: string; satisfies?: ('release' | 'session-board' | 'test')[] }): {
  exec: ExecFn;
  ran: string[][];
} {
  const ran: string[][] = [];
  const exec: ExecFn = async (file, args) => {
    ran.push([file, ...args]);
    if (file === '/bin/ps') {
      assert.deepEqual(args, ['-p', '4242', '-o', 'comm=']);
      return `${options.parent}\n`;
    }
    if (file === '/usr/bin/codesign') {
      // The running process, by its pid: never a path, which anything can name.
      assert.equal(args.at(-1), '4242');
      assert.deepEqual(args.slice(0, 3), ['--verify', '--strict', '--test-requirement']);
      const requirement = args[3];
      const which =
        requirement === DESKTOP_RELEASE_REQUIREMENT
          ? 'release'
          : requirement === SESSION_BOARD_REQUIREMENT
            ? 'session-board'
            : requirement === DESKTOP_TEST_REQUIREMENT
              ? 'test'
              : null;
      assert.ok(which !== null, `an unknown requirement: ${requirement}`);
      if (options.satisfies?.includes(which)) return '';
      throw new Error('codesign: code failed to satisfy specified code requirement(s)');
    }
    throw new Error(`no stand-in for ${file}`);
  };
  return { exec, ran };
}

const DARWIN = { ppid: 4242, platform: 'darwin' as const };

test('the release app is attested by its running code: the pid verifies against the owner-team requirement', async () => {
  const { exec, ran } = machine({ parent: RELEASE_APP, satisfies: ['release'] });
  assert.deepEqual(await desktopAppOrigin({ ...DARWIN, exec, configDir: REAL_CONFIG, defaultConfigDir: REAL_CONFIG }), {
    ok: true,
    build: 'release',
    identifier: DESKTOP_RELEASE_IDENTIFIER,
  });
  assert.match(DESKTOP_RELEASE_REQUIREMENT, /identifier "com\.cueplusplus\.agentcomms"/);
  assert.match(DESKTOP_RELEASE_REQUIREMENT, /anchor apple generic/);
  assert.match(DESKTOP_RELEASE_REQUIREMENT, /certificate leaf\[subject\.OU\] = "75K3LTUM8A"/);
  assert.equal(DESKTOP_TEST_REQUIREMENT, `=identifier "${DESKTOP_TEST_IDENTIFIER}"`);
  // Programs by their full paths, never through a shell.
  for (const [file] of ran) assert.match(file ?? '', /^\/(?:bin|usr\/bin)\//);
});

/** A caller that answers an approval the person was shown, and so takes Session Board's app too. */
const TAKES_IT = { acceptSessionBoard: true } as const;
const SESSION_BOARD_APP = '/Applications/Session Board.app/Contents/MacOS/session-board';

/**
 * A parent whose running code is signed as `code` says: a stand-in that reads the requirement as codesign would for these
 * three clauses — the identifier, Apple's anchor and the leaf's team — so a build with the right name and the wrong
 * signature is seen to fail.
 */
function signedAs(code: { identifier: string; team?: string }): { exec: ExecFn; asked: string[] } {
  const asked: string[] = [];
  const exec: ExecFn = async (file, args) => {
    if (file === '/bin/ps') return `${SESSION_BOARD_APP}\n`;
    assert.equal(file, '/usr/bin/codesign');
    const requirement = args[3] ?? '';
    asked.push(requirement);
    const identifier = /identifier "([^"]+)"/.exec(requirement)?.[1];
    const team = /certificate leaf\[subject\.OU\] = "([^"]+)"/.exec(requirement)?.[1];
    const anchored = requirement.includes('anchor apple generic');
    const ok =
      identifier === code.identifier &&
      (team === undefined || team === code.team) &&
      (!anchored || code.team !== undefined);
    if (ok) return '';
    throw new Error('codesign: code failed to satisfy specified code requirement(s)');
  };
  return { exec, asked };
}

test("Session Board's release app is refused by a caller that does not say it takes it, and named in the refusal", async () => {
  for (const question of [{}, { acceptSessionBoard: undefined }, { acceptSessionBoard: false as unknown as true }]) {
    const { exec, ran } = machine({ parent: SESSION_BOARD_APP, satisfies: ['session-board'] });
    const origin = await desktopAppOrigin({ ...DARWIN, ...question, exec, configDir: REAL_CONFIG });
    assert.deepEqual(origin, {
      ok: false,
      reason: 'session-board-only-answers-approvals',
      parent: SESSION_BOARD_APP,
    });
    // Refused as what it is: the test build is not asked after it.
    assert.equal(ran.filter(([file]) => file === '/usr/bin/codesign').length, 2);
  }
});

test("Session Board's release app is attested for a caller that takes it: its own identifier, the owner's team (0.39.0)", async () => {
  const { exec, ran } = machine({ parent: SESSION_BOARD_APP, satisfies: ['session-board'] });
  assert.deepEqual(await desktopAppOrigin({ ...DARWIN, ...TAKES_IT, exec, configDir: REAL_CONFIG }), {
    ok: true,
    build: 'release',
    identifier: SESSION_BOARD_IDENTIFIER,
  });
  assert.equal(SESSION_BOARD_IDENTIFIER, 'com.crissmoldovan.session-board');
  assert.match(SESSION_BOARD_REQUIREMENT, /^=identifier "com\.crissmoldovan\.session-board" and /);
  assert.match(SESSION_BOARD_REQUIREMENT, /anchor apple generic/);
  assert.match(SESSION_BOARD_REQUIREMENT, /certificate leaf\[subject\.OU\] = "75K3LTUM8A"/);
  // Agent Comms' own app is asked first, then Session Board's; the test build is not asked after a yes.
  const requirements = ran.filter(([file]) => file === '/usr/bin/codesign').map((args) => args[4]);
  assert.deepEqual(requirements, [DESKTOP_RELEASE_REQUIREMENT, SESSION_BOARD_REQUIREMENT]);
  // Like the release, it needs no test-profile marker: it speaks for the person's real folders.
  const signed = signedAs({ identifier: SESSION_BOARD_IDENTIFIER, team: '75K3LTUM8A' });
  assert.deepEqual(await desktopAppOrigin({ ...DARWIN, ...TAKES_IT, exec: signed.exec, configDir: REAL_CONFIG }), {
    ok: true,
    build: 'release',
    identifier: SESSION_BOARD_IDENTIFIER,
  });
});

test("Agent Comms' own app costs one check, as before: Session Board's is asked only after its no", async () => {
  const { exec, ran } = machine({ parent: RELEASE_APP, satisfies: ['release', 'session-board'] });
  const origin = await desktopAppOrigin({ ...DARWIN, exec, configDir: REAL_CONFIG, defaultConfigDir: REAL_CONFIG });
  assert.deepEqual(origin, { ok: true, build: 'release', identifier: DESKTOP_RELEASE_IDENTIFIER });
  assert.equal(ran.filter(([file]) => file === '/usr/bin/codesign').length, 1);
});

test("Session Board's Dev app, an ad-hoc build or another team's is refused: only the release, signed by the team", async () => {
  for (const code of [
    { identifier: `${SESSION_BOARD_IDENTIFIER}.dev`, team: '75K3LTUM8A' },
    { identifier: SESSION_BOARD_IDENTIFIER },
    { identifier: SESSION_BOARD_IDENTIFIER, team: 'ZZZZZZZZZZ' },
  ]) {
    const { exec } = signedAs(code);
    for (const question of [{}, TAKES_IT])
      assert.deepEqual(
        await desktopAppOrigin({ ...DARWIN, ...question, exec, configDir: REAL_CONFIG }),
        { ok: false, reason: 'not-agent-comms', parent: SESSION_BOARD_APP },
        `signed as ${JSON.stringify(code)}`,
      );
  }
  // Nor does Session Board's name in a test profile make it the test build: that needs the test identifier.
  const adHoc = signedAs({ identifier: SESSION_BOARD_IDENTIFIER });
  const origin = await desktopAppOrigin({
    ...DARWIN,
    ...TAKES_IT,
    exec: adHoc.exec,
    configDir: testProfile(),
    ...REAL,
  });
  assert.equal(origin.ok ? '' : origin.reason, 'not-agent-comms');
});

test('an accepted app has one name in the audit and on the record, and a refusal says which apps may', () => {
  assert.equal(
    appApproverOf({ ok: true, build: 'release', identifier: DESKTOP_RELEASE_IDENTIFIER }),
    'desktop-app',
    'as every release before this one wrote it',
  );
  assert.equal(
    appApproverOf({ ok: true, build: 'test', identifier: DESKTOP_TEST_IDENTIFIER }),
    'desktop-app (test build)',
  );
  assert.equal(appApproverOf({ ok: true, build: 'release', identifier: SESSION_BOARD_IDENTIFIER }), 'session-board');
  assert.equal(appsThatMay({}), 'the Agent Comms app');
  assert.equal(appsThatMay(TAKES_IT), 'the Agent Comms app or the Session Board app');
  assert.match(sessionBoardMayNot({ ok: false, reason: SESSION_BOARD_REFUSED }), /may only answer approvals/u);
  assert.equal(sessionBoardMayNot({ ok: false, reason: 'not-agent-comms' }), '');
});

test("a check of Session Board's app that ran out of time is check-timed-out, and the test build is not asked", async () => {
  const ran: string[] = [];
  const slow: ExecFn = async (file, args) => {
    if (file === '/usr/bin/codesign') ran.push(args[3] ?? '');
    if (file === '/usr/bin/codesign' && args[3] === SESSION_BOARD_REQUIREMENT)
      throw Object.assign(new Error('Command failed: /usr/bin/codesign'), { killed: true, signal: 'SIGTERM' });
    return machine({ parent: SESSION_BOARD_APP, satisfies: [] }).exec(file, args);
  };
  assert.deepEqual(
    await desktopAppOrigin({ ...DARWIN, exec: slow, configDir: REAL_CONFIG, defaultConfigDir: REAL_CONFIG }),
    { ok: false, reason: 'check-timed-out' },
  );
  assert.deepEqual(ran, [DESKTOP_RELEASE_REQUIREMENT, SESSION_BOARD_REQUIREMENT]);
});

test('a codesign that ran out of time is refused as check-timed-out, not as a stranger, and asks nothing more', async () => {
  // 2026-11-02: on a Mac short of memory codesign took 20 to 27 seconds, and the person's own Describe it, cut off at
  // 10, was refused as not the app. The limit is a minute now; one that still runs out is neither yes nor no.
  assert.equal(ORIGIN_CHECK_MS, 60_000);
  const ran: string[][] = [];
  const slow: ExecFn = async (file, args) => {
    ran.push([file, ...args]);
    if (file === '/bin/ps') return `${RELEASE_APP}\n`;
    // What Node's execFile rejects with when it stopped a program at its timeout.
    throw Object.assign(new Error('Command failed: /usr/bin/codesign'), { killed: true, signal: 'SIGTERM' });
  };
  assert.deepEqual(
    await desktopAppOrigin({ ...DARWIN, exec: slow, configDir: REAL_CONFIG, defaultConfigDir: REAL_CONFIG }),
    { ok: false, reason: 'check-timed-out' },
  );
  assert.equal(ran.filter(([file]) => file === '/usr/bin/codesign').length, 1, 'the test build is not asked after');
  // The release said no, and the test build's check is the one that ran out of time: still not a stranger.
  const slowSecond: ExecFn = async (file, args) => {
    if (file === '/usr/bin/codesign' && args[3] === DESKTOP_TEST_REQUIREMENT)
      throw Object.assign(new Error('Command failed: /usr/bin/codesign'), { killed: true, signal: 'SIGTERM' });
    return machine({ parent: RELEASE_APP, satisfies: [] }).exec(file, args);
  };
  assert.deepEqual(
    await desktopAppOrigin({ ...DARWIN, exec: slowSecond, configDir: REAL_CONFIG, defaultConfigDir: REAL_CONFIG }),
    { ok: false, reason: 'check-timed-out' },
  );
  // Only Node's own time limit says `killed`: a codesign something else killed is a no, as before.
  const killedElsewhere: ExecFn = async (file, args) => {
    if (file === '/usr/bin/codesign')
      throw Object.assign(new Error('Command failed: /usr/bin/codesign'), { killed: false, signal: 'SIGKILL' });
    return machine({ parent: RELEASE_APP }).exec(file, args);
  };
  assert.deepEqual(
    await desktopAppOrigin({ ...DARWIN, exec: killedElsewhere, configDir: REAL_CONFIG, defaultConfigDir: REAL_CONFIG }),
    { ok: false, reason: 'not-agent-comms', parent: RELEASE_APP },
  );
});

test('a parent that only calls itself the app is refused: argv[0] is the name a process gives itself', async () => {
  // `exec -a "/Applications/Agent Comms.app/…" /bin/sh`: `ps` says the app, and its running code is the shell's.
  const { exec } = machine({ parent: RELEASE_APP, satisfies: [] });
  const origin = await desktopAppOrigin({ ...DARWIN, exec, configDir: REAL_CONFIG, defaultConfigDir: REAL_CONFIG });
  assert.deepEqual(origin, { ok: false, reason: 'not-agent-comms', parent: RELEASE_APP });
  // And one whose `ps` cannot say is judged by its running code alone.
  const silent: ExecFn = async (file, args) => {
    if (file === '/bin/ps') throw new Error('ps: no such process');
    return machine({ parent: '', satisfies: ['release'] }).exec(file, args);
  };
  assert.deepEqual(
    await desktopAppOrigin({ ...DARWIN, exec: silent, configDir: REAL_CONFIG, defaultConfigDir: REAL_CONFIG }),
    {
      ok: true,
      build: 'release',
      identifier: DESKTOP_RELEASE_IDENTIFIER,
    },
  );
});

test('the test app is accepted only for a marked test profile, never the real one: its own audit name follows', async () => {
  const { exec } = machine({
    parent: '/example/home/Applications/Agent Comms Test.app/Contents/MacOS/x',
    satisfies: ['test'],
  });
  const profile = testProfile();
  assert.deepEqual(await desktopAppOrigin({ ...DARWIN, exec, configDir: profile, ...REAL }), {
    ok: true,
    build: 'test',
    identifier: DESKTOP_TEST_IDENTIFIER,
  });
  // A folder the script did not mark: any home-made ad-hoc app with the test identifier, beside any install of the CLI.
  const unmarked = await desktopAppOrigin({ ...DARWIN, exec, configDir: testProfile(false), ...REAL });
  assert.equal(unmarked.ok ? '' : unmarked.reason, 'not-a-test-profile');
  // The real, default folder, even marked.
  const real = testProfile();
  const atReal = await desktopAppOrigin({ ...DARWIN, exec, configDir: real, ...REAL, defaultConfigDir: real });
  assert.equal(atReal.ok ? '' : atReal.reason, 'test-app-with-real-profile');
  // No folder named: nothing to check, so nothing accepted.
  const unknown = await desktopAppOrigin({ ...DARWIN, exec, ...REAL });
  assert.equal(unknown.ok ? '' : unknown.reason, 'test-profile-unknown');
  // A marker that is a link, not the file the script writes, does not count.
  const linked = testProfile(false);
  symlinkSync(join(profile, TEST_PROFILE_MARKER), join(linked, TEST_PROFILE_MARKER));
  const viaLink = await desktopAppOrigin({ ...DARWIN, exec, configDir: linked, ...REAL });
  assert.equal(viaLink.ok ? '' : viaLink.reason, 'not-a-test-profile');
  // The release needs no marker: it speaks for any folder, the real one included.
  const release = machine({ parent: RELEASE_APP, satisfies: ['release'] });
  assert.equal(
    (await desktopAppOrigin({ ...DARWIN, exec: release.exec, configDir: REAL_CONFIG, defaultConfigDir: REAL_CONFIG }))
      .ok,
    true,
  );
});

/** A test profile as `local-test-release.sh` lays it out: `<root>/config` (marked), `state`, `data`, `config/secrets`. */
function scriptProfile(): { root: string; configDir: string; stateDir: string; dataDir: string; secretsDir: string } {
  const root = tempDir('origin-agentcomms-test-');
  const configDir = join(root, 'config');
  const stateDir = join(root, 'state');
  const dataDir = join(root, 'data');
  mkdirSync(configDir);
  mkdirSync(stateDir);
  mkdirSync(join(dataDir, 'launch'), { recursive: true });
  writeFileSync(join(configDir, TEST_PROFILE_MARKER), '');
  return { root, configDir, stateDir, dataDir, secretsDir: join(configDir, 'secrets') };
}

/** A home of its own standing in for the person's account (`os.userInfo().homedir`), with their real folders in it. */
function account(): { home: string; config: string; state: string; data: string } {
  const home = tempDir('origin-account-');
  const config = join(home, '.config', 'agent-communications');
  const data = join(home, '.local', 'share', 'agent-communications');
  mkdirSync(join(config, 'state'), { recursive: true });
  mkdirSync(data, { recursive: true });
  return { home, config, state: join(config, 'state'), data };
}

const TEST_APP = '/example/home/Applications/Agent Comms Test.app/Contents/MacOS/x';
const refusedFor = (origin: Awaited<ReturnType<typeof desktopAppOrigin>>) =>
  origin.ok ? 'accepted' : `${origin.reason}${origin.outside === undefined ? '' : `: ${origin.outside}`}`;

/*
 * The security review of 0.34.0 (finding 1, low): the test build was held only to its config folder, and the person's
 * real one was worked out from `HOME` and `XDG_CONFIG_HOME`, which whoever starts the command sets. `update` and `mcp
 * install` change the data folder's launchers and runtimes and the apps' configs whatever the config folder is. Now
 * every folder the command touches must be inside the marked test profile, and the person's real folders are found from
 * the account itself.
 */
test('the test app speaks for a command only when every folder it touches is inside the marked test profile', async () => {
  const { exec } = machine({ parent: TEST_APP, satisfies: ['test'] });
  const person = account();
  const profile = scriptProfile();
  const folders = (over: Partial<Record<'state' | 'data' | 'secrets', string>> = {}) => [
    { what: 'state folder', path: over.state ?? profile.stateDir },
    { what: 'data folder', path: over.data ?? profile.dataDir },
    { what: 'secrets folder', path: over.secrets ?? profile.secretsDir },
  ];
  const check = (extra: { what: string; path: string | undefined }[]) =>
    desktopAppOrigin({ ...DARWIN, exec, realHome: person.home, configDir: profile.configDir, folders: extra });

  // The genuine test profile, as the script writes it: accepted, as the test build.
  assert.deepEqual(await check(folders()), { ok: true, build: 'test', identifier: DESKTOP_TEST_IDENTIFIER });
  // A marked test config beside the person's real state or data: refused, naming the folder.
  assert.equal(refusedFor(await check(folders({ state: person.state }))), 'outside-test-profile: state folder');
  assert.equal(refusedFor(await check(folders({ data: person.data }))), 'outside-test-profile: data folder');
  // Inside the profile by its path, and the real data folder by a link: refused by where it really is.
  symlinkSync(person.data, join(profile.root, 'linked-data'));
  assert.equal(
    refusedFor(await check(folders({ data: join(profile.root, 'linked-data') }))),
    'outside-test-profile: data folder',
  );
  // A folder the command touches that has no name here is not inside anything.
  assert.equal(
    refusedFor(await check([...folders(), { what: "npm's global folder", path: undefined }])),
    "outside-test-profile: npm's global folder",
  );
  // A command that writes the apps' configs reaches the home folder too: the person's own is refused, the profile's not.
  assert.equal(
    refusedFor(await check([...folders(), { what: 'home folder', path: person.home }])),
    'outside-test-profile: home folder',
  );
  assert.equal(
    refusedFor(await check([...folders(), { what: 'home folder', path: join(profile.root, 'home') }])),
    'accepted',
  );
});

test("the person's real folders are found from the account itself, whatever the environment the command was given says", async () => {
  const { exec } = machine({ parent: TEST_APP, satisfies: ['test'] });
  const person = account();
  const saved = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, HOME: process.env.HOME };
  // Whoever starts the command sets these: an elsewhere for the "real" folder, so the real one looks like a test's.
  process.env.XDG_CONFIG_HOME = tempDir('origin-elsewhere-');
  process.env.HOME = tempDir('origin-elsewhere-home-');
  try {
    // The person's real config folder, marked: still theirs.
    writeFileSync(join(person.config, TEST_PROFILE_MARKER), '');
    const atReal = await desktopAppOrigin({ ...DARWIN, exec, realHome: person.home, configDir: person.config });
    assert.equal(refusedFor(atReal), 'test-app-with-real-profile');
    // A marked config whose profile is the account's home, or holds its real folders: refused.
    for (const configDir of [join(person.home, 'config'), join(person.home, '.local', 'config')]) {
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, TEST_PROFILE_MARKER), '');
      const origin = await desktopAppOrigin({ ...DARWIN, exec, realHome: person.home, configDir, folders: [] });
      assert.equal(refusedFor(origin), 'test-profile-holds-real-folders', configDir);
    }
    // And a profile inside one of the real folders.
    const nested = join(person.data, 'profile', 'config');
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, TEST_PROFILE_MARKER), '');
    const inside = await desktopAppOrigin({ ...DARWIN, exec, realHome: person.home, configDir: nested, folders: [] });
    assert.equal(refusedFor(inside), 'test-profile-holds-real-folders');
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test("the local test release marks its test profile's config and state folders with this marker, and nothing else", () => {
  const script = readFileSync(
    fileURLToPath(new URL('../../../scripts/local-test-release.sh', import.meta.url)),
    'utf8',
  );
  const writes = script
    .split('\n')
    .filter((line) => line.includes(TEST_PROFILE_MARKER) && !line.trim().startsWith('#'));
  // The state folder too (0.34.0): the event service takes the test build only on a state folder that holds the mark.
  assert.deepEqual(writes, [
    `: > "$profile/config/${TEST_PROFILE_MARKER}"`,
    `: > "$profile/state/${TEST_PROFILE_MARKER}"`,
  ]);
});

test('any other parent is refused: a shell, a terminal, node, another app', async () => {
  for (const parent of [
    '/bin/zsh',
    '/usr/local/bin/node',
    '/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal',
    '',
  ]) {
    const { exec } = machine({ parent, satisfies: [] });
    const origin = await desktopAppOrigin({ ...DARWIN, exec, configDir: REAL_CONFIG, defaultConfigDir: REAL_CONFIG });
    assert.equal(origin.ok, false, parent);
    assert.equal(origin.ok ? '' : origin.reason, 'not-agent-comms', parent);
  }
});

test('on Windows and Linux nothing is attested, and nothing is run', async () => {
  for (const platform of ['win32', 'linux'] as const) {
    const { exec, ran } = machine({ parent: '/usr/bin/agentcomms-desktop', satisfies: ['release', 'test'] });
    assert.deepEqual(
      await desktopAppOrigin({ ppid: 4242, platform, exec, configDir: REAL_CONFIG, defaultConfigDir: REAL_CONFIG }),
      {
        ok: false,
        reason: 'unattested-platform',
      },
    );
    assert.deepEqual(ran, []);
  }
});

// ── The real spoof, on macOS ──────────────────────────────────────────────────────────────────────────────────────

const ON_MACOS = process.platform === 'darwin' ? {} : { skip: 'only macOS has codesign and exec -a to try it with' };
const ORIGIN = fileURLToPath(new URL('../src/desktop-origin.ts', import.meta.url));

test(
  'a real `exec -a` spoof of the app is refused: the running parent is the shell, whatever argv[0] says',
  ON_MACOS,
  () => {
    const dir = tempDir('origin-spoof-');
    const probe = join(dir, 'probe.mts');
    writeFileSync(
      probe,
      `import { execFileSync } from 'node:child_process';
const { desktopAppOrigin } = await import(${JSON.stringify(ORIGIN)});
const comm = execFileSync('/bin/ps', ['-p', String(process.ppid), '-o', 'comm='], { encoding: 'utf8' }).trim();
console.log(JSON.stringify({ comm, origin: await desktopAppOrigin() }));
`,
    );
    const node = [process.execPath, '--experimental-strip-types', '--disable-warning=ExperimentalWarning', probe]
      .map((word) => `'${word.replaceAll("'", `'\\''`)}'`)
      .join(' ');
    // The inner shell forks node (`; true` keeps it from exec'ing it), so node's parent is the shell named as the app.
    const run = spawnSync(
      '/bin/bash',
      ['-c', `exec -a ${JSON.stringify(RELEASE_APP)} /bin/bash -c "${node.replaceAll('"', '\\"')}; true"`],
      {
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', HOME: dir },
      },
    );
    assert.equal(run.status, 0, run.stderr);
    const seen = JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '{}') as {
      comm: string;
      origin: { ok: boolean; reason?: string };
    };
    assert.equal(seen.comm, RELEASE_APP, 'the spoof is in effect: ps names the app');
    assert.equal(seen.origin.ok, false);
    assert.equal(seen.origin.reason, 'not-agent-comms');
  },
);
