import assert from 'node:assert/strict';
import { realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CommsError, desktopAppOrigin } from '@agentcomms/core';
import { callersIn } from '../../../test/helpers/desktop-origin-callers.mjs';
import { MAY, type StartedApp, startedBy } from '../../../test/helpers/desktop-origins.mjs';
import { run } from '../src/cli/program.ts';
import { rule as harnessRule, withLaneOwner } from './support/lane-harness.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

/*
 * Each of the event service's commands that asks which app started it, run as Agent Comms' own app and as Session
 * Board's would start it (0.39.0, #126): `desktop-origin-callers.mjs` says which may. The check is core's own over a
 * stand-in for `ps` and `codesign`; no event service runs, and a run that may is stopped the moment the app is taken.
 */

const APPROVAL_EXIT = new CommsError('APPROVAL_REQUIRED', 'x').exitCode;

async function cli(
  folder: string,
  args: readonly string[],
  app: StartedApp,
  stop?: () => Error,
): Promise<{ readonly code: number; readonly said: string; readonly asked: number }> {
  const stdin = Object.assign(new PassThrough(), { isTTY: false });
  stdin.end('{}');
  const stdout = Object.assign(new PassThrough(), { isTTY: false });
  const stderr = Object.assign(new PassThrough(), { isTTY: false });
  let said = '';
  for (const stream of [stdout, stderr])
    stream.on('data', (chunk) => {
      said += chunk;
    });
  const origin = startedBy(app, desktopAppOrigin, stop);
  let asked = 0;
  const words = ['--state-dir', join(folder, 'state'), '--config-dir', join(folder, 'config'), '--json', ...args];
  const code = await run(words, {
    env: {},
    desktopOrigin: async (question) => {
      asked += 1;
      return await origin(question);
    },
    streams: { stdin, stdout, stderr },
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { code, said, asked };
}

const rows = callersIn('events-daemon').filter((one) => one.runs.length > 0);

for (const row of rows.filter((one) => one.leavesOut !== true)) {
  test(`${row.what}: Agent Comms may, Session Board ${row.sessionBoard}`, { skip: WINDOWS_SKIP }, async () => {
    const folder = await shortTempDir('aev-origin-callers-');
    try {
      for (const words of row.runs) {
        for (const app of ['agent-comms', 'session-board'] as const) {
          const ran = await cli(folder, words, app, () => new CommsError('NOT_FOUND', MAY));
          const said = `${words.join(' ')}, started by ${app}: ${ran.said}`;
          assert.equal(ran.asked, 1, said);
          if (app === 'agent-comms' || row.sessionBoard === 'yes') {
            assert.ok(ran.said.includes(MAY), said);
            continue;
          }
          assert.equal(ran.code, APPROVAL_EXIT, said);
          assert.match(ran.said, /in the Agent Comms app, or at an interactive terminal/u, said);
          assert.match(ran.said, /the Session Board app started this, and it may only answer approvals/u, said);
        }
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
}

test('check a workflow: the folder and its fix are for the person in Agent Comms, never for Session Board', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async ({ stateDir }) => {
    const folder = await realpath(await shortTempDir('aev-origin-check-'));
    try {
      const document = {
        ...harnessRule(1, []),
        flow: {
          flowVersion: 1,
          start: 'work',
          steps: { work: { kind: 'start-session', in: { folder }, provider: 'claude', mode: 'plan', next: {} } },
          limits: {
            runsPerHour: 10,
            concurrentRuns: 2,
            sessionsPerHour: 2,
            worktreesPerDay: 5,
            linearWritesPerHour: 30,
            eventsPerHour: 120,
            runMs: 259_200_000,
          },
        },
      };
      const words = ['workflow', 'check', JSON.stringify(document)];
      const app = await cli(join(stateDir, '..'), words, 'agent-comms');
      assert.ok(app.said.includes(folder), app.said);
      const board = await cli(join(stateDir, '..'), words, 'session-board');
      assert.deepEqual([board.code, board.asked], [app.code, 1], board.said);
      assert.match(board.said, /"kind":\s*"folder"/u);
      assert.ok(!board.said.includes(folder), 'it hears what an agent does: the kind and the step');
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});
