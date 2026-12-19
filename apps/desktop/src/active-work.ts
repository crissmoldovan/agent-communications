/**
 * Active work (screens rework design 2026-11-16, §2, §6, phase 4; board `active-work.html`): the work Agent Comms is
 * doing or has done, by when it arrived, and where each piece stands — in progress, waiting for the person, or
 * completed — with the whole journey from when it arrived until a session or the person dealt with it. Pure: it reads
 * only what the app reads today, joined as Messages joins it (`messages/join.ts`), and the queue's open items and the
 * messages nobody took, as the sidebar's badge counts them (`screens/tenant/queue-in-view.ts`).
 *
 * - **Work** is a message a workflow acted on (a decision other than "no match"), or one a session's take names; a dry
 *   run that went nowhere real, and a message only an agent read, are Messages', not work.
 * - **Waiting for you** is what the Queue held: its open items and the messages nobody took in time. It is the badge's
 *   count (W4), so the time it arrived never narrows it.
 * - **In progress** and **Completed** are narrowed by when the work arrived: the last 24 hours, 7 days, 30 days, or a
 *   range of days.
 *
 * Every word here is the app's own, or the person's (a workflow's name, a project), marked `untrusted` for the screen to
 * show through `UntrustedText`; what a sender wrote never reaches them. The screen shows a sender's words beside them.
 */
import type { MarkTone } from './components/ListItems.tsx';
import type { JoinedMessage, Touch } from './messages/join.ts';
import type { JudgeAnswer, Millis } from './messages/read.ts';
import {
  deliveryStoryStep,
  judgeName,
  laneOf,
  type Part,
  REASON_WORDS,
  runDeliveries,
  runEntry,
  type StoryContext,
  timeline,
  UNDELIVERED,
} from './messages/story.ts';
import { judgeWords, type QueueItem } from './queue.ts';
import {
  lastRanTurn,
  MODE_WORDS,
  REPORT_WORDS,
  runningTurn,
  STARTED_ROW_WORDS,
  type StartedRunFacts,
  type StartedSession,
  type StartedShow,
  standingOf,
} from './started-sessions.ts';

// ── What shows, and when ───────────────────────────────────────────────────────────────────────────────────────

/** Where a piece of work stands. */
export type WorkPhase = 'progress' | 'waiting' | 'completed';

/** What the list shows: one phase, or all of them. */
export type WorkShow = WorkPhase | 'all';

/** The list's views, in its menu's order. */
export const WORK_SHOWS: readonly WorkShow[] = ['progress', 'waiting', 'completed', 'all'];

export const WORK_SHOW_WORDS: Readonly<Record<WorkShow, string>> = {
  progress: 'In progress',
  waiting: 'Waiting for you',
  completed: 'Completed',
  all: 'All',
};

/** How far back the list looks: the last day, week or month, or a range of days. */
export type WorkWhen = { readonly kind: 'last'; readonly span: WorkSpan } | WorkRange;
export type WorkSpan = '24h' | '7d' | '30d';
export interface WorkRange {
  readonly kind: 'range';
  /** The first day's start, local midnight. */
  readonly from: Millis;
  /** The last day's end: the next day's local midnight. */
  readonly to: Millis;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const WORK_SPANS: readonly WorkSpan[] = ['24h', '7d', '30d'];

const SPAN_MS: Readonly<Record<WorkSpan, number>> = { '24h': DAY_MS, '7d': 7 * DAY_MS, '30d': 30 * DAY_MS };

/** A span in the menu ("Last 24 hours") and on its button ("24 hours"). */
export const SPAN_WORDS: Readonly<Record<WorkSpan, { long: string; short: string }>> = {
  '24h': { long: 'Last 24 hours', short: '24 hours' },
  '7d': { long: 'Last 7 days', short: '7 days' },
  '30d': { long: 'Last 30 days', short: '30 days' },
};

/** The longest a range may reach back: the window Messages reads, which Active work shares. */
export const WORK_FURTHEST_MS = 30 * DAY_MS;

export const DEFAULT_WHEN: WorkWhen = { kind: 'last', span: '24h' };

/** Whether `at` falls in `when`, as it stands at `now`. */
export function inWhen(at: Millis, when: WorkWhen, now: Millis): boolean {
  if (when.kind === 'last') return at >= now - SPAN_MS[when.span] && at <= now + HOUR_MS;
  return at >= when.from && at < when.to;
}

/** A range of days as its button says it: "Nov 10–16", or "Nov 10" for one day. */
export function rangeWords(range: WorkRange): string {
  const from = new Date(range.from);
  const last = new Date(range.to - 1);
  const month = (date: Date) => date.toLocaleDateString(undefined, { month: 'short' });
  if (from.toDateString() === last.toDateString()) return `${month(from)} ${from.getDate()}`;
  if (from.getMonth() === last.getMonth() && from.getFullYear() === last.getFullYear()) {
    return `${month(from)} ${from.getDate()}–${last.getDate()}`;
  }
  return `${month(from)} ${from.getDate()} – ${month(last)} ${last.getDate()}`;
}

/** A when, as the menu's button says it. */
export function whenWords(when: WorkWhen): string {
  return when.kind === 'last' ? SPAN_WORDS[when.span].short : rangeWords(when);
}

/** The days from `from` to `to` (each a local date, `YYYY-MM-DD`), as a range; null for days that make none. */
export function rangeOf(from: string, to: string): WorkRange | null {
  const start = localDay(from);
  const end = localDay(to);
  if (start === null || end === null || end < start) return null;
  const next = new Date(end);
  next.setDate(next.getDate() + 1);
  return { kind: 'range', from: start, to: next.getTime() };
}

/** A local date, `YYYY-MM-DD`, as its midnight; null for anything else. */
function localDay(value: string): Millis | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

/** A moment's local date, `YYYY-MM-DD`, as a date field takes it. */
export function dayValue(at: Millis): string {
  const date = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

// ── One piece of work ──────────────────────────────────────────────────────────────────────────────────────────

/** How a piece of work stands, as a dot and a word (L3, L4); `live` while a session works on it now. */
export interface WorkState {
  readonly tone: MarkTone;
  readonly words: string;
  readonly live?: boolean | undefined;
}

/**
 * One piece of work: a message the event service saw and a workflow acted on, a queue item that waits for the person,
 * or both, joined by the queue item's id.
 */
export interface WorkItem {
  /** `queue:<item id>` for a queue item, else the message's key. */
  readonly key: string;
  readonly phase: WorkPhase;
  /** When it arrived. */
  readonly at: Millis;
  readonly message: JoinedMessage | null;
  /** The queue item that waits for the person, while it does. */
  readonly item: QueueItem | null;
  readonly state: WorkState;
}

export const WORK_STATE_WORDS = {
  open: 'Open',
  nobodyTook: 'Nobody took it',
  needsYou: 'Needs you',
  failed: 'Failed',
  done: 'Done',
  dismissed: 'Dismissed',
  delivered: 'Delivered',
  approval: 'Needs your approval',
  working: 'Session working',
  handling: 'You’re handling it',
  waitingSession: 'Waiting for a session',
  running: 'Running workflow',
  judging: 'Judging',
  handedBack: 'Handed back',
  read: 'Read by an agent',
  acknowledged: 'Acknowledged',
  matched: 'Matched',
} as const;

const state = (tone: MarkTone, words: string, live = false): WorkState =>
  live ? { tone, words, live } : { tone, words };

/** Whether a message is work: a workflow acted on it, or a session's take names it; never a dry run that went nowhere. */
export function isWork(message: JoinedMessage): boolean {
  if (message.status.kind === 'dry-run') return false;
  const acted = message.event?.decisions.some((decision) => decision.outcome !== 'no-match') ?? false;
  return acted || message.take !== null;
}

/** Whether a message waits for the person: its queue item is open, or nobody took it in time. */
export function waitsForYou(message: JoinedMessage): boolean {
  return message.notTaken !== null || message.event?.queueItem?.state === 'open';
}

/** The runs about a message whose steps say they started and none says they ended, by run id. */
function runsInFlight(touches: readonly Touch[]): Set<string> {
  const started = new Set<string>();
  const ended = new Set<string>();
  for (const touch of touches) {
    if (touch.via !== 'run' || touch.run === undefined) continue;
    started.add(touch.run.runId);
    if (touch.kind === 'run-ended') ended.add(touch.run.runId);
  }
  return new Set([...started].filter((run) => !ended.has(run)));
}

/** Whether a workflow gave the message to a session whose turn has not ended. */
function sessionAtWork(touches: readonly Touch[]): boolean {
  const given = new Set<string>();
  for (const touch of touches) {
    if (touch.via !== 'run' || touch.run === undefined) continue;
    if (touch.kind === 'given' || touch.kind === 'session-started') given.add(touch.run.runId);
    if (touch.kind === 'turn-ended' || touch.kind === 'run-ended') given.delete(touch.run.runId);
  }
  return given.size > 0;
}

/** Whether a reply waits for the person's approval: one was prepared, and none sent since. */
function replyWaits(touches: readonly Touch[]): boolean {
  const prepared = touches.filter((touch) => touch.kind === 'prepared').map((touch) => touch.at);
  if (prepared.length === 0) return false;
  const last = Math.max(...prepared);
  return !touches.some((touch) => touch.kind === 'sent' && touch.at >= last);
}

/** Whether the message's workflow failed: a run that failed, or a delivery that will never arrive. */
export function failedOf(message: JoinedMessage): boolean {
  const run = message.touches.some((touch) => touch.kind === 'run-ended' && touch.run?.outcome === 'failed');
  const delivery = message.event?.deliveries.some((each) => UNDELIVERED.has(each.state)) ?? false;
  return run || delivery;
}

/** The kinds of delivery that hand the message on to someone: the Queue, or a session. */
const HANDED_ON: ReadonlySet<string> = new Set(['queue', 'session']);

/**
 * Where a message that is work stands, and how, unless it waits for the person (`waitsForYou`), which the queue's own
 * items and the messages nobody took say instead. Null for a message that is not work.
 */
export function messageWork(
  message: JoinedMessage,
  started: StartedByRun = NO_STARTED,
): { phase: WorkPhase; state: WorkState } | null {
  if (!isWork(message)) return null;
  const { status, touches, take } = message;
  if (message.notTaken !== null) {
    return {
      phase: 'waiting',
      state:
        message.notTaken.why === 'needs-the-person'
          ? state('warn', WORK_STATE_WORDS.needsYou)
          : state('warn', WORK_STATE_WORDS.nobodyTook),
    };
  }
  if (message.event?.queueItem?.state === 'open')
    return { phase: 'waiting', state: state('accent', WORK_STATE_WORDS.open) };
  if (failedOf(message)) return { phase: 'progress', state: state('danger', WORK_STATE_WORDS.failed) };
  // A session Agent Comms started for it (native sessions design 2026-11-21 §9.3): where that session stands — while it
  // works, needs the person, failed or holds a summary, whatever its run did; else until its run has ended.
  const native = startedOf(message, started);
  if (native !== null) {
    // Held only when one of this work's own runs holds a summary: another run's hold is that run's work.
    const standing = standingOf(native, workRuns(message));
    const words = STARTED_ROW_WORDS[standing];
    const ended = message.touches.some((touch) => touch.kind === 'run-ended');
    if (standing === 'working' || standing === 'needs' || standing === 'failed' || standing === 'held' || !ended)
      return { phase: 'progress', state: state(words.tone, words.words, standing === 'working') };
  }
  if (status.kind === 'dismissed') return { phase: 'completed', state: state('neutral', WORK_STATE_WORDS.dismissed) };
  if (status.kind === 'replied' || status.kind === 'done' || take?.state === 'done') {
    return { phase: 'completed', state: state('ok', WORK_STATE_WORDS.done) };
  }
  if (replyWaits(touches)) return { phase: 'progress', state: state('warn', WORK_STATE_WORDS.approval) };
  if (take?.state === 'taken') {
    return take.holder === 'person'
      ? { phase: 'progress', state: state('accent', WORK_STATE_WORDS.handling) }
      : { phase: 'progress', state: state('accent', WORK_STATE_WORDS.working, true) };
  }
  if (sessionAtWork(touches)) return { phase: 'progress', state: state('accent', WORK_STATE_WORDS.working, true) };
  if (take?.state === 'offered') return { phase: 'progress', state: state('warn', WORK_STATE_WORDS.waitingSession) };
  const runs = touches.filter((touch) => touch.via === 'run');
  if (runsInFlight(touches).size > 0) return { phase: 'progress', state: state('accent', WORK_STATE_WORDS.running) };
  if (status.kind === 'handed-back') return { phase: 'progress', state: state('warn', WORK_STATE_WORDS.handedBack) };
  if (runs.length > 0 && runs.some((touch) => touch.kind === 'run-ended' && touch.run?.outcome === 'done')) {
    return { phase: 'completed', state: state('ok', WORK_STATE_WORDS.done) };
  }
  const decisions = message.event?.decisions ?? [];
  if (decisions.some((decision) => decision.outcome === 'hold')) {
    return { phase: 'progress', state: state('accent', WORK_STATE_WORDS.judging) };
  }
  if (status.kind === 'read') return { phase: 'progress', state: state('accent', WORK_STATE_WORDS.read) };
  if (status.kind === 'acknowledged')
    return { phase: 'progress', state: state('accent', WORK_STATE_WORDS.acknowledged) };
  const deliveries = message.event?.deliveries ?? [];
  if (
    deliveries.length > 0 &&
    deliveries.every((each) => each.state === 'delivered' && !HANDED_ON.has(each.targetKind))
  ) {
    return { phase: 'completed', state: state('ok', WORK_STATE_WORDS.delivered) };
  }
  if (deliveries.some((each) => HANDED_ON.has(each.targetKind))) {
    return { phase: 'progress', state: state('warn', WORK_STATE_WORDS.waitingSession) };
  }
  return { phase: 'progress', state: state('accent', WORK_STATE_WORDS.matched) };
}

/** When a queue item arrived, in milliseconds; null for a time that is none. */
function arrivedOf(item: QueueItem): Millis | null {
  const at = Date.parse(item.arrivedAt);
  return Number.isNaN(at) ? null : at;
}

/** The sessions Agent Comms started, by the run that started each (`sessions started`). */
export type StartedByRun = ReadonlyMap<string, StartedSession>;

const NO_STARTED: StartedByRun = new Map();

/**
 * The started sessions by the run that started each: the newest of a run's, as the list gives them newest first. A
 * session no run started (a rule's folder target, §5.1) is no run's work, so none of these.
 */
export function startedByRun(sessions: readonly StartedSession[]): StartedByRun {
  const byRun = new Map<string, StartedSession>();
  for (const session of sessions) if (session.run !== null && !byRun.has(session.run)) byRun.set(session.run, session);
  return byRun;
}

/** The runs a message's work went through, oldest first, each once: those whose holds are its own. */
export function workRuns(message: JoinedMessage | null): string[] {
  if (message === null) return [];
  const ids: string[] = [];
  for (const touch of message.touches) {
    const id = touch.via === 'run' ? touch.run?.runId : undefined;
    if (id !== undefined && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** The session Agent Comms started for a message's work: the one its newest run that started one did; else none. */
export function startedOf(message: JoinedMessage, started: StartedByRun): StartedSession | null {
  if (started.size === 0) return null;
  let found: StartedSession | null = null;
  for (const touch of message.touches) {
    const run = touch.via === 'run' ? touch.run?.runId : undefined;
    const session = run === undefined ? undefined : started.get(run);
    if (session !== undefined) found = session;
  }
  return found;
}

/** What the list holds, read so far: the messages joined, the queue's open items, and the messages nobody took. */
export interface WorkReads {
  /** The messages the event service saw, joined with what agents and sessions did; null while they are read. */
  readonly messages: readonly JoinedMessage[] | null;
  /** The queue's open items; null while they are read, or where the event service has no queue. */
  readonly open: readonly QueueItem[] | null;
  /** The messages nobody took in time; empty where taking is off. */
  readonly notTaken: readonly JoinedMessage[];
  /** The sessions Agent Comms started, by run: where each stands says how its work stands. */
  readonly started?: StartedByRun | undefined;
}

/**
 * The work, newest first: the queue's open items and the messages nobody took first among what waits (as the badge
 * counts them), each joined to its message where the messages read have it; then every other message that is work.
 */
export function workItems(reads: WorkReads): WorkItem[] {
  const byItem = new Map<string, JoinedMessage>();
  for (const message of [...(reads.messages ?? []), ...reads.notTaken]) {
    const id = message.event?.queueItem?.itemId;
    if (id !== undefined) byItem.set(id, message);
  }
  const items: WorkItem[] = [];
  const seen = new Set<string>();
  for (const item of reads.open ?? []) {
    const message = byItem.get(item.id) ?? null;
    const late = message?.notTaken ?? null;
    items.push({
      key: `queue:${item.id}`,
      phase: 'waiting',
      at: arrivedOf(item) ?? message?.at ?? 0,
      message,
      item,
      state:
        late === null
          ? state('accent', WORK_STATE_WORDS.open)
          : late.why === 'needs-the-person'
            ? state('warn', WORK_STATE_WORDS.needsYou)
            : state('warn', WORK_STATE_WORDS.nobodyTook),
    });
    if (message !== null) seen.add(message.key);
  }
  for (const message of reads.notTaken) {
    if (seen.has(message.key) || message.event?.queueItem?.state === 'open') continue;
    const work = messageWork(message, reads.started);
    seen.add(message.key);
    items.push({
      key: message.key,
      phase: 'waiting',
      at: message.at,
      message,
      item: null,
      state: work?.state ?? state('warn', WORK_STATE_WORDS.nobodyTook),
    });
  }
  for (const message of reads.messages ?? []) {
    if (seen.has(message.key) || waitsForYou(message)) continue;
    const work = messageWork(message, reads.started);
    if (work === null) continue;
    seen.add(message.key);
    items.push({ key: message.key, phase: work.phase, at: message.at, message, item: null, state: work.state });
  }
  return items.sort((a, b) => b.at - a.at);
}

/** The items `show` and `when` keep, newest first: what waits is never narrowed by when it arrived (W4). */
export function shownWork(items: readonly WorkItem[], show: WorkShow, when: WorkWhen, now: Millis): WorkItem[] {
  return items.filter(
    (item) => (show === 'all' || item.phase === show) && (item.phase === 'waiting' || inWhen(item.at, when, now)),
  );
}

/**
 * How many each view holds, for `when`: Waiting for you is the badge's count when it is known (`waiting`), so the menu,
 * the badge and Overview's tile say one number (W4); All adds it to the others.
 */
export function workCounts(
  items: readonly WorkItem[],
  when: WorkWhen,
  now: Millis,
  waiting: number | null = null,
): Record<WorkShow, number> {
  const count = (phase: WorkPhase) => shownWork(items, phase, when, now).length;
  const progress = count('progress');
  const completed = count('completed');
  const waits = waiting ?? count('waiting');
  return { progress, waiting: waits, completed, all: progress + waits + completed };
}

/** How many sessions are at work on what is in progress: Overview's In progress tile says it. */
export function sessionsWorking(items: readonly WorkItem[]): number {
  return items.filter((item) => item.phase === 'progress' && item.state.live === true).length;
}

// ── Its words ──────────────────────────────────────────────────────────────────────────────────────────────────

const words = (text: string): Part[] => [{ text }];

/** A workflow by its name, or its id: the person's own words. */
/** The workflow that acted on a piece of work, by its id: its queue item's, or its message's first acting decision's. */
export function workRule(item: WorkItem): string | null {
  const id = item.item?.rule.id || item.message?.event?.decisions.find((each) => each.outcome !== 'no-match')?.ruleId;
  return id === undefined || id === '' ? null : id;
}

/** Each workflow's name by its id, as the queue's items say them: the person's own words. */
export type RuleNames = ReadonlyMap<string, string>;

/** The workflows' names the work's queue items carry, by id. */
export function ruleNamesOf(items: readonly WorkItem[]): RuleNames {
  const names = new Map<string, string>();
  for (const item of items) {
    const rule = item.item?.rule;
    if (rule !== undefined && rule.id !== '' && rule.name) names.set(rule.id, rule.name);
  }
  return names;
}

/** A workflow by its name where one is known, or its id. */
function ruleOf(item: WorkItem, names: RuleNames = new Map()): string | null {
  const id = workRule(item);
  const named = item.item?.rule.name || (id === null ? undefined : names.get(id));
  return named ? named : id;
}

/** A piece of work's lane: its queue item's, or the one its delivery went to. */
export function workLane(item: WorkItem): string | null {
  if (item.item?.lane != null) return item.item.lane;
  return item.message === null ? null : laneOf(item.message);
}

/** How long ago `since` was, in a few words: "40 min", "2 h", "3 days". */
export function waitedWords(since: Millis, now: Millis): string {
  const minutes = Math.max(0, Math.round((now - since) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

/**
 * The one preview line under a row's name (L4): for what waits, its workflow, lane and judge's answer, or how long
 * nobody has taken it; for the rest, the latest step of its journey.
 */
export function previewOf(item: WorkItem, context: StoryContext, now: Millis, names: RuleNames = new Map()): Part[] {
  const rule = ruleOf(item, names);
  const lane = workLane(item);
  const lead: Part[] = [
    ...(rule === null ? [] : [{ untrusted: rule }]),
    ...(lane === null ? [] : [{ text: `${rule === null ? '' : ' · '}lane ${lane}` }]),
  ];
  const joined = (more: string | null): Part[] =>
    more === null
      ? lead.length === 0
        ? words('Put in your queue')
        : lead
      : [...lead, { text: `${lead.length === 0 ? '' : ' · '}${more}` }];
  if (item.phase === 'waiting') {
    const late = item.message?.notTaken ?? null;
    if (late !== null) {
      return joined(
        late.why === 'needs-the-person' ? 'handed back for you' : `waiting ${waitedWords(late.since, now)}`,
      );
    }
    const judge = item.item === null ? null : judgeWords(item.item.judge);
    return joined(judge);
  }
  if (item.message === null) return lead;
  const steps = timeline(item.message, context);
  return steps.at(-1)?.what ?? lead;
}

/** A judge's answer, as the journey says it: "Jev said yes, 86% sure"; a local model's score is no probability. */
export function judgeSaid(judge: JudgeAnswer): string | null {
  if (judge.answer === null) return null;
  const said = `${judgeName(judge)} said ${judge.answer}`;
  if (judge.confidence === null) return said;
  if (judge.uncalibrated) return `${said}, score ${judge.confidence.toFixed(2)}`;
  return `${said}, ${Math.round(judge.confidence * 100)}% sure`;
}

/** The journey's stages, in the order the board draws them. */
export type StageKind =
  | 'arrived'
  | 'matched'
  | 'judged'
  | 'workflow'
  | 'session'
  | 'waiting-session'
  | 'approval'
  | 'waiting'
  | 'nobody'
  | 'failed'
  | 'done'
  | 'dismissed'
  // A session Agent Comms started (native sessions design 2026-11-21 §9.3): its start, its turn and what waits on it.
  | 'session-started'
  | 'session-working'
  | 'turn-ended'
  | 'needs-you'
  | 'turn-failed'
  | 'turn-stopped'
  | 'summary-held'
  | 'start-refused';

/** A stage's marker: the event service's own step, one on the way, one that waits, done, failed, or live now. */
export type StageTone = 'idle' | 'accent' | 'warn' | 'ok' | 'danger' | 'live';

/** One stage of a piece of work's journey: its name, when, and its plain lines. */
export interface Stage {
  readonly kind: StageKind;
  readonly tone: StageTone;
  readonly title: string;
  readonly at: Millis | null;
  /** The stage lasted until then: "3:06 – 3:09 AM". */
  readonly until?: Millis | null | undefined;
  /** It still goes on: "since 3:00 AM". */
  readonly since?: boolean | undefined;
  /** Its plain lines, each the app's words or the person's. */
  readonly lines: readonly Part[][];
  /** For a started session's stages: this one holds the session's area (the latest of them). */
  readonly area?: boolean | undefined;
  /** For a held summary's stage: its run and the step that would send it on. */
  readonly hold?:
    | { readonly runId: string; readonly ruleId: string; readonly ruleVersion: number; readonly stepId: string }
    | undefined;
}

export const STAGE_WORDS = {
  arrived: 'Arrived',
  matched: 'Matched',
  judged: 'Judge asked',
  workflow: 'Workflow steps',
  working: 'Session working',
  session: 'Session',
  waitingSession: 'Waiting for a session',
  approval: 'Waiting for your approval',
  waiting: 'Waiting for you',
  nobody: 'Nobody took it',
  failed: 'Failed',
  done: 'Done',
  dismissed: 'Dismissed',
  version: (rule: string, version: number | null) => (version === null ? rule : `${rule}, version ${version}`),
  sessionStarted: 'Session started',
  startedWith: (mode: string) => `Claude Code · ${mode}`,
  turnEnded: 'Turn ended',
  turnEndedWith: (word: string) => `Turn ended · ${word}`,
  needsYou: 'Needs you',
  turnFailed: 'Failed',
  stopped: 'Stopped',
  stoppedByYou: 'Stopped by you',
  summaryHeld: 'Summary held',
  startRefused: 'Start a session',
} as const;

/**
 * What the page read of a work's started session (native sessions design 2026-11-21 §9.3): its record from the list or
 * its show, the show itself, and what the work's runs say of it.
 */
export interface StartedJourney {
  readonly session: StartedSession | null;
  readonly show: StartedShow | null;
  readonly facts: StartedRunFacts;
}

/**
 * A started session's stages (board `#working`, `#ended`, `#needs`, `#held`, `#failed`): Session started, with its mode;
 * then its turn — working, ended with its word, needing the person, failed or stopped — and each summary held. The
 * latest of them holds the session's area. A Start a session that was refused is its one stage.
 */
function startedStages(native: StartedJourney, message: JoinedMessage | null): Stage[] {
  const { show, facts } = native;
  const session = show?.session ?? native.session;
  if (session === null) {
    return facts.refused === null
      ? []
      : [{ kind: 'start-refused', tone: 'danger', title: STAGE_WORDS.startRefused, at: facts.refused.at, lines: [] }];
  }
  const stages: Stage[] = [];
  const startedAt = facts.startedAt ?? message?.touches.find((touch) => touch.kind === 'session-started')?.at ?? null;
  stages.push({
    kind: 'session-started',
    tone: 'accent',
    title: STAGE_WORDS.sessionStarted,
    at: startedAt,
    // The session's own record says its mode; the run's step said it when it started it.
    lines: [words(STAGE_WORDS.startedWith(MODE_WORDS[session.mode]))],
  });
  const turns = show?.turns ?? [];
  const last = lastRanTurn(turns);
  const ended = last?.endedAt ?? null;
  switch (standingOf(session, workRuns(message))) {
    case 'working':
      stages.push({
        kind: 'session-working',
        tone: 'live',
        title: STAGE_WORDS.working,
        at: runningTurn(turns)?.startedAt ?? null,
        since: true,
        lines: [],
      });
      break;
    case 'needs':
      stages.push({ kind: 'needs-you', tone: 'warn', title: STAGE_WORDS.needsYou, at: ended, since: true, lines: [] });
      break;
    case 'failed':
      stages.push({ kind: 'turn-failed', tone: 'danger', title: STAGE_WORDS.turnFailed, at: ended, lines: [] });
      break;
    case 'stopped':
      stages.push({
        kind: 'turn-stopped',
        tone: 'idle',
        title: session.lastOutcome === 'STOPPED_BY_YOU' ? STAGE_WORDS.stoppedByYou : STAGE_WORDS.stopped,
        at: ended,
        lines: [],
      });
      break;
    case 'ended':
    case 'held':
    case 'handed': {
      if (last === null && session.turns === 0) break;
      const reported = last?.reported ?? session.lastReported;
      stages.push({
        kind: 'turn-ended',
        tone: 'ok',
        title: reported === null ? STAGE_WORDS.turnEnded : STAGE_WORDS.turnEndedWith(REPORT_WORDS[reported]),
        at: last?.startedAt ?? null,
        until: ended,
        lines: [],
      });
      break;
    }
    case 'started':
      break;
  }
  const latest = stages.length - 1;
  const withArea = stages.map((stage, index) => (index === latest ? { ...stage, area: true } : stage));
  for (const hold of facts.held)
    withArea.push({
      kind: 'summary-held',
      tone: 'warn',
      title: STAGE_WORDS.summaryHeld,
      at: hold.since,
      since: true,
      lines: [],
      hold: { runId: hold.runId, ruleId: hold.ruleId, ruleVersion: hold.ruleVersion, stepId: hold.stepId },
    });
  return withArea;
}

/** The touches a session made, newest last, and when it first and last acted. */
export function sessionTouches(message: JoinedMessage): Touch[] {
  return message.touches.filter((touch) => touch.actor === 'window' && touch.via !== 'run');
}

/**
 * The session that has the work, or last worked on it: the one its take names, else the last that acted on it. Its
 * activity session key, when one is known, opens its own lines through `activity show`.
 */
export interface WorkSession {
  readonly key: string | null;
  /**
   * Its Claude Code session id, as the take records it (`CLAUDE_CODE_SESSION_ID`): what finds the session in Claude
   * Stream's relay (screens rework §10). Null when no take names one.
   */
  readonly sessionId: string | null;
  readonly folder: string | null;
  readonly client: string | null;
  /** It holds the work now. */
  readonly holds: boolean;
  readonly from: Millis | null;
  readonly to: Millis | null;
}

export function workSession(message: JoinedMessage): WorkSession | null {
  const take = message.take;
  const holder = take !== null && take.holder !== null && take.holder !== 'person' ? take.holder : null;
  const touched = sessionTouches(message);
  const last = touched.at(-1) ?? null;
  if (holder === null && last === null) return null;
  const key = holder?.key ?? last?.windowKey ?? null;
  const mine = touched.filter((touch) => key === null || touch.windowKey === key);
  const window = mine.find((touch) => touch.window?.folder)?.window ?? last?.window ?? null;
  const taken = mine.find((touch) => touch.take?.window?.sessionId)?.take?.window?.sessionId ?? null;
  return {
    key,
    sessionId: holder?.sessionId ?? taken,
    folder: holder?.folder ?? window?.folder ?? null,
    client: holder?.client?.name ?? window?.client?.name ?? null,
    holds: holder !== null && take?.state === 'taken',
    from: mine[0]?.at ?? take?.takenAt ?? null,
    to: mine.at(-1)?.at ?? null,
  };
}

/** A client as its name says it: Claude Code, Codex, or the name it gave itself. */
export function clientLabel(name: string | null): string | null {
  if (name === null) return null;
  const said = name.trim().toLowerCase();
  if (said === 'claude-code' || said === 'claude code' || said === 'claude') return 'Claude Code';
  if (said.startsWith('codex')) return 'Codex';
  return name;
}

/**
 * The journey of a piece of work (board `active-work.html`): Arrived, Matched, Judge asked and Workflow steps from the
 * event service; the session that took it, or that none has yet; then where it stands — waiting for the person, for
 * their approval, nobody took it, failed, done or dismissed. The screen adds what only it can draw: where it came in, a
 * sender's words, the session's own lines and the actions.
 */
export function journeyOf(
  item: WorkItem,
  context: StoryContext,
  names: RuleNames = new Map(),
  native: StartedJourney | null = null,
): Stage[] {
  const stages: Stage[] = [];
  const message = item.message;
  // A started session's own stages say its start and its turns: the workflow's lines leave them out.
  const started = native !== null && (native.session !== null || native.facts.refused !== null);
  const event = message?.event ?? null;
  const queued = item.item;
  stages.push({
    kind: 'arrived',
    tone: 'idle',
    title: STAGE_WORDS.arrived,
    at: event?.occurredAt ?? event?.observedAt ?? item.at,
    lines: [],
  });
  // Matched: the workflows that acted on it, by their name where the queue says it.
  const acting = event?.decisions.filter((decision) => decision.outcome !== 'no-match') ?? [];
  if (acting.length > 0) {
    for (const decision of acting) {
      const name =
        queued !== null && queued.rule.id === decision.ruleId && queued.rule.name
          ? queued.rule.name
          : (names.get(decision.ruleId) ?? decision.ruleId);
      stages.push({
        kind: 'matched',
        tone: 'accent',
        title: STAGE_WORDS.matched,
        at: decision.at ?? event?.occurredAt ?? item.at,
        lines: [[{ untrusted: STAGE_WORDS.version(name, decision.ruleVersion) }]],
      });
      const said = decision.judge === null ? null : judgeSaid(decision.judge);
      if (said !== null) {
        stages.push({
          kind: 'judged',
          tone: 'accent',
          title: STAGE_WORDS.judged,
          at: decision.at ?? event?.occurredAt ?? item.at,
          lines: [words(said)],
        });
      }
    }
  } else if (queued !== null) {
    stages.push({
      kind: 'matched',
      tone: 'accent',
      title: STAGE_WORDS.matched,
      at: item.at,
      lines: [[{ untrusted: STAGE_WORDS.version(queued.rule.name || queued.rule.id, queued.rule.version) }]],
    });
    const judge = judgeWords(queued.judge);
    if (queued.judge.state === 'answered' && judge !== null) {
      const said = judgeSaid({
        id: queued.judge.id,
        kind: queued.judge.kind,
        answer: queued.judge.answer,
        confidence: queued.judge.confidence,
        question: queued.judge.question,
        uncalibrated: queued.judge.uncalibrated,
      });
      stages.push({
        kind: 'judged',
        tone: 'accent',
        title: STAGE_WORDS.judged,
        at: item.at,
        lines: [words(said ?? judge)],
      });
    }
  }
  // Workflow steps: what the workflow's runs did, and the deliveries none of them told.
  const lines: Part[][] = [];
  let failedAt: Millis | null = null;
  let stepsAt: Millis | null = null;
  if (message !== null) {
    for (const touch of message.touches) {
      if (touch.via !== 'run' || touch.run === undefined) continue;
      if (touch.kind === 'given' || touch.kind === 'turn-ended') continue;
      if (started && (touch.kind === 'session-started' || touch.kind === 'session-found')) continue;
      if (touch.kind === 'run-ended' && touch.run.outcome !== 'failed') continue;
      const entry = runEntry(touch, context);
      if (touch.kind === 'run-ended') failedAt = touch.at;
      // A listed run's summary says a session was found, but not how it stood.
      else if (touch.kind === 'session-found' && touch.run.outcome === null) lines.push(words('Found a session'));
      else lines.push(entry.what);
      stepsAt ??= touch.at;
    }
    const told = runDeliveries(message);
    for (const delivery of event?.deliveries ?? []) {
      if (told.has(delivery.deliveryId)) continue;
      const step = deliveryStoryStep(delivery);
      lines.push(step.failed ? [...step.what, { text: ': ' }, ...step.sub] : step.what);
      if (step.failed) failedAt ??= delivery.at ?? item.at;
      stepsAt ??= delivery.at;
    }
  }
  if (lines.length === 0 && queued !== null) {
    lines.push(words(queued.lane == null ? 'Put in your queue' : `Put in your queue, lane ${queued.lane}`));
  }
  if (lines.length > 0) {
    stages.push({ kind: 'workflow', tone: 'accent', title: STAGE_WORDS.workflow, at: stepsAt ?? item.at, lines });
  }
  if (started && native !== null) stages.push(...startedStages(native, message));
  if (failedAt !== null && item.phase !== 'completed') {
    stages.push({ kind: 'failed', tone: 'danger', title: STAGE_WORDS.failed, at: failedAt, lines: [] });
    return stages;
  }
  // The session that took it, or worked on it: a started one has its own stages above.
  const session = message === null || started ? null : workSession(message);
  if (session !== null) {
    const live = item.state.live === true;
    stages.push({
      kind: 'session',
      tone: live ? 'live' : 'accent',
      title: live ? STAGE_WORDS.working : STAGE_WORDS.session,
      at: session.from,
      until: live ? null : session.to,
      since: live,
      lines: [],
    });
  } else if (!started && item.phase === 'progress' && item.state.words === WORK_STATE_WORDS.waitingSession) {
    stages.push({
      kind: 'waiting-session',
      tone: 'warn',
      title: STAGE_WORDS.waitingSession,
      at: stepsAt ?? item.at,
      since: true,
      lines: [],
    });
  }
  // Where it stands now.
  const late = message?.notTaken ?? null;
  if (item.phase === 'waiting') {
    if (late !== null) {
      stages.push({
        kind: 'nobody',
        tone: 'warn',
        title: STAGE_WORDS.nobody,
        at: late.due,
        lines: late.why === 'needs-the-person' ? [words(REASON_WORDS['needs-the-person'])] : [],
      });
    } else {
      stages.push({ kind: 'waiting', tone: 'warn', title: STAGE_WORDS.waiting, at: item.at, since: true, lines: [] });
    }
  } else if (item.state.words === WORK_STATE_WORDS.approval && message !== null) {
    const prepared = message.touches.filter((touch) => touch.kind === 'prepared').at(-1);
    stages.push({
      kind: 'approval',
      tone: 'warn',
      title: STAGE_WORDS.approval,
      at: prepared?.at ?? null,
      since: true,
      lines: [],
    });
  } else if (item.phase === 'completed' && message !== null) {
    const done = item.state.words === WORK_STATE_WORDS.dismissed;
    const status = message.status;
    const at = 'at' in status && typeof status.at === 'number' ? status.at : (session?.to ?? null);
    const sent = message.touches.find((touch) => touch.kind === 'sent');
    const how: Part[][] =
      sent !== undefined
        ? [words(sent.channel === 'slack' ? 'Replied in the thread' : 'The reply was sent')]
        : done
          ? []
          : item.state.words === WORK_STATE_WORDS.delivered
            ? [words('Delivered')]
            : [];
    stages.push({
      kind: done ? 'dismissed' : 'done',
      tone: done ? 'idle' : 'ok',
      title: done ? STAGE_WORDS.dismissed : STAGE_WORDS.done,
      at,
      lines: how,
    });
  }
  return stages;
}

/** The reasons a session hands work back, as the journey says them. */
export { REASON_WORDS };

/** Whether a stage is the one that holds the session's area (L5a). */
export function holdsSession(stage: Stage): boolean {
  return stage.kind === 'session' || stage.kind === 'waiting-session' || stage.kind === 'nobody';
}

/** The ids that may be given to `queue done|dismiss|reopen` for a piece of work: its open item, or its message's. */
export function queueItemOf(item: WorkItem): { id: string; state: 'open' | 'done' | 'dismissed' } | null {
  if (item.item !== null) return { id: item.item.id, state: item.item.state };
  const queued = item.message?.event?.queueItem ?? null;
  return queued === null ? null : { id: queued.itemId, state: queued.state };
}
