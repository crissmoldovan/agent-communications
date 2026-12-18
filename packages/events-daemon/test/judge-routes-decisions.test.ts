import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import type { ActivationDocumentV1 } from '../src/domain/activation-documents.ts';
import { JUDGE_ROUTE_RULE, JUDGE_ROUTES, judgeRouteById, judgeRouteHold } from '../src/domain/judge-routes.ts';
import { canonicalJudge, canonicalJudgeKindEnablement } from '../src/domain/judges.ts';
import { preparePinnedConnection } from '../src/network/pinned-connection.ts';
import { hostedJudgeDestination } from '../src/operations/b3-contract.ts';
import { JudgeTransport, parseJudgeResponse, prepareJudgeTransportRequest } from '../src/runtime/judge-transport.ts';

assertLoopbackSeal();

const KEY = 'fake-key';
const route = (id: string) => {
  const found = judgeRouteById(id);
  assert.ok(found, id);
  return found;
};

function judgeOn(id: string) {
  const row = route(id);
  return {
    judgeId: 'judge-1',
    version: 1,
    kind: row.kind,
    provider: row.provider,
    model: row.model,
    endpoint: row.endpoint,
    promptTemplate: 'typesafe-jev-noul-v1',
    protocol: 'noul' as const,
  };
}

function call(id: string, state = '{"sender":{"untrusted":"a person"}}') {
  return {
    judge: judgeOn(id) as Parameters<typeof prepareJudgeTransportRequest>[0]['judge'],
    state,
    questionName: 'decision',
    instructions: 'Is this asking me for something?',
    maxInputTokens: 8192,
    maxOutputTokens: 32,
    hostedApiKey: { generation: 1, material: KEY },
  };
}

function prepared(id: string, state?: string) {
  const result = prepareJudgeTransportRequest(call(id, state));
  assert.ok(!('kind' in result), `${id} is prepared`);
  return result;
}

const decisionsUsage = { input_tokens: 12, output_tokens: 0, total_tokens: 12 };

function vercelAnswer(id: string, overrides: Record<string, unknown> = {}) {
  const row = route(id);
  return {
    model: row.model,
    answers: [{ type: 'predicate', name: 'decision', probability: 0.8 }],
    usage: decisionsUsage,
    provider_metadata: {
      gateway: {
        routing: {
          originalModelId: row.model,
          resolvedProvider: row.answeredBy?.company,
          finalProvider: row.answeredBy?.company,
        },
        cost: '0.00001',
        generationId: 'gen_fake',
      },
    },
    ...overrides,
  };
}

function parseFor(id: string, answer: unknown) {
  const row = route(id);
  return parseJudgeResponse({
    adapter: row.wire === 'decisions' ? 'decisions' : 'typesafe',
    route: row,
    model: row.model,
    protocol: { protocol: 'noul' },
    questionName: 'decision',
    response: Buffer.from(JSON.stringify(answer)),
    maxOutputTokens: 32,
  });
}

test('J4: a Decisions request carries the approved fields as one JSON part, one predicate, and nothing more', () => {
  const body = JSON.parse(prepared('jev-1.14-vercel').body.toString('utf8'));
  assert.deepEqual(body, {
    input: [
      {
        role: 'user',
        content: [{ type: 'input_json', data: { sender: { untrusted: 'a person' } } }],
      },
    ],
    model: 'typesafe-ai/jev-1.14.0',
    providerOptions: { gateway: { only: ['typesafe-ai'] } },
    questions: [{ type: 'predicate', name: 'decision', instructions: 'Is this asking me for something?' }],
  });
});

test('J4: state that is not one JSON object is still one JSON part, never a message', () => {
  for (const state of ['"a plain string"', '[1,2]', 'not json']) {
    const body = JSON.parse(prepared('jev-1.14-vercel', state).body.toString('utf8'));
    const part = body.input[0].content[0];
    assert.equal(part.type, 'input_json');
    assert.deepEqual(Object.keys(part.data), ['state']);
  }
});

test('J5 and §8: a hosted call carries exactly two headers, and a Decisions call goes to its one fixed URL', () => {
  const request = prepared('jev-1.14-vercel').request.toString('utf8');
  const head = request.slice(0, request.indexOf('\r\n\r\n')).split('\r\n');
  assert.equal(head[0], 'POST /v1/decisions HTTP/1.1');
  assert.deepEqual(
    head
      .slice(1)
      .map((line) => line.slice(0, line.indexOf(':')))
      .sort(),
    ['Authorization', 'Connection', 'Content-Length', 'Content-Type', 'Host'],
  );
  assert.ok(head.includes('Host: ai-gateway.vercel.sh'));
  assert.ok(head.includes(`Authorization: Bearer ${KEY}`));
});

test('J5: every route is admitted by the network pinning, and nothing else at those hosts', async () => {
  const resolver = { lookup: async () => ['8.8.8.8'] };
  for (const row of JUDGE_ROUTES) {
    const pinned = await preparePinnedConnection({ url: row.endpoint, addressMode: 'global-only', resolver });
    assert.equal(pinned.hostname, row.host);
    assert.equal(pinned.port, 443);
  }
  let lookups = 0;
  const counting = {
    lookup: async () => {
      lookups += 1;
      return ['8.8.8.8'];
    },
  };
  for (const row of JUDGE_ROUTES)
    for (const url of [
      `${row.endpoint}/extra`,
      `${row.endpoint}?model=other`,
      `https://evil.${row.host}${new URL(row.endpoint).pathname}`,
      `https://${row.host}:8443${new URL(row.endpoint).pathname}`,
      `http://${row.host}${new URL(row.endpoint).pathname}`,
      'https://ai-gateway.vercel.sh/typesafe/v1/systemone',
    ])
      await assert.rejects(
        () => preparePinnedConnection({ url, addressMode: 'global-only', resolver: counting }),
        /global-only|HTTP requires/u,
        url,
      );
  assert.equal(lookups, 0, 'a refused hosted URL is refused before DNS');
});

test('J11: every gateway route carries the field that holds it to one company, and the rule is in one place', () => {
  assert.equal(JUDGE_ROUTE_RULE.oneCompanyPerRoute, true);
  for (const row of JUDGE_ROUTES) {
    if (!row.gateway) continue;
    assert.ok(row.hold !== null && Object.keys(row.hold).length > 0, `${row.id} is held to one company`);
    assert.deepEqual(judgeRouteHold(row), row.hold);
  }
});

test('J1 and §3: no row is an alias, a router model or a fallback, and a row cannot be changed', () => {
  for (const row of JUDGE_ROUTES) {
    assert.doesNotMatch(row.model, /latest|preview|router|^~/u, row.id);
    assert.ok(Object.isFrozen(row));
    assert.ok(row.hold === null || Object.isFrozen(row.hold));
    assert.equal(JSON.stringify(row.hold ?? {}).includes('models'), false, `${row.id} asks for no fallback`);
    assert.equal(row.keeps.length > 0, true, `${row.id} says what its provider keeps`);
  }
});

test('J4: Vercel’s documented answer is a probability, with its usage for the budget', () => {
  assert.deepEqual(parseFor('jev-1.14-vercel', vercelAnswer('jev-1.14-vercel')), {
    kind: 'answer',
    value: 0.8,
    valueLabel: 'probability',
    usage: { inputTokens: 12, outputTokens: 0 },
  });
});

test('§8: a refusal, a missing or out-of-range probability, or any other field, is never read as an answer', () => {
  const id = 'jev-1.14-vercel';
  const bad = (overrides: Record<string, unknown>) => parseFor(id, vercelAnswer(id, overrides));
  for (const [what, overrides] of [
    ['a refusal', { answers: [{ type: 'refusal', name: 'decision' }] }],
    ['no answers', { answers: [] }],
    [
      'two answers',
      {
        answers: [
          { type: 'predicate', name: 'decision', probability: 1 },
          { type: 'refusal', name: 'x' },
        ],
      },
    ],
    ['no probability', { answers: [{ type: 'predicate', name: 'decision' }] }],
    ['null probability', { answers: [{ type: 'predicate', name: 'decision', probability: null }] }],
    ['a probability above 1', { answers: [{ type: 'predicate', name: 'decision', probability: 1.01 }] }],
    ['a probability below 0', { answers: [{ type: 'predicate', name: 'decision', probability: -0.01 }] }],
    ['a probability as text', { answers: [{ type: 'predicate', name: 'decision', probability: '0.9' }] }],
    ['another question', { answers: [{ type: 'predicate', name: 'other', probability: 0.9 }] }],
    ['another type', { answers: [{ type: 'choice', name: 'decision', probability: 0.9 }] }],
    ['an extra answer field', { answers: [{ type: 'predicate', name: 'decision', probability: 0.9, why: 'x' }] }],
    ['an extra top-level field', { extra: true }],
    ['an undocumented usage field', { usage: { ...decisionsUsage, secret: 1 } }],
    ['no usage', { usage: undefined }],
  ] as const)
    assert.deepEqual(bad(overrides), { kind: 'refused', code: 'MALFORMED_RESPONSE', preIo: false }, what);
});

test('J11: an answer that names another company or another model is not the answer that was approved', () => {
  const id = 'jev-1.14-vercel';
  const refused = { kind: 'refused', code: 'MALFORMED_RESPONSE', preIo: false };
  assert.deepEqual(
    parseFor(id, vercelAnswer(id, { model: 'openai/gpt-6-astra' })),
    refused,
    'a fallback model answered',
  );
  assert.deepEqual(
    parseFor(id, vercelAnswer(id, { provider_metadata: { gateway: { routing: { finalProvider: 'digitalocean' } } } })),
    refused,
    'another company served it',
  );
  assert.deepEqual(parseFor(id, vercelAnswer(id, { provider_metadata: {} })), refused, 'nothing says who answered');
  const { provider_metadata: _omitted, ...withoutMetadata } = vercelAnswer(id);
  assert.deepEqual(parseFor(id, withoutMetadata), refused, 'a gateway answer without its routing');
});

test('the whole transport reaches only Vercel’s pinned address, and a redirect is not followed', async () => {
  const run = async (status: string, answer: unknown) => {
    const listeners = new Map<string, (value?: Buffer) => void>();
    const socket = {
      write() {
        queueMicrotask(() => {
          listeners.get('data')?.(
            Buffer.from(`HTTP/1.1 ${status}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(answer)}`),
          );
          listeners.get('end')?.();
        });
        return true;
      },
      destroy() {},
      once(event: string, listener: (value?: Buffer) => void) {
        listeners.set(event, listener);
        return this;
      },
      on(event: string, listener: (value?: Buffer) => void) {
        listeners.set(event, listener);
        return this;
      },
    };
    const hosts: string[] = [];
    const transport = new JudgeTransport({
      resolver: { lookup: async () => ['8.8.8.8'] },
      tcpConnect: async (options) => {
        hosts.push(`${options.host}:${options.port}`);
        return {} as never;
      },
      tlsConnect: async () => socket as never,
    });
    const result = await transport.execute(call('jev-1.14-vercel'), { finalGate() {} });
    return { result, hosts };
  };
  const good = await run('200 OK', vercelAnswer('jev-1.14-vercel'));
  assert.equal(good.result.kind, 'answer');
  assert.deepEqual(good.hosts, ['8.8.8.8:443']);
  const moved = await run('302 Found', vercelAnswer('jev-1.14-vercel'));
  assert.equal(moved.result.kind, 'refused', 'a redirect is a failed call');
  assert.deepEqual(moved.hosts, ['8.8.8.8:443'], 'and only that one address was reached');
});

test('a judge document is one row of the table: its provider, model and endpoint together', () => {
  for (const row of JUDGE_ROUTES.filter((candidate) => candidate.kind === 'typesafe')) {
    const judge = judgeOn(row.id);
    assert.deepEqual(canonicalJudge(judge), judge, row.id);
    for (const other of JUDGE_ROUTES)
      if (other.provider !== row.provider || other.endpoint !== row.endpoint)
        assert.throws(() => canonicalJudge({ ...judge, endpoint: `${other.endpoint}/x` }), /judge/u);
  }
  assert.throws(() => canonicalJudge({ ...judgeOn('jev-1.14-vercel'), model: 'typesafe-ai/jev' }), /model/u);
  assert.throws(
    () =>
      canonicalJudge({ ...judgeOn('jev-1.14-vercel'), endpoint: 'https://ai-gateway.vercel.sh/typesafe/v1/systemone' }),
    /endpoint/u,
  );
});

test('J3: a decision model is its own kind, on a row of its kind, and Jev’s documents are unchanged', () => {
  for (const id of ['decider-1.2-vercel', 'decider-flash-1.2-vercel', 'solar-decide-openrouter']) {
    const judge = judgeOn(id);
    assert.equal(judge.kind, 'decision-model');
    assert.deepEqual(canonicalJudge(judge), judge, id);
    assert.throws(() => canonicalJudge({ ...judge, kind: 'typesafe' }), /judge/u, 'a row belongs to one kind');
  }
  assert.throws(() => canonicalJudge({ ...judgeOn('jev-1.14-vercel'), kind: 'decision-model' }), /judge/u);
  assert.deepEqual(
    canonicalJudgeKindEnablement({ id: 'judge-kind:decision-model', kind: 'decision-model', version: 1 }),
    {
      id: 'judge-kind:decision-model',
      kind: 'decision-model',
      version: 1,
    },
  );
  assert.throws(
    () =>
      canonicalJudgeKindEnablement({
        id: 'judge-kind:decision-model',
        kind: 'decision-model',
        version: 1,
        endpoint: 'https://ai-gateway.vercel.sh/v1/decisions',
      }),
    /canonical fields/u,
    'its enablement names no endpoint: each judge version binds its route',
  );
});

test('J4 and J11: a System One gateway route sends its hold, and takes the extra fields its record lists', () => {
  const body = JSON.parse(prepared('solar-decide-openrouter').body.toString('utf8'));
  assert.deepEqual(body, {
    model: 'upstage/solar-decide-20260928',
    provider: { allow_fallbacks: false, only: ['upstage'] },
    questions: { decision: { type: 'noul', instructions: 'Is this asking me for something?' } },
    state: '{"sender":{"untrusted":"a person"}}',
  });
  const answer = {
    id: 'gen-dec-fake',
    model: 'upstage/solar-decide-20260928',
    provider: 'Upstage',
    answers: { decision: { type: 'noul', noul: 0.25 } },
    usage: { input_tokens: 9, output_tokens: 0, cost: 0.00001, is_byok: false },
  };
  assert.equal(parseFor('solar-decide-openrouter', answer).kind, 'answer');
  const { provider: _omitted, ...withoutProvider } = answer;
  assert.equal(parseFor('solar-decide-openrouter', withoutProvider).kind, 'answer', 'its schema does not require it');
  assert.equal(parseFor('solar-decide-openrouter', { ...answer, provider: 'Some Other Host' }).kind, 'refused');
  assert.equal(parseFor('solar-decide-openrouter', { ...answer, extra: 1 }).kind, 'refused');
  assert.equal(
    parseFor('solar-decide-openrouter', { ...answer, answers: { decision: { type: 'refusal' } } }).kind,
    'refused',
    'a System One refusal is no answer either',
  );
  assert.equal(parseFor('jev-1.14-typesafe', answer).kind, 'refused', 'a direct route takes only the wire’s fields');
});

test('J3: a local judge is any System One server on its address, whatever it is labelled', () => {
  const local = {
    judgeId: 'local',
    version: 1,
    kind: 'local-endpoint' as const,
    provider: 'something-else',
    model: 'a-model',
    endpoint: 'http://127.0.0.1:8080/v1/systemone',
    approvedAddressSet: ['127.0.0.1'],
    promptTemplate: 'local-noul-v1',
    protocol: 'noul' as const,
  };
  const ready = prepareJudgeTransportRequest({
    judge: local,
    state: '{}',
    questionName: 'decision',
    instructions: 'Is this asking me for something?',
    maxInputTokens: 4096,
    maxOutputTokens: 8,
  });
  assert.ok(!('kind' in ready));
  assert.equal(ready.adapter, 'ollama');
  assert.equal(ready.request.toString('utf8').includes('Authorization'), false, 'a local judge carries no key');
});

test('J4: GPT-6 Luna through OpenRouter holds it to OpenAI, on the dated id, and takes only OpenAI’s answer', () => {
  const ready = prepared('gpt-6-luna-openrouter');
  assert.equal(ready.endpoint.href, 'https://openrouter.ai/api/v1/systemone');
  assert.deepEqual(JSON.parse(ready.body.toString('utf8')), {
    model: 'openai/gpt-6-luna-decisions-20261006',
    provider: { allow_fallbacks: false, only: ['openai'] },
    questions: { decision: { type: 'noul', instructions: 'Is this asking me for something?' } },
    state: '{"sender":{"untrusted":"a person"}}',
  });
  const answer = {
    id: 'gen-dec-fake',
    model: 'openai/gpt-6-luna-decisions-20261006',
    provider: 'OpenAI',
    answers: { decision: { type: 'noul', noul: 0.75 } },
    usage: { input_tokens: 9, output_tokens: 0, cost: 0.0000009, is_byok: false },
  };
  assert.equal(parseFor('gpt-6-luna-openrouter', answer).kind, 'answer');
  // Served by Azure, it is not the route the person chose: OpenRouter was told to hold it to OpenAI.
  assert.equal(parseFor('gpt-6-luna-openrouter', { ...answer, provider: 'Azure' }).kind, 'refused');
  assert.equal(
    parseFor('gpt-6-luna-openrouter', { ...answer, answers: { decision: { type: 'refusal' } } }).kind,
    'refused',
  );
  assert.equal(route('gpt-6-luna-openrouter').family, route('gpt-6-luna-openai').family);
  assert.match(route('gpt-6-luna-openrouter').disclosure, /openrouter\.ai.*OpenAI's GPT-6 Luna/u);
});

test('J9, J11: a rule’s preview says where the fields go and what is kept; enabling the kind lists the hosts', () => {
  const ruleWith = (id: string) =>
    ({ kind: 'rule', rule: { agentic: { judge: judgeOn(id) } } }) as unknown as ActivationDocumentV1;
  const [where, kept] = hostedJudgeDestination(ruleWith('solar-decide-openrouter'));
  assert.equal(
    where,
    "Judge judge-1@1: the fields it is given are sent to OpenRouter (openrouter.ai), which passes them to Upstage's Solar Decide.",
  );
  assert.equal(kept, route('solar-decide-openrouter').keeps);
  assert.match(hostedJudgeDestination(ruleWith('decider-1.2-vercel'))[0] ?? '', /ai-gateway\.vercel\.sh.*Perplexity/u);
  assert.match(hostedJudgeDestination(ruleWith('jev-1.14-vercel'))[0] ?? '', /ai-gateway\.vercel\.sh.*TypeSafe's Jev/u);
  const enabling = {
    kind: 'judge-kind',
    enablement: { id: 'judge-kind:decision-model', kind: 'decision-model', version: 1 },
  } as unknown as ActivationDocumentV1;
  const [hosts] = hostedJudgeDestination(enabling);
  for (const row of JUDGE_ROUTES.filter((candidate) => candidate.kind === 'decision-model'))
    assert.ok(hosts?.includes(row.host), row.host);
  const jevKind = {
    kind: 'judge-kind',
    enablement: { id: 'judge-kind:typesafe', kind: 'typesafe', version: 1 },
  } as unknown as ActivationDocumentV1;
  assert.deepEqual(hostedJudgeDestination(jevKind), []);
});

test('J4: GPT-6 Luna’s request, on OpenAI’s own endpoint with nothing held, and its documented answer', () => {
  const ready = prepared('gpt-6-luna-openai');
  assert.equal(ready.adapter, 'decisions');
  assert.equal(ready.endpoint.href, 'https://api.openai.com/v1/decisions');
  assert.deepEqual(JSON.parse(ready.body.toString('utf8')), {
    input: [{ role: 'user', content: [{ type: 'input_json', data: { sender: { untrusted: 'a person' } } }] }],
    model: 'gpt-6-luna',
    questions: [{ type: 'predicate', name: 'decision', instructions: 'Is this asking me for something?' }],
  });
  const answer = {
    answers: [{ type: 'predicate', name: 'decision', probability: 0.5 }],
    model: 'gpt-6-luna',
    usage: {
      input_tokens: 96,
      input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
      output_tokens: 0,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 96,
    },
  };
  assert.deepEqual(parseFor('gpt-6-luna-openai', answer), {
    kind: 'answer',
    value: 0.5,
    valueLabel: 'probability',
    usage: { inputTokens: 96, outputTokens: 0 },
  });
  assert.equal(
    parseFor('gpt-6-luna-openai', { ...answer, answers: [{ type: 'refusal', name: 'decision' }] }).kind,
    'refused',
    'a refusal is never read as a probability of nought',
  );
  assert.equal(
    parseFor('gpt-6-luna-openai', { ...answer, provider_metadata: {} }).kind,
    'refused',
    'not OpenAI’s field',
  );
});

/** The whole transport against a socket that sends `raw` and closes, for a hosted route and for a local server. */
async function answered(id: 'hosted' | 'local', raw: string) {
  const listeners = new Map<string, (value?: Buffer) => void>();
  const socket = {
    write() {
      queueMicrotask(() => {
        listeners.get('data')?.(Buffer.from(raw));
        listeners.get('end')?.();
      });
      return true;
    },
    destroy() {},
    once(event: string, listener: (value?: Buffer) => void) {
      listeners.set(event, listener);
      return this;
    },
    on(event: string, listener: (value?: Buffer) => void) {
      listeners.set(event, listener);
      return this;
    },
  };
  const transport = new JudgeTransport({
    resolver: { lookup: async () => ['8.8.8.8'] },
    tcpConnect: async () => (id === 'hosted' ? ({} as never) : (socket as never)),
    tlsConnect: async () => socket as never,
  });
  const local = {
    judgeId: 'local',
    version: 1,
    kind: 'local-endpoint' as const,
    provider: 'ollama',
    model: 'nimble',
    endpoint: 'http://127.0.0.1:11434/v1/systemone',
    approvedAddressSet: ['127.0.0.1'],
    promptTemplate: 'local-noul-v1',
    protocol: 'noul' as const,
  };
  return transport.execute(
    id === 'hosted'
      ? call('jev-1.14-typesafe')
      : { ...call('jev-1.14-typesafe'), judge: local, hostedApiKey: undefined },
    { finalGate() {} },
  );
}

const noulAnswer = JSON.stringify({
  answers: { decision: { type: 'noul', noul: 0.75 } },
  model: 'a-model',
  usage: { input_tokens: 11, output_tokens: 3 },
});
const chunks = (body: string, size: number) => {
  const parts: string[] = [];
  for (let at = 0; at < body.length; at += size) {
    const part = body.slice(at, at + size);
    parts.push(`${part.length.toString(16)}\r\n${part}\r\n`);
  }
  return parts.join('');
};
const chunkedHead = 'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n';
const contentLength = `HTTP/1.1 200 OK\r\nContent-Length: ${noulAnswer.length}\r\n\r\n`;

for (const route of ['hosted', 'local'] as const) {
  test(`one reader: a ${route} judge reads a chunked answer, Content-Length and close alike`, async () => {
    const good = {
      kind: 'answer',
      value: 0.75,
      valueLabel: 'probability',
      usage: { inputTokens: 11, outputTokens: 3 },
    };
    assert.deepEqual(await answered(route, `${chunkedHead}${chunks(noulAnswer, 7)}0\r\n\r\n`), good, 'chunked');
    assert.deepEqual(await answered(route, `${contentLength}${noulAnswer}`), good, 'Content-Length');
    assert.deepEqual(await answered(route, `HTTP/1.1 200 OK\r\n\r\n${noulAnswer}`), good, 'to the close');
  });

  test(`one reader: a ${route} judge refuses truncated, malformed or ambiguous framing, and never reads it as JSON`, async () => {
    for (const [what, raw] of [
      ['a chunk cut short', `${chunkedHead}${chunks(noulAnswer, 500).slice(0, -6)}`],
      ['no last chunk', `${chunkedHead}${chunks(noulAnswer, 7)}`],
      ['a last chunk with no end', `${chunkedHead}${chunks(noulAnswer, 7)}0\r\n`],
      ['a size that is not hexadecimal', `${chunkedHead}zz\r\n${noulAnswer}\r\n0\r\n\r\n`],
      ['a chunk with no line end', `${chunkedHead}2\r\n{}XX0\r\n\r\n`],
      [
        'a second message after the last chunk',
        `${chunkedHead}${chunks(noulAnswer, 7)}0\r\n\r\nHTTP/1.1 200 OK\r\n\r\n`,
      ],
      [
        'both framings at once',
        `HTTP/1.1 200 OK\r\nContent-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n${noulAnswer}`,
      ],
      ['two lengths', `HTTP/1.1 200 OK\r\nContent-Length: 5\r\nContent-Length: 6\r\n\r\n${noulAnswer}`],
      ['another encoding', `HTTP/1.1 200 OK\r\nTransfer-Encoding: gzip\r\n\r\n${noulAnswer}`],
      ['less than its length', `HTTP/1.1 200 OK\r\nContent-Length: ${noulAnswer.length + 9}\r\n\r\n${noulAnswer}`],
      ['more than its length', `HTTP/1.1 200 OK\r\nContent-Length: ${noulAnswer.length}\r\n\r\n${noulAnswer}{}`],
      ['a chunked error', `HTTP/1.1 500 Oops\r\nTransfer-Encoding: chunked\r\n\r\n${chunks(noulAnswer, 7)}0\r\n\r\n`],
    ] as const) {
      const result = await answered(route, raw);
      assert.equal(result.kind, 'refused', what);
      assert.equal((result as { code: string }).code, 'NETWORK_FAILURE', what);
    }
  });
}

test('one reader: chunked bytes past the ceiling are refused, however they are framed', async () => {
  const body = 'x'.repeat(70_000);
  const result = await answered('hosted', `${chunkedHead}${chunks(body, 4096)}0\r\n\r\n`);
  assert.equal(result.kind, 'refused');
  assert.equal((result as { code: string }).code, 'RESPONSE_TOO_LARGE');
});

test('a call for a cloud model through a local server is refused before a byte is written', () => {
  const local = {
    judgeId: 'local',
    version: 1,
    kind: 'local-endpoint' as const,
    provider: 'ollama',
    endpoint: 'http://127.0.0.1:11434/v1/systemone',
    approvedAddressSet: ['127.0.0.1'],
    promptTemplate: 'local-noul-v1',
    protocol: 'noul' as const,
  };
  for (const model of ['nimble:cloud', 'tev1-cloud'])
    assert.deepEqual(
      prepareJudgeTransportRequest({
        judge: { ...local, model },
        state: '{}',
        questionName: 'decision',
        instructions: 'Is this asking me for something?',
        maxInputTokens: 4096,
        maxOutputTokens: 8,
      }),
      { kind: 'refused', code: 'ADAPTER_REFERENCE_BLOCKED', preIo: true },
      model,
    );
});

test('J9, J11: a judge in a workflow’s flow is named as a gate’s is, each once, in the preview’s own text', () => {
  const luna = judgeOn('gpt-6-luna-openai');
  const decider = { ...judgeOn('decider-1.2-vercel'), judgeId: 'other', version: 2 };
  const local = {
    judgeId: 'local-model',
    version: 1,
    kind: 'local-endpoint',
    provider: 'ollama',
    model: 'nimble',
    endpoint: 'http://127.0.0.1:11434/v1/systemone',
    approvedAddressSet: ['127.0.0.1'],
    promptTemplate: 'local-noul-v1',
    protocol: 'noul',
  };
  const workflow = (steps: Record<string, unknown>, agentic?: unknown) =>
    ({
      kind: 'rule',
      rule: { ...(agentic === undefined ? {} : { agentic }), flow: { steps } },
    }) as unknown as ActivationDocumentV1;
  const [where, kept, ...rest] = hostedJudgeDestination(workflow({ ask: { kind: 'judge', ask: { judge: luna } } }));
  assert.equal(where, 'Judge judge-1@1: the fields it is given are sent to OpenAI (api.openai.com), to GPT-6 Luna.');
  assert.equal(kept, route('gpt-6-luna-openai').keeps);
  assert.deepEqual(rest, []);
  assert.match(
    hostedJudgeDestination(workflow({ pick: { kind: 'route', judge: { judge: decider } } }))[0] ?? '',
    /Judge other@2: .*Perplexity/u,
    'a route step’s judge',
  );
  assert.deepEqual(
    hostedJudgeDestination(workflow({ one: { kind: 'judge', ask: { judge: luna } } }, { judge: luna })).length,
    2,
    'the gate and a step using one judge name it once',
  );
  assert.deepEqual(hostedJudgeDestination(workflow({ here: { kind: 'judge', ask: { judge: local } } })), []);
  assert.match(
    hostedJudgeDestination(workflow({ ask: { kind: 'judge', ask: { judge: { ...luna, model: 'gpt-7' } } } }))[0] ?? '',
    /sent to openai, on a route this release does not list/u,
    'a judge the table does not know still says it leaves',
  );
});
