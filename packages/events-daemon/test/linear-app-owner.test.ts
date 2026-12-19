import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type net from 'node:net';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CommsError, type DesktopOrigin, linearAppSecretRef, openCore } from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { run } from '../src/cli/program.ts';
import { EventControlClient } from '../src/control/client.ts';
import type { LinearConnectionSummaryV1, LinearConnectionV1 } from '../src/domain/linear-connections.ts';
import type { LinearAppCheckV1, LinearConnectStartV1 } from '../src/runtime/linear-oauth.ts';
import { type FakeLinear, type FakeLinearWorkspace, startFakeLinear } from './support/fake-linear.ts';
import { type LaneHarness, readDatabase, withLaneOwner } from './support/lane-harness.ts';
import { WINDOWS_SKIP } from './support/short-temp.ts';

assertLoopbackSeal();

/*
 * Connect Linear with the organisation's Linear app, through a real owner (design 2026-11-26-linear-app-connect D2–D6).
 * The workspace `events` has an organisation profile naming the app; Linear is the loopback fake, its token endpoint
 * included, reached through the same pinned seams as its GraphQL; and the person's browser coming back is a request to
 * the flow's own listener on 127.0.0.1. The client id is the plan's made-up one, every token is fake, and the people are
 * made up.
 */

const CLIENT_ID = '0123456789abcdef0123456789abcdef';
const ANA = { id: '22222222-2222-4222-8222-222222222222', name: 'Ana Example', email: 'events@example.test' };
const BO = { id: '33333333-3333-4333-8333-333333333333', name: 'Bo Example', email: 'bo@example.test' };
const APP_WORKSPACE: FakeLinearWorkspace = {
  key: 'fake-app-only-key-never-sent',
  organization: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'example-north', urlKey: 'example-north' },
  teams: [{ id: '11111111-1111-4111-8111-111111111111', key: 'NOR', name: 'North' }],
  people: [ANA, BO, { id: '44444444-4444-4444-8444-444444444444', name: 'App', email: 'app@example.test', app: true }],
};
const OTHER_WORKSPACE: FakeLinearWorkspace = {
  key: 'fake-other-only-key-never-sent',
  organization: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'example-labs', urlKey: 'example-labs' },
  teams: [{ id: '55555555-5555-4555-8555-555555555555', key: 'LAB', name: 'Labs' }],
  people: [BO],
};

const PERSON = 'person-setup:desktop-app';

/** A port nothing listens on now, found by the OS: never 4318. */
async function freePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.notEqual(port, 4318);
  return port;
}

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

/** The browser coming back, as Linear's redirect sends it. */
function callback(port: number, query: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = http.get(
      { host: '127.0.0.1', port, path: `/linear/callback?${new URLSearchParams(query).toString()}` },
      (response) => {
        response.resume();
        response.once('end', () => resolve(response.statusCode ?? 0));
      },
    );
    request.once('error', reject);
  });
}

/** The Linear app's client secret, made up: the profile carries it, and Linear asks for it (2026-11-26). */
const SECRET = 'fake-secret-0123456789abcdef';

/** The core this test's CLI opens, as `linear connect` opens it: the same home and the same folders. */
const coreOf = (harness: LaneHarness) =>
  openCore({
    env: { HOME: join(harness.configDir, '..'), PATH: '' },
    pathOverrides: { stateDir: harness.stateDir, configDir: harness.configDir },
  });

/**
 * The workspace `events` with an organisation profile that names the Linear app, or none — and, with `secret`, carries
 * its client secret, as `org add` leaves it: the record says only that it has one, and the file store holds it.
 */
async function profileNamesApp(
  harness: LaneHarness,
  port: number | null,
  options: { readonly secret?: string } = {},
): Promise<void> {
  const path = join(harness.configDir, 'config.json');
  const config = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  if (options.secret !== undefined) {
    // The file store, never the Keychain: the harness's mailbox would otherwise commit this configuration to it.
    config.secrets = { store: 'file' };
    await (await coreOf(harness).secrets('file')).set(linearAppSecretRef('events'), options.secret);
  }
  config.organisations = {
    events: {
      label: 'Events',
      source: { kind: 'file', path: '/example/profiles/events.agentcomms.json' },
      sha256: 'a'.repeat(64),
      readAt: '2026-11-26T08:00:00.000Z',
      addedAt: '2026-11-26T08:00:00.000Z',
      forOtherAddresses: false,
      ...(port === null
        ? {}
        : {
            linearApp: {
              clientId: CLIENT_ID,
              redirectPort: port,
              ...(options.secret === undefined ? {} : { hasSecret: true }),
            },
          }),
    },
  };
  await writeFile(path, `${JSON.stringify(config)}\n`);
}

const person = (harness: LaneHarness, clientName = PERSON) =>
  new EventControlClient({ stateDir: harness.stateDir, clientName });

/** The approval's start, the person approving it in Linear, and Linear's answer read: what `--wait` prints. */
async function approvedFlow(
  harness: LaneHarness,
  fake: FakeLinear,
  port: number,
  options: { readonly workspace?: FakeLinearWorkspace; readonly again?: string } = {},
): Promise<{ readonly started: LinearConnectStartV1; readonly check: LinearAppCheckV1 }> {
  const client = person(harness);
  const started = (await client.request('linear-connect-start', {
    tenant: 'events',
    clientId: CLIENT_ID,
    redirectPort: port,
    ...(options.again === undefined ? {} : { again: options.again }),
  })) as LinearConnectStartV1;
  const url = new URL(started.url);
  const code = fake.grant({
    challenge: url.searchParams.get('code_challenge') ?? '',
    workspace: options.workspace ?? APP_WORKSPACE,
  });
  const waiting = client.request('linear-connect-wait', { flowId: started.flowId });
  waiting.catch(() => undefined);
  assert.equal(await callback(port, { code, state: url.searchParams.get('state') ?? '' }), 200);
  return { started, check: (await waiting) as LinearAppCheckV1 };
}

function reasonIs(reason: string) {
  return (error: unknown) => {
    assert.ok(error instanceof CommsError, String(error));
    assert.equal((error.details as { reason?: string } | undefined)?.reason, reason, `${error.code}: ${error.message}`);
    return true;
  };
}

/**
 * A real owner, and Linear's loopback fake. `linear`: as Linear answers an app that needs its secret, and `profile`: the
 * secret the workspace's profile carries, if any.
 */
async function withAppOwner(
  work: (harness: LaneHarness, fake: FakeLinear, port: number) => Promise<void>,
  options: { readonly linear?: string; readonly profile?: string } = {},
) {
  const fake = await startFakeLinear({
    workspaces: [APP_WORKSPACE, OTHER_WORKSPACE],
    ...(options.linear === undefined ? {} : { clientSecret: options.linear }),
  });
  try {
    await withLaneOwner(
      async (harness) => {
        const port = await freePort();
        await profileNamesApp(harness, port, options.profile === undefined ? {} : { secret: options.profile });
        await work(harness, fake, port);
      },
      { linearClient: fake.clientOptions() },
    );
  } finally {
    await fake.close();
  }
}

const slots = (harness: LaneHarness) =>
  readDatabase(
    harness.stateDir,
    (database) =>
      (
        database
          .prepare("SELECT COUNT(*) AS n FROM event_secret_generations WHERE owner_kind = 'linear-connection'")
          .get() as { n: number }
      ).n,
  );
const connections = (harness: LaneHarness) =>
  readDatabase(
    harness.stateDir,
    (database) => (database.prepare('SELECT COUNT(*) AS n FROM linear_connections').get() as { n: number }).n,
  );

test('D2: an approval through the owner reads the Linear workspace, its people and who you are, and stores nothing', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withAppOwner(async (harness, fake, port) => {
    const { started, check } = await approvedFlow(harness, fake, port);
    assert.deepEqual(check, {
      flowId: started.flowId,
      organization: APP_WORKSPACE.organization,
      teams: APP_WORKSPACE.teams,
      connectedIn: null,
      people: [ANA, BO],
      // The workspace's own mailbox is Ana's address in Linear.
      suggestedMeId: ANA.id,
    });
    // The exchange went to the token endpoint through the pinned connection, with the verifier and no secret.
    assert.equal(fake.tokenRequests.length, 1);
    assert.equal(fake.tokenRequests[0]?.grant_type, 'authorization_code');
    assert.equal(fake.tokenRequests[0]?.client_id, CLIENT_ID);
    assert.equal(fake.tokenRequests[0]?.client_secret, undefined);
    assert.ok(fake.lookups.every((host) => host === 'api.linear.app'));
    assert.ok(fake.tlsNames.every((name) => name === 'api.linear.app/api.linear.app'));
    // The token read the workspace as the app.
    assert.ok(fake.requests.every(({ authorization }) => authorization === 'Bearer fake-access-2'));
    // Nothing is stored before a connection is added with it, and no token is in what came back.
    assert.equal(await connections(harness), 0);
    assert.equal(await slots(harness), 0);
    assert.doesNotMatch(JSON.stringify(check), /fake-access|fake-refresh|fake-code/u);
    assert.equal(await portIsFree(port), true, 'the listener closed with the one answer');
  });
});

test('D2: an approval is the person’s alone: an agent window and an unknown origin are refused', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withAppOwner(async (harness, _fake, port) => {
    const start = { tenant: 'events', clientId: CLIENT_ID, redirectPort: port };
    await assert.rejects(person(harness, 'events-lane-story-e2e').request('linear-connect-start', start), {
      code: 'APPROVAL_REQUIRED',
    });
    await assert.rejects(
      person(harness).request('linear-connect-start', { ...start, caller: { kind: 'window' } }),
      /not an agent window/u,
    );
    await assert.rejects(
      person(harness, 'events-lane-story-e2e').request('linear-connect-wait', { flowId: 'lfl_ABCDEFGH234567AB' }),
      { code: 'APPROVAL_REQUIRED' },
    );
    await assert.rejects(
      person(harness, 'events-lane-story-e2e').request('linear-connect-cancel', { flowId: 'lfl_ABCDEFGH234567AB' }),
      { code: 'APPROVAL_REQUIRED' },
    );
    assert.equal(await portIsFree(port), true, 'nothing listens');
  });
});

test('D2: a workspace whose profile names no Linear app, or another one, is refused before anything listens', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withAppOwner(async (harness, _fake, port) => {
    const client = person(harness);
    await assert.rejects(
      client.request('linear-connect-start', {
        tenant: 'events',
        clientId: 'abcdefabcdefabcdefabcdefabcdefab',
        redirectPort: port,
      }),
      reasonIs('LINEAR_NO_APP'),
    );
    await assert.rejects(
      client.request('linear-connect-start', { tenant: 'events', clientId: CLIENT_ID, redirectPort: port + 1 }),
      reasonIs('LINEAR_NO_APP'),
    );
    await profileNamesApp(harness, null);
    await assert.rejects(
      client.request('linear-connect-start', { tenant: 'events', clientId: CLIENT_ID, redirectPort: port }),
      reasonIs('LINEAR_NO_APP'),
    );
    await assert.rejects(
      client.request('linear-connect-start', { tenant: 'nowhere', clientId: CLIENT_ID, redirectPort: port }),
      { code: 'NOT_FOUND' },
    );
    assert.equal(await portIsFree(port), true);
  });
});

test('D2: a second start on the port fails as in use; cancelling frees it, and the cancelled wait says so', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withAppOwner(async (harness, _fake, port) => {
    const client = person(harness);
    const start = { tenant: 'events', clientId: CLIENT_ID, redirectPort: port };
    const started = (await client.request('linear-connect-start', start)) as LinearConnectStartV1;
    await assert.rejects(client.request('linear-connect-start', start), reasonIs('LINEAR_PORT_IN_USE'));
    const waiting = assert.rejects(
      client.request('linear-connect-wait', { flowId: started.flowId }),
      reasonIs('LINEAR_APPROVAL_CANCELLED'),
    );
    assert.deepEqual(await client.request('linear-connect-cancel', { flowId: started.flowId }), {
      flowId: started.flowId,
      cancelled: true,
    });
    await waiting;
    assert.equal(await portIsFree(port), true);
  });
});

const TEAM = APP_WORKSPACE.teams[0]?.id as string;

test('D3: an approval adds an app connection, once; one request carries an approval or a key, never both', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withAppOwner(async (harness, fake, port) => {
    const { check } = await approvedFlow(harness, fake, port);
    const client = person(harness);
    const add = { tenant: 'events', name: 'example-north', teamIds: [TEAM], flowId: check.flowId, meId: ANA.id };
    await assert.rejects(client.request('linear-connection-add', { ...add, hidden: 'fake-key' }), /never both/u);
    await assert.rejects(
      person(harness).request('linear-connection-add', { ...add, caller: { kind: 'window' } }),
      /not an agent window/u,
    );
    await assert.rejects(person(harness, 'events-lane-story-e2e').request('linear-connection-add', add), {
      code: 'APPROVAL_REQUIRED',
    });
    assert.equal(await connections(harness), 0, 'refused, nothing stored');
    const added = (await client.request('linear-connection-add', add)) as LinearConnectionV1;
    assert.equal(added.auth, 'app');
    assert.equal(added.authState, 'ready');
    assert.deepEqual(added.me, { id: ANA.id, name: ANA.name });
    assert.deepEqual(
      readDatabase(harness.stateDir, (database) =>
        database
          .prepare("SELECT purpose FROM event_secret_generations WHERE owner_kind = 'linear-connection'")
          .all()
          .map((row) => ({ ...row })),
      ),
      [{ purpose: 'linear-app' }],
    );
    // The approval is used: a second add with it finds none.
    await assert.rejects(client.request('linear-connection-add', { ...add, name: 'again' }), /used already/u);
    const { connections: listed } = (await client.request('linear-connections-list', { teams: true })) as {
      connections: LinearConnectionSummaryV1[];
    };
    assert.equal(listed[0]?.auth, 'app');
    assert.deepEqual(listed[0]?.me, { id: ANA.id, name: ANA.name });
    const anyone = (await person(harness, 'events-lane-story-e2e').request('linear-connections-list', {})) as {
      connections: LinearConnectionSummaryV1[];
    };
    assert.equal(anyone.connections[0]?.auth, undefined, 'anyone’s list says nothing of it');
  });
});

test('D3: approving again through the owner keeps the connection, and refuses another Linear workspace', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withAppOwner(async (harness, fake, port) => {
    const client = person(harness);
    const first = await approvedFlow(harness, fake, port);
    const added = (await client.request('linear-connection-add', {
      tenant: 'events',
      name: 'example-north',
      teamIds: [TEAM],
      flowId: first.check.flowId,
      meId: ANA.id,
    })) as LinearConnectionV1;
    const other = await approvedFlow(harness, fake, port, { workspace: OTHER_WORKSPACE, again: added.id });
    await assert.rejects(
      client.request('linear-connection-approve', { id: added.id, flowId: other.check.flowId }),
      reasonIs('LINEAR_OTHER_WORKSPACE'),
    );
    await client.request('linear-connect-cancel', { flowId: other.check.flowId });
    const again = await approvedFlow(harness, fake, port, { again: added.id });
    assert.equal(again.check.connectedIn, 'events', 'it is this workspace’s already');
    await assert.rejects(
      person(harness, 'events-lane-story-e2e').request('linear-connection-approve', {
        id: added.id,
        flowId: again.check.flowId,
      }),
      { code: 'APPROVAL_REQUIRED' },
    );
    const approved = (await client.request('linear-connection-approve', {
      id: added.id,
      flowId: again.check.flowId,
    })) as LinearConnectionV1;
    assert.equal(approved.id, added.id);
    assert.equal(approved.authState, 'ready');
    assert.deepEqual(approved.teams, added.teams);
    assert.deepEqual(approved.me, added.me);
    // A key connection is approved nowhere: it is connected again with the app only by removing it first.
    const keyed = (await client.request('linear-connection-add', {
      tenant: 'events',
      name: 'example-labs',
      teamIds: [OTHER_WORKSPACE.teams[0]?.id],
      hidden: OTHER_WORKSPACE.key,
    })) as LinearConnectionV1;
    assert.equal(keyed.auth, 'key');
    await assert.rejects(
      client.request('linear-connect-start', {
        tenant: 'events',
        clientId: CLIENT_ID,
        redirectPort: port,
        again: keyed.id,
      }),
      reasonIs('LINEAR_KEY_CONNECTION'),
    );
  });
});

// ── D7: the CLI ──────────────────────────────────────────────────────────────────────────────────────────────────────

const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: 'com.cueplusplus.agentcomms',
});
const APPROVAL_EXIT = new CommsError('APPROVAL_REQUIRED', 'x').exitCode;
const FLOW = 'lfl_ABCDEFGH234567AB';

interface Ran {
  readonly code: number;
  readonly out: string;
  readonly err: string;
  json<T>(): T;
}

/**
 * The person's command, as the app runs it (attested, no terminal), or at a terminal (`tty`): there `answers` are typed
 * one by one, each when its prompt is written, and the browser the command opens is `opened`.
 */
async function agentEvents(
  harness: LaneHarness,
  argv: readonly string[],
  options: {
    readonly env?: NodeJS.ProcessEnv;
    readonly tty?: boolean;
    readonly answers?: readonly { readonly prompt: RegExp; readonly line: string }[];
    readonly openBrowser?: (url: string) => boolean;
  } = {},
): Promise<Ran> {
  const tty = options.tty === true;
  const stdin = Object.assign(new PassThrough(), { isTTY: tty });
  if (!tty) stdin.end('');
  const stdout = Object.assign(new PassThrough(), { isTTY: tty });
  const stderr = Object.assign(new PassThrough(), { isTTY: tty });
  let out = '';
  let err = '';
  const answers = [...(options.answers ?? [])];
  stdout.on('data', (chunk) => {
    out += chunk;
  });
  stderr.on('data', (chunk) => {
    err += chunk;
    const next = answers[0];
    if (next?.prompt.test(err)) {
      answers.shift();
      setImmediate(() => stdin.write(`${next.line}\n`));
    }
  });
  const configDir = join(harness.stateDir, '..', 'config');
  const code = await run(
    ['--state-dir', harness.stateDir, '--config-dir', configDir, ...(tty ? [] : ['--json']), ...argv],
    {
      streams: { stdin, stdout, stderr },
      env: { HOME: join(configDir, '..'), PATH: '', ...options.env },
      desktopOrigin: ATTESTED,
      openBrowser: options.openBrowser ?? (() => false),
    },
  );
  stdin.end();
  await new Promise((resolve) => setImmediate(resolve));
  return { code, out, err, json: <T>() => JSON.parse(out) as T };
}

test('D7: linear connect, approve and add --flow are refused in an MCP process and an agent shell', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withAppOwner(async (harness, fake, port) => {
    for (const env of [{ AGENTCOMMS_MCP_SERVER: 'events' }, { CLAUDECODE: '1' }])
      for (const argv of [
        ['linear', 'connect', '--workspace', 'events'],
        ['linear', 'connect', '--workspace', 'events', '--again', 'lnc_AAAAAAAAAAAAAAAA'],
        ['linear', 'connect', '--wait', FLOW],
        ['linear', 'connect', '--cancel', FLOW],
        ['linear', 'approve', 'lnc_AAAAAAAAAAAAAAAA', '--flow', FLOW],
        ['linear', 'add', '--workspace', 'events', '--name', 'x', '--teams', TEAM, '--flow', FLOW, '--me', ANA.id],
      ]) {
        const refused = await agentEvents(harness, argv, { env });
        assert.equal(refused.code, APPROVAL_EXIT, `${JSON.stringify(env)} ${argv.join(' ')}: ${refused.err}`);
      }
    assert.equal(await portIsFree(port), true, 'nothing listened');
    assert.equal(fake.tokenRequests.length + fake.requests.length, 0, 'nothing reached Linear');
  });
});

test('D7: the CLI prints exactly the shared interfaces’ JSON, reading the app and its port from the profile', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withAppOwner(async (harness, fake, port) => {
    const started = await agentEvents(harness, ['linear', 'connect', '--workspace', 'events']);
    assert.equal(started.code, 0, `${started.err} ${started.out}`);
    const start = started.json<LinearConnectStartV1>();
    assert.deepEqual(Object.keys(start).sort(), ['expiresAt', 'flowId', 'url']);
    const url = new URL(start.url);
    assert.equal(url.searchParams.get('client_id'), CLIENT_ID, 'the profile’s app');
    assert.equal(url.searchParams.get('redirect_uri'), `http://localhost:${port}/linear/callback`, 'and its port');
    const waiting = agentEvents(harness, ['linear', 'connect', '--wait', start.flowId]);
    const code = fake.grant({ challenge: url.searchParams.get('code_challenge') ?? '', workspace: APP_WORKSPACE });
    // The wait is listening before the browser comes back; either order completes it.
    assert.equal(await callback(port, { code, state: url.searchParams.get('state') ?? '' }), 200);
    const waited = await waiting;
    assert.equal(waited.code, 0, waited.err);
    const check = waited.json<LinearAppCheckV1>();
    assert.deepEqual(Object.keys(check).sort(), [
      'connectedIn',
      'flowId',
      'organization',
      'people',
      'suggestedMeId',
      'teams',
    ]);
    assert.equal(check.suggestedMeId, ANA.id);
    const added = await agentEvents(harness, [
      'linear',
      'add',
      '--workspace',
      'events',
      '--name',
      'example-north',
      '--teams',
      TEAM,
      '--flow',
      start.flowId,
      '--me',
      ANA.id,
    ]);
    assert.equal(added.code, 0, `${added.err} ${added.out}`);
    const connection = added.json<LinearConnectionV1>();
    assert.equal(connection.auth, 'app');
    assert.equal(connection.authState, 'ready');
    assert.deepEqual(connection.me, { id: ANA.id, name: ANA.name });
    // Approve again, by the CLI's own forms.
    const again = await agentEvents(harness, ['linear', 'connect', '--workspace', 'events', '--again', connection.id]);
    assert.equal(again.code, 0, again.err);
    const second = again.json<LinearConnectStartV1>();
    const secondUrl = new URL(second.url);
    const secondCode = fake.grant({
      challenge: secondUrl.searchParams.get('code_challenge') ?? '',
      workspace: APP_WORKSPACE,
    });
    const secondWait = agentEvents(harness, ['linear', 'connect', '--wait', second.flowId]);
    await callback(port, { code: secondCode, state: secondUrl.searchParams.get('state') ?? '' });
    assert.equal((await secondWait).code, 0);
    const approved = await agentEvents(harness, ['linear', 'approve', connection.id, '--flow', second.flowId]);
    assert.equal(approved.code, 0, approved.err);
    assert.equal(approved.json<LinearConnectionV1>().id, connection.id);
    // Cancel prints its own shape, for any approval, ended or not.
    const cancelled = await agentEvents(harness, ['linear', 'connect', '--cancel', second.flowId]);
    assert.deepEqual(cancelled.json(), { flowId: second.flowId, cancelled: true });
    // No token is in anything printed.
    for (const printed of [started, waited, added, again, approved, cancelled])
      assert.doesNotMatch(`${printed.out}${printed.err}`, /fake-access|fake-refresh|fake-code/u);
    // Nor a key read: no flag takes the app or its port, and --flow refuses --check.
    const both = await agentEvents(harness, [
      'linear',
      'add',
      '--workspace',
      'events',
      '--check',
      '--flow',
      FLOW,
      '--me',
      ANA.id,
    ]);
    assert.notEqual(both.code, 0);
  });
});

test('D7: at a terminal linear connect opens Linear, waits, and asks the teams, you and the name', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withAppOwner(async (harness, fake, port) => {
    let opened = '';
    const browser = (url: string) => {
      opened = url;
      // The person approves in the browser, and Linear sends it back.
      const parsed = new URL(url);
      const code = fake.grant({ challenge: parsed.searchParams.get('code_challenge') ?? '', workspace: APP_WORKSPACE });
      setTimeout(() => void callback(port, { code, state: parsed.searchParams.get('state') ?? '' }), 50);
      return true;
    };
    const ran = await agentEvents(harness, ['linear', 'connect', '--workspace', 'events'], {
      tty: true,
      openBrowser: browser,
      answers: [
        { prompt: /Teams workflows may use/u, line: '1' },
        { prompt: /You in Linear, by number \[1\]: $/u, line: '' },
        { prompt: /Name \[example-north\]: $/u, line: 'north' },
      ],
    });
    assert.equal(ran.code, 0, ran.err);
    assert.match(opened, /^https:\/\/linear\.app\/oauth\/authorize\?/u);
    assert.match(ran.err, /Approve Agent Comms in Linear/u);
    const connection = ran.json<LinearConnectionV1>();
    assert.equal(connection.name, 'north');
    assert.equal(connection.auth, 'app');
    assert.deepEqual(connection.me, { id: ANA.id, name: ANA.name }, 'the suggested you');
    assert.deepEqual(
      connection.teams.map(({ id }) => id),
      [TEAM],
    );
    assert.equal(await portIsFree(port), true);
  });
});

// ── The app's client secret (design 2026-11-26-linear-app-connect D2, D3, D5, as amended) ─────────────────────────

/** Every file under `root`, but under `skip`, whose bytes hold `needle`. */
async function filesHolding(root: string, needle: string, skip: readonly string[] = []): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if (skip.some((folder) => path.startsWith(`${folder}/`))) continue;
    if ((await readFile(path)).includes(needle)) found.push(path);
  }
  return found;
}

test('with the app’s secret in the profile, the CLI hands it to the owner, the exchange sends it, and nothing says it', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withAppOwner(
    async (harness, fake, port) => {
      const started = await agentEvents(harness, ['linear', 'connect', '--workspace', 'events']);
      assert.equal(started.code, 0, `${started.err} ${started.out}`);
      const start = started.json<LinearConnectStartV1>();
      const url = new URL(start.url);
      assert.equal(url.searchParams.get('client_secret'), null, 'never in the browser’s address');
      const waiting = agentEvents(harness, ['linear', 'connect', '--wait', start.flowId]);
      const code = fake.grant({ challenge: url.searchParams.get('code_challenge') ?? '', workspace: APP_WORKSPACE });
      assert.equal(await callback(port, { code, state: url.searchParams.get('state') ?? '' }), 200);
      const waited = await waiting;
      assert.equal(waited.code, 0, waited.err);
      // Linear took the exchange: the secret beside PKCE's verifier.
      assert.equal(fake.tokenRequests.length, 1);
      assert.equal(fake.tokenRequests[0]?.client_secret, SECRET);
      assert.equal(typeof fake.tokenRequests[0]?.code_verifier, 'string');
      const added = await agentEvents(harness, [
        'linear',
        'add',
        '--workspace',
        'events',
        '--name',
        'example-north',
        '--teams',
        TEAM,
        '--flow',
        start.flowId,
        '--me',
        ANA.id,
      ]);
      assert.equal(added.code, 0, `${added.err} ${added.out}`);
      const connection = added.json<LinearConnectionV1>();
      // Approving again sends it again.
      const again = await agentEvents(harness, [
        'linear',
        'connect',
        '--workspace',
        'events',
        '--again',
        connection.id,
      ]);
      assert.equal(again.code, 0, again.err);
      const second = new URL(again.json<LinearConnectStartV1>().url);
      const secondWait = agentEvents(harness, [
        'linear',
        'connect',
        '--wait',
        again.json<LinearConnectStartV1>().flowId,
      ]);
      await callback(port, {
        code: fake.grant({ challenge: second.searchParams.get('code_challenge') ?? '', workspace: APP_WORKSPACE }),
        state: second.searchParams.get('state') ?? '',
      });
      assert.equal((await secondWait).code, 0);
      const approved = await agentEvents(harness, [
        'linear',
        'approve',
        connection.id,
        '--flow',
        again.json<LinearConnectStartV1>().flowId,
      ]);
      assert.equal(approved.code, 0, approved.err);
      assert.equal(fake.tokenRequests[1]?.client_secret, SECRET);
      // Nothing printed holds it, and no file but two stores: the person's, where `org add` put it, and the event
      // service's, where the connection's slot keeps it with the tokens. Not the database, a log or the configuration.
      for (const printed of [started, waited, added, again, approved])
        assert.ok(!`${printed.out}${printed.err}`.includes(SECRET), printed.out);
      const personStore = coreOf(harness).paths.secretsDir;
      const eventStore = join(harness.stateDir, 'events', 'secrets');
      assert.deepEqual(await filesHolding(harness.stateDir, SECRET, [eventStore]), []);
      assert.deepEqual(await filesHolding(harness.configDir, SECRET, [personStore]), []);
      assert.equal((await filesHolding(eventStore, SECRET)).length, 1, 'the one current slot, the spent one gone');
    },
    { linear: SECRET, profile: SECRET },
  );
});

test('an app Linear needs the secret of, with none in the profile, is refused at the exchange as Linear says', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withAppOwner(
    async (harness, fake, port) => {
      const started = await agentEvents(harness, ['linear', 'connect', '--workspace', 'events']);
      assert.equal(started.code, 0, started.err);
      const url = new URL(started.json<LinearConnectStartV1>().url);
      const waiting = agentEvents(harness, [
        'linear',
        'connect',
        '--wait',
        started.json<LinearConnectStartV1>().flowId,
      ]);
      const code = fake.grant({ challenge: url.searchParams.get('code_challenge') ?? '', workspace: APP_WORKSPACE });
      await callback(port, { code, state: url.searchParams.get('state') ?? '' });
      const waited = await waiting;
      assert.notEqual(waited.code, 0);
      assert.match(waited.err + waited.out, /invalid_client/u);
      assert.equal(fake.tokenRequests[0]?.client_secret, undefined, 'none in the profile, none sent');
    },
    { linear: SECRET },
  );
});

test('the owner takes the app’s secret only in its shape, from the person, and never says it back', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withAppOwner(async (harness, _fake, port) => {
    const start = { tenant: 'events', clientId: CLIENT_ID, redirectPort: port };
    for (const clientSecret of ['short', 'has a space 0123456789', 'lin_api_0123456789abcdef', 12345678901234])
      await assert.rejects(person(harness).request('linear-connect-start', { ...start, clientSecret }), (error) => {
        assert.ok(error instanceof CommsError, String(error));
        assert.equal(error.code, 'USAGE');
        assert.ok(!JSON.stringify({ ...error, message: error.message }).includes(String(clientSecret)));
        return true;
      });
    await assert.rejects(
      person(harness, 'events-lane-story-e2e').request('linear-connect-start', { ...start, clientSecret: SECRET }),
      (error) => {
        assert.ok(error instanceof CommsError);
        assert.equal(error.code, 'APPROVAL_REQUIRED');
        assert.ok(!JSON.stringify({ ...error, message: error.message }).includes(SECRET));
        return true;
      },
    );
    assert.equal(await portIsFree(port), true, 'nothing listens');
    assert.deepEqual(await filesHolding(harness.stateDir, SECRET), []);
  });
});
