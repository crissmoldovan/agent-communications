import { type ChildProcess, type SpawnOptions, spawn } from 'node:child_process';
import { Socket } from 'node:net';
import { isAbsolute } from 'node:path';
import { signalChildGroup } from '@agentcomms/core';
import { endMarked, TURN_MARKER_VARIABLE, WATCHDOG_EXIT, type WatchdogEnd } from './run-groups.ts';

/*
 * What a native session's watchdog does (design 2026-11-21 §7.4), apart from the process it runs in
 * (`native-turn-watchdog.ts`): a small process of Agent Comms' own, between the event service and one turn of
 * `claude`. The event service starts it with the turn's environment, in the turn's worktree, and holds a pipe to it on
 * its fd 3. It starts `claude` in a process group of its own, at the exact path it is given, with the service's pipes
 * as `claude`'s stdin and stdout (so the prompt and the stream never pass through it) and its standard error
 * discarded. Then it ends that group, and every process that carries the turn's marker:
 *
 * - at the turn's deadline (`TURN_DEADLINE`), so a turn never outlives it;
 * - when the pipe from the event service closes — the service stopped, crashed or was killed — so a turn never
 *   outlives the service either;
 * - after `claude` exits, whatever it left behind that still carries the marker.
 *
 * Each end is SIGTERM, then SIGKILL after the grace; the group only while `claude` itself has not been reaped (after
 * that its pid, the group's id, may be another process's), through core's guarded `signalChildGroup`, which also never
 * names this process's own group; the marked processes by pid and start. It says how the turn ended on the pipe, one
 * JSON line, and exits. Its arguments are the deadline, the grace, the program and the program's fixed flags: nothing a
 * sender wrote, and no token.
 *
 * Every effect is a seam (`WatchdogDeps`), so a test proves this logic with stand-ins that record what would be sent
 * and send nothing.
 */

/** The pipe to the event service: fd 3 in the real watchdog. */
export interface WatchdogControl {
  write(line: string): unknown;
  on(event: 'end' | 'close' | 'error', listener: () => void): unknown;
  resume(): unknown;
  end(): unknown;
  destroy(): unknown;
}

export interface WatchdogDeps {
  readonly spawn?: ((program: string, args: readonly string[], options: SpawnOptions) => ChildProcess) | undefined;
  /** Ends `child`'s group: core's `signalChildGroup`, unless a test records it instead. */
  readonly endGroup?: ((child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL') => void) | undefined;
  /** Ends what carries the marker (`endMarked`), leaving `except` alone. */
  readonly endMarked?:
    | ((marker: string, graceMs: number, options: { readonly except: readonly number[] }) => Promise<number>)
    | undefined;
  /** The pipe to the event service, or null when there is none. */
  readonly control?: (() => WatchdogControl | null) | undefined;
  /** This process's id: the sweep leaves it alone. */
  readonly pid?: number | undefined;
  readonly cwd?: string | undefined;
}

function fdThree(): WatchdogControl | null {
  try {
    return new Socket({ fd: 3, readable: true, writable: true });
  } catch {
    return null;
  }
}

function endGroupGuarded(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
  // Refused (and nothing sent) once `claude` has exited, for a pid that is not one, or for this process's own group.
  signalChildGroup(child, signal);
}

/**
 * Runs one turn under watch: `args` are the deadline in ms, the grace in ms, the program's absolute path and its
 * flags; `env` the turn's environment, which must carry its marker. Gives back the exit code the watchdog ends with.
 */
export async function superviseTurn(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  deps: WatchdogDeps = {},
): Promise<number> {
  const [deadlineText, graceText, program, ...flags] = args;
  const deadlineMs = Number(deadlineText);
  const graceMs = Number(graceText);
  const marker = env[TURN_MARKER_VARIABLE] ?? '';
  if (
    !Number.isSafeInteger(deadlineMs) ||
    deadlineMs <= 0 ||
    !Number.isSafeInteger(graceMs) ||
    graceMs < 0 ||
    program === undefined ||
    !isAbsolute(program) ||
    !/^[0-9a-f]{32}$/u.test(marker)
  )
    return WATCHDOG_EXIT.usage;
  const endGroup = deps.endGroup ?? endGroupGuarded;
  const sweepMarked = deps.endMarked ?? endMarked;
  const ownPid = deps.pid ?? process.pid;
  const control = (deps.control ?? fdThree)();
  const say = (end: WatchdogEnd) => {
    try {
      control?.write(`${JSON.stringify(end)}\n`);
    } catch {
      // Nobody is listening any more.
    }
  };

  let child: ChildProcess;
  try {
    child = (deps.spawn ?? spawn)(program, flags, {
      cwd: deps.cwd ?? process.cwd(),
      env,
      stdio: [0, 1, 'ignore'],
      detached: true,
      shell: false,
      windowsHide: true,
    });
  } catch {
    say({ end: 'not-started' });
    control?.end();
    return WATCHDOG_EXIT.notStarted;
  }
  const sweep = () => sweepMarked(marker, graceMs, { except: [ownPid] });
  let ending: 'deadline' | 'parent-gone' | null = null;
  const end = (why: 'deadline' | 'parent-gone') => {
    if (ending !== null) return;
    ending = why;
    endGroup(child, 'SIGTERM');
    setTimeout(() => endGroup(child, 'SIGKILL'), graceMs).unref();
  };
  const deadline = setTimeout(() => end('deadline'), deadlineMs);
  // The event service gone: its end of the pipe closes, and the turn ends with it.
  control?.on('end', () => end('parent-gone'));
  control?.on('close', () => end('parent-gone'));
  control?.on('error', () => end('parent-gone'));
  control?.resume();

  const exit = await new Promise<{ code: number | null; signal: string | null; started: boolean }>((resolve) => {
    child.once('error', () => resolve({ code: null, signal: null, started: child.pid !== undefined }));
    child.once('exit', (code, signal) => resolve({ code, signal, started: true }));
  });
  clearTimeout(deadline);
  // Whatever the turn started that still carries its marker, inside the group or out of it.
  await sweep();
  let code: number;
  if (!exit.started) {
    say({ end: 'not-started' });
    code = WATCHDOG_EXIT.notStarted;
  } else if (ending === 'deadline') {
    say({ end: 'deadline' });
    code = WATCHDOG_EXIT.deadline;
  } else {
    say({ end: 'exited', code: exit.code, signal: exit.signal });
    code = ending === 'parent-gone' ? WATCHDOG_EXIT.parentGone : 0;
  }
  control?.end();
  control?.destroy();
  return code;
}
