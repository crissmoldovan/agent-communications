import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer as createTcpServer } from 'node:net';
import test from 'node:test';
import { CommsError, searchModelProfile } from '@agentcomms/core';
import { localEmbedderState } from '../src/runtime/find/ollama-embed.ts';
import type { Embedder, EmbedderState } from '../src/runtime/find/types.ts';

/*
 * The local embedder for find (kept findings design 2026-11-23 §7; plan Task S2.3), against a stand-in Ollama on
 * 127.0.0.1 at a port the system gives: never a real Ollama, never its usual port.
 */

type Handler = (request: IncomingMessage, body: string, response: ServerResponse) => void;

interface Seen {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly body: string;
}

async function withServer<T>(handler: Handler, work: (url: string, seen: Seen[]) => Promise<T>): Promise<T> {
  const seen: Seen[] = [];
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      seen.push({ method: request.method, url: request.url, body });
      handler(request, body, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await work(`http://127.0.0.1:${port}`, seen);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function json(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(value));
}

/** A stand-in Ollama: its tags, an old version, and vectors of `size` numbers, all 2, for each input. */
function ollama(models: unknown, size = 512): Handler {
  return (request, body, response) => {
    if (request.method === 'GET' && request.url === '/api/version') json(response, { version: '0.20.0' });
    else if (request.method === 'GET' && request.url === '/api/tags') json(response, { models });
    else if (request.method === 'POST' && request.url === '/api/embed') {
      const { input } = JSON.parse(body) as { input: string[] };
      json(response, { model: 'stand-in', embeddings: input.map(() => new Array(size).fill(2)) });
    } else json(response, { error: 'not found' }, 404);
  };
}

/** A port nothing listens on: bound, read, and closed again. */
async function unusedPort(): Promise<number> {
  const server = createTcpServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const QWEN = 'qwen3-embedding:0.6b';

function embedderOf(state: EmbedderState): Embedder {
  assert.equal(state.kind, 'ready');
  return (state as Extract<EmbedderState, { kind: 'ready' }>).embedder;
}

test('no model set → words, no-model', async () => {
  await withServer(ollama([{ name: QWEN, model: QWEN }]), async (url, seen) => {
    assert.deepEqual(await localEmbedderState({ url: null, model: null }), { kind: 'words', note: 'no-model' });
    assert.deepEqual(await localEmbedderState({ url, model: null }), { kind: 'words', note: 'no-model' });
    assert.deepEqual(await localEmbedderState({ url: null, model: QWEN }), { kind: 'words', note: 'no-model' });
    assert.deepEqual(seen, []);
  });
});

test("a model not in core's reviewed list → words, no-model", async () => {
  await withServer(ollama([{ name: 'nimble:latest', model: 'nimble:latest' }]), async (url, seen) => {
    assert.deepEqual(await localEmbedderState({ url, model: 'nimble' }), { kind: 'words', note: 'no-model' });
    assert.deepEqual(seen, [], 'the server was not asked');
  });
});

test('a cloud model → words, not-local, and the server is not asked', async () => {
  await withServer(ollama([]), async (url, seen) => {
    assert.deepEqual(await localEmbedderState({ url, model: 'qwen3-embedding:0.6b-cloud' }), {
      kind: 'words',
      note: 'not-local',
    });
    assert.deepEqual(seen, []);
  });
});

test('nothing answering → not-running', async () => {
  const port = await unusedPort();
  assert.deepEqual(await localEmbedderState({ url: `http://127.0.0.1:${port}`, model: QWEN }), {
    kind: 'words',
    note: 'not-running',
  });
});

test('model missing from /api/tags → not-running', async () => {
  for (const handler of [
    ollama([{ name: 'bge-m3:latest', model: 'bge-m3:latest' }]),
    ollama('not a list'),
    (_request: IncomingMessage, _body: string, response: ServerResponse) => json(response, { error: 'boom' }, 500),
  ]) {
    await withServer(handler, async (url) => {
      assert.deepEqual(await localEmbedderState({ url, model: QWEN }), { kind: 'words', note: 'not-running' });
    });
  }
});

test('a remote model (remote_model or remote_host in /api/tags) → not-local', async () => {
  for (const remote of [{ remote_model: 'qwen3-embedding' }, { remote_host: 'https://ollama.example.com' }]) {
    await withServer(ollama([{ name: QWEN, model: QWEN, ...remote }]), async (url) => {
      assert.deepEqual(await localEmbedderState({ url, model: QWEN }), { kind: 'words', note: 'not-local' });
    });
  }
});

test('an Ollama older than 0.35.0 that has the model → ready (no /api/version gate)', async () => {
  await withServer(ollama([{ name: QWEN, model: QWEN }]), async (url, seen) => {
    const embedder = embedderOf(await localEmbedderState({ url, model: QWEN }));
    assert.equal(embedder.model, QWEN);
    assert.deepEqual(
      seen.map((entry) => `${entry.method} ${entry.url}`),
      ['GET /api/tags'],
    );
  });
});

test("embed posts {model, input, truncate: true, keep_alive: '10m'} (+ dimensions when the profile asks) with the profile's query or document format, and returns unit vectors", async () => {
  const qwen = searchModelProfile(QWEN);
  assert.ok(qwen !== undefined);
  await withServer(ollama([{ name: QWEN, model: QWEN }]), async (url, seen) => {
    const embedder = embedderOf(await localEmbedderState({ url, model: QWEN }));
    const [query] = await embedder.embed(['receipt'], 'query');
    const documents = await embedder.embed(['Supplier bills', 'Team lunch'], 'document');
    const posts = seen.filter((entry) => entry.method === 'POST').map((entry) => JSON.parse(entry.body) as unknown);
    assert.deepEqual(posts, [
      { model: QWEN, input: [qwen.query('receipt')], truncate: true, keep_alive: '10m', dimensions: 512 },
      {
        model: QWEN,
        input: [qwen.document(undefined, 'Supplier bills'), qwen.document(undefined, 'Team lunch')],
        truncate: true,
        keep_alive: '10m',
        dimensions: 512,
      },
    ]);
    assert.equal(seen.filter((entry) => entry.url === '/api/embed').length, 2);
    for (const vector of [query, ...documents]) {
      assert.ok(vector instanceof Float32Array);
      assert.equal(vector.length, 512);
      const length = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
      assert.ok(Math.abs(length - 1) < 1e-5, `length ${length}`);
    }
  });
  // A profile that keeps its own size is not asked for one.
  await withServer(ollama([{ name: 'bge-m3:latest', model: 'bge-m3:latest' }], 1024), async (url, seen) => {
    const embedder = embedderOf(await localEmbedderState({ url, model: 'bge-m3' }));
    assert.equal(embedder.model, 'bge-m3:latest');
    const [vector] = await embedder.embed(['receipt'], 'document');
    assert.equal(vector?.length, 1024);
    const post = JSON.parse(seen.find((entry) => entry.method === 'POST')?.body ?? '{}') as Record<string, unknown>;
    assert.equal(Object.hasOwn(post, 'dimensions'), false);
    assert.equal(post.model, 'bge-m3:latest');
  });
});

test('a model the server lists by another of its names is asked for by that name', async () => {
  await withServer(ollama([{ name: 'embeddinggemma:300m', model: 'embeddinggemma:300m' }]), async (url, seen) => {
    const embedder = embedderOf(await localEmbedderState({ url, model: 'embeddinggemma' }));
    assert.equal(embedder.model, 'embeddinggemma:latest');
    await embedder.embed(['receipt'], 'query');
    const post = JSON.parse(seen.find((entry) => entry.method === 'POST')?.body ?? '{}') as Record<string, unknown>;
    assert.equal(post.model, 'embeddinggemma:300m');
  });
});

test("an answer that is not one vector of the profile's size for each text is refused", async () => {
  const answers: unknown[] = [
    { embeddings: [] },
    { embeddings: [new Array(100).fill(1)] },
    { embeddings: [new Array(512).fill('x')] },
    { embeddings: [new Array(512).fill(0)] },
    'not json',
  ];
  for (const answer of answers) {
    const handler: Handler = (request, _body, response) => {
      if (request.url === '/api/tags') json(response, { models: [{ name: QWEN, model: QWEN }] });
      else if (typeof answer === 'string') response.end(answer);
      else json(response, answer);
    };
    await withServer(handler, async (url) => {
      const embedder = embedderOf(await localEmbedderState({ url, model: QWEN }));
      await assert.rejects(embedder.embed(['receipt'], 'query'), CommsError);
    });
  }
  await withServer(
    (request, _body, response) => {
      if (request.url === '/api/tags') json(response, { models: [{ name: QWEN, model: QWEN }] });
      else json(response, { error: 'model is loading' }, 503);
    },
    async (url) => {
      const embedder = embedderOf(await localEmbedderState({ url, model: QWEN }));
      await assert.rejects(embedder.embed(['receipt'], 'query'), CommsError);
    },
  );
});

test('a non-loopback address is refused before any connection', async () => {
  await withServer(ollama([{ name: QWEN, model: QWEN }]), async (url, seen) => {
    const port = new URL(url).port;
    for (const address of [
      `http://localhost:${port}`,
      'http://192.0.2.10:11434',
      `https://127.0.0.1:${port}`,
      `http://127.0.0.1:${port}/api`,
    ]) {
      await assert.rejects(
        localEmbedderState({ url: address, model: QWEN }),
        (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
        address,
      );
    }
    assert.deepEqual(seen, [], 'nothing was asked');
  });
});
