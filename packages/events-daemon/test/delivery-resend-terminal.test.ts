import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { run } from '../src/cli/program.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

/**
 * `agent-events delivery resend` at a terminal (security review of phase 7b, L6): the app's Do it in Terminal opens these
 * words there, so the person confirms by typing the delivery's short id before anything is sent, as binding a lane asks
 * for its name. Every case stops before the owner, or reaches it only once the id is typed: no event service runs here.
 */

/**
 * Runs the CLI. `typed` makes it an interactive terminal (every stream a TTY) where the person types that line when
 * asked; without it the streams are pipes, as an agent's or a script's are.
 */
async function cli(argv: readonly string[], env: NodeJS.ProcessEnv, options: { readonly typed?: string } = {}) {
  const tty = options.typed !== undefined;
  const stdin = Object.assign(new PassThrough(), { isTTY: tty });
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = '';
  let err = '';
  stdout.on('data', (chunk) => {
    out += chunk;
  });
  stderr.on('data', (chunk) => {
    err += chunk;
  });
  if (options.typed !== undefined) stdin.write(`${options.typed}\n`);
  const code = await run(argv, {
    env,
    // Off a terminal the CLI asks whether the Agent Comms app started it: here it did not.
    desktopOrigin: async () => ({ ok: false, reason: 'not-agent-comms' }),
    streams: {
      stdin,
      stdout: Object.assign(stdout, { isTTY: tty }),
      stderr: Object.assign(stderr, { isTTY: tty }),
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  return { code, out, err };
}

const DELIVERY = '0f2b7c9a-3d41-4e5f-8a6b-1c2d3e4f5a6b';
const SHORT = '0f2b7c9a';

test('at a terminal, delivery resend sends nothing until the person types the delivery’s short id', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('events-resend-terminal-');
  try {
    const resend = ['--state-dir', stateDir, 'delivery', 'resend', DELIVERY];
    // Asked, with the short id to type; a wrong or empty answer sends nothing, before the owner is asked.
    for (const typed of ['', 'yes', DELIVERY, '0f2b7c9b', SHORT.toUpperCase()]) {
      const wrong = await cli(resend, {}, { typed });
      assert.equal(wrong.code, 10, `${JSON.stringify(typed)}: ${wrong.err}`);
      assert.match(wrong.err, new RegExp(`Type ${SHORT} to send it`, 'u'), 'the person was asked');
      assert.match(wrong.err, new RegExp(`the id typed was not ${SHORT}, so nothing was sent`, 'u'));
      assert.doesNotMatch(wrong.err, /not running/u, 'refused before the owner is asked');
      assert.equal(wrong.out, '');
    }
    // A terminal that closes before the person types a line sends nothing, and does not wait for ever.
    const closedStdin = Object.assign(new PassThrough(), { isTTY: true });
    closedStdin.end();
    const silent = await run(resend, {
      env: {},
      streams: {
        stdin: closedStdin,
        stdout: Object.assign(new PassThrough(), { isTTY: true }),
        stderr: Object.assign(new PassThrough(), { isTTY: true }),
      },
    });
    assert.equal(silent, 10);
    // The short id, typed: it goes on to the owner, which is not running here.
    const typed = await cli(resend, {}, { typed: `  ${SHORT}  ` });
    assert.equal(typed.code, 66, `the id, typed, reaches the owner: ${typed.err}`);
    assert.match(typed.err, /not running/u);
    // An agent's shell and a pipe the app did not start are refused as before, and are never asked to type anything.
    const agent = await cli(resend, { CLAUDECODE: '1' }, { typed: SHORT });
    assert.equal(agent.code, 10, agent.err);
    assert.doesNotMatch(agent.err, /Type .* to send it/u);
    const piped = await cli(resend, {});
    assert.equal(piped.code, 10, piped.err);
    assert.doesNotMatch(piped.err, /Type .* to send it/u);
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
