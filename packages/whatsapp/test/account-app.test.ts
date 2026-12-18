import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { appOf } from '../src/config.ts';
import { WHATSAPP_BUSINESS_CONTAINER, WHATSAPP_GROUP_CONTAINER } from '../src/source/location.ts';
import { buildFixtureStore } from './support/fixture.ts';
import { newHarness } from './support/harness.ts';

/*
 * Which WhatsApp an account reads, for the person's screens (design 2026-11-10-account-names §3): WhatsApp for Mac or
 * WhatsApp Business, from the account's own record, never guessed. Every store is a fixture in a temporary home;
 * nothing here opens a real one. Larkspur and Northwind are made-up organisations.
 */

interface StatusAccount {
  account: string;
  app?: string;
}

test('the record says which app: WhatsApp for Mac’s container, WhatsApp Business’s, or nothing for a store elsewhere', () => {
  assert.equal(appOf({ workspace: WHATSAPP_GROUP_CONTAINER }), 'mac');
  assert.equal(appOf({ workspace: WHATSAPP_BUSINESS_CONTAINER }), 'business');
  assert.equal(appOf({ workspace: 'file:0123456789abcdef' }), undefined);
});

test('add and status say mac, business, or nothing, as the store is', async () => {
  const harness = await newHarness();
  const add = async (name: string, source?: string) => {
    const words = ['add', name, ...(source === undefined ? [] : ['--source', source]), '--json'];
    const added = await harness.cli(words, { env: harness.personEnv });
    assert.equal(added.code, 0, added.stdout + added.stderr);
    return added.data();
  };

  assert.equal((await add('larkspur/whatsapp')).app, 'mac');
  const business = await buildFixtureStore(
    join(harness.home, 'Library', 'Group Containers', WHATSAPP_BUSINESS_CONTAINER),
  );
  assert.equal((await add('northwind/whatsapp', business.path)).app, 'business');
  const elsewhere = await buildFixtureStore(join(harness.root, 'elsewhere'));
  assert.equal(Object.hasOwn(await add('personal/whatsapp', elsewhere.path), 'app'), false);

  const status = await harness.cli(['status', '--no-check', '--json']);
  assert.equal(status.code, 0, status.stdout + status.stderr);
  const accounts = status.data().accounts as StatusAccount[];
  assert.deepEqual(accounts.map((account) => [account.account, account.app ?? null]).sort(), [
    ['larkspur/whatsapp', 'mac'],
    ['northwind/whatsapp', 'business'],
    ['personal/whatsapp', null],
  ]);
  const words = (await harness.cli(['status', '--no-check'])).stdout;
  assert.match(words, /northwind\/whatsapp\n {2}store .*\(WhatsApp Business\)/);
  assert.match(words, /larkspur\/whatsapp\n {2}store .*\(WhatsApp for Mac\)/);
});
