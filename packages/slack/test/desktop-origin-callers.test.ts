import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { type AppOriginCheck, CommsError, desktopAppOrigin, SESSION_BOARD_REFUSED } from '@agentcomms/core';
import { callersIn } from '../../../test/helpers/desktop-origin-callers.mjs';
import { MAY, startedBy } from '../../../test/helpers/desktop-origins.mjs';
import { run } from '../src/cli/program.ts';
import { type Harness, newHarness } from './support/harness.ts';
import { LISTENER_COMMAND } from './support/listener.ts';

/*
 * Each of Slack's commands that asks which app started it, run as Agent Comms' own app and as Session Board's would
 * start it (0.39.0, #126): `desktop-origin-callers.mjs` says which may. The check is core's own over a stand-in for `ps`
 * and `codesign`, and a run that may is stopped the moment the app is taken, so nothing is approved, changed or stored.
 */

const stop = () => new CommsError('NOT_FOUND', MAY);

async function slack(harness: Harness, argv: string[], appOrigin: AppOriginCheck) {
  let stdout = '';
  const out = new PassThrough();
  out.on('data', (chunk) => {
    stdout += String(chunk);
  });
  const input = new PassThrough();
  input.end('{"code":"ABCD"}');
  const code = await run(argv, {
    core: harness.core,
    env: harness.env,
    platform: 'darwin',
    exchange: (params) => harness.exchange(params),
    streams: {
      stdout: Object.assign(out, { isTTY: false }),
      stderr: Object.assign(new PassThrough(), { isTTY: false }),
      stdin: Object.assign(input, { isTTY: false }),
    },
    openBrowser: () => {
      throw new Error('the CLI opened a browser itself');
    },
    probe: (request, init) => harness.probe(request, init),
    listenerCommand: LISTENER_COMMAND,
    appOrigin,
  });
  return { code, stdout };
}

for (const row of callersIn('slack').filter((one) => one.runs.length > 0)) {
  test(`${row.check}: Agent Comms may, Session Board ${row.sessionBoard}`, async () => {
    const harness = await newHarness();
    await harness.addWorkspace({ alias: 'acme', mode: 'send', sendPolicy: 'confirm' });
    const cli = (words: string[], appOrigin: AppOriginCheck) => slack(harness, words, appOrigin);
    for (const words of row.runs) {
      for (const app of ['agent-comms', 'session-board'] as const) {
        const ran = await cli([...words, '--json'], startedBy(app, desktopAppOrigin, stop));
        const said = `${words.join(' ')}, started by ${app}: ${ran.stdout}`;
        const { error } = JSON.parse(ran.stdout.trim().split('\n')[0] ?? '{}') as {
          error?: { code: string; message: string; details?: { reason?: string } };
        };
        if (app === 'agent-comms' || row.sessionBoard === 'yes') {
          assert.equal(error?.message, MAY, said);
          continue;
        }
        assert.equal(ran.code, 10, said);
        assert.equal(error?.code, 'APPROVAL_REQUIRED', said);
        assert.equal(error?.details?.reason, SESSION_BOARD_REFUSED, said);
        assert.match(error?.message ?? '', /only the Agent Comms app/u, said);
        assert.match(error?.message ?? '', /the Session Board app started this/u, said);
      }
    }
  });
}
