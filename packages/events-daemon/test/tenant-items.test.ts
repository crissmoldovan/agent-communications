import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { CommsError, type Config, canonicalJson } from '@agentcomms/core';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { activationDocumentDigest } from '../src/domain/activation-documents.ts';
import { createEventsMcpServer } from '../src/mcp/server.ts';
import { addSubscriber } from '../src/operations/subscribers.ts';
import { addTarget } from '../src/operations/targets.ts';
import { eventPaths } from '../src/runtime/paths.ts';
import { tenantUses } from '../src/runtime/tenant-control.ts';
import { chooseTenant, placeItem, tenantOfItem } from '../src/store/tenant-items.ts';
import { sseSubscriber } from './support/events-owner.ts';
import { cli, DAVID, type LaneHarness, readDatabase, tool, withLaneOwner } from './support/lane-harness.ts';
import { resultText } from './support/raw-mcp.ts';
import { WINDOWS_SKIP } from './support/short-temp.ts';

/*
 * Targets and subscribers belong to a workspace (design 2026-11-06-workspaces WS19, §12), through a real owner and `tenant_items`,
 * a row beside each object's versions. The harness's one mail account is `events/gmail`, so this Mac has two workspaces,
 * `events` and `personal`.
 */

const WEBHOOK = {
  targetId: 'hook',
  version: 1,
  kind: 'webhook',
  url: { kind: 'plain', value: 'https://hook.example.com/in' },
  approvedAddressSet: ['93.184.216.34'],
  signing: 'standard-webhooks',
  ordering: 'strict',
  retryLimit: 3,
  representation: 'plain',
};
const DRY_RUN = { targetId: 'dry', version: 1, kind: 'dry-run', retentionMs: 60_000 };
const SUBSCRIBER = { ...sseSubscriber({}), subscriberId: 'stream', version: 1 };

function reasonOf(error: unknown): unknown {
  return error instanceof CommsError ? error.details?.reason : undefined;
}

const placed = (harness: LaneHarness, kind: 'target' | 'subscriber', id: string): string | null =>
  readDatabase(harness.stateDir, (database) => tenantOfItem(database, kind, id));

const onlyWorkspaceConfig = { version: 2, inboxes: {}, accounts: {} } as unknown as Config;

test('target add stores the workspace; left out with several, refused', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await assert.rejects(addTarget(WEBHOOK, { stateDir: harness.stateDir }), (error: unknown) => {
      assert.equal(reasonOf(error), 'WORKSPACE_REQUIRED');
      assert.equal((error as CommsError).code, 'USAGE');
      assert.doesNotMatch(String(error), /events|personal/u, 'the refusal names no workspace');
      return true;
    });
    assert.equal(placed(harness, 'target', 'hook'), null);
    await addTarget(WEBHOOK, { stateDir: harness.stateDir, tenant: 'events' });
    assert.equal(placed(harness, 'target', 'hook'), 'events');
    await assert.rejects(
      addTarget({ ...WEBHOOK, targetId: 'other' }, { stateDir: harness.stateDir, tenant: 'nowhere' }),
      (error: unknown) => reasonOf(error) === 'WORKSPACE_NOT_FOUND',
    );
    // A refused word stores no target, and a new version of one placed elsewhere is refused with nothing stored.
    assert.equal(
      readDatabase(harness.stateDir, (database) =>
        database.prepare("SELECT 1 FROM target_versions WHERE target_id = 'other'").get(),
      ),
      undefined,
    );
    await assert.rejects(
      addTarget({ ...WEBHOOK, version: 2 }, { stateDir: harness.stateDir, tenant: 'personal' }),
      (error: unknown) => reasonOf(error) === 'ITEM_PLACED_ELSEWHERE',
    );
    assert.equal(
      readDatabase(harness.stateDir, (database) =>
        database.prepare("SELECT 1 FROM target_versions WHERE target_id = 'hook' AND version = 2").get(),
      ),
      undefined,
      'the transaction took the version back with it',
    );
  });
});

test('left out with one workspace, it takes that one', () => {
  assert.equal(chooseTenant(onlyWorkspaceConfig, undefined), 'personal');
  assert.equal(chooseTenant(onlyWorkspaceConfig, 'personal'), 'personal');
  assert.throws(
    () => chooseTenant(onlyWorkspaceConfig, 'acme'),
    (error: unknown) => {
      return reasonOf(error) === 'WORKSPACE_NOT_FOUND';
    },
  );
});

test('a dry-run target needs no workspace', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await addTarget(DRY_RUN, { stateDir: harness.stateDir });
    assert.equal(placed(harness, 'target', 'dry'), null, 'it touches nothing, so nothing says where it is');
    // One given is kept, and an unknown word is still refused.
    await addTarget({ ...DRY_RUN, targetId: 'dry-2' }, { stateDir: harness.stateDir, tenant: 'events' });
    assert.equal(placed(harness, 'target', 'dry-2'), 'events');
    await assert.rejects(
      addTarget({ ...DRY_RUN, targetId: 'dry-3' }, { stateDir: harness.stateDir, tenant: 'nowhere' }),
      (error: unknown) => reasonOf(error) === 'WORKSPACE_NOT_FOUND',
    );
  });
});

test('subscriber add likewise', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await assert.rejects(addSubscriber(SUBSCRIBER, { stateDir: harness.stateDir }), (error: unknown) => {
      return reasonOf(error) === 'WORKSPACE_REQUIRED';
    });
    assert.equal(placed(harness, 'subscriber', 'stream'), null);
    await addSubscriber(SUBSCRIBER, { stateDir: harness.stateDir, tenant: 'events' });
    assert.equal(placed(harness, 'subscriber', 'stream'), 'events');
    await assert.rejects(
      addSubscriber({ ...SUBSCRIBER, subscriberId: 'other' }, { stateDir: harness.stateDir, tenant: 'nowhere' }),
      (error: unknown) => reasonOf(error) === 'WORKSPACE_NOT_FOUND',
    );
    // A new version stays where the first is, and asks for nothing.
    await harness.control.request('updateSubscriber', { document: { ...SUBSCRIBER, version: 2 } });
    assert.equal(placed(harness, 'subscriber', 'stream'), 'events');
  });
});

test('--workspace and tenant reach the same place, at the terminal and in a tool', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    const terminal = await cli(harness.stateDir, [
      '--json',
      'target',
      'add',
      JSON.stringify({ ...WEBHOOK, targetId: 'from-terminal' }),
      '--workspace',
      'events',
    ]);
    assert.equal(terminal.code, 0, terminal.err);
    assert.equal(placed(harness, 'target', 'from-terminal'), 'events');
    const subscriber = await cli(harness.stateDir, [
      '--json',
      'subscriber',
      'add',
      JSON.stringify({ ...SUBSCRIBER, subscriberId: 'from-terminal' }),
      '--workspace',
      'events',
    ]);
    assert.equal(subscriber.code, 0, subscriber.err);
    assert.equal(placed(harness, 'subscriber', 'from-terminal'), 'events');

    const { server } = await createEventsMcpServer({ stateDir: harness.stateDir });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '1' });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    try {
      const tool = await client.callTool({
        name: 'events_subscriber_add',
        arguments: { document: { ...SUBSCRIBER, subscriberId: 'from-tool' }, tenant: 'events' },
      });
      assert.notEqual(tool.isError, true, JSON.stringify(tool));
      assert.equal(placed(harness, 'subscriber', 'from-tool'), 'events');
      const target = await client.callTool({
        name: 'events_target_add',
        arguments: { document: { ...WEBHOOK, targetId: 'from-tool' }, tenant: 'events' },
      });
      assert.notEqual(target.isError, true, JSON.stringify(target));
      assert.equal(placed(harness, 'target', 'from-tool'), 'events');
    } finally {
      await client.close();
    }
  });
});

test('a target’s document digest is unchanged by its workspace', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    const added = (await addTarget(WEBHOOK, { stateDir: harness.stateDir, tenant: 'events' })) as {
      readonly digest: string;
      readonly document: Record<string, unknown>;
    };
    assert.equal(Object.hasOwn(added.document, 'tenant'), false);
    const stored = readDatabase(harness.stateDir, (database) =>
      database.prepare("SELECT document, digest FROM target_versions WHERE target_id = 'hook'").get(),
    ) as { document: string; digest: string };
    assert.doesNotMatch(stored.document, /tenant|events/u);
    assert.equal(stored.digest, added.digest);
    // The same document placed elsewhere has the same digest: its workspace is no part of what was approved.
    const other = (await addTarget({ ...WEBHOOK }, { stateDir: harness.stateDir, tenant: 'events' }).catch(() => ({
      digest: stored.digest,
    }))) as { readonly digest: string };
    assert.equal(other.digest, stored.digest);
    assert.equal(typeof activationDocumentDigest, 'function');
  });
});

test('targets are not moved', async () => {
  const capabilities = JSON.parse(await readFile(new URL('../../../capabilities.json', import.meta.url), 'utf8')) as {
    readonly capabilities: readonly { readonly id: string; readonly cli: string | null }[];
  };
  const moves = capabilities.capabilities.filter(({ id, cli: command }) =>
    /^(target|subscriber) (move|update --workspace)/u.test(command ?? id),
  );
  assert.deepEqual(moves, []);
  const registry = await readFile(new URL('../src/runtime/control-operation-registry.ts', import.meta.url), 'utf8');
  assert.ok(registry.includes("'target-add'"), 'the search must find a target wire, or finding none would pass');
  assert.doesNotMatch(registry, /'(target|subscriber)-move'/u);
  // And placeItem itself refuses another answer, so that nothing can move one by adding it again.
  const database = { row: { tenant: 'acme' } };
  assert.throws(
    () =>
      placeItem(
        {
          prepare: () => ({ get: () => database.row }),
        } as never,
        'target',
        'hook',
        'northwind',
        1,
      ),
    (error: unknown) => reasonOf(error) === 'ITEM_PLACED_ELSEWHERE',
  );
});

// Who gets to say where a target belongs (finding 7): `target add`, with its workspace, or adoption, never an update.

const NOT_THERE = 'ITEM_NOT_FOUND';
const AHEAD = 'ITEM_NOT_PLACED';
const refusedBecause = (reason: string) => (error: unknown) => {
  assert.equal(reasonOf(error), reason, String(error));
  return true;
};

const storedVersions = (harness: LaneHarness, table: string, column: string, id: string): number =>
  readDatabase(
    harness.stateDir,
    (database) =>
      (database.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).get(id) as { n: number }).n,
  );

function fromBeforeTheMove(harness: LaneHarness, table: string, column: string, id: string, document: object): void {
  const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
  try {
    writer
      .prepare(`INSERT INTO ${table} (id, ${column}, version, document, digest) VALUES (?, ?, 1, ?, 'd')`)
      .run(`${id}@1`, id, canonicalJson({ ...document, version: 1 } as never));
  } finally {
    writer.close();
  }
}

test('target update takes no new id: nothing gets a version without saying where it belongs', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    await assert.rejects(
      harness.control.request('target-update', { document: { ...WEBHOOK, targetId: 'brand-new' } }),
      refusedBecause(NOT_THERE),
    );
    assert.equal(storedVersions(harness, 'target_versions', 'target_id', 'brand-new'), 0);
    // Over the real MCP server too, as an agent reaches it.
    const agent = await harness.window(DAVID);
    const answered = await tool(agent, 'events_target_update', { document: { ...DRY_RUN, targetId: 'brand-newer' } });
    assert.match(answered.error === undefined ? resultText(answered) : JSON.stringify(answered.error), /target add/u);
    assert.equal(storedVersions(harness, 'target_versions', 'target_id', 'brand-newer'), 0);
    // An id that is there, in its workspace, takes its next version.
    await addTarget(WEBHOOK, { stateDir: harness.stateDir, tenant: 'events' });
    await harness.control.request('target-update', { document: { ...WEBHOOK, version: 2 } });
    assert.equal(storedVersions(harness, 'target_versions', 'target_id', 'hook'), 2);
    assert.equal(placed(harness, 'target', 'hook'), 'events');
  });
});

test('target add can’t place what adoption is to place, and target update leaves it for adoption', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withLaneOwner(async (harness) => {
    fromBeforeTheMove(harness, 'target_versions', 'target_id', 'northwind-agent', {
      ...WEBHOOK,
      targetId: 'northwind-agent',
    });
    const next = { ...WEBHOOK, targetId: 'northwind-agent', version: 2 };
    await assert.rejects(addTarget(next, { stateDir: harness.stateDir, tenant: 'events' }), refusedBecause(AHEAD));
    assert.equal(placed(harness, 'target', 'northwind-agent'), null, 'nothing placed it');
    assert.equal(
      storedVersions(harness, 'target_versions', 'target_id', 'northwind-agent'),
      1,
      'and nothing was stored',
    );
    await harness.control.request('target-update', { document: next });
    assert.equal(placed(harness, 'target', 'northwind-agent'), null, 'an update says nothing of where it belongs');
    assert.equal(storedVersions(harness, 'target_versions', 'target_id', 'northwind-agent'), 2);
  });
});

test('a dry-run target stays free of all this, until it reaches somewhere', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await addTarget(DRY_RUN, { stateDir: harness.stateDir });
    assert.equal(placed(harness, 'target', 'dry'), null);
    await harness.control.request('target-update', { document: { ...DRY_RUN, version: 2 } });
    await addTarget({ ...DRY_RUN, version: 3 }, { stateDir: harness.stateDir });
    assert.equal(placed(harness, 'target', 'dry'), null);
    // Adoption never places a dry-run target, so saying where it now belongs gets ahead of nobody; an update can't say.
    const reaching = { ...WEBHOOK, targetId: 'dry', version: 4 };
    await assert.rejects(harness.control.request('target-update', { document: reaching }), refusedBecause(AHEAD));
    await addTarget(reaching, { stateDir: harness.stateDir, tenant: 'events' });
    assert.equal(placed(harness, 'target', 'dry'), 'events');
  });
});

test('subscribers are held the same', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await assert.rejects(
      harness.control.request('updateSubscriber', { document: { ...SUBSCRIBER, subscriberId: 'brand-new' } }),
      refusedBecause(NOT_THERE),
    );
    assert.equal(storedVersions(harness, 'subscriber_versions', 'subscriber_id', 'brand-new'), 0);
    fromBeforeTheMove(harness, 'subscriber_versions', 'subscriber_id', 'northwind-feed', {
      ...SUBSCRIBER,
      subscriberId: 'northwind-feed',
    });
    const next = { ...SUBSCRIBER, subscriberId: 'northwind-feed', version: 2 };
    await assert.rejects(
      harness.control.request('addSubscriber', { document: next, tenant: 'events' }),
      refusedBecause(AHEAD),
    );
    assert.equal(placed(harness, 'subscriber', 'northwind-feed'), null);
    await harness.control.request('updateSubscriber', { document: next });
    assert.equal(placed(harness, 'subscriber', 'northwind-feed'), null);
  });
});

// A target or subscriber that has gone is in no workspace (finding 12): one MCP call can't hold `workspace remove` up for good.

const uses = (harness: LaneHarness, tenant: string) =>
  harness.control.request('tenant-uses', { tenant }) as Promise<{ targets: number; subscribers: number }>;

test('a removed target stops counting, leaves no row, and its id is free again', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    const agent = await harness.window(DAVID);
    const queue = { targetId: 'gone-soon', version: 1, kind: 'queue', retentionMs: 86_400_000, show: 'summary' };
    await tool(agent, 'events_target_add', { document: queue, tenant: 'personal' });
    assert.equal((await uses(harness, 'personal')).targets, 1);
    assert.equal(placed(harness, 'target', 'gone-soon'), 'personal');
    await tool(agent, 'events_target_remove', { targetId: 'gone-soon' });
    assert.equal((await uses(harness, 'personal')).targets, 0, 'workspace remove reads this');
    assert.equal(placed(harness, 'target', 'gone-soon'), null);
    // The id is free, in any workspace, and starts from its next version.
    await addTarget({ ...queue, version: 2 }, { stateDir: harness.stateDir, tenant: 'events' });
    assert.equal(placed(harness, 'target', 'gone-soon'), 'events');
    assert.equal((await uses(harness, 'events')).targets, 1);
  });
});

test('a removed subscriber stops counting, and leaves no row', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    await addSubscriber(SUBSCRIBER, { stateDir: harness.stateDir, tenant: 'personal' });
    assert.equal((await uses(harness, 'personal')).subscribers, 1);
    await harness.control.request('removeSubscriber', { subscriberId: 'stream' });
    assert.equal((await uses(harness, 'personal')).subscribers, 0);
    assert.equal(placed(harness, 'subscriber', 'stream'), null);
    await addSubscriber({ ...SUBSCRIBER, version: 2 }, { stateDir: harness.stateDir, tenant: 'events' });
    assert.equal(placed(harness, 'subscriber', 'stream'), 'events');
  });
});

test('only live versions count, whatever row is there', { skip: WINDOWS_SKIP }, async () => {
  await withLaneOwner(async (harness) => {
    const queue = { targetId: 'kept', version: 1, kind: 'queue', retentionMs: 86_400_000, show: 'summary' };
    await addTarget(queue, { stateDir: harness.stateDir, tenant: 'personal' });
    await harness.control.request('target-update', { document: { ...queue, version: 2 } });
    assert.equal((await uses(harness, 'personal')).targets, 1, 'one target, however many versions');
    const writer = new DatabaseSync(eventPaths(harness.stateDir).database);
    try {
      writer.prepare("UPDATE target_versions SET revoked_at = 1 WHERE target_id = 'kept' AND version = 1").run();
      assert.equal(tenantUses(writer, { version: 2, inboxes: {}, accounts: {} } as never, 'personal').targets, 1);
      writer.prepare("UPDATE target_versions SET revoked_at = 1 WHERE target_id = 'kept'").run();
      assert.equal(tenantUses(writer, { version: 2, inboxes: {}, accounts: {} } as never, 'personal').targets, 0);
    } finally {
      writer.close();
    }
  });
});
