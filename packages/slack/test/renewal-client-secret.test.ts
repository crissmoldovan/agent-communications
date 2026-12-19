import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { type AccountConfig, type CommsError, gatedChange } from '@agentcomms/core';
import { SlackContext, type SlackContextOptions } from '../src/context.ts';
import { reauthWorkspace } from '../src/operations/changes.ts';
import { finishSignIn, type StartedSignIn, startSignIn } from '../src/operations/signin.ts';
import { clientSecretRefFor, type SlackAccount } from '../src/operations/workspaces.ts';
import { API, type FakeSlack, startFakeSlack } from './support/fake-slack.ts';
import { assertNoBareCommand, slackInline } from './support/handoffs.ts';
import { type Harness, newHarness, slackOk, TEST_CLIENT_ID } from './support/harness.ts';
import { fetchListener } from './support/listener.ts';

/**
 * Signing a workspace in again with its app's client secret typed afresh (design 2026-10-15 S1, revised).
 *
 * A workspace that signs in with its app's client secret keeps it by the app's id, and its tokens renew with it. A
 * renewal that types the secret again used to write it straight over the kept one, before Slack had seen it — so a
 * mistyped one replaced the secret that worked, and every later renewal failed with it. The typed secret now waits in a
 * slot of the sign-in's own, is sent to Slack from there, and becomes the app's only once Slack has accepted it; however
 * else the sign-in ends, it goes, and the kept one is as it was.
 *
 * Slack here is the loopback fake: the token exchange goes to its `oauth.v2.access`, which takes one secret and refuses
 * any other. The secrets are the file store's, in the harness's own home. Nothing reaches Slack.
 */

const KEPT = 'fake-kept-client-secret-0001';
const WRONG = 'fake-mistyped-client-secret-0002';
const NEW = 'fake-regenerated-client-secret-0003';
/** Where the app the harness's workspace signs in through keeps its secret. */
const APP_SECRET = clientSecretRefFor('A0001');
const PENDING = 'slack/client-secret/pending/';
const PORT = 49_731;

let fakes: FakeSlack[] = [];
afterEach(async () => {
  const open = fakes;
  fakes = [];
  await Promise.all(open.map((fake) => fake.close()));
});

/** The token exchange, through the fake: what `postExchange` sends, to the loopback server instead of slack.com. */
async function viaFake(fake: FakeSlack, params: Record<string, string>): Promise<unknown> {
  const response = await fake.fetch(`${API}oauth.v2.access`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: new URLSearchParams(params).toString(),
  });
  return response.json();
}

interface World {
  harness: Harness;
  account: AccountConfig;
  fake: FakeSlack;
  context: (options?: Omit<SlackContextOptions, 'core' | 'env' | 'exchange'>) => SlackContext;
  /** What the app's own slot held each time Slack was asked to check a secret. */
  seen: (string | null)[];
}

/**
 * A fake Slack that accepts the client secret `accepts` and refuses any other, as Slack does a wrong one — and, unless
 * `connected` is false, the harness's workspace connected through an app that signs in with its client secret, KEPT.
 */
async function world(accepts: string, connected = true): Promise<World> {
  const harness = await newHarness();
  const secrets = await harness.core.secrets('file');
  let account = undefined as unknown as AccountConfig;
  if (connected) {
    const planted = await harness.addWorkspace({ alias: 'acme', redirectPort: PORT });
    account = { ...planted, clientSecretRef: APP_SECRET } as AccountConfig;
    await harness.core.config.update((config) => ({ ...config, accounts: { ...config.accounts, acme: account } }));
    await secrets.set(APP_SECRET, KEPT);
  }
  const seen: (string | null)[] = [];
  const fake = await startFakeSlack({
    'oauth.v2.access': async (request) => {
      seen.push(await secrets.get(APP_SECRET));
      return request.params.get('client_secret') === accepts ? slackOk() : { ok: false, error: 'bad_client_secret' };
    },
  });
  fakes.push(fake);
  const context = (options: Omit<SlackContextOptions, 'core' | 'env' | 'exchange'> = {}) =>
    new SlackContext({ core: harness.core, env: harness.env, exchange: (params) => viaFake(fake, params), ...options });
  return { harness, account, fake, context, seen };
}

/** `workspace reauth acme [--with-client-secret]`, as both surfaces start it: the same-mode renewal starts at once. */
async function renew(w: World, clientSecret?: string, context = w.context()): Promise<StartedSignIn> {
  const change = reauthWorkspace(context, {
    alias: 'acme',
    port: PORT,
    detached: false,
    ...(clientSecret === undefined ? {} : { clientSecret }),
  });
  const outcome = await gatedChange(w.harness.core, change, { channel: 'slack', surface: 'cli' });
  assert.equal(outcome.status, 'applied');
  if (outcome.status !== 'applied') throw new Error('the renewal did not start');
  return outcome.result;
}

/** The browser, back on the listener with what Slack put on the redirect. */
async function redirect(started: StartedSignIn, query: Record<string, string>): Promise<void> {
  const url = new URL(started.authUrl);
  const back = new URL(url.searchParams.get('redirect_uri') as string);
  back.searchParams.set('state', url.searchParams.get('state') as string);
  for (const [name, value] of Object.entries(query)) back.searchParams.set(name, value);
  await fetchListener(back);
}

function listenerOf(started: StartedSignIn): NonNullable<StartedSignIn['listener']> {
  assert.ok(started.listener, 'the sign-in has no listener in this process');
  return started.listener;
}

/** The stored file behind a secret, byte for byte: written again with the same value, it would differ. */
function slotBytes(harness: Harness, ref: string): Promise<Buffer> {
  const name = `${createHash('sha256').update(ref).digest('hex').slice(0, 32)}.json`;
  return readFile(join(harness.core.paths.secretsDir, name));
}

/** Every client secret a sign-in is keeping until Slack has said yes. */
async function pendingSecrets(harness: Harness): Promise<string[]> {
  const refs: string[] = [];
  for (const name of await readdir(harness.core.paths.secretsDir)) {
    if (!name.endsWith('.json')) continue;
    const { ref } = JSON.parse(await readFile(join(harness.core.paths.secretsDir, name), 'utf8')) as { ref?: unknown };
    if (typeof ref === 'string' && ref.startsWith(PENDING)) refs.push(ref);
  }
  return refs.sort();
}

function exchangesOf(fake: FakeSlack): (string | null)[] {
  return fake.requests
    .filter((request) => request.method === 'oauth.v2.access')
    .map((request) => request.params.get('client_secret'));
}

test('a renewal with a mistyped client secret is refused by Slack, and the kept secret is exactly as it was', async () => {
  const w = await world(KEPT);
  const before = await slotBytes(w.harness, APP_SECRET);
  const started = await renew(w, WRONG);
  const listener = listenerOf(started);
  try {
    assert.deepEqual(await slotBytes(w.harness, APP_SECRET), before, 'the typed secret was kept before Slack saw it');
    assert.equal((await pendingSecrets(w.harness)).length, 1, 'the typed secret is not waiting anywhere');
    await redirect(started, { code: 'fake-authorisation-code' });
    await assert.rejects(listener.result, (error: CommsError) => {
      assert.equal(error.code, 'AUTH_REQUIRED');
      assert.match(error.message, /bad_client_secret/);
      // The refusal speaks of the way it signed in: the client secret, typed again, and never PKCE.
      assert.doesNotMatch(error.hint ?? '', /PKCE/i);
      assert.match(error.hint ?? '', /client secret/);
      const again = slackInline(w.harness.core.paths, [
        'workspace',
        'reauth',
        'acme',
        '--mode',
        'read',
        '--with-client-secret',
      ]);
      assert.ok(error.hint?.includes(again), `the hint does not say how to type it again: ${error.hint}`);
      assertNoBareCommand(error.hint ?? '');
      return true;
    });
  } finally {
    await listener.close();
  }

  assert.deepEqual(exchangesOf(w.fake), [WRONG], 'Slack was not asked with the secret just typed');
  assert.deepEqual(await slotBytes(w.harness, APP_SECRET), before, 'the mistyped secret replaced the kept one');
  assert.equal(await (await w.harness.core.secrets('file')).get(APP_SECRET), KEPT);
  assert.deepEqual(await pendingSecrets(w.harness), [], 'the mistyped secret was left behind');
  assert.deepEqual((await w.harness.core.config.load()).accounts.acme, w.account, 'the workspace changed');
});

test('a renewal with the right client secret makes it the app’s once Slack has accepted it, and keeps no other', async () => {
  // The secret was regenerated on the app's page: the kept one is stale, and Slack takes only the new one.
  const w = await world(NEW);
  const started = await renew(w, NEW);
  const listener = listenerOf(started);
  try {
    await redirect(started, { code: 'fake-authorisation-code' });
    assert.equal((await listener.result).alias, 'acme');
  } finally {
    await listener.close();
  }

  assert.deepEqual(exchangesOf(w.fake), [NEW]);
  assert.deepEqual(w.seen, [KEPT], 'the app kept the typed secret before Slack had accepted it');
  assert.equal(await (await w.harness.core.secrets('file')).get(APP_SECRET), NEW);
  assert.deepEqual(await pendingSecrets(w.harness), [], 'the typed secret was left behind as well');
  assert.equal(((await w.harness.core.config.load()).accounts.acme as SlackAccount).clientSecretRef, APP_SECRET);
});

test('a renewal with no secret typed signs in with the kept one, and leaves it where it is', async () => {
  const w = await world(KEPT);
  const before = await slotBytes(w.harness, APP_SECRET);
  const started = await renew(w);
  const listener = listenerOf(started);
  try {
    await redirect(started, { code: 'fake-authorisation-code' });
    await listener.result;
  } finally {
    await listener.close();
  }
  assert.deepEqual(exchangesOf(w.fake), [KEPT]);
  assert.deepEqual(await slotBytes(w.harness, APP_SECRET), before);
  assert.deepEqual(await pendingSecrets(w.harness), []);
});

test('a renewal cancelled, interrupted or expired leaves the kept secret exactly as it was, and no pending one', async () => {
  const cases: { name: string; end: (w: World) => Promise<void> }[] = [
    {
      name: 'cancelled on Slack’s consent screen',
      async end(w) {
        const started = await renew(w, WRONG);
        const listener = listenerOf(started);
        try {
          await redirect(started, { error: 'access_denied' });
          await assert.rejects(listener.result, (error: CommsError) => error.code === 'AUTH_REQUIRED');
        } finally {
          await listener.close();
        }
      },
    },
    {
      name: 'interrupted at the terminal',
      async end(w) {
        // As `workspace reauth` runs it: Ctrl-C aborts the sign-in, and the command discards its flow before it exits.
        const interrupt = new AbortController();
        let flowId: string | undefined;
        const context = w.context({
          foregroundSignIn: {
            signal: interrupt.signal,
            register: (id) => {
              flowId = id;
            },
          },
        });
        const started = await renew(w, WRONG, context);
        const listener = listenerOf(started);
        try {
          interrupt.abort();
          await assert.rejects(listener.result);
          assert.equal(flowId, started.flowId);
          await context.flows.discard(started.flowId);
        } finally {
          await listener.close();
        }
      },
    },
    {
      name: 'expired with nobody back in time',
      async end(w) {
        const { account } = w;
        const started = await startSignIn(w.context(), {
          alias: 'acme',
          mode: 'read',
          clientId: TEST_CLIENT_ID,
          port: PORT,
          detached: false,
          listenerTimeoutMs: 300,
          expect: {
            accountId: account.id,
            workspaceId: account.workspace,
            userId: account.userId,
            oauthClientId: account.oauthClientId,
            appId: 'A0001',
            secretRef: account.secretRef,
          },
          clientSecret: WRONG,
        });
        const listener = listenerOf(started);
        try {
          await assert.rejects(listener.result, /nobody finished signing in/);
        } finally {
          await listener.close();
        }
      },
    },
    {
      name: 'expired, then finished too late',
      async end(w) {
        const started = await renew(w, WRONG);
        await listenerOf(started).close();
        const later = w.context({ now: () => new Date(Date.now() + 11 * 60_000) });
        await assert.rejects(
          finishSignIn(later, { flowId: started.flowId, waitSeconds: 0 }),
          (error: CommsError) => error.code === 'NOT_FOUND',
        );
      },
    },
  ];
  for (const { name, end } of cases) {
    const w = await world(KEPT);
    const before = await slotBytes(w.harness, APP_SECRET);
    await end(w);
    assert.deepEqual(exchangesOf(w.fake), [], `${name}: Slack was asked`);
    assert.deepEqual(await slotBytes(w.harness, APP_SECRET), before, `${name}: the kept secret changed`);
    assert.deepEqual(await pendingSecrets(w.harness), [], `${name}: the typed secret was left behind`);
    assert.deepEqual((await w.harness.core.config.load()).accounts.acme, w.account, `${name}: the workspace changed`);
  }
});

test('a first sign-in’s typed secret goes when it ends unfinished, and leaves another sign-in’s alone', async () => {
  const w = await world(NEW, false);
  const start = (clientSecret: string, listenerTimeoutMs?: number) =>
    startSignIn(w.context(), {
      alias: 'acme',
      mode: 'read',
      clientId: TEST_CLIENT_ID,
      port: PORT,
      detached: false,
      ...(listenerTimeoutMs === undefined ? {} : { listenerTimeoutMs }),
      clientSecret,
    });

  const alone = listenerOf(await start(WRONG, 300));
  try {
    await assert.rejects(alone.result, /nobody finished signing in/);
  } finally {
    await alone.close();
  }
  assert.deepEqual(await pendingSecrets(w.harness), [], 'an expired sign-in left its secret behind');

  // Started again before the first one is over: the first one's end takes nothing from the second.
  const abandoned = listenerOf(await start(WRONG, 300));
  const retried = await start(NEW);
  const listener = listenerOf(retried);
  try {
    await assert.rejects(abandoned.result, /nobody finished signing in/);
    assert.equal((await pendingSecrets(w.harness)).length, 1, 'the second sign-in’s secret went with the first');
    await redirect(retried, { code: 'fake-authorisation-code' });
    assert.equal((await listener.result).alias, 'acme');
  } finally {
    await abandoned.close();
    await listener.close();
  }
  assert.deepEqual(exchangesOf(w.fake), [NEW]);
  assert.equal(await (await w.harness.core.secrets('file')).get(APP_SECRET), NEW);
  assert.deepEqual(await pendingSecrets(w.harness), []);
});

test('a sign-in whose reply names no app is refused, rather than saved naming a secret that goes with its flow', async () => {
  // The typed secret is kept by the app's id; with none to key it by, the account would name the sign-in's own slot,
  // which goes when the flow does — and every renewal after would find no secret there.
  const w = await world(NEW, false);
  w.fake.script['oauth.v2.access'] = () => slackOk({ app_id: undefined });
  const started = await startSignIn(w.context(), {
    alias: 'acme',
    mode: 'read',
    clientId: TEST_CLIENT_ID,
    port: PORT,
    detached: false,
    clientSecret: NEW,
  });
  const listener = listenerOf(started);
  try {
    await redirect(started, { code: 'fake-authorisation-code' });
    await assert.rejects(listener.result, (error: CommsError) => {
      assert.equal(error.code, 'AUTH_REQUIRED');
      assert.match(error.message, /which app/);
      return true;
    });
  } finally {
    await listener.close();
  }
  assert.equal((await w.harness.core.config.load()).accounts.acme, undefined, 'saved, naming a secret that is gone');
  const left = (await readdir(w.harness.core.paths.secretsDir)).filter((name) => name.endsWith('.json'));
  assert.deepEqual(left, [], 'a token or the typed secret was left behind');
});
