import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type KillDeps,
  killRefusal,
  ownProcessGroup,
  pidOf,
  signalChildGroup,
  signalGroupOf,
  signalProcess,
  THROWAWAY_VM_MARKER,
  throwawayVm,
} from '../src/kill.ts';

/*
 * The guarded kill (the owner's rule, 2026-11-27). Every call here is given a recording stand-in for `process.kill`:
 * nothing in this file sends a signal. Own pid and own group are made-up numbers, never this test's.
 */

const OWN_PID = 4_100;
const OWN_GROUP = 4_000;

function recorder(overrides: Partial<KillDeps> = {}) {
  const sent: Array<[number, string]> = [];
  const deps: KillDeps = {
    kill: (target, signal) => {
      sent.push([target, signal]);
    },
    ownPid: OWN_PID,
    ownGroup: OWN_GROUP,
    platform: 'darwin',
    ...overrides,
  };
  return { sent, deps };
}

test('a pid is a whole number from 2 up, written as one: never empty, signed, padded or zero-led', () => {
  for (const [value, expected] of [
    [4242, 4242],
    ['4242', 4242],
    [2, 2],
    ['', 'not-a-pid'],
    [' 42', 'not-a-pid'],
    ['42 ', 'not-a-pid'],
    ['4x', 'not-a-pid'],
    ['007', 'not-a-pid'],
    ['00', 'not-a-pid'],
    ['+5', 'not-a-pid'],
    ['0x10', 'not-a-pid'],
    ['1e3', 'not-a-pid'],
    [1.5, 'not-a-pid'],
    [Number.NaN, 'not-a-pid'],
    [Number.POSITIVE_INFINITY, 'not-a-pid'],
    [null, 'not-a-pid'],
    [undefined, 'not-a-pid'],
    [{}, 'not-a-pid'],
    [0, 'reserved-pid'],
    ['0', 'reserved-pid'],
    [1, 'reserved-pid'],
    ['1', 'reserved-pid'],
    [-1, 'reserved-pid'],
    ['-1', 'reserved-pid'],
    [-4242, 'reserved-pid'],
    ['-4242', 'reserved-pid'],
    [2_147_483_648, 'reserved-pid'],
  ] as const)
    assert.equal(pidOf(value), expected, `pidOf(${JSON.stringify(value)})`);
});

test('signalProcess refuses every target that is not a plain other process, and sends nothing', () => {
  for (const [target, refused] of [
    ['', 'not-a-pid'],
    ['abc', 'not-a-pid'],
    ['007', 'not-a-pid'],
    [undefined, 'not-a-pid'],
    [0, 'reserved-pid'],
    [1, 'reserved-pid'],
    [-1, 'reserved-pid'],
    [-4242, 'reserved-pid'],
    [OWN_PID, 'own-pid'],
    [String(OWN_PID), 'own-pid'],
    [OWN_GROUP, 'own-group'],
  ] as const) {
    const { sent, deps } = recorder();
    assert.deepEqual(signalProcess(target, 'SIGTERM', deps), { sent: false, refused }, String(target));
    assert.deepEqual(sent, [], `nothing sent for ${String(target)}`);
  }
});

test('signalProcess sends the named signal to the one positive pid', () => {
  const { sent, deps } = recorder();
  assert.deepEqual(signalProcess(4242, 'SIGKILL', deps), { sent: true });
  assert.deepEqual(signalProcess('4243', 'SIGTERM', deps), { sent: true });
  assert.deepEqual(sent, [
    [4242, 'SIGKILL'],
    [4243, 'SIGTERM'],
  ]);
});

test('a signal is one of the named few: never 0, a number or another name', () => {
  for (const signal of [0, 9, 'SIGSEGV', 'KILL', '', undefined]) {
    const { sent, deps } = recorder();
    assert.deepEqual(signalProcess(4242, signal as NodeJS.Signals, deps), { sent: false, refused: 'not-a-signal' });
    assert.deepEqual(sent, []);
  }
});

test('a group is named only by its leader’s positive pid, and turned into a group kill after the checks', () => {
  const { sent, deps } = recorder();
  assert.deepEqual(signalGroupOf(4242, 'SIGTERM', deps), { sent: true });
  assert.deepEqual(signalGroupOf('4243', 'SIGTERM', deps), { sent: true });
  assert.deepEqual(sent, [
    [-4242, 'SIGTERM'],
    [-4243, 'SIGTERM'],
  ]);
  for (const [leader, refused] of [
    [-4242, 'reserved-pid'],
    ['-4242', 'reserved-pid'],
    [0, 'reserved-pid'],
    [1, 'reserved-pid'],
    ['', 'not-a-pid'],
    ['0042', 'not-a-pid'],
    [OWN_PID, 'own-pid'],
    [OWN_GROUP, 'own-group'],
  ] as const) {
    const other = recorder();
    assert.deepEqual(signalGroupOf(leader, 'SIGKILL', other.deps), { sent: false, refused }, String(leader));
    assert.deepEqual(other.sent, []);
  }
});

test('a group kill is refused when this process’s own group cannot be read; a single kill still goes', () => {
  const { sent, deps } = recorder({ ownGroup: null });
  assert.deepEqual(signalGroupOf(4242, 'SIGKILL', deps), { sent: false, refused: 'own-group-unknown' });
  assert.deepEqual(signalProcess(4242, 'SIGKILL', deps), { sent: true });
  assert.deepEqual(sent, [[4242, 'SIGKILL']]);
});

test('a child’s group only while the child has not exited, by its own pid', () => {
  const { sent, deps } = recorder();
  assert.deepEqual(signalChildGroup({ pid: 4242, exitCode: null, signalCode: null }, 'SIGTERM', deps), { sent: true });
  assert.deepEqual(signalChildGroup({ pid: 4242, exitCode: 0, signalCode: null }, 'SIGTERM', deps), {
    sent: false,
    refused: 'exited',
  });
  assert.deepEqual(signalChildGroup({ pid: 4242, exitCode: null, signalCode: 'SIGTERM' }, 'SIGKILL', deps), {
    sent: false,
    refused: 'exited',
  });
  // A spawn that failed has no pid: never signalled, never as 0.
  assert.deepEqual(signalChildGroup({ pid: undefined, exitCode: null, signalCode: null }, 'SIGKILL', deps), {
    sent: false,
    refused: 'not-a-pid',
  });
  assert.deepEqual(sent, [[-4242, 'SIGTERM']]);
});

test('a system’s refusal is the outcome, never a throw', () => {
  const { deps } = recorder({
    kill: () => {
      throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
    },
  });
  assert.deepEqual(signalProcess(4242, 'SIGTERM', deps), { sent: false, failed: 'ESRCH' });
  assert.deepEqual(signalGroupOf(4242, 'SIGTERM', deps), { sent: false, failed: 'ESRCH' });
});

test('Windows: nothing is sent through here', () => {
  const { sent, deps } = recorder({ platform: 'win32' });
  assert.deepEqual(signalProcess(4242, 'SIGTERM', deps), { sent: false, refused: 'not-posix' });
  assert.deepEqual(signalGroupOf(4242, 'SIGTERM', deps), { sent: false, refused: 'not-posix' });
  assert.deepEqual(sent, []);
});

test('this process’s own group, read once from ps, is refused by the default checks', {
  skip: process.platform === 'win32' && 'no process groups on Windows',
}, () => {
  const group = ownProcessGroup();
  assert.ok(group === null || (Number.isSafeInteger(group) && group >= 2), String(group));
  if (group !== null) {
    // The real checks, with a recorder for the send: this test's own group is never a target.
    assert.equal(killRefusal(group, 'SIGTERM', { group: true, ownPid: OWN_PID }), 'own-group');
    assert.equal(killRefusal(process.pid, 'SIGTERM', { group: false }), 'own-pid');
  }
});

test('a throwaway VM is the variable and the root-owned marker both, and never Windows', () => {
  const marker = (path: string) => path === THROWAWAY_VM_MARKER;
  const none = () => false;
  assert.equal(throwawayVm({ env: { AGENTCOMMS_THROWAWAY_VM: '1' }, exists: marker, platform: 'linux' }), true);
  assert.equal(throwawayVm({ env: { AGENTCOMMS_THROWAWAY_VM: '1' }, exists: none, platform: 'darwin' }), false);
  assert.equal(throwawayVm({ env: {}, exists: marker, platform: 'darwin' }), false);
  for (const value of ['true', 'yes', '0', '', ' 1'])
    assert.equal(throwawayVm({ env: { AGENTCOMMS_THROWAWAY_VM: value }, exists: marker, platform: 'linux' }), false);
  assert.equal(throwawayVm({ env: { AGENTCOMMS_THROWAWAY_VM: '1' }, exists: marker, platform: 'win32' }), false);
});
