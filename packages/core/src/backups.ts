import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { chmod, lstat, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { AuditRecord } from './audit.ts';
import { BACKUP_EVENT_MASTER_KEYS, eventMasterKeysOf } from './backup-keys.ts';
import { serverFacts } from './channel-servers.ts';
import { type Config, parseConfig, READABLE_CONFIG_VERSIONS, secretsStoreOf } from './config.ts';
import type { Core } from './core.ts';
import { DESKTOP_RELEASE_IDENTIFIER, DESKTOP_TEST_IDENTIFIER, TEST_PROFILE_MARKER } from './desktop-origin.ts';
import { CommsError, toCommsError } from './errors.ts';
import {
  EVENTS_KEPT_LIVE,
  type KeptLive,
  quotedSqlName,
  readKeptLive,
  readKeptMeta,
  writeKeptMeta,
} from './events-kept-live.ts';
import { ensurePrivateDir, FILE_MODE, syncDirectory, writeFileAtomic } from './fs.ts';
import { launcherCli, launcherName, launcherPaths, readPointer } from './launcher.ts';
import { credentialsLockPath, withFileLock } from './lock.ts';
import { homeForDiscovery, homeOf } from './paths.ts';
import {
  type BackupState,
  ensureSearchFolder,
  excludeFromTimeMachine,
  type SearchSystem,
  searchPaths,
  systemRunner,
} from './search/folder.ts';
import { loadSearchSqlite } from './search/sqlite.ts';
import { strictestConfig } from './strictest-config.ts';
import { withPersonUpdateLock } from './update-lock.ts';
import { VERSION } from './version.ts';
import { compareVersions } from './versions.ts';

/**
 * Backups before updates (design 2026-11-20-backups-before-updates): one folder per backup, `<data>/backups/<id>/`, with a
 * `manifest.json` saying what it holds, from which version, for which update, and each part's size.
 *
 * - **What (§1):** all of Agent Comms' data: the configuration folder's own files; the secrets folder, byte for byte; the
 *   app's `event-service.json` and `settings.json`; the whole state folder; and Search's folder, under Search's own
 *   lock. Every SQLite database is a consistent copy of a live WAL database (`VACUUM INTO`). Left out: what is in flight
 *   or one running process's own (`STATE_LEFT_OUT`), and links, which are never followed — each one skipped is named
 *   in the manifest. Never the macOS Keychain, the runtimes and launchers, or downloads.
 * - **Where (§2):** the folder 700, every file 600, each flushed to disk before the backup is renamed into place whole,
 *   left out of Time Machine once (`tmutil addexclusion`). The last `BACKUP_KEEP`, and beside them one slot of its own,
 *   `before-restore`, which no rotation removes and the next restore replaces. One that fails leaves
 *   `last-failure.json` beside them until one is made.
 * - **Restore puts back data, and never loosens or re-arms anything (§4, the lead's decision of 2026-11-20).** By
 *   default the state folder's data and Search; never approvals, standing approvals, send records, the audit log,
 *   taint, single-use plans, update records (`NEVER_RESTORED`), and the configuration, keys and the app's settings
 *   only with `--settings` (`SETTINGS_ONLY`), with every epoch kept at its live height so nothing a `never` or a
 *   `standing off` voided comes back. The event database comes back with collection switched off. A restore appends
 *   its own audit line.
 *
 * The commands are the person's alone (`backup-command.ts`): no tool reaches these, and an update calls `createBackup`
 * itself before it changes anything.
 */

export const BACKUP_KEEP = 3;
const BACKUPS_DIR = 'backups';
const MANIFEST = 'manifest.json';
const FAILURE = 'last-failure.json';
const FORMAT = 1;
const LOCK = '.lock';
const EXCLUDED = '.backup-excluded';
const STAGING = '.incomplete-';
/** A snapshot for the `before-restore` slot, whole, before it is swapped in; and the slot it replaces, until it has. */
const SLOT_NEXT = '.slot-next-';
const SLOT_PREV = '.slot-prev-';
/** What the last restore did: `running` while it works — so one there now did not finish — `failed`, or `done`. */
const LAST_RESTORE = '.last-restore.json';
/**
 * What the last restore left in the folders an undo puts back, file by file — path, size, time and SHA-256 (§4, eighth
 * review round): an undo is exact only when every file is still so, and none has come or gone.
 */
const LAST_RESTORE_WRITTEN = '.last-restore-written.json';
/** How many of the files changed since a restore its undo names. */
const CHANGED_SHOWN = 20;
/**
 * A copy a crash may leave set aside — a slot's next or previous snapshot, or an earlier release's moved-aside slot —
 * shown by `backup list` as recoverable, restorable by its name, and never removed by any cleanup.
 */
const RECOVERABLE = /^\.(slot-next|slot-prev|restore-source)-[0-9a-f]{8}$/;
/** The one slot the backup taken before a restore is kept in: outside the rotation, replaced by the next restore. */
export const BEFORE_RESTORE = 'before-restore';
/** A backup's name: its UTC time, the version that made it and, for an update, the one it goes to. No separators. */
const ID_PATTERN = /^\d{8}T\d{6}Z-[0-9A-Za-z][0-9A-Za-z.+-]{0,100}$/;
/** What a version may be when it goes into a folder's name, or is shown. */
const NAME_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,40}$/;
const REASON_MAX = 120;
const LINKS_MAX = 100;
/** A backup or a restore waits this long for another to finish; one whose holder has gone is taken over after `STALE_MS`. */
const LOCK_WAIT_MS = 3 * 60_000;
const STALE_MS = 2 * 60_000;
const RENEW_MS = 20_000;
/** How often a restore says again that it is under way (`restoring.json`), so a long one is never taken as stale. */
const HEARTBEAT_MS = 60_000;

/** The parts a backup can hold, in the order a restore puts them back. */
export const BACKUP_PARTS = ['config', 'secrets', 'app', 'state', 'search'] as const;
export type BackupPartName = (typeof BACKUP_PARTS)[number];

/** The app's own files in its settings folder: its record of the event service, and its Settings. */
export const APP_FILES = ['event-service.json', 'settings.json'] as const;

/**
 * `<state>/events/restoring.json` while a restore is under way, `{"version":1,"pid":…,"at":"<ISO>"}`, its time renewed
 * every minute: the desktop app's supervisor starts nothing while it is there, fresh, and its process is the restore.
 */
export const RESTORING_FILE = 'restoring.json';

/**
 * `<state>/events/disable-on-start.json`: a restore put the event database back, so the service switches collection off
 * as it starts — as `disable-all` leaves it — before anything the restored database holds can run, and removes it.
 */
export const DISABLE_ON_START_FILE = 'disable-on-start.json';

/** Where the event service takes a note before it acts on it (§4): `disable-on-start.handled-…`. */
export const HANDLED_NOTE_PREFIX = 'disable-on-start.handled-';

interface PathWhy {
  readonly path: string;
  readonly why: string;
}

/**
 * What a backup leaves out of the state folder, by its path there — and what a restore leaves as it is — each with why.
 * Besides these, wherever they are: locks (`*.lock`), files being written (`*.tmp`), SQLite's side files
 * (`*.sqlite-wal`, `-shm`, `-journal`, folded into the consistent copy of their database), links, and anything that is
 * not a regular file or a folder.
 */
export const STATE_LEFT_OUT: readonly PathWhy[] = Object.freeze([
  { path: 'events/instance.json', why: "the running event service's own record of itself: its process and socket" },
  { path: 'events/control.token', why: 'the running event service’s control token, made anew at each start' },
  { path: 'events/socket', why: "the running event service's control socket" },
  { path: 'events/last-stop.json', why: 'the last run’s clean-stop marker, which the restore itself writes' },
  { path: 'events/service.log', why: 'what the running service prints, appended while it runs and capped at 1 MB' },
  { path: `events/${RESTORING_FILE}`, why: 'says a restore is under way, for as long as it is' },
  { path: `events/${DISABLE_ON_START_FILE}`, why: 'says the next start switches collection off, until it has' },
  {
    path: `events/${HANDLED_NOTE_PREFIX}*`,
    why: 'a restore’s note the service has taken, waiting to be removed: acted on, or about to be',
  },
  { path: 'gateway/<connection>.<pid>.json', why: 'each running gateway’s status of itself, removed when it ends' },
  { path: 'flows', why: 'Gmail sign-ins in progress, each good for minutes' },
  { path: 'slack/flows', why: 'Slack sign-ins in progress and their listeners’ logs, each good for minutes' },
  { path: 'search', why: 'Search’s own part, taken under its lock' },
]);

/**
 * What a restore never puts back from the state folder, whatever it is asked: each stays exactly as it is live, so no
 * approval is re-armed, nothing a person revoked comes back, and the audit log stays append-only (§4).
 */
export const NEVER_RESTORED: readonly PathWhy[] = Object.freeze([
  { path: 'approvals', why: 'approvals and their single-use claim markers: none is ever re-armed' },
  { path: 'standing', why: 'standing approvals’ uses: a revoked or spent one stays so' },
  { path: 'sends', why: 'send records, and the rate counts read from them' },
  { path: 'audit', why: 'the audit log stays append-only; the restore adds its own line' },
  { path: 'taint', why: 'what is marked untrusted stays marked' },
  { path: 'plans', why: 'single-use plan tokens: none is ever re-armed' },
  { path: 'resend/prepared', why: 'messages prepared to send: none is ever re-armed' },
  { path: 'resend/sends', why: "Resend's send records" },
  { path: 'resend/throttle.json', why: "Resend's rate counts" },
  { path: 'slack/app-posts', why: 'what the app posted, which its edits and deletions are checked against' },
  { path: 'update-check.json', why: 'this Mac’s update record: its pause and its notices' },
  { path: 'update-held.json', why: 'the releases a rollback holds back' },
  { path: 'update-job.json', why: 'the background update job’s own record' },
  { path: 'sigstore', why: 'the trust root release checks read, fetched again from Sigstore' },
  { path: 'events/secrets', why: 'the event service’s keys: a removed connection’s key never comes back' },
  {
    path: 'takes',
    why: 'which session has each message, and which are done: a take ended or made since the backup stays as it is',
  },
  { path: 'orphaned-secrets.jsonl', why: 'secrets waiting to be removed: an old list never removes a live one' },
]);

const GATEWAY_STATUS = /^gateway\/[^/]+\.\d+\.json$/;
const SQLITE_SIDE = /\.sqlite-(wal|shm|journal)$/;
/** A note the event service took to a handled name (§4), and anything inside one that is a folder. */
const HANDLED_NOTE = /^events\/disable-on-start\.handled-[^/]+(\/.*)?$/;

export interface BackupPart {
  readonly part: BackupPartName;
  /** Where it was taken from, as this machine named it then. Never where a restore writes: that is today's folders. */
  readonly from: string;
  /** Its folder inside the backup: its own name, always. */
  readonly in: string;
  readonly files: number;
  readonly bytes: number;
  /** Links found in it and never followed, by their path inside the part. */
  readonly links: readonly string[];
}

export interface BackupManifest {
  readonly format: typeof FORMAT;
  readonly id: string;
  readonly createdAt: string;
  /** The Agent Comms version that made it. */
  readonly from: string;
  /** The version an update was going to, or null. */
  readonly to: string | null;
  /** Why: `update`, `before restore`, or the person's own words. */
  readonly reason: string;
  /** The backup a restore was about to put back, when this one was taken just before it. */
  readonly beforeRestoreOf: string | null;
  readonly parts: readonly BackupPart[];
  readonly bytes: number;
}

export interface BackupListed {
  readonly id: string;
  readonly path: string;
  /** Null when its manifest could not be read: the folder is there, but no restore will use it. */
  readonly manifest: BackupManifest | null;
}

export interface BackupList {
  readonly folder: string;
  readonly keep: number;
  /** The last `keep`, newest first. */
  readonly backups: readonly BackupListed[];
  /** The slot of its own: what was there before the last restore, or null. */
  readonly beforeRestore: BackupListed | null;
  /** Copies a crash left set aside, restorable by name; a manifest of null is one that was never finished. */
  readonly recoverable: readonly BackupListed[];
  /** The last restore, when it failed or did not finish: until it is undone, only `before-restore` is restored. */
  readonly lastRestore: LastRestore | null;
  readonly timeMachine: BackupState | null;
}

export interface BackupMade {
  readonly id: string;
  readonly path: string;
  readonly manifest: BackupManifest;
  /** Whether the backups folder is left out of Time Machine. */
  readonly timeMachine: BackupState;
  /** The oldest backups removed after this one was written whole. */
  readonly removed: readonly string[];
  /** Links found and never followed, as `<part>/<path>`. */
  readonly links: readonly string[];
}

/** What the last restore did, as `.last-restore.json` keeps it. */
export interface LastRestore {
  readonly id: string;
  readonly state: 'running' | 'failed' | 'done';
  readonly at: string;
  /** This restore's own id: the event database's note carries it, and the service acts only on a note that matches. */
  readonly restoreId?: string | undefined;
}

/** The last backup that failed, as `last-failure.json` keeps it until one is made. */
export interface BackupFailure {
  readonly at: string;
  readonly reason: string;
}

export interface RestoreResult {
  readonly id: string;
  /** The backup of what was there before: the `before-restore` slot, which restoring undoes this one. */
  readonly before: string;
  /** Whether settings and keys were put back too (`--settings`). */
  readonly settings: boolean;
  /** The parts put back, in order. */
  readonly restored: readonly BackupPartName[];
  /** The parts this backup does not hold, left as they are. */
  readonly left: readonly BackupPartName[];
  /** What a restore leaves exactly as it is live, by its path in the state folder, and the settings it did not repair. */
  readonly keptLive: readonly string[];
  /**
   * With `--settings`, each settings or secret file repaired — missing or unreadable here, and put back — as
   * `<part>/<path>`; and those the backup holds that were left as they are, with why.
   */
  readonly settingsRepaired: readonly string[];
  readonly settingsLeft: readonly string[];
  /**
   * Whether `config.json` was repaired because the one here was missing or did not load: then it came back at its
   * strictest (`STRICTEST_KNOBS`), and no secret file came back at all — each connection asks for a sign-in again.
   */
  readonly settingsStrictest: boolean;
  /**
   * After any settings repair: whether every outstanding approval was voided — every pending or approved one of every
   * kind marked expired through the approvals store, and every send epoch and the standing epoch raised — and how many
   * were marked.
   */
  readonly approvalsVoided: boolean;
  readonly approvalsExpired: number;
  /** Links in the live folders, or in the way of a file, left exactly as they are, as `<part>/<path>`. */
  readonly linksLeft: readonly string[];
  /**
   * `off`: the event database was put back, and the service, as it starts, switches collection off and every workflow,
   * judge kind and subscriber with it: each needs its approval again.
   */
  readonly collection: 'off' | 'unchanged';
  /**
   * The event database's person-only settings (`EVENTS_KEPT_LIVE`): `live`, kept at their live values; `before-restore`,
   * for an undo, as the before-restore copy holds them — what was there before the restore it undoes, never a database
   * made since; `backup`, the backup's own, because no live values could be read here — no live database, or one that
   * would not open — with everything still switched off; `unchanged`, the event database was not put back.
   */
  readonly eventSettings: 'live' | 'before-restore' | 'backup' | 'unchanged';
  /**
   * An undo of a restore the event service had not yet taken up, and since which nothing changed (§4, sixth to eighth
   * rounds): the before-restore slot put back exactly — nothing switched off, nothing written back — what it put aside
   * kept as the new before-restore copy, and the restore's note and record removed.
   */
  readonly undidPending: boolean;
  /** For an undo: `exact` (`undidPending`), or `restore` — a restore like any other, switched off. Null otherwise. */
  readonly undo: 'exact' | 'restore' | null;
  /**
   * For an undo of a restore the event service had not taken up: what changed in its folders since that restore — each
   * `<part>/<path> (new|gone|changed)`, at most 20 — which made it a restore like any other. Empty otherwise.
   */
  readonly changedSinceRestore: readonly string[];
  /** Databases here that the backup does not hold, left exactly as they are, as `<part>/<path>`: never removed (§4). */
  readonly keptDatabases: readonly string[];
  /**
   * The before-restore copy this restore replaced, when nothing else holds its event database's own rows: kept aside
   * under this name, recoverable (`backup restore <name>`), never removed. Null when it was replaced as usual.
   */
  readonly slotKeptAside: string | null;
  /** `started`: running again. `not-running`: it was not running before. `not-started`: it was, and did not start. */
  readonly service: 'started' | 'not-running' | 'not-started';
  /** Why it did not start, when it did not. */
  readonly serviceNote?: string | undefined;
}

/** The event service, as a restore stops and starts it: its own CLI, through the launcher, unless a test brings one. */
export interface EventServiceControl {
  /** Whether a service owns this state folder now. */
  running(): Promise<boolean>;
  /** Asks it to stop cleanly for a restore, and resolves once it has let go of its database; throws when it did not. */
  stop(): Promise<void>;
  /** Starts it again, detached, as the app does, and resolves once it answers; throws when it did not. */
  start(): Promise<void>;
}

export interface BackupDeps {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  /** `tmutil`, and the platform it is asked on: stand-ins in tests. */
  readonly system?: SearchSystem | undefined;
  readonly now?: (() => Date) | undefined;
  /** The event service, for a restore. */
  readonly service?: EventServiceControl | undefined;
  /** How often a restore renews `restoring.json`: a test's short beat. */
  readonly heartbeatMs?: number | undefined;
  /** Test seam only: opens `backup restore` while it is held in this release (`RESTORE_AVAILABLE`). */
  readonly restoreAvailable?: boolean | undefined;
}

export interface BackupRequest {
  readonly reason?: string | undefined;
  readonly to?: string | null | undefined;
  readonly beforeRestoreOf?: string | undefined;
}

export interface RestoreRequest {
  /**
   * Repair settings too: put back only the configuration, secret and app settings files that are missing or unreadable
   * here — never one that reads — and then void every outstanding approval.
   */
  readonly settings?: boolean | undefined;
  /** Go on although the last restore failed or did not finish, giving up the `before-restore` copy it kept. */
  readonly replaceBeforeRestore?: boolean | undefined;
  /**
   * With `settings`, when `config.json` here is missing or does not parse: write the backup's at its strictest
   * (`strictestConfig`). Without it such a repair is refused, with a preview of what it would do.
   */
  readonly strictest?: boolean | undefined;
  /** Who restored it, for the audit line: the person at a terminal, or in the app. */
  readonly origin?: 'cli' | 'app' | undefined;
}

// ── Where ────────────────────────────────────────────────────────────────────────────────────────────────────────

export function backupsFolder(dataDir: string): string {
  return join(dataDir, BACKUPS_DIR);
}

function inside(path: string, folder: string): boolean {
  const between = relative(resolve(folder), resolve(path));
  return between === '' || (!between.startsWith('..') && !isAbsolute(between));
}

/** Refuses a data folder that is, or is inside, the configuration or state folder: a backup would hold itself. */
function refuseNestedData(core: Pick<Core, 'paths'>): void {
  const { dataDir, configDir, stateDir } = core.paths;
  const within = [configDir, stateDir].find((folder) => inside(dataDir, folder));
  if (within === undefined) return;
  throw new CommsError(
    'CONFIG',
    `the data folder (${dataDir}) is inside ${within === configDir ? 'the configuration' : 'the state'} folder, so a backup would hold itself; nothing was backed up or restored`,
    { hint: 'Give Agent Comms a data folder of its own (AGENT_COMMS_DATA_DIR or --data-dir), outside the others.' },
  );
}

/**
 * The folder the Agent Comms app keeps its own settings in, as Tauri names it from the app's identifier — the test
 * build's for a test profile (`scripts/local-test-release.sh` marks its config folder), the release's otherwise. Under
 * test, the account's real home is refused loudly, as every other look for user state there is (`homeForDiscovery`).
 */
export function appSupportFolder(
  core: Pick<Core, 'paths'>,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string {
  const identifier = existsSync(join(core.paths.configDir, TEST_PROFILE_MARKER))
    ? DESKTOP_TEST_IDENTIFIER
    : DESKTOP_RELEASE_IDENTIFIER;
  const home = homeForDiscovery(homeOf(env, platform), "the Agent Comms app's settings folder", env);
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', identifier);
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), identifier);
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), identifier);
}

// ── What is left out ─────────────────────────────────────────────────────────────────────────────────────────────

/** Leaves out a path, and what is under it, by its POSIX path inside a part's folder and its own name. */
type Skip = (rel: string, name: string) => boolean;

/** Wherever it is: a lock, a file being written by rename, or a SQLite side file. Never copied, never removed. */
function transient(name: string): boolean {
  return name.endsWith('.lock') || name.endsWith('.tmp') || SQLITE_SIDE.test(name);
}

/** Whether `rel` is one of `entries`, or under one. */
function listed(entries: readonly PathWhy[], rel: string): boolean {
  return entries.some((entry) => rel === entry.path || rel.startsWith(`${entry.path}/`));
}

function posix(path: string): string {
  return path.split('\\').join('/');
}

/** The other Agent Comms folders when they are inside `folder`, by their path there. */
function nestedFolders(core: Pick<Core, 'paths'>, folder: string): string[] {
  const { configDir, stateDir, secretsDir, dataDir, downloadsDir } = core.paths;
  return [configDir, stateDir, secretsDir, dataDir, downloadsDir]
    .filter((other) => resolve(other) !== resolve(folder) && inside(other, folder))
    .map((other) => posix(relative(resolve(folder), resolve(other))));
}

function under(rel: string, folders: readonly string[]): boolean {
  return folders.some((folder) => rel === folder || rel.startsWith(`${folder}/`));
}

/** The configuration folder's copy leaves out the other folders inside it, and transient files. */
function configSkip(core: Pick<Core, 'paths'>): Skip {
  const nested = nestedFolders(core, core.paths.configDir);
  return (rel, name) => transient(name) || under(rel, nested);
}

/** The state folder's copy leaves out `STATE_LEFT_OUT`, transient files, and the other folders inside it. */
function stateSkip(core: Pick<Core, 'paths'>): Skip {
  const nested = nestedFolders(core, core.paths.stateDir);
  return (rel, name) =>
    transient(name) ||
    listed(STATE_LEFT_OUT, rel) ||
    GATEWAY_STATUS.test(rel) ||
    HANDLED_NOTE.test(rel) ||
    under(rel, nested);
}

/** A restore of the state folder leaves out what its copy does, `NEVER_RESTORED`, and keys unless `settings`. */
function stateRestoreSkip(core: Pick<Core, 'paths'>): Skip {
  const copied = stateSkip(core);
  return (rel, name) => copied(rel, name) || listed(NEVER_RESTORED, rel);
}

/** Search's copy leaves out its locks, Delete everything's word to a run, and its Time Machine marker. */
const searchSkip: Skip = (_, name) => transient(name) || name === '.stop' || name === '.backup-excluded';

// ── Copying ──────────────────────────────────────────────────────────────────────────────────────────────────────

interface Size {
  files: number;
  bytes: number;
  links: string[];
}

/** A SQLite database by its name: copied whole and consistent, and put back through SQLite. */
function isDatabase(name: string): boolean {
  return name.endsWith('.sqlite');
}

/** Writes `data` at `target`, where nothing is yet, 600, and flushes it to disk. */
async function writeDurable(target: string, data: string | Uint8Array): Promise<void> {
  const handle = await open(target, 'wx', FILE_MODE);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await chmod(target, FILE_MODE);
}

/** Flushes a file written by someone else — SQLite's `VACUUM INTO` — to disk. */
async function syncFile(path: string): Promise<void> {
  const handle = await open(path, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** One regular file, never through a link, written 600 where nothing is yet. Its size, or null when it went meanwhile. */
async function copyPrivateFile(source: string, target: string): Promise<number | null> {
  let data: Buffer;
  try {
    const handle = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      if (!(await handle.stat()).isFile()) return null;
      data = await handle.readFile();
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Gone since it was listed — a day pruned, a capture taken — or turned into a link meanwhile: not copied.
    if (code === 'ENOENT' || code === 'ELOOP') return null;
    throw error;
  }
  await ensurePrivateDir(dirname(target));
  await writeDurable(target, data);
  return data.byteLength;
}

/**
 * Every regular file under `from`, copied to `to` as it is — a database as a consistent copy — the folders 700 and the
 * files 600, each flushed to disk. Links are never followed or copied, and each one is named; sockets and devices are
 * passed over; `skip` leaves out a path and what is under it.
 */
async function copyTree(from: string, to: string, skip: Skip, rel = ''): Promise<Size> {
  await ensurePrivateDir(to);
  const size: Size = { files: 0, bytes: 0, links: [] };
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(from, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return size;
    throw error;
  }
  for (const entry of entries) {
    const path = rel === '' ? entry.name : `${rel}/${entry.name}`;
    if (skip(path, entry.name)) continue;
    const source = join(from, entry.name);
    if (entry.isSymbolicLink()) {
      size.links.push(path);
    } else if (entry.isDirectory()) {
      const inner = await copyTree(source, join(to, entry.name), skip, path);
      size.files += inner.files;
      size.bytes += inner.bytes;
      size.links.push(...inner.links);
    } else if (entry.isFile()) {
      const bytes = isDatabase(entry.name)
        ? await copyDatabase(source, join(to, entry.name))
        : await copyPrivateFile(source, join(to, entry.name));
      if (bytes === null) continue;
      size.files += 1;
      size.bytes += bytes;
    }
  }
  await syncDirectory(to);
  return size;
}

/** The regular files under `folder`, and its links, by POSIX path; `skip` leaves out a path and what is under it. */
async function walk(folder: string, skip: Skip): Promise<{ files: string[]; links: string[]; other: string[] }> {
  const found = { files: [] as string[], links: [] as string[], other: [] as string[] };
  const visit = async (dir: string, prefix: string): Promise<void> => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (skip(rel, entry.name)) continue;
      if (entry.isSymbolicLink()) found.links.push(rel);
      else if (entry.isDirectory()) await visit(join(dir, entry.name), rel);
      else if (entry.isFile()) found.files.push(rel);
      else found.other.push(rel);
    }
  };
  await visit(folder, '');
  return found;
}

/** Whether a link is on the way to `rel` under `root` — the file itself or a folder above it — or the root itself. */
async function linkOnTheWay(root: string, rel: string): Promise<boolean> {
  const parts = rel.split('/');
  for (let depth = 1; depth <= parts.length; depth += 1) {
    try {
      if ((await lstat(join(root, ...parts.slice(0, depth)))).isSymbolicLink()) return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }
  return false;
}

async function sameBytes(left: string, right: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([readFile(left), readFile(right)]);
    return a.equals(b);
  } catch {
    return false;
  }
}

/** Writes a copy of `source` at `target` by rename, so a reader sees the old file or the new one, never half. */
async function replaceFile(source: string, target: string, makeFolder: (path: string) => Promise<void>): Promise<void> {
  await makeFolder(dirname(target));
  const staged = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.restore.tmp`;
  try {
    const bytes = await copyPrivateFile(source, staged);
    if (bytes === null) throw new CommsError('BAD_DATA', `${source} is not a file in the backup`);
    await rename(staged, target);
  } catch (error) {
    await rm(staged, { force: true });
    throw error;
  }
}

interface Mirrored {
  /** Files written because they differed or were missing, and files removed, by POSIX path. */
  readonly written: string[];
  readonly removed: string[];
  /** Links left exactly as they are: in the live folder, or in the way of a file the backup holds. */
  readonly links: string[];
  /** Databases here the backup does not hold, left exactly as they are: never removed for being absent (§4). */
  readonly keptDatabases: string[];
}

/**
 * Makes `target` hold what `source` holds, except what `skip` leaves out on either side: each file of the backup
 * written back — a database through SQLite, any other only when it differs — and each other file there now that the
 * backup does not hold removed. A database the backup does not hold is never removed or replaced by its absence (§4,
 * eighth review round): it stays, and is named. A link is never followed, written over or removed: one in the live
 * folder, or on the way to a file, is left as it is and named.
 */
async function mirror(source: string, target: string, skip: Skip): Promise<Mirrored> {
  const wanted = await walk(source, skip);
  const present = await walk(target, skip);
  const done: Mirrored = { written: [], removed: [], links: [...present.links], keptDatabases: [] };
  const kept = new Set(wanted.files);
  for (const rel of present.files) {
    if (kept.has(rel) || (await linkOnTheWay(target, rel))) continue;
    if (isDatabase(rel)) {
      done.keptDatabases.push(rel);
      continue;
    }
    await rm(join(target, ...rel.split('/')), { force: true });
    done.removed.push(rel);
  }
  await ensurePrivateDir(target);
  for (const rel of wanted.files) {
    if (await linkOnTheWay(target, rel)) {
      if (!done.links.includes(rel)) done.links.push(rel);
      continue;
    }
    const from = join(source, ...rel.split('/'));
    const to = join(target, ...rel.split('/'));
    if (isDatabase(rel)) {
      await ensurePrivateDir(dirname(to));
      await restoreDatabase(from, to);
    } else {
      if (await sameBytes(from, to)) continue;
      await replaceFile(from, to, ensurePrivateDir);
    }
    done.written.push(rel);
  }
  return done;
}

// ── SQLite ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Node's own SQLite, as Search loads it; refused in the backup's words when this Node has none. */
async function sqlite(): Promise<typeof import('node:sqlite')> {
  try {
    return await loadSearchSqlite();
  } catch (error) {
    throw new CommsError('CONFIG', `this Node (${process.versions.node}) has no SQLite to copy a database with`, {
      hint: 'Install a newer Node — the current 22 or 24 release — and run it again.',
      cause: error,
    });
  }
}

/**
 * A consistent copy of a database that may be open and written in WAL mode: `VACUUM INTO` from a read-only connection,
 * one snapshot of everything committed, never a copy of its files. The copy is a single file, 600, flushed to disk.
 */
async function copyDatabase(live: string, target: string): Promise<number> {
  await sqlite();
  await ensurePrivateDir(dirname(target));
  await new Promise<void>((done, fail) => {
    const worker = new Worker(VACUUM_WORKER, { eval: true, workerData: { live, target } });
    let settled = false;
    worker.once('message', () => {
      settled = true;
      done();
    });
    worker.once('error', (error) => {
      settled = true;
      fail(error);
    });
    worker.once('exit', (code) => {
      if (!settled) fail(new Error(`the copy of ${live} stopped with exit code ${code}`));
    });
  });
  // Self-contained: one file in rollback mode, nothing beside it.
  for (const side of ['-wal', '-shm', '-journal']) await rm(`${target}${side}`, { force: true });
  await chmod(target, FILE_MODE);
  await syncFile(target);
  return (await stat(target)).size;
}

/**
 * The copy, run in a worker thread of its own: a long `VACUUM INTO` there never holds this thread, so a restore's
 * heartbeat and the backups lock's renewal keep their time. Then the copy is set to `journal_mode=DELETE`, so it is one
 * file that a read later leaves exactly as it is. Node's ExperimentalWarning for SQLite is swallowed there, as here.
 */
const VACUUM_WORKER = `
const { parentPort, workerData } = require('node:worker_threads');
const original = process.emitWarning;
process.emitWarning = function (warning, ...rest) {
  const text = typeof warning === 'string' ? warning : warning && warning.message;
  if (String(text).includes('SQLite is an experimental feature')) return;
  return original.call(process, warning, ...rest);
};
const { DatabaseSync } = require('node:sqlite');
const source = new DatabaseSync(workerData.live, { readOnly: true });
try {
  source.exec('PRAGMA busy_timeout = 5000');
  source.prepare('VACUUM INTO ?').run(workerData.target);
} finally {
  source.close();
}
const copy = new DatabaseSync(workerData.target);
try {
  copy.exec('PRAGMA journal_mode = DELETE');
} finally {
  copy.close();
}
parentPort.postMessage('done');
`;

/**
 * Puts a backup's copy back into a database that may be open elsewhere: SQLite's online backup, written into the live
 * file under its own locks, so a connection another process holds sees the restored content — never a file put over it,
 * which a connection still open would write its WAL into.
 */
async function restoreDatabase(copy: string, live: string): Promise<void> {
  const { DatabaseSync, backup } = await sqlite();
  if (typeof backup !== 'function') {
    throw new CommsError(
      'CONFIG',
      `this Node (${process.versions.node}) has no SQLite backup to restore a database with`,
      {
        hint: 'Install Node 22.16 or newer — the current 22 or 24 release — and run it again.',
      },
    );
  }
  const source = new DatabaseSync(copy, { readOnly: true });
  try {
    await backup(source, live);
  } finally {
    source.close();
  }
  await chmod(live, FILE_MODE);
}

// ── Names, manifests, the lock ───────────────────────────────────────────────────────────────────────────────────

function stamp(at: Date): string {
  return at
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/[-:]/g, '');
}

function versionWord(version: string | null | undefined): string | null {
  return typeof version === 'string' && NAME_VERSION.test(version) ? version : null;
}

/** The person's words for why, as one short line: controls and format characters out, spaces folded. */
export function backupReason(words: string | undefined): string {
  const line = (words ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...line].slice(0, REASON_MAX).join('');
}

/** A backup's name: one of the rotation's, or the slot taken before a restore. */
export function isBackupId(id: string): boolean {
  return ID_PATTERN.test(id) || id === BEFORE_RESTORE || RECOVERABLE.test(id);
}

/** The name a folder's manifest gives itself: its own, or `before-restore` for a copy of the slot set aside. */
function manifestIdOf(name: string): string {
  return RECOVERABLE.test(name) ? BEFORE_RESTORE : name;
}

function isPart(value: unknown): value is BackupPartName {
  return typeof value === 'string' && (BACKUP_PARTS as readonly string[]).includes(value);
}

/** A part's links as a manifest names them: plain paths, cleaned, at most `LINKS_MAX`. */
function cleanLinks(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((link): link is string => typeof link === 'string')
    .slice(0, LINKS_MAX)
    .map((link) => backupReason(link));
}

/**
 * A manifest as this version wrote it, read back; null when it is not one. Everything shown from it is cleaned: the
 * reason folded to one short line, a version or a backup's name kept only when it is one.
 */
function readManifestText(text: string, id: string): BackupManifest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const value = parsed as Record<string, unknown>;
  if (value.format !== FORMAT || value.id !== id || typeof value.from !== 'string') return null;
  if (typeof value.createdAt !== 'string' || typeof value.reason !== 'string' || !Array.isArray(value.parts))
    return null;
  if (Number.isNaN(Date.parse(value.createdAt))) return null;
  const parts: BackupPart[] = [];
  for (const raw of value.parts) {
    if (raw === null || typeof raw !== 'object') return null;
    const part = raw as Record<string, unknown>;
    // Each part is kept where its name says, so a manifest can never point a restore anywhere else.
    if (!isPart(part.part) || part.in !== part.part) return null;
    parts.push({
      part: part.part,
      from: typeof part.from === 'string' ? backupReason(part.from) : '',
      in: part.part,
      files: Number.isSafeInteger(part.files) ? (part.files as number) : 0,
      bytes: Number.isSafeInteger(part.bytes) ? (part.bytes as number) : 0,
      links: cleanLinks(part.links),
    });
  }
  const before = typeof value.beforeRestoreOf === 'string' ? value.beforeRestoreOf : null;
  return {
    format: FORMAT,
    id,
    createdAt: new Date(Date.parse(value.createdAt)).toISOString(),
    from: versionWord(value.from) ?? 'unknown',
    to: versionWord(typeof value.to === 'string' ? value.to : null),
    reason: backupReason(value.reason),
    beforeRestoreOf: before !== null && isBackupId(before) ? before : null,
    parts,
    bytes: parts.reduce((sum, part) => sum + part.bytes, 0),
  };
}

async function readManifest(folder: string, id: string): Promise<BackupManifest | null> {
  try {
    const manifest = readManifestText(await readFile(join(folder, MANIFEST), 'utf8'), manifestIdOf(id));
    return manifest === null ? null : { ...manifest, id };
  } catch {
    return null;
  }
}

function withBackupsLock<T>(dataDir: string, work: () => Promise<T>): Promise<T> {
  return withFileLock(join(backupsFolder(dataDir), LOCK), work, {
    timeoutMs: LOCK_WAIT_MS,
    staleMs: STALE_MS,
    renewMs: RENEW_MS,
  });
}

function failed(what: string, error: unknown): CommsError {
  const cause = toCommsError(error);
  return new CommsError('CONFIG', `the backup could not be made: ${what} could not be copied (${cause.message})`, {
    hint: 'Nothing was kept of this backup, and the ones before it are as they were.',
    details: { reason: 'BACKUP_FAILED', part: what },
    cause: error,
  });
}

/** The last backup that failed, until one is made: for `update --status` and the doctor. */
export async function readBackupFailure(dataDir: string): Promise<BackupFailure | null> {
  try {
    const parsed = JSON.parse(await readFile(join(backupsFolder(dataDir), FAILURE), 'utf8')) as Record<string, unknown>;
    return typeof parsed.at === 'string' && typeof parsed.reason === 'string'
      ? { at: parsed.at, reason: backupReason(parsed.reason.slice(0, 500)) }
      : null;
  } catch {
    return null;
  }
}

async function noteFailure(dataDir: string, error: unknown, at: Date): Promise<void> {
  const reason = toCommsError(error).message.slice(0, 500);
  await writeFileAtomic(
    join(backupsFolder(dataDir), FAILURE),
    `${JSON.stringify({ at: at.toISOString(), reason }, null, 2)}\n`,
  ).catch(() => undefined);
}

/**
 * Whether the backups folder is left out of Time Machine, as its marker says: what `update --status` and the doctor
 * report, whichever path took the backup. Null when there is no folder yet; `not-checked` off macOS.
 */
export async function backupTimeMachine(
  dataDir: string,
  platform: NodeJS.Platform = process.platform,
): Promise<BackupState | null> {
  const folder = backupsFolder(dataDir);
  if (!(await isFolder(folder))) return null;
  if (platform !== 'darwin') return 'not-checked';
  return (await exists(join(folder, EXCLUDED))) ? 'excluded' : 'not-excluded';
}

// ── Taking one ───────────────────────────────────────────────────────────────────────────────────────────────────

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function isFolder(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function takeParts(
  core: Pick<Core, 'paths'>,
  staging: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<BackupPart[]> {
  const { configDir, stateDir, secretsDir } = core.paths;
  const parts: BackupPart[] = [];
  const add = (part: BackupPartName, from: string, size: Size) =>
    parts.push({ part, from, in: part, files: size.files, bytes: size.bytes, links: size.links });
  const step = async (part: BackupPartName, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      throw failed(`the ${part} part`, error);
    }
  };

  await step('config', async () => {
    if (await isFolder(configDir))
      add('config', configDir, await copyTree(configDir, join(staging, 'config'), configSkip(core)));
  });
  await step('secrets', async () => {
    // As it is on disk, byte for byte (the owner's choice); keys in the Keychain are never read.
    if (await isFolder(secretsDir))
      add('secrets', secretsDir, await copyTree(secretsDir, join(staging, 'secrets'), (_, name) => transient(name)));
  });
  await step('app', async () => {
    const folder = appSupportFolder(core, env, platform);
    const size: Size = { files: 0, bytes: 0, links: [] };
    for (const name of APP_FILES) {
      const bytes = await copyPrivateFile(join(folder, name), join(staging, 'app', name)).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      });
      if (bytes === null) continue;
      size.files += 1;
      size.bytes += bytes;
    }
    if (size.files > 0) {
      await syncDirectory(join(staging, 'app'));
      add('app', folder, size);
    }
  });
  await step('state', async () => {
    // The whole state folder but `STATE_LEFT_OUT`: its databases — the event service's among them — as consistent
    // copies of what they hold while they run. Their secrets stay as they are on disk: sealed.
    if (await isFolder(stateDir))
      add('state', stateDir, await copyTree(stateDir, join(staging, 'state'), stateSkip(core)));
  });
  await step('search', async () => {
    const paths = searchPaths(stateDir);
    if (!(await isFolder(paths.dir))) return;
    // Under Search's own lock, so the indexer takes nothing from the inbox meanwhile and Delete everything waits.
    await withFileLock(
      paths.indexLock,
      async () => add('search', paths.dir, await copyTree(paths.dir, join(staging, 'search'), searchSkip)),
      { timeoutMs: 60_000, staleMs: STALE_MS, renewMs: RENEW_MS },
    );
  });
  return parts;
}

async function backupIds(folder: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const ids: string[] = [];
  for (const name of names) {
    if (ID_PATTERN.test(name) && (await isFolder(join(folder, name)))) ids.push(name);
  }
  // Newest first: the name starts with its UTC time.
  return ids.sort().reverse();
}

/**
 * Removes all but the newest `BACKUP_KEEP` of the rotation, never one of `protect`. The `before-restore` slot is never
 * one of them. What it removed, by name.
 */
async function prune(folder: string, protect: readonly string[]): Promise<string[]> {
  const ids = await backupIds(folder);
  const removed: string[] = [];
  let kept = 0;
  for (const id of ids) {
    if (protect.includes(id) || kept < BACKUP_KEEP) {
      kept += 1;
      continue;
    }
    await rm(join(folder, id), { recursive: true, force: true });
    removed.push(id);
  }
  return removed;
}

/**
 * Takes a backup under the lock: into a folder of its own name, every file and folder flushed to disk, then renamed into
 * place whole, and only then is the oldest removed. With `slot`, into `before-restore`, which replaces the one there and
 * leaves the rotation as it is.
 */
async function takeBackup(
  core: Pick<Core, 'paths'>,
  request: BackupRequest,
  deps: BackupDeps,
  options: { readonly slot?: boolean } = {},
): Promise<BackupMade> {
  refuseNestedData(core);
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const system = deps.system ?? { platform: process.platform, run: systemRunner };
  const folder = backupsFolder(core.paths.dataDir);
  await ensurePrivateDir(folder);
  const timeMachine = await excludeFromTimeMachine(folder, join(folder, EXCLUDED), system);
  // What a backup that never finished left behind: the lock is ours, so nothing is writing it now.
  for (const name of await readdir(folder)) {
    if (name.startsWith(STAGING)) await rm(join(folder, name), { recursive: true, force: true });
  }
  const at = (deps.now ?? (() => new Date()))();
  let id = BEFORE_RESTORE;
  const nextName = `${SLOT_NEXT}${randomBytes(4).toString('hex')}`;
  if (options.slot !== true) {
    const from = versionWord(VERSION) ?? 'unknown';
    const to = versionWord(request.to ?? null);
    const base = `${stamp(at)}-${from}${to === null ? '' : `-to-${to}`}`;
    id = base;
    for (let n = 2; await exists(join(folder, id)); n += 1) id = `${base}-${n}`;
  }
  const staging = join(folder, `${STAGING}${options.slot === true ? nextName : id}`);
  await ensurePrivateDir(staging);
  try {
    const parts = await takeParts(core, staging, env, platform);
    const manifest: BackupManifest = {
      format: FORMAT,
      id,
      createdAt: at.toISOString(),
      from: VERSION,
      to: request.to ?? null,
      reason: backupReason(request.reason) || 'by hand',
      beforeRestoreOf: request.beforeRestoreOf ?? null,
      parts,
      bytes: parts.reduce((sum, part) => sum + part.bytes, 0),
    };
    // The event master keys its event database is sealed under, read from the copy itself (§2): a key rotation keeps
    // each while this backup is kept. Bookkeeping only, in the file: none of it is shown. One that cannot be read is
    // left out, and the event service then reads the copy itself — or, failing that, deletes no retired key at all.
    const keys = await eventMasterKeysOf(join(staging, 'state', 'events', 'events.sqlite'));
    const written = keys === null ? manifest : { ...manifest, [BACKUP_EVENT_MASTER_KEYS]: keys };
    await writeDurable(join(staging, MANIFEST), `${JSON.stringify(written, null, 2)}\n`);
    await syncDirectory(staging);
    // Whole, or not there at all: only now does it get its name, and only once that is on disk may the oldest go. A
    // snapshot for the slot is named apart (`.slot-next-…`), out of every cleanup's way; `promoteSlot` swaps it in.
    const path = join(folder, options.slot === true ? nextName : id);
    await rename(staging, path);
    await syncDirectory(folder);
    const removed = options.slot === true ? [] : await prune(folder, [id]);
    await rm(join(folder, FAILURE), { force: true });
    const links = parts.flatMap((part) => part.links.map((link) => `${part.part}/${link}`));
    return { id, path, manifest, timeMachine, removed, links };
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Swaps a whole snapshot into the `before-restore` slot: the slot there now set aside as `.slot-prev-…`, the snapshot
 * renamed into its place, both on disk, and only then the old one removed. A crash between leaves both, named apart,
 * which `backup list` shows as recoverable and no cleanup removes.
 *
 * The old one is never removed while it holds the only copy of the event database's own rows (§4, eighth review
 * round): when none of them is held by the snapshot that takes its place or by `holders` — the live event database —
 * it stays set aside, recoverable, and its name is returned.
 */
async function promoteSlot(folder: string, next: string, holders: readonly string[] = []): Promise<string | null> {
  const slot = join(folder, BEFORE_RESTORE);
  const previous = join(folder, `${SLOT_PREV}${randomBytes(4).toString('hex')}`);
  const had = await exists(slot);
  if (had) await rename(slot, previous);
  await rename(next, slot);
  await syncDirectory(folder);
  if (!had) return null;
  if (await onlyCopyOfRows(previous, [join(slot, 'state', 'events', 'events.sqlite'), ...holders])) {
    return basename(previous);
  }
  await rm(previous, { recursive: true, force: true });
  return null;
}

/**
 * The event database's own tables whose keys say nothing of which database a row came from: a singleton row, and a
 * pointer named by its kind. Their rows count as rows; their keys never as held.
 */
const KEYS_SAY_NOTHING = new Set(['agent_session_settings', 'active_versions']);

/**
 * The event database's own rows at `path` (`EVENTS_KEPT_LIVE`): whether it holds any, and each one's key, as
 * `<table> <key>`. `none` when there is no database there; `unreadable` when it cannot be read.
 */
async function ownRows(path: string): Promise<{ any: boolean; keys: Set<string> } | 'none' | 'unreadable'> {
  if (!(await exists(path))) return 'none';
  try {
    const { DatabaseSync } = await sqlite();
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      const found = { any: false, keys: new Set<string>() };
      for (const entry of EVENTS_KEPT_LIVE) {
        const info = db.prepare(`PRAGMA table_info(${quotedSqlName(entry.table)})`).all() as {
          name: string;
          pk: number;
        }[];
        if (info.length === 0) continue;
        const key = info
          .filter((column) => column.pk > 0)
          .sort((a, b) => a.pk - b.pk)
          .map((column) => column.name);
        const columns = key.length > 0 ? key : info.map((column) => column.name);
        const rows = db
          .prepare(
            `SELECT ${columns.map(quotedSqlName).join(', ')} FROM ${quotedSqlName(entry.table)}${entry.where === undefined ? '' : ` WHERE ${entry.where}`}`,
          )
          .all() as Record<string, unknown>[];
        if (rows.length > 0) found.any = true;
        if (KEYS_SAY_NOTHING.has(entry.table)) continue;
        for (const row of rows) found.keys.add(`${entry.table} ${JSON.stringify(columns.map((c) => String(row[c])))}`);
      }
      return found;
    } finally {
      db.close();
    }
  } catch {
    return 'unreadable';
  }
}

/**
 * Whether the slot copy at `previous` holds the only copy of its event database's own rows: it holds some — or a
 * database that cannot be read, which cannot be judged — and none of `holders` holds any of them by its key.
 */
async function onlyCopyOfRows(previous: string, holders: readonly string[]): Promise<boolean> {
  const own = await ownRows(join(previous, 'state', 'events', 'events.sqlite'));
  if (own === 'none') return false;
  if (own === 'unreadable') return true;
  if (!own.any) return false;
  for (const holder of holders) {
    const held = await ownRows(holder);
    if (typeof held === 'string') continue;
    for (const key of own.keys) if (held.keys.has(key)) return false;
  }
  return true;
}

// ── What a restore wrote ─────────────────────────────────────────────────────────────────────────────────────

/** Every file an undo would put back, by `<part>/<path>`: the state folder's, as a restore puts it back, and Search's. */
async function undoneFiles(core: Pick<Core, 'paths'>): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const { stateDir } = core.paths;
  for (const rel of (await walk(stateDir, stateRestoreSkip(core))).files) {
    files.set(`state/${rel}`, join(stateDir, ...rel.split('/')));
  }
  const search = searchPaths(stateDir).dir;
  for (const rel of (await walk(search, searchSkip)).files) files.set(`search/${rel}`, join(search, ...rel.split('/')));
  return files;
}

/** A file's SHA-256, read in pieces through a handle that never follows a link. */
async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk as Buffer);
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}

/** One file as the record keeps it: `[size, mtimeMs, sha256]`. */
type WrittenFile = readonly [number, number, string];

/** Records what a restore left in the folders an undo puts back, file by file, bound to its restore id. */
async function recordWritten(core: Pick<Core, 'paths'>, folder: string, restoreId: string): Promise<void> {
  const files: Record<string, WrittenFile> = {};
  for (const [rel, path] of await undoneFiles(core)) {
    const info = await lstat(path).catch(() => null);
    if (info === null || !info.isFile()) continue;
    files[rel] = [info.size, info.mtimeMs, await sha256File(path)];
  }
  await writeFileAtomic(join(folder, LAST_RESTORE_WRITTEN), `${JSON.stringify({ version: 1, restoreId, files })}\n`);
}

/**
 * What changed, since the restore `restoreId`, in the folders an undo puts back — each file new, gone or changed, by
 * `<part>/<path>` — measured against the record that restore kept; null when there is no record of it.
 */
async function changedSince(core: Pick<Core, 'paths'>, folder: string, restoreId: string): Promise<string[] | null> {
  let record: { restoreId?: unknown; files?: unknown };
  try {
    record = JSON.parse(await readFile(join(folder, LAST_RESTORE_WRITTEN), 'utf8')) as typeof record;
  } catch {
    return null;
  }
  if (record.restoreId !== restoreId || record.files === null || typeof record.files !== 'object') return null;
  const recorded = new Map(Object.entries(record.files as Record<string, WrittenFile>));
  const now = await undoneFiles(core);
  const changed: string[] = [];
  for (const rel of recorded.keys()) if (!now.has(rel)) changed.push(`${rel} (gone)`);
  for (const [rel, path] of now) {
    const was = recorded.get(rel);
    if (was === undefined) {
      changed.push(`${rel} (new)`);
      continue;
    }
    const info = await lstat(path).catch(() => null);
    if (info === null || !info.isFile()) changed.push(`${rel} (gone)`);
    else if (info.size !== was[0] || info.mtimeMs !== was[1] || (await sha256File(path)) !== was[2]) {
      changed.push(`${rel} (changed)`);
    }
  }
  return changed.sort();
}

/**
 * Takes a backup now, and keeps the last `BACKUP_KEEP`. One that fails is noted beside them (`readBackupFailure`), so it
 * never fails silently: `update --status` and the doctor say so until one is made.
 */
export async function createBackup(
  core: Pick<Core, 'paths'>,
  request: BackupRequest = {},
  deps: BackupDeps = {},
): Promise<BackupMade> {
  try {
    return await withBackupsLock(core.paths.dataDir, () => takeBackup(core, request, deps));
  } catch (error) {
    await noteFailure(core.paths.dataDir, error, (deps.now ?? (() => new Date()))());
    throw error;
  }
}

/** The backups here, newest first, the `before-restore` slot apart, and whether Time Machine leaves them out. */
export async function listBackups(
  core: Pick<Core, 'paths'>,
  platform: NodeJS.Platform = process.platform,
): Promise<BackupList> {
  const folder = backupsFolder(core.paths.dataDir);
  const backups: BackupListed[] = [];
  for (const id of await backupIds(folder)) {
    const path = join(folder, id);
    backups.push({ id, path, manifest: await readManifest(path, id) });
  }
  const slot = join(folder, BEFORE_RESTORE);
  const beforeRestore = (await isFolder(slot))
    ? { id: BEFORE_RESTORE, path: slot, manifest: await readManifest(slot, BEFORE_RESTORE) }
    : null;
  const recoverable: BackupListed[] = [];
  for (const name of await readdir(folder).catch(() => [] as string[])) {
    if (!RECOVERABLE.test(name) || !(await isFolder(join(folder, name)))) continue;
    recoverable.push({ id: name, path: join(folder, name), manifest: await readManifest(join(folder, name), name) });
  }
  return {
    folder,
    keep: BACKUP_KEEP,
    backups,
    beforeRestore,
    recoverable,
    lastRestore: await unfinishedRestore(folder),
    timeMachine: await backupTimeMachine(core.paths.dataDir, platform),
  };
}

/**
 * Deletes every backup whole, the `before-restore` slot too, under the backups' lock, for Search's Delete everything: a
 * backup holds Search's part and, when the secret store is the file one, Search's key, so a backup left would keep
 * what Delete everything promises is gone. `work` runs under the same lock first — the folder and the key deleted — so
 * no backup can start between them. How many backups went.
 */
export async function withBackupsDeleted<T>(
  dataDir: string,
  work: () => Promise<T>,
): Promise<{ readonly value: T; readonly deleted: number }> {
  const folder = backupsFolder(dataDir);
  return withBackupsLock(dataDir, async () => {
    const value = await work();
    let deleted = 0;
    for (const name of await readdir(folder)) {
      if (name === LOCK || name === EXCLUDED) continue;
      if (isBackupId(name)) deleted += 1;
      await rm(join(folder, name), { recursive: true, force: true });
    }
    return { value, deleted };
  });
}

// ── Restoring one ────────────────────────────────────────────────────────────────────────────────────────────────

/** The backup named `id`, read: refused when there is none by that name, or its manifest cannot be read. */
async function backupNamed(dataDir: string, id: string): Promise<{ path: string; manifest: BackupManifest }> {
  if (!isBackupId(id)) {
    throw new CommsError('USAGE', `"${backupReason(id)}" is not the name of a backup`, {
      hint: 'A backup is named by its time and versions, or before-restore, as the command backup list shows it.',
    });
  }
  const path = join(backupsFolder(dataDir), id);
  if (!(await isFolder(path))) {
    throw new CommsError('NOT_FOUND', `there is no backup named ${id}`, {
      hint: 'The command backup list shows the backups kept here.',
      details: { id },
    });
  }
  const manifest = await readManifest(path, id);
  if (manifest === null) {
    throw new CommsError(
      'BAD_DATA',
      `the backup ${id} has no manifest this version can read, so nothing was restored`,
      {
        details: { id },
      },
    );
  }
  return { path, manifest };
}

/** Refuses a backup a newer version made: this one may not read what that one wrote, and nothing is changed. */
function refuseNewer(manifest: BackupManifest): void {
  const order = compareVersions(manifest.from, VERSION);
  if (order === 1 || order === null) {
    throw new CommsError(
      'NEEDS_NEWER_RELEASE',
      order === 1
        ? `the backup ${manifest.id} was made by Agent Comms ${manifest.from}, newer than this one (${VERSION}), so nothing was restored`
        : `the backup ${manifest.id} names a version this one cannot compare (${manifest.from}), so nothing was restored`,
      {
        hint: `Update Agent Comms to ${manifest.from} or later first, then restore it.`,
        details: { id: manifest.id, from: manifest.from, running: VERSION },
      },
    );
  }
}

/**
 * Checks a backup against its manifest before anything is touched: the folder and each part listed are folders of their
 * own, never links; nothing in them is a link, or anything but a file or a folder; every database is a regular file;
 * and each part holds the number of files and the bytes its manifest says. A backup that is not whole is refused.
 */
async function verifyBackup(path: string, manifest: BackupManifest): Promise<void> {
  const refuse = (why: string) =>
    new CommsError('BAD_DATA', `the backup ${manifest.id} is not whole (${why}), so nothing was restored`, {
      details: { reason: 'BACKUP_NOT_WHOLE', id: manifest.id },
    });
  if (!(await lstat(path)).isDirectory()) throw refuse('its folder is not a folder of its own');
  for (const part of manifest.parts) {
    const root = join(path, part.part);
    let info: Awaited<ReturnType<typeof lstat>>;
    try {
      info = await lstat(root);
    } catch {
      throw refuse(`its ${part.part} part is missing`);
    }
    if (!info.isDirectory()) throw refuse(`its ${part.part} part is not a folder of its own`);
    const found = await walk(root, () => false);
    if (found.links.length > 0) throw refuse(`its ${part.part} part holds a link, ${found.links[0]}`);
    if (found.other.length > 0) throw refuse(`its ${part.part} part holds something that is not a file`);
    let bytes = 0;
    for (const rel of found.files) bytes += (await lstat(join(root, ...rel.split('/')))).size;
    if (found.files.length !== part.files || bytes !== part.bytes) {
      throw refuse(
        `its ${part.part} part holds ${found.files.length} files and ${bytes} bytes, and its manifest says ${part.files} and ${part.bytes}`,
      );
    }
  }
}

/** `<state>/events/<file>`. */
function eventsFile(stateDir: string, file: string): string {
  return join(stateDir, 'events', file);
}

// ── Settings: repair only ──────────────────────────────────────────────────────────────────────────────────────

/** What `--settings` repaired, and what it left, for the result. */
interface SettingsDone {
  repaired: string[];
  left: string[];
  /** Whether config.json was repaired because the one here was missing or did not load: then at its strictest. */
  strictest: boolean;
}

/** Whether a live file reads: there, a regular file, and — for JSON — parsed. A link is never read through. */
async function readsLive(path: string, json: boolean): Promise<boolean> {
  try {
    const info = await lstat(path);
    if (!info.isFile()) return info.isSymbolicLink();
    const text = await readFile(path, 'utf8');
    if (json) JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** The WhatsApp channel's chat lists, beside `config.json` (`@agentcomms/whatsapp`'s `LISTS_FILE`). */
const CHAT_LISTS = 'whatsapp-chats.json';

/** Every `secretRef` a configuration names, anywhere in it: the connections and accounts whose secrets it still uses. */
function namedSecretRefs(config: unknown): Set<string> {
  const refs = new Set<string>();
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) for (const item of value) visit(item);
    else if (value !== null && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
        if (/secretRef$/i.test(key) && typeof inner === 'string') refs.add(inner);
        else visit(inner);
      }
    }
  };
  visit(config);
  return refs;
}

/** The highest send and standing epochs any approval here was made under: what a fence must rise above to void it. */
async function highestApprovalEpochs(stateDir: string): Promise<{ send: number; standing: number }> {
  const found = { send: 0, standing: 0 };
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) for (const item of value) visit(item);
    else if (value !== null && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
        if (key === 'sendEpoch' && typeof inner === 'number') found.send = Math.max(found.send, inner);
        else if (key === 'standingEpoch' && typeof inner === 'number') found.standing = Math.max(found.standing, inner);
        else visit(inner);
      }
    }
  };
  const folder = join(stateDir, 'approvals');
  for (const name of await readdir(folder).catch(() => [] as string[])) {
    if (!name.endsWith('.json')) continue;
    try {
      visit(JSON.parse(await readFile(join(folder, name), 'utf8')));
    } catch {
      // An approval that cannot be read can be claimed by nobody.
    }
  }
  return found;
}

/** Why a settings repair voided what it voided, in the approvals' own records. */
const VOIDED_BY_REPAIR = 'voided: backup restore --settings repaired the settings it was made under';

/**
 * After a settings repair, every outstanding approval is voided (§4), twice over. First every pending or approved one,
 * of every kind — send, change, download, standing, an earlier release's — is marked expired through the approvals
 * store's own path, each under its own lock. Then, through `ConfigStore.update` — its own lock and fencing, never a raw
 * write — every send epoch and the standing epoch rise by one above the higher of what the configuration holds and what
 * any approval here was made under, so none made before the repair can be claimed, whatever the configuration the repair
 * put back said. Returns whether the epochs rose, and how many approvals were marked expired.
 */
async function voidApprovals(
  core: Pick<Core, 'paths' | 'config' | 'approvals'>,
): Promise<{ voided: boolean; expired: number }> {
  const expired = await core.approvals.expireOutstanding(VOIDED_BY_REPAIR);
  const highest = await highestApprovalEpochs(core.paths.stateDir);
  let voided = false;
  await core.config.update((config) => {
    if (config.version !== 3) return config;
    const owners = new Set<string>([
      ...Object.values(config.inboxes).map((inbox) => inbox.id),
      ...Object.values(config.accounts).map((account) => account.id),
      ...Object.keys(config.sendEpochs ?? {}),
    ]);
    const sendEpochs: Record<string, number> = { ...(config.sendEpochs ?? {}) };
    for (const owner of owners) sendEpochs[owner] = Math.max(sendEpochs[owner] ?? 0, highest.send) + 1;
    voided = true;
    return {
      ...config,
      sendEpochs,
      standingEpoch: Math.max(config.standingEpoch ?? 0, highest.standing) + 1,
    };
  });
  return { voided, expired };
}

/**
 * The configuration here, as a settings repair must know it before it touches anything (§4): `loads`; `missing`, its
 * file not there; `unparsable`, there but not JSON or not a configuration this release reads; `link`, a link left as it
 * is. Any other read failure (`io`: a permission, a disk, too many open files) and a version newer than this release's
 * (`newer`) refuse the repair. `raw` is the file as JSON, when it parses at all.
 */
type LiveConfig =
  | { readonly state: 'loads' | 'link' }
  | { readonly state: 'missing' }
  | { readonly state: 'unparsable'; readonly raw: Record<string, unknown> | null }
  | { readonly state: 'io'; readonly code: string }
  | { readonly state: 'newer'; readonly version: number; readonly naming?: number };

async function liveConfigState(core: Pick<Core, 'paths'>): Promise<LiveConfig> {
  if (await linkOnTheWay(core.paths.configDir, 'config.json')) return { state: 'link' };
  let text: string;
  try {
    text = await readFile(join(core.paths.configDir, 'config.json'), 'utf8');
  } catch (error) {
    const code = String((error as NodeJS.ErrnoException).code ?? 'EIO');
    return code === 'ENOENT' ? { state: 'missing' } : { state: 'io', code };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { state: 'unparsable', raw: null };
  }
  const record =
    raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const version = record?.version;
  const newest = Math.max(...READABLE_CONFIG_VERSIONS);
  if (typeof version === 'number' && Number.isInteger(version) && version > newest) return { state: 'newer', version };
  // A naming newer than this release's (version 3 names its accounts by naming 1 or 2) is refused the same way.
  const naming = record?.naming;
  if (version === newest && typeof naming === 'number' && Number.isInteger(naming) && naming > 2) {
    return { state: 'newer', version: newest, naming };
  }
  try {
    parseConfig(text);
    return { state: 'loads' };
  } catch {
    return { state: 'unparsable', raw: record };
  }
}

/** What a strictest repair would do, in the person's words: shown when it is refused for want of `--strictest`. */
function strictestPreview(backup: Config | null): string[] {
  const connections =
    backup !== null && backup.connections !== null && typeof backup.connections === 'object'
      ? Object.keys(backup.connections as Record<string, unknown>).length
      : 0;
  return [
    `every MCP connection cut off (${connections} in the backup): each is added again, with a new key`,
    'every send policy never, every change policy confirm',
    'every Slack workspace read only',
    'send caps 0 an hour and 0 a day, no attach roots, no elicitation clients, no internal domains, risk escalation on',
    'every connected account allowing nothing (behaviour), taking required, no AI account enabled',
    'the label on everywhere, Activity recording and Search off, updates automatic',
    'no secret file put back: each connection asks for a sign-in again',
  ];
}

/**
 * `config.json` repaired from a backup: only when the live one is missing, or does not load as a configuration — and
 * then at its strictest (`strictestConfig`, §4): what the configuration here allowed is not known, so nothing the backup
 * allowed is taken as the person's word for this machine. What a live file would have held of `legacyDrain` and the
 * organisations' Google client generations is not known either, so the defaults stand rather than the backup's.
 */
async function repairConfigFile(
  core: Pick<Core, 'paths' | 'config'>,
  kept: string,
  done: SettingsDone,
  live: LiveConfig,
  now: Date,
): Promise<void> {
  const liveLoads = live.state === 'loads';
  const target = join(core.paths.configDir, 'config.json');
  const backedUp = join(kept, 'config.json');
  if (!(await exists(backedUp))) return;
  if (await linkOnTheWay(core.paths.configDir, 'config.json')) {
    done.left.push('config/config.json (a link, left as it is)');
    return;
  }
  if (liveLoads) {
    done.left.push('config/config.json (it reads)');
    return;
  }
  // Refused before anything was touched; never rewritten here.
  if (live.state !== 'missing' && live.state !== 'unparsable') return;
  let backup: Config;
  try {
    backup = parseConfig(await readFile(backedUp, 'utf8'), 'the backup’s config.json');
  } catch {
    done.left.push('config/config.json (the backup’s cannot be read)');
    return;
  }
  const { legacyDrain: _drain, ...rest } = backup as Config & { legacyDrain?: unknown };
  const organisations = (rest as { organisations?: unknown }).organisations;
  if (organisations !== null && typeof organisations === 'object') {
    (rest as { organisations?: unknown }).organisations = Object.fromEntries(
      Object.entries(organisations as Record<string, unknown>).map(([word, record]) => {
        if (record === null || typeof record !== 'object') return [word, record];
        const { gmail: _gmail, ...kept } = record as Record<string, unknown>;
        return [word, kept];
      }),
    );
  }
  const strictRest = strictestConfig(rest as Config, now) as Config & Record<string, unknown>;
  // What the file here still says, where it parses at all: no token queued for revocation is ever dropped — the union,
  // the live entry winning for one ref — and the secret store stays where the secrets are.
  const liveRaw = live.state === 'unparsable' ? live.raw : null;
  const queued = (value: unknown): Record<string, unknown>[] =>
    Array.isArray(value)
      ? value.filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object')
      : [];
  const revocations = new Map<string, Record<string, unknown>>();
  for (const entry of [...queued(strictRest.pendingRevocations), ...queued(liveRaw?.pendingRevocations)]) {
    revocations.set(typeof entry.ref === 'string' ? entry.ref : JSON.stringify(entry), entry);
  }
  const strict: Record<string, unknown> = { ...strictRest };
  if (revocations.size > 0) strict.pendingRevocations = [...revocations.values()];
  const liveStore = (liveRaw?.secrets as { store?: unknown } | undefined)?.store;
  if (liveStore === 'keychain' || liveStore === 'file') strict.secrets = { store: liveStore };
  await withFileLock(
    join(core.paths.configDir, '.config.lock'),
    () => writeFileAtomic(target, `${JSON.stringify(strict, null, 2)}\n`),
    { timeoutMs: 30_000 },
  );
  done.repaired.push('config/config.json');
  done.strictest = true;
}

/**
 * `--settings` (§4): repair only. A configuration or secret file the backup holds is put back only where the live one is
 * missing or does not read — never over one that reads, and never through a link. Nothing live is removed. A
 * `config.json` repaired because the one here was missing or did not load comes back at its strictest, and then no
 * secret file comes back at all: each connection asks for a sign-in again. Otherwise a secret comes back only for a
 * connection or account the configuration here still names — a removed connection's token never does — and only as a
 * file where the live install keeps its secrets in files. The WhatsApp chat lists come back only when there are none
 * here, and the app's own files never. Then, if anything was repaired, every outstanding approval is voided.
 */
async function repairSettings(
  core: Pick<Core, 'paths' | 'config' | 'approvals'>,
  backup: string,
  manifest: BackupManifest,
  links: string[],
  now: Date,
): Promise<{ done: SettingsDone; parts: BackupPartName[]; voided: boolean; expired: number }> {
  const { configDir, secretsDir } = core.paths;
  const held = new Set(manifest.parts.map((part) => part.part));
  const done: SettingsDone = { repaired: [], left: [], strictest: false };
  const parts: BackupPartName[] = [];
  // Read before anything is repaired: whether the configuration here loads decides how much the repair may put back.
  const live = await liveConfigState(core);
  const liveLoads =
    live.state === 'loads' ||
    (live.state === 'link' &&
      (await core.config.load().then(
        () => true,
        () => false,
      )));
  const repairFile = async (part: string, from: string, root: string, rel: string, json: boolean) => {
    if (await linkOnTheWay(root, rel)) {
      links.push(`${part}/${rel}`);
      return;
    }
    const to = join(root, ...rel.split('/'));
    if (await readsLive(to, json)) return;
    await replaceFile(from, to, ensurePrivateDir);
    done.repaired.push(`${part}/${rel}`);
  };
  if (held.has('config')) {
    const kept = join(backup, 'config');
    await repairConfigFile(core, kept, done, live, now);
    const files = await walk(kept, configSkip(core));
    await withFileLock(
      join(configDir, '.config.lock'),
      async () => {
        for (const rel of files.files) {
          if (rel === 'config.json') continue;
          // The person's WhatsApp chat lists: one here is kept whatever it holds — a list only hides chats, and one
          // that does not read hides every chat, the strictest — and only a missing one comes back.
          if (rel === CHAT_LISTS && (await exists(join(configDir, CHAT_LISTS)))) {
            if (!(await readsLive(join(configDir, CHAT_LISTS), true))) {
              done.left.push(
                `config/${CHAT_LISTS} (the chat lists here are kept: one that does not read shows no chat)`,
              );
            }
            continue;
          }
          await repairFile('config', join(kept, ...rel.split('/')), configDir, rel, rel.endsWith('.json'));
        }
      },
      { timeoutMs: 30_000 },
    );
    parts.push('config');
  }
  if (held.has('secrets')) {
    const kept = join(backup, 'secrets');
    const files = await walk(kept, (_, name) => transient(name));
    if (!liveLoads) {
      // No configuration here to say which connections are still wanted: none of their secrets comes back.
      for (const rel of files.files) {
        done.left.push(`secrets/${rel} (the configuration here did not load, so no secret comes back: sign in again)`);
      }
    } else {
      let named = new Set<string>();
      try {
        named = namedSecretRefs(JSON.parse(await readFile(join(configDir, 'config.json'), 'utf8')));
      } catch {
        // No configuration to read: it names nothing, so no secret comes back.
      }
      // Where the live install keeps its secrets: in the Keychain, none is ever written here as a plain file.
      const store = await core.config.load().then(
        (config) => secretsStoreOf(config),
        () => 'keychain' as const,
      );
      await withFileLock(
        credentialsLockPath(configDir),
        async () => {
          for (const rel of files.files) {
            let ref: unknown;
            try {
              ref = (JSON.parse(await readFile(join(kept, ...rel.split('/')), 'utf8')) as { ref?: unknown }).ref;
            } catch {
              ref = undefined;
            }
            if (typeof ref !== 'string' || !named.has(ref)) {
              done.left.push(`secrets/${rel} (for nothing the configuration names)`);
              continue;
            }
            if (store === 'keychain') {
              if (!(await readsLive(join(secretsDir, ...rel.split('/')), true))) {
                done.left.push(
                  `secrets/${rel} (the secrets here are kept in the Keychain, so none is written as a file: sign in again)`,
                );
              }
              continue;
            }
            await repairFile('secrets', join(kept, ...rel.split('/')), secretsDir, rel, true);
          }
        },
        { timeoutMs: 30_000 },
      );
    }
    parts.push('secrets');
  }
  // The app's files are never put back (§4, eighth review round): its record of the event service is the supervisor's
  // own, per run, and its Settings hold only the folders it runs from — which code and which state — kept as they are.
  if (held.has('app') && (await exists(join(backup, 'app', 'settings.json')))) {
    done.left.push('app/settings.json (it holds the folders the app runs from, which a restore never changes)');
  }
  const { voided, expired } = done.repaired.length > 0 ? await voidApprovals(core) : { voided: false, expired: 0 };
  return { done, parts, voided, expired };
}

// ── The event service a restored database goes to ──────────────────────────────────────────────────────────────

/**
 * What a runtime that handles a restored database as this release does says in its code (§4): switched off, the
 * person's own settings back without ever stopping its start, no counter, usage or version number going backwards, and
 * no revocation or removal undone — the audit line it writes for the last (eighth review round).
 */
const READS_RESTORE_NOTE = 'events.restored-revocations-kept';

/**
 * Whether the installed event service handles a restored database as it starts — reads `disable-on-start.json`, turns
 * every workflow, judge kind and subscriber off with collection, and writes the person's own settings back (§4): its
 * code, read where its launcher points, says so. `not-installed` when no launcher points anywhere: then no restore puts
 * the event database back (§4, F) — nothing would start that could handle it.
 */
async function eventsRuntimeReadsNote(dataDir: string): Promise<'yes' | 'no' | 'not-installed'> {
  const name = launcherName(serverFacts('events').packageName);
  const pointer = await readPointer(dataDir, name).catch(() => undefined);
  if (pointer === undefined) return 'not-installed';
  return (await runtimeReadsNote(pointer.current)) ? 'yes' : 'no';
}

/** Whether the event service runtime in `runtimeDir` handles a restore's note as this release does: its code says so. */
export async function runtimeReadsNote(runtimeDir: string): Promise<boolean> {
  const dist = dirname(launcherCli(runtimeDir, launcherName(serverFacts('events').packageName)));
  for (const file of await readdir(dist).catch(() => [] as string[])) {
    if (!file.endsWith('.mjs')) continue;
    if ((await readFile(join(dist, file), 'utf8').catch(() => '')).includes(READS_RESTORE_NOTE)) return true;
  }
  return false;
}

/**
 * Whether a restore's note waits for the event service (§4): `<state>/events/disable-on-start.json`, by whatever is
 * there. Until the service has started once and acted on it, no event service is installed or rolled back over it — an
 * older one would not read it.
 */
export async function restoreNotePending(stateDir: string): Promise<boolean> {
  if ((await lstat(eventsFile(stateDir, DISABLE_ON_START_FILE)).catch(() => null)) !== null) return true;
  // One the service took to a handled name counts until the event database records it as acted on: a start that took
  // it and then stopped acts on it at the next.
  const folder = join(stateDir, 'events');
  const handled = (await readdir(folder).catch(() => [] as string[])).filter((name) =>
    name.startsWith(HANDLED_NOTE_PREFIX),
  );
  if (handled.length === 0) return false;
  const acted = await actedNotes(eventsFile(stateDir, 'events.sqlite'));
  if (acted === null) return true;
  for (const name of handled) {
    const identity = await noteIdentity(join(folder, name));
    if (identity === null) continue;
    if (!acted.some((each) => sameNote(each, identity))) return true;
  }
  return false;
}

/** A note's identity, as the event service records it: its own id when it has one, else its inode and time. */
interface NoteIdentity {
  readonly id?: string | undefined;
  readonly ino: number;
  readonly mtimeMs: number;
}

async function noteIdentity(path: string): Promise<NoteIdentity | null> {
  const info = await lstat(path).catch(() => null);
  if (info === null) return null;
  let id: string | undefined;
  if (info.isFile()) {
    try {
      const parsed = JSON.parse(await readFile(path, 'utf8')) as { id?: unknown };
      if (typeof parsed.id === 'string' && /^[0-9a-f]{16}$/.test(parsed.id)) id = parsed.id;
    } catch {
      // Unreadable: known by its inode and time.
    }
  }
  return { id, ino: Number(info.ino), mtimeMs: info.mtimeMs };
}

function sameNote(a: NoteIdentity, b: NoteIdentity): boolean {
  if (a.id !== undefined || b.id !== undefined) return a.id === b.id;
  return a.ino === b.ino && a.mtimeMs === b.mtimeMs;
}

/** The notes the event database records as acted on (`meta` `restore_notes_acted`); null when it cannot be read. */
async function actedNotes(database: string): Promise<NoteIdentity[] | null> {
  if (!(await exists(database))) return null;
  try {
    const { DatabaseSync } = await sqlite();
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      const row = db.prepare("SELECT value FROM meta WHERE key = 'restore_notes_acted'").get() as
        | { value: string }
        | undefined;
      const parsed = row === undefined ? [] : (JSON.parse(row.value) as unknown);
      return Array.isArray(parsed) ? (parsed as NoteIdentity[]) : [];
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/**
 * Refused, changing nothing, while a restore's note waits — and only for an event service runtime that would not read
 * it (§4, sixth round): `runtime`, the runtime folder about to be put in place, when it is one that reads the note, may
 * always go in, so a fixed release can always be installed. `what` is the act, in a sentence's words.
 */
export async function refuseWhileRestoreNotePending(stateDir: string, what: string, runtime?: string): Promise<void> {
  if (!(await restoreNotePending(stateDir))) return;
  if (runtime !== undefined && (await runtimeReadsNote(runtime))) return;
  throw new CommsError(
    'CONFIG',
    `nothing was changed: ${what} waits until the event service has started once after the restore and acted on it`,
    {
      hint: 'Start the event service once — its switch in the Agent Comms app, or agent-events run — so it switches the restored database off and keeps your own settings in it; then run this again.',
      details: { reason: 'RESTORE_NOTE_PENDING' },
    },
  );
}

/** The meta key a restore marks the database it put back with: its restore id, until an owner starts on it. */
const RESTORED_BY = 'restored_by';

/** Marks the event database a restore put back with its restore id (§4, seventh round). */
async function markRestored(database: string, restoreId: string): Promise<void> {
  if (!(await exists(database))) return;
  const { DatabaseSync } = await sqlite();
  const db = new DatabaseSync(database);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
      RESTORED_BY,
      restoreId,
    );
  } finally {
    db.close();
  }
}

/** The restore id the event database is still marked with — no owner has started on it since — or null. */
async function restoredMarker(database: string): Promise<string | null> {
  if (!(await exists(database))) return null;
  try {
    const { DatabaseSync } = await sqlite();
    const db = new DatabaseSync(database, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      const present = db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get();
      if (present === undefined) return null;
      const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(RESTORED_BY) as { value: string } | undefined;
      return row?.value ?? null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** Whether an undo now would be exact, and — when only what changed since stands in its way — what changed. */
interface ExactUndo {
  readonly exact: boolean;
  readonly changed: readonly string[];
}

/**
 * Whether an undo now would be exact (§4, seventh and eighth rounds) — every one of these holding, or none of it: the
 * note under its own name, none taken aside, bound to the last restore core recorded (its `restore` is
 * `.last-restore.json`'s `restoreId`); that last restore not itself an undo; the before-restore slot that restore's
 * (`beforeRestoreOf`); the restored database still marked with that restore's id — no owner has started on it since;
 * nothing in the folders the undo puts back changed since that restore — no file new, gone or changed, by size, time
 * and SHA-256 against the record it kept (the CLI and the MCP servers write there with the event service off); and
 * every database the restore left there held by the slot, since an undo never removes one.
 */
async function exactUndoHolds(
  core: Pick<Core, 'paths'>,
  folder: string,
  /** The last restore before this one, as read before this one recorded itself; read now when not given. */
  recorded?: LastRestore | null,
): Promise<ExactUndo> {
  const { stateDir } = core.paths;
  const not: ExactUndo = { exact: false, changed: [] };
  const last = recorded === undefined ? await readLastRestore(folder) : recorded;
  if (last === null || last.restoreId === undefined || last.id === BEFORE_RESTORE) return not;
  const events = join(stateDir, 'events');
  const names = await readdir(events).catch(() => [] as string[]);
  if (names.some((name) => name.startsWith(HANDLED_NOTE_PREFIX))) return not;
  const notePath = join(events, DISABLE_ON_START_FILE);
  const info = await lstat(notePath).catch(() => null);
  if (info === null || !info.isFile()) return not;
  try {
    const note = JSON.parse(await readFile(notePath, 'utf8')) as { restore?: unknown };
    if (note.restore !== last.restoreId) return not;
  } catch {
    return not;
  }
  const slot = await readManifest(join(folder, BEFORE_RESTORE), BEFORE_RESTORE);
  if (slot === null || slot.beforeRestoreOf !== last.id) return not;
  if ((await restoredMarker(eventsFile(stateDir, 'events.sqlite'))) !== last.restoreId) return not;
  const changed = await changedSince(core, folder, last.restoreId);
  if (changed === null) return { exact: false, changed: ['(no record of what the restore wrote)'] };
  const unheld: string[] = [];
  for (const [rel] of await undoneFiles(core)) {
    if (isDatabase(rel) && !(await exists(join(folder, BEFORE_RESTORE, ...rel.split('/'))))) {
      unheld.push(`${rel} (the before-restore copy holds none, and an undo never removes a database)`);
    }
  }
  const all = [...changed, ...unheld];
  return { exact: all.length === 0, changed: all };
}

// ── The last restore ───────────────────────────────────────────────────────────────────────────────────────────

/** The slot's copies a crash left out of its place, `.slot-next-*` first — what was there before the restore it cut. */
async function slotLeftovers(folder: string): Promise<string[]> {
  const found: string[] = [];
  for (const name of await readdir(folder).catch(() => [] as string[])) {
    if ((name.startsWith(SLOT_NEXT) || name.startsWith(SLOT_PREV)) && RECOVERABLE.test(name)) {
      if (await isFolder(join(folder, name))) found.push(name);
    }
  }
  return found.sort((a, b) => Number(b.startsWith(SLOT_NEXT)) - Number(a.startsWith(SLOT_NEXT)) || a.localeCompare(b));
}

/** The exact command for each copy a crash left, the newest first. */
function leftoverHint(leftovers: readonly string[]): string {
  const [first, ...rest] = leftovers;
  const said = (name: string) =>
    name.startsWith(SLOT_NEXT)
      ? `${name}, what was there before the restore that was cut short`
      : `${name}, the before-restore copy from before that`;
  return `Put back ${said(first as string)}, with the command backup restore ${first}${rest.length === 0 ? '' : `; or ${rest.map((name) => `${said(name)}, with the command backup restore ${name}`).join('; or ')}`}. It needs no --replace-before-restore.`;
}

async function readLastRestore(folder: string): Promise<LastRestore | null> {
  try {
    const parsed = JSON.parse(await readFile(join(folder, LAST_RESTORE), 'utf8')) as Record<string, unknown>;
    const state = parsed.state;
    if (typeof parsed.id !== 'string' || typeof parsed.at !== 'string') return null;
    if (state !== 'running' && state !== 'failed' && state !== 'done') return null;
    const restoreId =
      typeof parsed.restoreId === 'string' && /^[0-9a-f]{16}$/.test(parsed.restoreId) ? parsed.restoreId : undefined;
    return { id: backupReason(parsed.id), state, at: parsed.at, ...(restoreId === undefined ? {} : { restoreId }) };
  } catch {
    return null;
  }
}

/** The last restore when it failed, or did not finish — `running` with no restore now under way; otherwise null. */
async function unfinishedRestore(folder: string): Promise<LastRestore | null> {
  const last = await readLastRestore(folder);
  return last !== null && last.state !== 'done' ? last : null;
}

async function noteLastRestore(
  folder: string,
  id: string,
  state: LastRestore['state'],
  at: Date,
  restoreId: string | undefined,
): Promise<void> {
  await writeFileAtomic(
    join(folder, LAST_RESTORE),
    `${JSON.stringify({ version: 1, id, state, at: at.toISOString(), pid: process.pid, ...(restoreId === undefined ? {} : { restoreId }) })}\n`,
  );
}

// ── Restoring one ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Puts a backup back (§4): data only by default — the state folder's data and Search — never anything in
 * `NEVER_RESTORED`; with `settings`, a repair of the settings files that are missing or unreadable, and every
 * outstanding approval voided. The event service is stopped for it, its database comes back with collection, every
 * workflow, judge kind and subscriber off, and it is started again when it was running; what was there before is kept
 * in the `before-restore` slot; the audit log gains a line saying what was restored, from which backup, and by whom.
 * While the last restore failed or did not finish, only `before-restore` is restored, unless `replaceBeforeRestore`
 * gives its copy up.
 */
export async function restoreBackup(
  core: Pick<Core, 'paths' | 'audit' | 'config' | 'approvals'>,
  id: string,
  request: RestoreRequest = {},
  deps: BackupDeps = {},
): Promise<RestoreResult> {
  refuseNestedData(core);
  const folder = backupsFolder(core.paths.dataDir);
  if (id === BEFORE_RESTORE && !(await isFolder(join(folder, BEFORE_RESTORE)))) {
    const leftovers = await slotLeftovers(folder);
    if (leftovers.length > 0) {
      throw new CommsError(
        'NOT_FOUND',
        `the before-restore copy is not in its place: a crash left it as ${leftovers.join(' and ')}, so nothing was restored`,
        { hint: leftoverHint(leftovers), details: { reason: 'SLOT_LEFT_ASIDE', leftovers } },
      );
    }
  }
  refuseNewer((await backupNamed(core.paths.dataDir, id)).manifest);
  // Never beside an update — a person's or the background job's — which holds the same lock while it installs.
  return withPersonUpdateLock(core.paths.stateDir, () => restoreLocked(core, id, request, deps), 'restore');
}

async function restoreLocked(
  core: Pick<Core, 'paths' | 'audit' | 'config' | 'approvals'>,
  id: string,
  request: RestoreRequest,
  deps: BackupDeps,
): Promise<RestoreResult> {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const system = deps.system ?? { platform: process.platform, run: systemRunner };
  const now = deps.now ?? (() => new Date());
  const settings = request.settings === true;
  const undo = id === BEFORE_RESTORE;
  const { stateDir } = core.paths;
  const folder = backupsFolder(core.paths.dataDir);
  const audit = (outcome: AuditRecord['outcome'], reason: string, ids: Record<string, string | string[]>) =>
    core.audit
      .append({
        inboxId: '',
        operation: 'backup.restore',
        outcome,
        surface: 'cli',
        origin: request.origin ?? 'cli',
        ...(request.origin === 'app' ? { approvedBy: 'desktop-app' as const } : {}),
        reason: reason.slice(0, 500),
        ids,
      })
      .catch(() => undefined);
  return withBackupsLock(core.paths.dataDir, async () => {
    // Read again under the lock, and checked whole before anything is touched.
    const named = await backupNamed(core.paths.dataDir, id);
    const { manifest } = named;
    refuseNewer(manifest);
    await verifyBackup(named.path, manifest);
    // While the last restore's note waits for the event service (§4, sixth review round), nothing that restore put back
    // has run: only its undo runs — no --replace-before-restore gives that up — and it puts back exactly what was there.
    const pending = await restoreNotePending(stateDir);
    if (pending && !undo) {
      // What the undo would do, said as it is now: exact only when every condition of it holds (§4, seventh round).
      const exactNow = (await exactUndoHolds(core, folder)).exact;
      throw new CommsError(
        'CONFIG',
        `the last restore has not been taken up by the event service yet — it has not started since — so restoring ${id} now would leave its database neither the backup's nor what was there; nothing was restored`,
        {
          hint: exactNow
            ? `Undo it with the command backup restore ${BEFORE_RESTORE}, which puts back exactly what was there before it; or start the event service once (its switch in the Agent Comms app, or agent-events run), then restore.`
            : `Undo it with the command backup restore ${BEFORE_RESTORE}, which puts back what was there before as any restore does — switched off, each thing needing its approval again; or start the event service once (its switch in the Agent Comms app, or agent-events run), then restore.`,
          details: { reason: 'RESTORE_NOTE_PENDING', exactUndo: exactNow },
        },
      );
    }
    if (pending && settings) {
      throw new CommsError(
        'USAGE',
        `while the last restore waits for the event service, ${BEFORE_RESTORE} takes no settings repair; nothing was restored`,
        {
          hint: `Run backup restore ${BEFORE_RESTORE} without --settings.`,
          details: { reason: 'RESTORE_NOTE_PENDING' },
        },
      );
    }
    /**
     * An undo of a restore nothing has run since and nothing changed since: the slot exactly, with no note, no
     * write-back and no switch-off. Only decided once the service is stopped (`exactUndoHolds`), so a starting owner
     * has finished, or been stopped, first.
     */
    let exact = false;
    let changedSinceRestore: readonly string[] = [];
    // While the last restore failed or did not finish, the slot holds what was there before it: only an undo, unless the
    // person gives that copy up.
    const unfinished = await unfinishedRestore(folder);
    // A crash between the slot's two renames leaves it out of its place, as `.slot-next-*` or `.slot-prev-*`: that copy
    // is what to put back, the refusal names it with its command, and restoring it needs no flag.
    const leftovers = (await isFolder(join(folder, BEFORE_RESTORE))) ? [] : await slotLeftovers(folder);
    if (unfinished !== null && !undo && request.replaceBeforeRestore !== true && !leftovers.includes(id)) {
      if (leftovers.length > 0) {
        throw new CommsError(
          'CONFIG',
          `the last restore, of ${unfinished.id} at ${unfinished.at}, ${unfinished.state === 'failed' ? 'failed' : 'did not finish'}, and the before-restore copy is not in its place: a crash left it as ${leftovers.join(' and ')}, so nothing was restored`,
          {
            hint: leftoverHint(leftovers),
            details: { reason: 'RESTORE_UNFINISHED', last: unfinished.id, state: unfinished.state, leftovers },
          },
        );
      }
      const slot = await readManifest(join(folder, BEFORE_RESTORE), BEFORE_RESTORE);
      const lost =
        slot === null
          ? 'what is in the before-restore slot'
          : `what was there before restoring ${slot.beforeRestoreOf ?? 'a backup'}, kept at ${slot.createdAt}`;
      throw new CommsError(
        'CONFIG',
        `the last restore, of ${unfinished.id} at ${unfinished.at}, ${unfinished.state === 'failed' ? 'failed' : 'did not finish'}; restoring ${id} now would replace the before-restore copy, and ${lost} would be lost, so nothing was restored`,
        {
          hint: `Undo it first with the command backup restore ${BEFORE_RESTORE}; or, to give that copy up, run this again with --replace-before-restore.`,
          details: { reason: 'RESTORE_UNFINISHED', last: unfinished.id, state: unfinished.state },
        },
      );
    }
    // The event database goes back only to a service that switches it off as it starts.
    const restoresEvents = manifest.parts.some((part) => part.part === 'state')
      ? await exists(join(named.path, 'state', 'events', 'events.sqlite'))
      : false;
    const runtime = restoresEvents ? await eventsRuntimeReadsNote(core.paths.dataDir) : 'yes';
    if (runtime === 'no') {
      throw new CommsError(
        'NEEDS_NEWER_RELEASE',
        'the event service installed here is older than the one that switches a restored database off as it starts and keeps your own settings in it, so nothing was restored',
        {
          hint: 'Update Agent Comms first (agentcomms update), then restore the backup.',
          details: { reason: 'EVENTS_RUNTIME_TOO_OLD' },
        },
      );
    }
    if (runtime === 'not-installed') {
      throw new CommsError(
        'NEEDS_NEWER_RELEASE',
        'no event service is installed here to switch a restored database off as it starts, so nothing was restored',
        {
          hint: 'Install or update Agent Comms first (agentcomms update, or install the event service), then restore the backup.',
          details: { reason: 'EVENTS_RUNTIME_MISSING' },
        },
      );
    }
    // A settings repair reads the configuration here first, and refuses — before anything is touched — what it cannot
    // judge: a read that failed for another reason than its absence, a version newer than this release's, and a
    // rewrite at the strictest the person did not ask for by name.
    if (settings && manifest.parts.some((part) => part.part === 'config')) {
      const backedUp = join(named.path, 'config', 'config.json');
      const live = (await exists(backedUp)) ? await liveConfigState(core) : ({ state: 'loads' } as const);
      if (live.state === 'io') {
        throw new CommsError(
          'CONFIG',
          `config.json here could not be read (${live.code}), so it cannot be told whether it needs repair; nothing was restored`,
          {
            hint: 'Make config.json readable again — its permissions, the disk — and run this again.',
            details: { reason: 'CONFIG_UNREADABLE', code: live.code },
          },
        );
      }
      if (live.state === 'newer') {
        throw new CommsError(
          'NEEDS_NEWER_RELEASE',
          `config.json here was written by a newer release (version ${live.version}${live.naming === undefined ? '' : `, naming ${live.naming}`}) than this one reads, so nothing was restored`,
          {
            hint: 'Update Agent Comms first (agentcomms update), then restore the backup.',
            details: { reason: 'CONFIG_NEWER', version: live.version },
          },
        );
      }
      if ((live.state === 'missing' || live.state === 'unparsable') && request.strictest !== true) {
        let backup: Config | null = null;
        try {
          backup = parseConfig(await readFile(backedUp, 'utf8'));
        } catch {
          backup = null;
        }
        const preview = strictestPreview(backup);
        throw new CommsError(
          'CONFIG',
          `config.json here ${live.state === 'missing' ? 'is missing' : 'does not load'}, so a settings repair would write the backup's at its strictest: ${preview.join('; ')}. Nothing was restored`,
          {
            hint: 'To do that, run this again with --strictest. To leave the settings as they are, restore without --settings.',
            details: { reason: 'STRICTEST_NEEDED', preview },
          },
        );
      }
    }
    const restoreId = randomBytes(8).toString('hex');
    const service = deps.service ?? eventServiceControl(core, env, platform);
    // Said before anything stops, renewed while it works, and taken back only once the service runs again or the
    // restore has given up: while it is there, the app's supervisor starts nothing over what is being put back.
    const restoring = eventsFile(stateDir, RESTORING_FILE);
    const say = () =>
      writeFileAtomic(restoring, `${JSON.stringify({ version: 1, pid: process.pid, at: now().toISOString() })}\n`);
    await say();
    const beat = setInterval(() => void say().catch(() => undefined), deps.heartbeatMs ?? HEARTBEAT_MS);
    beat.unref?.();
    const previousLast = await readLastRestore(folder);
    await noteLastRestore(folder, id, 'running', now(), restoreId);
    const restored: BackupPartName[] = [];
    let wasRunning = false;
    let next: string | null = null;
    let slotKeptAside: string | null = null;
    const keptDatabases: string[] = [];
    /** Whether anything live has been touched yet: a restore that fails before leaves the last one's record as it was. */
    let touched = false;
    try {
      wasRunning = await service.running();
      if (wasRunning) await service.stop();
      // Exact only when every condition holds, read now that nothing can start meanwhile (§4, seventh and eighth
      // rounds): the note bound to the last restore, which was not itself an undo, the slot that restore's, the restored
      // database's marker still there — no owner has started on it since — and nothing in its folders changed since.
      // Otherwise this undo is a restore like any other, and says what changed.
      if (undo && (await restoreNotePending(stateDir))) {
        const held = await exactUndoHolds(core, folder, previousLast);
        exact = held.exact;
        changedSinceRestore = held.changed.slice(0, CHANGED_SHOWN);
      }
      // What is there now, kept whole before anything goes back — always, an exact undo too: what it puts aside is
      // kept (§4, eighth round). An undo restores from the slot in place and swaps the snapshot in only once it is
      // done, so a failed or interrupted undo leaves the slot exactly as it was.
      try {
        next = (await takeBackup(core, { reason: 'before restore', beforeRestoreOf: id }, deps, { slot: true })).path;
        if (!undo) {
          slotKeptAside = await promoteSlot(folder, next, [eventsFile(stateDir, 'events.sqlite')]);
          next = null;
        }
      } catch (error) {
        if (wasRunning) await service.start().catch(() => undefined);
        throw error;
      }
      const source = named.path;
      const held = new Set(manifest.parts.map((part) => part.part));
      const links: string[] = [];
      let repair: Awaited<ReturnType<typeof repairSettings>> = {
        done: { repaired: [], left: [], strictest: false },
        parts: [],
        voided: false,
        expired: 0,
      };
      let collection: RestoreResult['collection'] = 'unchanged';
      let eventSettings: RestoreResult['eventSettings'] = restoresEvents ? 'live' : 'unchanged';
      const putBack = async (part: BackupPartName | 'settings', work: () => Promise<void>) => {
        touched = true;
        try {
          await work();
        } catch (error) {
          throw new CommsError(
            'CONFIG',
            `the restore stopped while putting back the ${part} part (${toCommsError(error).message})`,
            {
              hint: `The event service is stopped: the Agent Comms app starts it again, collection off, once it sees the restore is over — or start it at a terminal with agent-events run. ${undo ? 'The before-restore copy is as it was: the command backup restore before-restore tries the undo again.' : 'What was there before is kept as before-restore: the command backup restore before-restore puts it back.'}`,
              details: { reason: 'RESTORE_FAILED', id, part, restored: [...restored] },
              cause: error,
            },
          );
        }
      };
      if (held.has('state')) {
        await putBack('state', async () => {
          const kept = join(source, 'state');
          const liveEvents = eventsFile(stateDir, 'events.sqlite');
          // Where the live install keeps the event service's keys, read before anything goes back and written into the
          // database put back before any owner opens it (§4, eighth round): never the backup's word.
          const liveMeta = restoresEvents ? await readKeptMeta(liveEvents).catch(() => null) : null;
          // The event database comes back switched off — and every workflow, judge kind and subscriber with it: said
          // before it is put back, so a start meanwhile, or after a restore that stops part-way, runs nothing it holds.
          if (restoresEvents && !exact) {
            // The person's own settings in it keep their live values: read here, before the backup's go back, and
            // written back by the service as it starts. Live values that cannot be read come back as none.
            let kept: KeptLive | null = null;
            let keptUnread: string | undefined;
            try {
              const slotEvents = join(source, 'state', 'events', 'events.sqlite');
              if (undo && (await restoredMarker(slotEvents)) === null) {
                // An undo takes them from the before-restore copy — what was there before the restore it undoes, a
                // database an owner ran — and never from a database made, or put back, since (§4, eighth round).
                // Counts, usage, version numbers and revocations are still read live, each kept at the higher or
                // stricter of the two. A copy still marked by a restore holds a backup's values, not the person's:
                // then they are read live, as any restore reads them.
                const before = await readKeptLive(slotEvents);
                let live: KeptLive | null = null;
                try {
                  live = await readKeptLive(liveEvents);
                } catch {
                  // Not read: the service starts a new master key, its counts not known.
                }
                if (before !== null) {
                  kept = {
                    version: 1,
                    tables: before.tables,
                    ...(live === null
                      ? {}
                      : {
                          counters: live.counters,
                          usage: live.usage,
                          parents: live.parents,
                          floors: live.floors,
                          revocations: live.revocations,
                        }),
                  };
                  eventSettings = 'before-restore';
                }
                // A database a restore put back that no owner has run since holds the backup's values, not live ones.
              } else if ((await restoredMarker(liveEvents)) !== null) {
                keptUnread =
                  'the event database here was put back by a restore and has not run since, so its values are not live';
              } else kept = await readKeptLive(liveEvents);
            } catch (error) {
              keptUnread = toCommsError(error).message;
            }
            // With no live values known — no live database, or one that could not be read — the backup's own rows for
            // those tables stay, everything still switched off, and the service starts a new master key, its counts
            // not known. Said in the result.
            if (kept === null) eventSettings = 'backup';
            await writeFileAtomic(
              eventsFile(stateDir, DISABLE_ON_START_FILE),
              `${JSON.stringify({
                version: 3,
                id: randomBytes(8).toString('hex'),
                restore: restoreId,
                at: now().toISOString(),
                backup: id,
                kept,
                ...(kept === null ? { keptWhy: keptUnread ?? 'there is no live event database' } : {}),
              })}\n`,
            );
            collection = 'off';
          }
          const mirrored = await mirror(kept, stateDir, stateRestoreSkip(core));
          links.push(...mirrored.links.map((rel) => `state/${rel}`));
          keptDatabases.push(...mirrored.keptDatabases.map((rel) => `state/${rel}`));
          if (liveMeta !== null) await writeKeptMeta(liveEvents, liveMeta);
          // Marked with this restore's id: the owner clears it as it starts, and an exact undo asks it is still there.
          if (restoresEvents && !exact) await markRestored(liveEvents, restoreId);
        });
        restored.push('state');
      }
      if (held.has('search')) {
        await putBack('search', async () => {
          const paths = searchPaths(stateDir);
          await ensureSearchFolder(paths, system);
          const mirrored = await withFileLock(
            paths.indexLock,
            () => mirror(join(source, 'search'), paths.dir, searchSkip),
            {
              timeoutMs: 60_000,
              staleMs: STALE_MS,
              renewMs: RENEW_MS,
            },
          );
          links.push(...mirrored.links.map((rel) => `search/${rel}`));
          keptDatabases.push(...mirrored.keptDatabases.map((rel) => `search/${rel}`));
        });
        restored.push('search');
      }
      if (settings) {
        await putBack('settings', async () => {
          repair = await repairSettings(core, source, manifest, links, now());
        });
        restored.unshift(...repair.parts);
      }
      // What this restore left where an undo puts back, file by file: an undo of it is exact only while every file is
      // still so (§4, eighth round). Recorded before the service starts again, so nothing it does is in it.
      if (!exact) await recordWritten(core, folder, restoreId);
      if (next !== null) {
        slotKeptAside = await promoteSlot(folder, next, [eventsFile(stateDir, 'events.sqlite')]);
        next = null;
      }
      // An exact undo is over once what was there is back: the note it undid goes — by its own name and any handled
      // name, each as itself — so the service starts on that state as it was, with nothing switched off.
      if (exact) {
        const events = join(stateDir, 'events');
        for (const name of await readdir(events).catch(() => [] as string[])) {
          if (name !== DISABLE_ON_START_FILE && !name.startsWith(HANDLED_NOTE_PREFIX)) continue;
          const path = join(events, name);
          const info = await lstat(path).catch(() => null);
          if (info !== null) await rm(path, { recursive: info.isDirectory() && !info.isSymbolicLink(), force: true });
        }
      }
      let state: RestoreResult['service'] = 'not-running';
      let serviceNote: string | undefined;
      if (wasRunning) {
        try {
          await service.start();
          state = 'started';
        } catch (error) {
          state = 'not-started';
          serviceNote = toCommsError(error).message;
        }
      }
      // An exact undo takes the records with it: no restore is left for a note to belong to.
      if (exact) {
        await rm(join(folder, LAST_RESTORE), { force: true });
        await rm(join(folder, LAST_RESTORE_WRITTEN), { force: true });
      } else await noteLastRestore(folder, id, 'done', now(), restoreId);
      // A copy a crash had set aside, now put back, has done its work.
      if (RECOVERABLE.test(id)) await rm(named.path, { recursive: true, force: true });
      const keptLive = [
        ...NEVER_RESTORED.map((entry) => entry.path),
        ...(restoresEvents
          ? [`events/events.sqlite: your own settings in it (${EVENTS_KEPT_LIVE.map((kept) => kept.table).join(', ')})`]
          : []),
        ...(settings ? [] : ['config', 'secrets']),
        'app',
      ];
      const result: RestoreResult = {
        id,
        before: BEFORE_RESTORE,
        settings,
        restored: [...new Set(restored)],
        left: BACKUP_PARTS.filter((part) => !held.has(part)),
        keptLive,
        settingsRepaired: repair.done.repaired,
        settingsLeft: repair.done.left,
        settingsStrictest: repair.done.strictest,
        approvalsVoided: repair.voided,
        approvalsExpired: repair.expired,
        linksLeft: links,
        collection,
        eventSettings,
        undidPending: exact,
        undo: undo ? (exact ? 'exact' : 'restore') : null,
        changedSinceRestore: exact ? [] : changedSinceRestore,
        keptDatabases,
        slotKeptAside,
        service: state,
        ...(serviceNote === undefined ? {} : { serviceNote }),
      };
      await audit(
        'ok',
        `restored ${result.restored.join(', ') || 'nothing'} from ${id}${settings ? `, settings repaired: ${result.settingsRepaired.join(', ') || 'none'}${result.settingsStrictest ? ' (config.json at its strictest, no secret put back)' : ''}${result.approvalsVoided ? `; every outstanding approval voided (${result.approvalsExpired} marked expired, every send epoch and the standing epoch raised)` : ''}` : ', data only'}${result.collection === 'off' ? '; collection, workflows, judge kinds and subscribers off until approved again' : ''}${exact ? '; the restore before it undone exactly, before the event service had taken it up and with nothing changed since' : ''}${undo && !exact && changedSinceRestore.length > 0 ? `; not exact, changed since the restore: ${changedSinceRestore.length} file(s)` : ''}${keptDatabases.length > 0 ? `; databases the backup does not hold kept: ${keptDatabases.join(', ')}` : ''}${slotKeptAside === null ? '' : `; the before-restore copy it replaced kept aside as ${slotKeptAside}`}`,
        { backup: id, before: BEFORE_RESTORE, parts: [...result.restored] },
      );
      return result;
    } catch (error) {
      // A failed undo leaves the slot as it was, and keeps the snapshot it took of what was there — listed as
      // recoverable, and named here with its command.
      const keptCopy = next === null ? null : basename(next);
      if (touched) await noteLastRestore(folder, id, 'failed', now(), restoreId).catch(() => undefined);
      else if (previousLast === null) await rm(join(folder, LAST_RESTORE), { force: true }).catch(() => undefined);
      else
        await noteLastRestore(
          folder,
          previousLast.id,
          previousLast.state,
          new Date(previousLast.at),
          previousLast.restoreId,
        ).catch(() => undefined);
      await audit('failed', toCommsError(error).message, { backup: id, parts: [...restored] });
      if (keptCopy !== null) {
        const said = toCommsError(error);
        throw new CommsError(said.code, said.message, {
          hint: `${said.hint ?? ''} What was there before this undo is kept as ${keptCopy}: the command backup restore ${keptCopy} puts it back.`.trim(),
          details: { ...(said.details ?? {}), kept: keptCopy },
          cause: error,
        });
      }
      throw error;
    } finally {
      clearInterval(beat);
      await rm(restoring, { force: true });
    }
  });
}

// ── The event service, through its own CLI ───────────────────────────────────────────────────────────────────────

const STOP_WAIT_MS = 30_000;
const START_WAIT_MS = 30_000;
const POLL_MS = 200;

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/**
 * The event service as its own CLI runs it, through this machine's events-daemon launcher with this core's four folders
 * pinned: `status`; `stop --for restore` — the clean stop, whose marker says `restore`, so the app's supervisor keeps
 * its switch on and starts it again, or adopts the one started here, once the restore is done; and `run`, started
 * detached with its output in `<state>/events/service.log`, as the app starts it, for a Mac with no app open. Never
 * through a shell.
 */
export function eventServiceControl(
  core: Pick<Core, 'paths'>,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): EventServiceControl {
  const { configDir, stateDir, dataDir, secretsDir } = core.paths;
  const { launcher } = launcherPaths(dataDir, launcherName(serverFacts('events').packageName));
  const pins = ['--config-dir', configDir, '--state-dir', stateDir, '--data-dir', dataDir, '--secrets-dir', secretsDir];
  const events = join(stateDir, 'events');
  const lock = join(events, 'events.lock');
  const childEnv = { ...env, NO_COLOR: '1', AGENT_COMMS_UPDATE_CHECK: 'off' };
  const command = (words: string[]): [string, string[]] =>
    platform === 'win32' ? [process.execPath, [launcher, ...words]] : [launcher, words];
  const ask = (words: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> =>
    new Promise((answer) => {
      const [program, args] = command([...pins, ...words]);
      execFile(
        program,
        args,
        { timeout: 30_000, maxBuffer: 64 * 1024, env: childEnv, windowsHide: true },
        (error, stdout, stderr) => answer({ ok: error === null, stdout: String(stdout), stderr: String(stderr) }),
      );
    });
  const installed = () => existsSync(launcher);
  const owner = async (): Promise<boolean> => {
    if (!installed()) return existsSync(lock);
    const said = await ask(['--json', 'status']);
    if (!said.ok) return existsSync(lock);
    try {
      return (JSON.parse(said.stdout) as { owner?: unknown }).owner === 'running';
    } catch {
      return existsSync(lock);
    }
  };
  const stoppedSince = async (since: number): Promise<boolean> => {
    if (existsSync(lock)) return false;
    try {
      const marker = JSON.parse(await readFile(join(events, 'last-stop.json'), 'utf8')) as { at?: unknown };
      return typeof marker.at === 'string' && Date.parse(marker.at) >= since - 1000;
    } catch {
      return false;
    }
  };
  const notStopped = (why: string) =>
    new CommsError('TRANSIENT', `the event service did not stop (${why}), so nothing was restored, and it still runs`, {
      hint: 'Try again in a moment, or stop it in the app (Events, the switch) and restore again.',
    });
  return {
    running: owner,
    async stop() {
      if (!installed()) {
        throw new CommsError(
          'CONFIG',
          'the event service is running, and there is no events-daemon launcher to stop it with, so nothing was restored',
          {
            hint: 'Stop it where it was started, then restore again.',
          },
        );
      }
      const asked = Date.now();
      let said = await ask(['stop', '--for', 'restore']);
      // Only an events CLI from before backups, which knows no --for, gets the plain clean stop — whose marker turns the
      // app's switch off, as any stop by request does. A timeout or a busy socket is no reason to stop it otherwise.
      if (!said.ok && /unknown option '--for'/.test(said.stderr)) said = await ask(['stop']);
      if (!said.ok) throw notStopped(backupReason(said.stderr.split('\n')[0] ?? '') || 'it did not answer');
      for (const deadline = Date.now() + STOP_WAIT_MS; Date.now() < deadline; await sleep(POLL_MS)) {
        if (await stoppedSince(asked)) return;
      }
      if (!existsSync(lock)) return;
      throw notStopped(`not within ${STOP_WAIT_MS / 1000} s`);
    },
    async start() {
      if (!installed())
        throw new CommsError('CONFIG', 'there is no events-daemon launcher to start the event service with');
      // Another start may have won meanwhile — the app's own, once the restore said it was done: one owner is enough.
      if (await owner()) return;
      await ensurePrivateDir(events);
      const log = await open(join(events, 'service.log'), 'a', FILE_MODE);
      try {
        const [program, args] = command([...pins, 'run']);
        const child = spawn(program, args, {
          detached: true,
          stdio: ['ignore', log.fd, log.fd],
          env: childEnv,
          windowsHide: true,
        });
        child.unref();
      } finally {
        await log.close();
      }
      for (const deadline = Date.now() + START_WAIT_MS; Date.now() < deadline; await sleep(500)) {
        if (await owner()) return;
      }
      throw new CommsError(
        'TRANSIENT',
        `the event service did not answer within ${START_WAIT_MS / 1000} s of being started`,
        {
          hint: 'Start it in the app (Events, the switch), or run agent-events run at a terminal.',
        },
      );
    },
  };
}

/** A folder's size on disk, for a line that says how big a backup is. */
export function sizeWords(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}
