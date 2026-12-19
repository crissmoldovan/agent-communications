import { isTakeChannel, type TakeChannel, type TakeMessageRef } from '@agentcomms/core';
import { type ClaudeStreamSwitch, isInside } from '../../agent-sessions.ts';
import { isPromptableSession, type RelayClient, RelayError, type RelaySessionV1 } from '../../relay-client.ts';
import type { Output, StepContext, StepExecutor, StepResult } from '../contracts.ts';
import { lastActive, newestFirst, relayRetry, resolvePlace } from './session-place.ts';

/**
 * Find a session (workflows design §6.2): a relay session in the place the step names, run by its provider. Of
 * several, the most recently active wins; with `only: 'idle'` a busy one is passed over, so the step finds `idle` or
 * `none` — the prototype's "Find another session". `busy` is a session with a live run, `watched` a window the relay
 * only watches, which takes no prompt. It reads only: it starts nothing and prompts nothing. A relay that cannot be
 * used is tried again, 12 times in all, then the step fails with the relay's reason.
 *
 * In this conversation (`{ thread: true }`, W36), the session is the one that took an earlier message of the run's
 * thread, by core's take store: its Claude Code session id, matched to the relay session whose `nativeSessionId` it is.
 * The thread comes from the run's own record (the provider's ids, never sender text), and the take store is read for
 * the run's account only. The person holding it, a holder with no session id, a session the relay no longer knows and a
 * message with no thread all find `none`.
 *
 * The output is find's closed one: the relay session's id, or null, and the provider. No folder, and nothing of a take.
 *
 * It finds through Claude Stream alone: while its switch is off (design 2026-11-19 §4) the step stops at once,
 * `CLAUDE_STREAM_OFF`, before it looks at anything.
 */

/** Snapshots read per find, at most: claude-stream lists no status or cwd filter, so each candidate costs one. */
export const FIND_CANDIDATES_MAX = 8;

/** The person's relay, checked ready: what a session step asks of it. */
export interface StepRelay {
  readonly client: Pick<RelayClient, 'sessions' | 'snapshot' | 'createSession'>;
}

export interface SessionStepDeps {
  /** The person's relay, checked ready; refused with a `RelayError` when it cannot be used. */
  readonly relay: () => Promise<StepRelay>;
  /** Claude Stream's switch: `off`, and a find or start step stops with `CLAUDE_STREAM_OFF`. `on` when left out. */
  readonly claudeStream?: (() => ClaudeStreamSwitch) | undefined;
  /** The folders a session may work in: the person's; the relay's roots (asked of `ready`) only while it is on. */
  readonly sessionRoots: (ready?: StepRelay) => Promise<readonly string[]>;
  /** Agent Comms' own folders: no session works in them. */
  readonly deniedFolders: () => readonly string[];
  /**
   * Why no session may be found, started or sent to in a folder, by its words and its real path: the home folder itself,
   * or one that is or holds a folder kept from sessions (security review of discover projects §7, finding 3).
   */
  readonly sessionFolderProblem: (folder: string) => Promise<'home' | 'agent-comms' | null>;
  /** The window bound to a lane: its Claude Code session id, and since when; null when none is. */
  readonly laneBinding: (lane: string) => { readonly sessionId: string | null; readonly since: number } | null;
  /** Core's take store, read for who took a conversation (`TakeStore.threadHolder`); without one, nobody did. */
  readonly threadHolder?:
    | ((input: {
        readonly channel: TakeChannel;
        readonly accountId: string;
        readonly thread: string;
        readonly except: TakeMessageRef;
      }) => Promise<{ readonly sessionId: string; readonly folder: string | null } | null>)
    | undefined;
}

/**
 * The Claude Code session id of the agent window that took an earlier message of this run's conversation, and the
 * folder that window worked in; null when nobody did, or the window recorded no folder. The folder is compared, never
 * kept: it enters no output, event or record.
 */
async function threadTaker(
  ctx: StepContext,
  deps: SessionStepDeps,
): Promise<{ readonly sessionId: string; readonly folder: string } | null> {
  const channel = ctx.rule.source.channel;
  if (deps.threadHolder === undefined || !isTakeChannel(channel)) return null;
  const message = (await ctx.message?.()) ?? null;
  if (message === null || message.thread === null) return null;
  const accountId = ctx.run.accountId;
  try {
    const holder = await deps.threadHolder({
      channel,
      accountId,
      thread: message.thread,
      except: { channel, accountId, id: message.id },
    });
    if (holder === null || holder.folder === null) return null;
    return { sessionId: holder.sessionId, folder: holder.folder };
  } catch {
    // A take store that cannot be read names no one.
    return null;
  }
}

function found(outcome: 'idle' | 'busy' | 'none' | 'watched', session: string | null, provider: string): StepResult {
  const output: Output = { session, provider };
  return { kind: 'settled', outcome, output };
}

async function find(ctx: StepContext, deps: SessionStepDeps): Promise<StepResult> {
  const step = ctx.step;
  if (step.kind !== 'find-session') return { kind: 'failed', code: 'STEP_KIND' };
  if (deps.claudeStream?.() === 'off') return { kind: 'failed', code: 'CLAUDE_STREAM_OFF' };
  const none = () => found('none', null, step.provider);
  const place = await resolvePlace(ctx, step.in);
  if (place.kind === 'nowhere') return none();
  const taker = place.kind === 'thread' ? await threadTaker(ctx, deps) : null;
  if (place.kind === 'thread' && taker === null) return none();
  try {
    const { client } = await deps.relay();
    const sessions = await client.sessions();
    let matching: RelaySessionV1[];
    if (place.kind === 'thread') {
      // Security review of 0.36.0, M2: the approval names no folder here, so the session must be the taking window's,
      // in the folder it worked in, inside the allowed roots and outside Agent Comms' own folders.
      const where = taker?.folder;
      const roots = where === undefined ? [] : await deps.sessionRoots();
      const denied = deps.deniedFolders();
      if (
        where === undefined ||
        !roots.some((root) => isInside(where, root)) ||
        denied.some((folder) => isInside(where, folder) || isInside(folder, where)) ||
        (await deps.sessionFolderProblem(where)) !== null
      )
        return none();
      matching = sessions.filter(
        (session) =>
          session.nativeSessionId === taker?.sessionId && session.provider === step.provider && session.cwd === where,
      );
    } else if (place.kind === 'lane') {
      const binding = deps.laneBinding(place.lane);
      // No window, a window with no Claude Code session id, or a run from before the binding: no session.
      if (binding === null || binding.sessionId === null || ctx.run.startedAt < binding.since) return none();
      matching = sessions.filter(
        (session) => session.nativeSessionId === binding.sessionId && session.provider === step.provider,
      );
      // A lane's window working in the home folder itself, or in a folder kept from sessions, is never sent to: the step
      // fails, saying why, rather than finding it (review of 03543e7ba, 3).
      for (const session of matching) {
        const problem = await deps.sessionFolderProblem(session.cwd);
        if (problem !== null)
          return { kind: 'failed', code: problem === 'home' ? 'SESSION_FOLDER_HOME' : 'AGENT_COMMS_FOLDER' };
      }
    } else {
      // A home project's folder is for matching which project, never for a session (discover projects design §7.4).
      const folders = new Set<string>();
      for (const folder of place.folders) if ((await deps.sessionFolderProblem(folder)) === null) folders.add(folder);
      matching = sessions.filter((session) => session.provider === step.provider && folders.has(session.cwd));
    }
    const snapshots = [];
    for (const candidate of matching.filter(isPromptableSession).slice(0, FIND_CANDIDATES_MAX)) {
      const snapshot = await client.snapshot(candidate.id);
      if (snapshot !== null && isPromptableSession(snapshot.session)) snapshots.push(snapshot);
    }
    snapshots.sort(
      (left, right) => lastActive(right) - lastActive(left) || (left.session.id < right.session.id ? -1 : 1),
    );
    if (step.only === 'idle') {
      const idle = snapshots.find((snapshot) => snapshot.session.activeRunId === undefined);
      return idle === undefined ? none() : found('idle', idle.session.id, step.provider);
    }
    const best = snapshots[0];
    if (best !== undefined)
      return found(best.session.activeRunId === undefined ? 'idle' : 'busy', best.session.id, step.provider);
    const watched = matching.filter((session) => session.attached === 'observer').sort(newestFirst)[0];
    return watched === undefined ? none() : found('watched', watched.id, step.provider);
  } catch (error) {
    if (error instanceof RelayError) return relayRetry(ctx, error);
    throw error;
  }
}

/** The find-session step's executor. */
export function createFindSessionExecutor(deps: SessionStepDeps): StepExecutor<'find-session'> {
  return { kind: 'find-session', run: (ctx) => find(ctx, deps), resume: (ctx) => find(ctx, deps) };
}
