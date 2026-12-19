import assert from 'node:assert/strict';
import { type ChildProcess, type SpawnOptions, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { chmod, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { signalProcess } from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { REAL_SIGNALS_SKIP } from '../../../test/helpers/throwaway-vm.mjs';
import { superviseTurn, type WatchdogControl } from '../src/runtime/native-turn-supervisor.ts';
import {
  endMarked,
  type ProcessStart,
  parseMarked,
  psMarked,
  signalMarked,
  WATCHDOG_EXIT,
  type WatchdogEnd,
} from '../src/runtime/run-groups.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * A native turn's marker and watchdog (design 2026-11-21 §7.4). The watchdog's logic is proven first with stand-ins for
 * every effect — the spawn, the group kill, the sweep and the pipe — that record what would be sent and send nothing.
 *
 * The tests after those run the real watchdog, `ps` and `endMarked` against stand-in programs (a Node script in a
 * throwaway folder that prints a line, starts a helper in a process group of its own, so only the marker can find it,
 * and then waits, exits or ignores SIGTERM). They send real group kills and kill pids found by `ps`: on a throwaway VM
 * only (owner's rule, 2026-11-27; `test/helpers/throwaway-vm.mjs`). No real CLI runs.
 */

const POSIX_ONLY: string | false = process.platform === 'win32' && 'process groups are POSIX only';
const REAL_SIGNALS: string | false = POSIX_ONLY || REAL_SIGNALS_SKIP;
const WATCHDOG = fileURLToPath(new URL('../src/runtime/native-turn-watchdog.ts', import.meta.url));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(check: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** The stand-in `claude`: `behaviour` is `exit`, `hang` or `stubborn` (ignores SIGTERM). */
async function standIn(folder: string, pids: string): Promise<string> {
  const program = join(folder, 'claude');
  await writeFile(
    program,
    `#!${process.execPath}
const { spawn } = require('node:child_process');
const { appendFileSync } = require('node:fs');
const behaviour = process.argv[2];
const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
appendFileSync(${JSON.stringify(pids)}, process.pid + ' ' + helper.pid + '\\n');
process.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', marker: process.env.AGENTCOMMS_TURN }) + '\\n');
if (behaviour === 'stubborn') process.on('SIGTERM', () => {});
if (behaviour === 'exit') { helper.unref(); setTimeout(() => process.exit(3), 100); }
else setInterval(() => {}, 1000);
`,
    { mode: 0o755 },
  );
  return program;
}

interface Turn {
  readonly child: ChildProcess;
  readonly lines: Promise<WatchdogEnd[]>;
  readonly stdout: Promise<string>;
  readonly exit: Promise<number | null>;
}

function watchdog(program: string, marker: string, behaviour: string, deadlineMs: number, cwd: string): Turn {
  const child = spawn(
    process.execPath,
    [
      '--experimental-strip-types',
      '--disable-warning=ExperimentalWarning',
      WATCHDOG,
      String(deadlineMs),
      '300',
      program,
      behaviour,
    ],
    { cwd, env: { PATH: '/usr/bin:/bin', AGENTCOMMS_TURN: marker }, stdio: ['pipe', 'pipe', 'ignore', 'pipe'] },
  );
  const control = child.stdio[3] as NodeJS.ReadableStream;
  const lines = new Promise<WatchdogEnd[]>((resolve) => {
    let text = '';
    control.on('data', (chunk) => {
      text += String(chunk);
    });
    control.on('close', () =>
      resolve(
        text
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => JSON.parse(line) as WatchdogEnd),
      ),
    );
    control.on('error', () => resolve([]));
  });
  const stdout = new Promise<string>((resolve) => {
    let text = '';
    child.stdout?.on('data', (chunk) => {
      text += String(chunk);
    });
    child.stdout?.on('close', () => resolve(text));
  });
  const exit = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
  child.stdin?.end();
  return { child, lines, stdout, exit };
}

/** The pids the stand-in wrote: its own and its helper's. */
function pidsIn(path: string): number[] {
  try {
    return readFileSync(path, 'utf8')
      .split(/\s+/u)
      .filter((word) => word !== '')
      .map(Number);
  } catch {
    return [];
  }
}

async function started(path: string): Promise<number[]> {
  await until(() => pidsIn(path).length >= 2);
  return pidsIn(path);
}

test('ps -E lines: only a word that is exactly the marker counts', () => {
  const marker = 'ab'.repeat(16);
  const text = [
    `  412 Sat Nov 21 14:31:26 2026 /usr/bin/claude -p HOME=/Users/jo AGENTCOMMS_TURN=${marker} PATH=/usr/bin`,
    `  413 Sat Nov 21 14:31:27 2026 /bin/grep AGENTCOMMS_TURN=${marker}x`,
    `  414 Sat Nov 21 14:31:28 2026 /bin/cat AGENTCOMMS_TURN=${'cd'.repeat(16)}`,
    `    1 Sat Nov 21 14:00:00 2026 /sbin/launchd AGENTCOMMS_TURN=${marker}`,
    'not a line',
  ].join('\n');
  assert.deepEqual(parseMarked(text, marker), [{ pid: 412, startedAt: 'Sat Nov 21 14:31:26 2026' }]);
});

test('a marked process is signalled only while its start is the one listed, never this process or one left out', {
  skip: WINDOWS_SKIP,
}, async () => {
  const marker = 'ef'.repeat(16);
  const listed: ProcessStart[] = [
    { pid: 500, startedAt: 'Sat Nov 21 14:31:26 2026' },
    { pid: 501, startedAt: 'Sat Nov 21 14:31:27 2026' },
    { pid: process.pid, startedAt: 'Sat Nov 21 14:31:28 2026' },
    { pid: 502, startedAt: 'Sat Nov 21 14:31:29 2026' },
  ];
  listed.push({ pid: 503, startedAt: 'Sat Nov 21 14:31:30 2026' });
  const sent: Array<[number, string]> = [];
  const asked: Array<[number, string]> = [];
  const count = await signalMarked(marker, 'SIGTERM', {
    marked: async () => listed,
    // Each read again by itself: 501's pid was freed and given to another process since it was listed; 503 is the
    // same process, but its own environment no longer carries the marker.
    still: async (pid, seen) => {
      asked.push([pid, seen]);
      if (pid === 501) return { pid, startedAt: 'Sun Nov 22 09:00:00 2026' };
      if (pid === 503) return null;
      return { pid, startedAt: listed.find((entry) => entry.pid === pid)?.startedAt ?? '' };
    },
    kill: (pid, signal) => sent.push([pid, signal]),
    except: [502],
  });
  assert.equal(count, 1);
  assert.deepEqual(sent, [[500, 'SIGTERM']]);
  assert.deepEqual(
    asked,
    [
      [500, marker],
      [501, marker],
      [503, marker],
    ],
    'each one read again by its own pid and the marker, just before its signal; never this process or one left out',
  );
  assert.equal(
    await signalMarked('not-a-marker', 'SIGKILL', { marked: async () => listed, kill: () => assert.fail() }),
    0,
  );
});

/** A stand-in for `claude` as the watchdog sees it: a pid, and an exit only when a test says so. */
class FakeChild extends EventEmitter {
  pid: number | undefined = 4_242;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  exitWith(code: number | null, signal: NodeJS.Signals | null): void {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit('exit', code, signal);
  }
}

/** The pipe to the event service, recorded. */
class FakeControl extends EventEmitter implements WatchdogControl {
  readonly lines: WatchdogEnd[] = [];
  ended = false;
  write(line: string): boolean {
    this.lines.push(JSON.parse(line) as WatchdogEnd);
    return true;
  }
  resume(): this {
    return this;
  }
  end(): this {
    this.ended = true;
    return this;
  }
  destroy(): this {
    return this;
  }
}

/**
 * One turn under a watchdog whose every effect is a stand-in: `behaviour` says what the stand-in `claude` does when its
 * group is sent SIGTERM (`hang` ends of it, `stubborn` waits for SIGKILL). Nothing is sent to any process.
 */
function fakeTurn(behaviour: 'hang' | 'stubborn' | 'exit', deadlineMs: number) {
  const marker = 'ab'.repeat(16);
  const child = new FakeChild();
  const control = new FakeControl();
  const groupSignals: string[] = [];
  const sweeps: Array<{ marker: string; graceMs: number; except: readonly number[] }> = [];
  const spawned: Array<{ program: string; args: readonly string[]; options: SpawnOptions }> = [];
  const ended = superviseTurn(
    [String(deadlineMs), '20', '/opt/claude/bin/claude', '-p', '--verbose'],
    {
      PATH: '/usr/bin:/bin',
      AGENTCOMMS_TURN: marker,
    },
    {
      spawn: (program, args, options) => {
        spawned.push({ program, args, options });
        if (behaviour === 'exit') setTimeout(() => child.exitWith(3, null), 10);
        return child as unknown as ChildProcess;
      },
      endGroup: (target, signal) => {
        assert.equal(target, child as unknown as ChildProcess, 'only the child it started');
        // As core's `signalChildGroup`: nothing once the child has exited.
        if (child.exitCode !== null || child.signalCode !== null) return;
        groupSignals.push(signal);
        if (signal === 'SIGKILL' || behaviour === 'hang') setImmediate(() => child.exitWith(null, signal));
      },
      endMarked: async (seen, graceMs, options) => {
        sweeps.push({ marker: seen, graceMs, except: options.except });
        return 0;
      },
      control: () => control,
      pid: 7_777,
      cwd: '/work/acme-site-wt/ns-4f2a91c0',
    },
  );
  // A real child holds the event loop open until it exits; this stand-in does not, so the turn holds it instead.
  const held = setInterval(() => undefined, 1_000);
  void ended.finally(() => clearInterval(held));
  return { ended, child, control, groupSignals, sweeps, spawned, marker };
}

test('the watchdog starts the program at its exact path, in a group of its own, with the service’s pipes', async () => {
  const turn = fakeTurn('exit', 60_000);
  assert.equal(await turn.ended, 0);
  assert.equal(turn.spawned.length, 1);
  const [only] = turn.spawned;
  assert.equal(only?.program, '/opt/claude/bin/claude');
  assert.deepEqual(only?.args, ['-p', '--verbose']);
  assert.equal(only?.options.detached, true, 'its own group, so the group kill reaches all it starts');
  assert.equal(only?.options.shell, false);
  assert.deepEqual(only?.options.stdio, [0, 1, 'ignore']);
  assert.equal(only?.options.cwd, '/work/acme-site-wt/ns-4f2a91c0');
  assert.equal((only?.options.env as NodeJS.ProcessEnv | undefined)?.AGENTCOMMS_TURN, turn.marker);
  assert.deepEqual(turn.groupSignals, [], 'a turn that exits on its own is sent nothing');
  assert.deepEqual(turn.control.lines, [{ end: 'exited', code: 3, signal: null }]);
  assert.deepEqual(turn.sweeps, [{ marker: turn.marker, graceMs: 20, except: [7_777] }], 'swept, never itself');
  assert.equal(turn.control.ended, true);
});

test('the deadline ends the turn’s group with SIGTERM, then SIGKILL after the grace when it will not go', async () => {
  const hang = fakeTurn('hang', 30);
  assert.equal(await hang.ended, WATCHDOG_EXIT.deadline);
  assert.deepEqual(hang.groupSignals, ['SIGTERM']);
  assert.deepEqual(hang.control.lines, [{ end: 'deadline' }]);
  assert.equal(hang.sweeps.length, 1);
  const stubborn = fakeTurn('stubborn', 30);
  assert.equal(await stubborn.ended, WATCHDOG_EXIT.deadline);
  assert.deepEqual(stubborn.groupSignals, ['SIGTERM', 'SIGKILL']);
  assert.deepEqual(stubborn.control.lines, [{ end: 'deadline' }]);
});

test('the event service gone: its pipe closing ends the turn’s group, once', async () => {
  const turn = fakeTurn('hang', 60_000);
  await new Promise((resolve) => setTimeout(resolve, 20));
  turn.control.emit('end');
  turn.control.emit('close');
  turn.control.emit('error');
  assert.equal(await turn.ended, WATCHDOG_EXIT.parentGone);
  assert.deepEqual(turn.groupSignals, ['SIGTERM'], 'one end, however the pipe says it closed');
  assert.deepEqual(turn.control.lines, [{ end: 'exited', code: null, signal: 'SIGTERM' }]);
});

test('a program that cannot start, and arguments that are not the watchdog’s, start nothing and signal nothing', async () => {
  const control = new FakeControl();
  const groupSignals: string[] = [];
  const deps = {
    control: () => control,
    endGroup: (_child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL') => {
      groupSignals.push(signal);
    },
    endMarked: async () => 0,
  };
  const marker = { AGENTCOMMS_TURN: 'cd'.repeat(16) };
  assert.equal(
    await superviseTurn(['1000', '20', '/opt/claude/bin/claude'], marker, {
      ...deps,
      spawn: () => {
        throw new Error('ENOENT');
      },
    }),
    WATCHDOG_EXIT.notStarted,
  );
  assert.deepEqual(control.lines, [{ end: 'not-started' }]);
  const held = setInterval(() => undefined, 1_000);
  const failed = new FakeChild();
  failed.pid = undefined;
  const ended = superviseTurn(['1000', '20', '/opt/claude/bin/claude'], marker, {
    ...deps,
    control: () => null,
    spawn: () => {
      setImmediate(() => failed.emit('error', new Error('ENOENT')));
      return failed as unknown as ChildProcess;
    },
  });
  assert.equal(await ended, WATCHDOG_EXIT.notStarted);
  clearInterval(held);
  let spawned = 0;
  for (const args of [
    ['0', '20', '/opt/claude/bin/claude'],
    ['1000', '-1', '/opt/claude/bin/claude'],
    ['1000', '20', 'claude'],
    ['1000', '20'],
  ])
    assert.equal(await superviseTurn(args, marker, { ...deps, spawn: () => assert.fail(String(spawned++)) }), 2);
  assert.equal(await superviseTurn(['1000', '20', '/opt/claude/bin/claude'], { AGENTCOMMS_TURN: 'x' }, deps), 2);
  assert.deepEqual(groupSignals, []);
});

test('this machine’s ps finds a process by its marker, and endMarked ends it', { skip: REAL_SIGNALS }, async () => {
  const marker = randomBytes(16).toString('hex');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    env: { PATH: '/usr/bin:/bin', AGENTCOMMS_TURN: marker },
    stdio: 'ignore',
    detached: true,
  });
  try {
    await until(() => child.pid !== undefined);
    await until(() => false, 300).catch(() => undefined);
    const found = await psMarked(marker);
    assert.deepEqual(
      found.map((entry) => entry.pid),
      [child.pid],
    );
    assert.equal(await psMarked(randomBytes(16).toString('hex')).then((list) => list.length), 0);
    await endMarked(marker, 200);
    await until(() => child.exitCode !== null || child.signalCode !== null);
  } finally {
    child.kill('SIGKILL');
  }
});

for (const [what, behaviour, deadlineMs, expected] of [
  ['the deadline ends the turn and whatever it started', 'hang', 1_500, 'deadline'],
  ['a turn that ignores SIGTERM is killed after the grace', 'stubborn', 1_500, 'deadline'],
  ['a turn that exits says its code, and its helpers are swept', 'exit', 60_000, 'exited'],
] as const)
  test(`the watchdog: ${what}`, { skip: REAL_SIGNALS, timeout: 60_000 }, async () => {
    const folder = await shortTempDir('aev-wd-');
    const marker = randomBytes(16).toString('hex');
    const pidsFile = join(folder, 'pids');
    const started_: number[] = [];
    let turn: Turn | null = null;
    try {
      await chmod(folder, 0o700);
      const program = await standIn(folder, pidsFile);
      turn = watchdog(program, marker, behaviour, deadlineMs, folder);
      started_.push(...(await started(pidsFile)));
      const lines = await turn.lines;
      const code = await turn.exit;
      const [end] = lines;
      assert.equal(end?.end, expected);
      if (expected === 'deadline') assert.equal(code, WATCHDOG_EXIT.deadline);
      else {
        assert.deepEqual(end, { end: 'exited', code: 3, signal: null });
        assert.equal(code, 0);
      }
      // The stream reached the service straight from the program, the marker in its environment.
      assert.match(await turn.stdout, new RegExp(marker, 'u'));
      for (const pid of started_) await until(() => !alive(pid));
    } finally {
      turn?.child.kill('SIGKILL');
      // The pids its own stand-in wrote (the owner's one exception), through core's guarded kill.
      for (const pid of started_) if (alive(pid)) signalProcess(pid, 'SIGKILL');
      await rm(folder, { recursive: true, force: true });
    }
  });

test('the event service gone: the pipe closes and the watchdog ends the turn', {
  skip: REAL_SIGNALS,
  timeout: 60_000,
}, async () => {
  const folder = await shortTempDir('aev-wd-');
  const marker = randomBytes(16).toString('hex');
  const pidsFile = join(folder, 'pids');
  const started_: number[] = [];
  let turn: Turn | null = null;
  try {
    await chmod(folder, 0o700);
    const program = await standIn(folder, pidsFile);
    turn = watchdog(program, marker, 'hang', 60_000, folder);
    started_.push(...(await started(pidsFile)));
    (turn.child.stdio[3] as NodeJS.WritableStream & { destroy(): void }).destroy();
    const code = await turn.exit;
    assert.equal(code, WATCHDOG_EXIT.parentGone);
    for (const pid of started_) await until(() => !alive(pid));
  } finally {
    turn?.child.kill('SIGKILL');
    for (const pid of started_) if (alive(pid)) signalProcess(pid, 'SIGKILL');
    await rm(folder, { recursive: true, force: true });
  }
});
