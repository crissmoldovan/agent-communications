import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { chmod, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { signalGroupOf, signalProcess } from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { REAL_SIGNALS_SKIP } from '../../../test/helpers/throwaway-vm.mjs';
import { startEventOwner } from '../src/runtime/owner.ts';
import { eventPaths } from '../src/runtime/paths.ts';
import {
  type IdentityReader,
  parseIdentity,
  psIdentity,
  RUN_GROUPS_FOLDER,
  type RunGroupRecordV1,
  recordOf,
  sameRun,
  stopLeftoverRunGroups,
  trackRunGroup,
} from '../src/runtime/run-groups.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { shortTempDir } from './support/short-temp.ts';
import { standInHome, standInSecrets } from './support/stand-ins.ts';

assertLoopbackSeal();

/*
 * The process groups a run of `claude` or `codex` leaves when whatever started it is killed mid-run (LOW 6, 2026-11-21).
 *
 * The first tests prove the records and the sweep with stand-ins for `ps` and for the kill, which record what would be
 * sent and send nothing. The tests after them start real stand-in programs — a Node script named `claude` in a throwaway
 * folder, which starts one more process in its own group and then waits — and signal real groups and pids their
 * stand-ins wrote down: on a throwaway VM only (owner's rule, 2026-11-27; `test/helpers/throwaway-vm.mjs`). Each of
 * those ends every process it started in a `finally`. No real CLI runs.
 */

const POSIX_ONLY: string | false = process.platform === 'win32' && 'process groups are POSIX only';
const REAL_SIGNALS: string | false = POSIX_ONLY || REAL_SIGNALS_SKIP;
const PRELOAD = pathToFileURL(
  fileURLToPath(new URL('../../../test/helpers/loopback-seal-preload.mjs', import.meta.url)),
).href;
const RUN_GROUPS = pathToFileURL(fileURLToPath(new URL('../src/runtime/run-groups.ts', import.meta.url))).href;
const NODE_FLAGS = ['--import', PRELOAD, '--experimental-strip-types', '--disable-warning=ExperimentalWarning'];

interface Rig {
  readonly root: string;
  readonly events: string;
  readonly bin: string;
  readonly home: string;
  /** Every pid a test started or was told of, ended in its `finally`. */
  readonly pids: Set<number>;
}

async function rig(): Promise<Rig> {
  const root = await shortTempDir('aev-groups-');
  await chmod(root, 0o700);
  const events = join(root, 'events');
  const bin = join(root, 'bin');
  const home = join(root, 'home');
  for (const folder of [events, bin, home]) await mkdir(folder, { recursive: true, mode: 0o700 });
  return { root, events, bin, home, pids: new Set() };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(check: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return check();
}

/**
 * Ends what a test started, by each pid it holds or its own stand-ins wrote (the owner's one exception, and only in
 * the tests that run on a throwaway VM): never by name, and through core's guarded kill.
 */
async function cleanUp(r: Rig): Promise<void> {
  for (const pid of r.pids) signalProcess(pid, 'SIGKILL');
  await rm(r.root, { recursive: true, force: true });
}

/**
 * A stand-in `claude`: a Node script that starts one more process in its own group, writes both pids to `pids`, and
 * waits. Its command line names it, as the real one's does.
 */
async function standInClaude(r: Rig): Promise<string> {
  const path = join(r.bin, 'claude');
  await writeFile(
    path,
    [
      `#!${process.execPath}`,
      "const { spawn } = require('node:child_process');",
      "const { writeFileSync } = require('node:fs');",
      "const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "writeFileSync(process.argv[2], String(process.pid) + ' ' + String(helper.pid) + '\\n');",
      'setInterval(() => {}, 1000);',
      '',
    ].join('\n'),
  );
  await chmod(path, 0o755);
  return path;
}

/** Starts the stand-in as a run does: detached, in a group of its own, at its absolute path. */
async function startRun(r: Rig, claude: string): Promise<{ child: ChildProcess; leader: number; helper: number }> {
  const pids = join(r.root, `pids-${r.pids.size}`);
  const child = spawn(claude, [pids], {
    detached: true,
    stdio: 'ignore',
    env: { HOME: r.home, PATH: '/usr/bin:/bin' },
  });
  assert.ok(child.pid !== undefined);
  r.pids.add(child.pid);
  assert.ok(await until(async () => (await readFile(pids, 'utf8').catch(() => '')).trim() !== '', 15_000));
  const [leader, helper] = (await readFile(pids, 'utf8')).trim().split(' ').map(Number) as [number, number];
  r.pids.add(helper);
  assert.equal(leader, child.pid);
  return { child, leader, helper };
}

/**
 * A starter that is killed mid-run, as an event service can be: a Node process that starts the stand-in in its own
 * group, writes it down under `events`, says the pids, and is then sent SIGKILL — so no exit handler of its runs.
 */
async function crashedStarter(r: Rig, claude: string, events = r.events): Promise<{ leader: number; helper: number }> {
  const pids = join(r.root, `crashed-${r.pids.size}`);
  const script = [
    "import { spawn } from 'node:child_process';",
    "import { readFileSync, writeFileSync } from 'node:fs';",
    `const { trackRunGroup } = await import(${JSON.stringify(RUN_GROUPS)});`,
    `const pids = ${JSON.stringify(pids)};`,
    `const child = spawn(${JSON.stringify(claude)}, [pids], { detached: true, stdio: 'ignore' });`,
    `const written = await trackRunGroup(${JSON.stringify(events)}, child, ['claude', 'claude']);`,
    'while (readFileSync(pids, { flag: "a+" }).toString().trim() === "") await new Promise((r) => setTimeout(r, 25));',
    "writeFileSync(pids + '.done', String(written));",
    'setInterval(() => {}, 1000);',
  ].join('\n');
  const starter = spawn(process.execPath, [...NODE_FLAGS, '--input-type=module', '-e', script], {
    stdio: 'ignore',
    env: { HOME: r.home, PATH: '/usr/bin:/bin' },
  });
  assert.ok(starter.pid !== undefined);
  r.pids.add(starter.pid);
  assert.ok(
    await until(async () => (await readFile(`${pids}.done`, 'utf8').catch(() => '')) !== '', 30_000),
    'the starter wrote its run down',
  );
  assert.equal(await readFile(`${pids}.done`, 'utf8'), 'true');
  const [leader, helper] = (await readFile(pids, 'utf8')).trim().split(' ').map(Number) as [number, number];
  r.pids.add(leader);
  r.pids.add(helper);
  // Killed outright: nothing of it runs after this, and its run goes on in a group of its own.
  starter.kill('SIGKILL');
  assert.ok(await until(() => !alive(starter.pid as number), 15_000));
  assert.ok(alive(leader) && alive(helper), 'its run is left running');
  return { leader, helper };
}

const recordsIn = async (events: string) => readdir(join(events, RUN_GROUPS_FOLDER)).catch(() => [] as string[]);

test('ps’s line is read as a group, a start and a command line, and nothing else is', () => {
  assert.deepEqual(parseIdentity('33100 Sat Nov  1 11:33:15 2026 /bin/sh /x/bin/claude -p\n'), {
    pgid: 33100,
    startedAt: 'Sat Nov 1 11:33:15 2026',
    commandLine: '/bin/sh /x/bin/claude -p',
  });
  for (const text of ['', '\n', 'not ps', '12 yesterday claude', 'Sat Nov 1 11:33:15 2026 claude']) {
    assert.equal(parseIdentity(text), null, JSON.stringify(text));
  }
});

test('a process is the one written down only by the same group, the same start and a name its command line holds', () => {
  const record: RunGroupRecordV1 = {
    version: 1,
    pid: 4242,
    startedAt: 'Sat Nov 21 11:33:15 2026',
    names: ['claude', 'cli.js'],
    parent: { pid: 4000, startedAt: 'Sat Nov 21 11:30:00 2026' },
  };
  const at = (pgid: number, startedAt: string, commandLine: string) => ({ pgid, startedAt, commandLine });
  for (const line of [
    'claude',
    '/opt/x/bin/claude -p --output-format json',
    'node /opt/x/lib/node_modules/@anthropic-ai/claude-code/cli.js -p',
  ]) {
    assert.equal(sameRun(record, at(4242, record.startedAt, line)), true, line);
  }
  assert.equal(sameRun(record, null), false, 'gone');
  assert.equal(sameRun(record, at(4242, 'Sat Nov 21 11:33:16 2026', 'claude')), false, 'another start: the pid reused');
  assert.equal(sameRun(record, at(1, record.startedAt, 'claude')), false, 'not the leader of its own group');
  for (const line of ['node /x/sleeper.js', 'claudette', '/x/claude-helper', 'xclaude', 'cli.json']) {
    assert.equal(sameRun(record, at(4242, record.startedAt, line)), false, line);
  }
});

test('a record is read only as exactly what was written: its pid, start, names and starter', () => {
  const good = {
    version: 1,
    pid: 4242,
    startedAt: 'Sat Nov 21 11:33:15 2026',
    names: ['claude'],
    parent: { pid: 4000, startedAt: 'Sat Nov 21 11:30:00 2026' },
  };
  assert.deepEqual(recordOf(JSON.stringify(good), 4242), good);
  assert.equal(recordOf(JSON.stringify(good), 4243), null, 'a file named for another pid');
  for (const bad of [
    { ...good, version: 2 },
    { ...good, extra: true },
    { ...good, startedAt: 'yesterday' },
    { ...good, names: [] },
    { ...good, names: ['claude', 'a b'] },
    { ...good, names: ['../claude'] },
    { ...good, names: ['a', 'b', 'c', 'd', 'e'] },
    { ...good, parent: { pid: 1, startedAt: good.parent.startedAt } },
    { ...good, parent: { pid: 4000 } },
    { ...good, parent: null },
  ]) {
    assert.equal(recordOf(JSON.stringify(bad), 4242), null, JSON.stringify(bad));
  }
  assert.equal(recordOf('not json', 4242), null);
});

/** A run's child as `trackRunGroup` sees it: a pid, and an exit when a test says so. Nothing runs. */
class StandInRun extends EventEmitter {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly pid: number;
  constructor(pid: number) {
    super();
    this.pid = pid;
  }
}

const LEADER = 4_242;
const STARTER = 5_555;
const STARTED = 'Sat Nov 21 14:31:26 2026';
const STARTER_STARTED = 'Sat Nov 21 14:00:00 2026';

/** `ps` as a test says it: each pid's identity, or null for one that is gone. */
function standInPs(said: Readonly<Record<number, { pgid: number; startedAt: string; commandLine: string } | null>>) {
  const identity: IdentityReader = async (pid) => said[pid] ?? null;
  return identity;
}

async function recordFolder(r: Rig): Promise<string> {
  const folder = join(r.events, RUN_GROUPS_FOLDER);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  return folder;
}

function aRecord(over: Partial<RunGroupRecordV1> = {}): RunGroupRecordV1 {
  return {
    version: 1,
    pid: LEADER,
    startedAt: STARTED,
    names: ['claude'],
    parent: { pid: STARTER, startedAt: STARTER_STARTED },
    ...over,
  };
}

test('stand-ins: a run’s group is written down owner-only, holding no argument, and forgotten when it exits', {
  skip: POSIX_ONLY,
}, async () => {
  const r = await rig();
  try {
    const run = new StandInRun(LEADER);
    const identity = standInPs({
      [LEADER]: { pgid: LEADER, startedAt: STARTED, commandLine: `${r.bin}/claude -p --secret-flag` },
      [process.pid]: { pgid: 77, startedAt: STARTER_STARTED, commandLine: 'node' },
    });
    assert.equal(
      await trackRunGroup(r.events, run as unknown as ChildProcess, ['claude', 'claude', '../bad'], { identity }),
      true,
    );
    const folder = join(r.events, RUN_GROUPS_FOLDER);
    assert.equal((await stat(folder)).mode & 0o777, 0o700);
    assert.deepEqual(await recordsIn(r.events), [`${LEADER}.json`]);
    const file = join(folder, `${LEADER}.json`);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const text = await readFile(file, 'utf8');
    assert.deepEqual(JSON.parse(text), aRecord({ parent: { pid: process.pid, startedAt: STARTER_STARTED } }));
    assert.equal(
      text.includes('secret-flag') || text.includes(r.root),
      false,
      'no argument, folder or path of the run',
    );
    run.emit('exit', 0, null);
    assert.ok(await until(async () => (await recordsIn(r.events)).length === 0, 5_000), 'forgotten once it exits');
    // Not the leader of its own group, as `ps` says: never written down.
    const other = new StandInRun(LEADER);
    const notLeader = standInPs({ [LEADER]: { pgid: 1, startedAt: STARTED, commandLine: 'claude' } });
    assert.equal(
      await trackRunGroup(r.events, other as unknown as ChildProcess, ['claude'], { identity: notLeader }),
      false,
    );
    assert.deepEqual(await recordsIn(r.events), []);
  } finally {
    await rm(r.root, { recursive: true, force: true });
  }
});

test('stand-ins: the next start stops a group whose starter is gone, by the leader it wrote down, and forgets it', {
  skip: POSIX_ONLY,
}, async () => {
  const r = await rig();
  try {
    const folder = await recordFolder(r);
    await writeFile(join(folder, `${LEADER}.json`), JSON.stringify(aRecord()));
    const killed: number[] = [];
    const identity = standInPs({
      [STARTER]: null,
      [LEADER]: { pgid: LEADER, startedAt: STARTED, commandLine: '/opt/bin/claude -p' },
    });
    assert.deepEqual(await stopLeftoverRunGroups(r.events, { identity, kill: (pgid) => killed.push(pgid) }), {
      stopped: 1,
      forgotten: 0,
    });
    assert.deepEqual(killed, [LEADER], 'its group, by its leader’s positive pid: the guarded kill makes it a group');
    assert.deepEqual(await recordsIn(r.events), []);
    assert.deepEqual(await stopLeftoverRunGroups(r.events, { identity, kill: () => assert.fail() }), {
      stopped: 0,
      forgotten: 0,
    });
  } finally {
    await rm(r.root, { recursive: true, force: true });
  }
});

test('stand-ins: a run whose starter is still that process is left alone, record and all', {
  skip: POSIX_ONLY,
}, async () => {
  const r = await rig();
  try {
    const folder = await recordFolder(r);
    await writeFile(join(folder, `${LEADER}.json`), JSON.stringify(aRecord()));
    const identity = standInPs({
      [STARTER]: { pgid: STARTER, startedAt: STARTER_STARTED, commandLine: 'node' },
      [LEADER]: { pgid: LEADER, startedAt: STARTED, commandLine: '/opt/bin/claude -p' },
    });
    assert.deepEqual(await stopLeftoverRunGroups(r.events, { identity, kill: () => assert.fail('signalled') }), {
      stopped: 0,
      forgotten: 0,
    });
    assert.deepEqual(await recordsIn(r.events), [`${LEADER}.json`]);
  } finally {
    await rm(r.root, { recursive: true, force: true });
  }
});

test('stand-ins: a record that is not that process any more is forgotten and nothing is signalled, never pid 1', {
  skip: POSIX_ONLY,
}, async () => {
  const r = await rig();
  try {
    const folder = await recordFolder(r);
    const write = (pid: number, body: unknown) => writeFile(join(folder, `${pid}.json`), JSON.stringify(body));
    const HELPER = 4_243;
    // The pid reused: another start. The helper: not the leader of a group of its own. This test's own process, by
    // its start, but not named so. Gone; wrong in shape; pid 1; a part-written file; a file that is no record.
    await write(LEADER, aRecord({ startedAt: 'Sat Jan 3 00:00:00 2026' }));
    await write(HELPER, aRecord({ pid: HELPER }));
    await write(process.pid, aRecord({ pid: process.pid }));
    await write(999_999_999, aRecord({ pid: 999_999_999 }));
    await writeFile(join(folder, '4244.json'), 'not json');
    await write(1, aRecord({ pid: 1 }));
    await writeFile(join(folder, `${LEADER}.json.0123456789abcdef.part`), '{');
    await writeFile(join(folder, 'notes.txt'), 'kept');
    const identity = standInPs({
      [STARTER]: null,
      [LEADER]: { pgid: LEADER, startedAt: STARTED, commandLine: '/opt/bin/claude -p' },
      [HELPER]: { pgid: LEADER, startedAt: STARTED, commandLine: '/opt/bin/claude -p' },
      [process.pid]: { pgid: process.pid, startedAt: STARTED, commandLine: 'node --test' },
      1: { pgid: 1, startedAt: STARTED, commandLine: '/sbin/launchd claude' },
    });
    let signalled = 0;
    assert.deepEqual(
      await stopLeftoverRunGroups(r.events, {
        identity,
        kill: () => {
          signalled += 1;
        },
      }),
      { stopped: 0, forgotten: 6 },
    );
    assert.equal(signalled, 0, 'nothing is signalled');
    assert.deepEqual(await recordsIn(r.events), ['notes.txt'], 'every record forgotten; nothing else touched');
  } finally {
    await rm(r.root, { recursive: true, force: true });
  }
});

test('a run’s group is written down while it runs, owner-only and holding no argument, and forgotten when it exits', {
  skip: REAL_SIGNALS,
}, async () => {
  const r = await rig();
  try {
    const claude = await standInClaude(r);
    const { child, leader, helper } = await startRun(r, claude);
    assert.equal(await trackRunGroup(r.events, child, ['claude', 'claude', '../bad']), true);
    const folder = join(r.events, RUN_GROUPS_FOLDER);
    assert.equal((await stat(folder)).mode & 0o777, 0o700);
    assert.deepEqual(await recordsIn(r.events), [`${leader}.json`]);
    const file = join(folder, `${leader}.json`);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const text = await readFile(file, 'utf8');
    const record = JSON.parse(text) as RunGroupRecordV1;
    assert.deepEqual(Object.keys(record).sort(), ['names', 'parent', 'pid', 'startedAt', 'version']);
    assert.deepEqual(record.names, ['claude'], 'each name once, and only a file’s name');
    assert.equal(record.pid, leader);
    assert.equal(record.parent.pid, process.pid);
    assert.equal(record.startedAt, (await psIdentity(leader))?.startedAt);
    assert.equal(text.includes(r.root), false, 'no argument, folder or path of the run');
    // The run ends: its group is ended as a run ends it, and its record goes.
    signalGroupOf(child.pid, 'SIGKILL');
    assert.ok(await until(() => !alive(leader) && !alive(helper), 15_000));
    assert.ok(await until(async () => (await recordsIn(r.events)).length === 0, 15_000), 'forgotten once it exits');
  } finally {
    await cleanUp(r);
  }
});

test('the next start stops a group whose starter was killed mid-run: the program and what it started', {
  skip: REAL_SIGNALS,
}, async () => {
  const r = await rig();
  try {
    const claude = await standInClaude(r);
    const { leader, helper } = await crashedStarter(r, claude);
    assert.deepEqual(await recordsIn(r.events), [`${leader}.json`]);
    const swept = await stopLeftoverRunGroups(r.events);
    assert.deepEqual(swept, { stopped: 1, forgotten: 0 });
    assert.ok(await until(() => !alive(leader) && !alive(helper), 15_000), 'the whole group is gone');
    assert.deepEqual(await recordsIn(r.events), [], 'and its record');
    // A second start finds nothing.
    assert.deepEqual(await stopLeftoverRunGroups(r.events), { stopped: 0, forgotten: 0 });
  } finally {
    await cleanUp(r);
  }
});

test('a run whose starter is still running is left alone, record and all', { skip: REAL_SIGNALS }, async () => {
  const r = await rig();
  try {
    const claude = await standInClaude(r);
    const { child, leader, helper } = await startRun(r, claude);
    assert.equal(await trackRunGroup(r.events, child, ['claude']), true);
    let signalled = 0;
    const swept = await stopLeftoverRunGroups(r.events, {
      kill: () => {
        signalled += 1;
      },
    });
    assert.deepEqual(swept, { stopped: 0, forgotten: 0 });
    assert.equal(signalled, 0);
    assert.ok(alive(leader) && alive(helper), 'a run going on goes on');
    assert.deepEqual(await recordsIn(r.events), [`${leader}.json`]);
  } finally {
    await cleanUp(r);
  }
});

test('a record that is not that process any more is forgotten, and nothing is signalled: never by name, never pid 1', {
  skip: REAL_SIGNALS,
}, async () => {
  const r = await rig();
  try {
    const claude = await standInClaude(r);
    const { leader, helper } = await startRun(r, claude);
    const real = await psIdentity(leader);
    assert.ok(real !== null);
    // A starter that is gone: this process's pid, with a start it never had.
    const gone = { pid: process.pid, startedAt: 'Thu Jan 1 00:00:00 1970' };
    const folder = join(r.events, RUN_GROUPS_FOLDER);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const write = (pid: number, body: unknown) => writeFile(join(folder, `${pid}.json`), JSON.stringify(body));
    const forged = (over: Partial<RunGroupRecordV1> & { pid: number }) => ({
      version: 1,
      startedAt: real.startedAt,
      names: ['claude'],
      parent: gone,
      ...over,
    });
    // The pid reused: another start.
    await write(leader, forged({ pid: leader, startedAt: 'Sat Jan 3 00:00:00 2026' }));
    // The helper: alive, but not the leader of a group of its own, and not named so.
    await write(helper, forged({ pid: helper, startedAt: (await psIdentity(helper))?.startedAt ?? '' }));
    // This test's own process, by its start, but not named so.
    await write(process.pid, forged({ pid: process.pid, startedAt: (await psIdentity(process.pid))?.startedAt ?? '' }));
    // Gone, wrong in shape, and pid 1.
    await write(999_999_999, forged({ pid: 999_999_999 }));
    await writeFile(join(folder, '4242.json'), 'not json');
    await write(1, forged({ pid: 1 }));
    await writeFile(join(folder, `${leader}.json.0123456789abcdef.part`), '{');
    await writeFile(join(folder, 'notes.txt'), 'kept');
    let signalled = 0;
    const swept = await stopLeftoverRunGroups(r.events, {
      kill: () => {
        signalled += 1;
      },
    });
    assert.equal(signalled, 0, 'nothing is signalled');
    assert.deepEqual(swept, { stopped: 0, forgotten: 6 });
    assert.ok(alive(leader) && alive(helper), 'every process left as it was');
    assert.deepEqual(await recordsIn(r.events), ['notes.txt'], 'every record forgotten; nothing else touched');
    // And with no stand-in for the signal: the real one is never sent to a process that is not the one written down.
    await write(leader, forged({ pid: leader, names: ['codex'] }));
    assert.deepEqual(await stopLeftoverRunGroups(r.events), { stopped: 0, forgotten: 1 });
    assert.ok(alive(leader) && alive(helper));
  } finally {
    await cleanUp(r);
  }
});

test('a records folder that is a link is not read: nothing is signalled, nothing through it removed', {
  skip: POSIX_ONLY,
}, async () => {
  const r = await rig();
  try {
    const elsewhere = join(r.root, 'elsewhere');
    await mkdir(elsewhere, { mode: 0o700 });
    await writeFile(join(elsewhere, '4242.json'), '{}');
    await symlink(elsewhere, join(r.events, RUN_GROUPS_FOLDER));
    let signalled = 0;
    assert.deepEqual(
      await stopLeftoverRunGroups(r.events, {
        kill: () => {
          signalled += 1;
        },
      }),
      {
        stopped: 0,
        forgotten: 0,
      },
    );
    assert.equal(signalled, 0);
    assert.deepEqual(await readdir(elsewhere), ['4242.json'], 'nothing through the link is removed');
    assert.deepEqual(await stopLeftoverRunGroups('relative/events'), { stopped: 0, forgotten: 0 });
  } finally {
    await cleanUp(r);
  }
});

test('the event service’s start stops what a run left when the service before it was killed', {
  skip: REAL_SIGNALS,
}, async () => {
  const r = await rig();
  const stateDir = join(r.root, 'state');
  try {
    const home = await standInHome(r.root);
    const opened = await openEventDatabase({ stateDir });
    try {
      await standInSecrets(opened.database);
    } finally {
      opened.close();
    }
    const events = eventPaths(stateDir).root;
    const claude = await standInClaude(r);
    const { leader, helper } = await crashedStarter(r, claude, events);
    const owner = await startEventOwner({
      stateDir,
      configDir: home.configDir,
      dataDir: home.dataDir,
      homeDirectory: home.homeDirectory,
      tickMs: 60_000,
    });
    try {
      assert.ok(await until(() => !alive(leader) && !alive(helper), 15_000), 'its group is gone');
      assert.deepEqual(await recordsIn(events), []);
    } finally {
      await owner.stop();
    }
  } finally {
    await cleanUp(r);
  }
});
