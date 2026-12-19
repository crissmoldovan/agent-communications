import { NATIVE_SESSION_CHECKED } from '../domain/native-session.ts';
import type { AgentSessionsIntegrationV1 } from './agent-sessions.ts';
import type { NativeProgramCheck } from './native-session-runner.ts';
import type { NativeSessionLimits, NativeSessionStore } from './native-sessions.ts';

/*
 * Settings › Integrations › Agent sessions (design 2026-11-21 §9.4, §10): what `integration show agent-sessions` says of
 * native sessions besides the folders — the programs, the Start sessions switch, and the limits of §7.7 with the turns
 * started this hour. Content-free: each program's id, the version it said, whether it is signed in and one closed status.
 * Codex is not offered in 0.37 (§12), so nothing of it is looked for or asked.
 */

const HOUR_MS = 3_600_000;

/**
 * How a program stands for sessions, as Settings' chip says it: `not-trusted` is on this Mac, but not where Agent Comms
 * may trust it; `not-on-this-mac` is not here at all.
 */
export type NativeProgramStatus =
  | 'ready'
  | 'not-checked'
  | 'not-signed-in'
  | 'not-on-this-mac'
  | 'not-trusted'
  | 'not-offered';

export const NATIVE_PROGRAM_STATUSES: readonly NativeProgramStatus[] = Object.freeze([
  'ready',
  'not-checked',
  'not-signed-in',
  'not-on-this-mac',
  'not-trusted',
  'not-offered',
]);

/** One program's row: Claude Code's, then Codex's. */
export interface NativeProgramV1 {
  readonly id: 'claude' | 'codex';
  /** The version it said, in its closed grammar; null when it was not found or said none. */
  readonly version: string | null;
  /** Whether it is signed in: asked only of a version sessions may run on; null when not asked or it could not say. */
  readonly signedIn: boolean | null;
  readonly status: NativeProgramStatus;
  /** The versions sessions run on (§7.6), for "Sessions start on 2.1.311 only"; none for a program not offered. */
  readonly checked: readonly string[];
}

/** What `integration show agent-sessions` adds for native sessions. */
export interface NativeSessionsIntegrationV1 {
  readonly programs: readonly NativeProgramV1[];
  readonly startSessions: 'on' | 'off';
  readonly limits: NativeSessionLimits;
  /** Turns started in the last hour, across the Mac, beside `limits.turnsPerHour`. */
  readonly turnsThisHour: number;
}

/** `integration show agent-sessions`: the folders and the relay's part, and from this release the native part too. */
export type AgentSessionsShownV1 = AgentSessionsIntegrationV1 & Partial<NativeSessionsIntegrationV1>;

/**
 * The programs' rows from what Claude Code said (`NativeSessionRunner.settingsCheck`): not on this Mac where it may be
 * trusted, a version not checked, signed out, or ready. A sign-in it could not say is not read as signed out: the turn
 * itself says so (`NOT_SIGNED_IN`).
 */
export function nativeProgramRows(claude: NativeProgramCheck): readonly NativeProgramV1[] {
  const status: NativeProgramStatus =
    claude.reason === 'PROGRAM_UNAVAILABLE'
      ? claude.untrusted === true
        ? 'not-trusted'
        : 'not-on-this-mac'
      : claude.reason === 'PROGRAM_VERSION_NOT_CHECKED'
        ? 'not-checked'
        : claude.signedIn === false
          ? 'not-signed-in'
          : 'ready';
  return Object.freeze([
    Object.freeze({
      id: 'claude',
      version: claude.version,
      signedIn: claude.reason === null ? claude.signedIn : null,
      status,
      checked: NATIVE_SESSION_CHECKED.claude,
    } as const),
    Object.freeze({
      id: 'codex',
      version: null,
      signedIn: null,
      status: 'not-offered',
      checked: Object.freeze([]),
    } as const),
  ]);
}

/**
 * What Claude Code is said to be under test when no runner was given (`AGENTCOMMS_TEST_NO_REAL_HOME`, which the tests'
 * preload sets): not looked for, so no test runs the person's real program to fill Settings. A test that wants one gives
 * the composition a runner, or the owner its `agentSessions.programs` seam.
 */
export const UNDER_TEST_CHECK: NativeProgramCheck = Object.freeze({
  version: null,
  signedIn: null,
  reason: 'PROGRAM_UNAVAILABLE',
});

/** Whether this process runs under the tests' preload, which refuses the account's real home. */
export function underTestWithoutRealHome(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.AGENTCOMMS_TEST_NO_REAL_HOME === '1';
}

/** The native part of `integration show agent-sessions`: the programs, the switch, the limits and this hour's turns. */
export async function nativeSessionsIntegration(
  composed: {
    readonly sessions: Pick<NativeSessionStore, 'settings' | 'turnsStartedSince'>;
    readonly programs: () => Promise<readonly NativeProgramV1[]>;
  },
  now: number,
): Promise<NativeSessionsIntegrationV1> {
  const programs = await composed.programs();
  const { on, limits } = composed.sessions.settings();
  return {
    programs,
    startSessions: on ? 'on' : 'off',
    limits,
    turnsThisHour: composed.sessions.turnsStartedSince(now - HOUR_MS),
  };
}
