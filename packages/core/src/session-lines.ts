import { sanitizePlainText } from './sanitize.ts';
import { wrapUntrusted } from './untrusted.ts';

/**
 * A session's last activities, as Active work's session area shows them (screens rework design 2026-11-16 §10, L5a):
 * what was asked, what the agent said, what it ran, read from the session's own record — Claude Stream's relay, or a
 * Claude Code or Codex transcript on this Mac — for the screen only, never stored.
 *
 * Everything such a record holds is untrusted. An agent reads messages outsiders wrote, and a prompt, an answer or a
 * tool's input can carry their words, so every piece of text leaves here only through the plain-text sanitiser and the
 * untrusted-content envelope (`sessionText`). What is not enveloped is ours: a line's kind, a tool's verb and a run's
 * outcome are closed words, a key is made by the reader, and a time is an ISO time this module wrote.
 */

/** What a line is: what the session was asked, what it said, what it did, what it waits for the person on, its end. */
export const SESSION_LINE_KINDS: readonly ['asked', 'said', 'did', 'waiting', 'ended'] = Object.freeze([
  'asked',
  'said',
  'did',
  'waiting',
  'ended',
] as const);
export type SessionLineKind = (typeof SESSION_LINE_KINDS)[number];

/** What a tool did, in a closed word: never the tool's own name, which the record holds and the line envelopes. */
export const SESSION_TOOL_VERBS: readonly [
  'read',
  'edited',
  'wrote',
  'ran',
  'searched',
  'fetched',
  'planned',
  'delegated',
  'used',
] = Object.freeze(['read', 'edited', 'wrote', 'ran', 'searched', 'fetched', 'planned', 'delegated', 'used'] as const);
export type SessionToolVerb = (typeof SESSION_TOOL_VERBS)[number];

/** How a turn ended (claude-stream's run statuses, and a transcript's own end). */
export const SESSION_RUN_OUTCOMES: readonly ['completed', 'failed', 'cancelled', 'interrupted'] = Object.freeze([
  'completed',
  'failed',
  'cancelled',
  'interrupted',
] as const);
export type SessionRunOutcome = (typeof SESSION_RUN_OUTCOMES)[number];

/** One line of a session's area. */
export interface SessionLine {
  /** Made by the reader from where the line was read, never from what it holds: stable between two reads. */
  readonly key: string;
  /** When, as an ISO time, or null when the record does not say. */
  readonly at: string | null;
  readonly kind: SessionLineKind;
  /** For `did`: what the tool did. */
  readonly verb?: SessionToolVerb | undefined;
  /** What was asked or said, or what a tool acted on — enveloped, every time. */
  readonly text?: string | undefined;
  /** The text is the end of something longer: its start was not read. */
  readonly partial?: true | undefined;
  /** For `did`: the tool said it failed. */
  readonly failed?: true | undefined;
  /** For `did`: asked for, and no result yet. */
  readonly running?: true | undefined;
  /** For `ended`: how the turn ended. */
  readonly outcome?: SessionRunOutcome | undefined;
}

/** The most lines one answer holds, newest kept. */
export const SESSION_LINES_MAX = 40;
/** The most characters of one thing the agent said, of what it was asked, and of what a tool acted on. */
export const SESSION_SAID_MAX = 600;
export const SESSION_ASKED_MAX = 400;
export const SESSION_DETAIL_MAX = 160;
/** The most characters of a session's title (Discover projects, design 2026-11-18 §7.6). */
export const SESSION_TITLE_MAX = 200;
/** The most bytes one answer's lines take as JSON: under the event service's 64 KiB control frame, with room to spare. */
export const SESSION_LINES_BYTES_MAX: number = 40 * 1024;

/** A tool's name, as Claude Code, Codex and claude-stream's mappers call them, to the closed word for what it did. */
const VERBS: Readonly<Record<string, SessionToolVerb>> = {
  read: 'read',
  notebookread: 'read',
  view_image: 'read',
  read_file: 'read',
  edit: 'edited',
  multiedit: 'edited',
  notebookedit: 'edited',
  apply_patch: 'edited',
  filechange: 'edited',
  write: 'wrote',
  write_file: 'wrote',
  bash: 'ran',
  shell: 'ran',
  local_shell: 'ran',
  exec_command: 'ran',
  unified_exec: 'ran',
  'container.exec': 'ran',
  commandexecution: 'ran',
  grep: 'searched',
  glob: 'searched',
  ls: 'searched',
  grep_files: 'searched',
  list_dir: 'searched',
  file_search: 'searched',
  webfetch: 'fetched',
  websearch: 'fetched',
  web_search: 'fetched',
  web_search_call: 'fetched',
  todowrite: 'planned',
  update_plan: 'planned',
  exitplanmode: 'planned',
  task: 'delegated',
  agent: 'delegated',
};

/** What a tool did, from its name: a closed word, `used` for any tool this does not know. */
export function toolVerb(name: unknown): SessionToolVerb {
  if (typeof name !== 'string') return 'used';
  return VERBS[name.trim().toLowerCase()] ?? 'used';
}

/** The fields a tool's input names what it acted on by, in the order they are looked for. */
const DETAIL_FIELDS = [
  'file_path',
  'notebook_path',
  'path',
  'command',
  'cmd',
  'pattern',
  'url',
  'query',
  'description',
  'prompt',
] as const;

/** A shell's own argv as Codex gives it (`["bash", "-lc", "<script>"]`): the script; any other argv, its words. */
function commandWords(value: readonly unknown[]): string | null {
  const words = value.filter((word): word is string => typeof word === 'string');
  if (words.length === 0) return null;
  const shell = /(?:^|\/)(?:ba|z|da)?sh$/u.test(words[0] as string);
  if (shell && words.length >= 3 && /^-[a-z]*c$/u.test(words[1] as string)) return words.slice(2).join(' ');
  return words.join(' ');
}

/** The first file a patch names (`*** Update File: <path>`, Codex's apply_patch). */
function patchFile(patch: string): string | null {
  const found = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/mu.exec(patch.slice(0, 4096));
  return found?.[1]?.trim() ?? null;
}

/**
 * What a tool acted on, as raw text for the line to envelope: the file, the command, the pattern, the address — from
 * its input, an object or a JSON text of one (Codex's `arguments`) — or, for a tool this does not know, its name. Null
 * when there is nothing to say. Never more than one line.
 */
export function toolDetail(name: unknown, input: unknown): string | null {
  let given: unknown = input;
  if (typeof given === 'string') {
    const patched = patchFile(given);
    if (patched !== null) return patched;
    try {
      given = given.length <= 256 * 1024 ? JSON.parse(given) : null;
    } catch {
      given = null;
    }
  }
  if (typeof given === 'object' && given !== null && !Array.isArray(given)) {
    const fields = given as Readonly<Record<string, unknown>>;
    for (const field of DETAIL_FIELDS) {
      const value = fields[field];
      if (typeof value === 'string' && value.trim() !== '') return firstLine(value);
      if (Array.isArray(value)) {
        const words = commandWords(value);
        if (words !== null && words.trim() !== '') return firstLine(words);
      }
    }
    if (typeof fields.input === 'string') {
      const patched = patchFile(fields.input);
      if (patched !== null) return patched;
    }
  }
  if (toolVerb(name) === 'used' && typeof name === 'string' && name.trim() !== '') return firstLine(name);
  return null;
}

function firstLine(text: string): string {
  const line = text.trim().split(/\r\n|\r|\n/u)[0] ?? '';
  return line.trim();
}

/**
 * Text a session's record holds, as a line carries it: cut to `max` characters (whole code points), through the
 * plain-text sanitiser — invisible characters out — and inside the untrusted-content envelope, with the answer's one
 * boundary. Null when nothing is left to show.
 */
export function sessionText(text: string, max: number, field: string, boundary: string): string | null {
  const points = Array.from(text.trim());
  const cut = points.length > max ? `${points.slice(0, max).join('').trimEnd()}…` : points.join('');
  const { text: clean } = sanitizePlainText(cut);
  if (clean.trim() === '') return null;
  return wrapUntrusted(clean, { field }, boundary);
}

/**
 * The newest `SESSION_LINES_MAX` lines, then the oldest of those dropped until they fit `SESSION_LINES_BYTES_MAX` as
 * JSON: an answer is never larger than the event service's control frame takes, whatever the record holds.
 */
export function newestLines(lines: readonly SessionLine[]): SessionLine[] {
  const kept = lines.slice(-SESSION_LINES_MAX);
  let bytes = Buffer.byteLength(JSON.stringify(kept));
  while (kept.length > 0 && bytes > SESSION_LINES_BYTES_MAX) {
    const dropped = kept.shift();
    bytes -= Buffer.byteLength(JSON.stringify(dropped)) + 1;
  }
  return kept;
}

/** A time a record gives — an ISO text, or milliseconds — as an ISO time, or null when it is not one. */
export function isoTime(value: unknown): string | null {
  const at = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(at)) return null;
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
