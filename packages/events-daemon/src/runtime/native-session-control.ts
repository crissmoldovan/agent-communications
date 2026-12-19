import {
  CommsError,
  claudeLines,
  claudeTranscriptPath,
  isoTime,
  newBoundary,
  type SessionLine,
  sessionText,
  type TranscriptRefusal,
  type TranscriptTail,
  transcriptTail,
} from '@agentcomms/core';
import { isTargetSessionKey, NATIVE_SESSION_ID, NATIVE_SUMMARY_MAX } from '../domain/native-session.ts';
import type { NativeSessionService, NativeSessionV1 } from './native-session-service.ts';
import { nativeSessionView } from './native-session-service.ts';
import type { ChangedFile } from './native-session-walk.ts';
import type { NativeSessionLimits, NativeSessionStore, NativeTurnRecord } from './native-sessions.ts';
import { RUN_ID_PATTERN } from './workflow/run-show.ts';

/*
 * The owner's side of the person's session commands (design 2026-11-21 §6, §7.7, §7.9, §10). Content-free but for the
 * paths a turn changed or was refused, which the session chose as a sender steered it: each through the plain-text
 * sanitiser and inside the untrusted-content envelope. Every answer is bounded, so it fits one control frame.
 *
 * - **Show** is the session's record, its newest turns, what its last turn that ran changed, made and was refused, the
 *   summary that turn wrote, and its transcript's tail, read as `activity transcript` reads one (§10): the path derived
 *   from the record's id and worktree, no link below Claude Code's folder followed, a regular file of this user's, its
 *   last bytes only, every text through the plain-text sanitiser and the envelope. Read for the person's screen,
 *   stored nowhere, and fitted to one control frame, the oldest lines going first.
 * - **Stop** ends the running turn (`STOPPED_BY_YOU`): a tightening, at once.
 * - **Hand over** is what Open session and Copy the command run first (§6.3): marked before anything opens, never while
 *   a turn runs; the turns still waiting become Waiting for you items, the session's messages are recorded in core's
 *   take store as handed to it (WS36), and no turn starts in it again. The result names the worktree and the checked
 *   program, which the app's own path builds the command from, and how many items now wait for the person.
 * - **Summary** releases a held summary (it goes as it is) or drops it (it goes empty). Releasing is a loosening, and
 *   comes only from the person's own origin (the caller checks it). Show names each summary of the session still held,
 *   by its run and step, with the very text that step would send (`heldSummaryText`), so the person sees what Release
 *   sends; the list names the runs that hold one, so only their pages say so.
 * - **Hand over, checked first** (`check`): what Open session would open — the worktree and the checked program — with
 *   nothing marked, or why it cannot be (a turn running, no program to trust, by its reason). The app asks this, and
 *   builds the command, before it hands anything over; checking opens nothing (§6.3).
 * - **Settings:** Start sessions off is a tightening — every running turn stops, at once; on, and any limit raised, is a
 *   loosening, and comes only from the person's own origin (the caller checks it, as every `integration set` does).
 */

const STEP = /^[a-z][a-z0-9-]{0,31}$/u;

/** The most sessions a list gives, newest first; the most turns a show gives, newest; and what one turn shows. */
export const NATIVE_LIST_MAX = 50;
export const NATIVE_SHOW_TURNS_MAX = 10;
export const NATIVE_SHOW_CHANGED_MAX = 100;
export const NATIVE_SHOW_REFUSED_MAX = 50;
/** The most of a path a show carries, in code points. */
const PATH_SHOWN_MAX = 300;
/** The most held summaries a show gives, newest first, and the most of each it shows, in code points. */
export const NATIVE_SHOW_HELD_MAX = 5;
const HELD_SHOWN_MAX = 8_000;
/** The most bytes a show's answer takes as JSON: one control frame (64 KiB), with room for the frame's own words. */
export const NATIVE_SHOW_BYTES_MAX: number = 60 * 1024;

/** The limits the person may set, by their names on the wire, each with its column's range (migration 45). */
export const NATIVE_LIMIT_RANGES: Readonly<Record<keyof NativeSessionLimits, readonly [number, number]>> =
  Object.freeze({
    turnsPerWorkflowHour: [0, 20],
    turnsPerHour: [0, 60],
    turnsAtOnce: [0, 3],
    turnsPerSenderHour: [0, 10],
    waitingMax: [0, 5],
    turnMinutes: [1, 60],
  });

/** One turn as `session show` shows a started session's: closed words, ids, counts and times. */
export interface NativeTurnShownV1 {
  readonly id: string;
  /** Its run and deliver step; both null for a turn of a session a rule's session target started outside a flow. */
  readonly run: string | null;
  readonly step: string | null;
  readonly state: NativeTurnRecord['state'];
  readonly outcome: NativeTurnRecord['outcome'];
  readonly reason: string | null;
  readonly reported: string | null;
  readonly changedCount: number;
  readonly refusedCount: number;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
}

/** A file the latest turn changed or made: its path enveloped (null when nothing of it can be shown). */
export interface NativeChangedShownV1 {
  readonly path: string | null;
  readonly change: ChangedFile['change'];
  readonly kind: ChangedFile['kind'];
}

/** A use the latest turn wanted and was refused: the tool, and the path it named, enveloped. */
export interface NativeRefusedShownV1 {
  readonly tool: string;
  readonly path: string | null;
}

/**
 * A started session's transcript as `session show` reads it (§10): its last lines, or why there are none —
 * `NO_TRANSCRIPT` when Claude Code has written none there yet, `REFUSED` when the file is not a plain one of this user's.
 */
export interface NativeTranscriptShownV1 {
  readonly found: boolean;
  readonly reason: TranscriptRefusal | null;
  /** Oldest first: what it was asked, said and did, each text enveloped (`session-lines.ts`). */
  readonly lines: readonly SessionLine[];
  /** Older lines than these are in the transcript, or were left out to fit. */
  readonly partial: boolean;
  /** When its newest record was written. */
  readonly lastAt: string | null;
}

/**
 * A summary of the session held as a likely secret (§5.3): its run, the step that would send it on, and the text that
 * step would send, enveloped; null when it can no longer be read.
 */
export interface NativeHeldShownV1 {
  readonly run: string;
  readonly step: string;
  readonly summary: string | null;
}

/** What `native-session` answers, by its action. */
export type NativeSessionResultV1 =
  | { readonly sessions: readonly NativeSessionV1[]; readonly more: boolean }
  | {
      readonly session: NativeSessionV1;
      readonly turns: readonly NativeTurnShownV1[];
      readonly changed: readonly NativeChangedShownV1[];
      readonly refused: readonly NativeRefusedShownV1[];
      /** The summary its last turn that ran wrote, as a sender steered it: enveloped; null when it wrote none. */
      readonly summary: string | null;
      readonly transcript: NativeTranscriptShownV1;
      /** Its summaries held for the person, newest first: each the text Release would send. */
      readonly held: readonly NativeHeldShownV1[];
    }
  | { readonly session: string; readonly stopped: boolean }
  | {
      readonly session: string;
      readonly handedOver: true;
      readonly worktree: string;
      readonly program: string | null;
      readonly waitingForYou: number;
    }
  /** A hand-over checked (`check`): what it would open, with nothing handed over. */
  | { readonly session: string; readonly handedOver: false; readonly worktree: string; readonly program: string }
  | { readonly run: string; readonly step: string; readonly settled: boolean }
  | { readonly startSessions: 'on' | 'off'; readonly limits: NativeSessionLimits };

/** What handing a session over came to: whether it was, and how many waiting items went to Waiting for you. */
export interface NativeHandOverResult {
  readonly handedOver: boolean;
  readonly waitingForYou: number;
}

export interface NativeSessionControlDeps {
  readonly sessions: NativeSessionStore;
  readonly service: NativeSessionService;
  /** The checked program's path, for the handover's command; null when none may be trusted. */
  readonly program: () => Promise<string | null>;
  /**
   * The program a hand-over's check asks for (§6.1, §7.6): its path, or why none may be run — not where it may be
   * trusted, or a version not checked. Left out, `program` answers, and none is `PROGRAM_UNAVAILABLE`.
   */
  readonly programCheck?:
    | (() => Promise<
        | { readonly ok: true; readonly program: string }
        | { readonly ok: false; readonly reason: 'PROGRAM_UNAVAILABLE' | 'PROGRAM_VERSION_NOT_CHECKED' }
      >)
    | undefined;
  /** The text a held summary holds, by its run and step (`heldSummaryText`). Left out, none is shown. */
  readonly heldSummary?: ((runId: string, stepId: string) => Promise<string | null>) | undefined;
  /** Hands a session over (§6.3): marked, its waiting turns made Waiting for you items, its hand-off recorded. */
  readonly handOver: (sessionId: string) => Promise<NativeHandOverResult>;
  /**
   * The session's transcript's tail (§10), with the answer's boundary: `readStartedTranscript` over the event service's
   * home. Left out, none is read.
   */
  readonly transcript?:
    | ((sessionId: string, worktree: string, boundary: string) => Promise<TranscriptTail>)
    | undefined;
  readonly now: () => number;
}

/**
 * A started session's transcript's tail, as `activity transcript` reads a session's (§10): Claude Code's file for that id
 * in the worktree's project folder below `<home>/.claude/projects`, derived and never given, opened without following
 * a link, a regular file of this user's, its last bytes only.
 */
export async function readStartedTranscript(
  home: string,
  sessionId: string,
  worktree: string,
  boundary: string,
): Promise<TranscriptTail> {
  const where = await claudeTranscriptPath(home, sessionId, worktree);
  if (where === null) return { found: false, reason: 'NO_TRANSCRIPT' };
  return transcriptTail(where, claudeLines, boundary);
}

function sessionId(value: unknown): string {
  if (typeof value !== 'string' || !NATIVE_SESSION_ID.test(value))
    throw new CommsError('USAGE', 'a session is named by its id');
  return value;
}

function only(args: Readonly<Record<string, unknown>>, keys: readonly string[]): void {
  for (const key of Object.keys(args))
    if (!keys.includes(key)) throw new CommsError('USAGE', `session commands take no ${key}`);
}

/** Whether `next` loosens `current`: switched on, or any limit raised. */
export function nativeSettingsLoosen(
  current: { readonly on: boolean; readonly limits: NativeSessionLimits },
  next: { readonly on?: boolean; readonly limits?: Partial<NativeSessionLimits> },
): boolean {
  if (next.on === true && !current.on) return true;
  return Object.entries(next.limits ?? {}).some(
    ([name, value]) => typeof value === 'number' && value > current.limits[name as keyof NativeSessionLimits],
  );
}

/** Whether a request is a loosening the person alone may make: sessions on, a limit raised, a held summary released. */
export function nativeSessionLoosens(
  args: Readonly<Record<string, unknown>>,
  current: { readonly on: boolean; readonly limits: NativeSessionLimits },
): boolean {
  if (args.action === 'summary') return args.answer === 'release';
  if (args.action !== 'settings') return false;
  const limits = args.limits;
  return nativeSettingsLoosen(current, {
    ...(args.startSessions === 'on' ? { on: true } : {}),
    ...(typeof limits === 'object' && limits !== null && !Array.isArray(limits)
      ? { limits: limits as Partial<NativeSessionLimits> }
      : {}),
  });
}

function turnShown(turn: NativeTurnRecord): NativeTurnShownV1 {
  return {
    id: turn.id,
    run: isTargetSessionKey(turn.stepId) ? null : turn.runId,
    step: isTargetSessionKey(turn.stepId) ? null : turn.stepId,
    state: turn.state,
    outcome: turn.outcome,
    reason: turn.reason,
    reported: turn.reported,
    changedCount: turn.changed.length,
    refusedCount: turn.denials.length,
    startedAt: turn.startedAt === null ? null : isoTime(turn.startedAt),
    endedAt: turn.endedAt === null ? null : isoTime(turn.endedAt),
  };
}

/** A session's last turn that ran — not one dropped while it waited, which changed nothing (§6.3). */
function lastRan(turns: readonly NativeTurnRecord[]): NativeTurnRecord | undefined {
  return [...turns].reverse().find((turn) => turn.state === 'ended' && turn.startedAt !== null);
}

/**
 * A session as the person's list and show give it: its record, what its last turn that ran reported and was refused,
 * how many turns wait and when its running one began.
 */
function viewOf(record: Parameters<typeof nativeSessionView>[0], deps: NativeSessionControlDeps): NativeSessionV1 {
  const latest = lastRan(deps.sessions.turnsOf(record.id));
  const startedAt = deps.sessions.runningTurn(record.id)?.startedAt ?? null;
  return {
    ...nativeSessionView(record, deps.service.running(record.id), {
      reported: latest?.reported ?? null,
      refused: latest?.denials.length ?? 0,
      held: deps.sessions.holdsSummary(record.id),
    }),
    waiting: deps.sessions.waitingTurns(record.id).length,
    turnStartedAt: startedAt === null ? null : isoTime(startedAt),
    heldRuns: [...new Set(deps.sessions.heldSummaries(record.id).map((held) => held.runId))],
  };
}

/** How many bytes an answer takes as JSON. */
function bytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

/**
 * A show's answer fitted to one control frame (`NATIVE_SHOW_BYTES_MAX`): the transcript's oldest lines go first, the
 * transcript then marked partial; then the last of the refused uses, then of the changed files, which the turns' counts
 * still name in full.
 */
function fitted(answer: Extract<NativeSessionResultV1, { readonly turns: unknown }>) {
  const lines = [...answer.transcript.lines];
  const changed = [...answer.changed];
  const refused = [...answer.refused];
  const held = [...answer.held];
  let partial = answer.transcript.partial;
  const now = () => ({ ...answer, changed, refused, held, transcript: { ...answer.transcript, lines, partial } });
  while (bytesOf(now()) > NATIVE_SHOW_BYTES_MAX) {
    if (lines.length > 0) {
      lines.shift();
      partial = true;
    } else if (held.length > 1) held.pop();
    else if (refused.length > 0) refused.pop();
    else if (changed.length > 0) changed.pop();
    else break;
  }
  return now();
}

/**
 * `session show`: the record, its newest turns, what its last turn that ran changed and was refused and the summary it
 * wrote, and its transcript's tail.
 */
async function shown(
  record: Parameters<typeof nativeSessionView>[0],
  deps: NativeSessionControlDeps,
): Promise<NativeSessionResultV1> {
  const turns = deps.sessions.turnsOf(record.id);
  const latest = lastRan(turns);
  // One boundary for the answer, as Active work's session reads draw theirs.
  const boundary = newBoundary();
  const path = (value: string) => sessionText(value, PATH_SHOWN_MAX, 'session-path', boundary);
  const written = latest === undefined ? undefined : (await deps.sessions.itemOfTurn(latest.id))?.content.summary;
  const tail: TranscriptTail =
    deps.transcript === undefined
      ? { found: false, reason: 'NO_TRANSCRIPT' }
      : await deps
          .transcript(record.id, record.worktree, boundary)
          .catch((): TranscriptTail => ({ found: false, reason: 'REFUSED' }));
  // Each summary still held, with the text its step would send: what the person sees beside Release (§5.3).
  const held: NativeHeldShownV1[] = [];
  for (const hold of deps.sessions.heldSummaries(record.id).slice(0, NATIVE_SHOW_HELD_MAX)) {
    const text =
      deps.heldSummary === undefined
        ? null
        : await deps.heldSummary(hold.runId, hold.stepId).catch((): string | null => null);
    held.push({
      run: hold.runId,
      step: hold.stepId,
      summary: text === null ? null : sessionText(text, HELD_SHOWN_MAX, 'session-summary', boundary),
    });
  }
  return fitted({
    session: viewOf(record, deps),
    turns: turns.slice(-NATIVE_SHOW_TURNS_MAX).map(turnShown),
    changed: (latest?.changed ?? [])
      .slice(0, NATIVE_SHOW_CHANGED_MAX)
      .map((file) => ({ path: path(file.path), change: file.change, kind: file.kind })),
    refused: (latest?.denials ?? [])
      .slice(0, NATIVE_SHOW_REFUSED_MAX)
      .map((denial) => ({ tool: denial.tool, path: denial.path === null ? null : path(denial.path) })),
    summary:
      written === undefined || written === ''
        ? null
        : sessionText(written, NATIVE_SUMMARY_MAX, 'session-summary', boundary),
    transcript: tail.found
      ? { found: true, reason: null, lines: tail.lines, partial: tail.partial, lastAt: tail.lastAt }
      : { found: false, reason: tail.reason, lines: [], partial: false, lastAt: null },
    held,
  });
}

/** Why a hand-over's check finds no program to open it with, in words that are true of each reason (§7.6). */
const NO_PROGRAM_WORDS: Readonly<Record<'PROGRAM_UNAVAILABLE' | 'PROGRAM_VERSION_NOT_CHECKED', string>> = {
  PROGRAM_UNAVAILABLE:
    "Claude Code isn't on this Mac where Agent Comms may trust it, so there is no command to open the session with: nothing was handed over",
  PROGRAM_VERSION_NOT_CHECKED:
    "This version of Claude Code isn't checked for sessions yet, so Agent Comms doesn't open the session with it: nothing was handed over",
};

export async function handleNativeSession(
  args: Readonly<Record<string, unknown>>,
  deps: NativeSessionControlDeps,
): Promise<NativeSessionResultV1> {
  const { sessions, service } = deps;
  switch (args.action) {
    case 'list': {
      only(args, ['action']);
      const all = sessions.list();
      return {
        sessions: all.slice(0, NATIVE_LIST_MAX).map((record) => viewOf(record, deps)),
        more: all.length > NATIVE_LIST_MAX,
      };
    }
    case 'show': {
      only(args, ['action', 'session']);
      const record = sessions.session(sessionId(args.session));
      if (record === null) throw new CommsError('NOT_FOUND', 'Agent Comms started no session with that id');
      return shown(record, deps);
    }
    case 'stop': {
      only(args, ['action', 'session']);
      const id = sessionId(args.session);
      return { session: id, stopped: service.stop(id) };
    }
    case 'hand-over': {
      only(args, ['action', 'session', 'check']);
      if (args.check !== undefined && args.check !== true) throw new CommsError('USAGE', 'check is true, or left out');
      const id = sessionId(args.session);
      const record = sessions.session(id);
      if (record === null) throw new CommsError('NOT_FOUND', 'Agent Comms started no session with that id');
      const busy = () =>
        new CommsError('USAGE', 'a session is handed over only between turns, before it has ended', {
          details: { reason: 'SESSION_BUSY' },
        });
      if (service.running(id)) throw busy();
      if (args.check === true) {
        // What Open session would open, with nothing marked: refused as the hand-over would be, and when there is no
        // program to open it with, by its reason.
        if (record.state === 'ended' || record.state === 'refused') throw busy();
        const checked =
          deps.programCheck === undefined
            ? await deps
                .program()
                .then((program) =>
                  program === null
                    ? ({ ok: false, reason: 'PROGRAM_UNAVAILABLE' } as const)
                    : ({ ok: true, program } as const),
                )
            : await deps.programCheck();
        if (!checked.ok)
          throw new CommsError('CONFIG', NO_PROGRAM_WORDS[checked.reason], {
            details: { reason: checked.reason },
          });
        return { session: id, handedOver: false, worktree: record.worktree, program: checked.program };
      }
      const handed = await deps.handOver(id);
      if (!handed.handedOver) throw busy();
      return {
        session: id,
        handedOver: true,
        worktree: record.worktree,
        program: await deps.program(),
        waitingForYou: handed.waitingForYou,
      };
    }
    case 'summary': {
      only(args, ['action', 'run', 'step', 'answer']);
      if (
        typeof args.run !== 'string' ||
        !RUN_ID_PATTERN.test(args.run) ||
        typeof args.step !== 'string' ||
        !STEP.test(args.step)
      )
        throw new CommsError('USAGE', 'a held summary is named by its run and its step');
      if (args.answer !== 'release' && args.answer !== 'drop')
        throw new CommsError('USAGE', 'a held summary is released or dropped');
      const settled = sessions.settleSummary(
        args.run,
        args.step,
        args.answer === 'release' ? 'released' : 'dropped',
        deps.now(),
      );
      return { run: args.run, step: args.step, settled };
    }
    case 'settings': {
      only(args, ['action', 'startSessions', 'limits']);
      const on = args.startSessions === undefined ? undefined : args.startSessions === 'on';
      if (args.startSessions !== undefined && args.startSessions !== 'on' && args.startSessions !== 'off')
        throw new CommsError('USAGE', 'Start sessions is on or off');
      const limits: Partial<Record<keyof NativeSessionLimits, number>> = {};
      if (args.limits !== undefined) {
        if (typeof args.limits !== 'object' || args.limits === null || Array.isArray(args.limits))
          throw new CommsError('USAGE', 'the limits are named numbers');
        for (const [name, value] of Object.entries(args.limits)) {
          const range = Object.hasOwn(NATIVE_LIMIT_RANGES, name)
            ? NATIVE_LIMIT_RANGES[name as keyof NativeSessionLimits]
            : undefined;
          if (
            range === undefined ||
            !Number.isSafeInteger(value) ||
            (value as number) < range[0] ||
            (value as number) > range[1]
          )
            throw new CommsError('USAGE', `${name} is a whole number from ${range?.[0] ?? 0} to ${range?.[1] ?? 0}`);
          limits[name as keyof NativeSessionLimits] = value as number;
        }
      }
      const next = sessions.setSettings({ ...(on === undefined ? {} : { on }), limits }, deps.now());
      // Off is a tightening, applied at once: every running turn stops (§7.9).
      if (on === false) service.stopAll();
      else service.kick();
      return { startSessions: next.on ? 'on' : 'off', limits: next.limits };
    }
    default:
      throw new CommsError('USAGE', 'a session command is list, show, stop, hand-over, summary or settings');
  }
}
