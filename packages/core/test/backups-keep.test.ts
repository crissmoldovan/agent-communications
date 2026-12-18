import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import {
  type BackupDeps,
  BEFORE_RESTORE,
  backupsFolder,
  createBackup,
  type EventServiceControl,
  listBackups,
  restoreBackup,
} from '../src/backups.ts';
import { type Core, openCore } from '../src/core.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import { standInSystem } from './helpers/search.ts';
import { tempDir } from './helpers/temp.ts';

/*
 * What a restore keeps (design 2026-11-20-backups-before-updates §4, the eighth review round): an undo never wipes what
 * was written since the restore without a copy, and is exact only when nothing changed; a database the backup does not
 * hold is never deleted; an undo reads the person's event settings from the before-restore copy; that copy is never
 * removed while nothing else holds its rows; the event service's keys stay where the live install keeps them; the app's
 * folders, the WhatsApp chat lists, a keychain install's secrets and the takes are never put back over what is live.
 * Every folder is the test's own — a temporary home with made-up contents — and the event service a stand-in.
 */

const POSIX = process.platform === 'win32' ? { skip: 'Windows has no POSIX file modes or links' } : {};
const APP = join('Library', 'Application Support', 'com.cueplusplus.agentcomms');
const INBOX_ID = 'ibx_0000000000000001';
const INBOX_REF = `gmail:refresh:${INBOX_ID}`;
const secretFile = (ref: string) => `${createHash('sha256').update(ref).digest('hex').slice(0, 32)}.json`;

const CONFIG = {
  version: 3,
  naming: 2,
  secrets: { store: 'file' },
  inboxes: {
    'acme/gmail': {
      id: INBOX_ID,
      provider: 'gmail',
      email: 'jo@example.com',
      identity: 'oidc',
      sub: '1001',
      client: 'default',
      tier: 'organize',
      contacts: true,
      grantedScopes: [],
      secretRef: INBOX_REF,
      internalDomains: [],
      createdAt: '2026-09-18T00:00:00.000Z',
    },
  },
  standingEpoch: 1,
  sendEpochs: { [INBOX_ID]: 1 },
};

interface Machine {
  home: string;
  core: Core;
  configDir: string;
  stateDir: string;
  secretsDir: string;
  dataDir: string;
  events: string;
  deps: BackupDeps;
}

function put(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
}

const read = (path: string) => readFileSync(path, 'utf8');

/** A stand-in event service that is not running: a restore stops and starts nothing. */
const stopped: EventServiceControl = {
  running: async () => false,
  stop: async () => undefined,
  start: async () => undefined,
};

/** A machine with made-up data, its event service a stand-in runtime that handles a restored database. */
function machine(): Machine {
  const home = tempDir('comms-backups-keep-');
  const configDir = join(home, 'config');
  const dataDir = join(home, 'data');
  const env = {
    HOME: home,
    USERPROFILE: home,
    PATH: join(home, 'bin'),
    AGENT_COMMS_CONFIG_DIR: configDir,
    AGENT_COMMS_DATA_DIR: dataDir,
    AGENT_COMMS_CLIENT_CLI_DIRS: '',
    AGENT_COMMS_UPDATE_CHECK: 'off',
    NO_COLOR: '1',
  };
  const core = openCore({ env, caller: CORE_CALLER });
  const { stateDir, secretsDir } = core.paths;
  put(join(configDir, 'config.json'), `${JSON.stringify(CONFIG, null, 2)}\n`);
  put(join(secretsDir, secretFile(INBOX_REF)), JSON.stringify({ ref: INBOX_REF, value: 'not-a-real-value' }));
  put(join(stateDir, 'slack', 'drafts', 'd1.json'), '{"text":"made up, before the backup"}\n');
  put(join(stateDir, 'events', 'secrets', 'master.json'), '{"made-up":"sealed"}');
  const dist = join(dataDir, 'runtime', '0.38.0-events-daemon', 'node_modules', '@agentcomms', 'events-daemon', 'dist');
  mkdirSync(join(dataDir, 'launch'), { recursive: true });
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dataDir, 'launch', 'events-daemon.current'), 'current=0.38.0-events-daemon\n');
  writeFileSync(
    join(dist, 'owner-made-up.mjs'),
    "const versions = 'events.restored-versions-kept';\nconst revocations = 'events.restored-revocations-kept';\n",
  );
  const { system } = standInSystem('darwin');
  return {
    home,
    core,
    configDir,
    stateDir,
    secretsDir,
    dataDir,
    events: join(stateDir, 'events', 'events.sqlite'),
    deps: { env, platform: 'darwin', system, service: stopped },
  };
}

/** The event database's person-only tables, as far as these tests need them, with `word` in each. */
function eventSettings(path: string, word: string, store: 'file' | 'keychain' | null = 'file'): void {
  mkdirSync(join(path, '..'), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    db.exec(
      'CREATE TABLE IF NOT EXISTS agent_session_settings (singleton INTEGER PRIMARY KEY, allowed_folders TEXT NOT NULL)',
    );
    db.exec('CREATE TABLE IF NOT EXISTS event_secret_masters (key_id TEXT PRIMARY KEY, secret_ref TEXT NOT NULL)');
    db.exec('CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL)');
    db.prepare('INSERT OR REPLACE INTO agent_session_settings VALUES (1, ?)').run(`["/example/home/jo/${word}"]`);
    db.prepare('INSERT OR REPLACE INTO event_secret_masters VALUES (?, ?)').run(`evt_${word}`, `event-secret:${word}`);
    db.prepare('INSERT OR REPLACE INTO projects VALUES (?, ?)').run(`project-${word}`, word);
    if (store !== null) {
      db.prepare(
        "INSERT INTO meta (key, value) VALUES ('event_secret_store', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      ).run(store);
    }
  } finally {
    db.close();
  }
}

function folders(path: string): string[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (
      db.prepare('SELECT allowed_folders FROM agent_session_settings').all() as { allowed_folders: string }[]
    ).map((row) => row.allowed_folders);
  } finally {
    db.close();
  }
}

function selector(path: string): string | null {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'event_secret_store'").get() as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  } finally {
    db.close();
  }
}

/** Every file under `dir`, by its full path. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** What the event service does as it starts after a restore: the note taken up, the restore's mark cleared. */
function serviceStarted(m: Machine): void {
  rmSync(join(m.stateDir, 'events', 'disable-on-start.json'), { force: true });
  const db = new DatabaseSync(m.events);
  try {
    db.exec("DELETE FROM meta WHERE key = 'restored_by'");
  } finally {
    db.close();
  }
}

function note(m: Machine): { kept: { tables: Record<string, { rows: unknown[][] }> } | null } {
  return JSON.parse(read(join(m.stateDir, 'events', 'disable-on-start.json')));
}

const at = (second: number) => () => new Date(Date.UTC(2026, 10, 21, 9, 0, second));

test(
  'an undo while the restore waits never wipes what was written since: it keeps a copy, and is a restore like any other once anything changed',
  POSIX,
  async () => {
    const m = machine();
    eventSettings(m.events, 'backup-day');
    const backup = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
    await restoreBackup(m.core, backup.id, {}, { ...m.deps, now: at(2) });
    assert.ok(existsSync(join(m.stateDir, 'events', 'disable-on-start.json')), 'the restore’s note waits');
    // Days of ordinary use with the event service off: a draft, an activity line — the CLI and the MCP servers write.
    put(join(m.stateDir, 'slack', 'drafts', 'd2.json'), '{"text":"made up, written after the restore"}\n');
    put(join(m.stateDir, 'activity', '2026-11-25.jsonl'), '{"at":"2026-11-25T10:00:00.000Z","made":"up"}\n');
    const undo = await restoreBackup(m.core, BEFORE_RESTORE, {}, { ...m.deps, now: at(3) });
    assert.equal(undo.undidPending, false, 'not exact: something changed since the restore');
    assert.equal(undo.undo, 'restore');
    assert.ok(undo.changedSinceRestore.includes('state/slack/drafts/d2.json (new)'), undo.changedSinceRestore.join());
    assert.ok(undo.changedSinceRestore.includes('state/activity/2026-11-25.jsonl (new)'));
    assert.equal(undo.collection, 'off', 'switched off, as any restore');
    // What it put aside is kept, whole, as the before-restore copy.
    const kept = filesUnder(join(backupsFolder(m.dataDir), BEFORE_RESTORE));
    assert.ok(
      kept.some((path) => path.endsWith(join('slack', 'drafts', 'd2.json'))),
      'the draft written since is kept',
    );
    assert.ok(
      kept.some((path) => path.endsWith(join('activity', '2026-11-25.jsonl'))),
      'and the activity line',
    );
    const list = await listBackups(m.core, 'darwin');
    assert.equal(list.beforeRestore?.manifest?.beforeRestoreOf, BEFORE_RESTORE);
  },
);

test(
  'an exact undo still keeps what it puts aside: the before-restore copy takes what the restore had put back',
  POSIX,
  async () => {
    const m = machine();
    eventSettings(m.events, 'live-day');
    const backup = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
    eventSettings(m.events, 'later-day');
    await restoreBackup(m.core, backup.id, {}, { ...m.deps, now: at(2) });
    const undo = await restoreBackup(m.core, BEFORE_RESTORE, {}, { ...m.deps, now: at(3) });
    assert.equal(undo.undidPending, true, 'nothing changed since the restore, measured file by file');
    assert.equal(undo.undo, 'exact');
    assert.deepEqual(undo.changedSinceRestore, []);
    assert.deepEqual(folders(m.events), ['["/example/home/jo/later-day"]'], 'what was there, exactly');
    const list = await listBackups(m.core, 'darwin');
    assert.equal(list.beforeRestore?.manifest?.beforeRestoreOf, BEFORE_RESTORE, 'a copy of what it put aside');
    assert.equal(list.beforeRestore?.manifest?.createdAt, '2026-11-21T09:00:03.000Z');
    assert.deepEqual(folders(join(String(list.beforeRestore?.path), 'state', 'events', 'events.sqlite')), [
      '["/example/home/jo/live-day"]',
    ]);
    assert.ok(!existsSync(join(backupsFolder(m.dataDir), '.last-restore-written.json')), 'its record goes with it');
  },
);

test(
  'a backup with no event database leaves yours as it is, and the undo after loses none of your settings',
  POSIX,
  async () => {
    const m = machine();
    // A backup from before the event service was used: no event database in it.
    const old = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
    // The person sets events up since: their own settings, a key slot.
    eventSettings(m.events, 'the-persons-own');
    const restored = await restoreBackup(m.core, old.id, {}, { ...m.deps, now: at(2) });
    assert.ok(existsSync(m.events), 'the live event database is never deleted for a backup that holds none');
    assert.deepEqual(folders(m.events), ['["/example/home/jo/the-persons-own"]']);
    assert.ok(restored.keptDatabases.includes('state/events/events.sqlite'), restored.keptDatabases.join());
    assert.equal(restored.collection, 'unchanged', 'nothing was put back to switch off');
    assert.ok(!existsSync(join(m.stateDir, 'events', 'disable-on-start.json')));
    // The undo the result offers: the person's own rows go nowhere.
    const undo = await restoreBackup(m.core, BEFORE_RESTORE, {}, { ...m.deps, now: at(3) });
    assert.equal(undo.eventSettings, 'before-restore');
    assert.match(JSON.stringify(note(m).kept?.tables.agent_session_settings?.rows), /the-persons-own/);
    assert.deepEqual(folders(m.events), ['["/example/home/jo/the-persons-own"]']);
  },
);

test('a backup with no Search database leaves yours as it is', POSIX, async () => {
  const m = machine();
  put(join(m.stateDir, 'search', 'key-id'), 'fake-key-id-0001\n');
  const old = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
  const live = new DatabaseSync(join(m.stateDir, 'search', 'search.sqlite'));
  live.exec("CREATE TABLE rows (word TEXT); INSERT INTO rows VALUES ('kept')");
  live.close();
  const restored = await restoreBackup(m.core, old.id, {}, { ...m.deps, now: at(2) });
  assert.ok(existsSync(join(m.stateDir, 'search', 'search.sqlite')), 'never deleted');
  assert.ok(restored.keptDatabases.includes('search/search.sqlite'), restored.keptDatabases.join());
});

test(
  'an undo takes your event settings from the before-restore copy, never from a database made after the restore',
  POSIX,
  async () => {
    const m = machine();
    eventSettings(m.events, 'backup-day');
    const backup = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
    eventSettings(m.events, 'mine');
    await restoreBackup(m.core, backup.id, {}, { ...m.deps, now: at(2) });
    serviceStarted(m);
    // The event database goes, and a fresh one is made after the restore: its tables there, nothing in them.
    rmSync(m.events);
    const fresh = new DatabaseSync(m.events);
    fresh.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    fresh.exec('CREATE TABLE agent_session_settings (singleton INTEGER PRIMARY KEY, allowed_folders TEXT NOT NULL)');
    fresh.exec('CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL)');
    fresh.close();
    const undo = await restoreBackup(m.core, BEFORE_RESTORE, {}, { ...m.deps, now: at(3) });
    assert.equal(undo.eventSettings, 'before-restore');
    const kept = note(m).kept;
    assert.match(JSON.stringify(kept?.tables.agent_session_settings?.rows), /\/example\/home\/jo\/mine/);
    assert.match(JSON.stringify(kept?.tables.projects?.rows), /project-mine/);
  },
);

test(
  'restoring the copy an exact undo put aside keeps your live settings: that copy holds the backup’s, not yours',
  POSIX,
  async () => {
    const m = machine();
    eventSettings(m.events, 'backup-day');
    const backup = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
    eventSettings(m.events, 'mine');
    await restoreBackup(m.core, backup.id, {}, { ...m.deps, now: at(2) });
    const undo = await restoreBackup(m.core, BEFORE_RESTORE, {}, { ...m.deps, now: at(3) });
    assert.equal(undo.undo, 'exact');
    // The before-restore copy now holds what the restore had put back: the backup's database, never run.
    const again = await restoreBackup(m.core, BEFORE_RESTORE, {}, { ...m.deps, now: at(4) });
    assert.equal(again.eventSettings, 'live');
    assert.match(JSON.stringify(note(m).kept?.tables.agent_session_settings?.rows), /\/example\/home\/jo\/mine/);
  },
);

test(
  'a before-restore copy whose event settings nothing else holds is kept aside, recoverable, never removed',
  POSIX,
  async () => {
    const m = machine();
    eventSettings(m.events, 'backup-day');
    const backup = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
    eventSettings(m.events, 'only-here');
    await restoreBackup(m.core, backup.id, {}, { ...m.deps, now: at(2) });
    serviceStarted(m);
    // Since, the event database was made afresh: nothing of what the before-restore copy holds is in it.
    rmSync(m.events);
    eventSettings(m.events, 'fresh');
    const again = await restoreBackup(m.core, backup.id, {}, { ...m.deps, now: at(3) });
    assert.match(String(again.slotKeptAside), /^\.slot-prev-[0-9a-f]{8}$/);
    const list = await listBackups(m.core, 'darwin');
    const aside = list.recoverable.find((copy) => copy.id === again.slotKeptAside);
    assert.ok(aside !== undefined, 'listed as recoverable');
    assert.match(
      JSON.stringify(folders(join(String(aside?.path), 'state', 'events', 'events.sqlite'))),
      /only-here/,
      'it holds the only copy of those rows',
    );
  },
);

test('a before-restore copy that the database here continues is replaced as before', POSIX, async () => {
  const m = machine();
  eventSettings(m.events, 'backup-day');
  const backup = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
  eventSettings(m.events, 'mine');
  await restoreBackup(m.core, backup.id, {}, { ...m.deps, now: at(2) });
  serviceStarted(m);
  const again = await restoreBackup(m.core, backup.id, {}, { ...m.deps, now: at(3) });
  assert.equal(again.slotKeptAside, null);
  assert.deepEqual((await listBackups(m.core, 'darwin')).recoverable, []);
});

test(
  'the event service’s keys stay where the live install keeps them: a restore never takes the backup’s store',
  POSIX,
  async () => {
    for (const live of ['keychain', null] as const) {
      const m = machine();
      eventSettings(m.events, 'backup-day', 'file');
      const backup = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
      rmSync(m.events);
      eventSettings(m.events, 'live-day', live);
      await restoreBackup(m.core, backup.id, {}, { ...m.deps, now: at(2) });
      assert.equal(selector(m.events), live, `live: ${live}`);
      assert.deepEqual(folders(m.events), ['["/example/home/jo/backup-day"]'], 'the backup’s database is back');
    }
  },
);

test(
  '--settings never puts back the app’s settings.json: its folders decide which code and state run',
  POSIX,
  async () => {
    const m = machine();
    put(join(m.home, APP, 'settings.json'), '{"folders":{"config":"/example/elsewhere/config"}}\n');
    const backup = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
    rmSync(join(m.home, APP, 'settings.json'));
    const result = await restoreBackup(m.core, backup.id, { settings: true }, { ...m.deps, now: at(2) });
    assert.ok(!existsSync(join(m.home, APP, 'settings.json')), 'not written: the app runs from the folders it has');
    assert.ok(!result.settingsRepaired.includes('app/settings.json'));
    assert.ok(
      result.settingsLeft.some((line) => line.startsWith('app/settings.json (')),
      result.settingsLeft.join('; '),
    );
  },
);

test(
  '--settings keeps the live WhatsApp chat lists: one that does not read hides every chat, and stays',
  POSIX,
  async () => {
    const m = machine();
    const lists = join(m.configDir, 'whatsapp-chats.json');
    put(lists, `${JSON.stringify({ version: 1, accounts: {} })}\n`);
    const backup = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
    writeFileSync(lists, '{"version": 1, "accounts":');
    const result = await restoreBackup(m.core, backup.id, { settings: true }, { ...m.deps, now: at(2) });
    assert.equal(read(lists), '{"version": 1, "accounts":', 'the live lists, as they are');
    assert.ok(!result.settingsRepaired.includes('config/whatsapp-chats.json'));
  },
);

test(
  '--settings writes no secret as a plain file when the live install keeps its secrets in the Keychain, and says so',
  POSIX,
  async () => {
    const m = machine();
    const backup = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
    writeFileSync(
      join(m.configDir, 'config.json'),
      `${JSON.stringify({ ...CONFIG, secrets: { store: 'keychain' } }, null, 2)}\n`,
    );
    rmSync(join(m.secretsDir, secretFile(INBOX_REF)));
    const result = await restoreBackup(m.core, backup.id, { settings: true }, { ...m.deps, now: at(2) });
    assert.ok(!existsSync(join(m.secretsDir, secretFile(INBOX_REF))), 'no secret on disk');
    assert.ok(!result.settingsRepaired.some((path) => path.startsWith('secrets/')));
    assert.ok(
      result.settingsLeft.some(
        (line) => line.startsWith(`secrets/${secretFile(INBOX_REF)} (`) && /Keychain/.test(line),
      ),
      result.settingsLeft.join('; '),
    );
  },
);

test('a take ended since the backup stays ended, and one made since stays', POSIX, async () => {
  const m = machine();
  const ended = join(m.stateDir, 'takes', 'acct_A', 'take-1.json');
  put(ended, '{"state":"taken"}\n');
  const backup = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
  writeFileSync(ended, '{"state":"done"}\n');
  const made = join(m.stateDir, 'takes', 'acct_A', 'take-2.json');
  put(made, '{"state":"taken"}\n');
  const result = await restoreBackup(m.core, backup.id, {}, { ...m.deps, now: at(2) });
  assert.equal(read(ended), '{"state":"done"}\n');
  assert.equal(read(made), '{"state":"taken"}\n');
  assert.ok(result.keptLive.includes('takes'));
});
