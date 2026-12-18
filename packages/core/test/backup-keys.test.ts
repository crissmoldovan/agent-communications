import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { BACKUP_EVENT_MASTER_KEYS, eventMasterKeysKept, eventMasterKeysOf } from '../src/backup-keys.ts';
import { createBackup, listBackups } from '../src/backups.ts';
import { openCore } from '../src/core.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import { standInSystem } from './helpers/search.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * Each backup names the event master keys its event database is sealed under (design 2026-11-20-backups-before-updates
 * §2), so the event service keeps a retired one while a kept backup needs it. Made-up key ids in made-up databases,
 * every folder the test's own.
 */

const POSIX = process.platform === 'win32' ? { skip: 'Windows has no POSIX links' } : {};
const CURRENT = `evt_${'a'.repeat(24)}`;
const MID_ROTATION = `evt_${'b'.repeat(24)}`;
const MOVED_OFF = `evt_${'c'.repeat(24)}`;

/** An event database's key tables as the event service keeps them: one current key, two retired. */
function eventDatabase(path: string, rows: { current: string; counted?: string; free?: string }): void {
  mkdirSync(join(path, '..'), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec(
      'CREATE TABLE event_secret_masters (key_id TEXT PRIMARY KEY, secret_ref TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, retired_at INTEGER)',
    );
    db.exec(
      'CREATE TABLE nonce_counters (key_id TEXT NOT NULL REFERENCES event_secret_masters(key_id), table_name TEXT NOT NULL, invocations INTEGER NOT NULL, PRIMARY KEY (key_id, table_name))',
    );
    const master = db.prepare('INSERT INTO event_secret_masters VALUES (?, ?, ?, ?)');
    master.run(rows.current, `event-master:${rows.current}`, 3, null);
    db.prepare('INSERT INTO nonce_counters VALUES (?, ?, ?)').run(rows.current, 'source_scan_state', 4);
    // Retired, and its use counts still there: a rotation not yet finished, whose records may still be under it.
    if (rows.counted !== undefined) {
      master.run(rows.counted, `event-master:${rows.counted}`, 2, 3);
      db.prepare('INSERT INTO nonce_counters VALUES (?, ?, ?)').run(rows.counted, 'source_scan_state', 9);
    }
    // Retired once every record had moved off it: kept for an older backup, and needed by this one no more.
    if (rows.free !== undefined) master.run(rows.free, `event-master:${rows.free}`, 1, 2);
  } finally {
    db.close();
  }
}

function machine() {
  const home = tempDir('comms-backup-keys-');
  const env = {
    HOME: home,
    USERPROFILE: home,
    PATH: join(home, 'bin'),
    AGENT_COMMS_CONFIG_DIR: join(home, 'config'),
    AGENT_COMMS_DATA_DIR: join(home, 'data'),
    AGENT_COMMS_CLIENT_CLI_DIRS: '',
    AGENT_COMMS_UPDATE_CHECK: 'off',
    NO_COLOR: '1',
  };
  const core = openCore({ env, caller: CORE_CALLER });
  mkdirSync(core.paths.configDir, { recursive: true });
  const { system } = standInSystem('darwin');
  return { core, deps: { env, platform: 'darwin' as const, system } };
}

function backupFolder(dataDir: string, id: string, manifest: Record<string, unknown> | null): string {
  const folder = join(dataDir, 'backups', id);
  mkdirSync(folder, { recursive: true });
  if (manifest !== null)
    writeFileSync(join(folder, 'manifest.json'), `${JSON.stringify({ format: 1, id, ...manifest })}\n`);
  return folder;
}

test('backup create names, in its manifest only, the master keys its event database is sealed under', async () => {
  const { core, deps } = machine();
  eventDatabase(join(core.paths.stateDir, 'events', 'events.sqlite'), {
    current: CURRENT,
    counted: MID_ROTATION,
    free: MOVED_OFF,
  });
  const made = await createBackup(core, { reason: 'made-up' }, deps);
  const written = JSON.parse(readFileSync(join(made.path, 'manifest.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(written[BACKUP_EVENT_MASTER_KEYS], [CURRENT, MID_ROTATION]);
  // Nothing a person sees shows them.
  assert.equal(BACKUP_EVENT_MASTER_KEYS in made.manifest, false);
  const listed = await listBackups(core, 'darwin');
  assert.equal(BACKUP_EVENT_MASTER_KEYS in (listed.backups[0]?.manifest ?? {}), false);
  assert.deepEqual(
    [...((await eventMasterKeysKept(core.paths.dataDir)) as ReadonlySet<string>)],
    [CURRENT, MID_ROTATION],
  );
});

test('a backup with no event database names none', async () => {
  const { core, deps } = machine();
  mkdirSync(core.paths.stateDir, { recursive: true });
  writeFileSync(join(core.paths.stateDir, 'made-up.json'), '{}\n');
  const made = await createBackup(core, { reason: 'made-up' }, deps);
  const written = JSON.parse(readFileSync(join(made.path, 'manifest.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual(written[BACKUP_EVENT_MASTER_KEYS], []);
});

test('the kept backups need the keys their manifests name, and every key while one cannot be read', POSIX, async () => {
  const dataDir = join(tempDir('comms-backup-keys-kept-'), 'data');
  const none = await eventMasterKeysKept(dataDir);
  assert.ok(none !== 'all');
  assert.equal(none.size, 0, 'no backups folder: none needed');

  backupFolder(dataDir, '20261121T100000Z-0.37.0', { [BACKUP_EVENT_MASTER_KEYS]: [CURRENT] });
  backupFolder(dataDir, 'before-restore', { [BACKUP_EVENT_MASTER_KEYS]: [MOVED_OFF] });
  // An older backup, from before manifests named their keys: what its database copy is sealed under.
  const older = backupFolder(dataDir, '20261120T100000Z-0.36.0', {});
  eventDatabase(join(older, 'state', 'events', 'events.sqlite'), { current: MID_ROTATION });
  // A folder with no manifest is no backup a restore uses; a link is never followed; files beside them are not backups.
  backupFolder(dataDir, '.slot-next-0123abcd', null);
  const elsewhere = backupFolder(join(dataDir, '..', 'elsewhere'), 'linked', { [BACKUP_EVENT_MASTER_KEYS]: ['x'] });
  symlinkSync(elsewhere, join(dataDir, 'backups', '20261119T100000Z-0.35.0'));
  writeFileSync(join(dataDir, 'backups', '.last-restore.json'), '{}\n');
  const kept = await eventMasterKeysKept(dataDir);
  assert.ok(kept !== 'all');
  assert.deepEqual([...kept].sort(), [CURRENT, MID_ROTATION, MOVED_OFF]);

  // A backup being taken: what it holds is not known yet, so every retired key stays.
  mkdirSync(join(dataDir, 'backups', '.incomplete-20261121T110000Z-0.37.0'));
  assert.equal(await eventMasterKeysKept(dataDir), 'all');
});

test('an older backup whose database copy cannot be read keeps every key', async () => {
  const dataDir = join(tempDir('comms-backup-keys-unread-'), 'data');
  const older = backupFolder(dataDir, '20261120T100000Z-0.36.0', { [BACKUP_EVENT_MASTER_KEYS]: 'not a list' });
  mkdirSync(join(older, 'state', 'events'), { recursive: true });
  writeFileSync(join(older, 'state', 'events', 'events.sqlite'), 'not a database');
  assert.equal(await eventMasterKeysKept(dataDir), 'all');
  assert.equal(await eventMasterKeysOf(join(older, 'state', 'events', 'events.sqlite')), null);
  assert.deepEqual(await eventMasterKeysOf(join(older, 'state', 'events', 'absent.sqlite')), []);
});
