/**
 * While macOS asks for the device's owner (desktop design DA18): one line, under the act that waits for it. On a Mac,
 * Rust asks before binding a lane, Try again on a delivery that gave up, turning Laya on and a subscriber's or target's
 * secret run (DA18 part 2), as it does before an approval an agent prepared is answered (part 1), and before a change or
 * an event service activation the app prepared is approved (`approval_set.rs`). Declined, or with no
 * way to ask, nothing ran, and Rust's one line ("Not done: macOS didn't confirm it was you.") is the screen's problem.
 */
import type { CliResult } from '../ipc.ts';
import { IN_APP_COPY } from './ApproveInApp.tsx';

/** Rust's codes for a prompt that did not confirm the owner: nothing ran. */
export const OWNER_NOT_CONFIRMED: readonly string[] = ['APP_NOT_CONFIRMED', 'APP_OWNER_UNAVAILABLE'];

/**
 * What an activation's Approve that did not apply says: macOS's own line when it did not confirm the device's owner
 * (nothing ran, and it still waits), else `prefix`, core's words and its hint.
 */
export function activationProblem(prefix: string, result: CliResult): string {
  if (result.status !== 'failed') return prefix;
  if (OWNER_NOT_CONFIRMED.includes(result.code)) return result.message;
  return [`${prefix}: ${result.message}`, result.hint].filter(Boolean).join(' ');
}

export function OwnerConfirming() {
  return (
    <p role="status" data-slot="owner-confirming" className="m-0 text-fg-muted">
      {IN_APP_COPY.confirming}
    </p>
  );
}
