import {
  CommsError,
  isoTime,
  newBoundary,
  newestLines,
  SESSION_ASKED_MAX,
  SESSION_DETAIL_MAX,
  SESSION_SAID_MAX,
  type SessionLine,
  type SessionRunOutcome,
  sessionText,
  toolDetail,
  toolVerb,
} from '@agentcomms/core';
import {
  type RelayClient,
  RelayError,
  type RelayPageEventV1,
  type RelayRefusal,
  type RelayRunV1,
  type RelaySessionV1,
  type RelaySnapshotV1,
} from './relay-client.ts';

/**
 * Active work's session reads from Claude Stream's relay (screens rework design 2026-11-16 §10): the person's agent
 * sessions, one session's snapshot, and its latest turn's last activities — read through the event service's own relay
 * client, for the screen only. Nothing here is stored, logged or sent anywhere: each read asks the relay again and
 * answers once. The relay's token stays where `AgentSessionService.relay()` keeps it.
 *
 * Everything a session's record holds is untrusted — a title another client gave it, the prompt, the agent's words, a
 * tool's input — and leaves here only enveloped (`sessionText`). An answer holds at most `SESSION_LINES_MAX` lines and is
 * bounded in bytes, so it always fits the control frame; and each read asks the relay a bounded number of pages.
 *
 * These are the person's reads, from the app or their terminal (the owner checks the origin): no MCP tool calls them, so
 * no agent can read another session's activity through them.
 */

/** The records a turn's lines are made from, besides the assistant's text. */
const TURN_TYPES: readonly string[] = Object.freeze([
  'run.started',
  'tool.requested',
  'tool.completed',
  'tool.failed',
  'approval.requested',
  'approval.resolved',
  'run.completed',
  'run.failed',
  'run.cancelled',
  'run.interrupted',
]);
/** The assistant's text, a piece at a time. */
const TEXT_TYPES: readonly string[] = Object.freeze(['message.delta']);
/** Pages read of a turn's records, and of its recent text, at most: 500 records each. */
const TURN_PAGES_MAX = 8;
const TEXT_PAGES_MAX = 4;
/**
 * How far back from the turn's end — or from now, while it runs — the relay's journal is read: its last tools and the
 * text of its last few messages, never its whole history. The journal's cursor counts every session's records, so a
 * window of N holds at most N of this turn's, and its pages are bounded with it.
 */
const TURN_WINDOW = TURN_PAGES_MAX * 500;
const TEXT_WINDOW = 2_000;
/** A turn's end records, by which its end is found in the journal. */
const END_TYPES: readonly string[] = Object.freeze(['run.completed', 'run.failed', 'run.cancelled', 'run.interrupted']);
/** Sessions one list holds at most, newest first. */
const SESSIONS_MAX = 100;
/** The most bytes one list takes as JSON: under the control frame's 64 KiB. */
const LIST_BYTES_MAX = 44 * 1024;
const TITLE_MAX = 80;
const FOLDER_MAX = 1_024;
const RUNS_SHOWN = 10;

const SESSION_ID = /^sess_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const NATIVE_SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const PROVIDER = /^[a-z][a-z0-9-]{0,31}$/u;
const SHORT_ID = /^[A-Za-z0-9_.:-]{1,128}$/u;
const RUN_STATUSES = ['running', 'completed', 'failed', 'cancelled', 'interrupted'] as const;

/** Whether `value` names a relay session: `sess_` and a lowercase UUID, and nothing else. */
export function isRelaySessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value);
}

/** How a session stands, in a closed word: working now, idle, only watched here, or run by another executor. */
export type RelaySessionState = 'busy' | 'idle' | 'watched' | 'elsewhere';

/** A relay session as these reads show it: ids, closed words and times; its title enveloped. */
export interface RelaySessionShownV1 {
  readonly session: string;
  /** The provider, as the relay names it (`claude`, `codex`), or `other`. */
  readonly provider: string;
  /** The provider's own session id — Claude Code's or Codex's — when the relay says it: what Active work matches on. */
  readonly nativeSession: string | null;
  readonly state: RelaySessionState;
  /** Its folder, as the relay reports it: absolute; null when it is not one. */
  readonly folder: string | null;
  /** Its title, as whoever started it gave it: enveloped, or null. */
  readonly title: string | null;
  readonly createdAt: string | null;
}

/** `sessions list`: the relay's sessions, or why there are none to show. */
export interface RelaySessionsListResultV1 {
  readonly relay: { readonly ready: boolean; readonly problem: RelayRefusal | null };
  readonly sessions: readonly RelaySessionShownV1[];
  /** More sessions than one answer holds. */
  readonly more: boolean;
}

/** A turn of a session, content-free. */
export interface RelayTurnShownV1 {
  readonly run: string;
  readonly status: (typeof RUN_STATUSES)[number] | 'other';
  readonly startedAt: string | null;
  readonly endedAt: string | null;
}

/** `session show`: the session's snapshot, content-free but for its enveloped title. */
export interface RelaySessionShowResultV1 {
  readonly session: RelaySessionShownV1;
  /** Its newest turns, newest last. */
  readonly runs: readonly RelayTurnShownV1[];
  /** How many of its requests wait for the person: an approval, a question. Never what they ask. */
  readonly waitingForYou: number;
}

/** `session events`: the session as it stands, and its latest turn's last activities. */
export interface RelaySessionEventsResultV1 {
  readonly session: RelaySessionShownV1;
  /** The turn the lines are of; null when the session has had none. */
  readonly turn: RelayTurnShownV1 | null;
  readonly waitingForYou: number;
  /** Oldest first, at most `SESSION_LINES_MAX`; every text enveloped. */
  readonly lines: readonly SessionLine[];
  /** The turn holds more than these lines: older ones, or ones this read did not reach. */
  readonly partial: boolean;
}

/** A relay that is ready, as `AgentSessionService.relay()` gives one. */
export type ReadyRelayClient = () => Promise<{
  readonly client: Pick<RelayClient, 'sessions' | 'snapshot' | 'eventsPage'>;
}>;

function stateOf(session: RelaySessionV1): RelaySessionState {
  if (session.attached === 'observer') return 'watched';
  if (session.executor !== undefined && session.executor.state !== 'active') return 'elsewhere';
  return session.activeRunId === undefined ? 'idle' : 'busy';
}

/** A folder the relay reports, kept only when it is an absolute path of printable characters. */
function folderOf(cwd: string): string | null {
  if (cwd.length === 0 || cwd.length > FOLDER_MAX || !cwd.startsWith('/')) return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: a folder with a control character in it is not shown.
  return /[\u0000-\u001f\u007f-\u009f]/u.test(cwd) ? null : cwd;
}

function shown(session: RelaySessionV1, boundary: string): RelaySessionShownV1 {
  const native = session.nativeSessionId?.toLowerCase();
  return {
    session: session.id,
    provider: PROVIDER.test(session.provider) ? session.provider : 'other',
    nativeSession: native !== undefined && NATIVE_SESSION.test(native) ? native : null,
    state: stateOf(session),
    folder: folderOf(session.cwd),
    title: session.title === undefined ? null : sessionText(session.title, TITLE_MAX, 'session-title', boundary),
    createdAt: isoTime(session.createdAt),
  };
}

function turnOf(run: RelayRunV1): RelayTurnShownV1 {
  return {
    run: run.id,
    status: (RUN_STATUSES as readonly string[]).includes(run.status)
      ? (run.status as RelayTurnShownV1['status'])
      : 'other',
    startedAt: isoTime(run.createdAt),
    endedAt: run.endedAt === undefined ? null : isoTime(run.endedAt),
  };
}

/** The session's turns, oldest first, by when each started; two at the same time in the relay's own order. */
function turnsOf(snapshot: RelaySnapshotV1): RelayRunV1[] {
  return snapshot.runs
    .map((run, index) => ({ run, index, at: Date.parse(run.createdAt) }))
    .sort((left, right) =>
      Number.isFinite(left.at) && Number.isFinite(right.at) && left.at !== right.at
        ? left.at - right.at
        : left.index - right.index,
    )
    .map((entry) => entry.run);
}

/** The turn the area shows: the one running now, else the newest. */
function latestTurn(snapshot: RelaySnapshotV1): RelayRunV1 | undefined {
  const turns = turnsOf(snapshot);
  return turns.find((run) => run.id === snapshot.session.activeRunId) ?? turns.at(-1);
}

/**
 * The relay's sessions, newest first. A relay that cannot be asked is said, with its closed reason, and no session:
 * Active work then reads the session's transcript instead.
 */
export async function relaySessionsList(relay: ReadyRelayClient): Promise<RelaySessionsListResultV1> {
  let sessions: readonly RelaySessionV1[];
  try {
    sessions = await (await relay()).client.sessions();
  } catch (error) {
    if (!(error instanceof RelayError)) throw error;
    return { relay: { ready: false, problem: error.reason }, sessions: [], more: false };
  }
  const boundary = newBoundary();
  const newest = [...sessions].sort((left, right) => (left.createdAt < right.createdAt ? 1 : -1));
  const listed: RelaySessionShownV1[] = [];
  let bytes = 0;
  for (const session of newest.slice(0, SESSIONS_MAX)) {
    const entry = shown(session, boundary);
    bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (bytes > LIST_BYTES_MAX) break;
    listed.push(entry);
  }
  return { relay: { ready: true, problem: null }, sessions: listed, more: listed.length < sessions.length };
}

async function snapshotOf(
  relay: ReadyRelayClient,
  sessionId: string,
): Promise<{
  readonly client: Pick<RelayClient, 'sessions' | 'snapshot' | 'eventsPage'>;
  readonly snapshot: RelaySnapshotV1;
}> {
  if (!isRelaySessionId(sessionId)) throw new CommsError('USAGE', 'a relay session is named by its sess_<uuid> id');
  const { client } = await relay();
  const snapshot = await client.snapshot(sessionId);
  if (snapshot === null || snapshot.session.id !== sessionId)
    throw new CommsError('NOT_FOUND', 'the relay has no such session', {
      hint: 'It may have been closed or deleted in Claude Stream.',
    });
  return { client, snapshot };
}

/** One session's snapshot: how it stands, its newest turns, and how many of its requests wait for the person. */
export async function relaySessionShow(relay: ReadyRelayClient, sessionId: string): Promise<RelaySessionShowResultV1> {
  const { snapshot } = await snapshotOf(relay, sessionId);
  return {
    session: shown(snapshot.session, newBoundary()),
    runs: turnsOf(snapshot).slice(-RUNS_SHOWN).map(turnOf),
    waitingForYou: snapshot.pendingRequests?.length ?? 0,
  };
}

/** Every page of `types` after `after`, at most `pages` of them; and whether the turn went on past the last one read. */
async function pagesOf(
  client: Pick<RelayClient, 'eventsPage'>,
  input: { sessionId: string; runId: string; after: number; types: readonly string[] },
  pages: number,
): Promise<{ readonly events: RelayPageEventV1[]; readonly cut: boolean }> {
  const events: RelayPageEventV1[] = [];
  let after = input.after;
  for (let page = 0; page < pages; page += 1) {
    const read = await client.eventsPage({ ...input, after, limit: 500 });
    events.push(...read.events);
    if (!read.hasMore) return { events, cut: false };
    after = read.nextCursor;
  }
  return { events, cut: true };
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** `{ text }` enveloped, or nothing when there is nothing to show. */
function textOf(raw: string | null, max: number, field: string, boundary: string): { text?: string } {
  const said = raw === null ? null : sessionText(raw, max, field, boundary);
  return said === null ? {} : { text: said };
}

function outcomeOf(type: string): SessionRunOutcome | null {
  const outcome = type.startsWith('run.') ? type.slice(4) : '';
  return ['completed', 'failed', 'cancelled', 'interrupted'].includes(outcome) ? (outcome as SessionRunOutcome) : null;
}

/** A line, with the journal cursor it is placed at. */
interface Placed {
  cursor: number;
  line: SessionLine;
}

/**
 * The turn's lines, from its records and its recent text: what it was asked, each tool it used (running while no result
 * came, failed when the tool said so), each request that waits for the person, each thing it said, and how it ended.
 */
function linesOf(
  records: readonly RelayPageEventV1[],
  texts: readonly RelayPageEventV1[],
  textFrom: number,
  live: boolean,
  boundary: string,
): Placed[] {
  const placed: Placed[] = [];
  const tools = new Map<string, Placed>();
  const asks = new Map<string, Placed>();
  let endResult: { cursor: number; at: string | null; text: string } | null = null;
  for (const record of records) {
    const at = isoTime(record.observedAt);
    const payload = record.payload;
    if (record.type === 'run.started') {
      const prompt = text(payload.prompt);
      const said = prompt === null ? null : sessionText(prompt, SESSION_ASKED_MAX, 'session-prompt', boundary);
      if (said !== null)
        placed.push({ cursor: record.cursor, line: { key: `asked-${record.cursor}`, at, kind: 'asked', text: said } });
    } else if (record.type === 'tool.requested') {
      const detail = toolDetail(payload.name, payload.input);
      const entry: Placed = {
        cursor: record.cursor,
        line: {
          key: `did-${record.cursor}`,
          at,
          kind: 'did',
          verb: toolVerb(payload.name),
          ...textOf(detail, SESSION_DETAIL_MAX, 'session-tool', boundary),
          ...(live ? { running: true as const } : {}),
        },
      };
      placed.push(entry);
      const toolId = text(payload.toolId);
      if (toolId !== null && SHORT_ID.test(toolId)) tools.set(toolId, entry);
    } else if (record.type === 'tool.completed' || record.type === 'tool.failed') {
      const toolId = text(payload.toolId);
      const entry = toolId === null ? undefined : tools.get(toolId);
      if (entry !== undefined) {
        const { running: _running, ...rest } = entry.line;
        entry.line = record.type === 'tool.failed' ? { ...rest, failed: true } : rest;
      }
    } else if (record.type === 'approval.requested') {
      const name = text(payload.toolName);
      const entry: Placed = {
        cursor: record.cursor,
        line: {
          key: `waiting-${record.cursor}`,
          at,
          kind: 'waiting',
          ...textOf(name, SESSION_DETAIL_MAX, 'session-tool', boundary),
        },
      };
      placed.push(entry);
      const requestId = text(payload.requestId);
      if (requestId !== null && SHORT_ID.test(requestId)) asks.set(requestId, entry);
    } else if (record.type === 'approval.resolved') {
      const requestId = text(payload.requestId);
      const entry = requestId === null ? undefined : asks.get(requestId);
      if (entry !== undefined) placed.splice(placed.indexOf(entry), 1);
    } else {
      const outcome = outcomeOf(record.type);
      if (outcome === null) continue;
      const result = text(payload.result);
      if (result !== null) endResult = { cursor: record.cursor, at, text: result };
      placed.push({ cursor: record.cursor, line: { key: `ended-${record.cursor}`, at, kind: 'ended', outcome } });
    }
  }
  // The assistant's text, one line per message, placed where its first piece came; a message whose start came before the
  // window read is the end of something longer.
  const messages = new Map<string, { cursor: number; at: string | null; pieces: string[]; length: number }>();
  for (const record of texts) {
    const id = text(record.payload.messageId);
    const delta = text(record.payload.delta);
    if (id === null || !SHORT_ID.test(id) || delta === null) continue;
    const message = messages.get(id) ?? {
      cursor: record.cursor,
      at: isoTime(record.observedAt),
      pieces: [],
      length: 0,
    };
    // Enough of it to show, and no more: the rest of a long answer is never held.
    if (message.length <= SESSION_SAID_MAX) {
      message.pieces.push(delta);
      message.length += delta.length;
    }
    messages.set(id, message);
  }
  for (const message of messages.values()) {
    const said = sessionText(message.pieces.join(''), SESSION_SAID_MAX, 'session-said', boundary);
    if (said === null) continue;
    // The first message read began before the window, when the window started after the turn did.
    const partial = textFrom > 0 && message.cursor === texts[0]?.cursor;
    placed.push({
      cursor: message.cursor,
      line: {
        key: `said-${message.cursor}`,
        at: message.at,
        kind: 'said',
        text: said,
        ...(partial ? { partial: true as const } : {}),
      },
    });
  }
  // A turn whose text was not read — it ended before the window — still says what it answered, when its end says it.
  if (messages.size === 0 && endResult !== null) {
    const said = sessionText(endResult.text, SESSION_SAID_MAX, 'session-said', boundary);
    if (said !== null)
      placed.push({
        cursor: endResult.cursor - 0.5,
        line: { key: `said-${endResult.cursor}`, at: endResult.at, kind: 'said', text: said },
      });
  }
  return placed.sort((left, right) => left.cursor - right.cursor);
}

/**
 * The session as it stands and its latest turn's last activities: the turn's records in the journal's `TURN_WINDOW`
 * before its end — or before now, while it runs — and its text in the last `TEXT_WINDOW` of them; with its prompt, read
 * on its own when the turn began before the window. At most 1 + `TURN_PAGES_MAX` + 1 + `TEXT_PAGES_MAX` pages.
 */
export async function relaySessionEvents(
  relay: ReadyRelayClient,
  sessionId: string,
): Promise<RelaySessionEventsResultV1> {
  const { client, snapshot } = await snapshotOf(relay, sessionId);
  const boundary = newBoundary();
  const session = shown(snapshot.session, boundary);
  const waitingForYou = snapshot.pendingRequests?.length ?? 0;
  const turn = latestTurn(snapshot);
  if (turn === undefined) return { session, turn: null, waitingForYou, lines: [], partial: false };
  const live = snapshot.session.activeRunId === turn.id;
  const runId = turn.id;
  // Where the turn ends in the journal: its end record, or — while it runs — the snapshot's cursor.
  const end = live
    ? undefined
    : (await client.eventsPage({ sessionId, runId, after: 0, types: END_TYPES, limit: 5 })).events[0]?.cursor;
  const upper = end ?? snapshot.cursor;
  const recordFrom = Math.max(0, upper - TURN_WINDOW);
  const records = await pagesOf(client, { sessionId, runId, after: recordFrom, types: TURN_TYPES }, TURN_PAGES_MAX);
  let events = records.events;
  let started = events.find((event) => event.type === 'run.started');
  // A turn that began before the window: its prompt, on its own, and what came between is not read.
  let skipped = false;
  if (started === undefined && recordFrom > 0) {
    started = (await client.eventsPage({ sessionId, runId, after: 0, types: ['run.started'], limit: 1 })).events[0];
    if (started !== undefined) {
      events = [started, ...events];
      skipped = true;
    }
  }
  const textFrom = Math.max(started?.cursor ?? 0, upper - TEXT_WINDOW, 0);
  const texts = await pagesOf(client, { sessionId, runId, after: textFrom, types: TEXT_TYPES }, TEXT_PAGES_MAX);
  const placed = linesOf(events, texts.events, textFrom > (started?.cursor ?? 0) ? textFrom : 0, live, boundary);
  const lines = newestLines(placed.map((entry) => entry.line));
  return {
    session,
    turn: turnOf(turn),
    waitingForYou,
    lines,
    partial: skipped || records.cut || texts.cut || lines.length < placed.length,
  };
}
