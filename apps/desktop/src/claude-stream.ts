/**
 * No Claude Stream, for now (design 2026-11-19-no-claude-stream-for-now): the event service has one switch for Claude
 * Stream, and in this release it is off. The app learns it from `integration show agent-sessions`, whose
 * `relay.problem` is then `CLAUDE_STREAM_OFF` (`readAgentSessions`'s `streamOff`). Where the same closed reason arrives
 * as data — a step a run stopped at, a dead letter, `sessions list`'s relay problem — the app says it in one short line,
 * never the code. A refusal (approving or turning on a workflow that needs Claude Stream) is not one of these: it comes
 * back as `BAD_DATA` with the reason only in its details, which the app's envelope does not carry, so the app shows the
 * event service's own message, already in plain words.
 */
import type { CliResult } from './ipc.ts';

/** The event service's closed reason while Claude Stream is off (§1). */
export const CLAUDE_STREAM_OFF = 'CLAUDE_STREAM_OFF';

export const CLAUDE_STREAM_COPY = {
  /** The reason, where it arrives as data: a step, a delivery, a session read. */
  off: 'Claude Stream isn’t used',
  /** Settings → Integrations → Agent sessions, in place of the relay's facts. */
  notUsed: 'Claude Stream: not used',
  /** A workflow step that works only through Claude Stream (§4), as the designer marks it. */
  needs: 'Needs Claude Stream',
} as const;

/** Whether a closed reason — a relay's problem, a step's or a delivery's last error — is this one. */
export function isStreamOff(code: unknown): boolean {
  return code === CLAUDE_STREAM_OFF;
}

/**
 * Whether `sessions list` says Claude Stream is off: answered with the reason as the relay's problem. A refused read
 * carries its reason only in details the app does not get (`CONFIG`), so it is not read as this.
 */
export function readSaysOff(result: CliResult): boolean {
  if (result.status !== 'ok') return false;
  const data = result.data;
  if (typeof data !== 'object' || data === null) return false;
  const relay = (data as { relay?: unknown }).relay;
  return typeof relay === 'object' && relay !== null && isStreamOff((relay as { problem?: unknown }).problem);
}
