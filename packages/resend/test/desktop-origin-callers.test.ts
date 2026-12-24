import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { type AppOriginCheck, CommsError, desktopAppOrigin, SESSION_BOARD_REFUSED } from '@agentcomms/core';
import { callersIn } from '../../../test/helpers/desktop-origin-callers.mjs';
import { MAY, startedBy } from '../../../test/helpers/desktop-origins.mjs';
import { FULL, type Harness, newHarness } from './support/harness.ts';

/*
 * Each of Resend's commands that asks which app started it, run as Agent Comms' own app and as Session Board's would
 * start it (0.39.0, #126): `desktop-origin-callers.mjs` says which may. The check is core's own over a stand-in for `ps`
 * and `codesign`, and a run that may is stopped the moment the app is taken, so nothing is approved, changed or stored.
 */

const stop = () => new CommsError('NOT_FOUND', MAY);

let harness: Harness;
afterEach(async () => {
  await harness?.close();
});

for (const row of callersIn('resend').filter((one) => one.runs.length > 0)) {
  test(`${row.check}: Agent Comms may, Session Board ${row.sessionBoard}`, async () => {
    harness = await newHarness();
    await harness.addAccount({ name: 'acme/resend', mode: 'send', sendPolicy: 'confirm' });
    const cli = (words: string[], appOrigin: AppOriginCheck) =>
      harness.cli(words, { appOrigin, stdin: words.includes('--key-stdin') ? FULL : '{"code":"ABCD"}' });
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
