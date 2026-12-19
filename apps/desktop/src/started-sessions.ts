/**
 * The sessions Agent Comms started itself, as Active work shows them (native sessions design 2026-11-21 §9.3; board
 * `native-sessions.html`, states `#working`, `#ended`, `#needs`, `#held`, `#handover`, `#failed`). Pure: what the event
 * service's `sessions started` and `session show <id>` answer, read and checked, and the app's words for them.
 *
 * A started session's record is content-free: ids, closed words, counts and times, its worktree and its project, which
 * are the person's. What a sender steered — the paths its turn changed or was refused, the summary it wrote, its
 * transcript's lines — comes inside the untrusted-content envelope, and the screen shows it only through the untrusted-
 * text components, as plain text: never as markup, never as a link.
 */
import type { MarkTone } from './components/ListItems.tsx';
import type { Millis } from './messages/read.ts';
import { readSessionLines, type SessionLineView } from './session-reads.ts';

/** A started session's id: the UUID Agent Comms picked, which Claude Code knows it by. */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const RUN_ID = /^wfr_[0-9a-hjkmnp-tv-z]{26}$/u;
const STEP_ID = /^[a-z][a-z0-9-]{0,31}$/u;
const REASON = /^[A-Z][A-Z0-9_]{1,63}$/u;
const TOOL = /^[A-Za-z0-9_.:-]{1,128}$/u;
/** A session read's envelope, as `session-lines.ts` writes one. */
const ENVELOPE =
  /^<untrusted-content boundary="[A-Za-z0-9_-]{1,64}" field="session-[a-z]{1,16}">\n[\s\S]*\n<\/untrusted-content boundary="[A-Za-z0-9_-]{1,64}">$/u;

export type StartedMode = 'plan' | 'manual' | 'acceptEdits';
const MODES: readonly StartedMode[] = ['plan', 'manual', 'acceptEdits'];
export type StartedReport = 'done' | 'needs-the-person' | 'not-mine' | 'blocked';
const REPORTS: readonly StartedReport[] = ['done', 'needs-the-person', 'not-mine', 'blocked'];
const STATES = ['recording', 'ready', 'handed-over', 'ended', 'refused'] as const;
const TURN_STATES = ['waiting', 'running', 'ended'] as const;
const TURN_OUTCOMES = ['completed', 'failed', 'stopped'] as const;
const CHANGES = ['made', 'changed', 'removed'] as const;
const KINDS = ['guarded', 'runs', 'ci', 'other'] as const;

/** Whether a value is a started session's id. */
export function isStartedSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value);
}

/** One started session, as `sessions started` and `session show` give it. */
export interface StartedSession {
  readonly id: string;
  /** The workflow, by its rule's id: for a session a rule's folder target started, the work it was started for. */
  readonly workflow: string;
  readonly version: number;
  /** The run that started it; null for one a rule's session target started outside a flow, with no run. */
  readonly run: string | null;
  readonly workspace: string;
  readonly project: string;
  readonly worktree: string;
  readonly mode: StartedMode;
  readonly state: (typeof STATES)[number];
  readonly reason: string | null;
  readonly senderVerified: boolean;
  readonly turns: number;
  readonly running: boolean;
  readonly lastOutcome: string | null;
  readonly handedOver: boolean;
  readonly lastReported: StartedReport | null;
  readonly lastRefused: number;
  readonly summaryHeld: boolean;
  /**
   * The runs whose summary of it waits for the person (§5.3): a work holds one only when its own run is among them.
   * Null when the answer does not say, and then `summaryHeld` alone does.
   */
  readonly heldRuns: readonly string[] | null;
  /** Turns waiting for it; 0 when the answer does not say (Settings' Running now, §9.4). */
  readonly waiting: number;
  /** When its running turn began; null when none runs or the answer does not say. */
  readonly turnStartedAt: Millis | null;
}

/** One of its turns: content-free. Its run and step are both null for a turn no run gave it (a rule's folder target). */
export interface StartedTurn {
  readonly id: string;
  readonly run: string | null;
  readonly step: string | null;
  readonly state: (typeof TURN_STATES)[number];
  readonly outcome: (typeof TURN_OUTCOMES)[number] | null;
  readonly reason: string | null;
  readonly reported: StartedReport | null;
  readonly changedCount: number;
  readonly refusedCount: number;
  readonly startedAt: Millis | null;
  readonly endedAt: Millis | null;
}

/** A file its last turn changed, made or removed: the path enveloped, or null when none of it could be shown. */
export interface StartedFile {
  readonly path: string | null;
  readonly change: (typeof CHANGES)[number];
  readonly kind: (typeof KINDS)[number];
}

/** A use its last turn wanted and was refused: the tool's name, and the path it named, enveloped. */
export interface StartedRefusal {
  readonly tool: string;
  readonly path: string | null;
}

/** A summary held for the person: its run, its step, and the text that step would send, enveloped. */
export interface StartedHeld {
  readonly run: string;
  readonly step: string;
  readonly summary: string | null;
}

/** `session show <id>`: the record, its turns, what its last turn changed and was refused, its summary and its tail. */
export interface StartedShow {
  readonly session: StartedSession;
  readonly turns: readonly StartedTurn[];
  readonly changed: readonly StartedFile[];
  readonly refused: readonly StartedRefusal[];
  /** The summary its last turn wrote, enveloped: the session's words, as a sender steered them. */
  readonly summary: string | null;
  /**
   * Its summaries held for the person (§5.3), each by its run and the step that would send it on, with that step's
   * text, enveloped: what Release sends. Null text when it can no longer be read.
   */
  readonly held: readonly StartedHeld[];
  readonly transcript: {
    readonly found: boolean;
    readonly lines: readonly SessionLineView[];
    readonly partial: boolean;
    readonly lastAt: Millis | null;
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function closed<T extends string>(list: readonly T[], value: unknown): T | null {
  return typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T) : null;
}

function whole(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function millis(value: unknown): Millis | null {
  if (typeof value !== 'string') return null;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : null;
}

function envelope(value: unknown): string | null {
  return typeof value === 'string' && ENVELOPE.test(value) ? value : null;
}

function reason(value: unknown): string | null {
  return typeof value === 'string' && REASON.test(value) ? value : null;
}

/** One session of an answer, checked; null for one that is not one. */
function sessionOf(value: unknown): StartedSession | null {
  if (!isRecord(value)) return null;
  const mode = closed(MODES, value.mode);
  const state = closed(STATES, value.state);
  const version = whole(value.version);
  const turns = whole(value.turns);
  if (
    !isStartedSessionId(value.id) ||
    typeof value.workflow !== 'string' ||
    (value.run !== null && (typeof value.run !== 'string' || !RUN_ID.test(value.run))) ||
    typeof value.workspace !== 'string' ||
    typeof value.project !== 'string' ||
    typeof value.worktree !== 'string' ||
    !value.worktree.startsWith('/') ||
    mode === null ||
    state === null ||
    version === null ||
    turns === null
  )
    return null;
  const outcome = closed(TURN_OUTCOMES, value.lastOutcome) ?? reason(value.lastOutcome);
  return {
    id: value.id,
    workflow: value.workflow,
    version,
    run: value.run as string | null,
    workspace: value.workspace,
    project: value.project,
    worktree: value.worktree,
    mode,
    state,
    reason: reason(value.reason),
    senderVerified: value.senderVerified === true,
    turns,
    running: value.running === true,
    lastOutcome: outcome,
    handedOver: value.handedOver === true,
    lastReported: closed(REPORTS, value.lastReported),
    lastRefused: whole(value.lastRefused) ?? 0,
    summaryHeld: value.summaryHeld === true,
    heldRuns: Array.isArray(value.heldRuns)
      ? value.heldRuns.filter((run): run is string => typeof run === 'string' && RUN_ID.test(run))
      : null,
    waiting: whole(value.waiting) ?? 0,
    turnStartedAt: millis(value.turnStartedAt),
  };
}

/**
 * `sessions started`: the sessions Agent Comms started, newest first; null when it is not that answer. The one reader of
 * it, for Active work and for Settings' Running now: a session it cannot read is passed over.
 */
export function readStartedList(value: unknown): StartedSession[] | null {
  if (!isRecord(value) || !Array.isArray(value.sessions)) return null;
  return value.sessions.flatMap((each) => sessionOf(each) ?? []);
}

/** The sessions Settings' Running now shows (§9.4): a turn running or waiting, and not handed over or ended. */
export function runningNow(sessions: readonly StartedSession[]): StartedSession[] {
  return sessions.filter(
    (session) =>
      (session.running || session.waiting > 0) &&
      !session.handedOver &&
      session.state !== 'ended' &&
      session.state !== 'refused',
  );
}

function turnOf(value: unknown): StartedTurn | null {
  if (!isRecord(value)) return null;
  const state = closed(TURN_STATES, value.state);
  // A run and its step, or neither: a turn a rule's folder target gave it has no run (§5.1).
  const runless = value.run === null && value.step === null;
  if (
    typeof value.id !== 'string' ||
    (!runless &&
      (typeof value.run !== 'string' ||
        !RUN_ID.test(value.run) ||
        typeof value.step !== 'string' ||
        !STEP_ID.test(value.step))) ||
    state === null
  )
    return null;
  return {
    id: value.id,
    run: runless ? null : (value.run as string),
    step: runless ? null : (value.step as string),
    state,
    outcome: closed(TURN_OUTCOMES, value.outcome),
    reason: reason(value.reason),
    reported: closed(REPORTS, value.reported),
    changedCount: whole(value.changedCount) ?? 0,
    refusedCount: whole(value.refusedCount) ?? 0,
    startedAt: millis(value.startedAt),
    endedAt: millis(value.endedAt),
  };
}

/** `session show <id>` of a started session: checked; null when it is not that answer. */
export function readStartedShow(value: unknown): StartedShow | null {
  if (!isRecord(value) || !Array.isArray(value.turns)) return null;
  const session = sessionOf(value.session);
  if (session === null) return null;
  const transcript = isRecord(value.transcript) ? value.transcript : null;
  const lines = transcript?.found === true ? (readSessionLines(transcript.lines) ?? []) : [];
  return {
    session,
    turns: value.turns.flatMap((each) => turnOf(each) ?? []),
    changed: (Array.isArray(value.changed) ? value.changed : []).flatMap((each): StartedFile[] => {
      if (!isRecord(each)) return [];
      const change = closed(CHANGES, each.change);
      const kind = closed(KINDS, each.kind);
      return change === null || kind === null ? [] : [{ path: envelope(each.path), change, kind }];
    }),
    refused: (Array.isArray(value.refused) ? value.refused : []).flatMap((each): StartedRefusal[] =>
      isRecord(each) && typeof each.tool === 'string' && TOOL.test(each.tool)
        ? [{ tool: each.tool, path: envelope(each.path) }]
        : [],
    ),
    summary: envelope(value.summary),
    held: (Array.isArray(value.held) ? value.held : []).flatMap((each): StartedHeld[] =>
      isRecord(each) &&
      typeof each.run === 'string' &&
      RUN_ID.test(each.run) &&
      typeof each.step === 'string' &&
      STEP_ID.test(each.step)
        ? [{ run: each.run, step: each.step, summary: envelope(each.summary) }]
        : [],
    ),
    transcript: {
      found: transcript?.found === true,
      lines,
      partial: transcript?.partial === true,
      lastAt: millis(transcript?.lastAt),
    },
  };
}

// ── Where it stands, and its words ──────────────────────────────────────────────────────────────────────────────

/** Where a started session stands: working, its summary held, needs the person, failed, stopped, handed over, ended. */
export type StartedStanding = 'working' | 'held' | 'needs' | 'failed' | 'stopped' | 'handed' | 'ended' | 'started';

/** The reasons a turn ends stopped (§7.10): the person's Stop, its deadline, a restart, an ending of authority. */
const STOPPED: ReadonlySet<string> = new Set([
  'stopped',
  'STOPPED_BY_YOU',
  'TURN_DEADLINE',
  'SERVICE_RESTARTED',
  'DISABLED_ALL',
  'AUTHORIZATION_REVOKED',
  'CANCELLED_BY_PERSON',
  'HANDED_TO_YOU',
  'IDLE',
]);

/**
 * Whether a summary held waits on this work (§5.3): one of its own runs holds it. Without the runs, or from an answer
 * that names none, the session's own word says.
 */
export function holdsForRuns(session: StartedSession, runs?: readonly string[]): boolean {
  if (runs === undefined || session.heldRuns === null) return session.summaryHeld;
  return session.heldRuns.some((run) => runs.includes(run));
}

/**
 * Where a started session stands, by its record and what its last turn came to; for a work, with its runs, held only
 * when one of them holds a summary — another run's hold is that run's work.
 */
export function standingOf(session: StartedSession, runs?: readonly string[]): StartedStanding {
  if (session.running) return 'working';
  if (holdsForRuns(session, runs)) return 'held';
  // Once the person has it, it needs nothing more of them here.
  if (session.handedOver) return 'handed';
  if (session.lastReported === 'needs-the-person' || session.lastRefused > 0) return 'needs';
  if (session.state === 'refused') return 'failed';
  const outcome = session.lastOutcome;
  if (outcome === null) return session.turns > 0 ? 'ended' : 'started';
  if (outcome === 'completed') return 'ended';
  if (STOPPED.has(outcome)) return 'stopped';
  return 'failed';
}

/** How a piece of work with a started session stands, as its row and its header say it (board `#working` …). */
export const STARTED_ROW_WORDS: Readonly<Record<StartedStanding, { tone: MarkTone; words: string }>> = {
  working: { tone: 'accent', words: 'Session working' },
  held: { tone: 'warn', words: 'Summary held' },
  needs: { tone: 'warn', words: 'Needs you' },
  failed: { tone: 'danger', words: 'Failed' },
  stopped: { tone: 'neutral', words: 'Stopped' },
  handed: { tone: 'neutral', words: 'Handed to you' },
  ended: { tone: 'ok', words: 'Turn ended' },
  started: { tone: 'accent', words: 'Session started' },
};

/** The chip in the session area's header (board: Working, Ended, Needs you). */
export const STARTED_AREA_WORDS: Readonly<Record<StartedStanding, { tone: MarkTone; words: string }>> = {
  working: { tone: 'accent', words: 'Working' },
  held: { tone: 'neutral', words: 'Ended' },
  needs: { tone: 'warn', words: 'Needs you' },
  failed: { tone: 'danger', words: 'Failed' },
  stopped: { tone: 'neutral', words: 'Stopped' },
  handed: { tone: 'neutral', words: 'Handed to you' },
  ended: { tone: 'neutral', words: 'Ended' },
  started: { tone: 'accent', words: 'Started' },
};

/** What each mode lets it do, as the designer names it (§7.1). */
export const MODE_WORDS: Readonly<Record<StartedMode, string>> = {
  plan: 'Plan only',
  manual: 'Ask first',
  acceptEdits: 'Edit files',
};

/** The word a turn reported, as Turn ended says it after a dot. */
export const REPORT_WORDS: Readonly<Record<StartedReport, string>> = {
  done: 'done',
  'needs-the-person': 'needs you',
  'not-mine': 'not mine',
  blocked: 'blocked',
};

/** What fixes a failure: signing Claude Code in, the session settings, or nothing here. */
export type StartedFix = 'sign-in' | 'settings' | null;

/**
 * Why a session could not start or a turn ended badly, in a few of the app's words, and what fixes it (§7.10). An error
 * that stops the person, with what fixes it, is text that stays (screen text T6). A reason not listed is shown as its
 * code, which is the event service's closed word.
 */
const REASONS: Readonly<Record<string, { readonly words: string; readonly fix: StartedFix }>> = {
  NOT_SIGNED_IN: { words: 'Claude Code isn’t signed in on this Mac', fix: 'sign-in' },
  PROGRAM_UNAVAILABLE: { words: 'Claude Code isn’t on this Mac where Agent Comms may trust it', fix: 'settings' },
  PROGRAM_VERSION_NOT_CHECKED: { words: 'This Claude Code version isn’t checked for sessions yet', fix: 'settings' },
  PROGRAM_FAILED: { words: 'Claude Code stopped with an error', fix: null },
  SETUP_UNEXPECTED: { words: 'Claude Code started with more than it was given', fix: null },
  SESSIONS_OFF: { words: 'Start sessions is off', fix: 'settings' },
  AI_ACCOUNT_NOT_ENABLED: { words: 'Claude isn’t enabled for this workspace', fix: 'sign-in' },
  PROVIDER_NOT_OFFERED: { words: 'Codex isn’t offered yet', fix: null },
  OUTSIDE_ALLOWED_ROOTS: { words: 'The project isn’t in a folder sessions may work in', fix: 'settings' },
  SESSION_FOLDER_HOME: { words: 'A session can’t work in your home folder', fix: null },
  AGENT_COMMS_FOLDER: { words: 'A session can’t work in Agent Comms’ own folders', fix: null },
  WALL_CROSSED: { words: 'The project isn’t in this workspace', fix: null },
  NO_CHECKOUT: { words: 'The project has no checkout to make a worktree of', fix: null },
  NO_PROJECT: { words: 'No project was chosen', fix: null },
  NO_WORKTREE: { words: 'No worktree was made for it', fix: null },
  PROJECT_CHANGED: { words: 'The project changed while the run went on', fix: null },
  FOLDER_MISSING: { words: 'The session’s folder is gone', fix: null },
  CHECKOUT_MOVED: { words: 'The project’s checkout moved', fix: null },
  FOLDER_TOO_LARGE: { words: 'The project has more files than a session may hold', fix: null },
  REPO_CONFIG_UNSAFE: { words: 'The repository’s settings name a program to run', fix: null },
  REPO_CONFIG_UNREADABLE: { words: 'The repository’s git settings can’t be read', fix: null },
  REPO_LINK_OUTSIDE: { words: 'A link in the project leads outside it', fix: null },
  REPO_LINK_DENIED: { words: 'A link in the project leads to a file it may not use', fix: null },
  INSTRUCTIONS_CHANGED: { words: 'The project’s instructions changed since you approved it', fix: null },
  INSTRUCTIONS_LINK: { words: 'An instruction file is a link', fix: null },
  ACCEPT_EDITS_OUTSIDE_RUN_WORKTREE: { words: 'Edit files needs a worktree this run makes', fix: null },
  GUARDED_FILE_CHANGED: { words: 'It changed a file it may not change', fix: null },
  MEMORY_WRITTEN: { words: 'It wrote to Claude Code’s memory', fix: null },
  EVENTS_OFF: { words: 'The event service is off', fix: null },
  RUN_ENDED: { words: 'Its workflow’s run has ended', fix: null },
  VERSION_NOT_ACTIVE: { words: 'Its workflow’s version is no longer on', fix: null },
  TURN_DEADLINE: { words: 'It ran past its time', fix: null },
  SERVICE_RESTARTED: { words: 'The event service restarted', fix: null },
  STOPPED_BY_YOU: { words: 'Stopped by you', fix: null },
  DISABLED_ALL: { words: 'Everything was switched off', fix: null },
  AUTHORIZATION_REVOKED: { words: 'Its workflow was switched off', fix: null },
  CANCELLED_BY_PERSON: { words: 'You cancelled its run', fix: null },
  HANDED_TO_YOU: { words: 'Handed to you', fix: null },
};

/** A failure's words and its fix; a code not listed keeps its own, the event service's closed word. */
export function reasonWords(code: string | null): { readonly words: string; readonly fix: StartedFix; known: boolean } {
  if (code === null) return { words: 'It ended in failure', fix: null, known: true };
  const found = REASONS[code];
  return found === undefined ? { words: code, fix: null, known: false } : { ...found, known: true };
}

/** "Wanted to change 1 file", or how many uses it was refused (§9.3). */
export function wantedWords(refused: readonly StartedRefusal[], count = refused.length): string {
  const changes = refused.filter((use) => EDITING.has(use.tool)).length;
  if (count > 0 && changes === count) return `Wanted to change ${count} ${count === 1 ? 'file' : 'files'}`;
  return `Was refused ${count} ${count === 1 ? 'thing' : 'things'} it wanted`;
}

/** The row's line for a session that wanted something it was refused: "Claude Code wanted to change 1 file". */
export function wantedRowWords(refused: readonly StartedRefusal[]): string {
  const said = wantedWords(refused);
  return `Claude Code ${said.charAt(0).toLowerCase()}${said.slice(1)}`;
}

/** The tools that change a file. */
export const EDITING: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** The order files are listed in (§7.2): guarded first, then those that run when a folder is opened or built, then CI. */
const KIND_ORDER: Readonly<Record<StartedFile['kind'], number>> = { guarded: 0, runs: 1, ci: 2, other: 3 };

export function filesInOrder(files: readonly StartedFile[]): StartedFile[] {
  return [...files].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

/** "Changed 1 file, made 1", as Turn ended heads its list; "No files changed" when there are none. */
export function filesHeading(files: readonly StartedFile[], total = files.length): string {
  if (total === 0) return 'No files changed';
  const count = (change: StartedFile['change']) => files.filter((file) => file.change === change).length;
  const parts = [
    ['Changed', count('changed')],
    ['made', count('made')],
    ['removed', count('removed')],
  ] as const;
  const said = parts
    .filter(([, n]) => n > 0)
    .map(([verb, n], index) => (index === 0 ? `${capital(verb)} ${n} ${n === 1 ? 'file' : 'files'}` : `${verb} ${n}`));
  const shown = files.length;
  return said.length === 0
    ? `${total} ${total === 1 ? 'file' : 'files'}`
    : `${said.join(', ')}${total > shown ? `, ${total - shown} more` : ''}`;
}

/** A file's change, as its row says it. */
export const CHANGE_WORDS: Readonly<Record<StartedFile['change'], string>> = {
  changed: 'Changed',
  made: 'New',
  removed: 'Removed',
};

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The last turn that ran: not one that waited and was dropped, which changed nothing. */
export function lastRanTurn(turns: readonly StartedTurn[]): StartedTurn | null {
  return [...turns].reverse().find((turn) => turn.state === 'ended' && turn.startedAt !== null) ?? null;
}

/** The turn running now, if one is. */
export function runningTurn(turns: readonly StartedTurn[]): StartedTurn | null {
  return turns.find((turn) => turn.state === 'running') ?? null;
}

/** A row's third line for a started session, in the app's words: where it stands (board: "Its summary may hold a secret"). */
export function startedRowWords(session: StartedSession, runs?: readonly string[]): string {
  switch (standingOf(session, runs)) {
    case 'working':
      return 'Claude Code is working';
    case 'held':
      return 'Its summary may hold a secret';
    // What it wanted, by its tools, is the show's: the row says it once that is read (`wantedRowWords`).
    case 'needs':
      return 'Claude Code needs you';
    case 'failed':
      return reasonWords(session.reason ?? session.lastOutcome).words;
    case 'stopped':
      return session.lastOutcome === 'STOPPED_BY_YOU' ? 'Stopped by you' : reasonWords(session.lastOutcome).words;
    case 'handed':
      return 'Handed to you';
    case 'ended':
      return session.lastReported === null ? 'Turn ended' : capital(REPORT_WORDS[session.lastReported]);
    case 'started':
      return 'Waiting for its first turn';
  }
}

// ── What a run's steps say of its session (`runs show`) ────────────────────────────────────────────────────────────

/** What a work's runs, read in full, say of the session they started or found, and of what waits on it. */
export interface StartedRunFacts {
  /** The session a run started or found, by its id: the one Active work reads. */
  readonly session: string | null;
  /** When its Start a session settled, and in which mode. */
  readonly startedAt: Millis | null;
  readonly mode: StartedMode | null;
  /** A Start a session refused, with its reason: no session was made. */
  readonly refused: { readonly runId: string; readonly reason: string; readonly at: Millis | null } | null;
  /**
   * Each summary held as a likely secret: the run — its workflow and version, whose step names it — and the step that
   * would send it on, and since when it waits.
   */
  readonly held: readonly {
    readonly runId: string;
    readonly ruleId: string;
    readonly ruleVersion: number;
    readonly stepId: string;
    readonly since: Millis | null;
  }[];
  /** A delivery to the session that gave up, which Try again retries. */
  readonly undelivered: { readonly deliveryId: string; readonly at: Millis | null } | null;
}

/** A run's step, as `runs show` gives it: only what is read here. */
interface StepRead {
  readonly stepId: string;
  readonly kind: string;
  readonly state: string;
  readonly outcome: string | null;
  readonly startedAt: number | null;
  readonly settledAt: number | null;
  readonly output: Readonly<Record<string, unknown>> | null;
  readonly deliveryId: string | null;
  readonly wait: { readonly since: number } | null;
}

/**
 * What a work's runs say of its started session (§5.1, §5.3): newest run last. A session id is taken only as a UUID,
 * and a found one only when it is one Agent Comms started (`known`); a reason only as a closed word.
 */
export function startedRunFacts(
  runs: readonly {
    readonly runId: string;
    readonly ruleId: string;
    readonly ruleVersion: number;
    readonly steps: readonly StepRead[];
  }[],
  known: ReadonlySet<string>,
): StartedRunFacts {
  let session: string | null = null;
  let startedAt: Millis | null = null;
  let mode: StartedMode | null = null;
  let refused: StartedRunFacts['refused'] = null;
  const held: StartedRunFacts['held'][number][] = [];
  let undelivered: StartedRunFacts['undelivered'] = null;
  for (const run of runs) {
    for (const step of run.steps) {
      const output = step.output ?? {};
      const at = step.settledAt ?? step.startedAt;
      if (step.kind === 'start-session' && step.state === 'done') {
        if (step.outcome === 'started' && isStartedSessionId(output.session)) {
          session = output.session;
          startedAt = at;
          mode = closed(MODES, output.mode);
          refused = null;
        } else if (step.outcome === 'refused') {
          refused = { runId: run.runId, reason: reason(output.refusal) ?? 'REFUSED', at };
        }
      } else if (
        step.kind === 'find-session' &&
        step.state === 'done' &&
        isStartedSessionId(output.session) &&
        known.has(output.session)
      ) {
        session ??= output.session;
      } else if (step.kind === 'deliver') {
        if (step.state === 'waiting' && output.held === 'SUMMARY_HELD')
          held.push({
            runId: run.runId,
            ruleId: run.ruleId,
            ruleVersion: run.ruleVersion,
            stepId: step.stepId,
            since: step.wait?.since ?? step.startedAt,
          });
        else if (
          step.state === 'done' &&
          step.outcome === 'failed' &&
          isStartedSessionId(output.session) &&
          step.deliveryId !== null
        )
          undelivered = { deliveryId: step.deliveryId, at };
      }
    }
  }
  return { session, startedAt, mode, refused, held, undelivered };
}

/** What runs say before any is read: nothing. */
export const NO_RUN_FACTS: StartedRunFacts = {
  session: null,
  startedAt: null,
  mode: null,
  refused: null,
  held: [],
  undelivered: null,
};
