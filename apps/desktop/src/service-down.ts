/**
 * The read failures that mean only that the event service isn't running (0.37 test round 3, spec §5.3): a list the
 * service couldn't give shows its empty state under the screen's banner (`ServiceBanner`), never the CLI's own words.
 */
import type { Loadable } from './data.tsx';
import type { CliResult } from './ipc.ts';

/**
 * Whether a read failed only because the event service isn't running: the CLI's `NOT_FOUND` with its own words for
 * that (`control/client.ts`, `notRunning`), or `EVENTS_NOT_RUNNING`. The app's runner reports every events CLI failure
 * as `CLI_FAILED` with what the CLI wrote on stderr (`runner.rs`, `cli_failed`), so that too, when its first line is the
 * CLI's own sentence: until 2026-11-16 only the code a test's stand-in gave matched, and with the service off the
 * screens showed the CLI's words where §5.3 of the test-bench design has the list's empty state.
 */
export function isServiceDown(failure: { readonly code?: string | undefined; readonly message: string }): boolean {
  if (failure.code === 'EVENTS_NOT_RUNNING') return true;
  if (failure.code === 'NOT_FOUND') return /event service is not running/i.test(failure.message);
  if (failure.code === 'CLI_FAILED') return NOT_RUNNING_LINE.test(failure.message.split('\n', 1)[0] ?? '');
  return false;
}

/** The first line the events CLI writes when its service isn't running (`control/client.ts`, `notRunning`). */
const NOT_RUNNING_LINE = /^the local event service is not running\.?$/i;

/** A CLI answer, with a failure that means only that the service isn't running read as `empty`, the list's own none. */
export function emptyWhenDown(result: CliResult, empty: unknown): CliResult {
  return result.status === 'failed' && isServiceDown(result) ? { status: 'ok', exit: 0, data: empty } : result;
}

/** A read, with a failure that means only that the service isn't running read as `empty`. */
export function loadedEmptyWhenDown<T>(value: Loadable<T>, empty: T): Loadable<T> {
  return value.state === 'error' && isServiceDown(value) ? { state: 'ready', value: empty } : value;
}
