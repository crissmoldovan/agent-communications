import type { DatabaseSync } from 'node:sqlite';

/*
 * An ending of authority reaches a started session's turns too (native sessions design 2026-11-21 §7.8, §7.9; security
 * review of the native sessions, H1). Inside the transaction that ends the authority — `disable-all`, a workflow's
 * version revoked (turned off, removed, replaced by a tightening), a run cancelled, expired or failed outside a settle:
 *
 * - each **waiting** turn it reaches is ended `stopped` with the ending's reason, and its sealed item is dropped, so no
 *   turn starts for it after the commit;
 * - each **running** turn it reaches has its token spent at once, so its session reads nothing more through its lane,
 *   its sealed item dropped, and the ending's reason recorded on it: a reason on a running turn asks it to stop, and
 *   the turn pump's watch stops it by that (`NativeSessionService`). Its row is ended when its process has.
 *
 * Plain SQL over the native sessions' tables, so the run and revocation code can call it without the sessions' store.
 */

/** Which turns an ending reaches: every one, the sessions of a workflow's versions, or the turns one run delivered. */
export type NativeTurnScope =
  | { readonly all: true }
  | { readonly ruleId: string; readonly versions: readonly number[] }
  | { readonly runId: string };

/** A reason as the turns' column takes it: closed words; anything else is said as the run having ended. */
const REASON = /^[A-Z0-9_]{1,64}$/u;

function where(scope: NativeTurnScope): { readonly sql: string; readonly args: readonly (string | number)[] } {
  if ('all' in scope) return { sql: '1 = 1', args: [] };
  if ('runId' in scope) return { sql: 'run_id = ?', args: [scope.runId] };
  const versions = [...new Set(scope.versions)].filter((version) => Number.isSafeInteger(version));
  if (versions.length === 0) return { sql: '1 = 0', args: [] };
  return {
    sql: `session_id IN (SELECT id FROM native_sessions WHERE rule_id = ? AND rule_version IN (${versions
      .map(() => '?')
      .join(', ')}))`,
    args: [scope.ruleId, ...versions],
  };
}

/**
 * Ends what `scope` reaches, as the module's comment says, inside the caller's transaction. Gives back how many waiting
 * turns it ended and how many running ones it asked to stop.
 */
export function endNativeTurnsInTransaction(
  database: DatabaseSync,
  scope: NativeTurnScope,
  reason: string,
  now: number,
): { readonly ended: number; readonly stopping: number } {
  const said = REASON.test(reason) ? reason : 'RUN_ENDED';
  const { sql, args } = where(scope);
  const reached = database
    .prepare(`SELECT id, state FROM native_turns WHERE state IN ('waiting', 'running') AND ${sql}`)
    .all(...args) as Array<{ id: string; state: 'waiting' | 'running' }>;
  let ended = 0;
  let stopping = 0;
  for (const turn of reached) {
    if (turn.state === 'waiting') {
      ended += database
        .prepare(
          "UPDATE native_turns SET state = 'ended', outcome = 'stopped', reason = ?, ended_at = ? WHERE id = ? AND state = 'waiting'",
        )
        .run(said, now, turn.id).changes as number;
    } else {
      stopping += database
        .prepare(
          `UPDATE native_turns SET reason = COALESCE(reason, ?), token_hash = lower(hex(randomblob(32)))
            WHERE id = ? AND state = 'running'`,
        )
        .run(said, turn.id).changes as number;
    }
    database.prepare('DELETE FROM native_session_items WHERE turn_id = ?').run(turn.id);
  }
  return { ended, stopping };
}

/** The sessions whose running turn an ending asked to stop: what the turn pump's watch stops. */
export function nativeStopsAsked(database: DatabaseSync): readonly string[] {
  return (
    database
      .prepare("SELECT session_id FROM native_turns WHERE state = 'running' AND reason IS NOT NULL")
      .all() as Array<{ session_id: string }>
  ).map((row) => row.session_id);
}
