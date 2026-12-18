/**
 * What the agent is doing, as the conversation says it (0.37 round 3 §1.1, §1.11; round 4, design 2026-10-30 §2):
 * `workflow describe --progress ndjson` writes a frame per line while it works.
 *
 * - **Stages** become the turn's lines — "Reading your description", "Writing the draft · 1,240 characters", "Fixing 2
 *   problems it made" — which say, at the transcript's foot, what it is doing while no look-up is (`lineWords`).
 * - **Its work** (round 4) is the turn as Claude does it, in order (`applyWork`): its thinking, each look-up from its
 *   start (`tool`) to its result (`tool-result`), and its words as they stream (`text`). Thinking and words that come
 *   in several frames join the part they continue; a look-up's input given again (as it streams) replaces the first.
 *
 * The words are this app's own; a stage's `detail`, Claude's thinking and words, a look-up's input and what it returned
 * are shown as text. Pure: the frames are read at the edge (`readFrame`, which gives null for a line it does not know,
 * so a CLI that says more than this app knows is never an error), and the lines and parts are values the hook keeps.
 */
import type { DescribeFrameV2, ToolSummaryNoun, ToolSummaryV1 } from '../../../workflows/conversation-types.ts';

type DescribeFrameV1 = Exclude<DescribeFrameV2, { frame: 'text' | 'tool' | 'tool-result' }>;

export type Stage = Extract<DescribeFrameV1, { frame: 'stage' }>['stage'];

const STAGES: readonly Stage[] = ['reading', 'names', 'writing', 'checking', 'repairing', 'asking', 'waiting-provider'];

/** The most of Claude's thinking a turn keeps: frames are at most 2,000 characters each (spec §1.11). */
export const THINKING_MAX = 20_000;

/** One line of a turn's activity: a stage, from when it started until the next began or the turn ended. */
export interface ActivityLine {
  readonly id: number;
  readonly stage: Stage;
  readonly detail: string | null;
  /** The answer's length so far, from `writing` frames. */
  readonly chars: number | null;
  /** What Claude streamed of its thinking while this stage was under way, as text. */
  readonly thinking: string;
  readonly startedAt: number;
  readonly endedAt: number | null;
  /** How many questions it asks: set on the asking line when the result comes. */
  readonly asks: number | null;
}

type Fields = Record<string, unknown>;

/**
 * A Claude session's id as the CLI makes and checks one (`CLAUDE_SESSION_ID`): a UUID in lower case. The window takes
 * no other, since the id is sent back to resume the session and goes into the command Open in Claude copies (L7).
 */
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Whether `value` is a Claude session's id. */
export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value);
}

/** The most of one frame's text: thinking and words come at most 2,000 characters a frame (spec §2). */
const FRAME_TEXT_MAX = 2000;
/** The most of a look-up's result a frame carries: 16 KiB (spec §2). */
export const CONTENT_MAX = 16 * 1024;
/** The most a look-up's id and name may be: they are the CLI's and Claude's, never long. */
const NAME_MAX = 200;

/** What a result is counted in, as the CLI says it (`ToolSummaryNoun`): another is not read. */
const NOUNS: readonly ToolSummaryNoun[] = [
  'messages',
  'threads',
  'people',
  'channels',
  'workspaces',
  'inboxes',
  'labels',
  'events',
  'sources',
  'workflows',
  'versions',
  'targets',
  'judges',
  'kinds',
  'schemas',
  'problems',
  'steps',
  'proposals',
  'organisations',
];

/** A tool's own closed error code (`NOT_FOUND`), as the CLI passes it on; anything else is no code. */
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,39}$/u;

/**
 * A look-up's summary (`ToolSummaryV1`), read leniently: counted, a refusal, or a result of no known shape. A field that
 * is not what it should be is left out, never an error: a count that is not a count, a date that is not one.
 */
function readSummary(raw: unknown): ToolSummaryV1 {
  const fields = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Fields) : {};
  const size =
    typeof fields.size === 'number' && Number.isSafeInteger(fields.size) && fields.size >= 0 ? fields.size : 0;
  if (fields.kind === 'error')
    return {
      kind: 'error',
      code: typeof fields.code === 'string' && ERROR_CODE.test(fields.code) ? fields.code : null,
      size,
    };
  if (fields.kind !== 'counted') return { kind: 'other', size };
  const counts: Partial<Record<ToolSummaryNoun, number>> = {};
  if (typeof fields.counts === 'object' && fields.counts !== null && !Array.isArray(fields.counts))
    for (const noun of NOUNS) {
      const count = (fields.counts as Fields)[noun];
      if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) counts[noun] = count;
    }
  const date = (value: unknown) =>
    typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)) ? value : null;
  return {
    kind: 'counted',
    counts,
    newest: date(fields.newest),
    oldest: date(fields.oldest),
    complete: typeof fields.complete === 'boolean' ? fields.complete : null,
    size,
  };
}

/** A look-up's input: its own fields as Claude gave them, a list or an object only when it is one. */
function readInput(raw: unknown): Readonly<Record<string, unknown>> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const input: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Fields))
    Object.defineProperty(input, key, { value, enumerable: true, configurable: true });
  return input;
}

/** A frame, or null for a line this app does not know. */
export function readFrame(raw: unknown): DescribeFrameV2 | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const fields = raw as Fields;
  switch (fields.frame) {
    case 'stage': {
      const stage = fields.stage;
      if (typeof stage !== 'string' || !(STAGES as readonly string[]).includes(stage)) return null;
      return typeof fields.detail === 'string'
        ? { frame: 'stage', stage: stage as Stage, detail: fields.detail }
        : { frame: 'stage', stage: stage as Stage };
    }
    case 'writing':
      return typeof fields.chars === 'number' && Number.isSafeInteger(fields.chars) && fields.chars >= 0
        ? { frame: 'writing', chars: fields.chars }
        : null;
    case 'thinking':
      return typeof fields.text === 'string' ? { frame: 'thinking', text: fields.text.slice(0, FRAME_TEXT_MAX) } : null;
    case 'text':
      return typeof fields.text === 'string' ? { frame: 'text', text: fields.text.slice(0, FRAME_TEXT_MAX) } : null;
    case 'tool': {
      const input = readInput(fields.input ?? {});
      if (typeof fields.id !== 'string' || fields.id === '' || fields.id.length > NAME_MAX) return null;
      if (typeof fields.name !== 'string' || fields.name === '' || fields.name.length > NAME_MAX || input === null)
        return null;
      return { frame: 'tool', id: fields.id, name: fields.name, input };
    }
    case 'tool-result':
      if (typeof fields.id !== 'string' || fields.id === '' || typeof fields.ok !== 'boolean') return null;
      return {
        frame: 'tool-result',
        id: fields.id,
        ok: fields.ok,
        summary: readSummary(fields.summary),
        content: typeof fields.content === 'string' ? fields.content.slice(0, CONTENT_MAX) : null,
      };
    case 'session':
      // A session whose id is not a UUID is not one this app resumes or opens: the frame is passed over.
      return isSessionId(fields.id) && typeof fields.folder === 'string'
        ? { frame: 'session', id: fields.id, folder: fields.folder }
        : null;
    default:
      // The result comes as the call's own answer; a `result` line before it is not read twice.
      return null;
  }
}

/** The lines with the one under way ended at `now`. */
function ended(lines: readonly ActivityLine[], now: number): ActivityLine[] {
  return lines.map((line) => (line.endedAt === null ? { ...line, endedAt: now } : line));
}

/** The lines after `frame`: a stage starts a line and ends the one before; writing and thinking add to theirs. */
export function applyFrame(lines: readonly ActivityLine[], frame: DescribeFrameV2, now: number): ActivityLine[] {
  const live = lines.findLastIndex((line) => line.endedAt === null);
  switch (frame.frame) {
    case 'stage': {
      const id = (lines.at(-1)?.id ?? 0) + 1;
      return [
        ...ended(lines, now),
        {
          id,
          stage: frame.stage,
          detail: frame.detail ?? null,
          chars: null,
          thinking: '',
          startedAt: now,
          endedAt: null,
          asks: null,
        },
      ];
    }
    case 'writing': {
      const at = lines.findLastIndex((line) => line.stage === 'writing');
      if (at === -1) return applyFrame(applyFrame(lines, { frame: 'stage', stage: 'writing' }, now), frame, now);
      return lines.map((line, index) => (index === at ? { ...line, chars: frame.chars } : line));
    }
    case 'thinking': {
      if (live === -1) return [...lines];
      return lines.map((line, index) =>
        index === live ? { ...line, thinking: `${line.thinking}${frame.text}`.slice(0, THINKING_MAX) } : line,
      );
    }
    default:
      return [...lines];
  }
}

/** The lines once the turn has ended: none under way, and the asking line told how many questions there are. */
export function finishLines(lines: readonly ActivityLine[], now: number, asks: number | null): ActivityLine[] {
  return ended(lines, now).map((line) => (line.stage === 'asking' && asks !== null ? { ...line, asks } : line));
}

const NUMBER = new Intl.NumberFormat('en-GB');

/** The leading count of a detail, "2 problems" → 2; null when it starts with none. */
function countOf(detail: string | null): number | null {
  const match = detail === null ? null : /^(\d+)/.exec(detail);
  return match === null ? null : Number(match[1]);
}

const things = (count: number) => (count === 1 ? '1 thing' : `${count} things`);
const problems = (detail: string | null) => {
  const count = countOf(detail);
  return count === null ? 'the problems' : count === 1 ? '1 problem' : `${count} problems`;
};

/**
 * A line's words, as spec §1.1 gives them. A stage the spec says in the past ("Read your description", "Fixed 2
 * problems it made") is said in the present while it is under way, so a line never says it has done what it is still
 * doing.
 */
export function lineWords(line: ActivityLine): string {
  const live = line.endedAt === null;
  switch (line.stage) {
    case 'reading':
      return live ? 'Reading your description' : 'Read your description';
    case 'names':
      return live
        ? 'Looking at your accounts and projects (names only)'
        : 'Looked at your accounts and projects (names only)';
    case 'writing':
      return line.chars === null
        ? 'Writing the draft'
        : `Writing the draft · ${NUMBER.format(line.chars)} ${line.chars === 1 ? 'character' : 'characters'}`;
    case 'checking':
      return 'Checking the draft';
    case 'repairing':
      return live ? `Fixing ${problems(line.detail)} it made` : `Fixed ${problems(line.detail)} it made`;
    case 'asking': {
      const count = line.asks ?? countOf(line.detail);
      if (count === 0) return 'Nothing to ask you';
      return count === null ? 'Writing its questions' : `Asking you ${things(count)}`;
    }
    case 'waiting-provider': {
      const who = line.detail ?? 'the provider';
      return live ? `Waiting on ${who}` : `${who} answered`;
    }
  }
}

/** How long a line has been under way, in words: "4 s", "1 min 12 s". */
export function elapsedWords(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return seconds % 60 === 0 ? `${minutes} min` : `${minutes} min ${seconds % 60} s`;
}

/** A look-up's result, as its `tool-result` frame gave it. */
export interface LookupResult {
  readonly ok: boolean;
  readonly summary: ToolSummaryV1;
  readonly content: string | null;
}

/** One part of an agent's turn, in the order Claude did it (round 4 §2). */
export type WorkPart =
  | {
      readonly kind: 'thinking';
      readonly id: number;
      readonly text: string;
      readonly startedAt: number;
      readonly endedAt: number | null;
    }
  | { readonly kind: 'text'; readonly id: number; readonly text: string }
  | {
      readonly kind: 'tool';
      readonly id: number;
      /** The look-up's own id, which its result names. */
      readonly toolId: string;
      readonly name: string;
      readonly input: Readonly<Record<string, unknown>>;
      readonly startedAt: number;
      readonly endedAt: number | null;
      /** Null until its result comes, and for good when the turn ended first. */
      readonly result: LookupResult | null;
    };

/** The most of Claude's words a turn keeps. */
export const WORDS_KEPT_MAX = 20_000;

/** The parts with any thinking under way ended at `now`: whatever comes next is not thinking. */
function thought(parts: readonly WorkPart[], now: number): WorkPart[] {
  return parts.map((part) => (part.kind === 'thinking' && part.endedAt === null ? { ...part, endedAt: now } : part));
}

/** The turn's work after `frame`: thinking, words and look-ups in order; a stage ends the thinking under way. */
export function applyWork(parts: readonly WorkPart[], frame: DescribeFrameV2, now: number): WorkPart[] {
  const id = (parts.at(-1)?.id ?? 0) + 1;
  const last = parts.at(-1);
  switch (frame.frame) {
    case 'thinking':
      if (last?.kind === 'thinking' && last.endedAt === null)
        return [...parts.slice(0, -1), { ...last, text: `${last.text}${frame.text}`.slice(0, THINKING_MAX) }];
      return [...parts, { kind: 'thinking', id, text: frame.text, startedAt: now, endedAt: null }];
    case 'text': {
      const before = thought(parts, now);
      const end = before.at(-1);
      if (end?.kind === 'text')
        return [...before.slice(0, -1), { ...end, text: `${end.text}${frame.text}`.slice(0, WORDS_KEPT_MAX) }];
      return [...before, { kind: 'text', id, text: frame.text }];
    }
    case 'tool': {
      const before = thought(parts, now);
      const at = before.findIndex((part) => part.kind === 'tool' && part.toolId === frame.id);
      if (at !== -1)
        return before.map((part, index) =>
          index === at && part.kind === 'tool' ? { ...part, name: frame.name, input: frame.input } : part,
        );
      return [
        ...before,
        {
          kind: 'tool',
          id,
          toolId: frame.id,
          name: frame.name,
          input: frame.input,
          startedAt: now,
          endedAt: null,
          result: null,
        },
      ];
    }
    case 'tool-result':
      return thought(parts, now).map((part) =>
        part.kind === 'tool' && part.toolId === frame.id && part.result === null
          ? {
              ...part,
              endedAt: now,
              result: { ok: frame.ok, summary: frame.summary, content: frame.content },
            }
          : part,
      );
    case 'stage':
    case 'writing':
      return thought(parts, now);
    default:
      return [...parts];
  }
}

/** The work once the turn has ended: no thinking under way, and a look-up with no result ended unanswered. */
export function finishWork(parts: readonly WorkPart[], now: number): WorkPart[] {
  return thought(parts, now).map((part) =>
    part.kind === 'tool' && part.endedAt === null ? { ...part, endedAt: now } : part,
  );
}

/** How long it has been, as a clock: "0:42", "12:05". */
export function clockWords(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
