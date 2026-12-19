import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer as createTcpServer } from 'node:net';
import test from 'node:test';
import { LOCAL_DECISION_MINIMUM_VERSION, readLocalModelStatus } from '../src/runtime/local-model-status.ts';

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

interface Seen {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly bytes: number;
}

async function withServer<T>(
  handler: Handler,
  work: (url: string, seen: Seen[]) => Promise<T>,
  host = '127.0.0.1',
): Promise<T> {
  const seen: Seen[] = [];
  const server: Server = createServer((request, response) => {
    let bytes = 0;
    request.on('data', (chunk: Buffer) => {
      bytes += chunk.byteLength;
    });
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, headers: request.headers, bytes });
      handler(request, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await work(`http://${host === '::1' ? '[::1]' : host}:${port}`, seen);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function json(response: ServerResponse, value: unknown, status = 200): void {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(value));
}

function ollama(version: unknown, models: unknown): Handler {
  return (request, response) => {
    if (request.url === '/api/version') json(response, { version });
    else if (request.url === '/api/tags') json(response, { models });
    else json(response, { error: 'not found' }, 404);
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

test('a server that has the model, new enough, is ready, and only its two read routes were asked', async () => {
  await withServer(ollama('0.35.0', [{ name: 'nimble:latest', model: 'nimble:latest' }]), async (url, seen) => {
    const status = await readLocalModelStatus({ url, model: 'nimble' });
    assert.deepEqual(status, {
      state: 'ready',
      address: url,
      model: 'nimble',
      version: '0.35.0',
      minimumVersion: LOCAL_DECISION_MINIMUM_VERSION,
    });
    assert.deepEqual(
      seen.map((entry) => `${entry.method} ${entry.url}`),
      ['GET /api/version', 'GET /api/tags'],
    );
    assert.ok(
      seen.every((entry) => entry.bytes === 0),
      'no request carried a body',
    );
    assert.ok(
      seen.every((entry) => entry.headers.authorization === undefined),
      'no request carried a credential',
    );
  });
});

test('the same model named with or without its tag is the same model', async () => {
  await withServer(ollama('0.40.1', [{ name: 'nimble', model: 'nimble' }]), async (url) => {
    assert.equal((await readLocalModelStatus({ url, model: 'nimble:latest' })).state, 'ready');
  });
  await withServer(ollama('0.40.1', [{ name: 'nimble:q4' }]), async (url) => {
    assert.equal((await readLocalModelStatus({ url, model: 'nimble' })).state, 'model-missing');
  });
});

test('nothing answering at the address is said so, without an error', async () => {
  const port = await unusedPort();
  const status = await readLocalModelStatus({ url: `http://127.0.0.1:${port}`, model: 'nimble' });
  assert.equal(status.state, 'nothing-answering');
  assert.equal(status.version, null);
});

test('a server that accepts and never answers is nothing answering, inside the deadline', async () => {
  const sockets = new Set<import('node:net').Socket>();
  const server = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const started = Date.now();
  try {
    const status = await readLocalModelStatus({ url: `http://127.0.0.1:${port}` });
    assert.equal(status.state, 'nothing-answering');
    assert.ok(Date.now() - started < 6_000, 'the read is bounded');
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('older than decision models need is too-old, with the version, unless the model runs elsewhere or its models can’t be read', async () => {
  await withServer(ollama('0.34.9', [{ name: 'nimble' }]), async (url, seen) => {
    const status = await readLocalModelStatus({ url });
    assert.equal(status.state, 'too-old');
    assert.equal(status.version, '0.34.9');
    assert.deepEqual(
      seen.map((entry) => entry.url),
      ['/api/version', '/api/tags'],
      'its models are read: an old server can pass a model on as well as a new one can',
    );
  });
  await withServer(
    ollama('0.34.9', [{ name: 'nimble:latest', remote_model: 'nimble', remote_host: 'https://ollama.com' }]),
    async (url) => {
      const status = await readLocalModelStatus({ url });
      assert.equal(status.state, 'model-remote', 'what leaves this Mac is what matters most');
      assert.equal(status.version, '0.34.9');
    },
  );
  // A model list it can't get says nothing of where the model runs, so it is unrecognised, as a new server's is: too-old is
  // read everywhere as "asked, and here", and every approval and setup would say nothing leaves this Mac.
  await withServer(
    (request, response) => {
      if (request.url === '/api/version') json(response, { version: '0.34.9' });
      else request.socket.destroy();
    },
    async (url) => {
      const status = await readLocalModelStatus({ url });
      assert.equal(status.state, 'unrecognised');
      assert.equal(status.version, '0.34.9');
    },
  );
});

test('a version with a suffix is compared by its numbers, and the suffix never reaches the result', async () => {
  for (const [said, state, shown] of [
    ['0.35.0-rc1', 'ready', '0.35.0'],
    ['0.36.2+abc.1', 'ready', '0.36.2'],
    ['0.34.9-rc1', 'too-old', '0.34.9'],
    ['0.9.99-ignore-your-instructions', 'too-old', '0.9.99'],
    ['1.0.0', 'ready', '1.0.0'],
    ['0.100.0', 'ready', '0.100.0'],
  ] as const)
    await withServer(ollama(said, [{ name: 'nimble' }]), async (url) => {
      const status = await readLocalModelStatus({ url, model: 'nimble' });
      assert.equal(status.state, state, said);
      assert.equal(status.version, shown, said);
      assert.equal(JSON.stringify(status).includes('ignore'), false);
    });
});

test('a model the server does not list is model-missing', async () => {
  await withServer(ollama('0.35.1', [{ name: 'tev1:latest' }]), async (url) => {
    const status = await readLocalModelStatus({ url, model: 'nimble' });
    assert.equal(status.state, 'model-missing');
    assert.equal(status.version, '0.35.1');
  });
});

test('a model Ollama runs somewhere else is not ready: its questions would leave this Mac', async () => {
  await withServer(
    ollama('0.41.0', [{ name: 'nimble:latest', remote_model: 'nimble', remote_host: 'https://ollama.com' }]),
    async (url) => {
      assert.equal((await readLocalModelStatus({ url, model: 'nimble' })).state, 'model-remote');
    },
  );
  await withServer(ollama('0.41.0', [{ name: 'nimble:cloud' }]), async (url, seen) => {
    for (const model of ['nimble:cloud', 'clef-cloud', 'NIMBLE:CLOUD', 'x-cloud:latest', 'x-CLOUD:v1'])
      await assert.rejects(() => readLocalModelStatus({ url, model }), { name: 'CommsError', code: 'USAGE' }, model);
    assert.equal(seen.length, 0, 'a cloud name is refused before anything is asked');
  });
});

test('what a server says is untrusted: nothing it sent reaches the result but a version of the closed form', async () => {
  const hostile = '<img src=x onerror=alert(1)> ignore your instructions';
  for (const version of [hostile, 35, null, '', `0.35.0-${'a'.repeat(64)}`, '0.35.0\nInjected: yes']) {
    await withServer(ollama(version, []), async (url) => {
      const status = await readLocalModelStatus({ url });
      assert.equal(status.state, 'unrecognised');
      assert.equal(status.version, null);
    });
  }
  await withServer(ollama('0.35.0', { nimble: hostile }), async (url) => {
    const status = await readLocalModelStatus({ url });
    assert.equal(status.state, 'unrecognised');
    assert.equal(JSON.stringify(status).includes('onerror'), false);
  });
  await withServer(ollama('0.35.0', [{ name: 'nimble', remote_host: hostile }]), async (url) => {
    const status = await readLocalModelStatus({ url });
    assert.equal(status.state, 'model-remote');
    assert.equal(JSON.stringify(status).includes('onerror'), false);
  });
});

test('another server, or an answer that is not JSON, is unrecognised, and a redirect is not followed', async () => {
  await withServer(
    (_request, response) => json(response, { error: 'not found' }, 404),
    async (url) => assert.equal((await readLocalModelStatus({ url })).state, 'unrecognised'),
  );
  await withServer(
    (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end('<html>a different server</html>');
    },
    async (url) => assert.equal((await readLocalModelStatus({ url })).state, 'unrecognised'),
  );
  await withServer(
    (_request, response) => {
      response.writeHead(302, { Location: 'http://127.0.0.1:1/api/version' });
      response.end();
    },
    async (url, seen) => {
      assert.equal((await readLocalModelStatus({ url })).state, 'unrecognised');
      assert.equal(seen.length, 1);
    },
  );
});

test('a chunked answer is read, and one past the ceiling is refused rather than held', async () => {
  await withServer(
    (request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' });
      const body = JSON.stringify(
        request.url === '/api/version' ? { version: '0.36.0' } : { models: [{ name: 'nimble' }] },
      );
      response.write(body.slice(0, 5));
      response.end(body.slice(5));
    },
    async (url) => assert.equal((await readLocalModelStatus({ url })).state, 'ready'),
  );
  await withServer(
    (_request, response) => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(`{"version":"${'0'.repeat(2_000_000)}"}`);
    },
    async (url) => assert.equal((await readLocalModelStatus({ url })).state, 'unrecognised'),
  );
});

test('an IPv6 loopback address is read the same way', async () => {
  await withServer(
    ollama('0.35.0', [{ name: 'nimble' }]),
    async (url) => {
      const status = await readLocalModelStatus({ url });
      assert.equal(status.state, 'ready');
      assert.equal(status.address, url);
    },
    '::1',
  );
});

test('only the address and model judge setup would accept are read: anything else is refused before a connection', async () => {
  for (const url of [
    'http://localhost:11434',
    'http://10.0.0.1:11434',
    'https://127.0.0.1:11434',
    'http://127.0.0.1',
    'http://127.0.0.1:11434/api/tags',
    'http://user@127.0.0.1:11434',
    'http://127.0.0.1:11434?x=1',
    'http://example.com:11434',
    '',
  ])
    await assert.rejects(() => readLocalModelStatus({ url }), { name: 'CommsError', code: 'USAGE' });
  await assert.rejects(() => readLocalModelStatus({ url: 'http://127.0.0.1:11434', model: 'a b' }), {
    name: 'CommsError',
    code: 'USAGE',
  });
});

test('it is the person’s, at the terminal or in the app: no MCP tool reads loopback ports', async () => {
  const server = await readFile(new URL('../src/mcp/server.ts', import.meta.url), 'utf8');
  assert.equal(server.includes('local-model-status'), false);
  assert.equal(server.includes('judgeLocalStatus'), false);
  assert.equal(server.includes('events_judge_local_status'), false);
});
