import { realpath } from 'node:fs/promises';
import { FLOW_LIMIT_DEFAULTS } from '@agentcomms/events';
import type { CanonicalFullRuleDocument } from '../../domain/activation-documents.ts';
import { targetSessionKey } from '../../domain/native-session.ts';
import type { ProjectV1 } from '../../domain/projects.ts';
import type { SessionTargetDocument } from '../../domain/session-target.ts';
import type { EventDatabase } from '../../store/database.ts';
import { isInside } from '../agent-sessions.ts';
import { worktreeRootOf } from '../project-holders.ts';
import { readProjects } from '../projects.ts';
import { sessionStartId } from '../session-dispatcher.ts';
import type { RunMessage } from './contracts.ts';
import { chargeInTransaction } from './limits.ts';
import { asFound, type FoundSession } from './steps/native-find-session.ts';
import { type NativeStartDeps, type NativeStartPlace, startNativeSession } from './steps/native-start-session.ts';

/*
 * A rule's session target outside a flow, natively (design 2026-11-21 §5.1, the last bullet): 0.33.0's `find: { folder }`
 * with `ifNone: start`. It has no run and no step, so it passes the same checks Start a session does — through the same
 * code, `startNativeSession` — and makes the same detached worktree, of the project its folder resolves to; it has no
 * Make a worktree step, so Edit files is refused at approval (`ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE`).
 *
 * - **Its record** is kept under the target's own key in the step's place (`targetSessionKey`) and the delivery that
 *   started it in the run's (`sessionStartId`), so a retry of that delivery adopts it (W8).
 * - **A session it may give the match to** is found by Find's rules (§5.2), among those this target started: the same
 *   workflow, version and workspace, and either this delivery's own or one for the same thread from the same verified
 *   sender; its transcript gone, it is passed over; changed since Agent Comms' last turn, it is handed over and the match
 *   is the person's. Of several, the most recently active. A session the person runs is never given it: a target found
 *   by its folder only ever reaches the sessions Agent Comms started for it.
 * - **None:** one is started. Its limits are the version's defaults (`FLOW_LIMIT_DEFAULTS`: 2 sessions an hour, 5
 *   worktrees a day) and the Mac's ceilings, held, never dropped.
 *
 * What the match then is, and when its turn runs, is the dispatcher's: the item in the session's own lane, its turn
 * recorded, and `ifBusy` as §5.3 says.
 */

/** Whether a session target starts its own sessions natively when no session it started takes the match. */
export function startsOwnSessions(target: SessionTargetDocument): boolean {
  return 'folder' in target.find && target.ifNone === 'start';
}

/** The session targets of a workflow without a flow that start their own sessions (§5.1); none in a flow. */
export function sessionTargetsStarting(rule: CanonicalFullRuleDocument): readonly SessionTargetDocument[] {
  if ((rule as { readonly flow?: unknown }).flow !== undefined) return [];
  return rule.targets.filter(
    (target): target is SessionTargetDocument => target.kind === 'session' && startsOwnSessions(target),
  );
}

/**
 * The project a real folder resolves to, and where its session works (§5.1): the project with the nearest of its own
 * folders that holds it. A checkout, or a worktree of a project that has one, gives a detached worktree of that checkout
 * under its worktree root; a folder project, or none, gives no session (`NO_CHECKOUT`, `NO_PROJECT`).
 */
export function targetPlaceIn(projects: readonly ProjectV1[], real: string): NativeStartPlace {
  let nearest: { readonly project: ProjectV1; readonly folder: ProjectV1['folders'][number] } | null = null;
  for (const project of projects)
    for (const folder of project.folders)
      if (isInside(real, folder.folder) && (nearest === null || folder.folder.length > nearest.folder.folder.length))
        nearest = { project, folder };
  if (nearest === null) return { kind: 'refused', why: 'NO_PROJECT' };
  const { project } = nearest;
  const checkout =
    nearest.folder.kind === 'checkout'
      ? nearest.folder
      : nearest.folder.kind === 'worktree'
        ? project.folders.find((folder) => folder.kind === 'checkout')
        : undefined;
  if (checkout === undefined) return { kind: 'refused', why: 'NO_CHECKOUT' };
  const root = worktreeRootOf(checkout);
  if (root === null) return { kind: 'refused', why: 'NO_CHECKOUT' };
  return { kind: 'detached', root, checkout: checkout.folder, project };
}

/** The place of a target's folder now, by its real path: `FOLDER_MISSING` when it is not there. */
export async function targetPlace(database: EventDatabase['database'], folder: string): Promise<NativeStartPlace> {
  const real = await realpath(folder).catch(() => null);
  if (real === null) return { kind: 'refused', why: 'FOLDER_MISSING' };
  return targetPlaceIn(readProjects(database), real);
}

export interface NativeTargetDeps extends NativeStartDeps {
  readonly store: EventDatabase;
  readonly now: () => number;
  /** Hands a started session over with every step of §6.3 when its transcript changed after Agent Comms' last turn. */
  readonly handOver?: ((sessionId: string) => Promise<void>) | undefined;
}

/** What one delivery to a session target that starts its own sessions asks. */
export interface NativeTargetRequest {
  readonly deliveryId: string;
  readonly rule: CanonicalFullRuleDocument;
  readonly target: SessionTargetDocument;
  readonly accountId: string;
  /** The message, its thread and its sender, as the delivery's sealed record keeps them; null when it keeps none. */
  readonly message: RunMessage | null;
  /** Every fence again, before the session's record is written (the dispatcher's). */
  readonly fence: () => Promise<void>;
}

/**
 * The session a delivery goes to: one it may give the match to or one just started — `busy` when a turn runs in it —
 * with the keys its record is kept under; a closed refusal (§7.10); or a limit that holds it until `until`.
 */
export type NativeTargetAnswer =
  | {
      readonly kind: 'session';
      readonly session: string;
      readonly busy: boolean;
      readonly runId: string;
      readonly stepId: string;
    }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'wait'; readonly until: number };

export async function nativeTargetSession(
  request: NativeTargetRequest,
  deps: NativeTargetDeps,
): Promise<NativeTargetAnswer> {
  const { rule, target, message } = request;
  if (!('folder' in target.find) || target.ifNone !== 'start') return { kind: 'refused', reason: 'SESSION_GONE' };
  const folder = target.find.folder;
  const stepId = targetSessionKey(target);
  const runId = sessionStartId(request.deliveryId);
  const channel = rule.source.channel;
  const own = deps.sessions.sessionOf(runId, stepId);
  if (own === null) {
    if (!deps.sessions.settings().on) return { kind: 'refused', reason: 'SESSIONS_OFF' };
    if (target.provider !== 'claude') return { kind: 'refused', reason: 'PROVIDER_NOT_OFFERED' };
    const workspace = deps.workspaceOf(request.accountId);
    if (workspace !== null) {
      const sender = message?.sender ?? null;
      const now = deps.now();
      const found: FoundSession[] = [];
      for (const session of deps.sessions.candidates({
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        workspace,
        runId,
        threadKey:
          message === null || message.thread === null ? null : `${channel}/${request.accountId}/${message.thread}`,
        senderHash: sender === null ? null : await deps.sessions.senderHash(sender.id),
        senderVerified: sender?.verified === true,
      })) {
        // Only the sessions this target started: another target's worked under its own folder and mode.
        if (session.stepId !== stepId) continue;
        const seen = await asFound({ sessions: deps.sessions, home: deps.home, handOver: deps.handOver }, session, now);
        if (seen !== null) found.push(seen);
      }
      const best = [...found].sort((left, right) => right.at - left.at || (left.session < right.session ? -1 : 1))[0];
      const record = best === undefined ? null : deps.sessions.session(best.session);
      if (best !== undefined && record !== null)
        return {
          kind: 'session',
          session: record.id,
          busy: best.outcome === 'busy',
          runId: record.runId,
          stepId: record.stepId,
        };
    }
  }
  const answer = await startNativeSession(
    {
      runId,
      stepId,
      ruleId: rule.ruleId,
      ruleVersion: rule.version,
      channel,
      accountId: request.accountId,
      provider: target.provider,
      mode: target.mode,
      place: () => targetPlace(deps.store.database, folder),
      name: runId.slice(0, 8),
      message: async () => message,
      charge: (kind) =>
        deps.store.immediate(() =>
          chargeInTransaction(deps.store.database, rule.ruleId, kind, FLOW_LIMIT_DEFAULTS, deps.now()),
        ),
      fence: request.fence,
      now: deps.now,
    },
    deps,
  );
  if (answer.kind === 'refused') return { kind: 'refused', reason: answer.refusal };
  if (answer.kind === 'wait') return answer;
  return {
    kind: 'session',
    session: answer.session,
    busy: deps.sessions.runningTurn(answer.session) !== null,
    runId,
    stepId,
  };
}
