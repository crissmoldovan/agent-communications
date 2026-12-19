import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EVENTS_KEPT_LIVE, emptyConfig } from '@agentcomms/core';
import { assertLoopbackSeal } from '../../../test/helpers/loopback-seal-preload.mjs';
import type { WorkflowWriteup } from '../src/domain/workflow-discover-writeup.ts';
import { startEventOwner } from '../src/runtime/owner.ts';
import { WriterQuiescer } from '../src/runtime/writer-quiescer.ts';
import { type EventDatabase, openEventDatabase } from '../src/store/database.ts';
import {
  DISCOVER_DISMISSED_FILE,
  DiscoverFindingStore,
  type FindingCipher,
  isNoKey,
  type KeptItem,
  type KeptUpsert,
} from '../src/store/discover-findings.ts';
import { EventSecretError, openEventSecretStore, selectEventSecretStore } from '../src/store/event-secrets.ts';
import { EventRecordCipher } from '../src/store/records.ts';
import { emptyConfigDir } from './support/config-dir.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { MemorySecretStore } from './support/stand-ins.ts';
import { noRealHome } from './support/temp-home.ts';

assertLoopbackSeal();

/*
 * Kept findings, the store (kept findings design 2026-11-23 §4, §6, §9; plan S1.1): a finding kept sealed — nothing anyone
 * wrote in a plain column — within its bounds (50 messages and acts, 2,000 keys, 500 a workspace), hidden at once by Not
 * useful and gone 30 seconds later unless Undo brings it back, made into a workflow and kept for its examples until that
 * workflow goes, and nothing kept without a key. Every name, address and message is made up; the secret store is a
 * stand-in file store in a throwaway folder.
 */

const hex = (text: string) => createHash('sha256').update(text).digest('hex');
const ACCOUNT = 'acc_KEPTACME000001';
const PLACE_KEY = hex(`${ACCOUNT}|C0INVOICES`);
const GROUP = { kind: 'slack-conversation', key: PLACE_KEY, name: '#invoices' } as const;
const ANA = { key: hex('slack:T0ACME/U0ANA0001'), name: 'Ana Example', bot: false };
const TITLE = 'Ana sends a supplier invoice';
const MINUTE = 60_000;
const BASE = Date.parse('2026-11-01T09:00:00.000Z');

/** A kept message at `minute` minutes after the base, its key as §5 makes it. */
function keptItem(minute: number, text = `Invoice ${minute} attached`): KeptItem {
  const at = new Date(BASE + minute * MINUTE).toISOString();
  return {
    key: hex(`item/1|slack|${ACCOUNT}|${PLACE_KEY}|${at}`),
    source: 'slack',
    account: ACCOUNT,
    place: '#invoices',
    placeKey: PLACE_KEY,
    ref: {
      sourceId: `1700000000.${String(minute).padStart(6, '0')}`,
      userId: 'U0ANA0001',
      files: [`inv-${minute}.pdf`],
    },
    answered: { author: ANA, at, text },
    yours: { at: new Date(BASE + minute * MINUTE + 5_000).toISOString(), text: 'Filed, thanks.' },
  };
}

const items = (from: number, count: number) => Array.from({ length: count }, (_, index) => keptItem(from + index));

function upsertOf(overrides: Partial<KeptUpsert> = {}): KeptUpsert {
  return {
    workspace: 'acme',
    group: GROUP,
    fingerprint: hex('fingerprint-1'),
    finding: {
      title: TITLE,
      you: 'You file it under Invoices and thank her.',
      words: 'When Ana sends a supplier invoice in #invoices, file it and thank her.',
      steps: ['judge', 'notify'],
      from: [ANA],
    },
    provider: 'claude',
    items: items(0, 3),
    facts: [],
    match: { again: null, fingerprintCandidates: [] },
    ...overrides,
  };
}

const WRITEUP: WorkflowWriteup = {
  parts: {
    starts: [{ text: 'Ana posts an invoice in #invoices', count: null }],
    who: [{ text: 'Ana Example', count: null }],
    often: [],
    did: [{ text: 'Filed it', count: null }],
    different: [],
    needs: [],
    open: [],
  },
  examples: [],
  newest: null,
};

async function cipherFor(store: EventDatabase, secrets: MemorySecretStore): Promise<EventRecordCipher> {
  const opened = await openEventSecretStore({
    database: store.database,
    paths: store.paths,
    configDir: '/synthetic/config',
    stores: { file: secrets, keychain: new MemorySecretStore('keychain') },
  });
  return new EventRecordCipher(store.database, opened, new WriterQuiescer());
}

/** A store over a throwaway database, a clock the test moves, and the owner's record cipher over a stand-in. */
async function withStore(
  work: (context: {
    readonly database: EventDatabase;
    readonly cipher: EventRecordCipher;
    readonly clock: { now: number };
    readonly findings: DiscoverFindingStore;
  }) => Promise<void>,
): Promise<void> {
  const stateDir = await shortTempDir('aev-kept-');
  const database = await openEventDatabase({ stateDir });
  try {
    await selectEventSecretStore(database.database, 'file');
    const cipher = await cipherFor(database, new MemorySecretStore('file'));
    const clock = { now: BASE + 30 * 86_400_000 };
    const findings = new DiscoverFindingStore(database, { now: () => clock.now, cipher });
    await work({ database, cipher, clock, findings });
  } finally {
    database.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

const rowCount = (database: EventDatabase) =>
  (database.database.prepare('SELECT COUNT(*) AS count FROM discover_findings').get() as { count: number }).count;

test('the record is sealed (no title bytes in the row), and opens again whole', { skip: WINDOWS_SKIP }, async () => {
  await withStore(async ({ database, findings }) => {
    const kept = await findings.upsert(upsertOf());
    assert.equal(kept.again, false);
    assert.match(kept.id, /^fnd_[0-9a-f]{16}$/u);
    const row = database.database.prepare('SELECT * FROM discover_findings WHERE id = ?').get(kept.id) as Record<
      string,
      unknown
    >;
    const plain = JSON.stringify(Object.entries(row).filter(([column]) => column !== 'encrypted_record'));
    const sealed = Buffer.from(row.encrypted_record as Uint8Array).toString('latin1');
    for (const text of [TITLE, 'Ana Example', 'Invoice 1 attached', '1700000000.000001', 'inv-1.pdf', 'U0ANA0001'])
      assert.equal(plain.includes(text) || sealed.includes(text), false, text);
    assert.equal(row.mark, 'new');
    assert.equal(row.group_key, PLACE_KEY);

    const shown = await findings.show('acme', kept.id);
    assert.ok(shown !== null);
    assert.match(
      shown.title,
      /^<untrusted-content boundary="[^"]+" field="discover-title">\nAna sends a supplier invoice\n/u,
    );
    assert.match(shown.place, /field="kept-place">\n#invoices\n/u);
    assert.equal(shown.source, 'slack');
    assert.equal(shown.count, 3);
    assert.equal(shown.provider, 'claude');
    assert.deepEqual(shown.steps, ['judge', 'notify']);
    assert.equal(shown.examples.length, 3);
    const [newest] = shown.examples;
    assert.ok(newest);
    assert.deepEqual(
      { sourceId: newest.ref.sourceId, userId: newest.ref.userId, channel: newest.channel, account: newest.account },
      { sourceId: '1700000000.000002', userId: 'U0ANA0001', channel: 'slack', account: ACCOUNT },
      'the newest first, its ref as the request carried it',
    );
    assert.match(newest.ref.files[0] ?? '', /field="kept-file">\ninv-2\.pdf\n/u);
    assert.match(newest.answered ?? '', /field="kept-answered">\nInvoice 2 attached\n/u);
    assert.match(newest.author ?? '', /field="kept-author">\nAna Example\n/u);
    assert.match(newest.did, /field="kept-did">\nFiled, thanks\.\n/u);
    assert.match(shown.from[0]?.name ?? '', /field="kept-from">\nAna Example\n/u);
  });
});

test('bounds: 51st item drops the oldest; 2,001st key drops the oldest; 501st finding drops the one found longest ago', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async ({ database, clock, findings }) => {
    // 50 kept, then one more found again: the oldest of the 51 goes, and all 51 are counted.
    const fifty = await findings.upsert(upsertOf({ items: items(0, 50) }));
    clock.now += MINUTE;
    const joined = await findings.upsert(
      upsertOf({ items: [keptItem(50)], match: { again: fifty.id, fingerprintCandidates: [] } }),
    );
    assert.deepEqual(joined, { id: fifty.id, again: true });
    const shown = await findings.show('acme', fifty.id);
    assert.ok(shown !== null);
    assert.equal(shown.examples.length, 50);
    assert.equal(shown.count, 51);
    assert.equal(shown.examples.at(-1)?.ref.sourceId, '1700000000.000001', 'the oldest, minute 0, is gone');
    assert.equal(shown.last, keptItem(50).yours.at);

    // 2,001 keys: 2,000 counted, the oldest dropped — found again, it is new to the finding and clears its write-up.
    const many = await findings.upsert(upsertOf({ group: { ...GROUP, key: hex('many') }, items: items(1000, 2001) }));
    assert.equal((await findings.show('acme', many.id))?.count, 2000);
    const again = (minute: number) =>
      findings.upsert(
        upsertOf({
          group: { ...GROUP, key: hex('many') },
          items: [keptItem(minute)],
          match: { again: many.id, fingerprintCandidates: [] },
        }),
      );
    assert.equal(await findings.setWriteup('acme', many.id, WRITEUP, 'claude'), true);
    await again(3000);
    assert.notEqual((await findings.show('acme', many.id))?.writeup, null, 'the newest key is still counted');
    await again(1000);
    assert.equal((await findings.show('acme', many.id))?.writeup, null, 'the oldest key had gone');

    // 501 findings in a workspace: the one found longest ago goes.
    database.database.prepare('DELETE FROM discover_findings').run();
    let first = '';
    for (let n = 0; n < 501; n += 1) {
      clock.now += 1_000;
      const kept = await findings.upsert(upsertOf({ group: { ...GROUP, key: hex(`group ${n}`) } }));
      if (n === 0) first = kept.id;
    }
    assert.equal(rowCount(database), 500);
    assert.equal(await findings.show('acme', first), null);
    // Another workspace's are its own.
    await findings.upsert(upsertOf({ workspace: 'northwind' }));
    assert.equal(rowCount(database), 501);
  });
});

test('remove hides at once; restore inside 30 s brings it back; purge after 30 s deletes the row', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async ({ database, clock, findings }) => {
    const { id } = await findings.upsert(upsertOf());
    assert.deepEqual(findings.remove('acme', id), { kind: 'done', id, changed: true });
    assert.deepEqual(findings.remove('acme', id), { kind: 'done', id, changed: false });
    assert.deepEqual(await findings.list('acme'), []);
    assert.equal(await findings.show('acme', id), null);
    assert.deepEqual(await findings.forFind('acme'), []);
    assert.deepEqual(await findings.ofGroup('acme', PLACE_KEY), []);
    assert.equal(await findings.basis('acme', id), null);

    clock.now += 29_000;
    assert.deepEqual(findings.restore('acme', id), { kind: 'done', id, changed: true });
    assert.deepEqual(findings.restore('acme', id), { kind: 'done', id, changed: false });
    assert.deepEqual(
      (await findings.list('acme')).map((row) => row.id),
      [id],
    );

    assert.deepEqual(findings.remove('acme', id), { kind: 'done', id, changed: true });
    clock.now += 30_000;
    assert.equal(rowCount(database), 1, 'a read deletes nothing');
    assert.equal(findings.purge(), 1);
    assert.equal(rowCount(database), 0);
    assert.deepEqual(findings.restore('acme', id), { kind: 'missing' });

    // The next write to the table deletes it too.
    const second = await findings.upsert(upsertOf());
    findings.remove('acme', second.id);
    clock.now += 31_000;
    await findings.upsert(upsertOf({ group: { ...GROUP, key: hex('another') } }));
    assert.equal(rowCount(database), 1);
    // Another workspace's id is missing, and changes nothing.
    const third = await findings.upsert(upsertOf());
    assert.deepEqual(findings.remove('northwind', third.id), { kind: 'missing' });
    assert.equal((await findings.list('acme')).length, 2);
  });
});

test('made hides it from find and from a run, keeps it for show and its examples, and goes with its workflow', {
  skip: WINDOWS_SKIP,
}, async () => {
  await withStore(async ({ database, findings }) => {
    database.database
      .prepare(
        "INSERT INTO rule_versions (id, rule_id, version, document, digest) VALUES ('supplier-invoices@1', 'supplier-invoices', 1, '{}', ?)",
      )
      .run('a'.repeat(64));
    const { id } = await findings.upsert(upsertOf());
    assert.deepEqual(findings.made('acme', id, 'supplier-invoices'), { kind: 'done', id, changed: true });
    assert.deepEqual(findings.made('acme', id, 'other-workflow'), { kind: 'done', id, changed: false });
    assert.deepEqual(await findings.forFind('acme'), []);
    assert.deepEqual(await findings.ofGroup('acme', PLACE_KEY), []);
    const shown = await findings.show('acme', id);
    assert.equal(shown?.made, 'supplier-invoices');
    assert.equal(shown?.examples.length, 3);
    // The list carries it with its workflow, so the app can offer its examples; its group leaves it out.
    assert.deepEqual(
      (await findings.list('acme')).map((row) => [row.id, row.made]),
      [[id, 'supplier-invoices']],
    );
    // A later run never joins it.
    const later = await findings.upsert(upsertOf({ match: { again: id, fingerprintCandidates: [id] } }));
    assert.notEqual(later.id, id);
    // The workflow removed: the next list deletes it.
    database.database
      .prepare("INSERT INTO workflow_removals (rule_id, removed_at) VALUES ('supplier-invoices', 1)")
      .run();
    assert.deepEqual(
      (await findings.list('acme')).map((row) => row.id),
      [later.id],
    );
    assert.equal(database.database.prepare('SELECT 1 FROM discover_findings WHERE id = ?').get(id), undefined);
    // One made into a workflow never stored goes the same way.
    findings.made('acme', later.id, 'never-saved');
    assert.deepEqual(await findings.list('acme'), []);
    assert.equal(rowCount(database), 0);
  });
});

test('no cipher → upsert refuses with NO_KEY and writes nothing', { skip: WINDOWS_SKIP }, async () => {
  await withStore(async ({ database }) => {
    const unsealed = new DiscoverFindingStore(database);
    await assert.rejects(unsealed.upsert(upsertOf()), (error: unknown) => isNoKey(error));
    assert.equal(rowCount(database), 0);
    assert.deepEqual(await unsealed.list('acme'), []);
    // A cipher whose key is unavailable is no key either.
    const lost: FindingCipher = {
      encrypt: async () => {
        throw new EventSecretError('EVENT_MASTER_LOST', 'event master is unavailable');
      },
      decrypt: async () => assert.fail('nothing to open'),
    };
    await assert.rejects(new DiscoverFindingStore(database, { cipher: lost }).upsert(upsertOf()), (error: unknown) =>
      isNoKey(error),
    );
    assert.equal(rowCount(database), 0);
  });
});

test('kept-live classifies discover_findings as workflow_test_cases is (replace)', () => {
  const cases = EVENTS_KEPT_LIVE.find((entry) => entry.table === 'workflow_test_cases');
  const findings = EVENTS_KEPT_LIVE.find((entry) => entry.table === 'discover_findings');
  assert.ok(cases !== undefined && findings !== undefined);
  assert.equal(findings.mode, 'replace');
  assert.equal(findings.mode, cases.mode);
  assert.equal(findings.where, undefined);
  assert.equal(cases.where, undefined);
});

test('the dismissed file is deleted at start, and a finding removed long ago with it', {
  skip: WINDOWS_SKIP,
}, async (t) => {
  const stateDir = await shortTempDir('aev-kept-start-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    await writeFile(
      join(configDir, 'config.json'),
      `${JSON.stringify({ ...emptyConfig(), tenants: { acme: { label: 'Acme', createdAt: '2026-11-23T00:00:00.000Z' } } })}\n`,
    );
    const path = join(stateDir, 'events', DISCOVER_DISMISSED_FILE);
    const opened = await openEventDatabase({ stateDir });
    // Removed long ago, before a stop: what is in its record is never read to delete it.
    opened.database
      .prepare(
        `INSERT INTO discover_findings (id, workspace, group_kind, group_key, fingerprint, first_found_at, found_at, mark,
           removed_at, made_rule_id, created_at, encrypted_record)
         VALUES ('fnd_00000000000000aa', 'acme', 'slack-conversation', ?, ?, 1, 1, 'new', 1, NULL, 1, X'00')`,
      )
      .run(PLACE_KEY, hex('fingerprint'));
    opened.close();
    await writeFile(
      path,
      `${JSON.stringify({ v: 1, workspaces: { acme: [{ fingerprint: hex('x'), at: '2026-11-22T00:00:00.000Z' }] } })}\n`,
      { mode: 0o600 },
    );
    let owner: Awaited<ReturnType<typeof startEventOwner>> | undefined;
    try {
      try {
        owner = await startEventOwner({ ...noRealHome(stateDir), stateDir, configDir, tickMs: 60_000 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EPERM') {
          t.skip('EPERM: the sandbox blocks the owner Unix listener');
          return;
        }
        throw error;
      }
      await assert.rejects(stat(path), { code: 'ENOENT' });
    } finally {
      await owner?.stop();
    }
    const after = await openEventDatabase({ stateDir });
    try {
      assert.equal(rowCount(after), 0);
    } finally {
      after.close();
    }
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
