import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import type net from 'node:net';
import { test } from 'node:test';
import { CommsError } from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { LINEAR_GRAPHQL_ENDPOINT } from '../src/domain/linear-target.ts';
import { LINEAR_OAUTH_TOKEN_ENDPOINT, preparePinnedConnection } from '../src/network/pinned-connection.ts';
import type { LinearClient, LinearOutcome } from '../src/runtime/linear-client.ts';
import {
  decodeLinearBundle,
  encodeLinearBundle,
  exchangeLinearCode,
  LINEAR_FLOW_ID,
  LINEAR_PEOPLE_QUERY,
  type LinearAppCheckV1,
  LinearConnectFlows,
  type LinearTokenTransport,
  refreshLinearTokens,
} from '../src/runtime/linear-oauth.ts';
import { WINDOWS_SKIP } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * The Linear app's approval flow in the event service (design 2026-11-26-linear-app-connect D2). Linear is never reached:
 * the token endpoint is an injected transport that records each form, GraphQL is a stand-in client, and the browser
 * coming back is a request to the flow's own listener on 127.0.0.1. The client id is the plan's made-up one, and every
 * token is fake.
 */

const CLIENT_ID = '0123456789abcdef0123456789abcdef';
const ORGANIZATION = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'example-north', urlKey: 'example-north' };
const TEAM = { id: '11111111-1111-4111-8111-111111111111', key: 'NOR', name: 'North' };
const ANA = { id: '22222222-2222-4222-8222-222222222222', name: 'Ana Example', email: 'ana@northwind.example' };
const BO = { id: '33333333-3333-4333-8333-333333333333', name: 'Bo Example', email: 'bo@northwind.example' };
const ACCESS = 'fake-access-token-one';
const REFRESH = 'fake-refresh-token-one';
/** The Linear app's client secret, made up: the profile carries it, and Linear asks for it (2026-11-26). */
const SECRET = 'fake-secret-0123456789abcdef';

/** A port nothing listens on now, found by the OS: never 4318, and never one a real app uses. */
async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.notEqual(port, 4318);
  return port;
}

/** Whether something can listen on `port` now: the listener a flow had there is gone. */
async function portIsFree(port: number): Promise<boolean> {
  const server = http.createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    return true;
  } catch {
    return false;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** The browser coming back to the flow's listener, as Linear's redirect would send it. */
function callback(port: number, query: Record<string, string>): Promise<number> {
  const search = new URLSearchParams(query).toString();
  return new Promise((resolve, reject) => {
    const request = http.get({ host: '127.0.0.1', port, path: `/linear/callback?${search}` }, (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode ?? 0));
    });
    request.once('error', reject);
  });
}

interface Rig {
  readonly flows: LinearConnectFlows;
  readonly forms: URLSearchParams[];
  readonly graphql: { readonly key: string; readonly query: string }[];
  readonly answers: { status: number; body: unknown }[];
  close(): Promise<void>;
}

/**
 * Linear's token endpoint as it answers an app approved with `actor=app` (measured 2026-11-26): `invalid_client` without
 * the app's client secret, whatever PKCE proves.
 */
const needsSecret = (form: URLSearchParams): { status: number; body: unknown } | null =>
  form.get('client_secret') === SECRET
    ? null
    : { status: 400, body: { error: 'invalid_client', error_description: 'Invalid client credentials' } };

function rig(
  options: {
    readonly flowMs?: number;
    readonly emails?: readonly string[];
    /** Answer as Linear does when the app's secret is needed. */
    readonly needsSecret?: boolean;
    readonly transport?: LinearTokenTransport;
  } = {},
): Rig {
  const forms: URLSearchParams[] = [];
  const graphql: { key: string; query: string }[] = [];
  const answers: { status: number; body: unknown }[] = [];
  const transport: LinearTokenTransport =
    options.transport ??
    (async ({ body }) => {
      const form = new URLSearchParams(body);
      forms.push(form);
      const next = (options.needsSecret === true ? needsSecret(form) : null) ??
        answers.shift() ?? {
          status: 200,
          body: { access_token: ACCESS, refresh_token: REFRESH, token_type: 'Bearer', expires_in: 86399 },
        };
      return { status: next.status, body: Buffer.from(JSON.stringify(next.body)) };
    });
  const client: Pick<LinearClient, 'request'> = {
    async request({ key, query }): Promise<LinearOutcome> {
      graphql.push({ key, query });
      if (query === LINEAR_PEOPLE_QUERY)
        return {
          kind: 'data',
          status: 200,
          data: {
            users: {
              nodes: [
                BO,
                { ...ANA, email: 'Ana@Northwind.example' },
                { id: '44444444-4444-4444-8444-444444444444', name: 'Gone', email: 'gone@x.example', active: false },
                { id: '55555555-5555-4555-8555-555555555555', name: 'Agent Comms', email: 'app@x.example', app: true },
              ],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          },
        };
      return {
        kind: 'data',
        status: 200,
        data: {
          viewer: { organization: ORGANIZATION, email: 'app@x.example', name: 'Agent Comms' },
          teams: { nodes: [TEAM] },
        },
      };
    },
  };
  const flows = new LinearConnectFlows({
    transport,
    client,
    connectedIn: () => null,
    identityEmails: async () => new Set(options.emails ?? ['ana@northwind.example']),
    ...(options.flowMs === undefined ? {} : { flowMs: options.flowMs }),
  });
  return { flows, forms, graphql, answers, close: () => flows.close() };
}

const reasonOf = (error: unknown): string | undefined =>
  error instanceof CommsError ? (error.details as { reason?: string } | undefined)?.reason : undefined;

function rejectsWith(reason: string) {
  return (error: unknown) => {
    assert.ok(error instanceof CommsError, String(error));
    assert.equal(reasonOf(error), reason, `${error.code}: ${error.message}`);
    return true;
  };
}

/** Whether `promise` is still waiting after `ms`: the flow did not end. */
async function stillWaiting(promise: Promise<unknown>, ms = 150): Promise<boolean> {
  const marker = Symbol('waiting');
  const result = await Promise.race([
    promise.then(
      () => 'settled',
      () => 'settled',
    ),
    new Promise((resolve) => setTimeout(() => resolve(marker), ms)),
  ]);
  return result === marker;
}

test('start makes the approval address D2 names, exactly, and a flow id the shared interface names', {
  skip: WINDOWS_SKIP,
}, async () => {
  const { flows, close } = rig();
  try {
    const port = await freePort();
    const before = Date.now();
    const started = await flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port });
    assert.match(started.flowId, LINEAR_FLOW_ID);
    assert.match(started.flowId, /^lfl_[A-Z2-7]{16}$/u, 'it reads as RFC 4648 base32 too');
    assert.ok(started.expiresAt >= before + 600_000 && started.expiresAt <= Date.now() + 600_000);
    const url = new URL(started.url);
    assert.equal(`${url.origin}${url.pathname}`, 'https://linear.app/oauth/authorize');
    assert.deepEqual(
      [...url.searchParams.keys()].sort(),
      [
        'actor',
        'client_id',
        'code_challenge',
        'code_challenge_method',
        'prompt',
        'redirect_uri',
        'response_type',
        'scope',
        'state',
      ],
      'nothing more: no secret, no token',
    );
    assert.equal(url.searchParams.get('client_id'), CLIENT_ID);
    assert.equal(url.searchParams.get('redirect_uri'), `http://localhost:${port}/linear/callback`);
    assert.equal(url.searchParams.get('response_type'), 'code');
    assert.equal(url.searchParams.get('scope'), 'read,write');
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(url.searchParams.get('actor'), 'app');
    assert.equal(url.searchParams.get('prompt'), 'consent');
    assert.match(url.searchParams.get('code_challenge') ?? '', /^[A-Za-z0-9_-]{43}$/u);
    // 128 bits of state, base64url.
    assert.match(url.searchParams.get('state') ?? '', /^[A-Za-z0-9_-]{22}$/u);
    const again = await flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: await freePort() });
    assert.notEqual(new URL(again.url).searchParams.get('state'), url.searchParams.get('state'));
  } finally {
    await close();
  }
});

test('a wrong or missing state never completes a flow: it keeps waiting, and the right one completes it', {
  skip: WINDOWS_SKIP,
}, async () => {
  const { flows, forms, graphql, close } = rig();
  try {
    const port = await freePort();
    const started = await flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port });
    const url = new URL(started.url);
    const state = url.searchParams.get('state') ?? '';
    const waiting = flows.wait(started.flowId);
    waiting.catch(() => undefined);
    assert.equal(await callback(port, { code: 'fake-code', state: `${state}x` }), 400);
    assert.equal(await callback(port, { code: 'fake-code' }), 400);
    assert.equal(await callback(port, { code: 'fake-code', state: '' }), 400);
    assert.equal(await callback(port, { error: 'access_denied', state: 'not-it' }), 400, 'nor a decline');
    assert.ok(await stillWaiting(waiting), 'the flow is still waiting');
    assert.equal(forms.length, 0, 'nothing was exchanged');

    assert.equal(await callback(port, { code: 'fake-code', state }), 200);
    const check = await waiting;
    assert.deepEqual(check, {
      flowId: started.flowId,
      organization: ORGANIZATION,
      teams: [TEAM],
      connectedIn: null,
      people: [ANA, BO].map((person) =>
        person === ANA ? { ...person, email: 'Ana@Northwind.example' } : { ...person },
      ),
      suggestedMeId: ANA.id,
    } satisfies LinearAppCheckV1);
    // The exchange: PKCE's verifier, and no client secret.
    assert.equal(forms.length, 1);
    const [form] = forms;
    assert.deepEqual([...(form?.keys() ?? [])].sort(), [
      'client_id',
      'code',
      'code_verifier',
      'grant_type',
      'redirect_uri',
    ]);
    assert.equal(form?.get('grant_type'), 'authorization_code');
    assert.equal(form?.get('code'), 'fake-code');
    assert.equal(form?.get('client_id'), CLIENT_ID);
    assert.equal(form?.get('redirect_uri'), `http://localhost:${port}/linear/callback`);
    const verifier = form?.get('code_verifier') ?? '';
    assert.equal(
      createHash('sha256').update(verifier).digest('base64url'),
      url.searchParams.get('code_challenge'),
      'S256',
    );
    // The token read the workspace and its people, as a header Linear takes.
    assert.deepEqual(
      graphql.map(({ key }) => key),
      [`Bearer ${ACCESS}`, `Bearer ${ACCESS}`],
    );
    // What the wait gives holds no token.
    assert.doesNotMatch(JSON.stringify(check), /fake-access|fake-refresh|fake-code/u);
    // The one answer has come, so the listener is gone and its port free.
    assert.equal(await portIsFree(port), true);
    // A second wait gives the same.
    assert.deepEqual(await flows.wait(started.flowId), check);
    const approved = flows.approved(started.flowId, 'acme');
    assert.equal(approved.bundle.access, ACCESS);
    assert.equal(approved.bundle.refresh, REFRESH);
    assert.equal(approved.clientId, CLIENT_ID);
    assert.throws(() => flows.approved(started.flowId, 'northwind'), /another workspace/u);
    flows.drop(started.flowId);
    assert.throws(() => flows.approved(started.flowId, 'acme'), /used already/u);
  } finally {
    await close();
  }
});

test('a decline ends the flow as declined, and frees the port', { skip: WINDOWS_SKIP }, async () => {
  const { flows, forms, close } = rig();
  try {
    const port = await freePort();
    const started = await flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port });
    const state = new URL(started.url).searchParams.get('state') ?? '';
    const waiting = assert.rejects(flows.wait(started.flowId), rejectsWith('LINEAR_APPROVAL_DECLINED'));
    assert.equal(await callback(port, { error: 'access_denied', state }), 200);
    await waiting;
    await assert.rejects(flows.wait(started.flowId), rejectsWith('LINEAR_APPROVAL_DECLINED'), 'and says so again');
    assert.equal(forms.length, 0);
    assert.equal(await portIsFree(port), true);
    assert.equal(flows.size, 0);
  } finally {
    await close();
  }
});

test('Linear refusing the code ends the flow as refused, by its one OAuth word, keeping nothing', {
  skip: WINDOWS_SKIP,
}, async () => {
  const { flows, answers, close } = rig();
  try {
    const port = await freePort();
    const started = await flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port });
    const state = new URL(started.url).searchParams.get('state') ?? '';
    answers.push({ status: 400, body: { error: 'invalid_grant', error_description: 'echoes fake-code' } });
    const waiting = assert.rejects(flows.wait(started.flowId), (error: unknown) => {
      assert.equal(reasonOf(error), 'LINEAR_APPROVAL_REFUSED');
      assert.equal((error as CommsError).details?.linearError, 'invalid_grant');
      assert.match(String((error as Error).message), /\(invalid_grant\)/u, 'Linear’s word, so the person can say it');
      assert.doesNotMatch(String((error as Error).message), /fake-code|echoes/u, 'never Linear’s free text');
      return true;
    });
    await callback(port, { code: 'fake-code', state });
    await waiting;
    assert.throws(() => flows.approved(started.flowId, 'acme'), rejectsWith('LINEAR_APPROVAL_REFUSED'));
  } finally {
    await close();
  }
});

test('an error that is not the person’s Deny is a refusal by its word; one not shaped as a word is unreadable', {
  skip: WINDOWS_SKIP,
}, async () => {
  for (const [error, word] of [
    ['invalid_scope', 'invalid_scope'],
    ['<b>x</b>', 'unreadable'],
  ] as const) {
    const { flows, forms, close } = rig();
    try {
      const port = await freePort();
      const started = await flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port });
      const state = new URL(started.url).searchParams.get('state') ?? '';
      const waiting = assert.rejects(flows.wait(started.flowId), (caught: unknown) => {
        assert.equal(reasonOf(caught), 'LINEAR_APPROVAL_REFUSED');
        assert.equal((caught as CommsError).details?.linearError, word);
        return true;
      });
      assert.equal(await callback(port, { error, state }), 200);
      await waiting;
      assert.equal(forms.length, 0, 'no code, so nothing is sent to the token endpoint');
    } finally {
      await close();
    }
  }
});

test('no answer in time ends the flow as timed out, and frees the port', { skip: WINDOWS_SKIP }, async () => {
  const { flows, close } = rig({ flowMs: 150 });
  try {
    const port = await freePort();
    const started = await flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port });
    await assert.rejects(flows.wait(started.flowId), rejectsWith('LINEAR_APPROVAL_TIMEOUT'));
    assert.equal(await portIsFree(port), true);
    await assert.rejects(flows.wait(started.flowId), rejectsWith('LINEAR_APPROVAL_TIMEOUT'));
  } finally {
    await close();
  }
});

test('two flows at once on one port: the second start fails as the port in use', { skip: WINDOWS_SKIP }, async () => {
  const { flows, close } = rig();
  const other = http.createServer();
  try {
    const port = await freePort();
    await flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port });
    await assert.rejects(
      flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port }),
      rejectsWith('LINEAR_PORT_IN_USE'),
    );
    // Something else on the port, not a flow of ours.
    const taken = await freePort();
    await new Promise<void>((resolve) => other.listen(taken, '127.0.0.1', resolve));
    await assert.rejects(
      flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: taken }),
      rejectsWith('LINEAR_PORT_IN_USE'),
    );
    assert.equal(flows.size, 1, 'a refused start leaves nothing behind');
  } finally {
    await new Promise<void>((resolve) => other.close(() => resolve()));
    await close();
  }
});

test('cancelling mid-wait ends the wait as cancelled, closes the listener and frees the port', {
  skip: WINDOWS_SKIP,
}, async () => {
  const { flows, close } = rig();
  try {
    const port = await freePort();
    const started = await flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port });
    const waiting = assert.rejects(flows.wait(started.flowId), rejectsWith('LINEAR_APPROVAL_CANCELLED'));
    assert.deepEqual(await flows.cancel(started.flowId), { flowId: started.flowId, cancelled: true });
    await waiting;
    assert.equal(await portIsFree(port), true);
    assert.deepEqual(await flows.cancel(started.flowId), { flowId: started.flowId, cancelled: true }, 'again is fine');
    // The port can take a new flow at once.
    await flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port });
  } finally {
    await close();
  }
});

test('a wait given up leaves the flow waiting for its answer', { skip: WINDOWS_SKIP }, async () => {
  const { flows, close } = rig();
  try {
    const port = await freePort();
    const started = await flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port });
    const controller = new AbortController();
    const waiting = flows.wait(started.flowId, controller.signal);
    controller.abort();
    await assert.rejects(waiting, { code: 'TRANSIENT' });
    const state = new URL(started.url).searchParams.get('state') ?? '';
    await callback(port, { code: 'fake-code', state });
    assert.equal((await flows.wait(started.flowId)).organization.id, ORGANIZATION.id);
  } finally {
    await close();
  }
});

test('"You in Linear" is suggested only by an email of the workspace’s own accounts', {
  skip: WINDOWS_SKIP,
}, async () => {
  const { flows, close } = rig({ emails: ['someone@else.example'] });
  try {
    const port = await freePort();
    const started = await flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port });
    const state = new URL(started.url).searchParams.get('state') ?? '';
    await callback(port, { code: 'fake-code', state });
    const check = await flows.wait(started.flowId);
    assert.equal(check.suggestedMeId, null);
    assert.deepEqual(
      check.people.map(({ id }) => id),
      [ANA.id, BO.id],
      'active people only: no app, no one gone',
    );
  } finally {
    await close();
  }
});

test('start refuses a client id or a port that is no Linear app’s, before it listens', async () => {
  const { flows, close } = rig();
  try {
    for (const [clientId, redirectPort] of [
      ['short', 53794],
      ['lin_api_ 0123456789abcdef', 53794],
      [CLIENT_ID, 80],
      [CLIENT_ID, 65536],
    ] as const)
      await assert.rejects(flows.start({ tenant: 'acme', clientId, redirectPort }), rejectsWith('LINEAR_NO_APP'));
    assert.equal(flows.size, 0);
  } finally {
    await close();
  }
});

test('a refresh sends the refresh token and the client id, and no secret; Linear’s refusal is its OAuth word', async () => {
  const forms: URLSearchParams[] = [];
  let next: { status: number; body: unknown } | null = null;
  const transport: LinearTokenTransport = async ({ body }) => {
    forms.push(new URLSearchParams(body));
    const answer = next ?? { status: 200, body: { access_token: 'fake-a2', refresh_token: 'fake-r2', expires_in: 60 } };
    return { status: answer.status, body: Buffer.from(JSON.stringify(answer.body)) };
  };
  const renewed = await refreshLinearTokens(transport, { refresh: REFRESH, clientId: CLIENT_ID }, () => 1_000);
  assert.deepEqual(renewed, { kind: 'tokens', bundle: { access: 'fake-a2', refresh: 'fake-r2', expiresAt: 61_000 } });
  assert.deepEqual(Object.fromEntries(forms[0] ?? []), {
    grant_type: 'refresh_token',
    refresh_token: REFRESH,
    client_id: CLIENT_ID,
  });
  next = { status: 400, body: { error: 'invalid_grant' } };
  assert.deepEqual(await refreshLinearTokens(transport, { refresh: REFRESH, clientId: CLIENT_ID }), {
    kind: 'refused',
    status: 400,
    code: 'invalid_grant',
  });
  next = { status: 401, body: 'nope' };
  assert.deepEqual(await refreshLinearTokens(transport, { refresh: REFRESH, clientId: CLIENT_ID }), {
    kind: 'refused',
    status: 401,
    code: 'HTTP_401',
  });
  for (const status of [429, 500, 503]) {
    next = { status, body: {} };
    assert.deepEqual(await refreshLinearTokens(transport, { refresh: REFRESH, clientId: CLIENT_ID }), {
      kind: 'retry',
      status,
    });
  }
  next = { status: 200, body: { access_token: 'has a space', refresh_token: 'fake-r3', expires_in: 60 } };
  assert.equal((await refreshLinearTokens(transport, { refresh: REFRESH, clientId: CLIENT_ID })).kind, 'retry');
  assert.deepEqual(
    await exchangeLinearCode(async () => null, { code: 'c', redirectUri: 'r', clientId: 'x', verifier: 'v' }),
    {
      kind: 'retry',
      status: null,
    },
  );
});

test('a bundle is kept as JSON { access, refresh, expiresAt, clientSecret? }, either shape, and anything else reads as none', () => {
  const bundle = { access: ACCESS, refresh: REFRESH, expiresAt: 1_780_000_000_000 };
  assert.deepEqual(JSON.parse(encodeLinearBundle(bundle)), bundle);
  assert.deepEqual(decodeLinearBundle(encodeLinearBundle(bundle)), bundle);
  // With the app's secret, which its renewals send: kept beside the tokens, sealed with them.
  const withSecret = { ...bundle, clientSecret: SECRET };
  assert.deepEqual(JSON.parse(encodeLinearBundle(withSecret)), withSecret);
  assert.deepEqual(decodeLinearBundle(encodeLinearBundle(withSecret)), withSecret);
  assert.deepEqual(decodeLinearBundle(JSON.stringify(bundle)), bundle, 'one kept before secrets reads as it did');
  for (const material of [
    '',
    'lin_api_fake',
    '{}',
    '{"access":"a b","refresh":"r","expiresAt":1}',
    '[1]',
    JSON.stringify({ ...bundle, clientSecret: 'short' }),
    JSON.stringify({ ...bundle, clientSecret: 'not a secret at all, spaces' }),
    JSON.stringify({ ...bundle, clientSecret: 1234567890123456 }),
    JSON.stringify({ ...bundle, clientSecret: null }),
  ])
    assert.equal(decodeLinearBundle(material), null, material);
});

// ── The app's client secret (design 2026-11-26-linear-app-connect D2, D5, as amended) ──────────────────────────────

test('with the app’s secret, the exchange sends client_secret beside PKCE’s verifier, and the approval keeps it for the slot', {
  skip: WINDOWS_SKIP,
}, async () => {
  const { flows, forms, close } = rig({ needsSecret: true });
  try {
    const port = await freePort();
    const started = await flows.start({
      tenant: 'acme',
      clientId: CLIENT_ID,
      redirectPort: port,
      clientSecret: SECRET,
    });
    const url = new URL(started.url);
    assert.equal(url.searchParams.get('client_secret'), null, 'never in the browser’s address');
    assert.ok(!started.url.includes(SECRET));
    const waiting = flows.wait(started.flowId);
    assert.equal(await callback(port, { code: 'fake-code', state: url.searchParams.get('state') ?? '' }), 200);
    const check = await waiting;
    assert.equal(check.organization.id, ORGANIZATION.id);
    const [form] = forms;
    assert.deepEqual([...(form?.keys() ?? [])].sort(), [
      'client_id',
      'client_secret',
      'code',
      'code_verifier',
      'grant_type',
      'redirect_uri',
    ]);
    assert.equal(form?.get('client_secret'), SECRET);
    assert.equal(
      createHash('sha256')
        .update(form?.get('code_verifier') ?? '')
        .digest('base64url'),
      url.searchParams.get('code_challenge'),
      'PKCE as well',
    );
    const approved = flows.approved(started.flowId, 'acme');
    assert.equal(approved.bundle.clientSecret, SECRET, 'sealed with the tokens, for the renewals');
    assert.ok(!JSON.stringify(check).includes(SECRET));
  } finally {
    await close();
  }
});

test('an app Linear needs the secret of, started without one, is refused as Linear says: invalid_client', {
  skip: WINDOWS_SKIP,
}, async () => {
  const { flows, forms, close } = rig({ needsSecret: true });
  try {
    const port = await freePort();
    const started = await flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port });
    const state = new URL(started.url).searchParams.get('state') ?? '';
    const waiting = assert.rejects(flows.wait(started.flowId), (error: unknown) => {
      assert.equal(reasonOf(error), 'LINEAR_APPROVAL_REFUSED');
      assert.equal((error as CommsError).details?.linearError, 'invalid_client');
      return true;
    });
    await callback(port, { code: 'fake-code', state });
    await waiting;
    assert.equal(forms[0]?.get('client_secret'), null, 'with no secret in the profile, none is sent: as before');
  } finally {
    await close();
  }
});

test('start refuses a secret that is not one, before it listens, and never says it back', async () => {
  const { flows, close } = rig();
  try {
    for (const clientSecret of ['short', 'a'.repeat(129), 'has a space 0123456789', 'lin_api_0123456789abcdef'])
      await assert.rejects(
        flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: 53794, clientSecret }),
        (error: unknown) => {
          assert.equal(reasonOf(error), 'LINEAR_NO_APP');
          assert.ok(
            !JSON.stringify({ ...(error as CommsError), message: (error as Error).message }).includes(clientSecret),
          );
          return true;
        },
      );
    assert.equal(flows.size, 0);
  } finally {
    await close();
  }
});

test('a refresh sends the app’s secret when the bundle has it, and Linear refuses one without it', async () => {
  const forms: URLSearchParams[] = [];
  const transport: LinearTokenTransport = async ({ body }) => {
    const form = new URLSearchParams(body);
    forms.push(form);
    const answer = needsSecret(form) ?? {
      status: 200,
      body: { access_token: 'fake-a2', refresh_token: 'fake-r2', expires_in: 60 },
    };
    return { status: answer.status, body: Buffer.from(JSON.stringify(answer.body)) };
  };
  const renewed = await refreshLinearTokens(
    transport,
    { refresh: REFRESH, clientId: CLIENT_ID, clientSecret: SECRET },
    () => 1_000,
  );
  assert.deepEqual(renewed, { kind: 'tokens', bundle: { access: 'fake-a2', refresh: 'fake-r2', expiresAt: 61_000 } });
  assert.deepEqual(Object.fromEntries(forms[0] ?? []), {
    grant_type: 'refresh_token',
    refresh_token: REFRESH,
    client_id: CLIENT_ID,
    client_secret: SECRET,
  });
  assert.deepEqual(await refreshLinearTokens(transport, { refresh: REFRESH, clientId: CLIENT_ID }), {
    kind: 'refused',
    status: 400,
    code: 'invalid_client',
  });
  assert.equal(forms[1]?.get('client_secret'), null);
});

test('the app’s secret is in no flow’s result and no flow’s error, whichever way it ends', {
  skip: WINDOWS_SKIP,
}, async () => {
  const said: unknown[] = [];
  const keep = (value: unknown) => {
    said.push(value);
  };
  const caught = async (promise: Promise<unknown>) => {
    try {
      keep(await promise);
    } catch (error) {
      keep(error);
    }
  };
  /**
   * What `approved` refuses with. What it hands over is the tokens and the secret, bound for the connection's sealed
   * slot in this process: never a result, so not one of what is said.
   */
  const refusedWith = (work: () => unknown) => {
    try {
      work();
    } catch (error) {
      keep(error);
    }
  };
  const flowEnding = async (
    options: Parameters<typeof rig>[0],
    end: (input: { flows: LinearConnectFlows; port: number; state: string; flowId: string }) => Promise<void>,
  ) => {
    const { flows, close } = rig(options);
    try {
      const port = await freePort();
      const started = await flows.start({
        tenant: 'acme',
        clientId: CLIENT_ID,
        redirectPort: port,
        clientSecret: SECRET,
      });
      keep(started);
      await end({ flows, port, state: new URL(started.url).searchParams.get('state') ?? '', flowId: started.flowId });
      refusedWith(() => flows.approved(started.flowId, 'acme'));
      refusedWith(() => flows.approved(started.flowId, 'northwind'));
      await caught(flows.cancel(started.flowId));
      await caught(flows.wait(started.flowId));
      // A second start on the port, and a start that is no app's.
      await caught(flows.start({ tenant: 'acme', clientId: CLIENT_ID, redirectPort: port, clientSecret: SECRET }));
      await caught(flows.start({ tenant: 'acme', clientId: 'short', redirectPort: port, clientSecret: SECRET }));
    } finally {
      await close();
    }
  };
  // Approved, and the connection's tokens handed over.
  await flowEnding({ needsSecret: true }, async ({ port, state, flows, flowId }) => {
    const waiting = caught(flows.wait(flowId));
    await callback(port, { code: 'fake-code', state });
    await waiting;
    refusedWith(() => flows.approved(flowId, 'northwind'));
  });
  // Declined, refused at the exchange, refused in the redirect, Linear out of reach, no answer, cancelled, pending.
  await flowEnding({}, async ({ port, state, flows, flowId }) => {
    const waiting = caught(flows.wait(flowId));
    await callback(port, { error: 'access_denied', state });
    await waiting;
  });
  await flowEnding({ needsSecret: false }, async ({ port, state, flows, flowId }) => {
    const waiting = caught(flows.wait(flowId));
    await callback(port, { error: 'invalid_request', state });
    await waiting;
  });
  await flowEnding(
    {
      transport: async () => ({
        status: 401,
        body: Buffer.from(JSON.stringify({ error: 'invalid_client', error_description: `echoes ${SECRET}` })),
      }),
    },
    async ({ port, state, flows, flowId }) => {
      const waiting = caught(flows.wait(flowId));
      await callback(port, { code: 'fake-code', state });
      await waiting;
    },
  );
  await flowEnding({ transport: async () => null }, async ({ port, state, flows, flowId }) => {
    const waiting = caught(flows.wait(flowId));
    await callback(port, { code: 'fake-code', state });
    await waiting;
  });
  await flowEnding({ flowMs: 100 }, async ({ flows, flowId }) => {
    await caught(flows.wait(flowId));
  });
  await flowEnding({}, async ({ flows, flowId }) => {
    refusedWith(() => flows.approved(flowId, 'acme'));
    const waiting = caught(flows.wait(flowId));
    await caught(flows.cancel(flowId));
    await waiting;
  });
  assert.ok(said.length > 40, `every ending was seen: ${said.length}`);
  assert.ok(said.some((each) => each instanceof CommsError));
  for (const each of said) {
    const text =
      each instanceof Error
        ? JSON.stringify({ ...each, message: each.message, stack: each.stack, cause: String(each.cause ?? '') })
        : JSON.stringify(each);
    assert.ok(!text.includes(SECRET), text);
  }
});

test('the hosted network admits Linear’s token endpoint only for the Linear app’s purpose, before DNS', async () => {
  const lookups: string[] = [];
  const resolver = {
    async lookup(hostname: string) {
      lookups.push(hostname);
      return ['8.8.8.8'];
    },
  };
  const connection = await preparePinnedConnection({
    url: LINEAR_OAUTH_TOKEN_ENDPOINT,
    addressMode: 'global-only',
    hostedPurpose: 'linear-oauth',
    resolver,
  });
  assert.equal(connection.url.href, 'https://api.linear.app/oauth/token');
  assert.equal(connection.tls.certificateHost, 'api.linear.app');
  for (const url of [
    LINEAR_GRAPHQL_ENDPOINT,
    'https://api.linear.app/oauth/token/',
    'https://api.linear.app/oauth/token?x=1',
    'https://api.linear.app/oauth/revoke',
    'https://api.linear.app/oauth/authorize',
    'https://linear.app/oauth/token',
    'https://linear.app/oauth/authorize',
    'https://api.linear.app:8443/oauth/token',
    'http://api.linear.app/oauth/token',
    'https://api.typesafe.ai/v1/systemone',
  ])
    await assert.rejects(
      () => preparePinnedConnection({ url, addressMode: 'global-only', hostedPurpose: 'linear-oauth', resolver }),
      /global-only/u,
      url,
    );
  for (const hostedPurpose of [undefined, 'linear', 'analyse', 'session-context'] as const)
    await assert.rejects(
      () =>
        preparePinnedConnection({
          url: LINEAR_OAUTH_TOKEN_ENDPOINT,
          addressMode: 'global-only',
          hostedPurpose,
          resolver,
        }),
      /global-only/u,
      String(hostedPurpose),
    );
  assert.deepEqual(lookups, ['api.linear.app'], 'a refused URL never reaches DNS');
});
