/**
 * Doctor's fixes as actions (screens rework §9): a check whose fix one of the app's own calls carries out says so in its
 * `actions` (core's `DoctorAction`, `packages/core/src/doctor-action.ts`), first the one its words lead with. The
 * screen offers each as a button beside the words; the call goes through the bridge like any other, and Rust's
 * allow-list checks it again. A change still asks the person: `update` and setting the background job up come back
 * with their preview, and signing in again runs `runSignIn` (`src/sign-in.ts`). A fix with no action stays words.
 */
import type { Call, SignInStartCall } from './ipc.ts';

/** The calls a doctor's fix may be: exactly these kinds and fields, and nothing else the report says. */
export type DoctorActionCall =
  | { kind: 'update' }
  | { kind: 'updateBackgroundJob'; on: boolean }
  | (SignInStartCall & { again: true });

function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

/** One action as the report wrote it, read strictly: a known kind with exactly its fields, or null. */
export function doctorActionCall(action: unknown): DoctorActionCall | null {
  if (!plain(action)) return null;
  switch (action.kind) {
    case 'update':
      return onlyKeys(action, ['kind']) ? { kind: 'update' } : null;
    case 'updateBackgroundJob':
      return onlyKeys(action, ['kind', 'on']) && typeof action.on === 'boolean'
        ? { kind: 'updateBackgroundJob', on: action.on }
        : null;
    case 'signInStart': {
      const { channel, account, again, mode } = action;
      if (!onlyKeys(action, ['kind', 'channel', 'account', 'again', 'mode'])) return null;
      if ((channel !== 'gmail' && channel !== 'slack') || typeof account !== 'string' || again !== true) return null;
      if (mode !== undefined && (channel !== 'slack' || (mode !== 'read' && mode !== 'send'))) return null;
      return { kind: 'signInStart', channel, account, again: true, ...(mode === undefined ? {} : { mode }) };
    }
    default:
      return null;
  }
}

/** A check's actions, as calls: each one read strictly, and any the app does not know left out. */
export function doctorActions(check: unknown): DoctorActionCall[] {
  if (!plain(check) || !Array.isArray(check.actions)) return [];
  return check.actions.flatMap((action) => {
    const call = doctorActionCall(action);
    return call === null ? [] : [call];
  });
}

/** A doctor action is one of the app's calls. */
export function asCall(action: DoctorActionCall): Call {
  return action;
}
