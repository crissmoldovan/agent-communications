import assert from 'node:assert/strict';
import { chmod, rm, writeFile } from 'node:fs/promises';
import { createConnection, type Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CommsError, type DesktopOrigin } from '@agentcomms/core';
import { run as cliRun, type EventsCliStreams } from '../src/cli/program.ts';
import { EventControlClient } from '../src/control/client.ts';
import { controlEndpoint } from '../src/control/endpoint.ts';
import { newInstanceRecord, writeInstance } from '../src/control/instance.ts';
import { ControlFrameReader, encodeControlFrame, MAX_CONTROL_FRAME_BYTES } from '../src/control/protocol.ts';
import { type RunningControlServer, startControlServer } from '../src/control/server.ts';
import { ensureEventPaths, ensureEventSocketDirectory, eventPaths } from '../src/runtime/paths.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';

/*
 * A reply too large for one control frame (discover hand-over design 2026-11-22 §7, §9; plan W4): the control server
 * answers FRAME_TOO_LARGE, with the request's id and the fixed words, instead of failing to encode it, and the
 * connection goes on answering. The client and the CLI say so in those words. The control server here is the real
 * one, over a stand-in handler, in a throwaway state folder; no owner, account or channel is involved.
 */

const TOKEN = 'a'.repeat(64);
const WORDS = 'the answer is too large for one frame';
const BAD_DATA_EXIT = new CommsError('BAD_DATA', 'x').exitCode;
const ATTESTED = async (): Promise<DesktopOrigin> => ({ ok: true, build: 'release', identifier: 'x' });

/** What the stand-in handler answers: 70 KiB for `big`, a little for anything else. */
async function answer(request: { readonly operation: string }): Promise<unknown> {
  if (request.operation === 'big' || request.operation === 'workflow-cases-list')
    return { text: 'x'.repeat(70 * 1024) };
  if (request.operation === 'big-failure') throw new CommsError('USAGE', 'x'.repeat(70 * 1024));
  return { small: true };
}

/** The real control server in a state folder laid out as an owner lays it out, its socket the person's alone. */
async function served(stateDir: string): Promise<RunningControlServer> {
  const paths = eventPaths(stateDir);
  await ensureEventPaths(paths);
  await ensureEventSocketDirectory(paths);
  const endpoint = controlEndpoint(paths);
  const control = await startControlServer({ endpoint, token: TOKEN, verifyEndpoint: async () => {}, handle: answer });
  await chmod(endpoint, 0o600);
  await writeFile(paths.controlToken, `${TOKEN}\n`, { mode: 0o600 });
  await writeInstance(paths, newInstanceRecord(endpoint, TOKEN));
  return control;
}

/** One connection, frame by frame: each written value is answered by the next frame read. */
function connection(endpoint: string): Promise<{
  readonly ask: (value: unknown) => Promise<Record<string, unknown>>;
  readonly socket: Socket;
}> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(endpoint);
    const reader = new ControlFrameReader();
    const waiting: ((frame: Record<string, unknown>) => void)[] = [];
    socket.on('data', (chunk: Buffer) => {
      for (const frame of reader.push(chunk)) waiting.shift()?.(frame as Record<string, unknown>);
    });
    socket.once('error', reject);
    socket.once('connect', () =>
      resolve({
        socket,
        ask: (value) =>
          new Promise((answered) => {
            waiting.push(answered);
            socket.write(encodeControlFrame(value));
          }),
      }),
    );
  });
}

test('CTRL frame: a reply too large for one frame answers FRAME_TOO_LARGE, and the connection goes on', {
  skip: WINDOWS_SKIP,
}, async (t) => {
  const stateDir = await shortTempDir('aev-frame-');
  let control: RunningControlServer | undefined;
  let socket: Socket | undefined;
  try {
    try {
      control = await served(stateDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        t.skip('EPERM: the sandbox blocks the Unix socket');
        return;
      }
      throw error;
    }
    const opened = await connection(controlEndpoint(eventPaths(stateDir)));
    socket = opened.socket;
    const hello = await opened.ask({ hello: { supportedVersions: [1], token: TOKEN, client: { name: 'events-cli' } } });
    assert.equal(hello.ok, true);
    const request = (requestId: string, operation: string) => ({
      version: hello.version,
      requestId,
      session: hello.session,
      operation,
      args: {},
    });
    assert.ok(JSON.stringify(await answer({ operation: 'big' })).length > MAX_CONTROL_FRAME_BYTES);
    assert.deepEqual(await opened.ask(request('req-1', 'big')), {
      ok: false,
      requestId: 'req-1',
      error: { code: 'FRAME_TOO_LARGE', message: WORDS, retryable: false },
    });
    // A failure too large to say is too large in the same words.
    assert.deepEqual(await opened.ask(request('req-2', 'big-failure')), {
      ok: false,
      requestId: 'req-2',
      error: { code: 'FRAME_TOO_LARGE', message: WORDS, retryable: false },
    });
    // The connection was not ended: the next request on it is answered.
    assert.deepEqual(await opened.ask(request('req-3', 'small')), {
      ok: true,
      requestId: 'req-3',
      data: { small: true },
    });

    // The client says it in those words.
    await assert.rejects(
      new EventControlClient({ stateDir }).request('big'),
      (error: unknown) => error instanceof CommsError && error.message === WORDS,
    );
    assert.deepEqual(await new EventControlClient({ stateDir }).request('small'), { small: true });
  } finally {
    socket?.destroy();
    await control?.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});

test('CTRL frame: the CLI ends with the failure, in those words, when its answer is too large for one frame', {
  skip: WINDOWS_SKIP,
}, async (t) => {
  const stateDir = await shortTempDir('aev-frame-cli-');
  let control: RunningControlServer | undefined;
  try {
    try {
      control = await served(stateDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') {
        t.skip('EPERM: the sandbox blocks the Unix socket');
        return;
      }
      throw error;
    }
    const stdin = Object.assign(new PassThrough(), { isTTY: false });
    stdin.end('');
    const stdout = Object.assign(new PassThrough(), { isTTY: false });
    const stderr = Object.assign(new PassThrough(), { isTTY: false });
    let out = '';
    let err = '';
    stdout.on('data', (chunk) => {
      out += String(chunk);
    });
    stderr.on('data', (chunk) => {
      err += String(chunk);
    });
    const streams: EventsCliStreams = { stdin, stdout, stderr };
    const code = await cliRun(['--state-dir', stateDir, 'workflow', 'cases', 'list', 'client-asks', '--json'], {
      env: {},
      streams,
      desktopOrigin: ATTESTED,
    });
    assert.equal(code, BAD_DATA_EXIT, err);
    assert.equal(err.trim(), WORDS);
    assert.equal(out, '', 'nothing half-written');
  } finally {
    await control?.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});
