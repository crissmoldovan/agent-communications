import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import {
  type BackupDeps,
  type BackupManifest,
  BEFORE_RESTORE,
  backupsFolder,
  createBackup,
  type EventServiceControl,
  eventServiceControl,
  listBackups,
  readBackupFailure,
  refuseWhileRestoreNotePending,
  restoreBackup,
  restoreNotePending,
} from '../src/backups.ts';
import { type Core, openCore } from '../src/core.ts';
import type { DesktopOrigin } from '../src/desktop-origin.ts';
import { CommsError } from '../src/errors.ts';
import { CORE_CALLER } from '../src/handoffs.ts';
import { MCP_SERVER_MARKER } from '../src/mcp-marker.ts';
import { doctor } from '../src/operations/maintenance.ts';
import { updateRollbackChange } from '../src/operations/update-rollback.ts';
import { VERSION } from '../src/version.ts';
import { runMain } from './helpers/main-in-process.ts';
import { MemorySecrets, searchMachine, standInSystem } from './helpers/search.ts';
import { tempDir } from './helpers/temp.ts';

/** New in 0.38 and built on macOS: Search’s index folder is not made there. Windows follows after 0.38. */
const WINDOWS_LATER =
  process.platform === 'win32' && 'new in 0.38, Windows after it: Search’s index folder is not made there.';

/*
 * Backups before updates (design 2026-11-20-backups-before-updates): what a backup holds and how it is kept; a restore,
 * which puts back data and never loosens or re-arms anything (§4); what it refuses; the commands being the person's
 * alone; and Search's Delete everything taking the backups with it. Every folder is the test's own — a temporary home,
 * config, state, data and secrets — with made-up contents: the secrets are fake files, the approvals and records
 * stand-ins by name, tmutil a stand-in, and the event service a stand-in that records what it was asked.
 */

const POSIX = process.platform === 'win32' ? { skip: 'Windows has no POSIX file modes or links' } : {};
const APP = join('Library', 'Application Support', 'com.cueplusplus.agentcomms');
const SEND = 'ap_0000000000000000000000000A';
const STANDING = 'ap_0000000000000000000000000B';
const LATER = 'ap_0000000000000000000000000C';
const INBOX_ID = 'ibx_0000000000000001';
const INBOX_REF = `gmail:refresh:${INBOX_ID}`;
/** A connection the configuration named at the backup and no longer does. */
const GONE_REF = 'slack:token:made-up-gone';
/** A secret file's name, as the file secret store makes it from its ref. */
const secretFile = (ref: string) => `${createHash('sha256').update(ref).digest('hex').slice(0, 32)}.json`;
const SEALED = secretFile(INBOX_REF);
/** A made-up token queued for revocation, as config.json keeps one. */
const revocation = (ref: string) => ({
  ref,
  store: 'file',
  platform: 'slack',
  workspace: 'T0MADEUP',
  createdAt: '2026-11-19T10:00:00.000Z',
  tokens: { access: { status: 'pending', deadline: '2026-11-26T10:00:00.000Z' } },
});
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
  env: Record<string, string>;
  core: Core;
  configDir: string;
  stateDir: string;
  secretsDir: string;
  dataDir: string;
  /** Outside every Agent Comms folder: where the test's links point. */
  elsewhere: string;
  /** The event service's database, held open by a writer whose rows are still only in its WAL. */
  events: DatabaseSync;
  /** Search's database, open the same way. */
  search: DatabaseSync;
  deps: BackupDeps;
  calls: { program: string; args: readonly string[] }[];
}

function wal(path: string, rows: readonly string[]): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  // Nothing moves into the main file: a copy of that file alone would hold none of the rows.
  db.exec('PRAGMA wal_autocheckpoint = 0');
  db.exec('CREATE TABLE IF NOT EXISTS rows (word TEXT)');
  for (const row of rows) db.prepare('INSERT INTO rows (word) VALUES (?)').run(row);
  return db;
}

function words(path: string): string[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (db.prepare('SELECT word FROM rows ORDER BY rowid').all() as { word: string }[]).map((row) => row.word);
  } finally {
    db.close();
  }
}

function put(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
}

const read = (path: string) => readFileSync(path, 'utf8');

/**
 * A machine as the default layout has it — state and secrets inside the config folder — with something in every part.
 */
function machine(): Machine {
  const home = tempDir('comms-backups-');
  const configDir = join(home, 'config');
  const dataDir = join(home, 'data');
  const elsewhere = join(home, 'elsewhere');
  mkdirSync(elsewhere);
  const env = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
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
  put(join(configDir, 'compose', 'acme.md'), 'Write plainly.\n');
  put(join(configDir, 'profiles', 'acme.json'), '{"word":"acme"}\n');
  put(join(configDir, '.whatsapp-chats.lock'), '{"pid":1}');
  put(join(secretsDir, SEALED), JSON.stringify({ ref: INBOX_REF, value: 'not-a-real-value' }));
  put(join(secretsDir, secretFile(GONE_REF)), JSON.stringify({ ref: GONE_REF, value: 'not-a-real-value' }));
  put(join(stateDir, 'events', 'secrets', 'master.json'), '{"made-up":"sealed"}');
  put(join(stateDir, 'events', 'control.token'), 'made-up-token\n');
  put(join(stateDir, 'activity', '2026-11-20.jsonl'), '{"at":"2026-11-20T10:00:00.000Z"}\n');
  put(join(stateDir, 'activity', '.index', '2026-11-20.json'), '{}\n');
  put(join(stateDir, 'search', 'inbox', '2026-11-20-1.jsonl'), 'sealed-line\n');
  put(join(stateDir, 'search', 'key-id'), 'fake-key-id-0001\n');
  put(join(stateDir, 'search', 'fill.json'), '{"done":[]}\n');
  put(join(stateDir, 'search', 'capture-failure.json'), '{}\n');
  put(join(stateDir, 'search', '.stop'), '');
  // The rest of the state folder: every kind of record, by name.
  put(join(stateDir, 'approvals', `${SEND}.json`), '{"kind":"send","state":"approved"}\n');
  put(join(stateDir, 'approvals', `${STANDING}.json`), '{"kind":"standing","state":"approved"}\n');
  put(join(stateDir, 'standing', 'acct_A.jsonl'), '{"kind":"use"}\n');
  put(join(stateDir, 'sends', 'ibx_A.jsonl'), '{"sent":1}\n');
  put(join(stateDir, 'taint', 'taint.json'), '{"marked":[]}\n');
  put(join(stateDir, 'plans', 'pl_0001.json'), '{"used":false}\n');
  put(join(stateDir, 'takes', 'acct_A', 'take-1.json'), '{"state":"open"}\n');
  put(join(stateDir, 'slack', 'drafts', 'd1.json'), '{"text":"made up"}\n');
  put(join(stateDir, 'update-check.json'), '{"version":1}\n');
  put(join(stateDir, 'gateway', 'conn-a.used.json'), '{"at":"2026-11-20T10:00:00.000Z"}\n');
  put(join(stateDir, 'gateway', 'conn-a.4242.json'), '{"pid":4242}\n');
  put(join(stateDir, 'flows', 'pending.json'), '{"verifier":"made-up"}\n');
  put(join(stateDir, 'slack', 'flows', 'pending.log'), 'listening\n');
  put(join(stateDir, '.update-check.lock'), '{"pid":1}');
  put(join(stateDir, 'events', 'instance.json'), '{"pid":4242}\n');
  put(
    join(stateDir, 'events', 'last-stop.json'),
    '{"version":1,"pid":4241,"at":"2026-11-20T09:00:00.000Z","reason":"request"}\n',
  );
  put(join(stateDir, 'events', 'service.log'), 'the service runs\n');
  put(join(stateDir, 'events', 'half.json.0123.tmp'), 'half');
  put(join(home, APP, 'event-service.json'), '{"wanted":true}\n');
  put(join(home, APP, 'settings.json'), '{"folders":{}}\n');
  put(join(home, APP, 'other-app-file.json'), '{}\n');
  const events = wal(join(stateDir, 'events', 'events.sqlite'), ['one', 'two']);
  const search = wal(join(stateDir, 'search', 'search.sqlite'), ['invoice']);
  mkdirSync(join(stateDir, 'whatsapp', 'acct'), { recursive: true });
  wal(join(stateDir, 'whatsapp', 'acct', 'index.sqlite'), ['chat']).close();
  const { system, calls } = standInSystem('darwin');
  // An event service installed here that handles a restored database (§4): its launcher's pointer and its code.
  eventsRuntime(dataDir, '0.38.0-events-daemon', "const audit = 'events.restored-revocations-kept';\n");
  return {
    home,
    env,
    core,
    configDir,
    stateDir,
    secretsDir,
    dataDir,
    elsewhere,
    events,
    search,
    deps: { env, platform: 'darwin', system },
    calls,
  };
}

/** A stand-in event service runtime in `folder`, its launcher's pointer at it, its code `text`. */
function eventsRuntime(dataDir: string, folder: string, text: string): void {
  const dist = join(dataDir, 'runtime', folder, 'node_modules', '@agentcomms', 'events-daemon', 'dist');
  mkdirSync(join(dataDir, 'launch'), { recursive: true });
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dataDir, 'launch', 'events-daemon.current'), `current=${folder}\n`);
  writeFileSync(join(dist, 'owner-made-up.mjs'), text);
}

/** What the event service does as it starts after a restore: it takes the note up, and that restore waits no more. */
function tookUp(m: Machine): void {
  rmSync(join(m.stateDir, 'events', 'disable-on-start.json'), { force: true });
}

/** What an owner does as it starts on a database a restore put back: it clears the restore's mark. */
function ownerStarted(m: Machine): void {
  const db = new DatabaseSync(join(m.stateDir, 'events', 'events.sqlite'));
  try {
    db.exec("DELETE FROM meta WHERE key = 'restored_by'");
  } finally {
    db.close();
  }
}

function close(m: Machine): void {
  for (const db of [m.events, m.search]) {
    try {
      db.close();
    } catch {
      // Closed by the test already.
    }
  }
}

/** Every file under `dir`, relative, sorted. */
function tree(dir: string, prefix = ''): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory() ? tree(join(dir, entry.name), join(prefix, entry.name)) : [join(prefix, entry.name)],
    )
    .sort();
}

function modes(dir: string): { dirs: Set<number>; files: Set<number> } {
  const found = { dirs: new Set<number>([statSync(dir).mode & 0o777]), files: new Set<number>() };
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = modes(path);
      for (const mode of inner.dirs) found.dirs.add(mode);
      for (const mode of inner.files) found.files.add(mode);
    } else found.files.add(statSync(path).mode & 0o777);
  }
  return found;
}

function service(running: boolean, hooks: { stop?: () => void; start?: () => void } = {}) {
  const calls: string[] = [];
  const control: EventServiceControl = {
    running: async () => {
      calls.push('running');
      return running;
    },
    stop: async () => {
      calls.push('stop');
      hooks.stop?.();
    },
    start: async () => {
      calls.push('start');
      hooks.start?.();
    },
  };
  return { calls, control };
}

const at = (second: number) => () => new Date(Date.UTC(2026, 10, 20, 10, 15, second));

async function restoreLines(m: Machine) {
  return (await m.core.audit.tail({ limit: 50 })).filter((line) => line.operation === 'backup.restore');
}

test(
  'a backup holds every part — the live databases as consistent copies, links named and never followed — private, and left out of Time Machine once',
  POSIX,
  async () => {
    const m = machine();
    try {
      symlinkSync(join(m.elsewhere), join(m.configDir, 'shared-notes'));
      const made = await createBackup(m.core, { reason: 'update', to: '0.38.0' }, { ...m.deps, now: at(30) });
      assert.equal(made.id, `20261120T101530Z-${VERSION}-to-0.38.0`);
      assert.equal(made.path, join(backupsFolder(m.dataDir), made.id));
      assert.deepEqual(
        made.manifest.parts.map((part) => part.part),
        ['config', 'secrets', 'app', 'state', 'search'],
      );
      assert.deepEqual(made.links, ['config/shared-notes'], 'the link is named, never followed');
      assert.deepEqual(made.manifest.parts.find((part) => part.part === 'config')?.links, ['shared-notes']);
      assert.equal(made.manifest.from, VERSION);
      assert.equal(made.manifest.to, '0.38.0');
      // The file holds the manifest and, beside it, the event master keys its event database is sealed under (§2):
      // bookkeeping the event service reads, which nothing shows. This made-up database has no key table.
      assert.deepEqual(JSON.parse(read(join(made.path, 'manifest.json'))), { ...made.manifest, eventMasterKeys: [] });

      // The rows only the WAL held are in each copy, and each copy is one file.
      assert.deepEqual(words(join(made.path, 'state', 'events', 'events.sqlite')), ['one', 'two']);
      assert.deepEqual(words(join(made.path, 'state', 'whatsapp', 'acct', 'index.sqlite')), ['chat']);
      assert.deepEqual(words(join(made.path, 'search', 'search.sqlite')), ['invoice']);

      assert.deepEqual(tree(join(made.path, 'config')), [
        join('compose', 'acme.md'),
        'config.json',
        join('profiles', 'acme.json'),
      ]);
      // The whole state folder, but what is in flight or one running process's own (`STATE_LEFT_OUT`).
      assert.deepEqual(tree(join(made.path, 'state')), [
        join('activity', '.index', '2026-11-20.json'),
        join('activity', '2026-11-20.jsonl'),
        join('approvals', `${SEND}.json`),
        join('approvals', `${STANDING}.json`),
        join('events', 'events.sqlite'),
        join('events', 'secrets', 'master.json'),
        join('gateway', 'conn-a.used.json'),
        join('plans', 'pl_0001.json'),
        join('sends', 'ibx_A.jsonl'),
        join('slack', 'drafts', 'd1.json'),
        join('standing', 'acct_A.jsonl'),
        join('taint', 'taint.json'),
        join('takes', 'acct_A', 'take-1.json'),
        'update-check.json',
        join('whatsapp', 'acct', 'index.sqlite'),
      ]);
      assert.deepEqual(tree(join(made.path, 'search')), [
        'capture-failure.json',
        'fill.json',
        join('inbox', '2026-11-20-1.jsonl'),
        'key-id',
        'search.sqlite',
      ]);
      assert.deepEqual(tree(join(made.path, 'app')), ['event-service.json', 'settings.json']);
      assert.deepEqual(readFileSync(join(made.path, 'secrets', SEALED)), readFileSync(join(m.secretsDir, SEALED)));
      assert.equal(await readBackupFailure(m.dataDir), null);

      assert.deepEqual(modes(backupsFolder(m.dataDir)), { dirs: new Set([0o700]), files: new Set([0o600]) });
      const exclusions = () => m.calls.filter((call) => call.args[0] === 'addexclusion');
      assert.deepEqual(
        exclusions().map((call) => [call.program, ...call.args]),
        [['/usr/bin/tmutil', 'addexclusion', backupsFolder(m.dataDir)]],
      );
      await createBackup(m.core, {}, { ...m.deps, now: at(31) });
      assert.equal(exclusions().length, 1, 'asked once: the marker beside the folder says so');
    } finally {
      close(m);
    }
  },
);

test(
  'the last 3 are kept: a fourth removes the oldest only once it is whole; a failure is never silent',
  POSIX,
  async (t) => {
    if (process.getuid?.() === 0) return t.skip('root reads a file whatever its mode');
    const m = machine();
    try {
      const ids: string[] = [];
      for (const second of [1, 2, 3]) ids.push((await createBackup(m.core, {}, { ...m.deps, now: at(second) })).id);
      const sealed = join(m.secretsDir, SEALED);
      chmodSync(sealed, 0o000);
      await assert.rejects(createBackup(m.core, {}, { ...m.deps, now: at(4) }), (error: unknown) => {
        assert.ok(error instanceof CommsError);
        assert.equal(error.details?.reason, 'BACKUP_FAILED');
        assert.equal(error.details?.part, 'the secrets part');
        return true;
      });
      // Noted beside the backups, for `update --status` and the doctor, until one is made.
      const failure = await readBackupFailure(m.dataDir);
      assert.equal(failure?.at, '2026-11-20T10:15:04.000Z');
      assert.match(String(failure?.reason), /the secrets part could not be copied/);
      const status = await runMain(['--json', 'update', '--status'], m.env, 'darwin', { backup: m.deps });
      assert.deepEqual((status.json().data as { backups: unknown }).backups, {
        latest: ids[2],
        lastFailure: failure,
        timeMachine: 'excluded',
      });
      const line = (
        await doctor(m.core, m.env, { keyring: null, search: { secrets: async () => new MemorySecrets() } })
      ).checks.find((check) => check.name === 'backups');
      assert.equal(line?.warn, true);
      assert.match(String(line?.detail), /^the last backup before an update failed at 2026-11-20T10:15:04\.000Z: /);
      assert.deepEqual(
        readdirSync(backupsFolder(m.dataDir))
          .filter((name) => /^\d{8}T/.test(name))
          .sort(),
        ids,
      );
      chmodSync(sealed, 0o600);
      const fourth = await createBackup(m.core, {}, { ...m.deps, now: at(5) });
      assert.deepEqual(fourth.removed, [ids[0]]);
      assert.equal(await readBackupFailure(m.dataDir), null, 'one made: the failure is over');
      // Time Machine refusing is said too, whichever path took the backup.
      rmSync(join(backupsFolder(m.dataDir), '.backup-excluded'));
      const said = await runMain(['--json', 'update', '--status'], m.env, 'darwin', { backup: m.deps });
      assert.equal((said.json().data as { backups: { timeMachine: string } }).backups.timeMachine, 'not-excluded');
      const tm = (
        await doctor(m.core, m.env, {
          keyring: null,
          platform: 'darwin',
          search: { secrets: async () => new MemorySecrets() },
        })
      ).checks.find((check) => check.name === 'backups in Time Machine');
      assert.equal(tm?.warn, true);
    } finally {
      close(m);
    }
  },
);

test(
  'a restore puts back data only: approvals, standing approvals, sends, the audit log and taint stay as they are; collection comes back off',
  POSIX,
  async () => {
    const m = machine();
    const reader = new DatabaseSync(join(m.stateDir, 'search', 'search.sqlite'), { readOnly: true });
    try {
      await m.core.audit.append({ inboxId: '', operation: 'made-up.before', outcome: 'ok' });
      const taken = await createBackup(m.core, { reason: 'update', to: '0.38.0' }, { ...m.deps, now: at(1) });
      // What changed since: data, and what a restore must never undo.
      m.events.prepare('INSERT INTO rows (word) VALUES (?)').run('three');
      m.search.prepare('INSERT INTO rows (word) VALUES (?)').run('receipt');
      rmSync(join(m.stateDir, 'activity', '2026-11-20.jsonl'));
      writeFileSync(join(m.stateDir, 'slack', 'drafts', 'd1.json'), '{"text":"changed since"}\n');
      // The send approved at the backup was used since, its single-use claim taken; the standing approval revoked.
      writeFileSync(join(m.stateDir, 'approvals', `${SEND}.json`), '{"kind":"send","state":"used"}\n');
      writeFileSync(join(m.stateDir, 'approvals', `${SEND}.claim`), '{"token":"made-up"}\n');
      writeFileSync(join(m.stateDir, 'approvals', `${STANDING}.json`), '{"kind":"standing","state":"revoked"}\n');
      writeFileSync(join(m.stateDir, 'approvals', `${LATER}.json`), '{"kind":"send","state":"pending"}\n');
      writeFileSync(join(m.stateDir, 'standing', 'acct_A.jsonl'), '{"kind":"use"}\n{"kind":"use"}\n');
      writeFileSync(join(m.stateDir, 'sends', 'ibx_A.jsonl'), '{"sent":1}\n{"sent":2}\n');
      writeFileSync(join(m.stateDir, 'taint', 'taint.json'), '{"marked":["made-up"]}\n');
      writeFileSync(join(m.stateDir, 'plans', 'pl_0001.json'), '{"used":true}\n');
      await m.core.audit.append({ inboxId: '', operation: 'made-up.after', outcome: 'ok' });
      // Settings and keys changed since too: none of them is put back without --settings.
      writeFileSync(join(m.configDir, 'config.json'), '{"version":3,"policy":"confirm","standingEpoch":2}\n');
      writeFileSync(join(m.secretsDir, 'fedcba9876543210fedcba9876543210.json'), '{"ref":"later","value":"made-up"}');
      writeFileSync(join(m.home, APP, 'event-service.json'), '{"wanted":false}\n');
      writeFileSync(join(m.home, APP, 'settings.json'), '{"folders":{"stateDir":"/elsewhere"}}\n');

      const seen: Record<string, string> = {};
      const restoring = join(m.stateDir, 'events', 'restoring.json');
      const { calls, control } = service(true, {
        stop: () => {
          // Said before anything stops, so the app's supervisor starts nothing meanwhile.
          seen.restoring = existsSync(restoring) ? read(restoring) : 'not there';
          m.events.close();
          writeFileSync(
            join(m.stateDir, 'events', 'last-stop.json'),
            '{"version":1,"pid":4242,"at":"2026-11-20T10:15:01.000Z","reason":"restore"}\n',
          );
        },
      });
      const result = await restoreBackup(
        m.core,
        taken.id,
        { origin: 'cli' },
        { ...m.deps, service: control, now: at(2) },
      );
      assert.deepEqual(calls, ['running', 'stop', 'start']);
      assert.match(seen.restoring ?? '', /"pid":\d+/);
      assert.ok(!existsSync(restoring), 'said done once the service runs again');
      assert.equal(result.settings, false);
      assert.deepEqual(result.restored, ['state', 'search']);
      assert.equal(result.service, 'started');

      // The data, put back.
      assert.deepEqual(words(join(m.stateDir, 'events', 'events.sqlite')), ['one', 'two']);
      assert.deepEqual(words(join(m.stateDir, 'search', 'search.sqlite')), ['invoice']);
      assert.deepEqual(
        (reader.prepare('SELECT word FROM rows ORDER BY rowid').all() as { word: string }[]).map((row) => row.word),
        ['invoice'],
        'a connection another process held through it reads what was put back',
      );
      assert.ok(existsSync(join(m.stateDir, 'activity', '2026-11-20.jsonl')));
      assert.equal(read(join(m.stateDir, 'slack', 'drafts', 'd1.json')), '{"text":"made up"}\n');

      // Never put back: the used send stays used, its claim stays taken; the revoked standing approval stays revoked.
      assert.equal(read(join(m.stateDir, 'approvals', `${SEND}.json`)), '{"kind":"send","state":"used"}\n');
      assert.ok(existsSync(join(m.stateDir, 'approvals', `${SEND}.claim`)), 'no claim comes back to be taken again');
      assert.equal(read(join(m.stateDir, 'approvals', `${STANDING}.json`)), '{"kind":"standing","state":"revoked"}\n');
      assert.ok(existsSync(join(m.stateDir, 'approvals', `${LATER}.json`)), 'one not final stays as it is');
      assert.equal(read(join(m.stateDir, 'standing', 'acct_A.jsonl')), '{"kind":"use"}\n{"kind":"use"}\n');
      assert.equal(read(join(m.stateDir, 'sends', 'ibx_A.jsonl')), '{"sent":1}\n{"sent":2}\n');
      assert.equal(read(join(m.stateDir, 'taint', 'taint.json')), '{"marked":["made-up"]}\n');
      assert.equal(read(join(m.stateDir, 'plans', 'pl_0001.json')), '{"used":true}\n');
      // The audit log keeps every line, and gains the restore's.
      const operations = (await m.core.audit.tail({ limit: 50 })).map((line) => line.operation);
      assert.ok(operations.includes('made-up.before') && operations.includes('made-up.after'), operations.join());
      const [line] = await restoreLines(m);
      assert.equal(line?.outcome, 'ok');
      assert.equal(line?.origin, 'cli');
      assert.match(String(line?.reason), new RegExp(`^restored state, search from ${taken.id}, data only`));
      // Settings and keys, left as they are.
      assert.equal(read(join(m.configDir, 'config.json')), '{"version":3,"policy":"confirm","standingEpoch":2}\n');
      assert.ok(existsSync(join(m.secretsDir, 'fedcba9876543210fedcba9876543210.json')));
      assert.equal(read(join(m.home, APP, 'event-service.json')), '{"wanted":false}\n');
      assert.equal(read(join(m.home, APP, 'settings.json')), '{"folders":{"stateDir":"/elsewhere"}}\n');
      assert.ok(result.keptLive.includes('approvals') && result.keptLive.includes('config'));
      // Collection comes back off: the service switches it off as it starts.
      assert.equal(result.collection, 'off');
      assert.ok(existsSync(join(m.stateDir, 'events', 'disable-on-start.json')));
      // What one running process owns is left as it is.
      assert.match(read(join(m.stateDir, 'events', 'last-stop.json')), /"reason":"restore"/);
      assert.ok(existsSync(join(m.stateDir, 'gateway', 'conn-a.4242.json')));
      assert.ok(existsSync(join(m.stateDir, 'flows', 'pending.json')));
      // What was there before is in the slot of its own.
      const list = await listBackups(m.core, 'darwin');
      assert.equal(list.beforeRestore?.manifest?.beforeRestoreOf, taken.id);
      assert.deepEqual(words(join(String(list.beforeRestore?.path), 'state', 'events', 'events.sqlite')), [
        'one',
        'two',
        'three',
      ]);
      assert.equal(list.backups.length, 1, 'the slot is not one of the 3');
    } finally {
      reader.close();
      close(m);
    }
  },
);

test(
  'with --settings, only what is missing or unreadable comes back, never a removed connection’s token, and every approval is voided',
  POSIX,
  async () => {
    const m = machine();
    try {
      // A link the person keeps in their configuration folder, there before the backup.
      writeFileSync(join(m.elsewhere, 'house-style.md'), 'Our style.\n');
      symlinkSync(join(m.elsewhere, 'house-style.md'), join(m.configDir, 'compose', 'house.md'));
      const taken = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
      // Since: the Slack connection removed (its token gone), the inbox's token lost, a profile broken, a compose
      // file deleted, and the configuration changed — but still read. And an approval made at higher epochs.
      unlinkSync(join(m.secretsDir, secretFile(GONE_REF)));
      unlinkSync(join(m.secretsDir, SEALED));
      writeFileSync(join(m.configDir, 'profiles', 'acme.json'), '{"word":');
      unlinkSync(join(m.configDir, 'compose', 'acme.md'));
      const changed = { ...CONFIG, standingEpoch: 2 };
      writeFileSync(join(m.configDir, 'config.json'), `${JSON.stringify(changed, null, 2)}\n`);
      writeFileSync(
        join(m.stateDir, 'approvals', `${LATER}.json`),
        '{"kind":"send","state":"approved","sendEpoch":6,"standingEpoch":4}\n',
      );
      writeFileSync(join(m.home, APP, 'event-service.json'), '{"wanted":false}\n');
      writeFileSync(join(m.home, APP, 'settings.json'), '{"folders":{"stateDir":"/elsewhere"}}\n');
      m.events.close();

      const { control } = service(false);
      const result = await restoreBackup(
        m.core,
        taken.id,
        { settings: true, origin: 'app' },
        { ...m.deps, service: control, now: at(2) },
      );
      assert.deepEqual(
        [...result.settingsRepaired].sort(),
        ['config/compose/acme.md', 'config/profiles/acme.json', `secrets/${SEALED}`],
        'only what was missing or unreadable',
      );
      assert.ok(!existsSync(join(m.secretsDir, secretFile(GONE_REF))), 'a removed connection’s token never comes back');
      assert.ok(result.settingsLeft.includes('config/config.json (it reads)'));
      assert.ok(result.settingsLeft.includes(`secrets/${secretFile(GONE_REF)} (for nothing the configuration names)`));
      assert.equal(read(join(m.home, APP, 'settings.json')), '{"folders":{"stateDir":"/elsewhere"}}\n', 'it reads');
      assert.equal(read(join(m.home, APP, 'event-service.json')), '{"wanted":false}\n', 'the supervisor’s own');
      // Every outstanding approval voided: each epoch past the highest any approval here was made under.
      assert.equal(result.approvalsVoided, true);
      const config = JSON.parse(read(join(m.configDir, 'config.json')));
      assert.equal(config.standingEpoch, 5);
      assert.deepEqual(config.sendEpochs, { [INBOX_ID]: 7 });
      // The link: left exactly as it is, and named.
      assert.ok(lstatSync(join(m.configDir, 'compose', 'house.md')).isSymbolicLink());
      assert.equal(readlinkSync(join(m.configDir, 'compose', 'house.md')), join(m.elsewhere, 'house-style.md'));
      assert.deepEqual(result.linksLeft, [], 'the backup holds nothing in its way');
      const [line] = await restoreLines(m);
      assert.equal(line?.origin, 'app');
      assert.equal(line?.approvedBy, 'desktop-app');
      assert.match(String(line?.reason), /settings repaired: .*every outstanding approval voided/);
    } finally {
      close(m);
    }
  },
);

test(
  'a missing or unparsable configuration comes back at its strictest only with --strictest, with no secret, no queued revocation dropped, and the defaults for its drain and Google clients',
  POSIX,
  async () => {
    for (const broken of ['missing', 'unreadable', 'invalid'] as const) {
      const m = machine();
      try {
        const withExtras = {
          ...CONFIG,
          secrets: { store: 'keychain' },
          pendingRevocations: [revocation('slack:token:made-up-backup')],
          inboxes: {
            'acme/gmail': { ...CONFIG.inboxes['acme/gmail'], sendPolicy: 'chat', internalDomains: ['example.com'] },
          },
          defaults: { sendPolicy: 'chat', changePolicy: 'chat', riskEscalation: false, timezone: 'UTC' },
          legacyDrain: { since: '2026-10-05T10:00:00.000Z', tracked: { [`ap_${'0'.repeat(26)}`]: 'open' } },
        };
        writeFileSync(join(m.configDir, 'config.json'), `${JSON.stringify(withExtras, null, 2)}\n`);
        const taken = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
        if (broken === 'missing') unlinkSync(join(m.configDir, 'config.json'));
        else if (broken === 'unreadable') writeFileSync(join(m.configDir, 'config.json'), '{"version": 3, "naming":');
        // JSON, but no configuration: what it still says of the secret store and queued revocations is kept.
        else {
          writeFileSync(
            join(m.configDir, 'config.json'),
            `${JSON.stringify({ version: 3, naming: 2, inboxes: 'broken', secrets: { store: 'file' }, pendingRevocations: [revocation('slack:token:made-up-live')] })}\n`,
          );
        }
        // The inbox's secret lost here too: with no configuration to say it is still wanted, it does not come back.
        unlinkSync(join(m.secretsDir, SEALED));
        m.events.close();
        const before = existsSync(join(m.configDir, 'config.json')) ? read(join(m.configDir, 'config.json')) : null;
        // Not without --strictest: refused before anything is touched, with what it would do.
        await assert.rejects(
          restoreBackup(
            m.core,
            taken.id,
            { settings: true },
            { ...m.deps, service: service(false).control, now: at(2) },
          ),
          (error: unknown) => {
            assert.ok(error instanceof CommsError);
            assert.equal(error.details?.reason, 'STRICTEST_NEEDED');
            assert.match(error.message, /every MCP connection cut off/);
            assert.match(error.message, /every send policy never, every change policy confirm/);
            assert.match(String(error.hint), /--strictest/);
            return true;
          },
        );
        assert.equal(
          existsSync(join(m.configDir, 'config.json')) ? read(join(m.configDir, 'config.json')) : null,
          before,
          'nothing touched',
        );
        assert.equal((await listBackups(m.core, 'darwin')).beforeRestore, null);
        const result = await restoreBackup(
          m.core,
          taken.id,
          { settings: true, strictest: true },
          { ...m.deps, service: service(false).control, now: at(2) },
        );
        assert.ok(result.settingsRepaired.includes('config/config.json'), broken);
        assert.equal(result.settingsStrictest, true);
        const config = JSON.parse(read(join(m.configDir, 'config.json')));
        assert.equal(config.legacyDrain, undefined, `${broken}: the drain is the default's, not the backup's`);
        assert.deepEqual(Object.keys(config.inboxes), ['acme/gmail']);
        // At its strictest: nothing the backup allowed is taken as the person's word for this machine.
        assert.equal(config.defaults.sendPolicy, 'never');
        assert.equal(config.defaults.changePolicy, 'confirm');
        assert.equal(config.defaults.riskEscalation, true);
        assert.equal(config.inboxes['acme/gmail'].sendPolicy, 'never');
        assert.equal(config.inboxes['acme/gmail'].changePolicy, 'confirm');
        assert.deepEqual(config.inboxes['acme/gmail'].internalDomains, []);
        // No secret file at all: the connection asks for a sign-in again.
        assert.ok(!existsSync(join(m.secretsDir, SEALED)), `${broken}: no secret comes back`);
        assert.ok(!result.settingsRepaired.some((path) => path.startsWith('secrets/')));
        assert.ok(
          result.settingsLeft.includes(
            `secrets/${SEALED} (the configuration here did not load, so no secret comes back: sign in again)`,
          ),
          result.settingsLeft.join('; '),
        );
        assert.equal(config.standingEpoch, 2, `${broken}: raised past what it held`);
        assert.deepEqual(config.sendEpochs, { [INBOX_ID]: 2 });
        assert.equal(result.approvalsVoided, true);
        assert.equal(result.approvalsExpired, 0, 'no approval here the store could read was outstanding');
        // No token queued for revocation is ever dropped; the secret store stays where the file here says.
        const queued = (config.pendingRevocations as { ref: string }[]).map((entry) => entry.ref).sort();
        assert.deepEqual(
          queued,
          broken === 'invalid'
            ? ['slack:token:made-up-backup', 'slack:token:made-up-live']
            : ['slack:token:made-up-backup'],
        );
        assert.equal(config.secrets.store, broken === 'invalid' ? 'file' : 'keychain');
        const shown = await runMain(['backup', 'list'], m.env, 'darwin', { backup: m.deps });
        assert.equal(shown.code ?? 0, 0);
      } finally {
        close(m);
      }
    }
  },
);

test(
  'a settings repair refuses a config.json it cannot read for another reason than its absence, and one newer than this release',
  POSIX,
  async (t) => {
    if (process.getuid?.() === 0) return t.skip('root reads a file whatever its mode');
    for (const kind of ['io', 'newer', 'naming'] as const) {
      const m = machine();
      try {
        m.events.close();
        const taken = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
        const path = join(m.configDir, 'config.json');
        if (kind === 'io') chmodSync(path, 0o000);
        else if (kind === 'newer') writeFileSync(path, '{"version":9,"naming":2}\n');
        else writeFileSync(path, '{"version":3,"naming":7}\n');
        try {
          await assert.rejects(
            restoreBackup(
              m.core,
              taken.id,
              { settings: true, strictest: true },
              { ...m.deps, service: service(false).control, now: at(2) },
            ),
            (error: unknown) => {
              assert.ok(error instanceof CommsError);
              if (kind === 'io') {
                assert.equal(error.details?.reason, 'CONFIG_UNREADABLE');
                assert.match(error.message, /could not be read \(EACCES\)/);
              } else {
                assert.equal(error.details?.reason, 'CONFIG_NEWER');
                assert.match(String(error.hint), /Update Agent Comms first/);
                if (kind === 'naming') assert.match(error.message, /naming 7/);
              }
              return true;
            },
          );
        } finally {
          chmodSync(path, 0o600);
        }
        assert.equal((await listBackups(m.core, 'darwin')).beforeRestore, null, `${kind}: nothing was touched`);
      } finally {
        close(m);
      }
    }
  },
);

test(
  'with no live event database, the backup’s own settings in it come back, everything switched off, and the result says so',
  POSIX,
  async () => {
    const m = machine();
    try {
      m.events.close();
      const taken = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
      for (const side of ['', '-wal', '-shm'])
        rmSync(join(m.stateDir, 'events', `events.sqlite${side}`), { force: true });
      const result = await restoreBackup(
        m.core,
        taken.id,
        {},
        { ...m.deps, service: service(false).control, now: at(2) },
      );
      assert.equal(result.eventSettings, 'backup');
      assert.equal(result.collection, 'off');
      const note = JSON.parse(read(join(m.stateDir, 'events', 'disable-on-start.json')));
      assert.equal(note.kept, null);
      assert.match(note.keptWhy, /no live event database/);
    } finally {
      close(m);
    }
  },
);

test(
  'a note the event service took to a handled name stays pending until the event database records it as acted on, and no backup holds it',
  POSIX,
  async () => {
    const m = machine();
    try {
      m.events.close();
      const handled = join(m.stateDir, 'events', 'disable-on-start.handled-0a1b2c3d.json');
      writeFileSync(handled, '{"version":3,"id":"0123456789abcdef"}\n');
      const db = new DatabaseSync(join(m.stateDir, 'events', 'events.sqlite'));
      db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
      db.close();
      assert.equal(await restoreNotePending(m.stateDir), true, 'taken, not yet acted on');
      await assert.rejects(refuseWhileRestoreNotePending(m.stateDir, 'rolling back'), /waits until the event service/);
      const marked = new DatabaseSync(join(m.stateDir, 'events', 'events.sqlite'));
      marked
        .prepare("INSERT INTO meta (key, value) VALUES ('restore_notes_acted', ?)")
        .run(JSON.stringify([{ id: '0123456789abcdef', ino: 1, mtimeMs: 1 }]));
      marked.close();
      assert.equal(await restoreNotePending(m.stateDir), false, 'acted on');
      const taken = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
      assert.ok(!existsSync(join(taken.path, 'state', 'events', 'disable-on-start.handled-0a1b2c3d.json')));
    } finally {
      close(m);
    }
  },
);

test(
  'while a restore’s note waits, only its undo runs, and it puts back exactly what was there: counts, generations and settings',
  POSIX,
  async () => {
    const m = machine();
    try {
      m.events.close();
      const events = join(m.stateDir, 'events', 'events.sqlite');
      const set = (statements: readonly string[]) => {
        const db = new DatabaseSync(events);
        try {
          for (const statement of statements) db.exec(statement);
        } finally {
          db.close();
        }
      };
      const values = () => {
        const db = new DatabaseSync(events, { readOnly: true });
        try {
          return {
            counts: db.prepare('SELECT key_id, invocations FROM nonce_counters ORDER BY key_id').all(),
            generation: db.prepare('SELECT switch_generation FROM event_settings').all(),
            folders: db.prepare('SELECT allowed_folders FROM agent_session_settings').all(),
          };
        } finally {
          db.close();
        }
      };
      // The backup's day, made up: lower counts, an older generation, wider folders.
      set([
        'CREATE TABLE nonce_counters (key_id TEXT PRIMARY KEY, invocations INTEGER NOT NULL)',
        'CREATE TABLE event_settings (singleton INTEGER PRIMARY KEY, switch_generation INTEGER NOT NULL)',
        'CREATE TABLE agent_session_settings (singleton INTEGER PRIMARY KEY, allowed_folders TEXT NOT NULL)',
        "INSERT INTO nonce_counters VALUES ('evt_made_up', 10)",
        'INSERT INTO event_settings VALUES (1, 3)',
        `INSERT INTO agent_session_settings VALUES (1, '["/example/home/jo"]')`,
      ]);
      const older = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
      // What is here now: more sealed, the generation moved on, the folders narrowed.
      set([
        "UPDATE nonce_counters SET invocations = 50 WHERE key_id = 'evt_made_up'",
        'UPDATE event_settings SET switch_generation = 9',
        `UPDATE agent_session_settings SET allowed_folders = '["/example/home/jo/work"]'`,
      ]);
      const here = values();
      writeFileSync(join(m.stateDir, 'slack', 'drafts', 'd1.json'), '{"text":"here now"}\n');
      const control = service(false).control;
      await restoreBackup(m.core, older.id, {}, { ...m.deps, service: control, now: at(2) });
      assert.notDeepEqual(values(), here, 'the backup’s database is back, its note waiting');
      // A second restore while it waits: refused, and no flag gives the wait up.
      for (const request of [{}, { replaceBeforeRestore: true }]) {
        await assert.rejects(
          restoreBackup(m.core, older.id, request, { ...m.deps, service: control, now: at(3) }),
          (error: unknown) => {
            assert.ok(error instanceof CommsError);
            assert.equal(error.details?.reason, 'RESTORE_NOTE_PENDING');
            assert.match(String(error.hint), /backup restore before-restore/);
            return true;
          },
        );
      }
      const undone = await restoreBackup(m.core, BEFORE_RESTORE, {}, { ...m.deps, service: control, now: at(4) });
      assert.equal(undone.undidPending, true);
      assert.equal(undone.collection, 'unchanged', 'nothing switched off');
      assert.deepEqual(values(), here, 'exactly what was there: counts, generation and folders');
      assert.equal(read(join(m.stateDir, 'slack', 'drafts', 'd1.json')), '{"text":"here now"}\n');
      assert.ok(!existsSync(join(m.stateDir, 'events', 'disable-on-start.json')), 'its note is gone');
      assert.ok(!existsSync(join(backupsFolder(m.dataDir), '.last-restore.json')), 'and its record');
      assert.equal(await restoreNotePending(m.stateDir), false);
      // What it put aside — the backup's state — is kept as the new before-restore copy (eighth round): never dropped.
      const list = await listBackups(m.core, 'darwin');
      assert.equal(list.beforeRestore?.manifest?.beforeRestoreOf, BEFORE_RESTORE, 'a copy of what it put aside');
      assert.equal(list.beforeRestore?.manifest?.createdAt, '2026-11-20T10:15:04.000Z');
      assert.equal(list.lastRestore, null);
      // Then the normal rules: a restore runs again.
      await restoreBackup(m.core, older.id, {}, { ...m.deps, service: control, now: at(5) });
    } finally {
      close(m);
    }
  },
);

test(
  'an undo is exact only when nothing can have run: a planted note, a started owner, a note taken aside and a retried undo each make it a restore like any other',
  POSIX,
  async (t) => {
    if (process.getuid?.() === 0) return t.skip('root writes in a folder whatever its mode');
    for (const scene of ['planted', 'owner-started', 'taken-aside', 'failed-undo'] as const) {
      const m = machine();
      try {
        m.events.close();
        const control = service(false).control;
        const taken = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
        await restoreBackup(m.core, taken.id, {}, { ...m.deps, service: control, now: at(2) });
        const note = join(m.stateDir, 'events', 'disable-on-start.json');
        if (scene === 'planted') {
          // The service took the restore up; a note no restore wrote appears.
          tookUp(m);
          ownerStarted(m);
          writeFileSync(note, '{"version":3,"id":"0123456789abcdef","restore":"ffffffffffffffff","kept":null}\n');
        } else if (scene === 'owner-started') {
          // An owner started on the restored database — its mark cleared — though the note is still there.
          ownerStarted(m);
        } else if (scene === 'taken-aside') {
          // A start took the note aside and stopped before it acted.
          renameSync(note, join(m.stateDir, 'events', 'disable-on-start.handled-0a1b2c3d.json'));
        } else {
          // An undo that failed part-way, once the service had taken the restore up: its snapshot is kept, and named.
          tookUp(m);
          ownerStarted(m);
          const unlock = failingDrafts(m);
          let kept = '';
          await assert.rejects(
            restoreBackup(m.core, BEFORE_RESTORE, {}, { ...m.deps, service: control, now: at(3) }),
            (error: unknown) => {
              assert.ok(error instanceof CommsError);
              kept = String(error.details?.kept);
              assert.match(kept, /^\.slot-next-[0-9a-f]{8}$/);
              assert.match(String(error.hint), new RegExp(`backup restore \\${kept}`));
              return true;
            },
          );
          unlock();
          assert.ok(existsSync(join(backupsFolder(m.dataDir), kept)), 'the failed undo’s snapshot survives');
          assert.ok((await listBackups(m.core, 'darwin')).recoverable.some((copy) => copy.id === kept));
        }
        const result = await restoreBackup(m.core, BEFORE_RESTORE, {}, { ...m.deps, service: control, now: at(4) });
        assert.equal(result.undidPending, false, scene);
        assert.equal(result.collection, 'off', `${scene}: switched off, as any restore`);
        const written = JSON.parse(read(note));
        const last = JSON.parse(read(join(backupsFolder(m.dataDir), '.last-restore.json')));
        assert.equal(written.restore, last.restoreId, `${scene}: a note of its own, bound to this undo`);
        if (scene === 'failed-undo') {
          assert.ok(
            (await listBackups(m.core, 'darwin')).recoverable.some((copy) => copy.id.startsWith('.slot-next-')),
            'still there after the retry',
          );
        }
      } finally {
        close(m);
      }
    }
  },
);

test(
  'the before-a-restore backup has a slot of its own: 4 later backups leave it, and restoring it undoes the restore',
  POSIX,
  async () => {
    const m = machine();
    try {
      m.events.close();
      const taken = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
      writeFileSync(join(m.stateDir, 'slack', 'drafts', 'd1.json'), '{"text":"before the restore"}\n');
      const { control } = service(false);
      await restoreBackup(m.core, taken.id, {}, { ...m.deps, service: control, now: at(2) });
      assert.equal(read(join(m.stateDir, 'slack', 'drafts', 'd1.json')), '{"text":"made up"}\n');
      // Backups of four updates, or of four that failed after it: the rotation turns, the slot stays.
      for (const second of [3, 4, 5, 6])
        await createBackup(m.core, { reason: 'update' }, { ...m.deps, now: at(second) });
      const list = await listBackups(m.core, 'darwin');
      assert.equal(list.backups.length, 3);
      assert.ok(!list.backups.some((backup) => backup.id === taken.id), 'the rotation turned');
      assert.equal(list.beforeRestore?.id, BEFORE_RESTORE, 'the slot is still there');
      // Restoring the slot undoes the restore, and what was there then takes its place.
      tookUp(m);
      await restoreBackup(m.core, BEFORE_RESTORE, {}, { ...m.deps, service: control, now: at(7) });
      assert.equal(read(join(m.stateDir, 'slack', 'drafts', 'd1.json')), '{"text":"before the restore"}\n');
      const after = await listBackups(m.core, 'darwin');
      assert.equal(after.beforeRestore?.manifest?.beforeRestoreOf, BEFORE_RESTORE);
      assert.equal(after.beforeRestore?.manifest?.createdAt, '2026-11-20T10:15:07.000Z');
      assert.ok(!readdirSync(backupsFolder(m.dataDir)).some((name) => name.startsWith('.restore-source-')));
    } finally {
      close(m);
    }
  },
);

/** A restore that fails once it has touched the state folder: a drafts folder it cannot write in. */
function failingDrafts(m: Machine, text = 'changed since'): () => void {
  writeFileSync(join(m.stateDir, 'slack', 'drafts', 'd1.json'), `{"text":"${text}"}\n`);
  chmodSync(join(m.stateDir, 'slack', 'drafts'), 0o500);
  return () => chmodSync(join(m.stateDir, 'slack', 'drafts'), 0o700);
}

test(
  'while the last restore failed, only its undo runs — unless the person gives up the copy; a failed undo keeps the slot',
  POSIX,
  async (t) => {
    if (process.getuid?.() === 0) return t.skip('root writes in a folder whatever its mode');
    const m = machine();
    try {
      m.events.close();
      const control = service(false).control;
      const first = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
      const second = await createBackup(m.core, {}, { ...m.deps, now: at(2) });
      writeFileSync(join(m.stateDir, 'takes', 'acct_A', 'take-1.json'), '{"state":"taken"}\n');
      const unlock = failingDrafts(m);
      await assert.rejects(
        restoreBackup(m.core, first.id, {}, { ...m.deps, service: control, now: at(3) }),
        /the restore stopped while putting back the state part/,
      );
      unlock();
      const slot = await listBackups(m.core, 'darwin');
      assert.equal(slot.lastRestore?.state, 'failed');
      assert.equal(slot.beforeRestore?.manifest?.createdAt, '2026-11-20T10:15:03.000Z');
      // Its note waits for the event service: nothing but the undo, and no flag gives that up.
      for (const request of [{}, { replaceBeforeRestore: true }]) {
        await assert.rejects(
          restoreBackup(m.core, second.id, request, { ...m.deps, service: control, now: at(4) }),
          (error: unknown) => error instanceof CommsError && error.details?.reason === 'RESTORE_NOTE_PENDING',
        );
      }
      tookUp(m);
      // Anything but the undo is refused, saying what would be lost.
      await assert.rejects(
        restoreBackup(m.core, second.id, {}, { ...m.deps, service: control, now: at(4) }),
        (error: unknown) => {
          assert.ok(error instanceof CommsError);
          assert.equal(error.details?.reason, 'RESTORE_UNFINISHED');
          assert.match(
            error.message,
            /what was there before restoring .* kept at 2026-11-20T10:15:03\.000Z would be lost/,
          );
          assert.match(String(error.hint), /--replace-before-restore/);
          return true;
        },
      );
      // An undo that fails too leaves the slot exactly as it was, and nothing set aside.
      const relock = failingDrafts(m, 'changed again');
      await assert.rejects(restoreBackup(m.core, BEFORE_RESTORE, {}, { ...m.deps, service: control, now: at(5) }));
      relock();
      const kept = await listBackups(m.core, 'darwin');
      assert.equal(kept.beforeRestore?.manifest?.createdAt, '2026-11-20T10:15:03.000Z', 'the slot is as it was');
      // And the snapshot it took of what was there is kept, listed as recoverable — never deleted.
      assert.equal(kept.recoverable.length, 1);
      assert.match(String(kept.recoverable[0]?.id), /^\.slot-next-[0-9a-f]{8}$/);
      // The undo that works.
      tookUp(m);
      await restoreBackup(m.core, BEFORE_RESTORE, {}, { ...m.deps, service: control, now: at(6) });
      assert.equal(read(join(m.stateDir, 'takes', 'acct_A', 'take-1.json')), '{"state":"taken"}\n');
      assert.equal((await listBackups(m.core, 'darwin')).lastRestore, null);
      // And giving the copy up on purpose.
      const relockAgain = failingDrafts(m);
      await assert.rejects(restoreBackup(m.core, first.id, {}, { ...m.deps, service: control, now: at(7) }));
      relockAgain();
      tookUp(m);
      await restoreBackup(
        m.core,
        second.id,
        { replaceBeforeRestore: true },
        { ...m.deps, service: control, now: at(8) },
      );
      assert.equal((await listBackups(m.core, 'darwin')).beforeRestore?.manifest?.beforeRestoreOf, second.id);
    } finally {
      close(m);
    }
  },
);

test(
  'what a crash set aside is listed as recoverable, never removed by a later backup or restore, and restorable',
  POSIX,
  async () => {
    const m = machine();
    try {
      m.events.close();
      const control = service(false).control;
      const taken = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
      await restoreBackup(m.core, taken.id, {}, { ...m.deps, service: control, now: at(2) });
      const folder = backupsFolder(m.dataDir);
      // As a crash between the slot's swap, or during an undo, would leave them.
      cpSync(join(folder, BEFORE_RESTORE), join(folder, '.slot-prev-cafebabe'), { recursive: true });
      cpSync(join(folder, BEFORE_RESTORE), join(folder, '.slot-next-deadbeef'), { recursive: true });
      writeFileSync(
        join(folder, '.last-restore.json'),
        '{"version":1,"id":"before-restore","state":"running","at":"2026-11-20T10:15:05.000Z","pid":1}\n',
      );
      await createBackup(m.core, {}, { ...m.deps, now: at(3) });
      const list = await listBackups(m.core, 'darwin');
      assert.deepEqual(list.recoverable.map((copy) => copy.id).sort(), ['.slot-next-deadbeef', '.slot-prev-cafebabe']);
      assert.equal(list.lastRestore?.state, 'running', 'it did not finish');
      const shown = await runMain(['backup', 'list'], m.env, 'darwin', { backup: m.deps });
      assert.match(shown.stdout, /Recoverable, set aside when a restore was interrupted: \.slot-next-deadbeef/);
      assert.match(shown.stdout, /did not finish: backup restore before-restore undoes it/);
      await restoreBackup(m.core, BEFORE_RESTORE, {}, { ...m.deps, service: control, now: at(4) });
      assert.ok(existsSync(join(folder, '.slot-prev-cafebabe')), 'never removed silently');
      // Restorable by its name, giving up the slot's copy on purpose, once the service took the undo up.
      tookUp(m);
      await restoreBackup(m.core, '.slot-prev-cafebabe', {}, { ...m.deps, service: control, now: at(5) });
      assert.ok(!existsSync(join(folder, '.slot-prev-cafebabe')), 'put back, it has done its work');
      assert.ok(existsSync(join(folder, '.slot-next-deadbeef')));
    } finally {
      close(m);
    }
  },
);

test(
  'a crash that left only the slot’s copy out of place: the refusal names it with its command, and restoring it needs no flag',
  POSIX,
  async () => {
    const m = machine();
    try {
      m.events.close();
      const control = service(false).control;
      const first = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
      const second = await createBackup(m.core, {}, { ...m.deps, now: at(2) });
      await restoreBackup(m.core, first.id, {}, { ...m.deps, service: control, now: at(3) });
      tookUp(m);
      const folder = backupsFolder(m.dataDir);
      // As a crash between the swap's two renames leaves it: the slot gone, only its copies there.
      cpSync(join(folder, BEFORE_RESTORE), join(folder, '.slot-next-deadbeef'), { recursive: true });
      renameSync(join(folder, BEFORE_RESTORE), join(folder, '.slot-prev-cafebabe'));
      writeFileSync(
        join(folder, '.last-restore.json'),
        `{"version":1,"id":"${second.id}","state":"running","at":"2026-11-20T10:15:04.000Z","pid":1}\n`,
      );
      for (const id of [second.id, BEFORE_RESTORE]) {
        await assert.rejects(
          restoreBackup(m.core, id, {}, { ...m.deps, service: control, now: at(5) }),
          (error: unknown) => {
            assert.ok(error instanceof CommsError);
            assert.match(error.message, /a crash left it as \.slot-next-deadbeef and \.slot-prev-cafebabe/);
            assert.match(
              String(error.hint),
              /Put back \.slot-next-deadbeef, what was there before the restore that was cut short, with the command backup restore \.slot-next-deadbeef; or \.slot-prev-cafebabe, .* with the command backup restore \.slot-prev-cafebabe\. It needs no --replace-before-restore\./,
            );
            return true;
          },
          id,
        );
      }
      const shown = await runMain(['backup', 'list'], m.env, 'darwin', { backup: m.deps });
      assert.match(shown.stdout, /did not finish: backup restore \.slot-next-deadbeef undoes it/);
      // The command it names, as it is: no flag.
      await restoreBackup(m.core, '.slot-next-deadbeef', {}, { ...m.deps, service: control, now: at(6) });
      const list = await listBackups(m.core, 'darwin');
      assert.equal(list.lastRestore, null, 'done');
      assert.deepEqual(
        list.recoverable.map((copy) => copy.id),
        ['.slot-prev-cafebabe'],
        'the other is never removed',
      );
      assert.ok(list.beforeRestore !== null, 'the slot is in its place again');
    } finally {
      close(m);
    }
  },
);

test(
  'a second restore of the same backup still finds it whole: every database copy is one self-contained file',
  POSIX,
  async () => {
    const m = machine();
    try {
      m.events.close();
      const taken = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
      const copy = join(taken.path, 'state', 'events', 'events.sqlite');
      const header = readFileSync(copy).subarray(18, 20);
      assert.deepEqual([...header], [1, 1], 'rollback journal, not WAL');
      const control = service(false).control;
      await restoreBackup(m.core, taken.id, {}, { ...m.deps, service: control, now: at(2) });
      assert.deepEqual(readdirSync(join(taken.path, 'state', 'events')).sort(), ['events.sqlite', 'secrets']);
      tookUp(m);
      await restoreBackup(m.core, taken.id, {}, { ...m.deps, service: control, now: at(3) });
    } finally {
      close(m);
    }
  },
);

test(
  'the event database goes back only to an event service that switches it off and keeps your own settings',
  POSIX,
  async () => {
    const m = machine();
    try {
      m.events.close();
      const taken = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
      const control = service(false).control;
      const refused = (reason: string) => (error: unknown) => {
        assert.ok(error instanceof CommsError);
        assert.equal(error.details?.reason, reason);
        return true;
      };
      // One from before the restore note, one that switches off but writes no settings back, and one that writes them
      // back but lets a counter go backwards: each too old.
      for (const code of [
        '// an event service from before the restore note\n',
        "const done = 'events.restored-switched-off';\n",
        "const kept = 'events.restored-kept-live';\n",
        "const counted = 'events.restored-counters-kept';\n",
        "const usage = 'events.restored-usage-kept';\n",
        // One that keeps usage and version numbers but would undo a revocation made since the backup.
        "const versions = 'events.restored-versions-kept';\n",
      ]) {
        eventsRuntime(m.dataDir, '0.37.0-events-daemon', code);
        await assert.rejects(
          restoreBackup(m.core, taken.id, {}, { ...m.deps, service: control, now: at(2) }),
          refused('EVENTS_RUNTIME_TOO_OLD'),
        );
      }
      // None installed at all: refused too, saying install or update first.
      rmSync(join(m.dataDir, 'launch', 'events-daemon.current'));
      await assert.rejects(
        restoreBackup(m.core, taken.id, {}, { ...m.deps, service: control, now: at(2) }),
        (error: unknown) => {
          refused('EVENTS_RUNTIME_MISSING')(error);
          assert.match(String((error as CommsError).hint), /Install or update Agent Comms first/);
          return true;
        },
      );
      assert.equal((await listBackups(m.core, 'darwin')).beforeRestore, null, 'nothing was touched');
      eventsRuntime(m.dataDir, '0.38.0-events-daemon', "const audit = 'events.restored-revocations-kept';\n");
      const result = await restoreBackup(m.core, taken.id, {}, { ...m.deps, service: control, now: at(3) });
      assert.equal(result.collection, 'off');
      // The note carries the live database's own settings — none here: this made-up database has none of those tables.
      const note = JSON.parse(read(join(m.stateDir, 'events', 'disable-on-start.json')));
      assert.equal(note.version, 3);
      assert.match(note.id, /^[0-9a-f]{16}$/);
      // Bound to its restore: the last restore's record names the same restore id.
      const last = JSON.parse(read(join(backupsFolder(m.dataDir), '.last-restore.json')));
      assert.match(note.restore, /^[0-9a-f]{16}$/);
      assert.equal(note.restore, last.restoreId);
      assert.deepEqual(note.kept, {
        version: 1,
        tables: {},
        counters: {},
        usage: {},
        parents: {},
        floors: {},
        revocations: {},
      });
      assert.equal(result.eventSettings, 'live');
      // Until the service has started once and acted on it, no event service that would not read the note goes in —
      // an older one, or one not named — and one that reads it always may, so a fixed release can always be installed.
      const runtimeDir = (folder: string) => join(m.dataDir, 'runtime', folder);
      await assert.rejects(
        refuseWhileRestoreNotePending(m.stateDir, 'installing the event service', runtimeDir('0.37.0-events-daemon')),
        refused('RESTORE_NOTE_PENDING'),
      );
      await assert.rejects(
        refuseWhileRestoreNotePending(m.stateDir, 'installing the event service'),
        /waits until the event service has started once/,
      );
      await refuseWhileRestoreNotePending(
        m.stateDir,
        'installing the event service',
        runtimeDir('0.38.0-events-daemon'),
      );
      // A rollback with no event service to send back is not the note's business.
      const config = await m.core.config.load();
      await updateRollbackChange(m.core).plan(config);
      rmSync(join(m.stateDir, 'events', 'disable-on-start.json'));
      await refuseWhileRestoreNotePending(m.stateDir, 'installing the event service');
    } finally {
      close(m);
    }
  },
);

test('a restore renews its note while it works, so a long one is never taken as stale', POSIX, async () => {
  const m = machine();
  try {
    m.events.close();
    const taken = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
    let tick = 0;
    const clock = () => new Date(Date.UTC(2026, 10, 20, 10, 16, 0) + tick++ * 1000);
    const notes: string[] = [];
    const restoring = join(m.stateDir, 'events', 'restoring.json');
    const control: EventServiceControl = {
      running: async () => true,
      stop: async () => {
        for (let look = 0; look < 6; look += 1) {
          if (existsSync(restoring)) notes.push(JSON.parse(read(restoring)).at);
          await new Promise((done) => setTimeout(done, 30));
        }
      },
      start: async () => undefined,
    };
    await restoreBackup(m.core, taken.id, {}, { ...m.deps, service: control, now: clock, heartbeatMs: 10 });
    assert.ok(new Set(notes).size > 1, `renewed: ${notes.join(', ')}`);
  } finally {
    close(m);
  }
});

test(
  'a restore checks the backup whole before it touches anything, and refuses a newer version, a link or a gap',
  POSIX,
  async () => {
    const m = machine();
    try {
      const taken = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
      writeFileSync(join(m.stateDir, 'slack', 'drafts', 'd1.json'), '{"text":"changed since"}\n');
      const { calls, control } = service(true);
      const refused = async (why: RegExp | string, code: string) =>
        assert.rejects(restoreBackup(m.core, taken.id, {}, { ...m.deps, service: control }), (error: unknown) => {
          assert.ok(error instanceof CommsError);
          assert.equal(error.code, code);
          assert.match(error.message, typeof why === 'string' ? new RegExp(why) : why);
          return true;
        });
      // A file gone from it.
      const draft = join(taken.path, 'state', 'slack', 'drafts', 'd1.json');
      const kept = read(draft);
      rmSync(draft);
      await refused(/is not whole \(its state part holds \d+ files/, 'BAD_DATA');
      writeFileSync(draft, kept);
      chmodSync(draft, 0o600);
      // A link inside it.
      symlinkSync(join(m.elsewhere), join(taken.path, 'state', 'planted'));
      await refused(/its state part holds a link, planted/, 'BAD_DATA');
      unlinkSync(join(taken.path, 'state', 'planted'));
      // Made by a newer version.
      const manifest = join(taken.path, 'manifest.json');
      const written = JSON.parse(read(manifest)) as BackupManifest;
      writeFileSync(manifest, JSON.stringify({ ...written, from: '99.0.0' }));
      await refused(/made by Agent Comms 99\.0\.0, newer than this one/, 'NEEDS_NEWER_RELEASE');
      assert.deepEqual(calls, [], 'the service was not even asked');
      assert.equal(read(join(m.stateDir, 'slack', 'drafts', 'd1.json')), '{"text":"changed since"}\n');
      assert.equal((await listBackups(m.core)).beforeRestore, null, 'no backup was taken for it');
      for (const [id, code] of [
        ['../config', 'USAGE'],
        ['nothing', 'USAGE'],
        ['20261120T101599Z-0.37.0', 'NOT_FOUND'],
      ] as const) {
        await assert.rejects(restoreBackup(m.core, id, {}, { ...m.deps, service: control }), (error: unknown) => {
          assert.ok(error instanceof CommsError);
          assert.equal(error.code, code, id);
          return true;
        });
      }
    } finally {
      close(m);
    }
  },
);

test('a data folder inside the configuration or state folder is refused: a backup would hold itself', async () => {
  const home = tempDir('comms-backups-nested-');
  const env = {
    HOME: home,
    AGENT_COMMS_CONFIG_DIR: join(home, 'config'),
    AGENT_COMMS_DATA_DIR: join(home, 'config', 'data'),
    AGENT_COMMS_UPDATE_CHECK: 'off',
  };
  const core = openCore({ env, caller: CORE_CALLER });
  await assert.rejects(
    createBackup(core, {}, { env, system: standInSystem('darwin').system }),
    /inside the configuration folder/,
  );
});

const ATTESTED = async (): Promise<DesktopOrigin> => ({
  ok: true,
  build: 'release',
  identifier: 'com.cueplusplus.agentcomms',
});
const UNATTESTED = async (): Promise<DesktopOrigin> => ({ ok: false, reason: 'unattested-platform' });

test('backup commands are the person’s alone; a restore and update --no-backup take the person’s own origin', async () => {
  const m = machine();
  try {
    for (const marker of [
      { CLAUDECODE: '1', reason: 'AGENT_MARKER' },
      { [MCP_SERVER_MARKER]: 'core', reason: 'MCP_SERVER_PROCESS' },
    ]) {
      const { reason, ...set } = marker;
      for (const words of [
        ['backup', 'list'],
        ['backup', 'create'],
        ['backup', 'restore', `20261120T101501Z-${VERSION}`],
        ['update', '--no-backup'],
      ]) {
        const run = await runMain(['--json', ...words], { ...m.env, ...set }, 'darwin', { backup: m.deps });
        assert.equal(run.code, 10, `${words.join(' ')}: ${run.stdout}`);
        assert.equal((run.json().error as { details?: { reason?: unknown } }).details?.reason, reason);
      }
    }
    assert.ok(!existsSync(backupsFolder(m.dataDir)), 'nothing was backed up');

    for (const words of [
      ['backup', 'list', '--reason', 'why'],
      ['backup', 'create', '--no-backup'],
      ['backup', 'create', '--settings'],
      ['paths', '--reason', 'why'],
    ]) {
      const run = await runMain(['--json', ...words], m.env, 'darwin', { backup: m.deps });
      assert.equal(run.code, 64, `${words.join(' ')}: ${run.stdout}`);
    }

    const made = await runMain(
      ['--json', 'backup', 'create', '--reason', 'before trying the new judge'],
      m.env,
      'darwin',
      { backup: m.deps },
    );
    assert.equal(made.code, 0, made.stdout + made.stderr);
    const data = made.json().data as { id: string; manifest: BackupManifest };
    assert.equal(data.manifest.reason, 'before trying the new judge');
    const listed = await runMain(['backup', 'list'], m.env, 'darwin', { backup: m.deps });
    assert.equal(listed.code, 0, listed.stderr);
    assert.match(
      listed.stdout,
      new RegExp(`${data.id}  before trying the new judge, on ${VERSION.replace(/\./g, '\\.')}`),
    );

    // Not at an interactive terminal, and nothing attests the app: no restore, and no update without a backup.
    for (const words of [
      ['backup', 'restore', data.id],
      ['update', '--no-backup'],
    ]) {
      const refused = await runMain(['--json', ...words], m.env, 'darwin', {
        backup: { ...m.deps, restoreAvailable: true },
        appOrigin: UNATTESTED,
      });
      assert.equal(refused.code, 10, refused.stdout);
      assert.equal((refused.json().error as { details?: { reason?: unknown } }).details?.reason, 'ORIGIN_UNATTESTED');
    }
    assert.equal((await restoreLines(m)).length, 0, 'nothing was restored');
    // The app, attested, may.
    m.events.close();
    const restored = await runMain(['--json', 'backup', 'restore', data.id], m.env, 'darwin', {
      backup: { ...m.deps, service: service(false).control, restoreAvailable: true },
      appOrigin: ATTESTED,
    });
    assert.equal(restored.code, 0, restored.stdout);
    assert.equal((await restoreLines(m))[0]?.origin, 'app');

    // Held in this release (the owner, 2026-11-20: backups now, Restore later): without the test seam, even the attested
    // app's restore is refused, and nothing more is restored.
    const held = await runMain(['--json', 'backup', 'restore', data.id], m.env, 'darwin', {
      backup: { ...m.deps, service: service(false).control },
      appOrigin: ATTESTED,
    });
    assert.equal(held.code, 64, held.stdout);
    assert.match(String((held.json().error as { message?: unknown }).message), /not available in this release yet/);
    assert.equal((await restoreLines(m)).length, 1, 'the held restore changed nothing');
  } finally {
    close(m);
  }
});

test('Search’s Delete everything deletes every backup whole, the slot too, with the folder and its key', {
  skip: WINDOWS_LATER,
}, async () => {
  const machine = searchMachine({ enabled: 'on' });
  mkdirSync(join(machine.stateDir, 'search', 'inbox'), { recursive: true });
  writeFileSync(join(machine.stateDir, 'search', 'inbox', '2026-11-20-1.jsonl'), 'sealed-line\n');
  await machine.secrets.set('search-index', JSON.stringify({ v: 1, keyId: 'fake-key-id-0001', key: 'AAAA' }));
  const deps = { backup: { system: machine.deps.system, platform: 'darwin' as const }, search: machine.deps };
  const made = await runMain(['--json', 'backup', 'create'], machine.env, 'darwin', deps);
  assert.equal(made.code, 0, made.stdout);
  const folder = backupsFolder(machine.core.paths.dataDir);
  assert.ok(existsSync(join(folder, (made.json().data as { id: string }).id, 'search', 'inbox')));
  mkdirSync(join(folder, BEFORE_RESTORE));

  const deleted = await runMain(['--json', 'search', 'delete', '--all', '--confirm'], machine.env, 'darwin', deps);
  assert.equal(deleted.code, 0, deleted.stdout);
  assert.equal((deleted.json().data as { backupsDeleted: number }).backupsDeleted, 2);
  assert.deepEqual(
    readdirSync(folder).filter((name) => !name.startsWith('.')),
    [],
    'no backup is left holding what was deleted',
  );
  assert.ok(!existsSync(join(machine.stateDir, 'search')));
  assert.ok(!machine.secrets.values.has('search-index'));
});

/**
 * A stand-in events-daemon launcher, where the real one is: `--json status` says whether its lock is there; `stop`
 * leaves a request beside it, or, told to by `stop-mode` beside the launcher, answers as an events CLI from before
 * `--for` would (`old`) or as a busy one (`busy`); `run` holds the lock until it finds that request, then lets go and
 * writes the clean-stop marker, as the service does. It ends by itself after 20 seconds whatever happens, so nothing
 * outlives the test.
 */
function standInLauncher(m: Machine): string {
  const launch = join(m.dataDir, 'launch');
  mkdirSync(launch, { recursive: true });
  const launcher = join(launch, 'events-daemon');
  const program = `#!${process.execPath}
const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } = require('node:fs');
const { dirname, join } = require('node:path');
const here = dirname(process.argv[1]);
const argv = process.argv.slice(2);
const state = argv[argv.indexOf('--state-dir') + 1];
const events = join(state, 'events');
const lock = join(events, 'events.lock');
const request = join(events, 'stop-request');
appendFileSync(join(here, 'launcher.log'), JSON.stringify(argv.filter((word) => !word.startsWith('/'))) + '\\n');
const mode = existsSync(join(here, 'stop-mode')) ? readFileSync(join(here, 'stop-mode'), 'utf8').trim() : 'now';
const command = argv.find((word) => ['status', 'stop', 'run'].includes(word));
if (command === 'status') {
  process.stdout.write(JSON.stringify({ owner: existsSync(lock) ? 'running' : 'not-running' }) + '\\n');
} else if (command === 'stop') {
  if (argv.includes('--for') && mode === 'old') {
    process.stderr.write("error: unknown option '--for'\\n");
    process.exit(1);
  }
  if (mode === 'busy') {
    process.stderr.write('the local event service did not answer in time\\n');
    process.exit(75);
  }
  writeFileSync(request, argv.includes('--for') ? argv[argv.indexOf('--for') + 1] : 'request');
} else if (command === 'run') {
  mkdirSync(events, { recursive: true });
  writeFileSync(lock, String(process.pid), { flag: 'wx' });
  const done = (reason) => {
    rmSync(lock, { force: true });
    rmSync(request, { force: true });
    writeFileSync(join(events, 'last-stop.json'), JSON.stringify({ version: 1, pid: process.pid, at: new Date().toISOString(), reason }));
    process.exit(0);
  };
  const timer = setInterval(() => { if (existsSync(request)) done(readFileSync(request, 'utf8')); }, 50);
  setTimeout(() => { clearInterval(timer); done('signal'); }, 20000);
}
`;
  writeFileSync(launcher, program, { mode: 0o700 });
  return launcher;
}

test(
  'the event service is stopped for a restore through its own CLI — a plain stop only for one that knows no --for — and started again, detached',
  POSIX,
  async () => {
    const m = machine();
    standInLauncher(m);
    const lock = join(m.stateDir, 'events', 'events.lock');
    const marker = () => JSON.parse(read(join(m.stateDir, 'events', 'last-stop.json'))) as { reason: string };
    const control = eventServiceControl(m.core, m.env, 'darwin');
    try {
      m.events.close();
      const taken = await createBackup(m.core, {}, { ...m.deps, now: at(1) });
      await control.start();
      assert.ok(existsSync(lock), 'started, and answering');
      // The restore with no stand-in for the service: it asks the launcher.
      const result = await restoreBackup(m.core, taken.id, {}, { ...m.deps, now: at(2) });
      assert.equal(result.service, 'started');
      assert.ok(existsSync(lock), 'running again after the restore');
      assert.equal(marker().reason, 'restore', 'the clean stop for a restore: the app keeps its switch on');
      const asked = read(join(m.dataDir, 'launch', 'launcher.log'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as string[]);
      for (const words of asked) {
        assert.deepEqual(
          words.filter((word) => word.startsWith('--') && word !== '--json' && word !== '--for'),
          ['--config-dir', '--state-dir', '--data-dir', '--secrets-dir'],
        );
      }
      assert.deepEqual(
        asked.filter((words) => words.includes('stop')).map((words) => words.slice(-3)),
        [['stop', '--for', 'restore']],
      );
      // A busy service, or one that did not answer in time: refused, and left running — never a plain stop.
      writeFileSync(join(m.dataDir, 'launch', 'stop-mode'), 'busy');
      tookUp(m);
      await assert.rejects(
        restoreBackup(m.core, taken.id, {}, { ...m.deps, now: at(3) }),
        /the event service did not stop \(the local event service did not answer in time\), so nothing was restored, and it still runs/,
      );
      assert.ok(existsSync(lock), 'still running');
      // An events CLI from before --for: its plain clean stop.
      writeFileSync(join(m.dataDir, 'launch', 'stop-mode'), 'old');
      tookUp(m);
      await restoreBackup(m.core, taken.id, {}, { ...m.deps, now: at(4) });
      assert.equal(marker().reason, 'request');
      assert.ok(existsSync(lock), 'running again');
    } finally {
      rmSync(join(m.dataDir, 'launch', 'stop-mode'), { force: true });
      await control.stop().catch(() => undefined);
      close(m);
    }
    assert.ok(!existsSync(lock), 'nothing is left running');
  },
);
