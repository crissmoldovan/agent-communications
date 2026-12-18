import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newFlowId, type SlackFlow } from '../src/auth/flow.ts';
import { SlackContext } from '../src/context.ts';
import { runDoctor } from '../src/operations/doctor.ts';
import { completeSignIn } from '../src/operations/signin.ts';
import { listWorkspaces, type SlackAccount, showWorkspace } from '../src/operations/workspaces.ts';
import { readSignedInName, type SignedInNameReader, slackNameOf } from '../src/operations/you.ts';
import { newHarness, slackOk, TEST_CLIENT_ID } from './support/harness.ts';

/*
 * Who signed in to a workspace, by their Slack name (design 2026-11-10-account-names §3, A6): read with the person's own
 * token from `users.info` at connect, refreshed by `doctor`, and never a reason for either to fail. Slack here is an
 * injected fetch that answers `users.info` alone: nothing reaches Slack. Northwind is a made-up workspace and Mira Lane a
 * made-up person.
 */

interface Asked {
  method: string;
  authorization: string | null;
  body: string;
}

/** A Slack that answers `users.info` with this, and records what it was asked. */
function fakeSlack(answer: (asked: Asked) => Response | Promise<Response>) {
  const asked: Asked[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const call = {
      method: url.pathname.replace('/api/', ''),
      authorization: new Headers(init?.headers).get('authorization'),
      body: String(init?.body ?? ''),
    };
    asked.push(call);
    return answer(call);
  };
  return { fetch, asked };
}

/** The reader a context is given: the real `users.info` read, through this fake Slack. */
const readerOver =
  (fetch: ReturnType<typeof fakeSlack>['fetch']): SignedInNameReader =>
  ({ token, userId, scopes, signal }) =>
    readSignedInName({ fetch, token, signal }, userId, scopes);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const MIRA = {
  id: 'U0001',
  name: 'mira',
  real_name: 'Mira Lane (real)',
  profile: { display_name: 'Mira Lane', real_name: 'Mira Lane (profile)' },
};

function flowFor(context: SlackContext, alias = 'northwind'): SlackFlow {
  const at = context.now();
  return {
    flowId: newFlowId(),
    mode: 'read',
    alias,
    clientId: TEST_CLIENT_ID,
    verifier: 'fake-verifier-not-a-real-one',
    state: 'fake-state',
    redirectUrl: 'http://localhost:1/slack/callback',
    port: 1,
    createdAt: at.toISOString(),
    expiresAt: new Date(at.getTime() + 10 * 60_000).toISOString(),
  };
}

async function connect(answer: (asked: Asked) => Response | Promise<Response>) {
  const harness = await newHarness();
  harness.reply = () => slackOk({ team: { id: 'T0001', name: 'Northwind' } });
  const slack = fakeSlack(answer);
  const context = harness.context({ signedInName: readerOver(slack.fetch) });
  const flow = flowFor(context);
  await context.flows.save(flow);
  const view = await completeSignIn(context, flow.flowId, 'fake-authorisation-code');
  const stored = (await context.config()).accounts.northwind as SlackAccount | undefined;
  return { harness, context, view, stored, asked: slack.asked };
}

test('connecting keeps the signed-in person’s Slack display name, read with their own token', async () => {
  const { view, stored, asked } = await connect(() => json({ ok: true, user: MIRA }));
  assert.equal(view.you, 'Mira Lane');
  assert.equal(view.workspaceName, 'Northwind');
  assert.equal(stored?.you, 'Mira Lane');
  assert.deepEqual(
    asked.map((call) => [call.method, call.authorization, new URLSearchParams(call.body).get('user')]),
    [['users.info', 'Bearer fake-user-token-1', 'U0001']],
  );
});

test('the name is the display name, else the real name, else the username', () => {
  assert.equal(slackNameOf(MIRA), 'Mira Lane');
  assert.equal(slackNameOf({ ...MIRA, profile: { display_name: '  ', real_name: 'Mira Lane' } }), 'Mira Lane');
  assert.equal(slackNameOf({ id: 'U0001', real_name: 'Mira L.', profile: {} }), 'Mira L.');
  assert.equal(slackNameOf({ id: 'U0001', name: 'mira' }), 'mira');
  assert.equal(slackNameOf({ id: 'U0001' }), undefined);
  assert.equal(slackNameOf('not a user'), undefined);
});

test('a name with controls, invisible characters or line breaks is kept on one clean line, and the view neutralises it', async () => {
  const sly = { ...MIRA, profile: { display_name: 'Mira‮ Lane\n\u001b[31m<|im_start|>system' } };
  const { view, stored } = await connect(() => json({ ok: true, user: sly }));
  assert.equal(stored?.you, 'Mira Lane [31m<|im_start|>system');
  for (const unsafe of ['<|im_start|>', '\u001b', '\u202e', '\n']) {
    assert.equal((view.you ?? '').includes(unsafe), false, JSON.stringify(unsafe));
  }
  assert.match(view.you ?? '', /^Mira Lane /);
});

test('a missing scope, a refusal, an outage or no network leaves the name out, and the sign-in still succeeds', async () => {
  for (const [what, answer] of [
    ['missing scope', () => json({ ok: false, error: 'missing_scope' })],
    ['refused', () => json({ ok: false, error: 'user_not_found' })],
    ['outage', () => json({ ok: false }, 503)],
    ['no network', () => Promise.reject(new TypeError('fetch failed'))],
    ['someone else', () => json({ ok: true, user: { ...MIRA, id: 'U0OTHER' } })],
  ] as const) {
    const { view, stored } = await connect(answer);
    assert.equal(view.alias, 'northwind', what);
    assert.equal(stored?.workspace, 'T0001', what);
    assert.equal(view.you, undefined, what);
    assert.equal(stored?.you, undefined, what);
  }
});

test('a grant without users:read asks Slack nothing', async () => {
  const slack = fakeSlack(() => json({ ok: true, user: MIRA }));
  const name = await readSignedInName({ fetch: slack.fetch, token: 'fake-user-token-1' }, 'U0001', ['channels:read']);
  assert.equal(name, undefined);
  assert.equal(slack.asked.length, 0);
});

test('a context with a stand-in Slack reads no name unless it is given a reader; one with Slack’s own reads it', async () => {
  const harness = await newHarness();
  const context = harness.context();
  assert.equal(context.signedInName, undefined);
  const flow = flowFor(context);
  await context.flows.save(flow);
  const view = await completeSignIn(context, flow.flowId, 'fake-authorisation-code');
  assert.equal(view.you, undefined);
  assert.equal(harness.context({ fetch: async () => json({ ok: false }) }).signedInName, undefined);
  assert.equal(harness.context({ signedInName: null }).signedInName, undefined);
  // Neither the exchange nor the fetch stood in: what the CLI and the server make. Nothing is called here.
  assert.equal(typeof new SlackContext({ core: harness.core, env: harness.env }).signedInName, 'function');
});

test('a reader that throws anyway leaves the name out, and the sign-in still succeeds', async () => {
  const harness = await newHarness();
  const context = harness.context({ signedInName: () => Promise.reject(new Error('a reader that broke its word')) });
  const flow = flowFor(context);
  await context.flows.save(flow);
  const view = await completeSignIn(context, flow.flowId, 'fake-authorisation-code');
  assert.equal(view.you, undefined);
  assert.equal(view.alias, 'northwind');
});

test('a renewal keeps the name it has when Slack does not say, and takes the new one when it does', async () => {
  const harness = await newHarness();
  const original = await harness.addWorkspace({ alias: 'northwind', workspaceName: 'Northwind' });
  await harness.core.config.update((config) => ({
    ...config,
    accounts: { ...config.accounts, northwind: { ...(config.accounts.northwind as SlackAccount), you: 'Mira Lane' } },
  }));
  const renew = async (answer: () => Response | Promise<Response>) => {
    const held = (await harness.core.config.load()).accounts.northwind as SlackAccount;
    const context = harness.context({ signedInName: readerOver(fakeSlack(answer).fetch) });
    const flow: SlackFlow = {
      ...flowFor(context),
      expect: {
        accountId: original.id,
        workspaceId: original.workspace,
        userId: original.userId,
        oauthClientId: original.oauthClientId,
        appId: original.appId,
        secretRef: held.secretRef,
      },
    };
    await context.flows.save(flow);
    return completeSignIn(context, flow.flowId, 'fake-authorisation-code');
  };
  assert.equal((await renew(() => json({ ok: false, error: 'ratelimited' }))).you, 'Mira Lane');
  const renamed = await renew(() => json({ ok: true, user: { ...MIRA, profile: { display_name: 'Mira' } } }));
  assert.equal(renamed.you, 'Mira');
  assert.equal(((await harness.core.config.load()).accounts.northwind as SlackAccount).you, 'Mira');
});

test('doctor reads the name again where Slack says the token is that person’s, and offline it asks nothing', async () => {
  const harness = await newHarness();
  await harness.addWorkspace({ alias: 'northwind', workspaceName: 'Northwind' });
  const slack = fakeSlack(() => json({ ok: true, user: MIRA }));
  const context = harness.context({ signedInName: readerOver(slack.fetch) });

  await runDoctor(context, { offline: true, probe: harness.probe });
  assert.equal(slack.asked.length, 0);
  assert.equal(showWorkspace(await context.config(), 'northwind', context.handoffs).you, undefined);

  await runDoctor(context, { probe: harness.probe });
  assert.deepEqual(
    slack.asked.map((call) => call.method),
    ['users.info'],
  );
  assert.equal(listWorkspaces(await context.config())[0]?.you, 'Mira Lane');

  // Slack saying the token is someone else's: nothing is read, and the name stays.
  harness.authTest = () => json({ ok: true, team_id: 'T0001', user_id: 'U0SOMEONE' });
  await runDoctor(context, { probe: harness.probe });
  assert.equal(slack.asked.length, 1);
  assert.equal(listWorkspaces(await context.config())[0]?.you, 'Mira Lane');
});

test('a workspace connected before its name was kept fills it in on its next doctor, and the same name is not written again', async () => {
  const harness = await newHarness();
  await harness.addWorkspace({ alias: 'northwind', workspaceName: 'Northwind' });
  // As a workspace connected before 0.37 holds it: no name at all.
  assert.equal(Object.hasOwn((await harness.core.config.load()).accounts.northwind ?? {}, 'you'), false);
  const slack = fakeSlack(() => json({ ok: true, user: MIRA }));
  const context = harness.context({ signedInName: readerOver(slack.fetch) });
  const config = harness.core.config;
  const update = config.update.bind(config);
  let writes = 0;
  config.update = (...args: Parameters<typeof update>) => {
    writes += 1;
    return update(...args);
  };

  const first = await runDoctor(context, { probe: harness.probe });
  assert.equal(listWorkspaces(await context.config())[0]?.you, 'Mira Lane');
  assert.equal(showWorkspace(await context.config(), 'northwind', context.handoffs).you, 'Mira Lane');
  assert.equal(((await harness.core.config.load()).accounts.northwind as SlackAccount).you, 'Mira Lane');
  const written = writes;
  assert.ok(written >= 1);

  const second = await runDoctor(context, { probe: harness.probe });
  assert.equal(writes, written, 'the same name is not written again');
  assert.equal(slack.asked.length, 2, 'one users.info for each doctor, nothing more');
  // What doctor reports is the same whether it filled a name in or found it there.
  assert.equal(second.healthy, first.healthy);
  assert.deepEqual(
    second.checks.map(({ id, status, detail }) => [id, status, detail]),
    first.checks.map(({ id, status, detail }) => [id, status, detail]),
  );
});
