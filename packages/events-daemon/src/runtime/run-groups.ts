import { type ChildProcess, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { signalGroupOf, signalProcess } from '@agentcomms/core';

/*
 * The process groups a run of `claude` or `codex` leaves behind (security review of 0.37.0, LOW 6, 2026-11-21). Each run
 * — a judgement, Analyse, people match, Describe it — starts its program in a process group of its own, and every end the
 * run sees ends the whole group. An event service (or a CLI) that is itself killed, or crashes, mid-run sees no end: its
 * group goes on running, a model's turn and all it started, with nobody to read it.
 *
 * So each run's group is written down while it runs: its leader's pid, which is the group's id, when the leader started
 * as `ps` says it, the names its command line must hold — the program's own (`claude`, `codex`) and the file that was run
 * — and the process that started it, by its pid and its own start. A run that ends forgets it. On its next start, the
 * event service stops each group still written down whose starter is gone and whose leader is still that process: the
 * same pid, still the leader of its own group, started at the same moment, and its command line naming one of those
 * names. A pid is only a number, and the system gives a finished process's to the next: one that is any other process's
 * is never signalled, and its record is forgotten. A run whose starter is still there — a Describe it turn in a CLI the
 * person is still running — is left alone. Never by name or pattern, and never a pid below 2.
 *
 * The records are one owner-only file each in `<events>/run-groups`, holding no argument, prompt or answer of the run.
 * POSIX only: Windows has no process groups here, and ends a tree its own way.
 */

/** The folder, under the event service's own (`EventPaths.root`). */
export const RUN_GROUPS_FOLDER = 'run-groups';

/** How long `ps` has to say who a process is, and the most of what it says that is read. */
const PS_TIMEOUT_MS = 5_000;
const PS_MAX_BYTES = 64 * 1024;
/** The largest record read: far past any. */
const RECORD_MAX_BYTES = 4_096;

/** A record's file: the leader's pid, and nothing else. A file being written has a suffix of its own until renamed. */
const RECORD_FILE = /^([1-9][0-9]{0,9})\.json$/u;
const PARTIAL_FILE = /^[1-9][0-9]{0,9}\.json\.[0-9a-f]{16}\.part$/u;
/** `ps -o lstart=` in the C locale and UTC: five words, the same every time it is asked of one process. */
const LSTART = /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ 0-9]?[0-9] [0-9]{2}:[0-9]{2}:[0-9]{2} [0-9]{4}$/u;
const PS_LINE =
  /^\s*([0-9]+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+[0-9]{1,2}\s+[0-9]{2}:[0-9]{2}:[0-9]{2}\s+[0-9]{4})\s*(.*)$/u;
/** A name a command line must hold: a file's name, with no separator, space or control character. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/u;
const PS_PROGRAMS = ['/bin/ps', '/usr/bin/ps'];

/** What `ps` says of one process: its group, when it started, and its command line. */
export interface ProcessIdentity {
  readonly pgid: number;
  readonly startedAt: string;
  readonly commandLine: string;
}

/** Reads one process's identity, or null when there is none to read: it is gone, or `ps` could not say. */
export type IdentityReader = (pid: number) => Promise<ProcessIdentity | null>;

/** A process by its pid and its start, as `ps` says it: what a pid alone cannot say. */
export interface ProcessStart {
  readonly pid: number;
  readonly startedAt: string;
}

/** One group written down while its run goes on: its leader, the names it goes by, and the process that started it. */
export interface RunGroupRecordV1 {
  readonly version: 1;
  readonly pid: number;
  readonly startedAt: string;
  readonly names: readonly string[];
  readonly parent: ProcessStart;
}

/** `ps`'s one line for a process, read as an identity, or null for anything else. */
export function parseIdentity(text: string): ProcessIdentity | null {
  const first = text.split('\n').find((row) => row.trim() !== '');
  const match = first === undefined ? null : PS_LINE.exec(first);
  if (match === null) return null;
  return {
    pgid: Number(match[1]),
    startedAt: (match[2] as string).replace(/\s+/gu, ' '),
    commandLine: (match[3] as string).trim(),
  };
}

/**
 * This machine's `ps`, by its full path, never looked up by name: the C locale and UTC, so a start reads the same in
 * every process and after the clocks change; no width limit, so a command line is whole. Bounded, and never a shell.
 */
export const psIdentity: IdentityReader = (pid) =>
  new Promise((resolve) => {
    const program = PS_PROGRAMS.find((path) => existsSync(path));
    if (process.platform === 'win32' || program === undefined || !Number.isSafeInteger(pid) || pid < 2) {
      resolve(null);
      return;
    }
    try {
      const child = execFile(
        program,
        ['-ww', '-o', 'pgid=,lstart=,args=', '-p', String(pid)],
        {
          timeout: PS_TIMEOUT_MS,
          env: { LC_ALL: 'C', LANG: 'C', TZ: 'UTC', PATH: '/bin:/usr/bin' },
          maxBuffer: PS_MAX_BYTES,
          windowsHide: true,
        },
        (error, stdout) => resolve(error ? null : parseIdentity(String(stdout))),
      );
      child.on('error', () => resolve(null));
    } catch {
      resolve(null);
    }
  });

/** Whether `commandLine` names `name` as a word or as a path's last part: `claude`, `/opt/x/bin/claude --flag`. */
function names(commandLine: string, name: string): boolean {
  return commandLine.split(/\s+/u).some((word) => word === name || word.endsWith(`/${name}`));
}

/** Whether `identity` is the process `record` wrote down: its own group's leader, started then, and named so. */
export function sameRun(record: RunGroupRecordV1, identity: ProcessIdentity | null): boolean {
  return (
    identity !== null &&
    identity.pgid === record.pid &&
    identity.startedAt === record.startedAt &&
    record.names.some((name) => names(identity.commandLine, name))
  );
}

/** A record as read from its file, or null when it is not one. */
export function recordOf(text: string, pid: number): RunGroupRecordV1 | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const value = parsed as Record<string, unknown>;
  const keys = Object.keys(value).sort().join(',');
  if (keys !== 'names,parent,pid,startedAt,version' || value.version !== 1 || value.pid !== pid) return null;
  if (typeof value.startedAt !== 'string' || !LSTART.test(value.startedAt)) return null;
  const list = value.names;
  if (!Array.isArray(list) || list.length === 0 || list.length > 4) return null;
  if (!list.every((name) => typeof name === 'string' && NAME.test(name))) return null;
  const parent = value.parent as Record<string, unknown> | null;
  if (typeof parent !== 'object' || parent === null || Array.isArray(parent)) return null;
  if (Object.keys(parent).sort().join(',') !== 'pid,startedAt') return null;
  if (!Number.isSafeInteger(parent.pid) || (parent.pid as number) < 2) return null;
  if (typeof parent.startedAt !== 'string' || !LSTART.test(parent.startedAt)) return null;
  return {
    version: 1,
    pid,
    startedAt: value.startedAt,
    names: list as string[],
    parent: { pid: parent.pid as number, startedAt: parent.startedAt },
  };
}

/** This process's own start, asked once: every record it writes names it. */
let ownStart: Promise<ProcessIdentity | null> | undefined;

function ownIdentity(): Promise<ProcessIdentity | null> {
  if (ownStart === undefined)
    ownStart = psIdentity(process.pid).then((found) => {
      // Not kept when `ps` could not say: the next run asks again.
      if (found === null) ownStart = undefined;
      return found;
    });
  return ownStart;
}

export interface RunGroupOptions {
  /** Who a process is: this machine's `ps`, unless a test says otherwise. */
  readonly identity?: IdentityReader | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

/**
 * The run-groups folder under `root`, made on first use: a real folder rather than a link, this user's, `0700`. Null when
 * it is not one of those, or `root` is not absolute.
 */
async function groupsFolder(root: string, make: boolean): Promise<string | null> {
  if (!isAbsolute(root)) return null;
  const folder = join(root, RUN_GROUPS_FOLDER);
  try {
    if (make) await mkdir(folder, { recursive: true, mode: 0o700 });
    const found = await lstat(folder);
    if (!found.isDirectory() || found.isSymbolicLink()) return null;
    if (typeof process.getuid === 'function' && found.uid !== process.getuid()) return null;
    if ((found.mode & 0o777) !== 0o700) await chmod(folder, 0o700);
    return folder;
  } catch {
    return null;
  }
}

/** The names a command line must hold, cleaned: only those `NAME` takes, each once, at most four. */
function cleanNames(list: readonly string[]): readonly string[] {
  return [...new Set(list.filter((name) => NAME.test(name)))].slice(0, 4);
}

/**
 * Writes `child`'s group down under `root` once `ps` has said when its leader started, and forgets it when the leader
 * exits. Never throws, and never holds the run up: a group it could not write down is one the next start cannot stop, and
 * the run goes on as before. The promise it gives back settles once the record is written, or known not to be.
 */
export function trackRunGroup(
  root: string,
  child: ChildProcess,
  programNames: readonly string[],
  options: RunGroupOptions = {},
): Promise<boolean> {
  const pid = child.pid;
  const listed = cleanNames(programNames);
  if ((options.platform ?? process.platform) === 'win32' || pid === undefined || pid < 2 || listed.length === 0)
    return Promise.resolve(false);
  const identity = options.identity ?? psIdentity;
  let exited = child.exitCode !== null || child.signalCode !== null;
  let file: string | null = null;
  const written = (async () => {
    const folder = await groupsFolder(root, true);
    if (folder === null || exited) return false;
    const seen = await identity(pid);
    // Only the leader of its own group, as the run started it: anything else is not written down.
    if (seen === null || seen.pgid !== pid || !LSTART.test(seen.startedAt) || exited) return false;
    const self = options.identity === undefined ? await ownIdentity() : await identity(process.pid);
    if (self === null || !LSTART.test(self.startedAt) || exited) return false;
    const record: RunGroupRecordV1 = {
      version: 1,
      pid,
      startedAt: seen.startedAt,
      names: listed,
      parent: { pid: process.pid, startedAt: self.startedAt },
    };
    const target = join(folder, `${pid}.json`);
    const partial = `${target}.${randomBytes(8).toString('hex')}.part`;
    await writeFile(partial, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: 'wx' });
    await rename(partial, target);
    file = target;
    // It exited while this was written: forget it now.
    if (exited) await rm(target, { force: true });
    return true;
  })().catch(() => false);
  child.once('exit', () => {
    exited = true;
    void written.then(() => (file === null ? undefined : rm(file, { force: true }).catch(() => undefined)));
  });
  return written;
}

/** What a start's sweep did: the groups it stopped, and the records it forgot without signalling anything. */
export interface LeftoverRunGroups {
  readonly stopped: number;
  readonly forgotten: number;
}

export interface LeftoverOptions extends RunGroupOptions {
  /** Sends SIGKILL to the group `pgid` leads: core's guarded `signalGroupOf`, unless a test records it instead. */
  readonly kill?: ((pgid: number) => void) | undefined;
}

/**
 * Stops each group a run under `root` left behind (see above), and forgets its record. A record whose starter is still
 * running is a run going on, and is left as it is. Of the rest, a group whose leader is still that process is sent
 * SIGKILL, the whole group at once: nobody reads its answer any more, and one signal while the leader is confirmed
 * reaches every process in it, where a SIGTERM the leader alone heeded would leave the rest with no leader to confirm
 * them by. Any other record is forgotten with nothing signalled. Run once at the event service's start, before anything
 * it starts could be written down. Never throws.
 */
export async function stopLeftoverRunGroups(root: string, options: LeftoverOptions = {}): Promise<LeftoverRunGroups> {
  const done = { stopped: 0, forgotten: 0 };
  if ((options.platform ?? process.platform) === 'win32') return done;
  const folder = await groupsFolder(root, false);
  if (folder === null) return done;
  const identity = options.identity ?? psIdentity;
  // The group's id comes from a record's file name, re-identified by `ps` just before (`sameRun`): the one production
  // signal to a group that is not this process's own child (owner's rule, 2026-11-27; kept, guarded, by the owner's
  // decision of 2026-11-28). Through the guarded kill, so it is never 0, 1, this process or this process's own group.
  const kill =
    options.kill ??
    ((pgid: number) => {
      signalGroupOf(pgid, 'SIGKILL');
    });
  let entries: string[];
  try {
    entries = await readdir(folder);
  } catch {
    return done;
  }
  for (const name of entries) {
    const path = join(folder, name);
    if (PARTIAL_FILE.test(name)) {
      await rm(path, { force: true }).catch(() => undefined);
      continue;
    }
    const match = RECORD_FILE.exec(name);
    if (match === null) continue;
    const pid = Number(match[1]);
    const record = await readRecord(path, pid);
    // A run whose starter is still that process goes on: its record is its starter's to forget.
    if (record !== null && (await identity(record.parent.pid))?.startedAt === record.parent.startedAt) continue;
    // Never a pid below 2 (-1 is every process, 0 this one's group), never this process's own.
    if (record !== null && pid >= 2 && pid !== process.pid && sameRun(record, await identity(pid))) {
      try {
        kill(pid);
      } catch {
        // The group ended between the check and the signal.
      }
      done.stopped += 1;
    } else done.forgotten += 1;
    await rm(path, { force: true }).catch(() => undefined);
  }
  return done;
}

/*
 * A native session's turn (design 2026-11-21 §7.4) is found by its marker as well as its group: the turn's environment
 * carries a random `AGENTCOMMS_TURN` value, which everything the turn starts inherits — `claude`, its MCP server, the
 * tools' helpers — even a helper that left the group. Stop, the deadline, the restart check and the sweep after each
 * turn list this user's processes whose environment holds exactly that word, and end each by its pid only while its
 * start is still the one listed: never by name, by pattern or by working folder, never a pid below 2, never this
 * process. The marker is no secret: knowing it lets nobody do anything but be found.
 */

/** A turn's marker, as its environment carries it: 16 random bytes in lowercase hex. */
const TURN_MARKER = /^[0-9a-f]{32}$/u;
/** The variable it rides in. */
export const TURN_MARKER_VARIABLE = 'AGENTCOMMS_TURN';
const MARKED_MAX_BYTES = 16 * 1024 * 1024;

/** Lists this user's processes whose environment holds `AGENTCOMMS_TURN=<marker>`, each by its pid and its start. */
export type MarkerReader = (marker: string) => Promise<readonly ProcessStart[]>;

/** `ps -E`'s lines (macOS): pid, start, then the command line with the environment after it, word for word. */
export function parseMarked(text: string, marker: string): readonly ProcessStart[] {
  const word = `${TURN_MARKER_VARIABLE}=${marker}`;
  const found: ProcessStart[] = [];
  for (const line of text.split('\n')) {
    const match =
      /^\s*([0-9]+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+[0-9]{1,2}\s+[0-9]{2}:[0-9]{2}:[0-9]{2}\s+[0-9]{4})\s(.*)$/u.exec(
        line,
      );
    if (match === null) continue;
    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid) || pid < 2) continue;
    if (!(match[3] as string).split(/\s+/u).includes(word)) continue;
    found.push({ pid, startedAt: (match[2] as string).replace(/\s+/gu, ' ') });
  }
  return found;
}

/**
 * This machine's own reading of who carries a marker, by `ps`'s full path: on macOS `ps -wwE`, which shows each of this
 * user's processes' environment after its command line; elsewhere each `/proc/<pid>/environ` of this user's, with its
 * start from `ps`. Bounded, never a shell; an empty list when it cannot say.
 */
export const psMarked: MarkerReader = async (marker) => {
  if (!TURN_MARKER.test(marker) || process.platform === 'win32' || typeof process.getuid !== 'function') return [];
  const program = PS_PROGRAMS.find((path) => existsSync(path));
  if (program === undefined) return [];
  if (process.platform === 'darwin')
    return new Promise((resolve) => {
      try {
        const child = execFile(
          program,
          ['-wwE', '-x', '-U', String(process.getuid?.()), '-o', 'pid=,lstart=,command='],
          {
            timeout: PS_TIMEOUT_MS,
            env: { LC_ALL: 'C', LANG: 'C', TZ: 'UTC', PATH: '/bin:/usr/bin' },
            maxBuffer: MARKED_MAX_BYTES,
            windowsHide: true,
          },
          (error, stdout) => resolve(error ? [] : parseMarked(String(stdout), marker)),
        );
        child.on('error', () => resolve([]));
      } catch {
        resolve([]);
      }
    });
  const word = Buffer.from(`${TURN_MARKER_VARIABLE}=${marker}`);
  const found: ProcessStart[] = [];
  let entries: string[];
  try {
    entries = await readdir('/proc');
  } catch {
    return [];
  }
  for (const name of entries) {
    if (!/^[1-9][0-9]{0,9}$/u.test(name)) continue;
    const pid = Number(name);
    try {
      const owner = await lstat(join('/proc', name));
      if (owner.uid !== process.getuid()) continue;
      const environ = await readFile(join('/proc', name, 'environ'));
      if (!environ.toString('latin1').split('\0').includes(word.toString('latin1'))) continue;
      const seen = await psIdentity(pid);
      if (seen !== null) found.push({ pid, startedAt: seen.startedAt });
    } catch {
      // Gone, or not readable: not one of this user's.
    }
  }
  return found;
};

/**
 * Reads one process again, by itself: its start, if its own environment still carries `AGENTCOMMS_TURN=<marker>`, else
 * null (gone, another user's, or not carrying it).
 */
export type MarkedStill = (pid: number, marker: string) => Promise<ProcessStart | null>;

/**
 * This machine's own reading of one process: on macOS `ps -wwE -p <pid>`, its start and its environment after its
 * command line; elsewhere its `/proc/<pid>/environ`, if it is this user's, with its start from `ps`. Bounded, never a
 * shell; null when it cannot say.
 */
export const psStillMarked: MarkedStill = async (pid, marker) => {
  if (!TURN_MARKER.test(marker) || process.platform === 'win32' || typeof process.getuid !== 'function') return null;
  if (!Number.isSafeInteger(pid) || pid < 2) return null;
  const program = PS_PROGRAMS.find((path) => existsSync(path));
  if (program === undefined) return null;
  if (process.platform === 'darwin')
    return new Promise((resolve) => {
      try {
        const child = execFile(
          program,
          ['-wwE', '-o', 'pid=,lstart=,command=', '-p', String(pid)],
          {
            timeout: PS_TIMEOUT_MS,
            env: { LC_ALL: 'C', LANG: 'C', TZ: 'UTC', PATH: '/bin:/usr/bin' },
            maxBuffer: MARKED_MAX_BYTES,
            windowsHide: true,
          },
          (error, stdout) =>
            resolve(error ? null : (parseMarked(String(stdout), marker).find((one) => one.pid === pid) ?? null)),
        );
        child.on('error', () => resolve(null));
      } catch {
        resolve(null);
      }
    });
  try {
    const owner = await lstat(join('/proc', String(pid)));
    if (owner.uid !== process.getuid()) return null;
    const environ = await readFile(join('/proc', String(pid), 'environ'));
    if (!environ.toString('latin1').split('\0').includes(`${TURN_MARKER_VARIABLE}=${marker}`)) return null;
    const seen = await psIdentity(pid);
    return seen === null ? null : { pid, startedAt: seen.startedAt };
  } catch {
    return null;
  }
};

export interface MarkedOptions {
  readonly marked?: MarkerReader | undefined;
  /** Reads one listed process again just before its signal: `psStillMarked`, unless a test says otherwise. */
  readonly still?: MarkedStill | undefined;
  /** Sends a signal to one process: core's guarded `signalProcess`, unless a test records it instead. */
  readonly kill?: ((pid: number, signal: 'SIGTERM' | 'SIGKILL') => void) | undefined;
  /** Pids never signalled, besides this process's own: the watchdog leaves itself out. */
  readonly except?: readonly number[] | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

/**
 * Sends `signal` to every process of this user's that carries the turn's marker. Each is read again by itself just
 * before its signal (`still`), and signalled only while its start is still the one listed and its own environment still
 * carries the marker: a pid freed and given to another process in between is left alone. Gives back how many it
 * signalled. Never throws.
 *
 * Why a pid from `ps` is still used in production (owner's rule, 2026-11-27, which forbids it on the owner's Mac in
 * tests; kept, guarded, by the owner's decision of 2026-11-28): a turn's helpers — `claude`'s MCP server, a tool's child — may leave its
 * process group, and after the event service restarts nothing else names them; the marker in their environment is the
 * only way to find what the turn started. Its start (to the second) and the marker, read again from that one pid just
 * before the signal, are the strongest check this machine offers short of a pidfd, which macOS does not have. The kill
 * itself is core's guarded `signalProcess`: never 0, 1, a negative, this process or its group.
 */
export async function signalMarked(
  marker: string,
  signal: 'SIGTERM' | 'SIGKILL',
  options: MarkedOptions = {},
): Promise<number> {
  if (!TURN_MARKER.test(marker) || (options.platform ?? process.platform) === 'win32') return 0;
  const marked = options.marked ?? psMarked;
  const still = options.still ?? psStillMarked;
  const kill =
    options.kill ??
    ((pid: number, sent: 'SIGTERM' | 'SIGKILL') => {
      const outcome = signalProcess(pid, sent);
      if (!outcome.sent) throw new Error('refused' in outcome ? outcome.refused : outcome.failed);
    });
  const except = new Set([process.pid, ...(options.except ?? [])]);
  let signalled = 0;
  let found: readonly ProcessStart[];
  try {
    found = await marked(marker);
  } catch {
    return 0;
  }
  for (const listed of found) {
    if (!Number.isSafeInteger(listed.pid) || listed.pid < 2 || except.has(listed.pid)) continue;
    // The same process still, read again by itself: its start unchanged since it was listed, and the marker still in
    // its own environment.
    let now: ProcessStart | null;
    try {
      now = await still(listed.pid, marker);
    } catch {
      continue;
    }
    if (now === null || now.pid !== listed.pid || now.startedAt !== listed.startedAt) continue;
    try {
      kill(listed.pid, signal);
      signalled += 1;
    } catch {
      // It ended between the check and the signal, or the guard refused it.
    }
  }
  return signalled;
}

/**
 * Ends every process that carries the turn's marker: SIGTERM, then, after `graceMs`, SIGKILL to any still there. What a
 * turn's Stop, its deadline, the sweep after it and the restart check run (§7.4). Gives back how many were still there
 * for the second signal. Never throws.
 */
export async function endMarked(marker: string, graceMs: number, options: MarkedOptions = {}): Promise<number> {
  const first = await signalMarked(marker, 'SIGTERM', options);
  if (first === 0) return 0;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, graceMs)));
  return signalMarked(marker, 'SIGKILL', options);
}

/** How a native turn's watchdog (`native-turn-watchdog.ts`) says the turn ended: one JSON line on its fd 3. */
export type WatchdogEnd =
  | { readonly end: 'exited'; readonly code: number | null; readonly signal: string | null }
  | { readonly end: 'deadline' }
  | { readonly end: 'not-started' };

/** The exit codes the watchdog ends with, so a service that missed its line still knows. */
export const WATCHDOG_EXIT: Readonly<{ deadline: 124; parentGone: 125; notStarted: 126; usage: 2 }> = Object.freeze({
  deadline: 124,
  parentGone: 125,
  notStarted: 126,
  usage: 2,
} as const);

/** A record's file read, if it is a small regular file of this user's: else null. */
async function readRecord(path: string, pid: number): Promise<RunGroupRecordV1 | null> {
  try {
    const found = await lstat(path);
    if (!found.isFile() || found.size > RECORD_MAX_BYTES) return null;
    if (typeof process.getuid === 'function' && found.uid !== process.getuid()) return null;
    return recordOf(await readFile(path, 'utf8'), pid);
  } catch {
    return null;
  }
}
