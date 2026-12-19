/**
 * Active work's session reads (screens rework design 2026-11-16 §10): a session's own last activities, for its area on
 * a piece of work's page (L5a). From Claude Stream's relay when the session runs there — the event service's `sessions
 * list`, matched by the Claude Code session id the take recorded, then `session events` — and otherwise from the
 * session's own transcript on this Mac (core's `activity transcript`, by the activity key).
 *
 * What is read stays on screen only: in this page's state while it is open, never in the app's kept readings, its
 * storage or a log, and gone when the page closes. Every text is the CLI's untrusted-content envelope, and the screen
 * draws it as a sender's words (`SenderWords`), never as markup.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useBridge } from './bridge-context.tsx';
import { useAppData } from './data.tsx';
import { supports } from './gates.ts';
import { isRelaySessionId, isSessionKey } from './grammar.ts';
import { type CliResult, errorMessage } from './ipc.ts';
import type { Millis } from './messages/read.ts';

export const SESSION_LINE_KINDS = ['asked', 'said', 'did', 'waiting', 'ended'] as const;
export type SessionLineKind = (typeof SESSION_LINE_KINDS)[number];
export const SESSION_TOOL_VERBS = [
  'read',
  'edited',
  'wrote',
  'ran',
  'searched',
  'fetched',
  'planned',
  'delegated',
  'used',
] as const;
export type SessionToolVerb = (typeof SESSION_TOOL_VERBS)[number];
const OUTCOMES = ['completed', 'failed', 'cancelled', 'interrupted'] as const;
export type SessionOutcome = (typeof OUTCOMES)[number];

/** One line a session read gave, as the area shows it. */
export interface SessionLineView {
  readonly key: string;
  readonly at: Millis | null;
  readonly kind: SessionLineKind;
  readonly verb: SessionToolVerb | null;
  /** The CLI's envelope, as it came: shown only as a sender's words. */
  readonly text: string | null;
  readonly partial: boolean;
  readonly failed: boolean;
  readonly running: boolean;
  readonly outcome: SessionOutcome | null;
}

/** What a session read found. */
export interface SessionActivity {
  readonly source: 'relay' | 'transcript';
  /** The app the session runs in, when the read says it. */
  readonly app: 'claude-code' | 'codex' | null;
  /** Oldest first. */
  readonly lines: readonly SessionLineView[];
  /** The session did more than these lines. */
  readonly partial: boolean;
  /** Whether it works now, by the relay's word; null when the read cannot say. */
  readonly busy: boolean | null;
  /** When its last turn ended, by the relay's word, or when its transcript was last written. */
  readonly endedAt: Millis | null;
  /** The link Open session opens, as the read gave it; null when nothing opens it. */
  readonly open: string | null;
}

export type SessionActivityRead =
  | { readonly state: 'none' }
  | { readonly state: 'loading' }
  | { readonly state: 'failed'; readonly message: string }
  | { readonly state: 'ready'; readonly activity: SessionActivity };

/** How often a working session's area is read again while the window can be seen: `ms`, which a test may shorten. */
export const SESSION_FOLLOW: { ms: number } = { ms: 8_000 };
/** The longest wait between two reads after failures in a row (security review of phase 8, LOW-3). */
export const SESSION_FOLLOW_MAX_MS = 60_000;

/** How a read ended: lines shown, nothing to read (the area falls back to core's activity), or it failed. */
export type FollowOutcome = 'ready' | 'none' | 'failed';

/** The wait before the next read: the follow interval, then 16, 32 and at most 60 s after failures in a row. */
export function followDelay(failures: number): number {
  return failures <= 1 ? SESSION_FOLLOW.ms : Math.min(SESSION_FOLLOW.ms * 2 ** (failures - 1), SESSION_FOLLOW_MAX_MS);
}

/** The timers a follow waits with: the window's own, or a test's. */
export interface FollowTimers {
  readonly setTimeout: (run: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimeout: (timer: ReturnType<typeof setTimeout>) => void;
}

/**
 * Follows a session (security review of phase 8, LOW-3): reads once, and — while `follow` — again `followDelay` after
 * each read has finished, never while one is still out. `flight` is the page's own read in flight, shared by every
 * follow the page starts, so one started while an earlier one's read is out waits for that read and takes its answer
 * rather than asking again. A read that finds nothing (`none`) ends the follow. The returned function ends it too.
 */
export function followSession(options: {
  readonly read: () => Promise<FollowOutcome>;
  readonly follow: boolean;
  readonly flight: { current: Promise<FollowOutcome> | null };
  readonly timers?: FollowTimers | undefined;
}): () => void {
  const timers: FollowTimers = options.timers ?? {
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (timer) => clearTimeout(timer),
  };
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const once = async () => {
    let outcome: FollowOutcome;
    const out = options.flight.current;
    if (out !== null) outcome = await out;
    else {
      const read = options.read().catch((): FollowOutcome => 'failed');
      options.flight.current = read;
      try {
        outcome = await read;
      } finally {
        if (options.flight.current === read) options.flight.current = null;
      }
    }
    if (stopped) return;
    failures = outcome === 'failed' ? failures + 1 : 0;
    if (outcome === 'none' || !options.follow) return;
    timer = timers.setTimeout(() => void once(), followDelay(failures));
  };
  void once();
  return () => {
    stopped = true;
    if (timer !== undefined) timers.clearTimeout(timer);
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function closed<T extends string>(list: readonly T[], value: unknown): T | null {
  return typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T) : null;
}

function millis(value: unknown): Millis | null {
  if (typeof value !== 'string') return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? (at as Millis) : null;
}

const ENVELOPE = /^<untrusted-content boundary="[A-Za-z0-9_-]{1,64}" field="session-[a-z]{1,16}">\n/u;

/** A read's lines, each checked: a closed kind, our own key, and a text only when it is an envelope. */
export function readSessionLines(value: unknown): SessionLineView[] | null {
  if (!Array.isArray(value)) return null;
  const lines: SessionLineView[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const kind = closed(SESSION_LINE_KINDS, entry.kind);
    if (kind === null || typeof entry.key !== 'string' || !/^[a-z]{1,8}-[0-9]{1,16}$/u.test(entry.key)) continue;
    const text = typeof entry.text === 'string' && ENVELOPE.test(entry.text) ? entry.text : null;
    lines.push({
      key: entry.key,
      at: millis(entry.at),
      kind,
      verb: closed(SESSION_TOOL_VERBS, entry.verb),
      text,
      partial: entry.partial === true,
      failed: entry.failed === true,
      running: entry.running === true,
      outcome: closed(OUTCOMES, entry.outcome),
    });
  }
  return lines;
}

/** `sessions list`: the relay session whose own id is the Claude Code session id the take recorded, or null. */
export function relaySessionFor(value: unknown, sessionId: string): string | null {
  if (!isRecord(value) || !Array.isArray(value.sessions)) return null;
  const wanted = sessionId.toLowerCase();
  for (const session of value.sessions)
    if (isRecord(session) && session.nativeSession === wanted && isRelaySessionId(String(session.session)))
      return session.session as string;
  return null;
}

/** `session events`: the session as it stands and its latest turn's lines. */
export function readRelayEvents(value: unknown): SessionActivity | null {
  if (!isRecord(value) || !isRecord(value.session)) return null;
  const lines = readSessionLines(value.lines);
  if (lines === null) return null;
  const turn = isRecord(value.turn) ? value.turn : null;
  const state = value.session.state;
  return {
    source: 'relay',
    app: value.session.provider === 'claude' ? 'claude-code' : value.session.provider === 'codex' ? 'codex' : null,
    lines,
    partial: value.partial === true,
    busy: state === 'busy' ? true : state === 'idle' ? false : null,
    endedAt: turn === null ? null : millis(turn.endedAt),
    // Claude Stream's app declares no link that opens a session (screens rework §10): nothing opens it from here.
    open: null,
  };
}

/** `activity transcript`: the session's own transcript's tail, or null when it found none. */
export function readTranscript(value: unknown): SessionActivity | null {
  if (!isRecord(value) || value.found !== true) return null;
  const lines = readSessionLines(value.lines);
  if (lines === null) return null;
  return {
    source: 'transcript',
    app: value.app === 'claude-code' || value.app === 'codex' ? value.app : null,
    lines,
    partial: value.partial === true,
    busy: null,
    endedAt: millis(value.lastAt),
    open: typeof value.open === 'string' && value.open.startsWith('claude-cli://open?') ? value.open : null,
  };
}

/** The message a read that did not answer gives, in its own words. */
function failure(result: CliResult): Error {
  if (result.status === 'failed') return new Error(result.message);
  return new Error('The answer could not be read.');
}

/**
 * A session's last activities, read when the page opens and, while the work is live and the window can be seen, again
 * after each read has finished (`followSession`: one read at a time, backing off after failures, ending on `none`);
 * never again once the page closes. The relay is asked which session it is once a page. `none` when no read applies —
 * no session recorded, an older CLI, or nothing found — and the page shows what core's activity says instead.
 */
export function useSessionActivity(input: {
  readonly key: string | null;
  readonly sessionId: string | null;
  readonly live: boolean;
}): { readonly read: SessionActivityRead; readonly retry: () => void } {
  const bridge = useBridge();
  const { installation, eventsVersion, visible } = useAppData();
  const core = installation.state === 'ready' ? installation.value.version : null;
  const events = eventsVersion !== 'absent' && eventsVersion.state === 'ready' ? eventsVersion.value : null;
  const key = input.key !== null && isSessionKey(input.key) && supports(core, 'sessionReads') ? input.key : null;
  const sessionId = input.sessionId !== null && supports(events, 'sessionReads') ? input.sessionId.toLowerCase() : null;
  const applies = key !== null || sessionId !== null;
  const [read, setRead] = useState<SessionActivityRead>(applies ? { state: 'loading' } : { state: 'none' });
  const [attempt, setAttempt] = useState(0);
  // Which relay session this one is: looked for once a page, for this Claude Code session id.
  const relay = useRef<{ readonly for: string | null; readonly session: string | null } | null>(null);
  // The session the lines shown are of: another one's are never shown under it.
  const shownFor = useRef<string | null>(null);
  // The page's one read in flight, whichever follow started it.
  const flight = useRef<Promise<FollowOutcome> | null>(null);
  const live = input.live && visible;

  useEffect(() => {
    void attempt;
    if (!applies) {
      setRead({ state: 'none' });
      return;
    }
    const target = `${key ?? ''} ${sessionId ?? ''}`;
    if (shownFor.current !== null && shownFor.current !== target) setRead({ state: 'loading' });
    shownFor.current = target;
    const mine = () => shownFor.current === target;
    const show = (next: SessionActivityRead) => {
      if (mine()) setRead(next);
    };
    const once = async (): Promise<FollowOutcome> => {
      try {
        if (relay.current === null || relay.current.for !== sessionId) {
          let found: string | null = null;
          if (sessionId !== null) {
            try {
              const listed = await bridge.cli({ kind: 'eventsSessionsList' });
              if (listed.status === 'ok') found = relaySessionFor(listed.data, sessionId);
            } catch {
              // No relay to ask: the transcript, then.
            }
          }
          relay.current = { for: sessionId, session: found };
        }
        const session = relay.current.session;
        if (session !== null) {
          const result = await bridge.cli({ kind: 'eventsSessionEvents', session });
          if (result.status !== 'ok') throw failure(result);
          const activity = readRelayEvents(result.data);
          if (activity === null) throw new Error('The answer could not be read.');
          show({ state: 'ready', activity });
          return 'ready';
        }
        if (key !== null) {
          const result = await bridge.cli({ kind: 'activityTranscript', session: key });
          if (result.status !== 'ok') throw failure(result);
          const activity = readTranscript(result.data);
          show(activity === null ? { state: 'none' } : { state: 'ready', activity });
          return activity === null ? 'none' : 'ready';
        }
        show({ state: 'none' });
        return 'none';
      } catch (error) {
        // A read that fails after one answered keeps what it showed; the first one says so, with Try again.
        if (mine())
          setRead((before) => (before.state === 'ready' ? before : { state: 'failed', message: errorMessage(error) }));
        return 'failed';
      }
    };
    return followSession({ read: once, follow: live, flight });
  }, [bridge, applies, key, sessionId, live, attempt]);

  const retry = useCallback(() => {
    setRead({ state: 'loading' });
    setAttempt((count) => count + 1);
  }, []);
  return { read, retry };
}
