import assert from 'node:assert/strict';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { CommsError, type Config, emptyConfig, type SecretStore } from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import { LinearClient } from '../src/runtime/linear-client.ts';
import {
  LINEAR_RENEW_WITHIN_MS,
  LinearConnections,
  linearConnectionSummary,
  linearKey,
  linearKeySlot,
} from '../src/runtime/linear-connections.ts';
import {
  exchangeLinearCode,
  type LinearApprovedFlow,
  type LinearTokenBundle,
  pinnedLinearTokenTransport,
} from '../src/runtime/linear-oauth.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import { type EventSecretStore, openEventSecretStore, selectEventSecretStore } from '../src/store/event-secrets.ts';
import { EventRecordCipher } from '../src/store/records.ts';
import { type FakeLinear, type FakeLinearWorkspace, startFakeLinear } from './support/fake-linear.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { MemorySecretStore } from './support/stand-ins.ts';
import { testWriterQuiescer } from './support/writer-quiescer.ts';

assertLoopbackSeal();

/*
 * An app connection (design 2026-11-26-linear-app-connect D3, D5): made from an approval, read and renewed by `linearKey`,
 * approved again when Linear refuses a renewal. Linear is the loopback fake, its token endpoint included, reached through
 * the pinned token transport's own seams; every token is the fake's, the client id is the plan's made-up one, and the
 * people are made up.
 */

const CLIENT_ID = '0123456789abcdef0123456789abcdef';
/** The Linear app's client secret, made up: Linear asks for it at the exchange and every refresh (2026-11-26). */
const SECRET = 'fake-secret-0123456789abcdef';
const TEAM_A = { id: '11111111-1111-4111-8111-111111111111', key: 'NOR', name: 'North' };
const TEAM_B = { id: '22222222-2222-4222-8222-222222222222', key: 'FLD', name: 'Field' };
const ANA = { id: '33333333-3333-4333-8333-333333333333', name: 'Ana Example', email: 'ana@northwind.example' };
const BO = { id: '44444444-4444-4444-8444-444444444444', name: 'Bo Example', email: 'bo@northwind.example' };
const NORTH: FakeLinearWorkspace = {
  key: 'fake-north-key',
  organization: { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'example-north', urlKey: 'example-north' },
  teams: [TEAM_A, TEAM_B],
  people: [ANA, BO],
};
const LABS: FakeLinearWorkspace = {
  key: 'fake-labs-key',
  organization: { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'example-labs', urlKey: 'example-labs' },
  teams: [{ id: '55555555-5555-4555-8555-555555555555', key: 'LAB', name: 'Labs' }],
  people: [BO],
};

function configOf(): { load(): Promise<Config> } {
  const config = {
    ...emptyConfig(2),
    tenants: { acme: { label: 'Acme', createdAt: 'x' }, northwind: { label: 'Northwind', createdAt: 'x' } },
  } as unknown as Config;
  return { load: async () => config };
}

interface Rig {
  readonly store: EventDatabase;
  readonly secrets: EventSecretStore;
  readonly cipher: EventRecordCipher;
  readonly fake: FakeLinear;
  readonly connections: LinearConnections;
  readonly clock: { now: number };
  /** An approval of `workspace`, as a finished flow hands it over: tokens the fake gave, through its token endpoint. */
  approval(workspace?: FakeLinearWorkspace, tenant?: string): Promise<LinearApprovedFlow>;
  readonly key: (connection: string, tenant?: string) => ReturnType<typeof linearKey>;
  readonly refreshes: () => number;
  /** The event service's folder: its database, and every file it writes. */
  readonly stateDir: string;
  readonly close: () => Promise<void>;
}

let flows = 0;

/** `clientSecret`: the fake asks for the app's secret as Linear does, and each approval is given and sends it. */
async function rig(options: { readonly clientSecret?: string } = {}): Promise<Rig> {
  const stateDir = await shortTempDir('events-linear-app-');
  const store = await openEventDatabase({ stateDir });
  await selectEventSecretStore(store.database, 'file');
  const secrets = await openEventSecretStore({
    database: store.database,
    paths: store.paths,
    configDir: '/example/config',
    stores: { file: new MemorySecretStore('file') as SecretStore as never },
  });
  const quiescer = testWriterQuiescer();
  const cipher = new EventRecordCipher(store.database, secrets, quiescer);
  const fake = await startFakeLinear({ workspaces: [NORTH, LABS], clientSecret: options.clientSecret });
  const clock = { now: 1_780_000_000_000 };
  const now = () => clock.now;
  const tokens = pinnedLinearTokenTransport(fake.clientOptions());
  const connections = new LinearConnections({
    database: store.database,
    secrets,
    cipher,
    client: new LinearClient(fake.clientOptions()),
    quiescer,
    config: configOf(),
    now,
    tokens,
  });
  return {
    store,
    secrets,
    cipher,
    fake,
    connections,
    clock,
    async approval(workspace = NORTH, tenant = 'acme') {
      const outcome = await exchangeLinearCode(
        tokens,
        {
          code: fake.grant({ workspace }),
          redirectUri: 'http://localhost:53794/linear/callback',
          clientId: CLIENT_ID,
          verifier: 'fake-verifier',
          ...(options.clientSecret === undefined ? {} : { clientSecret: options.clientSecret }),
        },
        now,
      );
      assert.equal(outcome.kind, 'tokens');
      flows += 1;
      const flowId = `lfl_ABCDEFGH234567${String.fromCharCode(65 + (flows % 26))}A`;
      const { bundle } = outcome as { bundle: LinearTokenBundle };
      return {
        flowId,
        tenant,
        clientId: CLIENT_ID,
        again: null,
        // As a finished flow hands it over: with the app's secret, when the approval was started with one.
        bundle: options.clientSecret === undefined ? bundle : { ...bundle, clientSecret: options.clientSecret },
        check: {
          flowId,
          organization: workspace.organization,
          teams: workspace.teams,
          connectedIn: null,
          people: (workspace.people ?? []).map(({ id, name, email }) => ({ id, name, email })),
          suggestedMeId: null,
        },
      };
    },
    key: (connection, tenant = 'acme') =>
      linearKey({ database: store.database, secrets, cipher, renewal: connections.renewal }, { tenant, connection }),
    refreshes: () => fake.tokenRequests.filter((form) => form.grant_type === 'refresh_token').length,
    stateDir,
    close: async () => {
      await fake.close();
      store.close();
      await rm(stateDir, { recursive: true, force: true });
    },
  };
}

const onRig = (work: (setup: Rig) => Promise<void>, options?: Parameters<typeof rig>[0]) => async () => {
  const setup = await rig(options);
  try {
    await work(setup);
  } finally {
    await setup.close();
  }
};

const reasonOf = (error: unknown): unknown =>
  error instanceof CommsError ? (error.details as { reason?: unknown } | undefined)?.reason : undefined;

const reasonIs = (reason: string) => (error: unknown) => {
  assert.equal(reasonOf(error), reason, String(error));
  return true;
};

const addApp = async (setup: Rig, flow?: LinearApprovedFlow) =>
  setup.connections.addApproved({
    tenant: 'acme',
    name: 'example-north',
    teamIds: [TEAM_A.id],
    meId: ANA.id,
    flow: flow ?? (await setup.approval()),
    person: true,
  });

const slotRows = (setup: Rig, id: string) =>
  setup.store.database
    .prepare(
      'SELECT purpose, generation, lifecycle FROM event_secret_generations WHERE owner_id = ? ORDER BY purpose, generation',
    )
    .all(id)
    .map((row) => ({ ...row }));

const stateOf = (setup: Rig, id: string) =>
  (
    setup.store.database.prepare('SELECT auth_state FROM linear_connections WHERE id = ?').get(id) as {
      auth_state: string;
    }
  ).auth_state;

test(
  'D3: an approval adds an app connection: its tokens in a linear-app slot, its client id, and who you are',
  { skip: WINDOWS_SKIP },
  onRig(async (setup) => {
    const flow = await setup.approval();
    const added = await addApp(setup, flow);
    assert.equal(added.auth, 'app');
    assert.equal(added.authState, 'ready');
    assert.deepEqual(added.me, { id: ANA.id, name: ANA.name });
    assert.equal(added.viewer, undefined, 'whose key is no one’s: the app acts, for you');
    assert.deepEqual(added.organization, NORTH.organization);
    assert.deepEqual(added.teams, [TEAM_A]);
    const row = setup.store.database
      .prepare('SELECT auth, app_client_id, me_id, me_name, auth_state FROM linear_connections WHERE id = ?')
      .get(added.id) as Record<string, unknown>;
    assert.deepEqual(
      { ...row },
      {
        auth: 'app',
        app_client_id: CLIENT_ID,
        me_id: ANA.id,
        me_name: ANA.name,
        auth_state: 'ready',
      },
    );
    assert.deepEqual(slotRows(setup, added.id), [{ purpose: 'linear-app', generation: 1, lifecycle: 'current' }]);
    // Its header is the access token, as Linear takes it.
    const key = await setup.key(added.id);
    assert.equal(key?.material, `Bearer ${flow.bundle.access}`);
    assert.equal(key?.generation, 1);
    // The person's list says how it was made and who you are; anyone else's, nothing of it.
    const person = linearConnectionSummary(added, { teams: true });
    assert.equal(person.auth, 'app');
    assert.equal(person.authState, 'ready');
    assert.deepEqual(person.me, { id: ANA.id, name: ANA.name });
    const anyone = linearConnectionSummary(added, { teams: false });
    for (const field of ['auth', 'authState', 'me', 'teams'] as const) assert.equal(anyone[field], undefined, field);
    assert.doesNotMatch(JSON.stringify({ added, person }), /fake-access|fake-refresh/u);
  }),
);

test(
  'D3: an approval adds only one of its people as you, only teams it sees, only in its own workspace, and once',
  { skip: WINDOWS_SKIP },
  onRig(async (setup) => {
    const flow = await setup.approval();
    const base = { tenant: 'acme', name: 'example-north', teamIds: [TEAM_A.id], meId: ANA.id, flow, person: true };
    await assert.rejects(
      setup.connections.addApproved({ ...base, meId: '99999999-9999-4999-8999-999999999999' }),
      reasonIs('LINEAR_ME_UNSEEN'),
    );
    await assert.rejects(
      setup.connections.addApproved({ ...base, teamIds: ['55555555-5555-4555-8555-555555555555'] }),
      reasonIs('LINEAR_TEAM_UNSEEN'),
    );
    await assert.rejects(setup.connections.addApproved({ ...base, tenant: 'northwind' }), /another workspace/u);
    assert.deepEqual(setup.connections.list(), [], 'nothing was stored');
    await setup.connections.addApproved(base);
    await assert.rejects(
      setup.connections.addApproved({ ...base, name: 'again' }),
      reasonIs('LINEAR_WORKSPACE_CONNECTED'),
    );
  }),
);

test(
  'D5: an app connection’s reads carry Bearer, as the key path carries the key',
  { skip: WINDOWS_SKIP },
  onRig(async (setup) => {
    const flow = await setup.approval();
    const added = await addApp(setup, flow);
    // Adding a team reads the connection's own header, to check it sees the team.
    const changed = await setup.connections.setTeams(added.id, [TEAM_A.id, TEAM_B.id]);
    assert.deepEqual(changed.teams, [TEAM_A, TEAM_B]);
    assert.equal(setup.fake.requests.at(-1)?.authorization, `Bearer ${flow.bundle.access}`);
    assert.equal(changed.auth, 'app');
    assert.deepEqual(changed.me, { id: ANA.id, name: ANA.name }, 'teams change nothing else');
  }),
);

test(
  'D5: within ten minutes of its access ending it is renewed first, once, however many read it at once',
  { skip: WINDOWS_SKIP },
  onRig(async (setup) => {
    const flow = await setup.approval();
    const added = await addApp(setup, flow);
    // Eleven minutes before it ends: nothing to renew.
    setup.clock.now = flow.bundle.expiresAt - LINEAR_RENEW_WITHIN_MS - 60_000;
    assert.equal((await setup.key(added.id))?.material, `Bearer ${flow.bundle.access}`);
    assert.equal(setup.refreshes(), 0);
    // Five minutes before: five readers at once make one token request, and all read the new tokens.
    setup.clock.now = flow.bundle.expiresAt - 5 * 60_000;
    const read = await Promise.all(Array.from({ length: 5 }, () => setup.key(added.id)));
    assert.equal(setup.refreshes(), 1, 'one renewal');
    const [first] = read;
    assert.ok(first !== null && first !== undefined);
    assert.notEqual(first.material, `Bearer ${flow.bundle.access}`);
    assert.match(first.material, /^Bearer fake-access-\d+$/u);
    for (const each of read) assert.deepEqual(each, first);
    assert.equal(first.generation, 2);
    assert.deepEqual(linearKeySlot(setup.store.database, added.id), {
      generation: 2,
      secretDigest: first.secretDigest,
    });
    // The renewal sent the refresh token and the client id, and no secret.
    const [form] = setup.fake.tokenRequests.filter((each) => each.grant_type === 'refresh_token');
    assert.deepEqual(Object.keys(form ?? {}).sort(), ['client_id', 'grant_type', 'refresh_token']);
    assert.equal(form?.refresh_token, flow.bundle.refresh);
    assert.equal(form?.client_id, CLIENT_ID);
    // The spent pair went: retired, and reconciled out of the slot and the store.
    assert.deepEqual(slotRows(setup, added.id), [{ purpose: 'linear-app', generation: 2, lifecycle: 'current' }]);
    // Read again, it is fresh: no second renewal.
    assert.deepEqual(await setup.key(added.id), first);
    assert.equal(setup.refreshes(), 1);
    assert.equal(stateOf(setup, added.id), 'ready');
  }),
);

test(
  'D5: Linear refusing the renewal marks it as needing approval, and every read after fails so, asking Linear nothing',
  { skip: WINDOWS_SKIP },
  onRig(async (setup) => {
    const flow = await setup.approval();
    const added = await addApp(setup, flow);
    // The app was removed in Linear, or 30 days passed: its refresh token is refused (invalid_grant).
    setup.fake.revokeTokens();
    setup.clock.now = flow.bundle.expiresAt - 60_000;
    await assert.rejects(setup.key(added.id), reasonIs('LINEAR_NEEDS_APPROVAL'));
    assert.equal(stateOf(setup, added.id), 'needs-approval');
    assert.equal(setup.connections.get(added.id)?.authState, 'needs-approval');
    assert.equal(
      linearConnectionSummary(setup.connections.get(added.id) as never, { teams: true }).authState,
      'needs-approval',
    );
    const asked = setup.fake.tokenRequests.length;
    await assert.rejects(setup.key(added.id), reasonIs('LINEAR_NEEDS_APPROVAL'));
    await assert.rejects(
      setup.connections.setTeams(added.id, [TEAM_A.id, TEAM_B.id]),
      reasonIs('LINEAR_NEEDS_APPROVAL'),
    );
    assert.equal(setup.fake.tokenRequests.length, asked, 'nothing more is asked of Linear');
    // Its teams, name and you are as they were.
    const kept = setup.connections.get(added.id);
    assert.deepEqual(kept?.teams, [TEAM_A]);
    assert.equal(kept?.name, 'example-north');
    assert.deepEqual(kept?.me, { id: ANA.id, name: ANA.name });
  }),
);

test(
  'D5: no answer from Linear keeps the state, gives the access while it lasts, and says try again after',
  { skip: WINDOWS_SKIP },
  onRig(async (setup) => {
    const flow = await setup.approval();
    const added = await addApp(setup, flow);
    setup.clock.now = flow.bundle.expiresAt - 60_000;
    setup.fake.script('oauth/token', { drop: true });
    assert.equal((await setup.key(added.id))?.material, `Bearer ${flow.bundle.access}`);
    assert.equal(stateOf(setup, added.id), 'ready');
    setup.clock.now = flow.bundle.expiresAt + 1;
    setup.fake.script('oauth/token', { status: 503, body: {} });
    await assert.rejects(setup.key(added.id), reasonIs('LINEAR_UNAVAILABLE'));
    assert.equal(stateOf(setup, added.id), 'ready');
    // Linear answers again: renewed.
    assert.match((await setup.key(added.id))?.material ?? '', /^Bearer fake-access-\d+$/u);
  }),
);

test(
  'D3: approving again restores ready, keeps the teams, name and you, and refuses another Linear workspace',
  { skip: WINDOWS_SKIP },
  onRig(async (setup) => {
    const flow = await setup.approval();
    const added = await addApp(setup, flow);
    setup.fake.revokeTokens();
    setup.clock.now = flow.bundle.expiresAt - 60_000;
    await assert.rejects(setup.key(added.id), reasonIs('LINEAR_NEEDS_APPROVAL'));
    // Another Linear workspace's approval is refused, and changes nothing.
    await assert.rejects(
      setup.connections.approve(added.id, await setup.approval(LABS)),
      reasonIs('LINEAR_OTHER_WORKSPACE'),
    );
    assert.equal(stateOf(setup, added.id), 'needs-approval');
    // Its own workspace's: ready again, with the new tokens.
    const again = await setup.approval();
    const approved = await setup.connections.approve(added.id, again);
    assert.equal(approved.authState, 'ready');
    assert.deepEqual(approved.teams, [TEAM_A]);
    assert.equal(approved.name, 'example-north');
    assert.deepEqual(approved.me, { id: ANA.id, name: ANA.name });
    assert.equal(approved.id, added.id);
    assert.equal((await setup.key(added.id))?.material, `Bearer ${again.bundle.access}`);
    // Approving needs the app's own kind of connection, and its own workspace's word.
    await assert.rejects(
      setup.connections.approve(added.id, await setup.approval(NORTH, 'northwind')),
      /another workspace/u,
    );
  }),
);

test(
  'the key path is unchanged: a key connection reads its key as it is, never renews, and is approved nowhere',
  { skip: WINDOWS_SKIP },
  onRig(async (setup) => {
    const keyed = await setup.connections.add({
      tenant: 'acme',
      name: 'example-labs',
      key: LABS.key,
      teamIds: [LABS.teams[0]?.id as string],
      person: true,
    });
    assert.equal(keyed.auth, 'key');
    assert.equal(keyed.authState, 'ready');
    assert.equal(keyed.me, undefined);
    assert.deepEqual(slotRows(setup, keyed.id), [{ purpose: 'linear-key', generation: 1, lifecycle: 'current' }]);
    setup.clock.now += 365 * 86_400_000;
    assert.equal((await setup.key(keyed.id))?.material, LABS.key);
    assert.equal(setup.fake.tokenRequests.length, 0, 'a key is never renewed');
    await assert.rejects(
      setup.connections.approve(keyed.id, await setup.approval(LABS)),
      reasonIs('LINEAR_KEY_CONNECTION'),
    );
    // And an app connection takes no key.
    const app = await addApp(setup);
    await assert.rejects(setup.connections.replaceKey(app.id, NORTH.key), reasonIs('LINEAR_APP_CONNECTION'));
  }),
);

test(
  'disconnecting an app connection retires its tokens with it',
  { skip: WINDOWS_SKIP },
  onRig(async (setup) => {
    const added = await addApp(setup);
    await setup.connections.remove(added.id);
    assert.equal(setup.connections.get(added.id), null);
    assert.deepEqual(
      slotRows(setup, added.id).map(({ lifecycle }) => lifecycle),
      [],
      'retired and reconciled away',
    );
  }),
);

test(
  'D6: the person’s list never asks Linear whose an app connection is: its viewer is the app, and you are kept as me',
  { skip: WINDOWS_SKIP },
  onRig(async (setup) => {
    const added = await addApp(setup);
    const asked = setup.fake.requests.length;
    await setup.connections.fillMissingViewers();
    assert.equal(setup.fake.requests.length, asked, 'nothing was asked');
    assert.equal(setup.connections.get(added.id)?.viewer, undefined);
    assert.deepEqual(linearConnectionSummary(added, { teams: true }).me, { id: ANA.id, name: ANA.name });
  }),
);

// ── The app's client secret (design 2026-11-26-linear-app-connect D3, D5, as amended) ───────────────────────────────

/** Every file under `root` whose bytes hold `needle`. */
async function filesHolding(root: string, needle: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    if ((await readFile(path)).includes(needle)) found.push(path);
  }
  return found;
}

test(
  'D5 with the app’s secret: it is sealed with the tokens, and every renewal sends it and keeps it with the new ones',
  { skip: WINDOWS_SKIP },
  onRig(
    async (setup) => {
      const flow = await setup.approval();
      assert.equal(flow.bundle.clientSecret, SECRET);
      assert.equal(setup.fake.tokenRequests[0]?.client_secret, SECRET, 'the exchange sent it, as Linear asks');
      const added = await addApp(setup, flow);
      assert.ok(!JSON.stringify(added).includes(SECRET));
      // A renewal five minutes before the access ends: Linear takes it only with the secret.
      setup.clock.now = flow.bundle.expiresAt - 5 * 60_000;
      const first = await setup.key(added.id);
      assert.match(first?.material ?? '', /^Bearer fake-access-\d+$/u);
      assert.notEqual(first?.material, `Bearer ${flow.bundle.access}`);
      const renewals = () => setup.fake.tokenRequests.filter((each) => each.grant_type === 'refresh_token');
      assert.deepEqual(Object.keys(renewals()[0] ?? {}).sort(), [
        'client_id',
        'client_secret',
        'grant_type',
        'refresh_token',
      ]);
      assert.equal(renewals()[0]?.client_secret, SECRET);
      // The next one, a day on, finds it kept with the new tokens.
      setup.clock.now += 86_399_000 - 5 * 60_000;
      const second = await setup.key(added.id);
      assert.equal(setup.refreshes(), 2);
      assert.notEqual(second?.material, first?.material);
      assert.equal(renewals()[1]?.client_secret, SECRET);
      assert.equal(stateOf(setup, added.id), 'ready');
      assert.ok(!JSON.stringify([first, second]).includes(SECRET));
      // Approving again keeps it too.
      const approved = await setup.connections.approve(added.id, await setup.approval());
      assert.ok(!JSON.stringify(approved).includes(SECRET));
      setup.clock.now += 86_399_000;
      await setup.key(added.id);
      assert.equal(renewals().at(-1)?.client_secret, SECRET);
      // Sealed: no file the event service wrote holds it as it was written.
      assert.deepEqual(await filesHolding(setup.stateDir, SECRET), []);
    },
    { clientSecret: SECRET },
  ),
);

test(
  'D5: a connection kept before its secret renews with none, and Linear’s invalid_client asks for it to be approved again',
  { skip: WINDOWS_SKIP },
  onRig(
    async (setup) => {
      const flow = await setup.approval();
      // As a connection made when PKCE alone was taken, its tokens kept without the secret.
      const { clientSecret: _secret, ...before } = flow.bundle;
      const added = await addApp(setup, { ...flow, bundle: before });
      setup.clock.now = flow.bundle.expiresAt - 60_000;
      await assert.rejects(setup.key(added.id), reasonIs('LINEAR_NEEDS_APPROVAL'));
      const [form] = setup.fake.tokenRequests.filter((each) => each.grant_type === 'refresh_token');
      assert.equal(form?.client_secret, undefined, 'none to send');
      assert.equal(stateOf(setup, added.id), 'needs-approval');
      // Approved again with the secret: ready, and its renewals send it.
      await setup.connections.approve(added.id, await setup.approval());
      assert.equal(stateOf(setup, added.id), 'ready');
      setup.clock.now += 86_399_000;
      assert.match((await setup.key(added.id))?.material ?? '', /^Bearer fake-access-\d+$/u);
      assert.equal(setup.fake.tokenRequests.at(-1)?.client_secret, SECRET);
    },
    { clientSecret: SECRET },
  ),
);
