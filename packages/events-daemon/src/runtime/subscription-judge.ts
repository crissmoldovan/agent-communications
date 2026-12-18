import { type ChildProcess, execFile, spawn } from 'node:child_process';
import type { Stats } from 'node:fs';
import { chmod, lstat, mkdir, readdir, readlink, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { signalChildGroup } from '@agentcomms/core';
import { CLAUDE_CLI_CANDIDATES } from '../domain/claude-cli.ts';
import { type JudgeSubscriptionRoute, subscriptionRouteOfJudge } from '../domain/judge-routes.ts';
import { SUBSCRIPTION_PEOPLE_FOLDER, subscriptionPeopleMatchArgs } from '../domain/people-match.ts';
import {
  SUBSCRIPTION_ANALYSE_DEADLINE_MS,
  SUBSCRIPTION_ANALYSE_MAX_OUTPUT_BYTES,
  subscriptionAnalyseArgs,
  subscriptionAnalyseFolder,
} from '../domain/subscription-analyse.ts';
import {
  CLAUDE_JUDGE_FLAGS,
  CodexSubscriptionStream,
  programVersionChecked,
  programVersionSaid,
  readClaudeSubscriptionOutput,
  SUBSCRIPTION_JUDGE_MAX_OUTPUT_BYTES,
  type SubscriptionJudgeRefusalCode,
  type SubscriptionJudgeResult,
  type SubscriptionProgram,
  type SubscriptionRunResult,
  subscriptionArgs,
  subscriptionEnv,
  subscriptionJudgementOf,
  subscriptionJudgePrompt,
} from '../domain/subscription-judge.ts';
import { ImmutableVersions } from '../domain/versions.ts';
import { SUBSCRIPTION_DISCOVER_FOLDER, subscriptionWorkflowDiscoverArgs } from '../domain/workflow-discover.ts';
import { SUBSCRIPTION_WRITEUP_FOLDER, subscriptionWorkflowWriteupArgs } from '../domain/workflow-discover-writeup.ts';
import { JUDGE_MAX_REQUEST_BYTES } from './judge-adapters.ts';
import { trackRunGroup } from './run-groups.ts';

/*
 * The runtime half of judging on the person's own subscription (owner decision 2026-11-18; the flags, environment,
 * prompt and answers are pinned in `domain/subscription-judge.ts`). One run is one judgement:
 *
 * 1. **The program** is found as the app finds it for a sign-in (`apps/desktop/src-tauri/src/ai_sign_in.rs`): in each
 *    absolute folder of `PATH`, then in fixed places (Claude Describe it's own, `CLAUDE_CLI_CANDIDATES`; Codex's
 *    `CODEX_CLI_CANDIDATES`), passing over a folder that is temporary or that another user could change, and taking the
 *    first runnable file. That one must then hold all the way down: every link it is reached through followed, and every
 *    folder from `/` to each link and to the file itself yours or root's and writable by neither group nor others (a
 *    sticky folder above excepted, as `/tmp` is, since there no one may rename what is not theirs; never the folder that
 *    holds it), the file too, and no folder holding it temporary; and no access-control entry on any of them may let
 *    anyone but the person or root write it (security review of 2026-11-18, LOW 5: the mode bits alone do not say).
 *    On macOS only, a folder or file the admin group may write (others never) is taken when nobody but the person and
 *    root can be in that group (`groupClosed`, asked afresh for each check): Homebrew leaves `/opt/homebrew/bin` and
 *    `/opt/homebrew/Caskroom` writable by `admin`, and where only the person and root are admins that lets no one else
 *    change them (owner's question, 2026-11-19; security review the same day). The app holds a sign-in to the same rule.
 *    Otherwise it is refused, and nothing runs. It is run at its real path, and only once it has said a version its
 *    flags were read from (`--version`, which signs in to nothing; MED 2).
 * 2. **The folder**: one fixed folder of the event service's own (`<state>/events/subscription-judge`, `0700`), emptied
 *    before and after each run, its working folder and its `TMPDIR`; runs that use it take turns (LOW 4: a new folder
 *    each time would add a project to the program's own records every judgement). Analyse on a subscription runs the
 *    same way, in fixed folders of its own (`subscription-analyse.ts`), people match in one (`people-match.ts`),
 *    Discover workflows in one (`workflow-discover.ts`) and its write-up in one (`workflow-discover-writeup.ts`).
 * 3. **The gate**: the judgement's reservation enters its I/O synchronously just before the program starts
 *    (`beforeStart`), and is checked again just before the message is written (`beforeWrite`).
 * 4. **The run**: `spawn` with no shell, in its own process group, its environment only what the sign-in needs, the
 *    message on stdin, its standard error discarded unread, its output capped, and a deadline. Any end before an answer
 *    — the deadline, a gate that refuses, an output too large, a Codex item that is a tool — ends its whole group. The
 *    group is written down while it runs (`run-groups.ts`), so the next start of an event service killed mid-run stops
 *    what it left (LOW 6).
 * 5. **The answer**: parsed as `domain/subscription-judge.ts` reads it; anything else is a failed judgement, never a
 *    probability and never an action. Nothing of what it was sent or said is logged or kept.
 */

/** Where `codex` is looked for after `PATH`: the home's own install, then Homebrew's and the system's. */
export const CODEX_CLI_CANDIDATES: readonly string[] = Object.freeze([
  '~/.local/bin/codex',
  '/opt/homebrew/bin/codex',
  '/usr/local/bin/codex',
]);

/** How long one judgement may run, from the program's start: a cold start, a sign-in refresh and a reasoning model. */
export const SUBSCRIPTION_JUDGE_DEADLINE_MS = 90_000;
/** How long the group has to end on SIGTERM before it is killed. */
const KILL_GRACE_MS = 1_000;
/** How many links a program may be reached through. */
const MAX_LINKS = 16;
/** How long a program may take to say its version, and the most of it that is read. */
const VERSION_TIMEOUT_MS = 15_000;
const VERSION_MAX_BYTES = 4_096;
/** The run's one folder, under the event service's own folder. */
export const SUBSCRIPTION_JUDGE_FOLDER = 'subscription-judge';

/** The system's temporary folders, where anyone may put a file: no program is taken from one. */
export function temporaryFolders(): readonly string[] {
  return ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', '/var/folders', '/private/var/folders', tmpdir()];
}

/** Where a program is looked for, and who may own what leads to it. */
export interface ProgramPlaces {
  /** `PATH` and `HOME`, as this process has them. */
  readonly env: NodeJS.ProcessEnv;
  /** This process's user: a folder or file is trusted when it is theirs or root's. */
  readonly uid: number;
  /** Folders no program is taken from, however it is reached. */
  readonly temporary: readonly string[];
  /** The fixed places after `PATH`, `~/` the home. */
  readonly candidates: readonly string[];
  /** This process's user's name, whose own access-control entries may grant writing; defaults to the system's. */
  readonly user?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  /** Asks the system who may be in a group (macOS): its own programs, unless a test says otherwise. */
  readonly directory?: Directory | undefined;
  /** The one group whose writing may be taken: macOS's `admin` (80), unless a test says otherwise. */
  readonly adminGroup?: AdminGroup | undefined;
}

/**
 * What the system's own programs say of who may be in a group (macOS), asked by their absolute paths. Injected, so no
 * test asks the real directory. Each rejects when its program could not be run, did not end in time, said too much or
 * did not exit 0.
 */
export interface Directory {
  /** `/usr/bin/dscl` with `args`: what it printed, and a `-plist` read given back as JSON (`/usr/bin/plutil`). */
  readonly dscl: (args: readonly string[]) => Promise<string>;
  /** `/usr/bin/dsmemberutil` with `args`: what it printed. opendirectoryd, which it asks, decides who is a member. */
  readonly dsmemberutil: (args: readonly string[]) => Promise<string>;
}

/** How long one of the system's programs has to answer, and the most of its answer that is read. */
const SYSTEM_TOOL_TIMEOUT_MS = 2_000;
const SYSTEM_TOOL_MAX_BYTES = 4_194_304;

/**
 * Runs one of the system's own programs by its absolute path: no shell, nothing of this process's environment but a
 * fixed `PATH` and `LC_ALL`, `input` on its stdin, a short deadline, its output capped, and only an exit of 0 read.
 */
function systemTool(
  program: '/usr/bin/dscl' | '/usr/bin/dsmemberutil' | '/usr/bin/plutil',
  args: readonly string[],
  input = '',
): Promise<string> {
  return new Promise((done, fail) => {
    const child = execFile(
      program,
      [...args],
      {
        env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
        timeout: SYSTEM_TOOL_TIMEOUT_MS,
        killSignal: 'SIGKILL',
        maxBuffer: SYSTEM_TOOL_MAX_BYTES,
        encoding: 'utf8',
        shell: false,
      },
      (error, stdout) => {
        if (error === null && typeof stdout === 'string') done(stdout);
        else fail(error ?? new Error(`${program} said nothing`));
      },
    );
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(input);
  });
}

/** This Mac's own directory, asked through `dscl`, `plutil` and `dsmemberutil`. */
export const SYSTEM_DIRECTORY: Directory = Object.freeze({
  dscl: async (args: readonly string[]) => {
    const printed = await systemTool('/usr/bin/dscl', args);
    return args[0] === '-plist'
      ? systemTool('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], printed)
      : printed;
  },
  dsmemberutil: (args: readonly string[]) => systemTool('/usr/bin/dsmemberutil', args),
});

/** One record as a `dscl -plist` read gives it: each attribute's values, by its name after `dsAttrTypeStandard:`. */
type DirectoryRecord = ReadonlyMap<string, readonly string[]>;

const STANDARD_ATTRIBUTE = 'dsAttrTypeStandard:';

const plainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

/**
 * A `dscl -plist` read, as JSON, held to its shape: one record (`list` false) or a list of them, each attribute one of
 * `allowed` under its `dsAttrTypeStandard:` key and an array of strings. Anything else is null.
 */
export function directoryRecords(
  json: string,
  allowed: readonly string[],
  list: boolean,
): readonly DirectoryRecord[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  const items: readonly unknown[] | null = list
    ? Array.isArray(parsed)
      ? parsed
      : null
    : plainObject(parsed)
      ? [parsed]
      : null;
  if (items === null) return null;
  const records: DirectoryRecord[] = [];
  for (const item of items) {
    if (!plainObject(item)) return null;
    const record = new Map<string, readonly string[]>();
    for (const [key, values] of Object.entries(item)) {
      const name = key.startsWith(STANDARD_ATTRIBUTE) ? key.slice(STANDARD_ATTRIBUTE.length) : '';
      if (!allowed.includes(name)) return null;
      if (!Array.isArray(values) || !values.every((value) => typeof value === 'string')) return null;
      record.set(name, Object.freeze([...values]));
    }
    records.push(record);
  }
  return records;
}

/**
 * `dscl /Search -search /Groups PrimaryGroupID <id>`'s text, which has no `-plist` form: each record's name and the
 * values it matched, or null when it reads otherwise.
 */
export function searchRecords(
  text: string,
): readonly { readonly name: string; readonly values: readonly string[] }[] | null {
  const record = /([^\t\n]+)\t\tPrimaryGroupID = \(\n((?: {4}[^\n]*\n)*)\)\n/uy;
  const found: { name: string; values: string[] }[] = [];
  for (let at = 0; at < text.length; at = record.lastIndex) {
    record.lastIndex = at;
    const match = record.exec(text);
    if (match === null) return null;
    const lines = (match[2] ?? '').split('\n').filter((line) => line !== '');
    found.push({ name: match[1] ?? '', values: lines.map((line) => line.slice(4)) });
  }
  return found;
}

/** The admin group, by its id and name: Homebrew leaves its folders writable by it; no other group's writing is taken. */
export interface AdminGroup {
  readonly gid: number;
  readonly name: string;
}

/** macOS's own admin group. */
export const MAC_ADMIN_GROUP: AdminGroup = Object.freeze({ gid: 80, name: 'admin' });
/** Accounts opendirectoryd is always asked about, besides every one from 500 up: nobody, _www and daemon. */
const ALWAYS_ASKED: readonly number[] = Object.freeze([-2, 70, 1]);
const NOT_A_MEMBER = 'user is not a member of the group';
const GENERATED_UID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/u;
const SHORT_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/u;

/** The one whole number in `values`, or null. */
function wholeNumber(values: readonly string[] | undefined): number | null {
  const [value, ...more] = values ?? [];
  return value !== undefined && more.length === 0 && /^-?[0-9]{1,10}$/u.test(value) ? Number(value) : null;
}

const exactly = (values: readonly string[] | undefined, expected: readonly string[]): boolean =>
  values !== undefined && values.length === expected.length && values.every((value, at) => value === expected[at]);

/** The person a check is for: this process's user, by id, and their short name from the account database. */
export interface Person {
  readonly uid: number;
  readonly name: string;
}

/**
 * Whether nobody but `person` and root can be in group `gid`, asked afresh of the directory. All must hold, or it is not
 * closed (security review of 2026-11-19):
 *
 * - it is the admin group (`admin`, 80): the one Homebrew needs, and one whose members are listed, unlike everyone or
 *   localaccounts, whose records list nobody though every account is in them (HIGH 1);
 * - the search path is this Mac's own directory alone (`/Local/Default`): a network one could hold admins it never lists
 *   (MED 2);
 * - exactly one group has that id, and it is `admin`, whose record says that id again (MED 2);
 * - it holds no other group (`NestedGroups`), no one can join it with a password (`Password` absent or `*`: else
 *   `newgrp` lets anyone in; LOW 5), `GroupMembership` names no one but the person and root, and `GroupMembers` holds no
 *   GeneratedUID but the person's and root's, each as opendirectoryd gives it for their id (LOW 7);
 * - no account but the person's and root's has it as its primary group;
 * - opendirectoryd counts none of nobody, _www, daemon, nor any other account from 500 up, as a member (HIGH 1).
 *
 * Any read that fails, times out, cannot be parsed or holds an attribute it was not asked for is not closed. An admin
 * taken out of the group keeps its id in the processes they started until they log out: nothing here looks for those.
 */
export async function groupClosed(
  gid: number,
  person: Person,
  directory: Directory,
  admin: AdminGroup = MAC_ADMIN_GROUP,
): Promise<boolean> {
  if (gid !== admin.gid || !Number.isSafeInteger(gid) || gid < 0 || !SHORT_NAME.test(admin.name)) return false;
  if (!Number.isSafeInteger(person.uid) || person.uid < 0 || !SHORT_NAME.test(person.name)) return false;
  try {
    const [path] =
      directoryRecords(
        await directory.dscl(['-plist', '/Search', '-read', '/', 'CSPSearchPath']),
        ['CSPSearchPath'],
        false,
      ) ?? [];
    if (!exactly(path?.get('CSPSearchPath'), ['/Local/Default'])) return false;
    const found = searchRecords(await directory.dscl(['/Search', '-search', '/Groups', 'PrimaryGroupID', String(gid)]));
    const [only, ...more] = found ?? [];
    if (only === undefined || more.length > 0 || only.name !== admin.name || !exactly(only.values, [String(gid)]))
      return false;
    const attributes = ['GroupMembership', 'GroupMembers', 'NestedGroups', 'PrimaryGroupID', 'Password'];
    const [group] =
      directoryRecords(
        await directory.dscl(['-plist', '/Search', '-read', `/Groups/${admin.name}`, ...attributes]),
        attributes,
        false,
      ) ?? [];
    if (group === undefined || !exactly(group.get('PrimaryGroupID'), [String(gid)])) return false;
    if ((group.get('NestedGroups') ?? []).length > 0) return false;
    const password = group.get('Password');
    if (password !== undefined && !exactly(password, ['*'])) return false;
    const yourId = (await directory.dsmemberutil(['getuuid', '-u', String(person.uid)])).trim();
    const rootId = (await directory.dsmemberutil(['getuuid', '-u', '0'])).trim();
    if (!GENERATED_UID.test(yourId) || !GENERATED_UID.test(rootId)) return false;
    if ((group.get('GroupMembership') ?? []).some((name) => name !== person.name && name !== 'root')) return false;
    if ((group.get('GroupMembers') ?? []).some((id) => id !== yourId && id !== rootId)) return false;
    const users = directoryRecords(
      await directory.dscl(['-plist', '/Local/Default', '-readall', '/Users', 'UniqueID', 'PrimaryGroupID']),
      ['RecordName', 'UniqueID', 'PrimaryGroupID'],
      true,
    );
    if (users === null) return false;
    const asked = new Set(ALWAYS_ASKED);
    for (const user of users) {
      const uid = wholeNumber(user.get('UniqueID'));
      const primary = user.has('PrimaryGroupID') ? wholeNumber(user.get('PrimaryGroupID')) : undefined;
      if (uid === null || primary === null) return false;
      if (uid === person.uid || uid === 0) continue;
      if (primary === gid) return false;
      if (uid >= 500) asked.add(uid);
    }
    asked.delete(person.uid);
    asked.delete(0);
    for (const uid of asked) {
      const said = await directory.dsmemberutil(['checkmembership', '-u', String(uid), '-g', String(gid)]);
      if (said.trim() !== NOT_A_MEMBER) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * How one check judges a folder or file that its group may write: whether that group is closed, each group asked once
 * per check and never kept past it; or null, where a group that may write is never taken (anywhere but macOS).
 */
type GroupWrite = ((gid: number) => Promise<boolean>) | null;

function groupWriteOf(places: ProgramPlaces): GroupWrite {
  if ((places.platform ?? process.platform) !== 'darwin') return null;
  const directory = places.directory ?? SYSTEM_DIRECTORY;
  const admin = places.adminGroup ?? MAC_ADMIN_GROUP;
  let person: Person;
  try {
    person = { uid: places.uid, name: places.user ?? userInfo().username };
  } catch {
    return null;
  }
  const asked = new Map<number, Promise<boolean>>();
  return (gid) => {
    let closed = asked.get(gid);
    if (closed === undefined) {
      closed = groupClosed(gid, person, directory, admin).catch(() => false);
      asked.set(gid, closed);
    }
    return closed;
  };
}

/**
 * Whether a folder's or file's mode lets nobody but its owner change it: never when others may write it; when its group
 * may, only where `groupWrite` says that group is closed.
 */
async function writableByOwnerAlone(found: Stats, groupWrite: GroupWrite): Promise<boolean> {
  if ((found.mode & 0o002) !== 0) return false;
  if ((found.mode & 0o020) === 0) return true;
  return groupWrite !== null && (await groupWrite(found.gid));
}

/** What an access-control entry lets someone change, on a folder or a file: any of these is writing. */
const ACL_WRITES: ReadonlySet<string> = new Set([
  'write',
  'append',
  'add_file',
  'add_subdirectory',
  'delete',
  'delete_child',
  'writeattr',
  'writeextattr',
  'writesecurity',
  'chown',
]);

/**
 * Whether no access-control entry on any of `paths` lets anyone but the person or root write it (LOW 5). On macOS each
 * entry is read from `/bin/ls -led`: an `allow` entry for any other user or for any group that grants a writing right
 * refuses; `deny` entries only take away. Elsewhere `/bin/ls -ld` marks a path that has entries with `+`, and any such
 * path refuses, as its entries are not read here. A listing that cannot be read refuses too.
 */
export function aclsClosed(
  paths: readonly string[],
  options: { readonly user: string; readonly platform: NodeJS.Platform },
): Promise<boolean> {
  if (paths.length === 0) return Promise.resolve(true);
  const mac = options.platform === 'darwin';
  return new Promise((done) => {
    execFile(
      '/bin/ls',
      [mac ? '-led' : '-ld', '--', ...paths],
      { env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, timeout: 10_000, maxBuffer: 1_048_576, encoding: 'utf8' },
      (error, stdout) => {
        if (error !== null || typeof stdout !== 'string') {
          done(false);
          return;
        }
        const mine = new Set([`user:${options.user}`, 'user:root']);
        for (const line of stdout.split('\n')) {
          if (line.trim() === '') continue;
          const entry = /^\s*\d+:\s+(\S+)\s+(?:inherited\s+)?(allow|deny)\s+(\S+)/u.exec(line);
          if (entry !== null) {
            if (!mac) {
              done(false);
              return;
            }
            const [, who, kind, rights] = entry;
            if (
              kind === 'allow' &&
              !mine.has(who ?? '') &&
              (rights ?? '').split(',').some((right) => ACL_WRITES.has(right))
            ) {
              done(false);
              return;
            }
            continue;
          }
          const mode = /^[-dlbcps][-rwxsStT]{9}([+@]?)/u.exec(line);
          if (mode === null) {
            done(false);
            return;
          }
          if (!mac && mode[1] === '+') {
            done(false);
            return;
          }
        }
        done(true);
      },
    );
  });
}

/**
 * Whether a real folder, and every folder above it, is a real folder that is yours or root's, and that neither group
 * nor others may write. A folder above may be writable by others only when it is sticky (as `/tmp` is, root's): there
 * no one may rename or remove what is not theirs, so it still leads only to the folder that is yours or root's below
 * it. The folder itself is never: anyone who could write it could put a program there. One its group may write, and
 * others not, is taken where `groupWrite` says that group is closed (macOS).
 */
async function closedAllTheWay(
  folder: string,
  uid: number,
  groupWrite: GroupWrite,
  seen?: Set<string>,
): Promise<boolean> {
  if (!isAbsolute(folder)) return false;
  const parts = folder.split(sep).filter((part) => part !== '');
  for (let depth = 0; depth <= parts.length; depth += 1) {
    const at = `${sep}${parts.slice(0, depth).join(sep)}`;
    seen?.add(at);
    let found: Stats;
    try {
      found = await lstat(at);
    } catch {
      return false;
    }
    if (!found.isDirectory() || found.isSymbolicLink()) return false;
    if (found.uid !== uid && found.uid !== 0) return false;
    const writable = (found.mode & 0o022) !== 0;
    const sticky = (found.mode & 0o1000) !== 0;
    if (writable && depth < parts.length && sticky) continue;
    if (!(await writableByOwnerAlone(found, groupWrite))) return false;
  }
  return true;
}

/** Whether a real folder is one of the temporary ones, or inside one, compared by real paths. */
async function temporary(folder: string, roots: readonly string[]): Promise<boolean> {
  for (const root of roots) {
    const real = await realpath(root).catch(() => root);
    for (const candidate of new Set([root, real]))
      if (folder === candidate || folder.startsWith(candidate.endsWith(sep) ? candidate : `${candidate}${sep}`))
        return true;
  }
  return false;
}

/** The real path of a folder a program may be taken from, or null; every folder it read, into `seen`. */
async function trustedFolder(
  folder: string,
  places: ProgramPlaces,
  groupWrite: GroupWrite,
  seen?: Set<string>,
): Promise<string | null> {
  if (!isAbsolute(folder)) return null;
  let real: string;
  try {
    real = await realpath(folder);
  } catch {
    return null;
  }
  if (await temporary(real, places.temporary)) return null;
  return (await closedAllTheWay(real, places.uid, groupWrite, seen)) ? real : null;
}

/** Whether a path, its links followed, is a file someone may run. */
async function runnable(path: string): Promise<boolean> {
  try {
    const found = await stat(path);
    return found.isFile() && (found.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/**
 * The real path of the program reached by `path`, with every link followed and every folder each is in held to the
 * trusted-folder rule, the file itself yours or root's, writable by neither group nor others (its group only when that
 * group is closed, on macOS), and runnable; or null.
 */
export function checkedProgram(path: string, places: ProgramPlaces): Promise<string | null> {
  return checkedProgramWith(path, places, groupWriteOf(places));
}

async function checkedProgramWith(path: string, places: ProgramPlaces, groupWrite: GroupWrite): Promise<string | null> {
  const seen = new Set<string>();
  let current = path;
  for (let links = 0; links <= MAX_LINKS; links += 1) {
    const folder = await trustedFolder(dirname(current), places, groupWrite, seen);
    if (folder === null) return null;
    const at = join(folder, basename(current));
    let found: Stats;
    try {
      found = await lstat(at);
    } catch {
      return null;
    }
    if (found.isSymbolicLink()) {
      let target: string;
      try {
        target = await readlink(at);
      } catch {
        return null;
      }
      current = resolve(folder, target);
      continue;
    }
    if (!found.isFile()) return null;
    if (found.uid !== places.uid && found.uid !== 0) return null;
    if ((found.mode & 0o111) === 0 || !(await writableByOwnerAlone(found, groupWrite))) return null;
    // Every folder it was reached through, and the file: no access-control entry may let another write them.
    const closed = await aclsClosed([...seen, at], {
      user: places.user ?? userInfo().username,
      platform: places.platform ?? process.platform,
    });
    return closed ? at : null;
  }
  return null;
}

/** A program found: the real path it runs at, and the trusted folder it was found in, which its `PATH` names. */
export interface FoundProgram {
  readonly program: string;
  readonly folder: string;
}

/**
 * `claude` or `codex`, found as the app finds it: the first runnable file of that name in an absolute, trusted folder of
 * `PATH`, then of the fixed places, the home's only when there is an absolute home. That one is then checked all the way
 * down (`checkedProgram`); one that fails is refused rather than passed over, as the app refuses it. Null when there is
 * none, or it is refused.
 */
/** Where `name` is looked for, in order: each absolute folder of `PATH`, then the fixed places, `~/` the home. */
function programCandidates(name: JudgeSubscriptionRoute['program'], places: ProgramPlaces): readonly string[] {
  const home = typeof places.env.HOME === 'string' && isAbsolute(places.env.HOME) ? places.env.HOME : null;
  const folders = (places.env.PATH ?? '').split(delimiter).filter((folder) => folder !== '' && isAbsolute(folder));
  return [
    ...folders.map((folder) => join(folder, name)),
    ...places.candidates.flatMap((candidate) =>
      candidate.startsWith('~/') ? (home === null ? [] : [join(home, candidate.slice(2))]) : [candidate],
    ),
  ];
}

/**
 * Whether a program of that name is in any place it is looked for, trusted or not: so a program refused as not where
 * it may be trusted can be told from one not there at all, in the person's words (native sessions design 2026-11-21
 * §9.4). Nothing is run, and nothing found here is ever run: only `findSubscriptionProgram`'s answer is.
 */
export async function subscriptionProgramPresent(
  name: JudgeSubscriptionRoute['program'],
  places: ProgramPlaces,
): Promise<boolean> {
  for (const candidate of programCandidates(name, places))
    if (basename(candidate) === name && (await runnable(candidate))) return true;
  return false;
}

export async function findSubscriptionProgram(
  name: JudgeSubscriptionRoute['program'],
  places: ProgramPlaces,
): Promise<FoundProgram | null> {
  const candidates = programCandidates(name, places);
  // Who is in a group is read for this look alone: the next judgement reads it again.
  const groupWrite = groupWriteOf(places);
  for (const candidate of candidates) {
    if (basename(candidate) !== name) continue;
    const folder = await trustedFolder(dirname(candidate), places, groupWrite);
    if (folder === null || !(await runnable(candidate))) continue;
    const program = await checkedProgramWith(candidate, places, groupWrite);
    return program === null ? null : { program, folder };
  }
  return null;
}

/** What a judgement's call gives: the judge, the fields in their envelope, the question and the rule's limits. */
export interface SubscriptionJudgeCall {
  readonly judge: {
    readonly kind: unknown;
    readonly provider?: unknown;
    readonly model?: unknown;
    readonly endpoint?: unknown;
  };
  readonly state: string;
  readonly instructions: string;
  readonly maxInputTokens: number;
  readonly maxOutputTokens: number;
}

/** A judgement ready to run: its route, and the exact bytes the program reads, which the reservation estimates. */
export interface PreparedSubscriptionJudgement {
  readonly route: JudgeSubscriptionRoute;
  readonly request: Buffer;
}

const positive = (value: number): boolean => Number.isSafeInteger(value) && value > 0;

/**
 * A judgement's request, before any reservation: the stdin bytes, bounded as a hosted request is — no larger than any
 * judge request may be, and within the rule's own input ceiling. A judge that is no subscription route's is refused.
 */
export function prepareSubscriptionJudgement(
  call: SubscriptionJudgeCall,
): PreparedSubscriptionJudgement | Extract<SubscriptionJudgeResult, { readonly kind: 'refused' }> {
  const route = subscriptionRouteOfJudge(call.judge);
  if (route === undefined) return { kind: 'refused', code: 'PROGRAM_UNAVAILABLE', preIo: true };
  if (!positive(call.maxInputTokens) || !positive(call.maxOutputTokens))
    return { kind: 'refused', code: 'MALFORMED_RESPONSE', preIo: true };
  if (call.state.length === 0 || call.instructions.length === 0)
    return { kind: 'refused', code: 'MALFORMED_RESPONSE', preIo: true };
  const request = Buffer.from(subscriptionJudgePrompt({ state: call.state, instructions: call.instructions }), 'utf8');
  if (request.byteLength > JUDGE_MAX_REQUEST_BYTES) return { kind: 'refused', code: 'REQUEST_TOO_LARGE', preIo: true };
  if (request.byteLength > call.maxInputTokens)
    return { kind: 'refused', code: 'INPUT_TOKEN_LIMIT_EXCEEDED', preIo: true };
  return { route, request };
}

/**
 * `prepareSubscriptionJudgement`, under this database's authority: refused unless the active decision-model enablement
 * covers the person's own subscriptions (security review of 2026-11-18, item 3). A judgement's reservation is bound to
 * that enablement's version, so one replaced while it waits is refused at its gate.
 */
export function prepareSubscriptionJudgementHere(
  call: SubscriptionJudgeCall,
  database: DatabaseSync,
): PreparedSubscriptionJudgement | Extract<SubscriptionJudgeResult, { readonly kind: 'refused' }> {
  if (!new ImmutableVersions(database).subscriptionJudgingEnabled())
    return { kind: 'refused', code: 'SUBSCRIPTIONS_NOT_ENABLED', preIo: true };
  return prepareSubscriptionJudgement(call);
}

/** The judgement's two synchronous gates, each beside the action it guards; either refuses by throwing. */
export interface SubscriptionJudgeHooks {
  /** Just before the program starts: the reservation enters its I/O here. */
  readonly beforeStart: () => void;
  /** Just before the message is written to it: the authority is read again. */
  readonly beforeWrite: () => void;
}

export interface SubscriptionJudgeRunnerOptions {
  /** This process's environment: where `PATH` and `HOME` are read from. Nothing else of it reaches the program. */
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly uid?: number | undefined;
  readonly temporary?: readonly string[] | undefined;
  readonly deadlineMs?: number | undefined;
  readonly versionTimeoutMs?: number | undefined;
  readonly user?: string | undefined;
  /** The fixed places after `PATH`, per program; Describe it's and Codex's own unless a test says otherwise. */
  readonly candidates?: Readonly<Record<JudgeSubscriptionRoute['program'], readonly string[]>> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  /** Asks the system who may be in a group (macOS): its own programs, unless a test says otherwise. */
  readonly directory?: Directory | undefined;
  /** The one group whose writing may be taken: macOS's `admin` (80), unless a test says otherwise. */
  readonly adminGroup?: AdminGroup | undefined;
}

/** The runner's options, for any job that runs on a subscription. */
export type SubscriptionRunnerOptions = SubscriptionJudgeRunnerOptions;

/** A run folder's name: a fixed word of the job's, never anything a message, a rule or the person chose. */
const RUN_FOLDER_NAME = /^subscription-[a-z0-9-]{1,48}$/u;

/** The jobs that run on a subscription: closed, so no caller can bring its own flags, folder or limits. */
export type SubscriptionJob = 'judge' | 'analyse' | 'people' | 'discover' | 'writeup';

/** What the runner fixes for each job itself (security review of 43e51afb, LOW 2): its folder, flags, cap and deadline. */
interface JobRun {
  readonly folder: string;
  readonly args: (folder: string) => readonly string[];
  readonly maxOutputBytes: number;
  /** Its own deadline, when shorter than the runner's. */
  readonly deadlineMs: number | undefined;
}

/**
 * The job's fixed run for `program` (and, for Analyse, its part's slot), or null when the job or slot is none. People
 * match takes no slot: it is one run.
 */
function jobRun(spec: SubscriptionRun): JobRun | null {
  const program = spec.program;
  if (program !== 'claude' && program !== 'codex') return null;
  if (spec.job === 'judge')
    return {
      folder: SUBSCRIPTION_JUDGE_FOLDER,
      // `subscriptionJudgeArgs`'s exact arguments: Claude's judging flags, or Codex's with its folder and stdin.
      args: (folder) => subscriptionArgs(program, CLAUDE_JUDGE_FLAGS, folder),
      maxOutputBytes: SUBSCRIPTION_JUDGE_MAX_OUTPUT_BYTES,
      deadlineMs: undefined,
    };
  if (spec.job === 'analyse') {
    let folder: string;
    try {
      folder = subscriptionAnalyseFolder(spec.slot ?? Number.NaN);
    } catch {
      return null;
    }
    return {
      folder,
      args: (at) => subscriptionAnalyseArgs(program, at),
      maxOutputBytes: SUBSCRIPTION_ANALYSE_MAX_OUTPUT_BYTES,
      deadlineMs: SUBSCRIPTION_ANALYSE_DEADLINE_MS,
    };
  }
  // People match (discover people design §6): one run, as Analyse's part runs, in its own folder; the runner's own
  // deadline, a judgement's, since it is one call rather than parts within the app's wait.
  if (spec.job === 'people')
    return {
      folder: SUBSCRIPTION_PEOPLE_FOLDER,
      args: (at) => subscriptionPeopleMatchArgs(program, at),
      maxOutputBytes: SUBSCRIPTION_ANALYSE_MAX_OUTPUT_BYTES,
      deadlineMs: undefined,
    };
  // Discover workflows (discover workflows design §5): one run for one group, as people match's, in its own folder and
  // with the runner's own deadline (90 s on a subscription).
  if (spec.job === 'discover')
    return {
      folder: SUBSCRIPTION_DISCOVER_FOLDER,
      args: (at) => subscriptionWorkflowDiscoverArgs(program, at),
      maxOutputBytes: SUBSCRIPTION_ANALYSE_MAX_OUTPUT_BYTES,
      deadlineMs: undefined,
    };
  // The write-up of one finding (discover hand-over design §4): one run, as Discover's, in a folder of its own.
  if (spec.job === 'writeup')
    return {
      folder: SUBSCRIPTION_WRITEUP_FOLDER,
      args: (at) => subscriptionWorkflowWriteupArgs(program, at),
      maxOutputBytes: SUBSCRIPTION_ANALYSE_MAX_OUTPUT_BYTES,
      deadlineMs: undefined,
    };
  return null;
}

/** A cap or a deadline: a positive safe integer, or it is refused, never read as no limit. */
const positiveCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

/**
 * One run of a signed-in program for one job (a judgement, one part of an Analyse). The job is a closed word, and the
 * runner builds everything else from it — the folder, the flags, the output cap and the deadline — from the domain's
 * constants: the caller brings only which program, which part, and the stdin bytes.
 */
export interface SubscriptionRun {
  readonly job: SubscriptionJob;
  readonly program: SubscriptionProgram;
  /** For Analyse, the part's slot: its fixed folder (`subscription-analyse-<slot + 1>`). */
  readonly slot?: number | undefined;
  /** The exact bytes it reads on stdin. */
  readonly request: Buffer;
  /** The person who asked going away: a run not started never starts, and one running ends as at its deadline. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * A run's two gates, each beside the action it guards; either refuses by throwing, or by rejecting. Judging's are
 * synchronous, and are run with nothing between them and the action; a gate that must read the person's settings again
 * (Analyse's) may return a promise, and the action waits for it.
 */
export interface SubscriptionRunHooks {
  readonly beforeStart: () => void | Promise<void>;
  readonly beforeWrite: () => void | Promise<void>;
}

/**
 * Ends `child`'s whole process group, and only while `child` itself has not been reaped: after that its pid, the group's
 * id, may be another process's (as `claude-cli.ts`'s `killGroup`). Through core's guarded `signalChildGroup`, which
 * also refuses a pid that is not one and this process's own group. Never throws.
 */
function killGroup(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
  signalChildGroup(child, signal);
}

/** Where a judgement runs: the event service's own folder (`EventPaths.root`), which holds the run's one folder. */
export interface SubscriptionJudgePlace {
  readonly root: string;
}

/** Empties a folder of everything in it, links as links; the folder itself stays. */
async function emptied(folder: string): Promise<void> {
  for (const name of await readdir(folder)) await rm(join(folder, name), { recursive: true, force: true });
}

/**
 * The run's one folder under `root`, made on first use: the person's alone (`0700`), a real folder rather than a link,
 * and emptied. Null when it is none of that, and nothing runs.
 */
async function runFolder(root: string, name: string, uid: number): Promise<string | null> {
  if (!isAbsolute(root) || !RUN_FOLDER_NAME.test(name)) return null;
  const folder = join(root, name);
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const found = await lstat(folder);
    if (!found.isDirectory() || found.isSymbolicLink() || found.uid !== uid) return null;
    if ((found.mode & 0o777) !== 0o700) await chmod(folder, 0o700);
    const real = await realpath(folder);
    await emptied(real);
    return real;
  } catch {
    return null;
  }
}

/**
 * Runs the signed-in programs, one run at a time in each run folder (LOW 4): a run waits for the one before it in its
 * folder to end, which its own deadline bounds. It keeps nothing of one between them. Every job finds, checks and runs
 * the program the same way; only the run (`SubscriptionRun`) and how its text is read are the job's.
 */
export class SubscriptionRunner {
  readonly #env: NodeJS.ProcessEnv;
  readonly #uid: number | undefined;
  readonly #temporary: readonly string[];
  readonly #deadlineMs: number;
  readonly #versionTimeoutMs: number;
  readonly #candidates: Readonly<Record<JudgeSubscriptionRoute['program'], readonly string[]>>;
  readonly #platform: NodeJS.Platform;
  readonly #user: string | undefined;
  readonly #directory: Directory | undefined;
  readonly #adminGroup: AdminGroup | undefined;
  /** The run under way in each run folder, which the next waits for. */
  readonly #turns = new Map<string, Promise<unknown>>();

  constructor(options: SubscriptionRunnerOptions = {}) {
    this.#env = options.env ?? process.env;
    this.#uid = options.uid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
    this.#temporary = options.temporary ?? temporaryFolders();
    this.#deadlineMs = options.deadlineMs ?? SUBSCRIPTION_JUDGE_DEADLINE_MS;
    this.#versionTimeoutMs = options.versionTimeoutMs ?? VERSION_TIMEOUT_MS;
    this.#candidates = options.candidates ?? { claude: CLAUDE_CLI_CANDIDATES, codex: CODEX_CLI_CANDIDATES };
    this.#platform = options.platform ?? process.platform;
    this.#user = options.user;
    this.#directory = options.directory;
    this.#adminGroup = options.adminGroup;
  }

  /** One run: the program found and checked, started past `beforeStart`, sent its stdin past `beforeWrite`, and read. */
  async run(
    spec: SubscriptionRun,
    hooks: SubscriptionRunHooks,
    place: SubscriptionJudgePlace,
  ): Promise<SubscriptionRunResult> {
    const unavailable: SubscriptionRunResult = { kind: 'refused', code: 'PROGRAM_UNAVAILABLE', preIo: true };
    // On macOS and Linux only: the ownership rules and the process group are POSIX's.
    if (this.#platform === 'win32' || this.#uid === undefined) return unavailable;
    if (typeof hooks?.beforeStart !== 'function' || typeof hooks.beforeWrite !== 'function')
      return { kind: 'refused', code: 'JUDGE_FENCE_REFUSED', preIo: true };
    if (typeof place?.root !== 'string' || !isAbsolute(place.root)) return unavailable;
    const job = jobRun(spec);
    if (job === null || !RUN_FOLDER_NAME.test(job.folder) || !Buffer.isBuffer(spec.request)) return unavailable;
    if (!positiveCount(job.maxOutputBytes) || (job.deadlineMs !== undefined && !positiveCount(job.deadlineMs)))
      return unavailable;
    const key = join(place.root, job.folder);
    const before = this.#turns.get(key) ?? Promise.resolve();
    const turn = before
      .catch(() => undefined)
      .then(() => this.#prepareAndRun(spec, job, hooks, place.root, this.#uid as number));
    this.#turns.set(key, turn);
    try {
      return await turn;
    } finally {
      if (this.#turns.get(key) === turn) this.#turns.delete(key);
    }
  }

  async #prepareAndRun(
    spec: SubscriptionRun,
    job: JobRun,
    hooks: SubscriptionRunHooks,
    root: string,
    uid: number,
  ): Promise<SubscriptionRunResult> {
    const unavailable: SubscriptionRunResult = { kind: 'refused', code: 'PROGRAM_UNAVAILABLE', preIo: true };
    // A caller gone while this run waited its turn starts nothing: no program is looked for or asked its version
    // (security review of 43e51afb, LOW 5).
    if (spec.signal?.aborted === true) return { kind: 'refused', code: 'PROGRAM_DEADLINE_EXCEEDED', preIo: true };
    const { program } = spec;
    const found = await findSubscriptionProgram(program, {
      env: this.#env,
      uid,
      temporary: this.#temporary,
      candidates: this.#candidates[program],
      user: this.#user,
      platform: this.#platform,
      directory: this.#directory,
      adminGroup: this.#adminGroup,
    });
    if (found === null) return unavailable;
    const folder = await runFolder(root, job.folder, uid);
    if (folder === null) return unavailable;
    try {
      const env = subscriptionEnv(program, { env: this.#env, programFolder: found.folder, folder });
      if (env === null) return unavailable;
      // Only a version these flags were read from: asked of the program itself, which signs in to nothing to say it.
      const version = await this.#version(found.program, env, folder);
      if (!programVersionChecked(program, programVersionSaid(program, version)))
        return { kind: 'refused', code: 'PROGRAM_VERSION_NOT_CHECKED', preIo: true };
      await emptied(folder);
      const args = job.args(folder);
      try {
        // Judging's gate is synchronous, so nothing comes between it and the start; a promise is waited for.
        const gate = hooks.beforeStart();
        if (gate instanceof Promise) await gate;
      } catch {
        return { kind: 'refused', code: 'JUDGE_FENCE_REFUSED', preIo: true };
      }
      return await this.#run(spec, job, found.program, args, env, folder, hooks, root);
    } finally {
      await emptied(folder).catch(() => undefined);
    }
  }

  /** What `<program> --version` printed, or an empty string when it said nothing in time; nothing on its stdin. */
  #version(program: string, env: Readonly<Record<string, string>>, folder: string): Promise<string> {
    return new Promise((done) => {
      const child = execFile(
        program,
        ['--version'],
        {
          cwd: folder,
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
    spec: SubscriptionRun,
    job: JobRun,
    program: string,
    args: readonly string[],
    env: Readonly<Record<string, string>>,
    folder: string,
    hooks: SubscriptionRunHooks,
    root: string,
  ): Promise<SubscriptionRunResult> {
    const { request, signal } = spec;
    return new Promise((done) => {
      let settled = false;
      let ending: SubscriptionJudgeRefusalCode | null = null;
      const timers: NodeJS.Timeout[] = [];
      let onGone: (() => void) | null = null;
      const finish = (result: SubscriptionRunResult) => {
        if (settled) return;
        settled = true;
        for (const timer of timers) clearTimeout(timer);
        if (onGone !== null) signal?.removeEventListener('abort', onGone);
        done(result);
      };
      let child: ChildProcess;
      try {
        child = spawn(program, [...args], {
          cwd: folder,
          env,
          stdio: ['pipe', 'pipe', 'ignore'],
          detached: true,
          shell: false,
          windowsHide: true,
        });
      } catch {
        finish({ kind: 'refused', code: 'PROGRAM_FAILED', preIo: false });
        return;
      }
      // Its group, written down while it runs and forgotten when it exits: what an event service killed mid-run leaves is
      // stopped at its next start, by this record (LOW 6). It never holds the run up.
      void trackRunGroup(root, child, [spec.program, basename(program)]);
      /** Ends the run early: the whole group, SIGTERM then SIGKILL, and then the refusal once it has closed. */
      const end = (code: SubscriptionJudgeRefusalCode) => {
        if (ending !== null || settled) return;
        ending = code;
        killGroup(child, 'SIGTERM');
        timers.push(setTimeout(() => killGroup(child, 'SIGKILL'), KILL_GRACE_MS));
        // A pipe a stray process still holds open never closes: past the grace, the run ends without it.
        timers.push(
          setTimeout(() => {
            child.stdout?.destroy();
            child.stdin?.destroy();
            finish({ kind: 'refused', code, preIo: false });
          }, KILL_GRACE_MS * 3),
        );
      };
      child.once('error', () => {
        if (child.pid === undefined) finish({ kind: 'refused', code: 'PROGRAM_FAILED', preIo: false });
        else end('PROGRAM_FAILED');
      });
      timers.push(
        setTimeout(() => end('PROGRAM_DEADLINE_EXCEEDED'), Math.min(this.#deadlineMs, job.deadlineMs ?? Infinity)),
      );
      if (signal !== undefined) {
        onGone = () => end('PROGRAM_DEADLINE_EXCEEDED');
        if (signal.aborted) onGone();
        else signal.addEventListener('abort', onGone, { once: true });
      }

      const codex = spec.program === 'codex' ? new CodexSubscriptionStream() : null;
      const decoder = new TextDecoder('utf-8', { fatal: true });
      const chunks: Buffer[] = [];
      let total = 0;
      let line: Buffer[] = [];
      const readLine = (bytes: Buffer): boolean => {
        let text: string;
        try {
          text = decoder.decode(bytes);
        } catch {
          end('MALFORMED_RESPONSE');
          return false;
        }
        const refusal = codex?.line(text) ?? null;
        if (refusal !== null) {
          end(refusal);
          return false;
        }
        return true;
      };
      child.stdout?.on('data', (chunk: Buffer) => {
        if (ending !== null || settled) return;
        total += chunk.byteLength;
        if (total > job.maxOutputBytes) {
          end('RESPONSE_TOO_LARGE');
          return;
        }
        if (codex === null) {
          chunks.push(Buffer.from(chunk));
          return;
        }
        let rest = chunk;
        for (let at = rest.indexOf(0x0a); at !== -1; at = rest.indexOf(0x0a)) {
          line.push(rest.subarray(0, at));
          const whole = Buffer.concat(line);
          line = [];
          rest = rest.subarray(at + 1);
          if (!readLine(whole)) return;
        }
        if (rest.byteLength > 0) line.push(Buffer.from(rest));
      });
      child.stdin?.on('error', () => undefined);
      child.once('close', (code, signal) => {
        if (ending !== null) {
          finish({ kind: 'refused', code: ending, preIo: false });
          return;
        }
        if (code !== 0 || signal !== null) {
          finish({ kind: 'refused', code: 'PROGRAM_FAILED', preIo: false });
          return;
        }
        if (codex !== null) {
          if (line.length > 0 && !readLine(Buffer.concat(line))) {
            finish({ kind: 'refused', code: ending ?? 'MALFORMED_RESPONSE', preIo: false });
            return;
          }
          finish(codex.end());
          return;
        }
        finish(readClaudeSubscriptionOutput(Buffer.concat(chunks), job.maxOutputBytes));
      });

      // The second gate, right beside the write: the message reaches the program only past it.
      let gate: void | Promise<void>;
      try {
        gate = hooks.beforeWrite();
      } catch {
        end('JUDGE_FENCE_REFUSED');
        return;
      }
      // A run already ending (the person who asked had gone, or the gate refused) is sent nothing.
      const write = () => {
        if (ending !== null || settled) return;
        child.stdin?.end(request);
      };
      if (gate instanceof Promise) gate.then(write, () => end('JUDGE_FENCE_REFUSED'));
      else write();
    });
  }
}

/** Runs subscription judgements: each one run in the judgement's own folder, its text read as one decision. */
export class SubscriptionJudgeRunner extends SubscriptionRunner {
  async execute(
    prepared: PreparedSubscriptionJudgement,
    hooks: SubscriptionJudgeHooks,
    place: SubscriptionJudgePlace,
  ): Promise<SubscriptionJudgeResult> {
    const { route } = prepared;
    return subscriptionJudgementOf(
      await this.run({ job: 'judge', program: route.program, request: prepared.request }, hooks, place),
    );
  }
}

/**
 * The owner process's one runner: every judgement and every Analyse on a subscription in it finds and runs the program
 * the same way, and takes turns in each run folder.
 */
export const SUBSCRIPTION_JUDGE_RUNNER: SubscriptionJudgeRunner = new SubscriptionJudgeRunner();
