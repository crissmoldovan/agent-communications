import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withActivity } from '../activity.ts';
import { searchRetentionDays } from '../activity-settings.ts';
import { withBackupsDeleted } from '../backups.ts';
import type { GatedChange } from '../change-flow.ts';
import type { ChangeSurface } from '../changes.ts';
import { isDangerous, stripInvisible } from '../chars.ts';
import { type Config, secretsStoreOf } from '../config.ts';
import type { Core } from '../core.ts';
import { CommsError } from '../errors.ts';
import { askEventServiceLinear } from '../event-service-ask.ts';
import { ensurePrivateDir } from '../fs.ts';
import { remedy } from '../handoffs.ts';
import { tryFileLock, withFileLock } from '../lock.ts';
import { parseOrganisation } from '../name-grammar.ts';
import { lookupName } from '../names.ts';
import { homeDirectory, homeForDiscovery } from '../paths.ts';
import { refusePersonOnly } from '../person-only.ts';
import {
  CAPTURE_FAILURE_FILE,
  MAX_NAME_CHARS,
  noteKeyId,
  ownHandles,
  providerOf,
  SEARCH_HANDLE,
  type SearchChannel,
  type SearchDirection,
  type SearchProvider,
} from '../search/capture.ts';
import { deleteSearchKey, ensureSearchKey, readSearchKey, searchSecretStore } from '../search/crypto.ts';
import { searchEndpoint } from '../search/endpoint-rule.ts';
import {
  FILL_GIVE_UP_AFTER,
  FILL_MAX_DAYS,
  FILL_MAX_MESSAGES,
  type FillOutcome,
  type FillReader,
  type FillState,
  type FillWait,
  type FolderIdentity,
  fillHalted,
  fillKey,
  fillReads,
  fillRunLock,
  folderIdentity,
  keptWhole,
  launcherReader,
  readFillState,
  waitOf,
  writeFillState,
} from '../search/fill.ts';
import {
  type BackupState,
  backupState,
  type DiskEncryptionState,
  diskEncryptionState,
  ensureSearchFolder,
  folderIsShared,
  type SearchPaths,
  searchPaths,
} from '../search/folder.ts';
import {
  type IndexRunResult,
  keptAccounts,
  keptFrom,
  pruneSearchIndex,
  runSearchIndex,
  type SearchDeps,
  searchSystem,
} from '../search/indexer.ts';
import { DEFAULT_SEARCH_MODEL, SEARCH_MODELS, searchModelName } from '../search/models.ts';
import { OllamaClient, type SearchModelCheck, type SearchModelState } from '../search/ollama.ts';
import { excerpt, fuse, nearest, queryTerms } from '../search/rank.ts';
import { readSearchSettings, type SearchModelSetting, type SearchSettings, storedSearch } from '../search/settings.ts';
import { loadSearchSqlite, probeSearchSqlite } from '../search/sqlite.ts';
import {
  type AkaRecord,
  type ApartRow,
  FLAG_MISMATCH,
  FLAG_UNRENDERABLE,
  type IdentityInput,
  MAX_AKA_NAMES,
  type MessageRow,
  openSearchStore,
  PERSON_ID,
  type RowFilter,
  type SearchStore,
} from '../search/store.ts';
import { canonicalAddress } from '../taint.ts';
import { readTenants, tenantOfAccountId } from '../tenants.ts';
import { wrapUntrusted } from '../untrusted.ts';
import type { DoctorCheck } from './maintenance.ts';

/**
 * Search on this machine (design 2026-10-26-local-search): what each person asked, found by words and by meaning, from
 * what Agent Comms already had in hand — the person's view, at a terminal and in the app, and nobody else's.
 *
 * **Who may (S13).** Every command here but `status` and the tightenings — `off`, `accounts remove`, `model none` —
 * is refused inside an MCP server's process (its marker, `AGENTCOMMS_MCP_SERVER`) and under an agent's environment
 * marker; so is Delete everything, a tightening that cannot be undone and the person's alone (the review of
 * 2026-10-27), as `activity items` and the event service's person-only reads are. No MCP tool reads the index:
 * a year of everyone's mail, searchable by meaning, is the widest read there is. The marker check is a speed bump
 * against agents, not a boundary: a shell runs as the person, and code running as the person can read what the person
 * can. `status` is content-free, so doctor — and `comms_doctor` — may show it.
 *
 * **What comes back.** Everything a sender wrote — a name, a subject, a line, an excerpt, a message's text — only
 * inside the untrusted-content envelope, each field with a boundary of its own. A search writes one activity line —
 * its words and a count, with no items — so the Messages join never shows the person's search as an agent's read.
 */

// ── Who may ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Refuses, as exit 10, inside an MCP server's process and under an agent's marker: a person's search, or a change to
 * what Search keeps that only they make.
 */
export function refuseSearchToAgents(env: NodeJS.ProcessEnv, what: string): void {
  refusePersonOnly(
    env,
    what,
    'No tool reads what Search keeps. Agents search each account live, with gmail_search and slack_search.',
    'Ask the person to do it in the Agent Comms app, or in their own terminal. Agents search each account live, with gmail_search and slack_search.',
  );
}

/** What every operation here takes besides its request: the environment it is refused by, and stand-ins for tests. */
export interface SearchOptions {
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly deps?: SearchDeps | undefined;
}

function envOf(options: SearchOptions): NodeJS.ProcessEnv {
  return options.env ?? process.env;
}

function nowOf(options: SearchOptions): number {
  return (options.deps?.now ?? Date.now)();
}

function secretsOf(core: Core, options: SearchOptions) {
  return (options.deps?.secrets ?? (() => searchSecretStore(core)))();
}

// ── Status (content-free) ──────────────────────────────────────────────────────────────────────────────────────

export interface SearchAccountView {
  readonly id: string;
  readonly alias: string;
  readonly channel: SearchChannel;
}

export interface SearchStatus {
  readonly on: boolean;
  /** The accounts whose messages are kept, by id and their name now. */
  readonly accounts: readonly SearchAccountView[];
  /** Activity's days: what is kept goes when they pass (S12). */
  readonly retentionDays: number;
  readonly folder: string;
  /** What is held: counts, size and the oldest day — never what any of it says. */
  readonly kept: {
    readonly messages: number;
    readonly asked: number;
    readonly answered: number;
    readonly people: number;
    /** Captures waiting in the inbox for the next index run. */
    readonly waiting: number;
    readonly bytes: number;
    readonly oldestDay: string | null;
  };
  /** Whether this Node can hold the words index: Node 22.18 or newer. */
  readonly words: 'ready' | 'needs-newer-node';
  readonly model: {
    readonly address: string;
    readonly name: string;
    readonly state: SearchModelState;
    readonly digest: string | null;
    readonly detail: string;
    /** What a person runs to get it: Agent Comms downloads nothing itself. */
    readonly pull: string;
    /** Whether Ollama's local-only mode is set where this can see it: `OLLAMA_NO_CLOUD`, or `disable_ollama_cloud`. */
    readonly localOnly: boolean;
    /**
     * The digest of the weights the vectors in use were made with, when they were made by this model; null before
     * any are. Unlike `digest` — what the server runs now — a new `ollama pull` leaves it as it was until every kept
     * message is made again with the new weights, which the indexer does without asking (§5): the notes say so.
     */
    readonly vectorsDigest: string | null;
  } | null;
  /** The reviewed models, the default first. */
  readonly models: readonly { readonly name: string; readonly download: string; readonly licence: string }[];
  readonly backups: BackupState;
  readonly diskEncryption: DiskEncryptionState;
  /** Where the key is: the Keychain, or a file beside the data — which protects only a copy of the folder alone. */
  readonly keyStore: 'keychain' | 'file';
  readonly key: 'present' | 'none' | 'unknown';
  /** The last capture that could not be kept, and when — never what it was. */
  readonly lastCaptureFailure: { readonly at: string; readonly message: string } | null;
  /** Sentences a screen shows: what is not encrypted, what is not checked. */
  readonly notes: readonly string[];
  /** Values in config.json read as something stricter. */
  readonly problems: readonly string[];
}

async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const path = join(dir, name);
    try {
      const info = await stat(path);
      total += info.isDirectory() ? await folderBytes(path) : info.size;
    } catch {
      // Gone since it was listed.
    }
  }
  return total;
}

async function waitingLines(paths: SearchPaths): Promise<number> {
  let names: string[];
  try {
    names = await readdir(paths.inbox);
  } catch {
    return 0;
  }
  let lines = 0;
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue;
    try {
      const text = await readFile(join(paths.inbox, name), 'utf8');
      lines += text.split('\n').filter((line) => line.trim() !== '').length;
    } catch {
      // Taken since it was listed.
    }
  }
  return lines;
}

/**
 * Counts kept, read without opening any record: the database's own numbers, and the model and digest the vectors in
 * use were made with. Null when there is none.
 */
async function heldCounts(paths: SearchPaths): Promise<{
  messages: number;
  in: number;
  out: number;
  people: number;
  oldestSeenAt: number | null;
  serving: { name: string; digest: string } | null;
} | null> {
  try {
    await stat(paths.database);
  } catch {
    return null;
  }
  const sqlite = await loadSearchSqlite();
  let db: InstanceType<typeof sqlite.DatabaseSync>;
  try {
    db = new sqlite.DatabaseSync(paths.database, { readOnly: true });
  } catch {
    return null;
  }
  try {
    db.exec('PRAGMA busy_timeout = 2000');
    const row = db
      .prepare(
        `SELECT count(*) AS n, sum(direction = 'in') AS inbound, sum(direction = 'out') AS outbound, min(seen_at) AS oldest,
           (SELECT count(*) FROM people) AS people FROM messages`,
      )
      .get() as { n: number; inbound: number | null; outbound: number | null; oldest: number | null; people: number };
    return {
      messages: Number(row.n),
      in: Number(row.inbound ?? 0),
      out: Number(row.outbound ?? 0),
      people: Number(row.people),
      oldestSeenAt: row.oldest === null ? null : Number(row.oldest),
      serving: servingOf(db.prepare("SELECT value FROM meta WHERE key = 'serving'").get() as { value?: unknown }),
    };
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/** The model and digest of the complete set of vectors in use, as the index notes them; null when there is none. */
function servingOf(row: { value?: unknown } | undefined): { name: string; digest: string } | null {
  if (typeof row?.value !== 'string') return null;
  try {
    const parsed = JSON.parse(row.value) as { name?: unknown; digest?: unknown };
    return typeof parsed.name === 'string' && typeof parsed.digest === 'string'
      ? { name: parsed.name, digest: parsed.digest }
      : null;
  } catch {
    return null;
  }
}

/** A digest as a sentence shows it: its first 12 hex digits. */
function shortDigest(digest: string): string {
  return digest.replace(/^sha256:/u, '').slice(0, 12);
}

async function localOnlyMode(env: NodeJS.ProcessEnv): Promise<boolean> {
  if (env.OLLAMA_NO_CLOUD !== undefined && env.OLLAMA_NO_CLOUD !== '' && env.OLLAMA_NO_CLOUD !== '0') return true;
  try {
    const home = homeForDiscovery(homeDirectory(env), "Ollama's settings", env);
    const raw = await readFile(join(home, '.ollama', 'server.json'), 'utf8');
    return (JSON.parse(raw) as { disable_ollama_cloud?: unknown }).disable_ollama_cloud === true;
  } catch {
    return false;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Whether Search was ever switched on here: on now, or its folder is still there. */
export async function searchEverUsed(core: Core): Promise<boolean> {
  return (
    readSearchSettings(await core.config.load()).enabled === 'on' ||
    (await exists(searchPaths(core.paths.stateDir).dir))
  );
}

/** The accounts Search keeps, by id, with their name now. */
function accountViews(config: Config, settings: SearchSettings): SearchAccountView[] {
  return [...keptAccounts(config, settings).entries()].map(([id, account]) => ({ id, ...account }));
}

/**
 * Where Search stands, content-free (§8, `status`): on or off, the accounts, the days kept, what is held by count and
 * size, the model's state, the backup exclusion, FileVault and where the key is. Reads nothing any message says, makes
 * nothing, and asks the model server only for its list. Allowed anywhere.
 */
export async function searchStatus(core: Core, options: SearchOptions = {}): Promise<SearchStatus> {
  const env = envOf(options);
  const config = await core.config.load();
  const settings = readSearchSettings(config);
  const paths = searchPaths(core.paths.stateDir);
  const system = searchSystem(options.deps ?? {});
  let words: SearchStatus['words'] = 'ready';
  try {
    await probeSearchSqlite();
  } catch {
    words = 'needs-newer-node';
  }
  const held = words === 'ready' ? await heldCounts(paths).catch(() => null) : null;
  // The secret store is asked only where Search has been used: a machine that never switched it on has no key.
  let key: SearchStatus['key'] = 'none';
  if (settings.enabled === 'on' || (await exists(paths.dir))) {
    try {
      key = (await readSearchKey(await secretsOf(core, options))) === null ? 'none' : 'present';
    } catch {
      key = 'unknown';
    }
  }
  let model: SearchStatus['model'] = null;
  if (settings.model !== null) {
    const client = new OllamaClient(settings.model.address, settings.model.name, { exchange: options.deps?.exchange });
    const check = await client.check();
    model = {
      address: settings.model.address,
      name: settings.model.name,
      state: check.state,
      digest: check.digest ?? null,
      detail: check.detail,
      pull: `ollama pull ${settings.model.name}`,
      localOnly: await localOnlyMode(env),
      vectorsDigest: held?.serving?.name === settings.model.name ? held.serving.digest : null,
    };
  }
  // A model's new weights under the same name (a new `ollama pull`) are used at once: every kept message is made again
  // with them, without asking (§5; S9 said it would ask for Rebuild). Said here, while it is so (the review of
  // 2026-10-27).
  const newWeights =
    model !== null &&
    model.state === 'running' &&
    model.digest !== null &&
    model.vectorsDigest !== null &&
    model.digest !== model.vectorsDigest;
  let lastCaptureFailure: SearchStatus['lastCaptureFailure'] = null;
  try {
    const failure = JSON.parse(await readFile(join(paths.dir, CAPTURE_FAILURE_FILE), 'utf8')) as {
      at?: unknown;
      message?: unknown;
    };
    if (typeof failure.at === 'string' && typeof failure.message === 'string') {
      lastCaptureFailure = { at: failure.at, message: failure.message };
    }
  } catch {
    lastCaptureFailure = null;
  }
  const keyStore = secretsStoreOf(config);
  const backups = await backupState(paths, system);
  const diskEncryption = await diskEncryptionState(system);
  const notes = [
    'Treat this folder like your mail: the words index holds keyed hashes of the words, not the words, but the vectors are not encrypted, and vectors can be turned back into text close to what was said.',
    ...(keyStore === 'file'
      ? [
          'The key is kept in a file beside the data, so the encryption protects only a copy of the search folder alone.',
        ]
      : []),
    ...(system.platform === 'darwin' ? [] : ['Backups and disk encryption are not checked on this platform.']),
    ...(diskEncryption === 'off' ? ['FileVault is off: the disk itself is not encrypted.'] : []),
    ...(newWeights && model !== null
      ? [
          `The model ${model.name} has new weights (digest ${shortDigest(model.digest ?? '')}; the vectors in use were made with ${shortDigest(model.vectorsDigest ?? '')}): Search makes every kept message's vectors again with them, sending each message's words to it once more, and the vectors made before serve until that is done.`,
        ]
      : []),
  ];
  return {
    on: settings.enabled === 'on',
    accounts: accountViews(config, settings),
    retentionDays: searchRetentionDays(config),
    folder: paths.dir,
    kept: {
      messages: held?.messages ?? 0,
      asked: held?.in ?? 0,
      answered: held?.out ?? 0,
      people: held?.people ?? 0,
      waiting: await waitingLines(paths),
      bytes: await folderBytes(paths.dir),
      oldestDay:
        held === null || held.oldestSeenAt === null ? null : new Date(held.oldestSeenAt).toISOString().slice(0, 10),
    },
    words,
    model,
    models: SEARCH_MODELS.map((profile) => ({
      name: profile.name,
      download: profile.download,
      licence: profile.licence,
    })),
    backups,
    diskEncryption,
    keyStore,
    key,
    lastCaptureFailure,
    notes,
    problems: settings.problems,
  };
}

// ── Searching ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The longest a query may be, in characters, and the most hits one answer holds. */
export const MAX_QUERY_CHARS = 500;
export const MAX_SEARCH_LIMIT = 50;
export const DEFAULT_SEARCH_LIMIT = 20;

/** A query as the grammar takes it: 1 to 500 characters, none of them a control or a bidi character. */
export function searchQueryText(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new CommsError('USAGE', 'a search needs words to look for', {
      hint: 'Give them after the command, or after -- when they start with a dash.',
    });
  }
  const chars = [...value];
  if (chars.length > MAX_QUERY_CHARS) {
    throw new CommsError('USAGE', `a search is at most ${MAX_QUERY_CHARS} characters, not ${chars.length}`);
  }
  for (const char of chars) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || isDangerous(code)) {
      throw new CommsError('USAGE', 'a search cannot hold a control character, a line break or a bidi character');
    }
  }
  return value.trim();
}

const SPAN = /^(\d{1,4})([dh])$/;
const ISO = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const EPOCH_MS = /^\d{1,16}$/;

/** A time as milliseconds: milliseconds since 1970, an ISO time, or a span back from now — `7d`, `12h`. */
export function searchTime(value: string | number | undefined, now: number, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const text = String(value).trim();
  if (EPOCH_MS.test(text) && Number(text) <= 8.64e15) return Number(text);
  const span = SPAN.exec(text);
  if (span !== null) return now - Number(span[1]) * (span[2] === 'd' ? 86_400_000 : 3_600_000);
  const at = ISO.test(text) ? Date.parse(text) : Number.NaN;
  if (Number.isFinite(at)) return at;
  throw new CommsError(
    'USAGE',
    `${flag} takes milliseconds since 1970, an ISO time, or a span back from now such as 7d or 12h — not "${text.slice(0, 40)}"`,
  );
}

export interface SearchQueryRequest {
  readonly text: string;
  /** A person's id: only what they sent. */
  readonly person?: string | undefined;
  /** Accounts by name; every account Search keeps when left out. */
  readonly accounts?: readonly string[] | undefined;
  readonly channel?: string | undefined;
  readonly since?: string | number | undefined;
  readonly until?: string | number | undefined;
  readonly limit?: number | undefined;
  /** `in` (what people asked) unless asked: `out` for what was sent, `any` for both. */
  readonly direction?: string | undefined;
}

/** A hit: what a screen shows of one message, and what joins it to its story. */
export interface SearchHit {
  readonly sourceId: string;
  readonly eventId: string | null;
  readonly channel: SearchChannel;
  readonly account: { readonly id: string; readonly alias: string };
  readonly direction: SearchDirection;
  /** When it was sent, in milliseconds. */
  readonly at: number;
  readonly person: { readonly id: string; readonly linked: boolean } | null;
  /** The sender's handle — `email:<address>` or `slack:<team>/<user>` — plain when it is a plain one, else enveloped. */
  readonly handle: string | null;
  readonly from: string | null;
  readonly subject: string | null;
  readonly line: string;
  readonly excerpt: string;
  /** Slack's `mismatch` and `unrenderable`, shown on the hit. */
  readonly flags: readonly ('mismatch' | 'unrenderable')[];
  readonly partial: boolean;
  /** The replies Agent Comms sent to it. */
  readonly answeredBy: readonly { readonly sourceId: string; readonly at: number }[];
  /** Where it ranked in each list, 1-based, or null for a list it was not in. */
  readonly rank: { readonly words: number | null; readonly meaning: number | null };
}

export interface SearchQueryResult {
  /** `hybrid` when meaning was looked at too; `words` with no model, or one that failed its check. */
  readonly mode: 'hybrid' | 'words';
  /** Nothing left this machine: words only, or the local model checked this run. */
  readonly searchedOnThisMac: true;
  /** Kept messages with no vector yet in the set searched by meaning. */
  readonly pending: number;
  readonly model: { readonly name: string; readonly digest: string } | null;
  /** Why meaning was not looked at, when a model is set and it was not. */
  readonly modelNote: string | null;
  /** How many kept messages the filters left to look through. */
  readonly looked: number;
  readonly ms: number;
  readonly hits: readonly SearchHit[];
}

const PLAIN_ADDRESS = /^[a-z0-9._%+-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/i;
const PLAIN_SLACK = /^slack:[A-Z0-9]{1,40}\/[A-Z0-9]{1,40}$/;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const PLAIN_LINEAR = new RegExp(`^linear:${UUID}/${UUID}$`, 'u');

/** A handle as an answer gives it: bare when it is a plain address, a Slack id or a Linear id, enveloped otherwise. */
function shownHandle(handle: string | null): string | null {
  if (handle === null) return null;
  if (PLAIN_SLACK.test(handle) || PLAIN_LINEAR.test(handle)) return handle;
  if (handle.startsWith('email:') && PLAIN_ADDRESS.test(handle.slice('email:'.length))) return handle;
  return wrapUntrusted(handle, { field: 'handle' });
}

function wrapped(text: string | undefined, field: string, row: MessageRow, alias: string): string | null {
  if (text === undefined || text === '') return null;
  return wrapUntrusted(text, {
    field,
    id: row.sourceId,
    ...(/^[A-Za-z0-9._:@/-]{1,128}$/.test(alias) ? { inbox: alias } : {}),
  });
}

function flagsOf(row: MessageRow): ('mismatch' | 'unrenderable')[] {
  return [
    ...((row.flags & FLAG_MISMATCH) !== 0 ? (['mismatch'] as const) : []),
    ...((row.flags & FLAG_UNRENDERABLE) !== 0 ? (['unrenderable'] as const) : []),
  ];
}

interface OpenedIndex {
  readonly store: SearchStore;
  readonly config: Config;
  readonly settings: SearchSettings;
  readonly kept: Map<string, { alias: string; channel: SearchChannel }>;
  readonly keptFrom: number;
}

/** The index opened for a person's read, or null when nothing is kept yet. */
async function openForReading(core: Core, options: SearchOptions): Promise<OpenedIndex | null> {
  const config = await core.config.load();
  const settings = readSearchSettings(config);
  await probeSearchSqlite();
  const master = await readSearchKey(await secretsOf(core, options));
  if (master === null) return null;
  const store = await openSearchStore(searchPaths(core.paths.stateDir), master, { create: false });
  if (store === null) return null;
  return { store, config, settings, kept: keptAccounts(config, settings), keptFrom: keptFrom(config, nowOf(options)) };
}

function channelOf(value: string | undefined): SearchChannel | undefined {
  if (value === undefined) return undefined;
  if (value === 'gmail' || value === 'slack') return value;
  throw new CommsError('USAGE', `--channel is gmail or slack, not "${value.slice(0, 40)}"`);
}

function directionOf(value: string | undefined): SearchDirection | 'any' {
  if (value === undefined) return 'in';
  if (value === 'in' || value === 'out' || value === 'any') return value;
  throw new CommsError('USAGE', `--direction is in, out or any, not "${value.slice(0, 40)}"`);
}

function limitOf(value: number | undefined, max: number, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new CommsError('USAGE', `--limit is a whole number from 1 to ${max}, not ${String(value).slice(0, 20)}`);
  }
  return value;
}

function personIdOf(value: unknown): string {
  if (typeof value !== 'string' || !PERSON_ID.test(value)) {
    throw new CommsError('USAGE', `"${String(value).slice(0, 40)}" is not a person's id`, {
      hint: 'A person is p_ and 26 letters and digits, as search people lists them.',
    });
  }
  return value;
}

/** The accounts a read is narrowed to: those named, each one Search keeps, or every one it keeps. */
function accountFilter(opened: OpenedIndex, names: readonly string[] | undefined): string[] {
  if (names === undefined || names.length === 0) return [...opened.kept.keys()];
  return names.map((name) => {
    const found = [...opened.kept.entries()].find(([, account]) => account.alias === name);
    if (found === undefined) {
      throw new CommsError('USAGE', `Search keeps nothing for "${name.slice(0, 60)}"`, {
        hint: 'search status lists the accounts Search keeps.',
      });
    }
    return found[0];
  });
}

/** The person's handles, or NOT_FOUND. */
function handlesOfPerson(store: SearchStore, id: string, own: ReadonlySet<string>): string[] {
  if (store.person(id) === undefined) throw new CommsError('NOT_FOUND', `no person ${id} is kept`);
  return store
    .handlesOf(id)
    .map((entry) => entry.handle)
    .filter((handle) => !own.has(handle));
}

/** Every handle that is an account's own, from the configuration: never shown as a person. */
function ownHandleSet(config: Config): Set<string> {
  const own = new Set<string>();
  for (const inbox of Object.values(config.inboxes)) for (const handle of ownHandles(config, inbox.id)) own.add(handle);
  for (const account of Object.values(config.accounts)) {
    for (const handle of ownHandles(config, account.id)) own.add(handle);
  }
  return own;
}

/** Which vectors a query is compared with, and how many kept rows have none there yet. */
function servingGeneration(
  store: SearchStore,
  model: SearchModelSetting,
  check: SearchModelCheck,
): { generation: number; note: string | null } | null {
  if (check.state !== 'running') return null;
  const serving = store.generation('serving');
  // The same model at a new digest: the set it made before serves until the new one is complete (§5).
  if (serving !== null && serving.name === model.name) {
    return { generation: serving.generation, note: null };
  }
  const target = store.generation('target');
  if (target !== null && target.name === model.name) {
    return { generation: target.generation, note: null };
  }
  return null;
}

/**
 * A person's search (§6): first the inbox is indexed, for up to two seconds; then the filters, in SQL; the words, by
 * bm25; the meaning, by an exact scan of the current vectors against the query embedded by the local model; the two
 * fused by reciprocal rank. With no model, or one that fails its check, by words only, and it says so.
 */
export async function searchQuery(
  core: Core,
  request: SearchQueryRequest,
  options: SearchOptions = {},
): Promise<SearchQueryResult> {
  refuseSearchToAgents(envOf(options), 'search what Search on this machine keeps');
  const started = Date.now();
  const text = searchQueryText(request.text);
  const channel = channelOf(request.channel);
  const direction = directionOf(request.direction);
  const limit = limitOf(request.limit, MAX_SEARCH_LIMIT, DEFAULT_SEARCH_LIMIT);
  const now = nowOf(options);
  const since = searchTime(request.since, now, '--since');
  const until = searchTime(request.until, now, '--until');
  const person = request.person === undefined ? undefined : personIdOf(request.person);
  const run = async (): Promise<SearchQueryResult> => {
    const indexed = await runSearchIndex(core, { budgetMs: 2_000, waitMs: 2_000 }, options.deps ?? {});
    const opened = await openForReading(core, options);
    const empty = (note: string | null): SearchQueryResult => ({
      mode: 'words',
      searchedOnThisMac: true,
      pending: 0,
      model: null,
      modelNote: note,
      looked: 0,
      ms: Date.now() - started,
      hits: [],
    });
    if (opened === null) return empty(null);
    const { store, config, settings } = opened;
    try {
      const own = ownHandleSet(config);
      const filter: RowFilter = {
        accounts: accountFilter(opened, request.accounts),
        keptFrom: opened.keptFrom,
        ...(channel === undefined ? {} : { channel }),
        ...(since === undefined ? {} : { since }),
        ...(until === undefined ? {} : { until }),
        direction,
        ...(person === undefined ? {} : { handles: handlesOfPerson(store, person, own) }),
      };
      const terms = queryTerms(text);
      const words = store.wordsMatch(text, filter, MAX_SEARCH_LIMIT);
      let meaning: number[] = [];
      let mode: SearchQueryResult['mode'] = 'words';
      let modelNote: string | null = null;
      let pending = 0;
      let usedModel: SearchQueryResult['model'] = null;
      const looked = store.countRows(filter);
      if (settings.model !== null) {
        const client = new OllamaClient(settings.model.address, settings.model.name, {
          exchange: options.deps?.exchange,
        });
        const check = indexed.model ?? (await client.check());
        const serving = servingGeneration(store, settings.model, check);
        if (serving === null) {
          modelNote = check.state === 'running' ? 'no message has a vector from this model yet' : check.detail;
          pending = looked;
        } else {
          try {
            const [queryVector] = await client.embed([client.profile.query(text)]);
            if (queryVector !== undefined) {
              meaning = nearest(queryVector, store.vectors(serving.generation, filter), MAX_SEARCH_LIMIT);
              mode = 'hybrid';
              usedModel = { name: settings.model.name, digest: check.digest ?? '' };
            }
          } catch {
            modelNote = 'the local model could not read the question, so this is by words only';
          }
          const target = store.generation('target');
          pending = store.countWithoutVector(target?.generation ?? serving.generation);
        }
      }
      const found = store.rowsById([...new Set([...words, ...meaning])]);
      const atOf = new Map([...found.values()].map((row) => [row.id, row.at]));
      const fused = fuse(words, meaning, atOf).slice(0, limit);
      const rows = new Map(
        fused.flatMap((entry) => {
          const row = found.get(entry.id);
          return row === undefined ? [] : [[entry.id, row] as const];
        }),
      );
      const answers = store.answers([...rows.values()]);
      const hits: SearchHit[] = [];
      for (const entry of fused) {
        const row = rows.get(entry.id);
        if (row === undefined) continue;
        const account = opened.kept.get(row.accountId);
        if (account === undefined) continue;
        let record: ReturnType<SearchStore['record']>;
        try {
          record = store.record(row);
        } catch {
          continue;
        }
        const who = row.handle === null ? undefined : store.personOf(row.handle);
        hits.push({
          sourceId: row.sourceId,
          eventId: row.eventId,
          channel: row.channel,
          account: { id: row.accountId, alias: account.alias },
          direction: row.direction,
          at: row.at,
          person: who === undefined ? null : who,
          handle: shownHandle(row.handle),
          from: wrapped(record.fromName, 'from-name', row, account.alias),
          subject: wrapped(record.subject, 'subject', row, account.alias),
          line: wrapped(record.line, 'line', row, account.alias) ?? '',
          excerpt: wrapped(excerpt(record.text, terms), 'excerpt', row, account.alias) ?? '',
          flags: flagsOf(row),
          partial: row.partial,
          answeredBy: answers.get(row.sourceId) ?? [],
          rank: { words: entry.words, meaning: entry.meaning },
        });
      }
      return {
        mode,
        searchedOnThisMac: true,
        pending,
        model: usedModel,
        modelNote,
        looked,
        ms: Date.now() - started,
        hits,
      };
    } finally {
      store.close();
    }
  };
  // One activity line: the words and a count, never an item — so no message reads as an agent's after a search.
  return withActivity(
    { core, channel: 'core', surface: 'cli', account: { id: '', alias: '' }, query: text },
    'core.search.query',
    'read',
    run,
    (result) => ({ count: result.hits.length }),
  );
}

// ── People ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SearchPersonView {
  readonly id: string;
  /** True once the person joined or separated handles themselves. */
  readonly linked: boolean;
  /** The name the person gave them: the person's own words, shown as they are. */
  readonly label: string | null;
  /** The latest name a sender gave, enveloped: a suggestion, never proof of who they are. */
  readonly name: string | null;
  readonly handles: readonly { readonly handle: string | null; readonly name: string | null }[];
  /** Messages kept from them in the time asked, and when the newest was sent. */
  readonly count: number;
  readonly lastAt: number | null;
  /** The accounts those messages are in, by id. */
  readonly accounts: readonly string[];
  /**
   * Where they were seen, by id: the accounts of their kept messages and every place an identity of theirs was seen —
   * an account, or a Linear connection — so the app shows them under each workspace that saw them, kept message or not
   * (discover people design §8, T4).
   */
  readonly places: readonly string[];
  /**
   * The names they are also known as, hidden ones left out: each provider's enveloped — someone else's words — and the
   * person's own as they are (discover people design §7).
   */
  readonly aka: readonly string[];
  /**
   * The newest of those messages, by source id, newest first, at most `PERSON_SOURCE_IDS`: the app joins each with what
   * became of it, to say whether one waits for the person, with no read of its own per person (sub-navigation design
   * 2026-11-11, board `People`'s Waiting for you).
   */
  readonly sourceIds: readonly string[];
}

/** How many of a person's messages `sourceIds` names: as many as the app's page for one person reads. */
export const PERSON_SOURCE_IDS = 50;

/** A name someone is also known as (discover people design §7). */
export interface SearchAkaName {
  /** A provider's, inside the untrusted-content envelope — someone else's words; the person's own, plain. */
  readonly name: string;
  readonly from: SearchProvider | 'you';
  /** A provider's name the person hid: kept out of `search people`'s `aka`, and out of what Same person? reads. */
  readonly hidden: boolean;
}

/** Two handles the person keeps apart: Not them, or one separated from the other (discover people design §5, §8). */
export interface SearchApartPair {
  /** As `shownHandle` gives them; `a < b` by the stored form. */
  readonly a: string | null;
  readonly b: string | null;
  /**
   * The two handles as the store holds them — canonical, and each fitting `SEARCH_HANDLE` — so the person's own app can
   * match a pair with an identity's `key` whatever `a` and `b` show. A key to match by, never words to show: a handle can
   * hold characters someone else chose, which is why `a` and `b` come enveloped when it does (review of 2026-11-20).
   */
  readonly aKey: string;
  readonly bKey: string;
  readonly why: 'not-them' | 'separated';
  readonly at: number;
}

/** One identity of a profile: a handle, its provider and workspace, the name it gave, and where it was seen. */
export interface SearchIdentity {
  /** As `shownHandle` gives it. */
  readonly handle: string | null;
  /** The handle as the store holds it: a key to match pairs kept apart by, never words to show (`SearchApartPair`). */
  readonly key: string;
  readonly provider: SearchProvider;
  /** The Slack team's id or the Linear organisation's; null for mail. The app names it from its accounts. */
  readonly workspace: string | null;
  /** The latest name it gave, enveloped. */
  readonly name: string | null;
  /** Each account or Linear connection it was seen in: messages kept there, or what Discover counted. */
  readonly seenIn: readonly { readonly place: string; readonly count: number; readonly lastAt: number | null }[];
}

/** One person as `search person` shows them: a profile — identities by provider, Also known as, and pairs kept apart. */
export interface SearchProfileView extends Omit<SearchPersonView, 'aka'> {
  readonly identities: readonly SearchIdentity[];
  readonly aka: readonly SearchAkaName[];
  readonly apart: readonly SearchApartPair[];
}

const PROVIDER_ORDER: readonly SearchProvider[] = ['mail', 'slack', 'linear'];

/** A handle's provider's place in a profile: mail, then Slack, then Linear, then anything later. */
function providerRank(handle: string): number {
  const at = PROVIDER_ORDER.indexOf(providerOf(handle) ?? ('' as SearchProvider));
  return at === -1 ? PROVIDER_ORDER.length : at;
}

/** The person's handles but an account's own, as a profile groups them: mail, Slack, Linear, each by handle. */
function identityHandles(
  store: SearchStore,
  id: string,
  own: ReadonlySet<string>,
): { handle: string; name: string | undefined; lastSeenAt: number }[] {
  return store
    .handlesOf(id)
    .filter((handle) => !own.has(handle.handle))
    .sort((a, b) => providerRank(a.handle) - providerRank(b.handle) || (a.handle < b.handle ? -1 : 1));
}

/** A name as Also known as compares it: no invisible character, each run of spaces one, nothing at either end. */
function akaKey(name: string): string {
  return stripInvisible(name).text.replace(/\s+/gu, ' ').trim();
}

/** A provider-given name, as an answer gives it: someone else's words, enveloped. */
function senderName(text: string | undefined): string | null {
  return text === undefined ? null : wrapUntrusted(text, { field: 'from-name' });
}

/**
 * Everything someone is also known as, before it is shown: each provider's name once — in the order of their identities
 * — marked hidden when the person hid it, then the names the person added.
 */
function akaEntries(
  handles: readonly { handle: string; name: string | undefined }[],
  record: AkaRecord,
): { name: string; from: SearchProvider | 'you'; hidden: boolean }[] {
  const hidden = new Set(record.hidden.map(akaKey));
  const seen = new Set<string>();
  const entries: { name: string; from: SearchProvider | 'you'; hidden: boolean }[] = [];
  for (const handle of handles) {
    const from = providerOf(handle.handle);
    if (handle.name === undefined || from === null) continue;
    const key = akaKey(handle.name);
    if (key === '' || seen.has(key)) continue;
    seen.add(key);
    entries.push({ name: handle.name, from, hidden: hidden.has(key) });
  }
  for (const name of record.added) entries.push({ name, from: 'you', hidden: false });
  return entries;
}

/** An Also known as name as an answer gives it: a provider's enveloped, the person's own plain. */
function shownAka(entry: { name: string; from: SearchProvider | 'you'; hidden: boolean }): SearchAkaName {
  return {
    name: entry.from === 'you' ? entry.name : (senderName(entry.name) ?? ''),
    from: entry.from,
    hidden: entry.hidden,
  };
}

/** A pair kept apart, as an answer gives it. */
function shownPair(row: ApartRow): SearchApartPair {
  return { a: shownHandle(row.a), b: shownHandle(row.b), aKey: row.a, bKey: row.b, why: row.why, at: row.at };
}

function personView(
  store: SearchStore,
  entry: { id: string; linked: boolean; label: string | undefined; count: number; lastAt: number | null },
  own: ReadonlySet<string>,
  filter: RowFilter,
): SearchPersonView {
  const handles = store.handlesOf(entry.id).filter((handle) => !own.has(handle.handle));
  const newest = [...handles].sort((a, b) => b.lastSeenAt - a.lastSeenAt).find((handle) => handle.name !== undefined);
  return {
    id: entry.id,
    linked: entry.linked,
    label: entry.label ?? null,
    name: senderName(newest?.name),
    handles: handles.map((handle) => ({ handle: shownHandle(handle.handle), name: senderName(handle.name) })),
    count: entry.count,
    lastAt: entry.lastAt,
    accounts: store.messageAccountsOfPerson(entry.id, filter),
    places: store.accountsOfPerson(entry.id, filter),
    aka: akaEntries(identityHandles(store, entry.id, own), store.aka(entry.id))
      .filter((each) => !each.hidden)
      .map((each) => shownAka(each).name),
    sourceIds: store.sourceIdsOfPerson(entry.id, filter, PERSON_SOURCE_IDS),
  };
}

/** Where one handle was seen: its kept messages' accounts and the places Discover counted, by place, the larger count. */
function seenIn(store: SearchStore, handle: string, filter: RowFilter): SearchIdentity['seenIn'] {
  const merged = new Map<string, { place: string; count: number; lastAt: number | null }>();
  for (const each of [...store.messagePlacesOf(handle, filter), ...store.places(handle)]) {
    const held = merged.get(each.place);
    if (held === undefined) {
      merged.set(each.place, { ...each });
      continue;
    }
    held.count = Math.max(held.count, each.count);
    held.lastAt =
      held.lastAt === null ? each.lastAt : each.lastAt === null ? held.lastAt : Math.max(held.lastAt, each.lastAt);
  }
  return [...merged.values()].sort((a, b) => (a.place < b.place ? -1 : a.place > b.place ? 1 : 0));
}

/** The workspace a handle names: a Slack team's id or a Linear organisation's; none for an address. */
function workspaceOfHandle(handle: string): string | null {
  const provider = providerOf(handle);
  if (provider !== 'slack' && provider !== 'linear') return null;
  const rest = handle.slice(provider.length + 1);
  return rest.slice(0, rest.indexOf('/'));
}

/** A person as a profile: what `search people` gives, with their identities, Also known as and pairs kept apart. */
function profileView(
  store: SearchStore,
  view: SearchPersonView,
  own: ReadonlySet<string>,
  filter: RowFilter,
): SearchProfileView {
  const handles = identityHandles(store, view.id, own);
  const identities = handles.flatMap((handle): SearchIdentity[] => {
    const provider = providerOf(handle.handle);
    if (provider === null) return [];
    return [
      {
        handle: shownHandle(handle.handle),
        key: handle.handle,
        provider,
        workspace: workspaceOfHandle(handle.handle),
        name: senderName(handle.name),
        seenIn: seenIn(store, handle.handle, filter),
      },
    ];
  });
  return {
    ...view,
    identities,
    aka: akaEntries(handles, store.aka(view.id)).map(shownAka),
    apart: store.apartPairs(handles.map((handle) => handle.handle)).map(shownPair),
  };
}

/** Every person something is kept from (S5, §6): their handles, latest name, count and when they last wrote. */
export async function searchPeople(
  core: Core,
  request: { readonly since?: string | number | undefined } = {},
  options: SearchOptions = {},
): Promise<{ readonly people: readonly SearchPersonView[] }> {
  refuseSearchToAgents(envOf(options), 'list the people Search on this machine keeps messages from');
  const since = searchTime(request.since, nowOf(options), '--since');
  await runSearchIndex(core, { budgetMs: 0, waitMs: 2_000 }, options.deps ?? {});
  const opened = await openForReading(core, options);
  if (opened === null) return { people: [] };
  const { store, config } = opened;
  try {
    const own = ownHandleSet(config);
    const filter: RowFilter = {
      accounts: [...opened.kept.keys()],
      keptFrom: opened.keptFrom,
      direction: 'in',
      ...(since === undefined ? {} : { since }),
    };
    const people = store
      .people(filter)
      .filter((entry) => entry.count > 0 || entry.linked || entry.label !== undefined)
      .map((entry) => personView(store, entry, own, filter))
      .filter((view) => view.handles.length > 0);
    return { people };
  } finally {
    store.close();
  }
}

export interface SearchPersonMessage {
  readonly sourceId: string;
  readonly eventId: string | null;
  readonly channel: SearchChannel;
  readonly account: { readonly id: string; readonly alias: string };
  readonly at: number;
  readonly line: string;
  readonly subject: string | null;
  readonly flags: readonly ('mismatch' | 'unrenderable')[];
  readonly partial: boolean;
  readonly answeredBy: readonly { readonly sourceId: string; readonly at: number }[];
}

/**
 * One person: their profile — handles, identities by provider, Also known as, the pairs kept apart — and what they
 * sent, newest first, one line each (§6; discover people design §7).
 */
export async function searchPerson(
  core: Core,
  id: string,
  request: { readonly since?: string | number | undefined; readonly limit?: number | undefined } = {},
  options: SearchOptions = {},
): Promise<{
  readonly person: SearchProfileView;
  readonly messages: readonly SearchPersonMessage[];
  readonly more: boolean;
}> {
  refuseSearchToAgents(envOf(options), 'read what Search on this machine keeps from a person');
  const person = personIdOf(id);
  const limit = limitOf(request.limit, 200, 50);
  const since = searchTime(request.since, nowOf(options), '--since');
  await runSearchIndex(core, { budgetMs: 0, waitMs: 2_000 }, options.deps ?? {});
  const opened = await openForReading(core, options);
  if (opened === null) throw new CommsError('NOT_FOUND', `no person ${person} is kept`);
  const { store, config } = opened;
  try {
    const own = ownHandleSet(config);
    const handles = handlesOfPerson(store, person, own);
    const filter: RowFilter = {
      accounts: [...opened.kept.keys()],
      keptFrom: opened.keptFrom,
      direction: 'in',
      handles,
      ...(since === undefined ? {} : { since }),
    };
    const rows = store.rows(filter, limit + 1);
    const answers = store.answers(rows);
    const messages = rows.slice(0, limit).flatMap((row): SearchPersonMessage[] => {
      const account = opened.kept.get(row.accountId);
      if (account === undefined) return [];
      let record: ReturnType<SearchStore['record']>;
      try {
        record = store.record(row);
      } catch {
        return [];
      }
      return [
        {
          sourceId: row.sourceId,
          eventId: row.eventId,
          channel: row.channel,
          account: { id: row.accountId, alias: account.alias },
          at: row.at,
          line: wrapped(record.line, 'line', row, account.alias) ?? '',
          subject: wrapped(record.subject, 'subject', row, account.alias),
          flags: flagsOf(row),
          partial: row.partial,
          answeredBy: answers.get(row.sourceId) ?? [],
        },
      ];
    });
    const entry = store.people({ ...filter, handles: undefined }).find((each) => each.id === person);
    const held = store.person(person);
    const everyone = { ...filter, handles: undefined };
    const view = personView(
      store,
      entry ?? { id: person, linked: held?.linked ?? false, label: held?.label, count: messages.length, lastAt: null },
      own,
      everyone,
    );
    return { person: profileView(store, view, own, everyone), messages, more: rows.length > limit };
  } finally {
    store.close();
  }
}

/** One kept message in full: its text, subject and sender enveloped, and the replies sent to it (§8, `show`). */
export async function searchShow(
  core: Core,
  sourceId: string,
  options: SearchOptions = {},
): Promise<{
  readonly message: SearchHit & {
    readonly text: string;
    readonly threadId: string | null;
    readonly replyTo: string | null;
  };
}> {
  refuseSearchToAgents(envOf(options), 'read a message Search on this machine keeps');
  if (typeof sourceId !== 'string' || !/^[A-Za-z0-9._:/@+=-]{1,400}$/.test(sourceId)) {
    throw new CommsError('USAGE', `"${String(sourceId).slice(0, 40)}" is not a message's id`, {
      hint: 'A Gmail message id, or a Slack message as <channelId>/<ts>, as a search returns it.',
    });
  }
  await runSearchIndex(core, { budgetMs: 0, waitMs: 2_000 }, options.deps ?? {});
  const opened = await openForReading(core, options);
  const notFound = () => new CommsError('NOT_FOUND', `Search keeps no message ${sourceId}`);
  if (opened === null) throw notFound();
  const { store } = opened;
  try {
    const row = store.rowBySource(sourceId);
    const account = row === undefined ? undefined : opened.kept.get(row.accountId);
    if (row === undefined || account === undefined || row.seenAt < opened.keptFrom) throw notFound();
    const record = store.record(row);
    const who = row.handle === null ? undefined : store.personOf(row.handle);
    return {
      message: {
        sourceId: row.sourceId,
        eventId: row.eventId,
        channel: row.channel,
        account: { id: row.accountId, alias: account.alias },
        direction: row.direction,
        at: row.at,
        person: who ?? null,
        handle: shownHandle(row.handle),
        from: wrapped(record.fromName, 'from-name', row, account.alias),
        subject: wrapped(record.subject, 'subject', row, account.alias),
        line: wrapped(record.line, 'line', row, account.alias) ?? '',
        excerpt: wrapped(excerpt(record.text, []), 'excerpt', row, account.alias) ?? '',
        text: wrapped(record.text, 'text', row, account.alias) ?? '',
        threadId: row.threadId,
        replyTo: row.replyTo,
        flags: flagsOf(row),
        partial: row.partial,
        answeredBy: store.answers([row]).get(row.sourceId) ?? [],
        rank: { words: null, meaning: null },
      },
    };
  } finally {
    store.close();
  }
}

// ── Upkeep ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The longest `search index --budget` may run, in seconds. */
export const MAX_INDEX_BUDGET_SECONDS = 600;
export const DEFAULT_INDEX_BUDGET_SECONDS = 30;

/** One index run (S10): the inbox taken, vectors made while the budget lasts, what is past its days pruned. */
export async function searchIndex(
  core: Core,
  request: { readonly budgetSeconds?: number | undefined } = {},
  options: SearchOptions = {},
): Promise<IndexRunResult> {
  refuseSearchToAgents(envOf(options), 'run the indexer of Search on this machine');
  const budget = request.budgetSeconds ?? DEFAULT_INDEX_BUDGET_SECONDS;
  if (!Number.isInteger(budget) || budget < 0 || budget > MAX_INDEX_BUDGET_SECONDS) {
    throw new CommsError('USAGE', `--budget is a whole number of seconds from 0 to ${MAX_INDEX_BUDGET_SECONDS}`);
  }
  await probeSearchSqlite();
  return runSearchIndex(core, { budgetMs: budget * 1000, waitMs: 5_000 }, options.deps ?? {});
}

/**
 * Rebuild (§5): a new set of vectors is started for the model in force, and made from the kept text while the budget
 * lasts; the set before serves until the new one is complete, and `search index` goes on with it. Words keep working.
 */
export async function searchRebuild(
  core: Core,
  request: { readonly budgetSeconds?: number | undefined } = {},
  options: SearchOptions = {},
): Promise<IndexRunResult> {
  refuseSearchToAgents(envOf(options), 'rebuild what Search on this machine keeps');
  const budget = request.budgetSeconds ?? DEFAULT_INDEX_BUDGET_SECONDS;
  if (!Number.isInteger(budget) || budget < 0 || budget > MAX_INDEX_BUDGET_SECONDS) {
    throw new CommsError('USAGE', `--budget is a whole number of seconds from 0 to ${MAX_INDEX_BUDGET_SECONDS}`);
  }
  await probeSearchSqlite();
  return runSearchIndex(core, { budgetMs: budget * 1000, waitMs: 5_000, rebuild: true }, options.deps ?? {});
}

/** The index opened to change a person: under the index lock, since only one writer may write. */
async function withWritableIndex<T>(
  core: Core,
  options: SearchOptions,
  fn: (store: SearchStore, opened: OpenedIndex) => T,
): Promise<T> {
  const paths = searchPaths(core.paths.stateDir);
  await probeSearchSqlite();
  return withFileLock(
    paths.indexLock,
    async () => {
      const opened = await openForReading(core, options);
      if (opened === null) throw new CommsError('NOT_FOUND', 'Search keeps nothing yet');
      try {
        return opened.store.transaction(() => fn(opened.store, opened));
      } finally {
        opened.store.close();
      }
    },
    { timeoutMs: 10_000, staleMs: 30_000 },
  );
}

/** What `searchLink` takes besides the two people: whether to join them even where the person kept handles apart. */
export interface SearchLinkOptions extends SearchOptions {
  /** `search link --forget-apart`: join anyway, and forget the pairs kept apart between the two. */
  readonly forgetApart?: boolean | undefined;
}

/**
 * The person's own act (S5): two people are one — every handle of `other` joins `into`. Names never join anything;
 * only this does, and `unlink` undoes it. Where the person kept a handle of one apart from a handle of the other — Not
 * them, or Separate — it asks first (discover people design §5.4): refused as `KEPT_APART`, with how many pairs, unless
 * `forgetApart` says to join anyway and forget them.
 */
export async function searchLink(
  core: Core,
  into: string,
  other: string,
  options: SearchLinkOptions = {},
): Promise<{ readonly person: string; readonly joined: string; readonly handles: readonly (string | null)[] }> {
  refuseSearchToAgents(envOf(options), 'join two people in Search on this machine');
  const a = personIdOf(into);
  const b = personIdOf(other);
  if (a === b) throw new CommsError('USAGE', 'a person is already the same person as themselves');
  return withWritableIndex(core, options, (store) => {
    if (store.person(a) === undefined) throw new CommsError('NOT_FOUND', `no person ${a} is kept`);
    if (store.person(b) === undefined) throw new CommsError('NOT_FOUND', `no person ${b} is kept`);
    const apart = store.apartBetween(a, b).length;
    // The count alone, never a handle: the person's app shows its own words for the pairs it holds.
    if (apart > 0 && options.forgetApart !== true) {
      throw new CommsError(
        'KEPT_APART',
        `you keep ${apart === 1 ? 'a pair' : `${apart} pairs`} of these two people's handles apart, so they were not joined`,
        {
          hint: 'Join them anyway with search link --forget-apart, which forgets those pairs.',
          details: { reason: 'KEPT_APART', count: apart },
        },
      );
    }
    store.link(a, b, nowOf(options));
    return { person: a, joined: b, handles: store.handlesOf(a).map((entry) => shownHandle(entry.handle)) };
  });
}

/** The person's own act: one handle becomes a person of its own again. */
export async function searchUnlink(
  core: Core,
  handle: string,
  options: SearchOptions = {},
): Promise<{ readonly handle: string | null; readonly person: string; readonly from: string }> {
  refuseSearchToAgents(envOf(options), 'separate people in Search on this machine');
  if (typeof handle !== 'string' || !SEARCH_HANDLE.test(handle)) {
    throw new CommsError('USAGE', `"${String(handle).slice(0, 60)}" is not a handle`, {
      hint: HANDLE_HINT,
    });
  }
  return withWritableIndex(core, options, (store) => {
    const held = store.personOf(handle);
    if (held === undefined) throw new CommsError('NOT_FOUND', 'Search keeps no such handle');
    if (store.handleCount(held.id) < 2) {
      throw new CommsError('USAGE', 'that handle is the only one its person has, so there is nothing to separate');
    }
    const person = store.unlink(handle, nowOf(options));
    return { handle: shownHandle(handle), person, from: held.id };
  });
}

/** The longest label, in characters. */
export const MAX_LABEL_CHARS = 80;

/** A name the person gives, as a label is checked: 1 to 80 characters once trimmed, no control or bidi character. */
function labelText(value: unknown, what = 'a label'): string {
  const text = typeof value === 'string' ? value.trim() : '';
  const chars = [...text];
  if (
    chars.length === 0 ||
    chars.length > MAX_LABEL_CHARS ||
    chars.some((char) => isDangerous(char.codePointAt(0) ?? 0) || (char.codePointAt(0) ?? 0) < 0x20)
  ) {
    throw new CommsError('USAGE', `${what} is 1 to ${MAX_LABEL_CHARS} characters, with no control or bidi character`);
  }
  return text;
}

/** The person's own act: the name they know someone by — kept sealed, shown as theirs. */
export async function searchLabel(
  core: Core,
  id: string,
  label: string,
  options: SearchOptions = {},
): Promise<{ readonly person: string; readonly label: string }> {
  refuseSearchToAgents(envOf(options), 'name a person in Search on this machine');
  const person = personIdOf(id);
  const text = labelText(label);
  return withWritableIndex(core, options, (store) => {
    if (store.person(person) === undefined) throw new CommsError('NOT_FOUND', `no person ${person} is kept`);
    store.setLabel(person, text, nowOf(options));
    return { person, label: text };
  });
}

// ── Profiles (discover people design, 2026-11-20) ──────────────────────────────────────────────────────────────

const HANDLE_HINT =
  'A handle is email:<address>, slack:<team>/<user> or linear:<organization>/<user>, as search person lists them.';

/** A handle the person names, or USAGE: an address made canonical, as the capture makes it, and checked again. */
function handleArgument(value: unknown): string {
  if (typeof value !== 'string' || !SEARCH_HANDLE.test(value)) {
    throw new CommsError('USAGE', `"${String(value).slice(0, 60)}" is not a handle`, { hint: HANDLE_HINT });
  }
  if (!value.startsWith('email:')) return value;
  const handle = `email:${canonicalAddress(value.slice('email:'.length))}`;
  if (!SEARCH_HANDLE.test(handle)) {
    throw new CommsError('USAGE', `"${value.slice(0, 60)}" is not a handle`, { hint: HANDLE_HINT });
  }
  return handle;
}

/** Where an identity was seen: an account's id (a mailbox or a Slack workspace), or a Linear connection's. */
const PLACE = /^(?:(?:ibx|acc)_[A-Za-z0-9]{1,64}|lnc_[A-Za-z0-9_-]{16})$/;

/** The most identities one `search add` keeps, and the largest count one names. */
export const MAX_ADD_IDENTITIES = 20;
export const MAX_IDENTITY_COUNT = 1_000_000;

export interface SearchAddIdentity {
  /** A handle, as `SEARCH_HANDLE` takes it. */
  readonly handle: string;
  /** The provider's name for it, as given: sealed as the handle's name. */
  readonly name?: string | null;
  /** An account's id (`ibx_…`, `acc_…`), or a Linear connection's (`lnc_…`). */
  readonly place: string;
  /** Messages, conversations or issues seen there: 0 to 1,000,000. */
  readonly count: number;
}

export interface SearchAddRequest {
  /**
   * The workspace the person is viewing, by its word (`search add --workspace`): every identity's place is one of its
   * own — its mailboxes, its Slack workspaces, its Linear connections — or nothing is kept.
   */
  readonly workspace: string;
  /** An existing person's id; absent makes a new person. */
  readonly to?: string;
  /** Checked as `search label` checks one. */
  readonly label?: string;
  /** 1 to 20. */
  readonly identities: readonly SearchAddIdentity[];
}

export interface SearchAddResult {
  readonly person: string;
  readonly created: boolean;
  /** Handles new to the person, as `shownHandle` gives them. */
  readonly added: readonly (string | null)[];
  /** Handles the person had already: their places are updated. */
  readonly already: readonly (string | null)[];
}

/** A request as an object, any field not one of `known` refused: a request is a closed shape. */
function closedShape(value: unknown, known: readonly string[], what: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new CommsError('USAGE', `${what} is a JSON object`);
  }
  const extra = Object.keys(value).filter((key) => !known.includes(key));
  if (extra.length > 0) {
    throw new CommsError('USAGE', `${what} takes no "${extra[0]?.slice(0, 40)}"`, {
      hint: `It takes ${known.join(', ')}.`,
    });
  }
  return value as Record<string, unknown>;
}

/** A provider's name, cleaned as the capture cleans a sender's: no control character, spaces as one, 200 at most. */
function providerName(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new CommsError('USAGE', "an identity's name is text, or null");
  const clean = stripInvisible(value).text.replace(/\s+/gu, ' ').trim();
  if (clean === '') return undefined;
  return [...clean].slice(0, MAX_NAME_CHARS).join('');
}

/** A `search add` request, checked whole before anything is opened. */
function addRequestOf(request: unknown): {
  workspace: string;
  to?: string;
  label?: string;
  identities: IdentityInput[];
} {
  const body = closedShape(request, ['workspace', 'to', 'label', 'identities'], 'a search add request');
  const workspace = typeof body.workspace === 'string' ? parseOrganisation(body.workspace) : null;
  if (workspace === null) {
    throw new CommsError('USAGE', 'a search add request names the workspace it keeps the person in, by its word', {
      hint: 'search add - --workspace <word>, as workspaces list shows the word.',
    });
  }
  const to = body.to === undefined ? undefined : personIdOf(body.to);
  const label = body.label === undefined ? undefined : labelText(body.label);
  const list = body.identities;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_ADD_IDENTITIES) {
    throw new CommsError('USAGE', `a search add request names 1 to ${MAX_ADD_IDENTITIES} identities`);
  }
  const seen = new Set<string>();
  const identities = list.map((raw): IdentityInput => {
    const each = closedShape(raw, ['handle', 'name', 'place', 'count'], 'an identity');
    const handle = handleArgument(each.handle);
    if (typeof each.place !== 'string' || !PLACE.test(each.place)) {
      throw new CommsError('USAGE', `"${String(each.place).slice(0, 60)}" is not a place an identity was seen`, {
        hint: 'A place is an account id (ibx_…, acc_…) or a Linear connection id (lnc_…).',
      });
    }
    if (
      typeof each.count !== 'number' ||
      !Number.isInteger(each.count) ||
      each.count < 0 ||
      each.count > MAX_IDENTITY_COUNT
    ) {
      throw new CommsError('USAGE', `an identity's count is a whole number from 0 to ${MAX_IDENTITY_COUNT}`);
    }
    const key = `${handle}\0${each.place}`;
    if (seen.has(key)) throw new CommsError('USAGE', 'a search add request names one handle in one place once');
    seen.add(key);
    const name = providerName(each.name);
    return { handle, place: each.place, count: each.count, ...(name === undefined ? {} : { name }) };
  });
  return { workspace, ...(to === undefined ? {} : { to }), ...(label === undefined ? {} : { label }), identities };
}

/**
 * Refuses, as USAGE, a place that does not fit its identity's kind (the review of 2026-11-20): where each source saw it.
 *
 * - **A Slack user** is seen through a Slack account here: the place means "seen through this account", whatever team
 *   the handle names. `slack conversation-people` gives each member their own team's id, which in Enterprise Grid, and
 *   for some Slack Connect members, is not the account's (the re-review of 2026-11-20); never a mailbox or a Linear
 *   connection.
 * - **A Linear user** is seen in a Linear connection (`lnc_…`). Which organisation a connection is in, only the event
 *   service knows, so here it is the kind alone.
 * - **An address** is seen in a mailbox here — `gmail people`, past sessions — or where a Slack member or a Linear user
 *   gave it as their email: a Slack account here, or a Linear connection. Discover joins those by address and adds the
 *   address with the place it came from (design §5.1).
 *
 * An account id this configuration does not have fits nothing.
 */
function placeFits(config: Config, identity: IdentityInput): void {
  const provider = providerOf(identity.handle);
  const place = identity.place;
  const mailbox = place.startsWith('ibx_') && Object.values(config.inboxes).some((inbox) => inbox.id === place);
  const slack = place.startsWith('acc_')
    ? Object.values(config.accounts).find((account) => account.id === place && account.platform === 'slack')
    : undefined;
  const linear = place.startsWith('lnc_');
  const fits =
    provider === 'mail'
      ? mailbox || slack !== undefined || linear
      : provider === 'slack'
        ? slack !== undefined
        : provider === 'linear'
          ? linear
          : false;
  if (fits) return;
  const words = { mail: 'An address', slack: 'A Slack user', linear: 'A Linear user' } as const;
  const where = {
    mail: 'a mailbox here, a Slack account here, or a Linear connection',
    slack: 'a Slack account here',
    linear: 'a Linear connection (lnc_…)',
  } as const;
  throw new CommsError(
    'USAGE',
    `${provider === null ? 'An identity' : words[provider]} is not seen in ${place}: it is seen in ${provider === null ? 'nothing here' : where[provider]}`,
    { hint: 'A place is the account or the Linear connection that saw the identity, as Discover people reads them.' },
  );
}

/** The reason a place outside the workspace in view is refused with: a closed word, beside USAGE. */
export const PLACE_NOT_IN_WORKSPACE = 'PLACE_NOT_IN_WORKSPACE';

/**
 * Refuses, before anything is opened, an identity seen outside `workspace` (discover people design §3: only the
 * workspace in view is read, and another workspace's accounts are never offered). A mailbox or a Slack account is the
 * workspace's when it belongs there (`tenantOfAccountId`); a Linear connection when the event service says it is
 * connected there — asked only when a place is one, and when it cannot say, nothing is kept. Refused as USAGE with
 * `details.reason` `PLACE_NOT_IN_WORKSPACE`, the message naming no id; or as TRANSIENT, `EVENT_SERVICE_UNREADABLE`.
 */
async function placesInWorkspace(
  core: Core,
  config: Config,
  workspace: string,
  identities: readonly IdentityInput[],
  options: SearchOptions,
): Promise<void> {
  const outside = (place: string): never => {
    throw new CommsError(
      'USAGE',
      `One of these identities was seen outside the ${workspace} workspace, so nothing was kept`,
      {
        hint: 'Keep a person with what this workspace’s own mailboxes, Slack workspaces and Linear workspaces saw.',
        details: { reason: PLACE_NOT_IN_WORKSPACE, workspace, place },
      },
    );
  };
  for (const { place } of identities) {
    if (!place.startsWith('lnc_') && tenantOfAccountId(config, place) !== workspace) outside(place);
  }
  const linear = [...new Set(identities.flatMap(({ place }) => (place.startsWith('lnc_') ? [place] : [])))];
  if (linear.length === 0) return;
  const listed = await (options.deps?.linearConnections ?? (() => askEventServiceLinear(core)))();
  if (listed === 'unreadable') {
    throw new CommsError(
      'TRANSIENT',
      `the event service could not say which Linear workspaces are in ${workspace}, so nothing was kept`,
      {
        hint: 'Turn the event service on, then add them again.',
        details: { reason: 'EVENT_SERVICE_UNREADABLE' },
      },
    );
  }
  // No event service on this Mac: no Linear connection here, in any workspace.
  const ours = new Set(
    listed === 'no-service' ? [] : listed.flatMap((each) => (each.tenant === workspace ? [each.id] : [])),
  );
  for (const place of linear) if (!ours.has(place)) outside(place);
}

/**
 * The person's own act (discover people design §8): keeps a person with identities no message may name yet — a new
 * person, linked, or more for one already kept — with where each was seen, each in the workspace the person is viewing.
 * Refused whole, with nothing written, when a place is not that workspace's (`placesInWorkspace`), a handle is another
 * person's (`search link` joins people) or two of them are kept apart. Never an agent's: it would let an agent decide
 * who someone is (S5).
 */
export async function searchAdd(
  core: Core,
  request: SearchAddRequest,
  options: SearchOptions = {},
): Promise<SearchAddResult> {
  refuseSearchToAgents(envOf(options), 'keep a person in Search on this machine');
  const checked = addRequestOf(request);
  const config = await core.config.load();
  if (!readTenants(config).has(checked.workspace)) {
    throw new CommsError('NOT_FOUND', `there is no workspace called ${checked.workspace}`, {
      hint: 'Name one of your workspaces by its word, as workspaces list shows it.',
    });
  }
  for (const identity of checked.identities) placeFits(config, identity);
  await placesInWorkspace(core, config, checked.workspace, checked.identities, options);
  const handles = [...new Set(checked.identities.map((identity) => identity.handle))];
  return withWritableIndex(core, options, (store) => {
    if (checked.to !== undefined && store.person(checked.to) === undefined) {
      throw new CommsError('NOT_FOUND', `no person ${checked.to} is kept`);
    }
    const fresh: string[] = [];
    for (const handle of handles) {
      const held = store.personOf(handle);
      if (held === undefined) fresh.push(handle);
      else if (held.id !== checked.to) {
        throw new CommsError('CONFLICT', "one of these handles is another person's", {
          hint: 'search link <person> <person> joins two people; or leave this identity out.',
          details: { reason: 'HANDLE_TAKEN', handle: shownHandle(handle), person: held.id },
        });
      }
    }
    // A pair the person keeps apart, between a handle new to them and any other they would then have.
    const theirs = checked.to === undefined ? [] : store.handlesOf(checked.to).map((entry) => entry.handle);
    const all = new Set([...handles, ...theirs]);
    const pairs = store.apartPairs(fresh).filter((pair) => all.has(pair.a) && all.has(pair.b));
    if (pairs.length > 0) {
      throw new CommsError('CONFLICT', 'the person keeps some of these handles apart', {
        hint: 'search apart --forget <handle> <handle> forgets a pair, if they are one person after all.',
        details: { reason: 'KEPT_APART', pairs: pairs.map(shownPair) },
      });
    }
    const kept = store.addIdentities(checked.to ?? null, checked.identities, checked.label, nowOf(options));
    return {
      person: kept.person,
      created: kept.created,
      added: kept.added.map(shownHandle),
      already: kept.already.map(shownHandle),
    };
  });
}

export type SearchAkaRequest =
  | { readonly person: string }
  | { readonly person: string; readonly add: string }
  | { readonly person: string; readonly remove: string }
  | { readonly person: string; readonly hide: string }
  | { readonly person: string; readonly show: string };

export interface SearchAkaResult {
  readonly person: string;
  readonly aka: readonly SearchAkaName[];
}

/**
 * The names someone is also known as (discover people design §7): each provider's, and the person's own. With one
 * change, the person's own act: add a name of theirs or remove one, hide a provider's or show it again. Sealed in the
 * person's own store, and never an agent's to give, as a label is not.
 */
export async function searchAka(
  core: Core,
  request: SearchAkaRequest,
  options: SearchOptions = {},
): Promise<SearchAkaResult> {
  refuseSearchToAgents(envOf(options), 'change the names someone is known by in Search on this machine');
  const body = closedShape(request, ['person', 'add', 'remove', 'hide', 'show'], 'a search aka request');
  const person = personIdOf(body.person);
  const changes = (['add', 'remove', 'hide', 'show'] as const).filter((key) => body[key] !== undefined);
  if (changes.length > 1) throw new CommsError('USAGE', 'one change at a time: --add, --remove, --hide or --show');
  const change = changes[0];
  const name = change === undefined ? undefined : labelText(body[change], 'a name');
  const run = (store: SearchStore, own: ReadonlySet<string>): SearchAkaResult => {
    if (store.person(person) === undefined) throw new CommsError('NOT_FOUND', `no person ${person} is kept`);
    const handles = identityHandles(store, person, own);
    const record = store.aka(person);
    if (change !== undefined && name !== undefined) {
      const key = akaKey(name);
      const providers = akaEntries(handles, { added: [], hidden: [] }).map((entry) => akaKey(entry.name));
      const added = [...record.added];
      const hidden = [...record.hidden];
      const at = (list: readonly string[]) => list.findIndex((each) => akaKey(each) === key);
      switch (change) {
        case 'add':
          if (at(added) === -1) {
            if (added.length >= MAX_AKA_NAMES) {
              throw new CommsError('USAGE', `someone is known by at most ${MAX_AKA_NAMES} names you added`);
            }
            added.push(name);
          }
          break;
        case 'remove':
          if (at(added) === -1) {
            throw providers.includes(key)
              ? new CommsError('USAGE', "that name is a provider's: hide it with --hide", {
                  hint: 'Only a name you added is removed.',
                })
              : new CommsError('NOT_FOUND', 'you added no such name for them');
          }
          added.splice(at(added), 1);
          break;
        case 'hide':
          if (!providers.includes(key)) {
            throw at(added) !== -1
              ? new CommsError('USAGE', 'that name is one you added: remove it with --remove', {
                  hint: "Only a provider's name is hidden.",
                })
              : new CommsError('NOT_FOUND', 'no provider gives them that name');
          }
          if (at(hidden) === -1) {
            if (hidden.length >= MAX_AKA_NAMES) {
              throw new CommsError('USAGE', `at most ${MAX_AKA_NAMES} of someone's names are hidden`);
            }
            hidden.push(name);
          }
          break;
        case 'show':
          if (at(hidden) === -1) throw new CommsError('NOT_FOUND', 'no such name of theirs is hidden');
          hidden.splice(at(hidden), 1);
          break;
      }
      store.setAka(person, { added, hidden }, nowOf(options));
    }
    return { person, aka: akaEntries(handles, store.aka(person)).map(shownAka) };
  };
  if (change === undefined) {
    const opened = await openForReading(core, options);
    if (opened === null) throw new CommsError('NOT_FOUND', `no person ${person} is kept`);
    try {
      return run(opened.store, ownHandleSet(opened.config));
    } finally {
      opened.store.close();
    }
  }
  return withWritableIndex(core, options, (store, opened) => run(store, ownHandleSet(opened.config)));
}

export type SearchApartRequest =
  | { readonly a: string; readonly b: string; readonly why: 'not-them' | 'separated' }
  | { readonly a: string; readonly b: string; readonly forget: true }
  | { readonly list: true; readonly person?: string };

export interface SearchApartResult {
  readonly pairs: readonly SearchApartPair[];
}

/**
 * Two handles kept apart (discover people design §5, §8): the person's answer to Same person?, remembered so nothing
 * joins or proposes them again — or a pair forgotten, or the pairs listed, every one or a person's. Kept until Delete
 * everything, whatever is pruned. Keeping and forgetting answer the pairs either handle is in now.
 */
export async function searchApart(
  core: Core,
  request: SearchApartRequest,
  options: SearchOptions = {},
): Promise<SearchApartResult> {
  refuseSearchToAgents(envOf(options), 'keep people apart in Search on this machine');
  const body = closedShape(request, ['a', 'b', 'why', 'forget', 'list', 'person'], 'a search apart request');
  if (body.list === true) {
    if (body.a !== undefined || body.b !== undefined || body.why !== undefined || body.forget !== undefined) {
      throw new CommsError('USAGE', 'a list of the pairs kept apart takes no handles: --list [--person <id>]');
    }
    const person = body.person === undefined ? undefined : personIdOf(body.person);
    const opened = await openForReading(core, options);
    if (opened === null) {
      if (person !== undefined) throw new CommsError('NOT_FOUND', `no person ${person} is kept`);
      return { pairs: [] };
    }
    try {
      const { store } = opened;
      if (person === undefined) return { pairs: store.apartPairs().map(shownPair) };
      if (store.person(person) === undefined) throw new CommsError('NOT_FOUND', `no person ${person} is kept`);
      return { pairs: store.apartPairs(store.handlesOf(person).map((entry) => entry.handle)).map(shownPair) };
    } finally {
      opened.store.close();
    }
  }
  if (body.list !== undefined) throw new CommsError('USAGE', 'list is true, or left out');
  if (body.person !== undefined) throw new CommsError('USAGE', '--person goes with --list');
  const a = handleArgument(body.a);
  const b = handleArgument(body.b);
  if (a === b) throw new CommsError('USAGE', 'a handle is never kept apart from itself');
  const forget = body.forget === true;
  if (body.forget !== undefined && !forget) throw new CommsError('USAGE', 'forget is true, or left out');
  if (forget && body.why !== undefined) throw new CommsError('USAGE', 'a pair forgotten takes no reason');
  const why = body.why === undefined ? 'not-them' : body.why;
  if (why !== 'not-them' && why !== 'separated') {
    throw new CommsError('USAGE', `--why is not-them or separated, not "${String(why).slice(0, 40)}"`);
  }
  return withWritableIndex(core, options, (store) => {
    if (forget) {
      if (!store.forgetApart(a, b)) throw new CommsError('NOT_FOUND', 'those two handles are not kept apart');
    } else {
      store.keepApart(a, b, why, nowOf(options));
    }
    return { pairs: store.apartPairs([a, b]).map(shownPair) };
  });
}

// ── The settings ───────────────────────────────────────────────────────────────────────────────────────────────

export type SearchSettingsRequest =
  | { readonly enabled: 'on' | 'off' }
  /**
   * One account, or several kept together (0.37.0): `search accounts add <account>…`. Several are one change, bound by
   * one approval to the set of them, whatever order they were named in.
   */
  | { readonly account: string | readonly string[]; readonly include: boolean }
  | { readonly model: { readonly address: string; readonly name?: string | undefined } | null };

export interface SearchSettingsResult {
  /** False when the settings already said this, and nothing was written. */
  readonly changed: boolean;
  readonly on: boolean;
  readonly accounts: readonly SearchAccountView[];
  readonly model: SearchModelSetting | null;
  /** Rows deleted at once: an account no longer kept loses its rows now. */
  readonly deleted: number;
  /** What the person runs next, when there is something: `ollama pull <model>` for a model this machine may not have. */
  readonly next: string | null;
}

/** Whether a request only tightens: off, an account taken out, no model. These apply at once, from anywhere. */
export function searchRequestTightens(request: SearchSettingsRequest): boolean {
  if ('enabled' in request) return request.enabled === 'off';
  if ('account' in request) return !request.include;
  return request.model === null;
}

/** The account an alias names, Gmail or Slack, or a refusal saying what can be kept. */
function searchableAccount(config: Config, alias: string): { id: string; alias: string } {
  const inbox = lookupName(config, 'inbox', alias);
  if (inbox !== undefined) {
    if (inbox.provider !== 'gmail') {
      throw new CommsError('USAGE', `${alias} is not a Gmail mailbox: Search keeps Gmail and Slack only`);
    }
    return { id: inbox.id, alias };
  }
  const account = lookupName(config, 'account', alias);
  if (account !== undefined) {
    if (account.platform !== 'slack') {
      throw new CommsError('USAGE', `${alias} is not a Slack workspace: Search keeps Gmail and Slack only`, {
        hint: 'Never WhatsApp: its visibility rule leaves no trace of a chat it hides.',
      });
    }
    return { id: account.id, alias };
  }
  throw new CommsError('NOT_FOUND', `no Gmail mailbox or Slack workspace is called "${alias.slice(0, 60)}"`, {
    hint: 'The search status command lists the accounts Search keeps; Search keeps Gmail mailboxes and Slack workspaces.',
  });
}

/**
 * The accounts a request names, each found as `searchableAccount` finds it — and refused, as it refuses, at the first
 * that is not a connected Gmail mailbox or Slack workspace — and each once. Several go in the order of their ids, so the
 * change, and the approval bound to it, is the same whatever order they were named in; one is as it always was.
 */
function requestedAccounts(config: Config, account: string | readonly string[]): { id: string; alias: string }[] {
  const aliases: readonly unknown[] = typeof account === 'string' ? [account] : Array.isArray(account) ? account : [];
  if (aliases.length === 0) {
    throw new CommsError('USAGE', 'name an account to keep: a Gmail mailbox or a Slack workspace', {
      hint: 'The search status command lists the accounts Search keeps; Search keeps Gmail mailboxes and Slack workspaces.',
    });
  }
  const found = new Map<string, { id: string; alias: string }>();
  for (const alias of aliases) {
    if (typeof alias !== 'string') throw new CommsError('USAGE', 'an account is named by its name, as text');
    const each = searchableAccount(config, alias);
    if (!found.has(each.id)) found.set(each.id, each);
  }
  return [...found.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const SEARCH_SUMMARIES = {
  on: 'Keep the words of new messages agents read, and the replies sent, on this machine for as long as Activity keeps its days — the text encrypted, the words as keyed hashes — so you can search them',
  off: 'Stop keeping the words of new messages on this machine for Search',
} as const;

/**
 * One change to what Search keeps, through the one flow every change goes through (S1, §8): `on`, an account added
 * — or several at once, under one approval for the set (0.37.0) — and a model set are loosenings, shown first and
 * approved — at a terminal, or in the attested app with `--app-approval`; `off`, an account removed and no model are
 * tightenings and apply at once. Removing an account deletes its rows at once; no model drops every vector.
 */
export function searchSettingsChange(
  core: Core,
  request: SearchSettingsRequest,
  surface: ChangeSurface,
  options: SearchOptions = {},
): GatedChange<SearchSettingsResult> {
  const shape = request as { enabled?: unknown; account?: unknown; include?: unknown; model?: unknown };
  const given = ['enabled', 'account', 'model'].filter((key) => (shape as Record<string, unknown>)[key] !== undefined);
  if (given.length !== 1) {
    throw new CommsError('USAGE', 'one change to Search at a time: on or off, an account, or the model');
  }
  if (!searchRequestTightens(request)) refuseSearchToAgents(envOf(options), 'let Search on this machine keep more');
  if ('enabled' in request && request.enabled !== 'on' && request.enabled !== 'off') {
    throw new CommsError('USAGE', `Search is on or off, not "${String(request.enabled).slice(0, 40)}"`);
  }
  let model: SearchModelSetting | null | undefined;
  if ('model' in request && request.model !== null) {
    const endpoint = searchEndpoint(request.model.address);
    const name = request.model.name ?? DEFAULT_SEARCH_MODEL;
    const known = searchModelName(name);
    if (known === undefined) {
      throw new CommsError('USAGE', `"${String(name).slice(0, 60)}" is not on the reviewed list of models`, {
        hint: `Search uses one of: ${SEARCH_MODELS.map((profile) => profile.name).join(', ')} — run on this machine by Ollama. A model whose name ends in cloud never is.`,
      });
    }
    model = { address: endpoint.address, name: known };
  } else if ('model' in request) {
    model = null;
  }
  const edit = (config: Config): Config => {
    const stored = { ...(storedSearch(config) ?? {}) } as Record<string, unknown>;
    if ('enabled' in request) stored.enabled = request.enabled;
    else if ('account' in request) {
      const ids = requestedAccounts(config, request.account).map((each) => each.id);
      const accounts = readSearchSettings(config).accounts.filter((each) => !ids.includes(each));
      stored.accounts = request.include ? [...accounts, ...ids] : accounts;
    } else stored.model = model;
    return { ...config, search: stored };
  };
  const summary = (config: Config): string => {
    if ('enabled' in request) return SEARCH_SUMMARIES[request.enabled];
    if ('account' in request) {
      const named = requestedAccounts(config, request.account).map((each) => each.alias);
      const alias = named.join(', ');
      if (!request.include && named.length > 1) {
        return `Stop keeping the messages of ${alias} for Search, and delete what is kept of them now`;
      }
      return request.include
        ? `Keep the words of new messages agents read in ${alias} on this machine, to search them`
        : `Stop keeping ${alias}'s messages for Search, and delete what is kept of them now`;
    }
    return model === null || model === undefined
      ? 'Search by words only: no model, and no vector kept'
      : `Make kept messages searchable by meaning with ${model.name}, run by the model server at ${model.address} on this machine — the vectors it makes are kept unencrypted`;
  };
  const same = (before: Config, after: Config): boolean =>
    JSON.stringify(storedSearch(before) ?? {}) === JSON.stringify(storedSearch(after) ?? {}) &&
    JSON.stringify(readSearchSettings(before)) === JSON.stringify(readSearchSettings(after));
  return {
    plan: (config) => {
      const after = edit(config);
      return { before: config, after: same(config, after) ? config : after, summary: summary(config) };
    },
    apply: async (consent, planned) => {
      const report = async (config: Config, changed: boolean, deleted: number): Promise<SearchSettingsResult> => {
        const settings = readSearchSettings(config);
        return {
          changed,
          on: settings.enabled === 'on',
          accounts: accountViews(config, settings),
          model: settings.model,
          deleted,
          next: settings.model === null ? null : `ollama pull ${settings.model.name}`,
        };
      };
      if (planned.after === planned.before) return report(planned.before, false, 0);
      const written = await core.config.update(edit, consent ? { consent } : {});
      await core.audit.append({
        inboxId: '',
        operation:
          'enabled' in request
            ? `search.${request.enabled}`
            : 'account' in request
              ? request.include
                ? 'search.accounts.add'
                : 'search.accounts.remove'
              : model === null
                ? 'search.model.none'
                : 'search.model.set',
        outcome: 'ok',
        surface,
        ...('account' in request
          ? {
              reason: requestedAccounts(written, request.account)
                .map((each) => each.alias)
                .join(', '),
            }
          : {}),
      });
      let deleted = 0;
      const paths = searchPaths(core.paths.stateDir);
      if ('enabled' in request && request.enabled === 'on') {
        // The folder made private and left out of backups, and the key made, before anything is kept.
        await ensureSearchFolder(paths, searchSystem(options.deps ?? {}));
        await noteKeyId(paths, (await ensureSearchKey(await secretsOf(core, options), paths.keyLock)).keyId);
      }
      if (searchRequestTightens(request) && !('enabled' in request)) {
        // An account taken out loses its rows now, and no model drops every vector now: upkeep, which needs no key.
        deleted = await pruneSearchIndex(core, options.deps ?? {}).catch(() => 0);
      }
      return report(written, true, deleted);
    },
  };
}

// ── Delete everything ──────────────────────────────────────────────────────────────────────────────────────────

export interface SearchDeleteResult {
  /** The folder that was deleted. */
  readonly folder: string;
  /** How many files were in it. */
  readonly files: number;
  /** Whether the key was deleted from the secret store: any copy of the folder left anywhere now opens for nobody. */
  readonly keyDeleted: boolean;
  /**
   * How many backups taken before updates were deleted with it, whole: each held a copy of the folder and, with the file
   * secret store, of the key (design 2026-11-20-backups-before-updates §2).
   */
  readonly backupsDeleted: number;
}

async function filesIn(dir: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of names) {
    const path = join(dir, name);
    try {
      if ((await stat(path)).isDirectory()) found.push(...(await filesIn(path)));
      else found.push(path);
    } catch {
      // Gone since it was listed.
    }
  }
  return found;
}

/**
 * Delete everything (§7): the person's alone, once `--all --confirm` (or the app's confirm) says so. Stops a run in
 * progress; deletes the inbox, the database, its WAL and SHM — the whole folder; deletes the `search-index` key;
 * writes a content-free audit line. Search stays on or off as it was: what it keeps from now on starts empty, under a
 * new key.
 *
 * It tightens, but it cannot be undone, so it is refused inside an MCP server's process and under an agent's marker,
 * as the person's searches are (the review of 2026-10-27): an agent's shell could otherwise erase what the person
 * kept, and its key, at once. `off` stops keeping and deletes nothing, and stays anyone's.
 */
export async function searchDeleteEverything(
  core: Core,
  request: { readonly all?: boolean | undefined; readonly confirm?: boolean | undefined },
  surface: ChangeSurface,
  options: SearchOptions = {},
): Promise<SearchDeleteResult> {
  refuseSearchToAgents(envOf(options), 'delete everything Search on this machine keeps');
  if (request.all !== true || request.confirm !== true) {
    throw new CommsError('USAGE', 'deleting everything Search keeps needs both --all and --confirm', {
      hint: 'It deletes every message, person, vector and capture Search keeps, and its key. Nothing in Slack or Gmail is touched.',
    });
  }
  const paths = searchPaths(core.paths.stateDir);
  const files = (await filesIn(paths.dir)).length;
  try {
    await writeFile(paths.stop, '', { mode: 0o600 });
  } catch {
    // No folder: nothing to stop.
  }
  const removeAll = async () => {
    let names: string[] = [];
    try {
      names = await readdir(paths.dir);
    } catch {
      names = [];
    }
    for (const name of names) {
      if (join(paths.dir, name) === paths.indexLock) continue;
      await rm(join(paths.dir, name), { recursive: true, force: true });
    }
  };
  const removeEverything = async () => {
    try {
      await withFileLock(paths.indexLock, removeAll, { timeoutMs: 15_000, staleMs: 30_000 });
    } catch (error) {
      if (!(error instanceof CommsError && error.code === 'LOCK_TIMEOUT')) throw error;
      // A run that does not stop in time is not waited for: what it would write goes with the folder and the key.
      await removeAll();
    }
    await rm(paths.dir, { recursive: true, force: true });
  };
  // A fill's run, asked to stop by the word above, ends the read in hand and lets go: then the folder goes, and nothing
  // that read had is kept after it (the security review of 2026-11-11, M1). One that does not let go in time is not
  // waited for: it notices the folder gone, and writes nothing.
  // Every backup goes too, whole, under the backups' own lock, held from before the folder goes until after the key
  // has: no backup can be taken between them, so none is left holding what this deletes (design
  // 2026-11-20-backups-before-updates §2).
  const { value: keyDeleted, deleted: backupsDeleted } = await withBackupsDeleted(core.paths.dataDir, async () => {
    let removed = false;
    try {
      await withFileLock(
        fillRunLock(core.paths.stateDir),
        async () => {
          await removeEverything();
          removed = true;
        },
        { timeoutMs: 15_000, staleMs: 60_000 },
      );
    } catch (error) {
      if (removed || !(error instanceof CommsError && error.code === 'LOCK_TIMEOUT')) throw error;
      await removeEverything();
    }
    return deleteSearchKey(await secretsOf(core, options));
  });
  await core.audit.append({ inboxId: '', operation: 'search.delete', outcome: 'ok', surface });
  return { folder: paths.dir, files, keyDeleted, backupsDeleted };
}

// ── Fill from the past 30 days ─────────────────────────────────────────────────────────────────────────────────

/** How many reads one run of `search fill --confirm` makes: ten when left out, fifty at most. */
export const DEFAULT_FILL_LIMIT = 10;
export const MAX_FILL_LIMIT = 50;

/**
 * Why an account's messages wait for the next run: a sign-in, the channel asked to wait, out of reach, not installed,
 * read but its capture could not keep it, or a read that failed — a crash, a refusal, words or a setup it could not run
 * with.
 */
export type SearchFillWait = FillWait;

export interface SearchFillRequest {
  /** How far back: a span such as `30d`, an ISO time or milliseconds; the past 30 days when left out, and never more. */
  readonly since?: string | number | undefined;
  /** Read now. Without it, only what would be read is said, and nothing is read. */
  readonly confirm?: boolean | undefined;
  /** How many reads this run makes, 1 to 50: a run stops after them, and the next goes on where it stopped. */
  readonly limit?: number | undefined;
}

/** An account Search keeps, and how many of its messages are still to read again. */
export interface SearchFillAccount {
  readonly id: string;
  readonly alias: string;
  readonly channel: SearchChannel;
  readonly messages: number;
}

/** What one run did, by message. */
export interface SearchFillRun {
  /** Read again, and handed to Search's capture as an agent's read is. */
  readonly read: number;
  /** No longer there to read. */
  readonly gone: number;
  /** Given up: a read that crashed on it in `FILL_GIVE_UP_AFTER` runs. */
  readonly failed: number;
  /** The accounts whose reads stopped for this run, and why; their messages wait for the next. */
  readonly waiting: readonly { readonly alias: string; readonly reason: SearchFillWait }[];
}

export interface SearchFillResult {
  /** `off`: Search is off. `nothing`: agents read nothing to fill. `ready`: messages wait. `filled`: done, once. */
  readonly state: 'off' | 'nothing' | 'ready' | 'filled';
  /** From when, in milliseconds, and as days. */
  readonly since: number;
  readonly days: number;
  /** When the fill finished, or null. */
  readonly filledAt: string | null;
  /** Each account with messages still to read again. */
  readonly accounts: readonly SearchFillAccount[];
  /** Messages still to read again, in all. */
  readonly messages: number;
  /** More were named than a fill reads (`FILL_MAX_MESSAGES`): only the newest are read. */
  readonly capped: boolean;
  /** What this run did; null when nothing was asked to run. */
  readonly run: SearchFillRun | null;
  /** What it could not read or had to stop for, in a sentence each: an unreadable fill.json, Delete everything. */
  readonly problems: readonly string[];
}

export interface SearchFillOptions extends SearchOptions {
  /**
   * Refuses unless a person is at an interactive terminal or the Agent Comms app started this (`assertPersonOrigin`):
   * the CLI passes it. A run without it is refused, so no caller can read without the person.
   */
  readonly attest?: ((what: string) => Promise<void>) | undefined;
  /** Each read; the channel's own CLI through its launcher unless a test brings stand-ins. */
  readonly read?: FillReader | undefined;
}

const DAY_MS = 86_400_000;
const FILL_WHAT = 'fill Search on this machine from what agents read in the past 30 days';

/** From when a fill reads: the past 30 days, or a later time the person gave. */
function fillSince(value: string | number | undefined, now: number): number {
  const earliest = now - FILL_MAX_DAYS * DAY_MS;
  const since = searchTime(value, now, '--since') ?? earliest;
  if (since < earliest - 60_000 || since >= now) {
    throw new CommsError('USAGE', `a fill reads what agents read in the past ${FILL_MAX_DAYS} days at most`, {
      hint: 'Leave --since out for the past 30 days, or give a shorter span such as 7d.',
    });
  }
  return Math.max(since, earliest);
}

function fillAccounts(
  reads: readonly { readonly accountId: string; readonly ids: readonly string[] }[],
  kept: ReadonlyMap<string, { alias: string; channel: SearchChannel }>,
): SearchFillAccount[] {
  const counts = new Map<string, number>();
  for (const read of reads) counts.set(read.accountId, (counts.get(read.accountId) ?? 0) + read.ids.length);
  return [...counts].flatMap(([id, messages]) => {
    const account = kept.get(id);
    return account === undefined ? [] : [{ id, alias: account.alias, channel: account.channel, messages }];
  });
}

/**
 * Fill from the past 30 days (0.37.0, design 2026-11-11-sub-navigation T2; `search/fill.ts`): once, the messages agents
 * already read whole in the past 30 days, from the accounts Search keeps, read again through each account's own read and
 * kept as an agent's read is.
 *
 * Without `confirm` it says what it would read — per account, by count — and reads nothing: what the app's confirm and
 * the command show first. With `confirm` it makes up to `limit` reads, newest first, and says what is left; the next
 * run goes on where this one stopped, and the one that leaves nothing marks the fill done, after which it reads nothing
 * again. The person's alone: refused inside an MCP server's process and under an agent's marker, and a run only where
 * `attest` finds a person at a terminal or the Agent Comms app.
 */
export async function searchFill(
  core: Core,
  request: SearchFillRequest = {},
  surface: ChangeSurface = 'cli',
  options: SearchFillOptions = {},
): Promise<SearchFillResult> {
  refuseSearchToAgents(envOf(options), FILL_WHAT);
  const now = nowOf(options);
  const since = fillSince(request.since, now);
  const limit = request.limit ?? DEFAULT_FILL_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_FILL_LIMIT) {
    throw new CommsError('USAGE', `--limit is a whole number of reads from 1 to ${MAX_FILL_LIMIT}`);
  }
  const confirm = request.confirm === true;
  if (confirm) {
    if (options.attest === undefined) {
      throw new CommsError(
        'APPROVAL_REQUIRED',
        `only a person can ${FILL_WHAT}: in the Agent Comms app, or at a terminal`,
      );
    }
    await options.attest(FILL_WHAT);
  }
  const config = await core.config.load();
  const settings = readSearchSettings(config);
  const paths = searchPaths(core.paths.stateDir);
  const days = Math.max(1, Math.round((now - since) / DAY_MS));
  if (settings.enabled !== 'on') {
    if (confirm) {
      throw new CommsError('USAGE', 'Search on this machine is off, so there is nothing to fill', {
        hint: 'Switch it on, and choose the accounts it keeps, in Settings → Search on this Mac.',
      });
    }
    const state = await readFillState(paths);
    return {
      state: 'off',
      since,
      days,
      filledAt: state.filledAt,
      accounts: [],
      messages: 0,
      capped: false,
      problems: problemsOf(state),
      run: null,
    };
  }
  const context: FillContext = { core, paths, config, settings, since, days, now, surface, limit, options };
  if (!confirm) return fillPreview(context);
  // One run at a time (the security review of 2026-11-11, L3): the app and a terminal never read at once, and Delete
  // everything waits for a run it asked to stop (M1).
  await ensurePrivateDir(core.paths.stateDir);
  const held = await tryFileLock(fillRunLock(core.paths.stateDir), () => fillRun(context), {
    staleMs: 60_000,
    renewMs: 15_000,
  });
  if (!held.acquired) {
    throw new CommsError(
      'TRANSIENT',
      'a fill of Search is already running on this machine — in the app or at a terminal — so this one read nothing',
      { hint: 'Let it finish, then go on: each fill starts where the last one stopped.' },
    );
  }
  return held.value;
}

interface FillContext {
  readonly core: Core;
  readonly paths: SearchPaths;
  readonly config: Config;
  readonly settings: SearchSettings;
  readonly since: number;
  readonly days: number;
  readonly now: number;
  readonly surface: ChangeSurface;
  readonly limit: number;
  readonly options: SearchFillOptions;
}

const FILL_UNREADABLE =
  'fill.json beside what Search keeps could not be read, so the fill counts nothing done: what it already read is read again';
const FILL_HALTED =
  'Delete everything began, or the folder Search keeps was taken away: the fill stopped, and nothing more was read or noted';

function problemsOf(state: FillState): string[] {
  return state.unreadable === true ? [FILL_UNREADABLE] : [];
}

/** Whether a fill reads the whole 30 days: only such a fill, once done, marks the fill finished (L7). */
function wholeWindow(context: FillContext): boolean {
  return context.since <= context.now - FILL_MAX_DAYS * DAY_MS;
}

/** What a fill would read, as reads, from where it stands. */
async function fillPlan(context: FillContext, state: FillState) {
  const kept = keptAccounts(context.config, context.settings);
  const done = new Set(state.done);
  const whole = await keptWhole(context.paths);
  const lines = await context.core.activity.linesSince({ since: new Date(context.since).toISOString() });
  const plan = fillReads(lines, kept, (key) => done.has(key) || whole.has(key), FILL_MAX_MESSAGES - done.size);
  return { kept, plan };
}

function countOf(reads: readonly { readonly ids: readonly string[] }[]): number {
  return reads.reduce((sum, read) => sum + read.ids.length, 0);
}

async function fillPreview(context: FillContext): Promise<SearchFillResult> {
  const state = await readFillState(context.paths);
  const base = {
    since: context.since,
    days: context.days,
    filledAt: state.filledAt,
    problems: problemsOf(state),
    run: null,
  };
  // Once: a fill that finished reads nothing again.
  if (state.filledAt !== null) return { ...base, state: 'filled', accounts: [], messages: 0, capped: false };
  const { kept, plan } = await fillPlan(context, state);
  return {
    ...base,
    state: plan.reads.length === 0 ? 'nothing' : 'ready',
    accounts: fillAccounts(plan.reads, kept),
    messages: countOf(plan.reads),
    capped: plan.capped,
  };
}

/** One run, under the run lock: up to `limit` reads, newest first, each noted as it ends. */
async function fillRun(context: FillContext): Promise<SearchFillResult> {
  const { core, paths, now, surface, limit, options } = context;
  const state = await readFillState(paths);
  const problems = problemsOf(state);
  const base = { since: context.since, days: context.days, capped: false };
  const none: SearchFillRun = { read: 0, gone: 0, failed: 0, waiting: [] };
  if (state.filledAt !== null) {
    return { ...base, state: 'filled', filledAt: state.filledAt, accounts: [], messages: 0, problems, run: null };
  }
  const { kept, plan } = await fillPlan(context, state);
  const at = new Date(now).toISOString();
  const finish = async (began: FolderIdentity, held: FillState): Promise<string | null> => {
    if (!(await writeFillState(paths, began, { ...held, filledAt: at }))) return null;
    await core.audit.append({ inboxId: '', operation: 'search.fill', outcome: 'ok', surface });
    return at;
  };
  if (plan.reads.length === 0) {
    // What a fill of the whole 30 days began, and nothing left: done. One never begun, or of fewer days, stays to offer.
    const began = await folderIdentity(paths);
    if (state.startedAt !== null && wholeWindow(context) && began !== null) {
      const filledAt = await finish(began, state);
      if (filledAt !== null) {
        return { ...base, state: 'filled', filledAt, accounts: [], messages: 0, problems, run: none };
      }
    }
    return { ...base, state: 'nothing', filledAt: null, accounts: [], messages: 0, problems, run: none };
  }
  await ensureSearchFolder(paths, searchSystem(options.deps ?? {}));
  const began = await folderIdentity(paths);
  let held: FillState = { startedAt: state.startedAt ?? at, filledAt: null, done: state.done, tries: state.tries };
  const halted = (): SearchFillResult => ({
    ...base,
    state: 'ready',
    filledAt: null,
    accounts: fillAccounts(plan.reads, kept),
    messages: countOf(plan.reads),
    capped: plan.capped,
    problems: [...problems, FILL_HALTED],
    run: none,
  });
  if (began === null || !(await writeFillState(paths, began, held))) return halted();
  const reader = options.read ?? launcherReader(core, envOf(options));
  const waiting = new Map<string, { alias: string; reason: SearchFillWait }>();
  const ran = { read: 0, gone: 0, failed: 0 };
  const left: typeof plan.reads = [];
  let made = 0;
  let stopped = false;
  for (const read of plan.reads) {
    if (stopped || made >= limit || waiting.has(read.accountId)) {
      left.push(read);
      continue;
    }
    if (await fillHalted(paths, began)) {
      stopped = true;
      left.push(read);
      continue;
    }
    made += 1;
    // Delete everything's word, or the folder gone, ends the read in hand: asked to stop, then killed.
    const stop = new AbortController();
    const watch = setInterval(() => {
      void fillHalted(paths, began).then((halt) => {
        if (halt) stop.abort();
      });
    }, 250);
    let outcome: FillOutcome;
    try {
      outcome = await reader(read, stop.signal);
    } catch {
      outcome = 'unavailable';
    } finally {
      clearInterval(watch);
    }
    // Nothing is noted once the run must stop: what it would note goes with the folder.
    if (stop.signal.aborted || (await fillHalted(paths, began))) {
      stopped = true;
      left.push(read);
      continue;
    }
    const keys = read.ids.map((id) => fillKey(read.accountId, id));
    if (outcome === 'read' || outcome === 'gone') {
      ran[outcome] += read.ids.length;
      held = { ...held, done: [...held.done, ...keys] };
    } else {
      // The account waits for the next run. A crash may be the message: counted, and given up after a few runs.
      waiting.set(read.accountId, { alias: read.alias, reason: waitOf(outcome) });
      if (outcome === 'error') {
        const tries: Record<string, number> = { ...held.tries };
        for (const key of keys) tries[key] = (tries[key] ?? 0) + 1;
        if (keys.some((key) => (tries[key] ?? 0) >= FILL_GIVE_UP_AFTER)) {
          for (const key of keys) delete tries[key];
          held = { ...held, done: [...held.done, ...keys], tries };
          ran.failed += read.ids.length;
        } else {
          held = { ...held, tries };
          left.push(read);
        }
      } else {
        left.push(read);
      }
    }
    if (!(await writeFillState(paths, began, held))) stopped = true;
  }
  const run: SearchFillRun = { ...ran, waiting: [...waiting.values()] };
  if (made > 0) await core.audit.append({ inboxId: '', operation: 'search.fill', outcome: 'ok', surface });
  if (stopped) {
    return {
      ...base,
      state: 'ready',
      filledAt: null,
      accounts: fillAccounts(left, kept),
      messages: countOf(left),
      capped: plan.capped,
      problems: [...problems, FILL_HALTED],
      run,
    };
  }
  if (left.length === 0) {
    if (wholeWindow(context)) {
      const filledAt = await finish(began, held);
      if (filledAt !== null) {
        return { ...base, state: 'filled', filledAt, accounts: [], messages: 0, capped: plan.capped, problems, run };
      }
    }
    // A fill of fewer days: nothing left in them, and the 30-day fill not done.
    return { ...base, state: 'nothing', filledAt: null, accounts: [], messages: 0, capped: plan.capped, problems, run };
  }
  return {
    ...base,
    state: 'ready',
    filledAt: null,
    accounts: fillAccounts(left, kept),
    messages: countOf(left),
    capped: plan.capped,
    problems,
    run,
  };
}

// ── The doctor's check ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * `doctor`'s `search` check (§7), content-free: on or off, what is kept by count and size, the oldest day, the model's
 * state, FileVault and the backup exclusion — and that the folder is to be treated like mail.
 */
export async function searchDoctorCheck(core: Core, options: SearchOptions = {}): Promise<DoctorCheck> {
  const name = 'search';
  // Never switched on here: nothing to look at, and nothing — the secret store, tmutil, fdesetup — is asked.
  try {
    if (!(await searchEverUsed(core))) return { name, ok: true, detail: 'off: nothing is kept' };
  } catch {
    return { name, ok: true, warn: true, detail: 'unknown — the configuration could not be read' };
  }
  let status: SearchStatus;
  try {
    status = await searchStatus(core, options);
  } catch {
    return { name, ok: true, warn: true, detail: 'unknown — Search on this machine could not be read' };
  }
  const shared = await folderIsShared(searchPaths(core.paths.stateDir));
  if (shared === true) {
    return {
      name,
      ok: false,
      detail: `${status.folder} can be read by others, and it holds message words`,
      fix: remedy(`make ${status.folder} readable and writable by its owner alone (mode 700)`),
    };
  }
  const kept = `${status.kept.messages} ${status.kept.messages === 1 ? 'message' : 'messages'}`;
  if (!status.on && status.kept.messages === 0 && status.kept.waiting === 0) {
    return { name, ok: true, detail: 'off: nothing is kept' };
  }
  const parts = [
    status.on ? `on for ${status.accounts.map((account) => account.alias).join(', ') || 'no account yet'}` : 'off',
    `${kept} kept for ${status.retentionDays} days${status.kept.oldestDay === null ? '' : `, from ${status.kept.oldestDay}`}`,
    `${Math.round(status.kept.bytes / 1024)} KiB`,
    status.model === null
      ? 'words only, no model'
      : `model ${status.model.name}: ${status.model.state}${status.model.localOnly ? '' : '; Ollama’s local-only mode (OLLAMA_NO_CLOUD=1) is not set'}`,
    status.backups === 'not-checked' ? 'backups not checked here' : `backups: ${status.backups}`,
    status.diskEncryption === 'not-checked'
      ? 'disk encryption not checked here'
      : `FileVault: ${status.diskEncryption}`,
    ...(status.keyStore === 'file' ? ['the key is in a file beside the data'] : []),
    'treat this folder like your mail',
  ];
  const warn =
    status.words === 'needs-newer-node' ||
    status.backups === 'not-excluded' ||
    status.diskEncryption === 'off' ||
    status.keyStore === 'file' ||
    status.problems.length > 0 ||
    (status.model !== null && status.model.state !== 'running');
  return { name, ok: true, ...(warn ? { warn: true as const } : {}), detail: parts.join('; ') };
}
