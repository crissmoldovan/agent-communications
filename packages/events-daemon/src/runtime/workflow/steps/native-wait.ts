import type { FlowStep, JsonValue } from '@agentcomms/events';
import type { EventDatabase } from '../../../store/database.ts';
import type { NativeSessionStore } from '../../native-sessions.ts';
import type { ProjectionCipher } from '../../projections.ts';
import type { StepContext, StepExecutor, StepResult, WakeReason } from '../contracts.ts';
import { addRunSummary } from '../runs.ts';

/*
 * Wait, natively (design 2026-11-21 §5.4): a turn's end or a free session, for a session Agent Comms started. A time,
 * and a session it did not start, are the wait step's own (`fallback`).
 *
 * - **A turn's end:** the turn the deliver step recorded, once it has ended — `completed`, `failed` or `stopped`; or,
 *   with `report`, the word a completed turn reported (`failed` without one, or for a turn that did not complete), its
 *   summary sealed in the run's record and never in the step's output. `timed-out` at the step's timeout.
 * - **A free session:** `free` when that started session has no turn running or waiting; one handed over is never free,
 *   and the wait ends at once, `timed-out`.
 * The turn pump marks these waits over when a turn ends, and the run looks again.
 */

const SUMMARY_MAX = 2_000;

type WaitStep = Extract<FlowStep, { kind: 'wait' }>;

export interface NativeWaitDeps {
  readonly store: EventDatabase;
  readonly cipher: ProjectionCipher;
  readonly sessions: NativeSessionStore;
}

function text(value: JsonValue | undefined): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** When the step's timeout ends: its first claim plus its timeout, within the run's deadline. */
function deadline(store: EventDatabase, ctx: StepContext, step: WaitStep): number {
  const row = store.database
    .prepare('SELECT started_at FROM workflow_steps WHERE run_id = ? AND step_id = ?')
    .get(ctx.run.id, ctx.stepId) as { started_at: number | null } | undefined;
  return Math.min((row?.started_at ?? ctx.now()) + step.timeoutMs, ctx.run.expiresAt);
}

async function native(
  deps: NativeWaitDeps,
  ctx: StepContext,
  wake: WakeReason | null,
  fallback: (wake: WakeReason | null) => Promise<StepResult>,
): Promise<StepResult> {
  if (ctx.step.kind !== 'wait') return { kind: 'failed', code: 'STEP_KIND_MISMATCH' };
  const step = ctx.step;
  const waitsFor = step.for;
  if ('time' in waitsFor) return fallback(wake);
  if ('sessionIdle' in waitsFor) {
    const session = text(ctx.output(waitsFor.sessionIdle)?.session);
    const record = session === null ? null : deps.sessions.session(session);
    if (record === null) return fallback(wake);
    if (wake?.kind === 'time' || record.state !== 'ready')
      return { kind: 'settled', outcome: 'timed-out', output: { for: 'session-idle', reported: null } };
    const busy = deps.sessions.runningTurn(record.id) !== null || deps.sessions.waitingTurns(record.id).length > 0;
    if (!busy) return { kind: 'settled', outcome: 'free', output: { for: 'session-idle', reported: null } };
    return { kind: 'wait', wait: 'session-idle', key: record.id, wakeAt: deadline(deps.store, ctx, step) };
  }
  const given = ctx.output(waitsFor.turnEnd);
  const session = text(given?.session);
  const turnId = text(given?.turn);
  if (session === null || deps.sessions.session(session) === null) return fallback(wake);
  const turn = turnId === null ? null : deps.sessions.turn(turnId);
  if (turn === null) return { kind: 'settled', outcome: 'failed', output: { for: 'turn-end', reported: null } };
  if (turn.state !== 'ended') {
    if (wake?.kind === 'time')
      return { kind: 'settled', outcome: 'timed-out', output: { for: 'turn-end', reported: null } };
    return { kind: 'wait', wait: 'turn-end', key: turn.id, wakeAt: deadline(deps.store, ctx, step) };
  }
  const deliver = ctx.rule.flow?.steps[waitsFor.turnEnd];
  const report = deliver?.kind === 'deliver' ? deliver.report : undefined;
  if (report !== undefined) {
    // The reported word only of a turn that completed (security review, M3): a failed or stopped one settles failed,
    // and its summary is never kept in the run's record, so no step sends it on.
    const reported =
      turn.outcome === 'completed' && turn.reported !== null && (report as readonly string[]).includes(turn.reported)
        ? turn.reported
        : null;
    if (reported === null)
      return { kind: 'settled', outcome: 'failed', output: { for: 'turn-end', reported: null, reason: turn.reason } };
    const summary = (await deps.sessions.itemOfTurn(turn.id))?.content.summary;
    if (summary !== undefined && summary.length > 0)
      await addRunSummary(deps.store, deps.cipher, ctx.run.id, ctx.stepId, summary.slice(0, SUMMARY_MAX));
    return { kind: 'settled', outcome: reported, output: { for: 'turn-end', reported, reason: turn.reason } };
  }
  return {
    kind: 'settled',
    outcome: turn.outcome ?? 'failed',
    output: { for: 'turn-end', reported: null, reason: turn.reason },
  };
}

/** The wait step's executor with native sessions: started sessions here, everything else the wait step's own. */
export function createNativeWaitExecutor(deps: NativeWaitDeps, fallback: StepExecutor<'wait'>): StepExecutor<'wait'> {
  return {
    kind: 'wait',
    run: (ctx) => native(deps, ctx, null, () => fallback.run(ctx)),
    resume: (ctx, wake) =>
      native(deps, ctx, wake, (given) => (given === null ? fallback.run(ctx) : fallback.resume(ctx, given))),
  };
}
