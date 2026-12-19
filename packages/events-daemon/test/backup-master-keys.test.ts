import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { eventMasterKeysKept, FileSecretStore, type SecretStore } from '@agentcomms/core';
import { createBackup, withBackupsDeleted } from '../../core/src/backups.ts';
import type { Core } from '../../core/src/core.ts';
import { EventControlClient } from '../src/control/client.ts';
import { HumanSecret } from '../src/domain/human-secret.ts';
import { B3SecretControl } from '../src/runtime/b3-secret-control.ts';
import { runEventOwner } from '../src/runtime/owner.ts';
import { eventPaths } from '../src/runtime/paths.ts';
import { WriterQuiescer } from '../src/runtime/writer-quiescer.ts';
import { packedRecordKeyId } from '../src/store/crypto.ts';
import { openEventDatabase } from '../src/store/database.ts';
import { openEventSecretStore, selectEventSecretStore } from '../src/store/event-secrets.ts';
import { EventRecordCipher } from '../src/store/records.ts';
import { emptyConfigDir } from './support/config-dir.ts';
import { shortTempDir, WINDOWS_SKIP } from './support/short-temp.ts';
import { MemorySecretStore, openWithFileSecrets } from './support/stand-ins.ts';
import { noRealHome } from './support/temp-home.ts';

/*
 * A key rotation keeps the master key it retires while a kept backup was taken under it (design
 * 2026-11-20-backups-before-updates §2): the backup's sealed rows still open with it, it never seals again, and it goes
 * once no kept backup needs it — pruned, or Delete everything. A key no backup needs goes at the rotation, as before.
 * Every folder is the test's own, under a temporary home; the master keys live in an in-memory store, as the keychain
 * keeps them by default: outside every backup.
 */

interface Machine {
  readonly home: string;
  readonly core: Pick<Core, 'paths'>;
  readonly store: MemorySecretStore;
}

async function machine(): Promise<Machine> {
  const home = await mkdtemp(join(tmpdir(), 'aev-backup-keys-'));
  const paths = {
    configDir: join(home, 'config'),
    stateDir: join(home, 'state'),
    secretsDir: join(home, 'secrets'),
    dataDir: join(home, 'data'),
    downloadsDir: join(home, 'downloads'),
  };
  mkdirSync(paths.configDir, { recursive: true });
  return { home, core: { paths }, store: new MemorySecretStore('file') };
}

/** A backup as `backup create` takes it, on a stand-in platform with no Time Machine to ask. */
function backup(m: Machine) {
  return createBackup(
    m.core,
    { reason: 'made-up test backup' },
    {
      env: { HOME: m.home, USERPROFILE: m.home },
      platform: 'linux',
      system: { platform: 'linux', run: async () => ({ code: 0, stdout: '' }) },
    },
  );
}

/** The event service's database, its secret store and cipher, as the owner opens them, reading this machine's backups. */
async function open(m: Machine, stateDir = m.core.paths.stateDir) {
  const opened = await openEventDatabase({ stateDir });
  await selectEventSecretStore(opened.database, 'file');
  const secrets = await openEventSecretStore({
    database: opened.database,
    paths: opened.paths,
    configDir: m.core.paths.configDir,
    stores: { file: m.store as SecretStore as never },
    backupsNeed: () => eventMasterKeysKept(m.core.paths.dataDir),
  });
  const quiescer = new WriterQuiescer();
  const cipher = new EventRecordCipher(opened.database, secrets, quiescer);
  const control = new B3SecretControl({ database: opened.database, paths: opened.paths, secrets, cipher, quiescer });
  return { opened, secrets, quiescer, cipher, control };
}

const cursor = (id: string) => ({
  table: 'source_scan_state',
  column: 'encryptedRecord',
  key: [{ type: 'text' as const, value: id }],
});

async function sealCursor(o: Awaited<ReturnType<typeof open>>, id: string, text: string): Promise<void> {
  const sealed = await o.cipher.encrypt(cursor(id), Buffer.from(text));
  o.opened.database
    .prepare(
      'INSERT INTO source_scan_state (id, source, account_id, cursor_scope, encrypted_record, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, 'gmail', 'acct-made-up', id, sealed, 1);
}

/** A key rotation as the person makes one: the AI provider's key replaced, which rotates the master key. */
async function rotateByKeyChange(o: Awaited<ReturnType<typeof open>>, key: string): Promise<void> {
  await o.control.providerKeySet({ provider: 'openrouter', hidden: HumanSecret.fromTrustedInput(key) });
}

function masters(o: Awaited<ReturnType<typeof open>>): Array<{ key_id: string; retired: number }> {
  return o.opened.database
    .prepare('SELECT key_id, retired_at IS NOT NULL AS retired FROM event_secret_masters ORDER BY created_at')
    .all() as Array<{ key_id: string; retired: number }>;
}

/** The backup's own event database, opened in a folder of its own with the live key store: what a restore would read. */
async function readBackupCursor(m: Machine, backupPath: string, id: string): Promise<string> {
  const scratch = await mkdtemp(join(m.home, 'scratch-'));
  mkdirSync(join(scratch, 'events'), { recursive: true, mode: 0o700 });
  copyFileSync(join(backupPath, 'state', 'events', 'events.sqlite'), join(scratch, 'events', 'events.sqlite'));
  chmodSync(join(scratch, 'events', 'events.sqlite'), 0o600);
  const o = await open(m, scratch);
  try {
    const row = o.opened.database.prepare('SELECT encrypted_record FROM source_scan_state WHERE id = ?').get(id) as {
      encrypted_record: Uint8Array;
    };
    return (await o.cipher.decrypt(cursor(id), row.encrypted_record)).toString('utf8');
  } finally {
    o.opened.close();
  }
}

test('a key rotation after a backup keeps the retired master key, so the backup’s sealed rows still open', {
  skip: WINDOWS_SKIP,
}, async () => {
  const m = await machine();
  try {
    let o = await open(m);
    await sealCursor(o, 'cursor-1', 'made-up cursor, in the backup');
    await rotateByKeyChange(o, 'made-up-key-one');
    const before = (await o.secrets.currentMaster()).keyId;
    o.opened.close();

    const made = await backup(m);
    const manifest = JSON.parse(readFileSync(join(made.path, 'manifest.json'), 'utf8')) as Record<string, unknown>;
    assert.deepEqual(manifest.eventMasterKeys, [before], 'the backup names the master key it was taken under');
    assert.equal('eventMasterKeys' in made.manifest, false, 'backup create shows nothing new');

    o = await open(m);
    await rotateByKeyChange(o, 'made-up-key-two');
    const after = (await o.secrets.currentMaster()).keyId;
    assert.notEqual(after, before, 'the key change rotated the master key');
    assert.deepEqual(
      masters(o).map((row) => [row.key_id, row.retired]),
      [
        [before, 1],
        [after, 0],
      ],
      'the retired master key is kept, retired, while the backup needs it',
    );
    assert.notEqual(await m.store.get(`event-master:${before}`), null, 'its key is still in the store');
    o.opened.close();

    assert.equal(await readBackupCursor(m, made.path, 'cursor-1'), 'made-up cursor, in the backup');
  } finally {
    await rm(m.home, { recursive: true, force: true });
  }
});

test('once the backup is pruned, or Delete everything removes the backups, the retired master key is deleted', {
  skip: WINDOWS_SKIP,
}, async () => {
  const m = await machine();
  try {
    let o = await open(m);
    await sealCursor(o, 'cursor-1', 'made-up cursor');
    await rotateByKeyChange(o, 'made-up-key-one');
    const kept = (await o.secrets.currentMaster()).keyId;
    o.opened.close();
    const first = await backup(m);

    o = await open(m);
    await rotateByKeyChange(o, 'made-up-key-two');
    // A sweep while the backup is kept leaves it as it is.
    const early = await o.quiescer.withExclusive(() =>
      o.secrets.sweepRetiredMasters({ cipher: o.cipher, quiescer: o.quiescer }),
    );
    assert.deepEqual(early.destroyed, []);
    assert.deepEqual(early.kept, [kept]);
    o.opened.close();

    // Three more backups: the first is pruned. None of them names the retired key: every record moved off it.
    const later = [await backup(m), await backup(m), await backup(m)];
    assert.deepEqual(later[2]?.removed, [first.id], 'the first backup was pruned');
    for (const made of later) {
      const manifest = JSON.parse(readFileSync(join(made.path, 'manifest.json'), 'utf8')) as Record<string, unknown>;
      assert.equal((manifest.eventMasterKeys as string[]).includes(kept), false);
    }

    o = await open(m);
    const swept = await o.quiescer.withExclusive(() =>
      o.secrets.sweepRetiredMasters({ cipher: o.cipher, quiescer: o.quiescer }),
    );
    assert.deepEqual(swept.destroyed, [kept], 'no kept backup needs it: it is deleted');
    assert.equal(await m.store.get(`event-master:${kept}`), null);
    assert.equal(
      masters(o).some((row) => row.key_id === kept),
      false,
    );

    // Another rotation keeps its retired key for the three backups; Delete everything removes them, and then it goes.
    const current = (await o.secrets.currentMaster()).keyId;
    await rotateByKeyChange(o, 'made-up-key-three');
    assert.notEqual(await m.store.get(`event-master:${current}`), null, 'kept for the three backups');
    await withBackupsDeleted(m.core.paths.dataDir, async () => undefined);
    const gone = await o.quiescer.withExclusive(() =>
      o.secrets.sweepRetiredMasters({ cipher: o.cipher, quiescer: o.quiescer }),
    );
    assert.deepEqual(gone.destroyed, [current]);
    assert.equal(await m.store.get(`event-master:${current}`), null);
    assert.equal(await readCursor(o, 'cursor-1'), 'made-up cursor', 'the live rows read under the current key');
    o.opened.close();
  } finally {
    await rm(m.home, { recursive: true, force: true });
  }
});

async function readCursor(o: Awaited<ReturnType<typeof open>>, id: string): Promise<string> {
  const row = o.opened.database.prepare('SELECT encrypted_record FROM source_scan_state WHERE id = ?').get(id) as {
    encrypted_record: Uint8Array;
  };
  return (await o.cipher.decrypt(cursor(id), row.encrypted_record)).toString('utf8');
}

test('a retired master key no backup needs is deleted at the rotation, as before', { skip: WINDOWS_SKIP }, async () => {
  const m = await machine();
  try {
    const o = await open(m);
    try {
      await sealCursor(o, 'cursor-1', 'made-up cursor');
      await rotateByKeyChange(o, 'made-up-key-one');
      const retired = (await o.secrets.currentMaster()).keyId;
      await rotateByKeyChange(o, 'made-up-key-two');
      assert.equal(await m.store.get(`event-master:${retired}`), null, 'no backup: the retired key is deleted');
      assert.deepEqual(
        masters(o).map((row) => row.retired),
        [0],
      );
      assert.equal(await readCursor(o, 'cursor-1'), 'made-up cursor');
    } finally {
      o.opened.close();
    }
  } finally {
    await rm(m.home, { recursive: true, force: true });
  }
});

test('a retired master key a live record is still sealed under is kept by the sweep, with no backup at all', {
  skip: WINDOWS_SKIP,
}, async () => {
  const m = await machine();
  try {
    const o = await open(m);
    try {
      await sealCursor(o, 'cursor-1', 'made-up cursor');
      // A new master with nothing moved over to it, as a restore's start makes one.
      const old = (await o.secrets.currentMaster()).keyId;
      await o.secrets.rotateMaster();
      const swept = await o.quiescer.withExclusive(() =>
        o.secrets.sweepRetiredMasters({ cipher: o.cipher, quiescer: o.quiescer }),
      );
      assert.deepEqual(swept, { destroyed: [], kept: [old], failed: [] });
      assert.equal(await readCursor(o, 'cursor-1'), 'made-up cursor');
    } finally {
      o.opened.close();
    }
  } finally {
    await rm(m.home, { recursive: true, force: true });
  }
});

test('the live service never seals with a retired master key, only opens with it', { skip: WINDOWS_SKIP }, async () => {
  const m = await machine();
  try {
    let o = await open(m);
    await sealCursor(o, 'cursor-1', 'made-up cursor');
    await rotateByKeyChange(o, 'made-up-key-one');
    const retired = (await o.secrets.currentMaster()).keyId;
    o.opened.close();
    await backup(m);
    o = await open(m);
    try {
      await rotateByKeyChange(o, 'made-up-key-two');
      const current = (await o.secrets.currentMaster()).keyId;
      // Even a retired row that reads as the newest — as a restore's merge can leave one — is never the one to seal.
      o.opened.database
        .prepare('UPDATE event_secret_masters SET created_at = ? WHERE key_id = ?')
        .run(Date.now() + 86_400_000, retired);
      await sealCursor(o, 'cursor-2', 'made-up cursor, after the rotation');
      for (const id of ['cursor-1', 'cursor-2']) {
        const row = o.opened.database
          .prepare('SELECT encrypted_record FROM source_scan_state WHERE id = ?')
          .get(id) as {
          encrypted_record: Uint8Array;
        };
        assert.equal(packedRecordKeyId(row.encrypted_record), current, `${id} is sealed under the current key`);
      }
      assert.equal((await o.secrets.currentMaster()).keyId, current);
      // It still opens what was sealed under it.
      assert.equal((await o.secrets.master(retired)).byteLength, 32);
    } finally {
      o.opened.close();
    }
  } finally {
    await rm(m.home, { recursive: true, force: true });
  }
});

async function untilAnswering(client: EventControlClient): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      await client.request('status');
      return;
    } catch {
      if (Date.now() > deadline) assert.fail('the owner did not answer its control socket within 60 s');
      await delay(25);
    }
  }
}

test('the event service deletes, as it starts and while it runs, the retired master keys no kept backup needs', {
  skip: WINDOWS_SKIP,
}, async () => {
  const stateDir = await shortTempDir('aev-backup-keys-owner-');
  try {
    const configDir = await emptyConfigDir(stateDir);
    const dataDir = join(stateDir, 'data');
    // Three master keys, the first two retired; the backup kept here was taken under the first.
    const prepared = await openWithFileSecrets({ stateDir });
    let ids: string[];
    try {
      const secrets = await openEventSecretStore({ database: prepared.database, paths: prepared.paths, configDir });
      const first = (await secrets.currentMaster()).keyId;
      const second = (await secrets.rotateMaster()).keyId;
      const third = (await secrets.rotateMaster()).keyId;
      ids = [first, second, third];
    } finally {
      prepared.close();
    }
    const [first, second, third] = ids as [string, string, string];
    const kept = join(dataDir, 'backups', '20261121T120000Z-0.37.0');
    mkdirSync(kept, { recursive: true });
    writeFileSync(
      join(kept, 'manifest.json'),
      `${JSON.stringify({ format: 1, id: '20261121T120000Z-0.37.0', eventMasterKeys: [first] })}\n`,
    );
    const keys = new FileSecretStore(eventPaths(stateDir).secretsDir);
    const present = async (id: string) => (await keys.get(`event-master:${id}`)) !== null;
    assert.deepEqual([await present(first), await present(second), await present(third)], [true, true, true]);

    const running = runEventOwner({ ...noRealHome(stateDir), stateDir, configDir, dataDir, retiredMasterSweepMs: 50 });
    const client = new EventControlClient({ stateDir, clientName: 'events-daemon-backup-keys-test' });
    try {
      await untilAnswering(client);
      assert.deepEqual(
        [await present(first), await present(second), await present(third)],
        [true, false, true],
        'as it starts: the retired key no backup needs is gone, the one the backup needs is kept',
      );
      // The backup goes — as a fourth one prunes it — and the running service lets its key go within a sweep.
      await rm(kept, { recursive: true, force: true });
      const deadline = Date.now() + 30_000;
      while (await present(first)) {
        if (Date.now() > deadline) assert.fail('the running service did not delete the retired key within 30 s');
        await delay(50);
      }
      assert.equal(await present(third), true, 'the current key stays');
    } finally {
      await client.request('stop').catch(() => undefined);
      await running.catch(() => undefined);
    }
    const database = new DatabaseSync(eventPaths(stateDir).database, { readOnly: true });
    try {
      assert.deepEqual(
        database
          .prepare('SELECT key_id FROM event_secret_masters')
          .all()
          .map((row) => (row as { key_id: string }).key_id),
        [third],
      );
    } finally {
      database.close();
    }
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
