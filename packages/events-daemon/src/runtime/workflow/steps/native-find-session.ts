import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { NativeSessionRecord, NativeSessionStore } from '../../native-sessions.ts';
import { claudeProjectFolder, transcriptHash } from '../../native-turns.ts';
import type { Output, StepContext, StepExecutor, StepResult } from '../contracts.ts';
import { resolvePlace } from './session-place.ts';

/*
 * Find a session, natively (design 2026-11-21 §5.2). It reads only: it starts and prompts nothing.
 *
 * - **Started sessions** it may return: only those of the same workflow, version and workspace, started by this run or
 *   for the same thread from the same verified sender (`NativeSessionStore.candidates`). A started session's transcript that
 *   is gone is passed over; one whose hash differs from the one recorded after Agent Comms' last turn is handed over
 *   (§6.3), and found `watched`.
 * - **Other candidates:** for a lane place, the session bound to the lane; for `{ thread: true }`, the session that
 *   took an earlier message of the thread; and the Claude Code sessions the person ran in the place in the last hour, by
 *   their own records — each `watched`, a session the person runs, which takes work only through a lane.
 * - **Reading Claude Code's records, bounded:** the session files in the place's project folder, at most 500 names,
 *   each opened without following a link and only a regular file of this user's, read from the start only until the
 *   first record carrying both `cwd` and `sessionId` (at most 64 KiB), those two parsed and nothing else; one counts
 *   only when that `cwd` is the place's folder by real path, as Claude Code's folder names are lossy. No text is read.
 *
 * Outcomes (closed, unchanged): `idle` (a started session with no turn running), `busy`, `watched`, `none`; of several,
 * the most recently active; `only: 'idle'` passes over `busy` and `watched`.
 */

/** The most session files read in one project folder, the most of each read, and how recent a person's session is. */
export const FIND_RECORD_NAMES_MAX = 500;
export const FIND_RECORD_BYTES_MAX = 65_536;
export const FIND_RECENT_MS = 3_600_000;

const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/u;

/** One session the person ran: its id, and when its record last changed. */
export interface PersonSession {
  readonly id: string;
  readonly at: number;
}

/** The first line of a session file that carries both `cwd` and `sessionId`: those two, or null. */
function firstPlace(text: string): { readonly cwd: string; readonly sessionId: string } | null {
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null) continue;
    const { cwd, sessionId } = parsed as { cwd?: unknown; sessionId?: unknown };
    if (typeof cwd === 'string' && typeof sessionId === 'string') return { cwd, sessionId };
  }
  return null;
}

/**
 * The sessions the person ran in `folder` (a real path) in the last hour, by Claude Code's own records under `home`,
 * newest first: bounded as the module's comment says. Sessions in `except` (those Agent Comms started) are left out.
 */
export async function personSessionsIn(
  home: string,
  folder: string,
  now: number,
  except: ReadonlySet<string>,
): Promise<readonly PersonSession[]> {
  const where = claudeProjectFolder(home, folder);
  let names: string[];
  try {
    const found = await lstat(where);
    if (!found.isDirectory() || found.isSymbolicLink()) return [];
    names = (await readdir(where)).slice(0, FIND_RECORD_NAMES_MAX);
  } catch {
    return [];
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  const out: PersonSession[] = [];
  for (const name of names) {
    const id = SESSION_FILE.exec(name)?.[1];
    if (id === undefined || except.has(id)) continue;
    try {
      const handle = await open(join(where, name), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || (uid !== null && stat.uid !== uid) || now - stat.mtimeMs > FIND_RECENT_MS) continue;
        const buffer = Buffer.alloc(Math.min(FIND_RECORD_BYTES_MAX, stat.size));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const place = firstPlace(buffer.subarray(0, bytesRead).toString('utf8'));
        if (place === null || place.sessionId !== id) continue;
        const real = await realpath(place.cwd).catch(() => null);
        if (real === folder) out.push({ id, at: stat.mtimeMs });
      } finally {
        await handle.close();
      }
    } catch {
      // Gone, a link, or unreadable: passed over.
    }
  }
  return out.sort((left, right) => right.at - left.at);
}

export interface NativeFindDeps {
  readonly sessions: NativeSessionStore;
  readonly home: string;
  readonly workspaceOf: (accountId: string) => string | null;
  /** The person's session bound to a lane: its Claude Code session id, and since when; null when none is. */
  readonly laneBinding: (lane: string) => { readonly sessionId: string | null; readonly since: number } | null;
  /** The session that took an earlier message of the run's thread (core's take store, W36), by its id; or null. */
  readonly threadTaker?: ((ctx: StepContext) => Promise<string | null>) | undefined;
  readonly sessionFolderProblem: (folder: string) => Promise<'home' | 'agent-comms' | null>;
  /** The ids of every session Agent Comms started: left out of the person's own. */
  readonly startedIds: () => ReadonlySet<string>;
  /**
   * Hands a started session over with every step of §6.3 when its transcript changed after Agent Comms' last turn.
   * Best-effort here, as Find only reads: the person already has it. Left out, it is only marked.
   */
  readonly handOver?: ((sessionId: string) => Promise<void>) | undefined;
}

/** A session Find may return, as it sees it: how it is, its id, and when it was last active. */
export type FoundSession = {
  readonly outcome: 'idle' | 'busy' | 'watched';
  readonly session: string;
  readonly at: number;
};
type Found = FoundSession;

function settled(outcome: 'idle' | 'busy' | 'none' | 'watched', session: string | null, provider: string): StepResult {
  const output: Output = { session, provider };
  return { kind: 'settled', outcome, output };
}

/**
 * A started session as Find sees it (§5.2): passed over when its transcript is gone, handed over when it changed. A rule's
 * session target outside a flow reads its own sessions the same way.
 */
export async function asFound(
  deps: Pick<NativeFindDeps, 'sessions' | 'home' | 'handOver'>,
  session: NativeSessionRecord,
  now: number,
): Promise<Found | null> {
  const at = session.lastEndedAt ?? session.lastStartedAt ?? session.createdAt;
  if (session.state === 'handed-over') return { outcome: 'watched', session: session.id, at };
  if (session.transcript !== null) {
    const hash = await transcriptHash(deps.home, session.worktree, session.id);
    if (hash === null) return null;
    if (hash !== session.transcript) {
      if (deps.handOver === undefined) deps.sessions.handOver(session.id, now);
      else await deps.handOver(session.id).catch(() => undefined);
      return { outcome: 'watched', session: session.id, at };
    }
  }
  const running = deps.sessions.runningTurn(session.id);
  return running === null
    ? { outcome: 'idle', session: session.id, at }
    : { outcome: 'busy', session: session.id, at: Number.POSITIVE_INFINITY };
}

async function find(ctx: StepContext, deps: NativeFindDeps): Promise<StepResult> {
  const step = ctx.step;
  if (step.kind !== 'find-session') return { kind: 'failed', code: 'STEP_KIND' };
  const none = () => settled('none', null, step.provider);
  if (step.provider !== 'claude') return none();
  const now = ctx.now();
  const found: Found[] = [];
  const workspace = deps.workspaceOf(ctx.run.accountId);
  if (workspace !== null) {
    const message = (await ctx.message?.()) ?? null;
    const sender = message?.sender ?? null;
    const channel = ctx.rule.source.channel;
    const threadKey =
      message === null || message.thread === null ? null : `${channel}/${ctx.run.accountId}/${message.thread}`;
    for (const session of deps.sessions.candidates({
      ruleId: ctx.rule.ruleId,
      ruleVersion: ctx.rule.version,
      workspace,
      runId: ctx.run.id,
      threadKey,
      senderHash: sender === null ? null : await deps.sessions.senderHash(sender.id),
      senderVerified: sender?.verified === true,
    })) {
      const seen = await asFound(deps, session, now);
      if (seen !== null) found.push(seen);
    }
  }
  // Sessions the person runs: each watched.
  const place = await resolvePlace(ctx, step.in);
  if (place.kind === 'lane') {
    const binding = deps.laneBinding(place.lane);
    if (binding !== null && binding.sessionId !== null && ctx.run.startedAt >= binding.since)
      found.push({ outcome: 'watched', session: binding.sessionId, at: binding.since });
  } else if (place.kind === 'thread') {
    const taker = (await deps.threadTaker?.(ctx)) ?? null;
    if (taker !== null) found.push({ outcome: 'watched', session: taker, at: 0 });
  } else if (place.kind === 'folders') {
    const started = deps.startedIds();
    for (const folder of place.folders) {
      if ((await deps.sessionFolderProblem(folder)) !== null) continue;
      for (const session of await personSessionsIn(deps.home, folder, now, started))
        found.push({ outcome: 'watched', session: session.id, at: session.at });
    }
  }
  const pool = step.only === 'idle' ? found.filter((entry) => entry.outcome === 'idle') : found;
  const best = [...pool].sort((left, right) => right.at - left.at || (left.session < right.session ? -1 : 1))[0];
  return best === undefined ? none() : settled(best.outcome, best.session, step.provider);
}

/** The native find-session step's executor. */
export function createNativeFindSessionExecutor(deps: NativeFindDeps): StepExecutor<'find-session'> {
  return { kind: 'find-session', run: (ctx) => find(ctx, deps), resume: (ctx) => find(ctx, deps) };
}
