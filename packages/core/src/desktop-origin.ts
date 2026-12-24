/**
 * Where the desktop app's own approvals come from (0.32.0, after the release's security reviews of 2026-10-26).
 *
 * The app answers two kinds of approval as the person's act — core's changes (`--app-approval`: adding servers to an
 * app with `mcp install`, and from 0.34.0 the agent label, what agents may do, and `update`) and judge setup and AI
 * provider keys (the event service) — by running a CLI with no terminal. On
 * macOS the CLI checks that the app started this process: codesign verifies the running parent, by its pid, against
 * Agent Comms' requirement. That is a speed bump against agents, not a boundary against code running as you: a program can
 * start the CLI and then become the signed app (`exec` keeps the pid), and code running as the person can write these
 * files, or approve in-process, anyway.
 *
 * - **The release** satisfies the owner's requirement: identifier `com.cueplusplus.agentcomms`, Apple's anchor, and the
 *   owner's team (`75K3LTUM8A`, read from the installed app's public signature; not a secret).
 * - **Session Board's release** (0.39.0) is a second app, that answers approvals and does nothing else here: identifier
 *   `com.crissmoldovan.session-board`, Apple's anchor and the same team. It is **refused unless the caller says it takes
 *   it** (`acceptSessionBoard: true`), so a caller that says nothing is Agent Comms' own app's alone. The callers that say
 *   it answer an approval the person was shown: `approve --app-show` and `--app-answer` in core, Gmail, Slack and Resend,
 *   and the event service's `rule approve` and `collection approve`. `test/helpers/desktop-origin-callers.mjs` lists every
 *   caller and its answer for each app, and a test fails for one that is not in it. In exchange it has the release's
 *   duties (SECURITY.md): it starts the CLI as its own child, shows the approval's preview, keeps the code in Rust, and
 *   has macOS authenticate the device's owner before it answers; nothing here can check that it does. Only that exact
 *   identifier, signed by the team: Session Board's Dev app and any ad-hoc build of it are refused everywhere. Asked
 *   after Agent Comms' own app, so that app's approvals cost no second check.
 * - **The local test build** (`scripts/local-test-release.sh`) is ad-hoc signed, with no team: its running code must say
 *   `com.cueplusplus.agentcomms.test`, and since any home-made ad-hoc app can say that, it speaks only for a test
 *   profile — a config folder that holds the script's marker, `.agentcomms-test-profile`, and is not the person's real,
 *   default one — and only when every other folder the command touches is inside that profile too: its state, data and
 *   secrets folders, and the home folder the apps' configs are in for one that registers servers (the security review of
 *   0.34.0, finding 1). The person's real folders are found from the account's own home, which no variable moves. Its
 *   approvals are audited as the test build's, never as the release's.
 *
 * The parent's path (`ps -o comm=`) is argv[0], which a process sets itself (`exec -a`): it is read only for the
 * refusal's message, and never decides anything. The launchers `exec` Node, so the app is this process's parent.
 * Windows and Linux are not checked (a known limit): there the caller keeps the marker checks, and says the approval
 * was the app's, unattested. A caller that approves a standing disclosure must not take that for the app: the event
 * service's `rule approve` sends an unattested origin to the terminal (security review of 0.33.0, finding 2).
 */
import { execFile } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { APP_DIR_NAME, accountHome } from './paths.ts';

/**
 * What the check is asked: the folders the command is for, and whether it takes Session Board's app too. A caller that
 * leaves `acceptSessionBoard` out takes Agent Comms' own app alone.
 */
export interface AppOriginQuestion {
  /** The config folder the approval is for: a test build speaks only for a marked test profile's. */
  readonly configDir?: string | undefined;
  /**
   * Every other folder the command will touch — its state, data and secrets folders, and for a command that writes
   * the apps' configs or npm's global packages, those too. A test build speaks only when each is inside the marked
   * test profile (the security review of 0.34.0, finding 1). Left out, only the config folder is checked.
   */
  readonly folders?: readonly TouchedFolder[] | undefined;
  /**
   * Session Board's release is taken as well as Agent Comms' own app: only for answering an approval the person was
   * shown there, and never for a secret, a set-up act, a read kept from agents, or a change an app made itself.
   */
  readonly acceptSessionBoard?: true | undefined;
}

/** The app that approved, as an audit line and an approval's record name it. */
export type AppApprover = 'desktop-app' | 'desktop-app (test build)' | 'session-board';

export type DesktopOrigin =
  | { ok: true; build: 'release' | 'test'; identifier: string }
  | {
      ok: false;
      reason: string;
      parent?: string;
      /** For `outside-test-profile`: which folder the command touches that the test profile does not hold. */
      outside?: string;
    };

/**
 * A folder a command touches, besides its config folder, by what it is to a person — `data folder`, `home folder` —
 * and where it is; a path left undefined is one the command reaches and nothing here names, such as npm's own default.
 */
export interface TouchedFolder {
  readonly what: string;
  readonly path: string | undefined;
}

/** Runs a program, by its full path and never through a shell, and gives back what it printed; rejects on failure. */
export type ExecFn = (file: string, args: readonly string[]) => Promise<string>;

/** The release app's bundle identifier. */
export const DESKTOP_RELEASE_IDENTIFIER = 'com.cueplusplus.agentcomms';

/** The local test build's bundle identifier (`local-test-release.sh`). */
export const DESKTOP_TEST_IDENTIFIER = 'com.cueplusplus.agentcomms.test';

/** The owner's Apple team, as the release app's public signature names it. */
export const DESKTOP_RELEASE_TEAM = '75K3LTUM8A';

/** The code requirement the release app satisfies, as codesign's `--test-requirement` takes it (`=` is inline text). */
export const DESKTOP_RELEASE_REQUIREMENT: string = `=identifier "${DESKTOP_RELEASE_IDENTIFIER}" and anchor apple generic and certificate leaf[subject.OU] = "${DESKTOP_RELEASE_TEAM}"`;

/** Session Board's release app: a second app, signed by the same team, that the person approves in (0.39.0). */
export const SESSION_BOARD_IDENTIFIER = 'com.crissmoldovan.session-board';

/** The code requirement Session Board's release app satisfies: its identifier, Apple's anchor and the owner's team. */
export const SESSION_BOARD_REQUIREMENT: string = `=identifier "${SESSION_BOARD_IDENTIFIER}" and anchor apple generic and certificate leaf[subject.OU] = "${DESKTOP_RELEASE_TEAM}"`;

/** Why an origin that is Session Board's release was refused: this caller takes Agent Comms' own app alone. */
export const SESSION_BOARD_REFUSED = 'session-board-only-answers-approvals';

/** Which apps may, for a refusal: Agent Comms' own, and Session Board's where the caller takes it. */
export function appsThatMay(question: Pick<AppOriginQuestion, 'acceptSessionBoard'>): string {
  return question.acceptSessionBoard === true ? 'the Agent Comms app or the Session Board app' : 'the Agent Comms app';
}

/** What a refusal adds when it was Session Board's app that asked, for what it may not do. Empty for any other origin. */
export function sessionBoardMayNot(origin: DesktopOrigin): string {
  return !origin.ok && origin.reason === SESSION_BOARD_REFUSED
    ? ' (the Session Board app started this, and it may only answer approvals)'
    : '';
}

/** The app an accepted origin is, as audit lines and approvals' records name it. */
export function appApproverOf(origin: Extract<DesktopOrigin, { ok: true }>): AppApprover {
  if (origin.build === 'test') return 'desktop-app (test build)';
  return origin.identifier === SESSION_BOARD_IDENTIFIER ? 'session-board' : 'desktop-app';
}

/** The app as an audit line's reason says it: Agent Comms' own is "the desktop app", as every release has written it. */
export function appInWords(approver: AppApprover | undefined): string {
  return approver === 'session-board' ? 'the Session Board app' : 'the desktop app';
}

/**
 * The file `scripts/local-test-release.sh` writes into the test profile's config folder, and nowhere else: a test build's
 * approvals speak only for a folder that holds it.
 */
export const TEST_PROFILE_MARKER = '.agentcomms-test-profile';

/** The code requirement the local test build's running code satisfies: its identifier, ad-hoc signed. */
export const DESKTOP_TEST_REQUIREMENT: string = `=identifier "${DESKTOP_TEST_IDENTIFIER}"`;

/**
 * How long `ps` and `codesign` may take. codesign reads the app's code to check it: on a Mac short of memory it took 20
 * to 27 seconds (2026-11-02), and under the 10 it had then, the person's own Describe it was refused as an agent's.
 */
export const ORIGIN_CHECK_MS = 60_000;

const defaultExec: ExecFn = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      { encoding: 'utf8', timeout: ORIGIN_CHECK_MS, maxBuffer: 64 * 1024, windowsHide: true },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

/** Whether a program was stopped for running out of time: Node says so as `killed` on what it rejects with. */
function ranOutOfTime(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { killed?: unknown }).killed === true;
}

/**
 * The process that started this one, as Agent Comms itself (macOS), or why not. Session Board's release is refused, as
 * `SESSION_BOARD_REFUSED`, unless the question says `acceptSessionBoard: true`.
 */
export async function desktopAppOrigin(
  deps: AppOriginQuestion & {
    ppid?: number | undefined;
    platform?: NodeJS.Platform | undefined;
    exec?: ExecFn | undefined;
    /** The person's real config folder; worked out from the account's own home when left out. */
    defaultConfigDir?: string | undefined;
    /** The account's own home (`os.userInfo().homedir`), which no variable moves; a test names one of its own. */
    realHome?: string | undefined;
  } = {},
): Promise<DesktopOrigin> {
  const platform = deps.platform ?? process.platform;
  if (platform !== 'darwin') return { ok: false, reason: 'unattested-platform' };
  const exec = deps.exec ?? defaultExec;
  const pid = String(deps.ppid ?? process.ppid);
  // What the parent calls itself, for the message only: argv[0], which a process sets itself.
  let parent: string | undefined;
  try {
    parent = (await exec('/bin/ps', ['-p', pid, '-o', 'comm='])).trim() || undefined;
  } catch {
    parent = undefined;
  }
  // The running parent, by its pid: codesign checks the process's own code, not a path anything can name. A check that
  // ran out of time said neither yes nor no: it is still refused, as `check-timed-out`, so that it is said as the busy
  // Mac it was and not as an agent.
  const satisfies = async (requirement: string): Promise<'yes' | 'no' | 'timed-out'> => {
    try {
      await exec('/usr/bin/codesign', ['--verify', '--strict', '--test-requirement', requirement, pid]);
      return 'yes';
    } catch (error) {
      return ranOutOfTime(error) ? 'timed-out' : 'no';
    }
  };
  const release = await satisfies(DESKTOP_RELEASE_REQUIREMENT);
  if (release === 'yes') return { ok: true, build: 'release', identifier: DESKTOP_RELEASE_IDENTIFIER };
  if (release === 'timed-out') return { ok: false, reason: 'check-timed-out' };
  // Session Board's release: the same team, its own identifier (0.39.0). Asked whether or not this caller takes it, so that
  // a refusal says which app it was.
  const sessionBoard = await satisfies(SESSION_BOARD_REQUIREMENT);
  if (sessionBoard === 'yes') {
    return deps.acceptSessionBoard === true
      ? { ok: true, build: 'release', identifier: SESSION_BOARD_IDENTIFIER }
      : { ok: false, reason: SESSION_BOARD_REFUSED, ...(parent === undefined ? {} : { parent }) };
  }
  if (sessionBoard === 'timed-out') return { ok: false, reason: 'check-timed-out' };
  const testBuild = await satisfies(DESKTOP_TEST_REQUIREMENT);
  if (testBuild === 'timed-out') return { ok: false, reason: 'check-timed-out' };
  if (testBuild === 'yes') {
    // Any home-made ad-hoc app can say the test identifier: it speaks only for a test profile the script marked, and
    // never for the person's real, default folders, nor for anything the command touches outside the profile.
    if (deps.configDir === undefined) return { ok: false, reason: 'test-profile-unknown' };
    return testProfileOrigin(deps.configDir, deps.folders ?? [], deps.realHome ?? accountHome(), deps.defaultConfigDir);
  }
  return { ok: false, reason: 'not-agent-comms', ...(parent === undefined ? {} : { parent }) };
}

/**
 * The test build's origin, for the folders a command touches (the security review of 0.34.0, finding 1).
 *
 * The person's real folders are where core puts them for the account's own home — the config folder (with state and
 * secrets in it) and the data folder — worked out from that home alone: `HOME`, `XDG_CONFIG_HOME` and the rest are set
 * by whoever starts the command, so they can make the real folder look like any other. The test profile is the folder
 * that holds the marked config folder, as `local-test-release.sh` writes it (`<profile>/config`). It must not be the
 * account's home, hold any of the real folders, or sit inside one; and every folder the command touches must be inside
 * it, by its path and by where it really is, links followed. Only paths are compared; nothing in them is read.
 */
function testProfileOrigin(
  configDir: string,
  folders: readonly TouchedFolder[],
  home: string,
  defaultConfigDir: string | undefined,
): DesktopOrigin {
  const realConfig = defaultConfigDir ?? join(home, '.config', APP_DIR_NAME);
  const real = [realConfig, join(home, '.local', 'share', APP_DIR_NAME)];
  if (sameFolder(configDir, realConfig)) return { ok: false, reason: 'test-app-with-real-profile' };
  if (!isPlainFile(join(configDir, TEST_PROFILE_MARKER))) return { ok: false, reason: 'not-a-test-profile' };
  const profile = dirname(resolve(configDir));
  if (overlaps(home, profile) || real.some((folder) => overlaps(folder, profile) || overlaps(profile, folder))) {
    return { ok: false, reason: 'test-profile-holds-real-folders' };
  }
  for (const { what, path } of folders) {
    if (path === undefined || !containedIn(path, profile))
      return { ok: false, reason: 'outside-test-profile', outside: what };
  }
  return { ok: true, build: 'test', identifier: DESKTOP_TEST_IDENTIFIER };
}

/** Whether `child` is `parent` or inside it, as paths. */
function within(child: string, parent: string): boolean {
  const path = relative(parent, child);
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
}

/**
 * Where a path really is, links followed: its nearest folder that is there, resolved, and the rest of it after that. A
 * path that is not there yet is where it would be made.
 */
function whereItIs(path: string): string {
  const absolute = resolve(path);
  let folder = absolute;
  const rest: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(folder), ...rest);
    } catch {
      const parent = dirname(folder);
      if (parent === folder) return absolute;
      rest.unshift(basename(folder));
      folder = parent;
    }
  }
}

/** Inside `parent` both by its path and by where it really is: a link out of the profile is not in it. */
function containedIn(child: string, parent: string): boolean {
  return within(resolve(child), resolve(parent)) && within(whereItIs(child), whereItIs(parent));
}

/** Inside `parent` by its path or by where it really is: either way it is the person's. */
function overlaps(child: string, parent: string): boolean {
  return within(resolve(child), resolve(parent)) || within(whereItIs(child), whereItIs(parent));
}

/** Whether two folders are one: by their real paths when both are there, by their resolved paths otherwise. */
function sameFolder(a: string, b: string): boolean {
  if (resolve(a) === resolve(b)) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

/** Whether `path` is a file of its own: not a link, and not missing. */
function isPlainFile(path: string): boolean {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}
