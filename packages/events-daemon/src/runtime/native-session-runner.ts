import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { lstat, mkdir, readdir, readlink, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { CLAUDE_CLI_CANDIDATES } from '../domain/claude-cli.ts';
import {
  NATIVE_SESSION_ID,
  NATIVE_SESSION_TOKEN,
  NATIVE_TURN_MARKER,
  NATIVE_TURN_MARKER_ENV,
  type NativeDenial,
  type NativeSessionMode,
  type NativeSessionServer,
  type NativeTurnOutcome,
  type NativeTurnReason,
  nativeDenials,
  nativeInitAllowed,
  nativeMcpConfig,
  nativeNotSignedIn,
  nativeReport,
  nativeSessionSettings,
  nativeSessionVersionChecked,
  nativeTurnFlags,
} from '../domain/native-session.ts';
import { programVersionSaid, subscriptionEnv } from '../domain/subscription-judge.ts';
import { isInside } from './agent-sessions.ts';
import { endMarked, type WatchdogEnd } from './run-groups.ts';
import {
  type AdminGroup,
  type Directory,
  findSubscriptionProgram,
  type ProgramPlaces,
  subscriptionProgramPresent,
  temporaryFolders,
} from './subscription-judge.ts';

/*
 * One turn of a native session (design 2026-11-21 §2, §7.4): the person's own `claude`, found and checked as judging
 * finds it (`findSubscriptionProgram`), asked its version (`--version`, which signs in to nothing) and run only on one
 * `NATIVE_SESSION_CHECKED` lists; then started at that exact path, under its watchdog (`native-turn-watchdog.ts`), in
 * the session's worktree, its real path checked again just before.
 *
 * - **Its files** are in a runtime folder of the session's own (`0700`), under a root outside Agent Comms' state and
 *   outside every folder a session may work in — `agentcomms-native-<uid>` in this user's own temporary folder
 *   (`ownTemporaryFolder`: never `/tmp`), each level
 *   made and checked (owner, mode, no link) and refused, never repaired, when one fails: the `--settings` file, the `--mcp-config` file (whose server entry's
 *   `env` carries the turn's token), the empty auto-memory folder, and `TMPDIR`, emptied after each turn. Each file is
 *   `0600` and written fresh before each turn; the server's file, which holds the token, is removed after it.
 * - **Its environment** is judging's (`subscriptionEnv`): `HOME`, `USER`, `LOGNAME`, the locale, `PATH` of the system's
 *   folders and the program's own (refused when that folder is inside a folder a session may work in),
 *   `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, and `TMPDIR`; with `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` and the turn's
 *   marker. Nothing of Agent Comms', no key, no proxy, no `CLAUDE_CONFIG_DIR` change.
 * - **Its stream** is read a line at a time and capped (1 MiB a line, 64 MiB a turn). Its first event must be the start-up
 *   `nativeInitAllowed` takes, or the turn is stopped there (`SETUP_UNEXPECTED`). Of the rest, only the closed outcome,
 *   the report, the refused tool uses and the counts are kept; standard error is discarded unread.
 * - **Claude Code's memory folder** for the repository, which every worktree of it shares, is listed before the turn
 *   and after (`watchMemory`): what changed is named with the turn, and the turn goes on. It is never copied, deleted
 *   or put back (second security review, M4): the turn's own memory goes to its own folder, so the shared one's only
 *   writer during a turn is the person's own Claude Code.
 * - **Stop** (`signal`) closes the watchdog's pipe, which ends the turn's group, and then every process that carries its
 *   marker is ended by pid and start, after the grace (`STOPPED_BY_YOU`). A Stop given while the turn is prepared is
 *   looked for again just before the program starts, and once more as its listener is added, so none is lost between
 *   (review H1): before the start nothing runs, and the turn is refused, `STOPPED_BY_YOU`. The deadline is the
 *   watchdog's (`TURN_DEADLINE`).
 */

/** The longest a turn may be (§7.7), and its default. */
export const NATIVE_TURN_MAX_MS = 3_600_000;
export const NATIVE_TURN_DEFAULT_MS = 1_200_000;
/** SIGTERM, then SIGKILL after this (§6.2). */
export const NATIVE_TURN_GRACE_MS = 5_000;
/** The most one line of the stream may be, and the stream in all (§7.4). */
export const NATIVE_STREAM_MAX_LINE_BYTES = 1_048_576;
export const NATIVE_STREAM_MAX_BYTES = 67_108_864;
const VERSION_TIMEOUT_MS = 15_000;
const VERSION_MAX_BYTES = 4_096;
/** The most `auth status --json` may print: a few fields about the account. */
const SIGN_IN_MAX_BYTES = 16_384;

/**
 * What Settings asks of Claude Code (§9.4): the version it said, whether it is signed in (only for a version sessions may
 * run on; null when not asked or it could not say), and why sessions may not run on it, or null when they may.
 */
export interface NativeProgramCheck {
  readonly version: string | null;
  readonly signedIn: boolean | null;
  readonly reason: 'PROGRAM_UNAVAILABLE' | 'PROGRAM_VERSION_NOT_CHECKED' | null;
  /**
   * With `PROGRAM_UNAVAILABLE`: Claude Code is on this Mac, but not where it may be trusted — a folder down to it others
   * may change, or inside a folder a session may work in — rather than not here at all (§9.4).
   */
  readonly untrusted?: boolean | undefined;
}
/** The most of the memory folder's entries that are listed, and the most a turn names: it is a few notes, never a tree. */
const MEMORY_MAX_ENTRIES = 2_000;
const MEMORY_MAX_NAMED = 50;

/** One turn: which session, how it may work, where, what it is told, and how it is found and stopped. */
export interface NativeTurnSpec {
  /** The session's id (a UUID), new on its first turn and resumed after. */
  readonly sessionId: string;
  readonly resume: boolean;
  readonly mode: NativeSessionMode;
  /** `nativeSessionName`'s closed words. */
  readonly name: string;
  /** The session's worktree, by its real path. */
  readonly worktree: string;
  /** The prompt, on stdin: fixed words, the person's approved words and closed outputs (§4). */
  readonly prompt: string;
  /** The report words, when the deliver step asks for a report; else null. */
  readonly report: readonly string[] | null;
  /** The turn's token, written only into the server entry's `env` (§4). */
  readonly token: string;
  /** The turn's marker (§7.4). */
  readonly marker: string;
  readonly deadlineMs: number;
  /** Instruction files an `@import` reaches outside the worktree, excluded too (§7.3). */
  readonly importsOutside: readonly string[];
  /** Claude Code's memory folder for the repository (§7.3), copied before and checked after; null when none is known. */
  readonly memoryFolder: string | null;
  /** The folders a session may work in: the program's own folder is never one of them (§7.4). */
  readonly sessionRoots: readonly string[];
  /** Agent Comms' own folders, and the others kept from sessions: the runtime folder is in none of them (§7.4). */
  readonly keptOutFolders?: readonly string[] | undefined;
  /** Stop: ends the turn, `STOPPED_BY_YOU`. */
  readonly signal?: AbortSignal | undefined;
  /** Told once the program has started: the watchdog's pid, for the run view. */
  readonly onStarted?: ((watchdog: number) => void) | undefined;
}

/** Where turns run: the root of the sessions' runtime folders, and how the session-mode server is started. */
export interface NativeTurnPlace {
  readonly runtimeRoot: string;
  readonly server: NativeSessionServer;
}

/** What a turn kept of its stream: counts only. */
export interface NativeTurnCounts {
  readonly events: number;
  readonly bytes: number;
  readonly toolUses: number;
}

export type NativeTurnResult =
  /**
   * Nothing started: the program, its version, the worktree or the runtime folder refused it, or a Stop came first
   * (`STOPPED_BY_YOU`).
   */
  | { readonly kind: 'refused'; readonly reason: NativeTurnReason | 'FOLDER_MISSING' }
  | {
      readonly kind: 'ended';
      readonly outcome: NativeTurnOutcome;
      /** Why it ended other than by completing: closed words (§7.10); null for a completed turn. */
      readonly reason: NativeTurnReason | null;
      /** The reported word and summary, when the turn reported one that was asked for. */
      readonly report: { readonly outcome: string; readonly summary: string } | null;
      /** What it wanted and was refused (§6.1). */
      readonly denials: readonly NativeDenial[];
      readonly counts: NativeTurnCounts;
      /**
       * The entries of Claude Code's shared memory folder that were made, changed or removed while the turn ran, by
       * their paths in it (§7.3; M4): content-free, most likely the person's own. Left out when none changed.
       */
      readonly memoryChanged?: readonly string[] | undefined;
    };

export interface NativeSessionRunnerOptions {
  /** This process's environment: where `PATH` and `HOME` are read from. Nothing else of it reaches the program. */
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly uid?: number | undefined;
  readonly temporary?: readonly string[] | undefined;
  readonly candidates?: readonly string[] | undefined;
  readonly user?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly directory?: Directory | undefined;
  readonly adminGroup?: AdminGroup | undefined;
  readonly versionTimeoutMs?: number | undefined;
  readonly graceMs?: number | undefined;
  /** The watchdog's file: the built one beside this module, unless a test says otherwise. */
  readonly watchdog?: string | undefined;
  /** The sweep after each turn (`endMarked`), unless a test records it instead: off a throwaway VM, nothing is sent. */
  readonly endMarked?: ((marker: string, graceMs: number) => Promise<number>) | undefined;
}

const RUNTIME_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** The watchdog's file: `native-turn-watchdog.mjs` in a build, the `.ts` beside this one in a checkout. */
export function watchdogFile(): string {
  const built = import.meta.dirname.endsWith('/dist') || import.meta.dirname.endsWith('\\dist');
  return join(import.meta.dirname, built ? 'native-turn-watchdog.mjs' : 'native-turn-watchdog.ts');
}

/**
 * This user's own temporary folder (§7.4; review M4, low): `TMPDIR` when it names a real folder of this user's that no
 * one else may write in, as macOS gives each user under `/var/folders`; else this user's caches, `~/Library/Caches` on
 * macOS, and elsewhere the runtime folder the login gives them (`XDG_RUNTIME_DIR`, the same test) or `~/.cache`. Never
 * `/tmp` or another folder others may write in, where another user could make the runtime root first. By real path.
 */
export function ownTemporaryFolder(
  uid: number,
  options: {
    readonly env?: NodeJS.ProcessEnv | undefined;
    readonly home?: string | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {},
): string {
  const env = options.env ?? process.env;
  const own = (folder: string | undefined): string | null => {
    if (folder === undefined || folder === '' || !isAbsolute(folder)) return null;
    try {
      const real = realpathSync(folder);
      const found = lstatSync(real);
      return found.isDirectory() && found.uid === uid && (found.mode & 0o022) === 0 ? real : null;
    } catch {
      return null;
    }
  };
  const temporary = own(env.TMPDIR);
  if (temporary !== null) return temporary;
  const home = options.home ?? homedir();
  if ((options.platform ?? process.platform) === 'darwin') return join(home, 'Library', 'Caches');
  return own(env.XDG_RUNTIME_DIR) ?? join(home, '.cache');
}

/** Where the sessions' runtime folders are (§7.4; review M4): one folder of this user's in their own temporary one. */
export function nativeRuntimeRoot(uid: number, temporary: string = ownTemporaryFolder(uid)): string {
  return join(temporary, `agentcomms-native-${uid}`);
}

/**
 * A folder of this user's alone, made when missing, checked at its own level: a real folder (never a link), owned by
 * `uid`, with no permission for its group or anyone else (`0700`), whose real path is itself. An existing one that is
 * not all of these is refused, never changed: null, and the turn does not run.
 */
async function ownFolder(path: string, uid: number): Promise<string | null> {
  try {
    await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    const found = await lstat(path);
    if (!found.isDirectory() || found.isSymbolicLink() || found.uid !== uid || (found.mode & 0o077) !== 0) return null;
    return (await realpath(path)) === path ? path : null;
  } catch {
    return null;
  }
}

/**
 * The runtime root, made and checked at every level it makes (§7.4; review M4): its parent by its real path, a real
 * folder owned by this user or the system, and writable by others only when sticky (as `/tmp` is), so no other user
 * can replace what is made in it; then the root itself, an own folder (`ownFolder`). Null — the turn refused — at the
 * first that fails.
 */
export async function runtimeRootFolder(path: string, uid: number): Promise<string | null> {
  try {
    const parent = await realpath(dirname(path));
    const above = await lstat(parent);
    if (!above.isDirectory() || (above.uid !== uid && above.uid !== 0)) return null;
    if ((above.mode & 0o022) !== 0 && (above.mode & 0o1000) === 0) return null;
    return await ownFolder(join(parent, basename(path)), uid);
  } catch {
    return null;
  }
}

async function emptied(folder: string): Promise<void> {
  for (const name of await readdir(folder)) await rm(join(folder, name), { recursive: true, force: true });
}

/** A file written fresh: any earlier one removed, then made `0600`, never through a link. */
async function freshFile(path: string, text: string): Promise<void> {
  await rm(path, { force: true });
  await writeFile(path, text, { mode: 0o600, flag: 'wx' });
}

/**
 * A folder's entries, by their paths in it, each with what it is: a link by its target's text (never followed), a
 * folder, or a file by its size, mode and modification time — never what it holds. At most `MEMORY_MAX_ENTRIES`; a
 * folder that is not there has none.
 */
async function memoryListing(folder: string): Promise<ReadonlyMap<string, string>> {
  const out = new Map<string, string>();
  const walk = async (at: string, shown: string): Promise<void> => {
    let names: string[];
    try {
      names = (await readdir(at)).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (out.size >= MEMORY_MAX_ENTRIES) return;
      const path = join(at, name);
      const entry = shown === '' ? name : `${shown}/${name}`;
      const found = await lstat(path).catch(() => null);
      if (found === null) continue;
      if (found.isSymbolicLink()) out.set(entry, `l\0${await readlink(path).catch(() => '')}`);
      else if (found.isDirectory()) {
        out.set(entry, 'd');
        await walk(path, entry);
      } else if (found.isFile()) out.set(entry, `f\0${found.size}\0${found.mode & 0o7777}\0${found.mtimeMs}`);
      else out.set(entry, 'o');
    }
  };
  const top = await lstat(folder).catch(() => null);
  if (top === null) return out;
  if (!top.isDirectory() || top.isSymbolicLink()) {
    out.set('', top.isSymbolicLink() ? `l\0${await readlink(folder).catch(() => '')}` : 'o');
    return out;
  }
  await walk(folder, '');
  return out;
}

/** Claude Code's shared memory folder, watched around a turn (§7.3; M4): whether it changed, and what. */
export interface MemoryWatch {
  /** Lists the folder again: true when anything was made, changed or removed since the watch began. */
  readonly changed: () => Promise<boolean>;
  /** What `changed` found, by path in the folder (`.` for the folder itself), sorted, at most 50. */
  readonly names: () => readonly string[];
}

/**
 * Watches Claude Code's memory folder for a repository through a turn (§7.3; second security review, M4). The folder
 * is shared by every worktree of the repository, and the turn's own memory is off three ways and goes to a folder of
 * its own, with its file tools held to the worktree (`--restricted`; the live checks of 2026-11-27 saw no memory
 * written by a turn). So the person's own Claude Code is the folder's only writer while a turn runs: what changed is
 * named, never copied, deleted or put back, and never read — only each entry's kind, size, mode and time are listed.
 */
export async function watchMemory(folder: string): Promise<MemoryWatch> {
  const before = await memoryListing(folder);
  let named: readonly string[] = [];
  return {
    async changed() {
      const after = await memoryListing(folder);
      const paths = new Set<string>();
      for (const [path, what] of after) if (before.get(path) !== what && what !== 'd') paths.add(path);
      for (const [path, what] of before) if (!after.has(path) && what !== 'd') paths.add(path);
      named = Object.freeze(
        [...paths]
          .map((path) => (path === '' ? '.' : path))
          .sort()
          .slice(0, MEMORY_MAX_NAMED),
      );
      return named.length > 0;
    },
    names: () => named,
  };
}

/** Closes the watchdog's pipe on its fd 3: it ends the turn's group and every process carrying its marker. */
function closeControl(child: ChildProcess): void {
  const control = child.stdio[3] as (NodeJS.WritableStream & { destroy?: () => void }) | null | undefined;
  try {
    control?.destroy?.();
  } catch {
    // Already closed.
  }
}

/** Runs native sessions' turns: each found, checked, started under its watchdog and read the same way. */
export class NativeSessionRunner {
  readonly #env: NodeJS.ProcessEnv;
  readonly #uid: number | undefined;
  readonly #temporary: readonly string[];
  readonly #candidates: readonly string[];
  readonly #user: string | undefined;
  readonly #platform: NodeJS.Platform;
  readonly #directory: Directory | undefined;
  readonly #adminGroup: AdminGroup | undefined;
  readonly #versionTimeoutMs: number;
  readonly #graceMs: number;
  readonly #watchdog: string;
  readonly #endMarked: (marker: string, graceMs: number) => Promise<number>;

  constructor(options: NativeSessionRunnerOptions = {}) {
    this.#env = options.env ?? process.env;
    this.#uid = options.uid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
    this.#temporary = options.temporary ?? temporaryFolders();
    this.#candidates = options.candidates ?? CLAUDE_CLI_CANDIDATES;
    this.#user = options.user;
    this.#platform = options.platform ?? process.platform;
    this.#directory = options.directory;
    this.#adminGroup = options.adminGroup;
    this.#versionTimeoutMs = options.versionTimeoutMs ?? VERSION_TIMEOUT_MS;
    this.#graceMs = options.graceMs ?? NATIVE_TURN_GRACE_MS;
    this.#watchdog = options.watchdog ?? watchdogFile();
    this.#endMarked = options.endMarked ?? endMarked;
  }

  #places(uid: number): ProgramPlaces {
    return {
      env: this.#env,
      uid,
      temporary: this.#temporary,
      candidates: this.#candidates,
      user: this.#user,
      platform: this.#platform,
      directory: this.#directory,
      adminGroup: this.#adminGroup,
    };
  }

  /**
   * The program a turn would run, and its version, asked as a turn asks it: for the approval's check and the Settings
   * row (§7.6). `PROGRAM_UNAVAILABLE` when it is not where it may be trusted; `PROGRAM_VERSION_NOT_CHECKED` with the
   * version it said (or null) when that is not on the allowlist.
   */
  async check(sessionRoots: readonly string[]): Promise<
    | { readonly ok: true; readonly program: string; readonly version: string }
    | {
        readonly ok: false;
        readonly reason: 'PROGRAM_UNAVAILABLE' | 'PROGRAM_VERSION_NOT_CHECKED';
        readonly version: string | null;
        readonly untrusted?: true | undefined;
      }
  > {
    const checked = await this.#checked(sessionRoots);
    return checked.ok ? { ok: true, program: checked.program, version: checked.version } : checked;
  }

  async #checked(sessionRoots: readonly string[]): Promise<
    | {
        readonly ok: true;
        readonly program: string;
        readonly version: string;
        readonly env: Readonly<Record<string, string>>;
      }
    | {
        readonly ok: false;
        readonly reason: 'PROGRAM_UNAVAILABLE' | 'PROGRAM_VERSION_NOT_CHECKED';
        readonly version: string | null;
        readonly untrusted?: true | undefined;
      }
  > {
    if (this.#platform === 'win32' || this.#uid === undefined)
      return { ok: false, reason: 'PROGRAM_UNAVAILABLE', version: null };
    const places = this.#places(this.#uid);
    // On this Mac, but nowhere it may be trusted: said so, never run (§9.4).
    const untrusted = { ok: false, reason: 'PROGRAM_UNAVAILABLE', version: null, untrusted: true } as const;
    const found = await findSubscriptionProgram('claude', places);
    if (found === null)
      return (await subscriptionProgramPresent('claude', places))
        ? untrusted
        : { ok: false, reason: 'PROGRAM_UNAVAILABLE', version: null };
    if (sessionRoots.some((root) => isInside(found.folder, root))) return untrusted;
    const env = subscriptionEnv('claude', { env: this.#env, programFolder: found.folder, folder: found.folder });
    if (env === null) return untrusted;
    const version = programVersionSaid('claude', await this.#version(found.program, env, '/'));
    if (!nativeSessionVersionChecked(version)) return { ok: false, reason: 'PROGRAM_VERSION_NOT_CHECKED', version };
    return { ok: true, program: found.program, version: version as string, env };
  }

  /**
   * What Settings › Integrations › Agent sessions says of Claude Code (§9.4): `check`'s answer, and for a version sessions
   * may run on, whether it is signed in. That is `<program> auth status --json` at the exact path `check` found, in the
   * environment a turn gets and with nothing on its stdin: of what it prints only `loggedIn` is read, and the rest, which
   * names the person's account, is dropped unread. A version not checked is asked nothing more (§7.6). `signedIn` is
   * null when the program could not say. Never throws.
   */
  async settingsCheck(sessionRoots: readonly string[]): Promise<NativeProgramCheck> {
    try {
      const checked = await this.#checked(sessionRoots);
      if (!checked.ok)
        return {
          version: checked.version,
          signedIn: null,
          reason: checked.reason,
          ...(checked.untrusted === true ? { untrusted: true } : {}),
        };
      return { version: checked.version, signedIn: await this.#signedIn(checked.program, checked.env), reason: null };
    } catch {
      return { version: null, signedIn: null, reason: 'PROGRAM_UNAVAILABLE' };
    }
  }

  /** `<program> auth status --json`'s `loggedIn`, and nothing else of it; null when it said nothing that can be read. */
  #signedIn(program: string, env: Readonly<Record<string, string>>): Promise<boolean | null> {
    return new Promise((done) => {
      const child = execFile(
        program,
        ['auth', 'status', '--json'],
        {
          cwd: '/',
          env,
          timeout: this.#versionTimeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: SIGN_IN_MAX_BYTES,
          encoding: 'utf8',
          windowsHide: true,
        },
        (error, stdout) => {
          // An exit status is an answer (signed out exits non-zero); running past its time, a signal, or a launcher
          // that could not start (126, 127) is none.
          if (
            error !== null &&
            (typeof error.code !== 'number' || error.killed === true || [126, 127].includes(error.code))
          )
            return done(null);
          let said: unknown;
          try {
            said = JSON.parse(typeof stdout === 'string' ? stdout : '');
          } catch {
            return done(null);
          }
          const loggedIn =
            typeof said === 'object' && said !== null ? (said as { readonly loggedIn?: unknown }).loggedIn : undefined;
          done(typeof loggedIn === 'boolean' ? loggedIn : null);
        },
      );
      child.stdin?.end();
    });
  }

  /** One turn: see the module's comment. Never throws. */
  async turn(spec: NativeTurnSpec, place: NativeTurnPlace): Promise<NativeTurnResult> {
    const unavailable: NativeTurnResult = { kind: 'refused', reason: 'PROGRAM_UNAVAILABLE' };
    if (this.#platform === 'win32' || this.#uid === undefined) return unavailable;
    if (
      !NATIVE_SESSION_ID.test(spec.sessionId) ||
      !RUNTIME_NAME.test(spec.sessionId) ||
      !NATIVE_SESSION_TOKEN.test(spec.token) ||
      !NATIVE_TURN_MARKER.test(spec.marker) ||
      !Number.isSafeInteger(spec.deadlineMs) ||
      spec.deadlineMs <= 0 ||
      spec.deadlineMs > NATIVE_TURN_MAX_MS
    )
      return { kind: 'ended', outcome: 'failed', reason: 'PROGRAM_FAILED', report: null, denials: [], counts: none() };
    // Stopped before anything started: not one of the session's turns (review H1).
    const stopped: NativeTurnResult = { kind: 'refused', reason: 'STOPPED_BY_YOU' };
    if (stopGiven(spec.signal)) return stopped;
    const uid = this.#uid;
    const found = await findSubscriptionProgram('claude', this.#places(uid));
    if (found === null) return unavailable;
    // The program's own folder is on the turn's PATH: never one a session may write in.
    if (spec.sessionRoots.some((root) => isInside(found.folder, root) || isInside(found.program, root)))
      return unavailable;
    // Its runtime folder, made and checked at every level (M4): outside every folder a session may work in, the
    // worktree and Agent Comms' own.
    const root = await runtimeRootFolder(place.runtimeRoot, uid);
    if (
      root === null ||
      [...spec.sessionRoots, spec.worktree, ...(spec.keptOutFolders ?? [])].some(
        (folder) => isInside(root, folder) || isInside(folder, root),
      )
    )
      return unavailable;
    const runtime = await ownFolder(join(root, spec.sessionId), uid);
    if (runtime === null) return unavailable;
    const memory = await ownFolder(join(runtime, 'memory'), uid);
    const tmp = await ownFolder(join(runtime, 'tmp'), uid);
    if (memory === null || tmp === null) return unavailable;
    const settingsPath = join(runtime, 'settings.json');
    const mcpConfigPath = join(runtime, 'mcp.json');
    try {
      await emptied(memory);
      await emptied(tmp);
      const base = subscriptionEnv('claude', { env: this.#env, programFolder: found.folder, folder: tmp });
      if (base === null) return unavailable;
      const env: Record<string, string> = {
        ...base,
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
        [NATIVE_TURN_MARKER_ENV]: spec.marker,
      };
      const version = programVersionSaid('claude', await this.#version(found.program, env, runtime));
      if (!nativeSessionVersionChecked(version)) return { kind: 'refused', reason: 'PROGRAM_VERSION_NOT_CHECKED' };
      const home = env.HOME as string;
      await freshFile(
        settingsPath,
        nativeSessionSettings({
          mode: spec.mode,
          worktree: spec.worktree,
          home,
          memoryFolder: memory,
          importsOutside: spec.importsOutside,
        }),
      );
      await freshFile(mcpConfigPath, nativeMcpConfig(place.server, spec.token));
      const flags = nativeTurnFlags({
        mode: spec.mode,
        session: { id: spec.sessionId, resume: spec.resume },
        name: spec.name,
        settingsPath,
        mcpConfigPath,
        report: spec.report,
      });
      // The repository's shared memory folder, watched, never touched (M4).
      const guard = spec.memoryFolder === null ? undefined : await watchMemory(spec.memoryFolder);
      // The worktree, by its real path, just before the program starts in it.
      const real = await realpath(spec.worktree).catch(() => null);
      const folder = real === null ? undefined : await lstat(real).catch(() => undefined);
      if (real !== spec.worktree || folder === undefined || !folder.isDirectory())
        return { kind: 'refused', reason: 'FOLDER_MISSING' };
      // A Stop that landed while the turn was prepared — the program found, its version asked, its files written —
      // holds (review H1): nothing starts. Nothing awaits between this and the spawn.
      if (stopGiven(spec.signal)) return stopped;
      const ended = await this.#run(spec, found.program, flags, env, version as string);
      // Whatever still carries the turn's marker, if the watchdog could not end it.
      await this.#endMarked(spec.marker, this.#graceMs);
      if (guard !== undefined && (await guard.changed()))
        // Named with the turn, which goes on: most likely the person's own (M4).
        return { ...ended, memoryChanged: guard.names() };
      return ended;
    } catch {
      return { kind: 'ended', outcome: 'failed', reason: 'PROGRAM_FAILED', report: null, denials: [], counts: none() };
    } finally {
      // The token is spent with its turn: its file goes. TMPDIR is emptied.
      await rm(mcpConfigPath, { force: true }).catch(() => undefined);
      await emptied(tmp).catch(() => undefined);
      // A copy of the memory folder an earlier build kept here; none is made now (M4).
      await rm(join(runtime, 'memory-copy'), { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** What `<program> --version` printed, or an empty string when it said nothing in time; nothing on its stdin. */
  #version(program: string, env: Readonly<Record<string, string>>, cwd: string): Promise<string> {
    return new Promise((done) => {
      const child = execFile(
        program,
        ['--version'],
        {
          cwd,
          env,
          timeout: this.#versionTimeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: VERSION_MAX_BYTES,
          encoding: 'utf8',
          windowsHide: true,
        },
        (error, stdout) => done(error === null && typeof stdout === 'string' ? stdout : ''),
      );
      child.stdin?.end();
    });
  }

  #run(
    spec: NativeTurnSpec,
    program: string,
    flags: readonly string[],
    env: Readonly<Record<string, string>>,
    version: string,
  ): Promise<Extract<NativeTurnResult, { kind: 'ended' }>> {
    const watchdogArgs = this.#watchdog.endsWith('.ts')
      ? ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', this.#watchdog]
      : [this.#watchdog];
    return new Promise((done) => {
      let settled = false;
      let reason: NativeTurnReason | null = null;
      let started = false;
      let result: Readonly<Record<string, unknown>> | null = null;
      const counts = { events: 0, bytes: 0, toolUses: 0 };
      let watchdogEnd: WatchdogEnd | null = null;
      let child: ChildProcess;
      try {
        child = spawn(
          process.execPath,
          [...watchdogArgs, String(spec.deadlineMs), String(this.#graceMs), program, ...flags],
          {
            cwd: spec.worktree,
            env,
            stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
            // Its own group, so the service's group ending does not end it before it has ended the turn.
            detached: true,
            shell: false,
            windowsHide: true,
          },
        );
      } catch {
        done({ kind: 'ended', outcome: 'failed', reason: 'PROGRAM_FAILED', report: null, denials: [], counts });
        return;
      }
      if (child.pid !== undefined) spec.onStarted?.(child.pid);
      /** Ends the turn early: the watchdog's pipe closed, which ends its group; the marker is swept after. */
      const end = (why: NativeTurnReason) => {
        if (reason !== null) return;
        reason = why;
        closeControl(child);
      };
      const onStop = () => end('STOPPED_BY_YOU');
      if (spec.signal !== undefined) spec.signal.addEventListener('abort', onStop, { once: true });
      // One that landed between the look above and the listener — as the program started — is not lost (H1).
      if (stopGiven(spec.signal)) onStop();

      const readEvent = (line: string) => {
        let event: unknown;
        try {
          event = JSON.parse(line);
        } catch {
          end('PROGRAM_FAILED');
          return;
        }
        if (typeof event !== 'object' || event === null || Array.isArray(event)) return;
        const record = event as Readonly<Record<string, unknown>>;
        counts.events += 1;
        // The start-up first: nothing it does is read before it is checked (§7.1).
        if (!started) {
          if (record.type === 'system' && record.subtype === 'init') {
            const expected = { mode: spec.mode, worktree: spec.worktree, version, report: spec.report !== null };
            if (!nativeInitAllowed(record, expected)) {
              end('SETUP_UNEXPECTED');
              return;
            }
            started = true;
            return;
          }
          if (record.type !== 'system') end('SETUP_UNEXPECTED');
          return;
        }
        if (record.type === 'result') {
          result = record;
          return;
        }
        if (record.type === 'assistant') {
          const message = record.message as { readonly content?: unknown } | undefined;
          if (Array.isArray(message?.content))
            for (const block of message.content)
              if (typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'tool_use')
                counts.toolUses += 1;
        }
      };

      let pending: Buffer[] = [];
      let pendingBytes = 0;
      child.stdout?.on('data', (chunk: Buffer) => {
        if (reason !== null) return;
        counts.bytes += chunk.byteLength;
        if (counts.bytes > NATIVE_STREAM_MAX_BYTES) {
          end('PROGRAM_FAILED');
          return;
        }
        let from = 0;
        for (let at = chunk.indexOf(10); at !== -1 && reason === null; at = chunk.indexOf(10, from)) {
          pending.push(chunk.subarray(from, at));
          const bytes = Buffer.concat(pending);
          pending = [];
          pendingBytes = 0;
          from = at + 1;
          if (bytes.byteLength > NATIVE_STREAM_MAX_LINE_BYTES) {
            end('PROGRAM_FAILED');
            return;
          }
          let text: string;
          try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
          } catch {
            end('PROGRAM_FAILED');
            return;
          }
          if (text !== '') readEvent(text);
        }
        if (reason !== null) return;
        pending.push(Buffer.from(chunk.subarray(from)));
        pendingBytes += chunk.byteLength - from;
        if (pendingBytes > NATIVE_STREAM_MAX_LINE_BYTES) end('PROGRAM_FAILED');
      });
      const control = child.stdio[3] as NodeJS.ReadableStream | null;
      let said = '';
      control?.on('data', (chunk) => {
        if (said.length < 4_096) said += String(chunk);
      });
      control?.on('error', () => undefined);
      child.stdin?.on('error', () => undefined);

      const finish = () => {
        if (settled) return;
        settled = true;
        spec.signal?.removeEventListener('abort', onStop);
        const line = said.split('\n').find((text) => text.trim() !== '');
        try {
          watchdogEnd = line === undefined ? null : (JSON.parse(line) as WatchdogEnd);
        } catch {
          watchdogEnd = null;
        }
        const final = result as Readonly<Record<string, unknown>> | null;
        const denials = nativeDenials(final?.permission_denials);
        if (reason === null && watchdogEnd?.end === 'deadline') reason = 'TURN_DEADLINE';
        if (reason !== null) {
          const stopped = reason === 'STOPPED_BY_YOU' || reason === 'TURN_DEADLINE';
          done({ kind: 'ended', outcome: stopped ? 'stopped' : 'failed', reason, report: null, denials, counts });
          return;
        }
        if (!started || final === null) {
          done({ kind: 'ended', outcome: 'failed', reason: 'PROGRAM_FAILED', report: null, denials, counts });
          return;
        }
        if (final.is_error === true || final.subtype !== 'success') {
          const why: NativeTurnReason = nativeNotSignedIn(final) ? 'NOT_SIGNED_IN' : 'PROGRAM_FAILED';
          done({ kind: 'ended', outcome: 'failed', reason: why, report: null, denials, counts });
          return;
        }
        const report = spec.report === null ? null : nativeReport(final.structured_output, spec.report);
        done({ kind: 'ended', outcome: 'completed', reason: null, report, denials, counts });
      };
      child.once('error', () => {
        reason ??= 'PROGRAM_FAILED';
        finish();
      });
      child.once('close', () => {
        if (pending.length > 0 && reason === null) {
          const text = Buffer.concat(pending).toString('utf8').trim();
          pending = [];
          if (text !== '') readEvent(text);
        }
        finish();
      });
      child.stdin?.end(spec.prompt);
    });
  }
}

/** Whether a turn's Stop has been given, read afresh at each look: it may come while the turn awaits anything. */
function stopGiven(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function none(): NativeTurnCounts {
  return { events: 0, bytes: 0, toolUses: 0 };
}
