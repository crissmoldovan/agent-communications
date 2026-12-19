import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { DesktopOrigin } from '@agentcomms/core';
import { run } from '../src/cli/program.ts';
import { MCP_SERVER_MARKER } from '../src/targets/queue.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

/*
 * Binding a lane from the Agent Comms app (screens rework §8; routing design B1's note of 2026-11-16): the attested app,
 * with the lane's name the person typed there on stdin. No owner runs here, so a bind the person made reaches the owner
 * and is told it is not running (66); every refusal comes before that, and before stdin is read.
 */

const SESSION = '25f971a3-0c69-44e3-971c-3a4656afa986';
const RELEASE: DesktopOrigin = { ok: true, build: 'release', identifier: 'com.cueplusplus.agentcomms' };

async function fromApp(
  argv: readonly string[],
  options: { readonly typed?: string; readonly origin?: DesktopOrigin; readonly env?: NodeJS.ProcessEnv } = {},
) {
  const stdin = new PassThrough();
  stdin.end(options.typed);
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = '';
  let err = '';
  stdout.on('data', (chunk) => {
    out += String(chunk);
  });
  stderr.on('data', (chunk) => {
    err += String(chunk);
  });
  let asked = 0;
  const code = await run(argv, {
    env: options.env ?? {},
    streams: { stdin, stdout, stderr },
    desktopOrigin: async () => {
      asked += 1;
      return options.origin ?? RELEASE;
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { code, out, err, asked };
}

test('B1’s note: the attested app binds a lane with the name the person typed in it, on stdin', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('events-lane-app-');
  try {
    const bind = ['--state-dir', stateDir, '--json', 'lane', 'bind', 'david', '--window', SESSION];
    for (const typed of ['david\n', 'david', '  david  \n']) {
      const person = await fromApp(bind, { typed });
      assert.equal(person.code, 66, `the typed name reaches the owner: ${person.err}`);
      assert.match(person.err, /not running/u);
      assert.equal(person.asked, 1, 'the app was attested first');
      assert.doesNotMatch(person.err, /Type the lane’s name/u, 'the app asked, not this process');
    }
    for (const [typed, reason] of [
      ['billing\n', /the name typed was not david, so nothing was bound/u],
      ['', /the name typed was not david, so nothing was bound/u],
      ['David\n', /the name typed was not david, so nothing was bound/u],
      ['david\ndavid\n', /one line/u],
      [`${'d'.repeat(300)}\n`, /too long/u],
    ] as const) {
      const wrong = await fromApp(bind, { typed });
      assert.equal(wrong.code === 10 || wrong.code === 64, true, `${JSON.stringify(typed)}: ${wrong.code}`);
      assert.match(wrong.err, reason, wrong.err);
      assert.doesNotMatch(wrong.err, /not running/u, 'refused before the owner is asked');
      assert.equal(wrong.out, '');
    }
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('B1’s note: an agent, the MCP server, a process the app did not start and an app nothing attests bind nothing', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('events-lane-app-refused-');
  try {
    const bind = ['--state-dir', stateDir, '--json', 'lane', 'bind', 'david', '--window', SESSION];
    for (const marker of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_SANDBOX', 'CURSOR_AGENT']) {
      const agent = await fromApp(bind, { typed: 'david\n', env: { [marker]: '1' } });
      assert.equal(agent.code, 10, marker);
      assert.match(agent.err, /only a person at an interactive terminal can bind a lane/u);
      assert.equal(agent.asked, 0, `${marker}: an agent's shell is refused before the app is even asked about`);
    }
    const mcp = await fromApp(bind, { typed: 'david\n', env: { [MCP_SERVER_MARKER]: '1' } });
    assert.equal(mcp.code, 10);
    assert.equal(mcp.asked, 0);
    for (const [origin, reason] of [
      [
        { ok: false, reason: 'not-agent-comms' },
        /only a person can bind a lane: in the Agent Comms app, or at an interactive terminal/u,
      ],
      [
        { ok: false, reason: 'unattested-platform' },
        /at your terminal, with the event service's lane bind david --window/u,
      ],
      [{ ok: false, reason: 'check-timed-out' }, /too busy to check in time/u],
      [{ ok: false, reason: 'outside-test-profile', outside: 'state folder' }, /test/u],
    ] as const) {
      const refused = await fromApp(bind, { typed: 'david\n', origin: origin as DesktopOrigin });
      assert.notEqual(refused.code, 0, origin.reason);
      assert.notEqual(refused.code, 66, `${origin.reason}: the owner is never asked`);
      assert.match(refused.err, reason, refused.err);
    }
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
