import type net from 'node:net';
import { CommsError } from '@agentcomms/core';
import { LOCAL_SYSTEM_ONE_PATH, localSetupEndpoint, localSetupModel } from '../domain/judge-setup.ts';
import {
  addressSetDigest,
  connectPinnedTcp,
  openPinnedConnection,
  PinnedResponseError,
  preparePinnedConnection,
  requestBytesForPinnedConnection,
  streamPinnedResponseTo,
} from '../network/pinned-connection.ts';

/**
 * Getting a local model onto this Mac (screens rework §9: "`ollama pull` from the service"): what `ollama pull <model>`
 * does, asked of the person's own Ollama at its loopback address, so the app can start it and show how far it has got
 * rather than send the person to a terminal. Ollama's `POST /api/pull`, as https://docs.ollama.com/api/pull gives it
 * (read 2026-11-16): `{ "model", "stream": true }`, answered with one JSON line per step — `pulling manifest`, one per
 * layer with `digest`, `total` and `completed`, `verifying sha256 digest`, `writing manifest`, `success` — or an
 * `error`.
 *
 * - **Where:** the literal loopback address `judge setup` and `judge local-status` accept, through the pinned connection
 *   the judge uses, with its one approved address. No name is looked up and no redirect followed.
 * - **What it sends:** the model's name, checked as `judge setup` checks it, and nothing else: no prompt, no message.
 *   A cloud model is refused, as there: it would not run here.
 * - **What it believes:** whatever answers is untrusted. The answer is bounded in size and in how long it may be silent,
 *   and all that comes out of it is a closed step word, two whole numbers and a closed outcome. No text the server sent
 *   reaches a result or a progress line.
 * - **Who asks:** the person, in the app or at their terminal. It runs in the calling process, as `judge local-status`
 *   does, so it works with the event service off; Ollama does the download itself. It is no MCP tool.
 */

/** As much answer as a pull may give: thousands of progress lines, and no more. */
const PULL_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;

/**
 * How long the server may say nothing before the pull is given up: verifying a large model's digest is silent for a
 * while on a slow disk. A stalled download says nothing for longer than this.
 */
const PULL_IDLE_MS = 15 * 60_000;

/** How often progress is reported at most, besides each change of step: a person watches it, not a log. */
const PROGRESS_EVERY_MS = 500;

/** One step of a pull, as a closed word: what the server's `status` says, read by its start. */
export type LocalModelPullStep = 'pulling-manifest' | 'downloading' | 'verifying' | 'writing-manifest' | 'other';

export interface LocalModelPullProgressV1 {
  readonly frame: 'progress';
  readonly step: LocalModelPullStep;
  /** Bytes of the layer being downloaded, when the server says them as whole numbers; null otherwise. */
  readonly completed: number | null;
  readonly total: number | null;
}

export type LocalModelPullState =
  /** The server said `success`: the model is on this Mac. */
  | 'pulled'
  /** Nothing answered at the address. */
  | 'nothing-answering'
  /** Something answered, and not as Ollama pulling a model. */
  | 'unrecognised'
  /** Ollama has no model of that name to give. */
  | 'model-not-found'
  /** Ollama said the pull failed, for a reason of its own. */
  | 'failed'
  /** The answer stopped before it said how the pull ended: the server went away, went silent, or the pull was stopped. */
  | 'interrupted';

export interface LocalModelPullV1 {
  readonly state: LocalModelPullState;
  /** The address asked: `http://127.0.0.1:<port>` or `http://[::1]:<port>`. */
  readonly address: string;
  readonly model: string;
}

function field(value: unknown, name: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return Object.hasOwn(value, name) ? (value as Record<string, unknown>)[name] : undefined;
}

function whole(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** A status line's step, by how Ollama's statuses start; anything else is `other`, and its words are left behind. */
function stepOf(status: string): LocalModelPullStep {
  if (status.startsWith('pulling manifest')) return 'pulling-manifest';
  if (status.startsWith('pulling ') || status.startsWith('downloading')) return 'downloading';
  if (status.startsWith('verifying')) return 'verifying';
  if (status.startsWith('writing manifest')) return 'writing-manifest';
  return 'other';
}

/**
 * Reads a raw HTTP/1.1 answer as it comes: its status line and headers, then its body, chunked or not, line by line.
 * Each complete body line is handed on as it arrives; anything malformed ends the read as `unrecognised`.
 */
class StreamedLines {
  #buffer: Buffer = Buffer.alloc(0);
  #head: { readonly status: number; readonly chunked: boolean } | null = null;
  #body = '';
  readonly #decoder = new TextDecoder('utf-8', { fatal: true });
  readonly #onLine: (line: string) => void;
  status: number | null = null;
  malformed = false;

  constructor(onLine: (line: string) => void) {
    this.#onLine = onLine;
  }

  push(chunk: Buffer): void {
    if (this.malformed) return;
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    try {
      if (this.#head === null && !this.#readHead()) return;
      this.#readBody(false);
    } catch {
      this.malformed = true;
    }
  }

  end(): void {
    if (this.malformed || this.#head === null) return;
    try {
      this.#readBody(true);
      const rest = this.#body.trim();
      this.#body = '';
      if (rest !== '') this.#onLine(rest);
    } catch {
      this.malformed = true;
    }
  }

  #readHead(): boolean {
    const end = this.#buffer.indexOf('\r\n\r\n');
    if (end === -1) {
      if (this.#buffer.byteLength > 64 * 1024) throw new Error('a head too long');
      return false;
    }
    const lines = this.#buffer.subarray(0, end).toString('latin1').split('\r\n');
    const status = /^HTTP\/1\.[01] ([0-9]{3})(?: |$)/u.exec(lines[0] ?? '');
    if (status === null) throw new Error('no status line');
    let chunked = false;
    for (const line of lines.slice(1)) {
      const colon = line.indexOf(':');
      if (colon <= 0) throw new Error('a header with no name');
      const name = line.slice(0, colon).trim().toLowerCase();
      const value = line
        .slice(colon + 1)
        .trim()
        .toLowerCase();
      if (name === 'transfer-encoding') {
        if (value !== 'chunked') throw new Error('an encoding other than chunked');
        chunked = true;
      }
    }
    this.#head = { status: Number(status[1]), chunked };
    this.status = this.#head.status;
    this.#buffer = this.#buffer.subarray(end + 4);
    return true;
  }

  #readBody(closed: boolean): void {
    const head = this.#head;
    if (head === null) return;
    if (!head.chunked) {
      // Close-delimited or sized alike: what has come is body, and the connection's end ends it. The decoder keeps a
      // character split across two reads until the rest of it comes.
      this.#text(this.#buffer);
      this.#buffer = Buffer.alloc(0);
      if (closed) this.#text(Buffer.alloc(0), true);
      return;
    }
    for (;;) {
      const sizeEnd = this.#buffer.indexOf('\r\n');
      if (sizeEnd === -1) return;
      const size = /^([0-9A-Fa-f]{1,8})(?:;[^\r\n]*)?$/u.exec(this.#buffer.subarray(0, sizeEnd).toString('latin1'));
      if (size === null) throw new Error('a chunk with no size');
      const length = Number.parseInt(size[1] as string, 16);
      if (length === 0) {
        this.#text(Buffer.alloc(0), true);
        return;
      }
      if (this.#buffer.byteLength < sizeEnd + 2 + length + 2) return;
      const data = this.#buffer.subarray(sizeEnd + 2, sizeEnd + 2 + length);
      if (this.#buffer.subarray(sizeEnd + 2 + length, sizeEnd + 4 + length).toString('latin1') !== '\r\n')
        throw new Error('a chunk that does not end');
      this.#text(data);
      this.#buffer = this.#buffer.subarray(sizeEnd + 4 + length);
    }
  }

  #text(bytes: Buffer, last = false): void {
    this.#body += this.#decoder.decode(bytes, { stream: !last });
    for (;;) {
      const newline = this.#body.indexOf('\n');
      if (newline === -1) return;
      const line = this.#body.slice(0, newline).trim();
      this.#body = this.#body.slice(newline + 1);
      if (line !== '') this.#onLine(line);
    }
  }
}

/**
 * Pulls `model` onto the local model server at `url`, reporting each step as it goes (`onProgress`, at most every half
 * second besides a change of step), and says how it ended. A refused word is a usage error, as `judge setup` gives it:
 * nothing was sent. `signal` stops it: the connection is closed, and Ollama stops the pull it was making for it.
 */
export async function pullLocalModel(
  input: { readonly url: unknown; readonly model?: unknown },
  options: {
    readonly onProgress?: ((progress: LocalModelPullProgressV1) => void) | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly now?: (() => number) | undefined;
  } = {},
): Promise<LocalModelPullV1> {
  const endpoint = localSetupEndpoint(input.url);
  const model = localSetupModel(input.model);
  const address = endpoint.endpoint.slice(0, -LOCAL_SYSTEM_ONE_PATH.length);
  const now = options.now ?? Date.now;
  let outcome: 'success' | 'not-found' | 'error' | null = null;
  let lines = 0;
  let unreadable = false;
  let lastStep: LocalModelPullStep | null = null;
  let lastAt = Number.NEGATIVE_INFINITY;
  const parser = new StreamedLines((line) => {
    lines += 1;
    if (outcome !== null) return;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      unreadable = true;
      return;
    }
    const error = field(value, 'error');
    if (typeof error === 'string') {
      // Ollama's own words for a model it has none of; any other is its reason, which no result carries.
      outcome = /file does not exist|not found|manifest unknown/iu.test(error) ? 'not-found' : 'error';
      return;
    }
    const status = field(value, 'status');
    if (typeof status !== 'string') {
      unreadable = true;
      return;
    }
    if (status === 'success') {
      outcome = 'success';
      return;
    }
    const step = stepOf(status);
    const at = now();
    if (step === lastStep && at - lastAt < PROGRESS_EVERY_MS) return;
    lastStep = step;
    lastAt = at;
    options.onProgress?.({
      frame: 'progress',
      step,
      completed: whole(field(value, 'completed')),
      total: whole(field(value, 'total')),
    });
  });
  const body = Buffer.from(JSON.stringify({ model, stream: true }));
  const url = new URL('/api/pull', address);
  let socket: net.Socket | undefined;
  try {
    const stop = options.signal === undefined ? {} : { signal: options.signal };
    const connection = await preparePinnedConnection({
      url,
      approvedAddressSet: [endpoint.address],
      approvedAddressSetDigest: addressSetDigest([endpoint.address]),
      ...stop,
    });
    try {
      socket = (await openPinnedConnection(connection, {
        tcpConnect: (tcp) => connectPinnedTcp({ ...tcp, ...stop }),
      })) as net.Socket;
    } catch {
      return { state: 'nothing-answering', address, model };
    }
    try {
      await streamPinnedResponseTo(
        socket,
        requestBytesForPinnedConnection(connection, 'POST', body, {
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson',
        }),
        {
          maxBytes: PULL_MAX_RESPONSE_BYTES,
          idleTimeoutMs: PULL_IDLE_MS,
          ...stop,
          onChunk: (chunk) => parser.push(chunk),
        },
      );
      parser.end();
    } catch (error) {
      if (error instanceof PinnedResponseError && error.code === 'NETWORK_RESPONSE_TOO_LARGE') {
        return { state: 'unrecognised', address, model };
      }
      // What came before the end still says how it went, when it said so.
      if (outcome === null) return { state: 'interrupted', address, model };
    }
  } catch (error) {
    if (error instanceof CommsError) throw error;
    return { state: 'nothing-answering', address, model };
  } finally {
    socket?.destroy();
  }
  if (parser.malformed || parser.status === null) return { state: 'unrecognised', address, model };
  if (outcome === 'success') return { state: 'pulled', address, model };
  if (outcome === 'not-found') return { state: 'model-not-found', address, model };
  if (outcome === 'error') return { state: 'failed', address, model };
  if (parser.status === 404) return { state: 'model-not-found', address, model };
  // An answer with no line Ollama would write, or none at all, is no pull's.
  if (unreadable || lines === 0 || parser.status < 200 || parser.status > 299)
    return { state: 'unrecognised', address, model };
  return { state: 'interrupted', address, model };
}
