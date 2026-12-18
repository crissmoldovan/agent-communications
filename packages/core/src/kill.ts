import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

/*
 * Every signal Agent Comms sends goes through here (the owner's rule, 2026-11-27, after another project's test sent
 * `kill -KILL -1` and ended every process on the owner's Mac). A target is checked before anything is sent, and
 * refused when it is not a plain process id: empty, not a number, not a whole number, written with a leading zero,
 * 0 (this process's own group), 1 (launchd, init; and as `-1`, every process the user may signal), negative, or
 * past the largest id a system gives. This process's own id is refused, and so is its own group.
 *
 * A group is only ever named by its leader's positive id, through `signalGroupOf` (or `signalChildGroup`, for a
 * child this process started in a group of its own): it turns the id into a group kill only after both checks. No
 * caller writes a negative number.
 *
 * `kill(pid, 0)`, which sends nothing and only asks whether a process is there, is not a signal and is not routed
 * here. `scripts/check-kills.mjs` refuses any other signal sent anywhere but through these functions, or at a site
 * `scripts/kill-sites.json` lists with its reason.
 */

/** The signals Agent Comms sends: by name only. */
export const KILL_SIGNALS: readonly NodeJS.Signals[] = Object.freeze([
  'SIGTERM',
  'SIGKILL',
  'SIGINT',
  'SIGHUP',
  'SIGSTOP',
  'SIGCONT',
] as const);

/** Why a target, or a signal, was refused before anything was sent. */
export type KillRefusal =
  /** Not a whole number, or text that is not exactly one: empty, a sign, a space, a leading zero (`'007'`). */
  | 'not-a-pid'
  /** 0, 1, a negative number, or past the largest id: never a process this code may name. */
  | 'reserved-pid'
  /** This process. */
  | 'own-pid'
  /** This process's own group. */
  | 'own-group'
  /** A group kill when this process's own group could not be read: refused rather than guessed. */
  | 'own-group-unknown'
  /** A signal not in `KILL_SIGNALS`. */
  | 'not-a-signal'
  /** Windows: no process groups, no POSIX signals. */
  | 'not-posix'
  /** A child that has exited: its id, and its group's, may be another process's by now. */
  | 'exited';

/** What a kill did: sent; refused before anything was sent; or sent and refused by the system (`ESRCH`, `EPERM`). */
export type KillOutcome =
  | { readonly sent: true }
  | { readonly sent: false; readonly refused: KillRefusal }
  | { readonly sent: false; readonly failed: string };

export interface KillDeps {
  /** Sends the signal: `process.kill`, unless a test records the call instead. */
  readonly kill?: ((target: number, signal: NodeJS.Signals) => void) | undefined;
  readonly ownPid?: number | undefined;
  /** This process's group, or null when it cannot be read: `ownProcessGroup()`, unless a test says otherwise. */
  readonly ownGroup?: number | null | undefined;
  readonly platform?: NodeJS.Platform | undefined;
}

/** The largest id a system gives (macOS 99 998, Linux at most 2^22); anything past a C `int` wraps to a negative. */
const MAX_PID = 2_147_483_647;
const PID_TEXT = /^[1-9][0-9]{0,9}$/u;
const PS_PROGRAMS = ['/bin/ps', '/usr/bin/ps'];

/** `value` as a process id this code may name, or why not. */
export function pidOf(value: unknown): number | KillRefusal {
  let pid: number;
  if (typeof value === 'number') pid = value;
  else if (typeof value === 'string') {
    if (!PID_TEXT.test(value))
      return /^-?[0-9]+$/u.test(value) && !/^0[0-9]/u.test(value) ? 'reserved-pid' : 'not-a-pid';
    pid = Number(value);
  } else return 'not-a-pid';
  if (!Number.isSafeInteger(pid)) return 'not-a-pid';
  if (pid < 2 || pid > MAX_PID) return 'reserved-pid';
  return pid;
}

let ownGroupRead: number | null | undefined;

/**
 * This process's own group, as `ps -o pgid=` says it: Node has no `getpgid`. Read once and kept; a failed read is not
 * kept, and the next group kill asks again. Null on Windows, or when `ps` could not say.
 */
export function ownProcessGroup(): number | null {
  if (ownGroupRead !== undefined) return ownGroupRead;
  if (process.platform === 'win32') return null;
  const program = PS_PROGRAMS.find((path) => existsSync(path));
  if (program === undefined) return null;
  try {
    const said = execFileSync(program, ['-o', 'pgid=', '-p', String(process.pid)], {
      encoding: 'utf8',
      env: { LC_ALL: 'C', LANG: 'C', PATH: '/bin:/usr/bin' },
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5_000,
      maxBuffer: 1_024,
      windowsHide: true,
    }).trim();
    const group = pidOf(said);
    if (typeof group !== 'number') return null;
    ownGroupRead = group;
    return group;
  } catch {
    return null;
  }
}

function ownGroupOf(deps: KillDeps): number | null {
  return deps.ownGroup !== undefined ? deps.ownGroup : ownProcessGroup();
}

/**
 * Why `target` may not be signalled, or null when it may: the checks every kill makes before it sends. A group kill
 * (`group: true`) is refused also when this process's own group cannot be read.
 */
export function killRefusal(
  target: unknown,
  signal: unknown,
  options: { readonly group: boolean } & KillDeps,
): KillRefusal | null {
  if ((options.platform ?? process.platform) === 'win32') return 'not-posix';
  if (typeof signal !== 'string' || !KILL_SIGNALS.includes(signal as NodeJS.Signals)) return 'not-a-signal';
  const pid = pidOf(target);
  if (typeof pid !== 'number') return pid;
  if (pid === (options.ownPid ?? process.pid)) return 'own-pid';
  const group = ownGroupOf(options);
  if (group === pid) return 'own-group';
  if (options.group && group === null) return 'own-group-unknown';
  return null;
}

function send(target: number, signal: NodeJS.Signals, deps: KillDeps): KillOutcome {
  try {
    if (deps.kill !== undefined) deps.kill(target, signal);
    else process.kill(target, signal);
    return { sent: true };
  } catch (error) {
    return { sent: false, failed: (error as NodeJS.ErrnoException).code ?? 'ERROR' };
  }
}

/** Sends `signal` to the one process `pid`, after the checks. Never throws. */
export function signalProcess(pid: unknown, signal: NodeJS.Signals, deps: KillDeps = {}): KillOutcome {
  const refused = killRefusal(pid, signal, { ...deps, group: false });
  if (refused !== null) return { sent: false, refused };
  return send(pidOf(pid) as number, signal, deps);
}

/**
 * Sends `signal` to the whole group whose leader is `leader`, given as its positive id, after the checks: never this
 * process's own group, never one when that group cannot be read. Never throws.
 */
export function signalGroupOf(leader: unknown, signal: NodeJS.Signals, deps: KillDeps = {}): KillOutcome {
  const refused = killRefusal(leader, signal, { ...deps, group: true });
  if (refused !== null) return { sent: false, refused };
  return send(-(pidOf(leader) as number), signal, deps);
}

/** The part of a `ChildProcess` a group kill reads. */
export interface ChildOfOwn {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
}

/**
 * Ends `child`'s whole group: a child this process started with `detached: true`, the leader of a group of its own.
 * Only while it has not exited: once Node has reaped it, its id, the group's, may already be another process's.
 * Never throws.
 */
export function signalChildGroup(child: ChildOfOwn, signal: NodeJS.Signals, deps: KillDeps = {}): KillOutcome {
  if (child.exitCode !== null || child.signalCode !== null) return { sent: false, refused: 'exited' };
  return signalGroupOf(child.pid, signal, deps);
}

/*
 * Where a test may send real signals: a throwaway VM, and nowhere else (the owner's rule, 2026-11-27). A test whose
 * subject is a kill — a group kill, a kill by a pid read from a file or from `ps`, a real shell's `kill`, a mutant of
 * kill code — runs only where both hold, and is skipped everywhere else (`test/helpers/throwaway-vm.mjs`):
 *
 * - `AGENTCOMMS_THROWAWAY_VM=1` in its environment, and
 * - the file `/etc/agentcomms-throwaway-vm`, which only a VM image made for this has. Writing it needs root, so no test
 *   and no stray variable can make a Mac look like one.
 *
 * CI's hosted runners, thrown away after each job, are marked so in the workflows. Never mark a machine a person uses.
 * Nothing in production reads this.
 */

export const THROWAWAY_VM_ENV = 'AGENTCOMMS_THROWAWAY_VM';
export const THROWAWAY_VM_MARKER = '/etc/agentcomms-throwaway-vm';
export const REAL_SIGNALS_REASON = 'real signals: throwaway VM only';

export function throwawayVm(
  options: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    readonly exists?: ((path: string) => boolean) | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {},
): boolean {
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  return (
    (options.platform ?? process.platform) !== 'win32' && env[THROWAWAY_VM_ENV] === '1' && exists(THROWAWAY_VM_MARKER)
  );
}
