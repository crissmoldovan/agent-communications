import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { ResendAccount } from '../src/accounts.ts';
import type { AccountView } from '../src/operations/accounts.ts';
import { runDoctor } from '../src/operations/doctor.ts';
import { FULL, type Harness, newHarness, SENDING } from './support/harness.ts';

/*
 * Who a Resend account is, for the person's screens (design 2026-11-10-account-names §3, §4): the team's verified sending
 * domains, kept when the account is added with a key that can list them, and what the key can do, as `keyAccess`. Every
 * request goes to the loopback fake with fake keys: nothing reaches Resend. larkspur.example is a made-up domain.
 */

let harness: Harness;
afterEach(async () => {
  await harness?.close();
});

const LARKSPUR = [
  { id: '33333333-3333-4333-8333-333333333333', name: 'larkspur.example', status: 'verified' },
  { id: '44444444-4444-4444-8444-444444444444', name: 'Mail.Larkspur.Example', status: 'verified' },
  { id: '55555555-5555-4555-8555-555555555555', name: 'pending.larkspur.example', status: 'pending' },
  { id: '66666666-6666-4666-8666-666666666666', name: 'in.larkspur.example', status: 'verified', sending: 'disabled' },
  { id: '77777777-7777-4777-8777-777777777777', name: '<b>not a domain</b>', status: 'verified' },
];

async function shown(name: string): Promise<AccountView> {
  const result = await harness.cli(['--json', 'account', 'show', name]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  return result.json<AccountView>().data as AccountView;
}

test('a full-access key keeps the team’s verified sending domains, and says its access is full', async () => {
  harness = await newHarness();
  harness.fake.domains = LARKSPUR;
  const added = await harness.cli(['--json', 'account', 'add', 'larkspur/resend'], { env: { RESEND_API_KEY: FULL } });
  assert.equal(added.code, 0, added.stdout + added.stderr);
  const data = added.json<Record<string, unknown>>().data ?? {};
  assert.equal(data.keyAccess, 'full');
  // What `account add` said before stays: every domain the key could see, with its status.
  assert.equal((data.domains as { name: string; status: string }[]).length, LARKSPUR.length);

  const view = await shown('larkspur/resend');
  assert.equal(view.keyAccess, 'full');
  assert.deepEqual(view.domains, ['larkspur.example', 'mail.larkspur.example']);
  const record = (await harness.context().accounts.require('larkspur/resend')).account as ResendAccount;
  assert.deepEqual(record.domains, ['larkspur.example', 'mail.larkspur.example']);

  const listed = await harness.cli(['--json', 'account', 'list']);
  assert.deepEqual(listed.json<{ accounts: AccountView[] }>().data?.accounts[0]?.domains, [
    'larkspur.example',
    'mail.larkspur.example',
  ]);
  const human = await harness.cli(['account', 'show', 'larkspur/resend']);
  assert.match(human.stdout, /sends from {2}larkspur\.example, mail\.larkspur\.example/);
});

test('a full-access key on a team with no verified domain keeps an empty list, and says so', async () => {
  harness = await newHarness();
  harness.fake.domains = [LARKSPUR[2] as (typeof LARKSPUR)[number]];
  assert.equal((await harness.cli(['account', 'add', 'larkspur/resend'], { env: { RESEND_API_KEY: FULL } })).code, 0);
  assert.deepEqual((await shown('larkspur/resend')).domains, []);
  assert.match((await harness.cli(['account', 'show', 'larkspur/resend'])).stdout, /sends from {2}no verified domain/);
});

test('a sending-only key says its access is sending, and keeps no domains', async () => {
  harness = await newHarness();
  harness.fake.domains = LARKSPUR;
  const added = await harness.cli(['account', 'add', 'larkspur/resend'], {
    env: { RESEND_API_KEY: SENDING },
    tty: true,
    input: ['yes'],
  });
  assert.equal(added.code, 0, added.stdout + added.stderr);
  const view = await shown('larkspur/resend');
  assert.equal(view.keyAccess, 'sending');
  assert.equal(view.key, 'sending_access');
  assert.equal(Object.hasOwn(view, 'domains'), false);
  const record = (await harness.context().accounts.require('larkspur/resend')).account as ResendAccount;
  assert.equal(record.domains, undefined);
  // The domains were never asked for with a key Resend refuses every read: only the detection's one request.
  assert.equal(harness.fake.sends().length, 0);
});

test('an account added before domains were kept shows its access, and no domains; one it cannot read shows none', async () => {
  harness = await newHarness();
  await harness.addAccount({ name: 'larkspur/resend' });
  await harness.addAccount({ name: 'northwind/resend', tier: 'sending_access' });
  const before = await shown('larkspur/resend');
  assert.equal(before.keyAccess, 'full');
  assert.equal(Object.hasOwn(before, 'domains'), false);
  assert.equal((await shown('northwind/resend')).keyAccess, 'sending');

  await harness.core.config.update((config) => ({
    ...config,
    accounts: {
      ...config.accounts,
      'larkspur/resend': { ...(config.accounts['larkspur/resend'] as ResendAccount), domains: ['ok.example', 7] },
    },
  }));
  assert.equal(Object.hasOwn(await shown('larkspur/resend'), 'domains'), false);
});

/*
 * An account added before its domains were kept (account names design §1, A5) fills them in on its next doctor, from the
 * one `GET /domains` doctor already asks, with nothing new asked of Resend and nothing new in the report.
 */

/** Doctor's report for the person, as the CLI prints it. */
async function doctorReport(): Promise<unknown> {
  const result = await harness.cli(['--json', 'doctor']);
  return result.json().data;
}

const domainReads = () => harness.fake.requests.filter((seen) => seen.method === 'GET' && seen.path === '/domains');

async function record(name: string): Promise<ResendAccount> {
  return (await harness.context().accounts.require(name)).account as ResendAccount;
}

/** Counts the configuration's writes from here on. */
function countWrites(): () => number {
  const config = harness.core.config;
  const update = config.update.bind(config);
  let writes = 0;
  config.update = (...args: Parameters<typeof update>) => {
    writes += 1;
    return update(...args);
  };
  return () => writes;
}

test('an account added before its domains were kept fills them in on its next doctor, which reports as before', async () => {
  harness = await newHarness();
  harness.fake.domains = LARKSPUR;
  await harness.addAccount({ name: 'larkspur/resend' });
  assert.equal(Object.hasOwn(await shown('larkspur/resend'), 'domains'), false);

  const first = await doctorReport();
  assert.equal(domainReads().length, 1, 'the one read doctor already made');
  assert.deepEqual((await shown('larkspur/resend')).domains, ['larkspur.example', 'mail.larkspur.example']);
  assert.equal((await shown('larkspur/resend')).keyAccess, 'full');
  assert.deepEqual((await record('larkspur/resend')).domains, ['larkspur.example', 'mail.larkspur.example']);
  // The report says what it said before, and the next one says the same.
  assert.deepEqual(await doctorReport(), first);
  assert.doesNotMatch(JSON.stringify(first), /larkspur\.example/, 'the report names no domain');
  assert.equal(domainReads().length, 2);
});

test('domains that changed are kept as they are now, and the same ones are not written again', async () => {
  harness = await newHarness();
  harness.fake.domains = LARKSPUR;
  await harness.addAccount({ name: 'larkspur/resend' });
  const writes = countWrites();
  await runDoctor(harness.context());
  assert.equal(writes(), 1);
  await runDoctor(harness.context());
  assert.equal(writes(), 1, 'nothing changed, nothing written');

  harness.fake.domains = [
    { id: '88888888-8888-4888-8888-888888888888', name: 'northwind.example', status: 'verified' },
  ];
  await runDoctor(harness.context());
  assert.equal(writes(), 2);
  assert.deepEqual((await record('larkspur/resend')).domains, ['northwind.example']);
  // A team whose domains are all gone keeps an empty list, as add would.
  harness.fake.domains = [];
  await runDoctor(harness.context());
  assert.deepEqual((await shown('larkspur/resend')).domains, []);
});

test('a sending-only key keeps no domains on doctor, and says its access is sending', async () => {
  harness = await newHarness();
  harness.fake.domains = LARKSPUR;
  await harness.addAccount({ name: 'larkspur/resend', tier: 'sending_access' });
  const writes = countWrites();
  const result = await runDoctor(harness.context());
  assert.ok(result.accounts[0]?.checks.some((check) => check.ok && /unavailable by design/.test(check.detail)));
  assert.equal(writes(), 0);
  const view = await shown('larkspur/resend');
  assert.equal(view.keyAccess, 'sending');
  assert.equal(Object.hasOwn(view, 'domains'), false);
});

test('a failure keeps what is kept, a key recorded otherwise keeps nothing new, and offline asks nothing', async () => {
  harness = await newHarness();
  harness.fake.domains = LARKSPUR;
  await harness.addAccount({ name: 'larkspur/resend' });
  await runDoctor(harness.context());
  const kept = ['larkspur.example', 'mail.larkspur.example'];
  assert.deepEqual((await record('larkspur/resend')).domains, kept);
  harness.fake.domains = [];
  const writes = countWrites();

  // Resend failing: the check fails as it did, and the domains kept stay.
  harness.fake.intercept = (seen) =>
    seen.path === '/domains' ? { status: 500, body: { statusCode: 500, name: 'internal_server_error' } } : undefined;
  const failed = await runDoctor(harness.context());
  assert.equal(failed.accounts[0]?.checks.find((check) => check.name === 'key works')?.ok, false);
  harness.fake.intercept = null;
  // Offline: nothing asked, nothing written.
  const before = domainReads().length;
  await runDoctor(harness.context(), { offline: true });
  assert.equal(domainReads().length, before);
  assert.equal(writes(), 0);
  assert.deepEqual((await record('larkspur/resend')).domains, kept);

  // A key recorded as full access that Resend now refuses every read: reported as before, and what is kept stays.
  await (await harness.core.secrets('file')).set((await record('larkspur/resend')).secretRef, SENDING);
  const refused = await runDoctor(harness.context());
  assert.equal(refused.accounts[0]?.checks.find((check) => check.name === 'key permission')?.ok, false);
  assert.deepEqual((await record('larkspur/resend')).domains, kept);

  // One recorded as sending-only that Resend lets read: reported as before, and it keeps no domains.
  await harness.addAccount({ name: 'northwind/resend', tier: 'sending_access', key: FULL });
  const added = writes();
  harness.fake.domains = LARKSPUR;
  const mismatch = await runDoctor(harness.context(), { account: 'northwind/resend' });
  assert.equal(mismatch.accounts[0]?.checks.find((check) => check.name === 'key permission')?.ok, false);
  assert.equal((await record('northwind/resend')).domains, undefined);
  assert.equal(writes(), added, 'doctor wrote nothing');
});
