import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { homeForDiscovery } from './paths.ts';
import {
  isoTime,
  newestLines,
  SESSION_ASKED_MAX,
  SESSION_DETAIL_MAX,
  SESSION_SAID_MAX,
  SESSION_TITLE_MAX,
  type SessionLine,
  sessionText,
  toolDetail,
  toolVerb,
} from './session-lines.ts';

/**
 * A coding agent's own record of a session on this Mac, read for Active work's session area (screens rework design
 * 2026-11-16 §10): only its tail, for the screen, never stored. Claude Code keeps one file per session,
 * `~/.claude/projects/<folder>/<session>.jsonl`, and Codex one per conversation,
 * `~/.codex/sessions/<year>/<month>/<day>/rollout-<time>-<conversation>.jsonl`; each one JSON record a line.
 *
 * **Which Codex file.** Its conversation id is a UUID core recorded (`CODEX_THREAD_ID`, in activity); the day folders are
 * the days before the session was last seen, at most `CODEX_DAYS_BACK` of them, each a real folder; and the file's name
 * must be exactly `rollout-<time>-<conversation>.jsonl`. At most `CODEX_DAY_ENTRIES` names are looked at in a day.
 *
 * **Which file.** The path is derived, never given: the session id is a UUID core recorded (a take's holder, from
 * `CLAUDE_CODE_SESSION_ID`), and `<folder>` is the working folder core recorded beside it, every character but a letter or
 * a digit written `-` — so neither part can hold a `/`, a `..` or an absolute path. Below the agent's own folder
 * (`~/.claude/projects`, which may itself be a link the person made) nothing may be a link: the folder is a real folder
 * there, and the file is opened without following a link, must be a regular file this user owns, and must still be
 * inside that folder by its real path.
 *
 * **How much.** Never the whole file: its last `TRANSCRIPT_TAIL_FIRST` bytes, and only when those hold too few lines, its
 * last `TRANSCRIPT_TAIL_MAX`. A line longer than what was read is not read at all.
 *
 * **What leaves.** Lines as `session-lines.ts` makes them: closed words, the reader's own keys and times, and every text
 * through the plain-text sanitiser and the untrusted-content envelope. A tool's output is never read into a line. For
 * Discover projects, a Claude Code session's title alone (`transcriptTitle`), from the first, smaller read only, and
 * enveloped the same way.
 */

/** The bytes read first, from the file's end; and the most read at all. */
export const TRANSCRIPT_TAIL_FIRST: number = 256 * 1024;
export const TRANSCRIPT_TAIL_MAX: number = 2 * 1024 * 1024;
/** Lines wanted from the first read before a larger one is tried. */
const LINES_WANTED = 20;
/** Claude Code cuts a folder's name past this and adds a hash, which is not guessed here. */
const FOLDER_NAME_MAX = 200;
/** The days looked back for a Codex conversation's folder, from when its session was last seen. */
export const CODEX_DAYS_BACK = 31;
/** The most names looked at in one Codex day folder. */
const CODEX_DAY_ENTRIES = 5_000;
const DAY_MS = 86_400_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Whether `value` is a session id as a coding agent writes one: a lowercase UUID. */
export function isTranscriptSessionId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/** Why a transcript was not read, in a closed word. */
export type TranscriptRefusal = 'NO_SESSION_ID' | 'NO_TRANSCRIPT' | 'REFUSED';

/** A transcript's tail, as lines; or why there is none. */
export type TranscriptTail =
  | {
      readonly found: true;
      readonly lines: readonly SessionLine[];
      /** Older lines than these are in the file, or were left out to fit. */
      readonly partial: boolean;
      /** When its newest record was written. */
      readonly lastAt: string | null;
      /** The working folders its records say it ran in, newest last: what Open session's folder is checked against. */
      readonly cwds: readonly string[];
    }
  | { readonly found: false; readonly reason: TranscriptRefusal };

/**
 * Claude Code's name for a working folder's project: the folder, every UTF-16 unit but an ASCII letter or digit written
 * `-`. Null for a folder that is not absolute and normal, or whose name Claude Code would cut.
 */
export function claudeProjectName(folder: string): string | null {
  if (!isAbsolute(folder) || folder.includes('\0')) return null;
  if (folder.split(/[\\/]/u).some((part) => part === '..' || part === '.')) return null;
  const name = folder.replace(/[^A-Za-z0-9]/g, '-');
  return name.length === 0 || name.length > FOLDER_NAME_MAX ? null : name;
}

/** Whether `path` is `folder` or inside it, as real paths. */
function within(path: string, folder: string): boolean {
  const between = relative(folder, path);
  return between === '' || (!between.startsWith(`..${sep}`) && between !== '..' && !isAbsolute(between));
}

/** A real folder, not a link, or null. */
async function realFolder(path: string): Promise<boolean> {
  try {
    const found = await lstat(path);
    return found.isDirectory() && !found.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Where Claude Code keeps the session's transcript, derived from its id and its working folder, and checked: the
 * project's folder is a real folder in `<home>/.claude/projects`, not a link. Null when the id or the folder is not
 * one, or there is no such folder.
 */
export async function claudeTranscriptPath(
  home: string,
  sessionId: string,
  folder: string,
): Promise<{ readonly path: string; readonly root: string } | null> {
  if (!isTranscriptSessionId(sessionId)) return null;
  const name = claudeProjectName(folder);
  if (name === null) return null;
  const root = join(homeForDiscovery(home, "Claude Code's sessions"), '.claude', 'projects');
  const project = join(root, name);
  if (!(await realFolder(project))) return null;
  return { path: join(project, `${sessionId}.jsonl`), root };
}

/**
 * The last `bytes` of a file, as whole lines with the offset each starts at — the partial first line dropped when the
 * read began inside the file. The file is opened without following a link and without waiting on a pipe; then the
 * opened file itself must be a regular file this user owns with one name only (no hard link from elsewhere), and the
 * file its real path names — inside `root` by its own real path — must be that very file, by device and inode, so a
 * file swapped in between the look and the open is not read. Otherwise `REFUSED`; `NO_TRANSCRIPT` when there is none.
 */
async function tailOf(
  path: string,
  root: string,
  bytes: number,
): Promise<
  { readonly lines: readonly { offset: number; text: string }[]; readonly start: number } | TranscriptRefusal
> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'NO_TRANSCRIPT' : 'REFUSED';
  }
  try {
    const info = await handle.stat();
    const uid = process.getuid?.();
    if (!info.isFile() || info.nlink !== 1 || (uid !== undefined && info.uid !== uid)) return 'REFUSED';
    try {
      const real = await realpath(path);
      if (!within(real, await realpath(root))) return 'REFUSED';
      const named = await stat(real);
      if (named.dev !== info.dev || named.ino !== info.ino) return 'REFUSED';
    } catch {
      return 'REFUSED';
    }
    const start = Math.max(0, info.size - bytes);
    const buffer = Buffer.alloc(info.size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    const read = buffer.subarray(0, bytesRead);
    const lines: { offset: number; text: string }[] = [];
    let at = 0;
    // A read that began inside the file began inside a line, whose start was not read: it is not a line.
    if (start > 0) {
      const first = read.indexOf(0x0a);
      at = first === -1 ? read.length : first + 1;
    }
    while (at < read.length) {
      const end = read.indexOf(0x0a, at);
      const stop = end === -1 ? read.length : end;
      // The last line may still be being written: it is read only once it ends.
      if (end === -1) break;
      if (stop > at) lines.push({ offset: start + at, text: read.subarray(at, stop).toString('utf8') });
      at = stop + 1;
    }
    return { lines, start };
  } finally {
    await handle.close();
  }
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

/** A line's key: its kind and where in the file its record starts, with the block's place in the record. */
function keyOf(kind: string, offset: number, block: number): string {
  return `${kind}-${offset * 64 + Math.min(block, 63)}`;
}

/** What Claude Code writes as the person's turn but no person typed: a command's echo, a reminder, a caveat. */
const NOT_ASKED =
  /^\s*(?:<(?:command-name|command-message|command-args|local-command-stdout|local-command-stderr|system-reminder|user-memory-input|bash-input|bash-stdout|bash-stderr)>|Caveat: |\[Request interrupted)/u;

export interface Made {
  readonly lines: SessionLine[];
  lastAt: string | null;
  /** The working folders the records say the session ran in (Claude Code's `cwd`), newest last, each once. */
  readonly cwds: string[];
}

/** A folder a record names as its `cwd`, kept only when it is absolute and of a sane length. */
function cwdOf(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 1_024 && isAbsolute(value) ? value : null;
}

/** Notes a record's folder, newest last, each once. */
function noteCwd(made: Made, value: unknown): void {
  const cwd = cwdOf(value);
  if (cwd === null) return;
  const at = made.cwds.indexOf(cwd);
  if (at !== -1) made.cwds.splice(at, 1);
  made.cwds.push(cwd);
}

/**
 * Claude Code's records as lines (its transcript format, as Claude Code writes it: `type` `user` or `assistant`, a
 * `message` whose `content` is text or blocks — `text`, `tool_use`, `tool_result` — and an ISO `timestamp`). What the
 * person asked; what the agent said; each tool it used, failed when its result says so and running while none came. A
 * subagent's records (`isSidechain`), a turn no person typed and a tool's output are left out.
 */
export function claudeLines(records: readonly { offset: number; text: string }[], boundary: string): Made {
  const made: Made = { lines: [], lastAt: null, cwds: [] };
  const tools = new Map<string, number>();
  const settle = (id: unknown, failed: boolean) => {
    if (typeof id !== 'string') return;
    const index = tools.get(id);
    const line = index === undefined ? undefined : made.lines[index];
    if (index === undefined || line === undefined) return;
    const { running: _running, ...rest } = line;
    made.lines[index] = failed ? { ...rest, failed: true } : rest;
  };
  for (const { offset, text } of records) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    const entry = record(parsed);
    if (entry === null || entry.isSidechain === true) continue;
    const at = isoTime(entry.timestamp);
    if (at !== null) made.lastAt = at;
    noteCwd(made, entry.cwd);
    const message = record(entry.message);
    const content = message?.content;
    if (entry.type === 'user') {
      if (entry.isMeta === true) continue;
      const blocks =
        typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
      blocks.forEach((raw, block) => {
        const part = record(raw);
        if (part === null) return;
        if (part.type === 'tool_result') settle(part.tool_use_id, part.is_error === true);
        else if (part.type === 'text' && typeof part.text === 'string' && !NOT_ASKED.test(part.text)) {
          const asked = sessionText(part.text, SESSION_ASKED_MAX, 'session-prompt', boundary);
          if (asked !== null) made.lines.push({ key: keyOf('asked', offset, block), at, kind: 'asked', text: asked });
        }
      });
    } else if (entry.type === 'assistant' && Array.isArray(content)) {
      content.forEach((raw, block) => {
        const part = record(raw);
        if (part === null) return;
        if (part.type === 'text' && typeof part.text === 'string') {
          const said = sessionText(part.text, SESSION_SAID_MAX, 'session-said', boundary);
          if (said !== null) made.lines.push({ key: keyOf('said', offset, block), at, kind: 'said', text: said });
        } else if (part.type === 'tool_use') {
          const detail = toolDetail(part.name, part.input);
          const shown = detail === null ? null : sessionText(detail, SESSION_DETAIL_MAX, 'session-tool', boundary);
          made.lines.push({
            key: keyOf('did', offset, block),
            at,
            kind: 'did',
            verb: toolVerb(part.name),
            ...(shown === null ? {} : { text: shown }),
            running: true,
          });
          if (typeof part.id === 'string') tools.set(part.id, made.lines.length - 1);
        }
      });
    }
  }
  return made;
}

/** The tail of a transcript, as lines, read in at most two bounded reads. */
export async function transcriptTail(
  where: { readonly path: string; readonly root: string },
  linesOf: (records: readonly { offset: number; text: string }[], boundary: string) => Made,
  boundary: string,
): Promise<TranscriptTail> {
  let read = await tailOf(where.path, where.root, TRANSCRIPT_TAIL_FIRST);
  if (typeof read === 'string') return { found: false, reason: read };
  let made = linesOf(read.lines, boundary);
  if (made.lines.length < LINES_WANTED && read.start > 0) {
    read = await tailOf(where.path, where.root, TRANSCRIPT_TAIL_MAX);
    if (typeof read === 'string') return { found: false, reason: read };
    made = linesOf(read.lines, boundary);
  }
  const lines = newestLines(made.lines);
  return {
    found: true,
    lines,
    partial: read.start > 0 || lines.length < made.lines.length,
    lastAt: made.lastAt,
    cwds: made.cwds,
  };
}

/**
 * The title Claude Code keeps for a session, from its records (Discover projects, design 2026-11-18 §7.6): the last
 * `{"type":"custom-title","customTitle":…}` record's — the name a person gave the session — else the last
 * `{"type":"summary","summary":…}` record's. Nothing else a record holds is looked at, and a record that names neither
 * kind is not even parsed. Raw text, for the caller to envelope; null when neither is there.
 */
export function claudeTitle(records: readonly { offset: number; text: string }[]): string | null {
  let custom: string | null = null;
  let summary: string | null = null;
  for (const { text } of records) {
    if (!text.includes('"custom-title"') && !text.includes('"summary"')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    const entry = record(parsed);
    if (entry === null) continue;
    if (entry.type === 'custom-title' && typeof entry.customTitle === 'string' && entry.customTitle.trim() !== '')
      custom = entry.customTitle;
    else if (entry.type === 'summary' && typeof entry.summary === 'string' && entry.summary.trim() !== '')
      summary = entry.summary;
  }
  return custom ?? summary;
}

/** A session's title — null when its transcript holds none — or why its transcript was not read. */
export type TranscriptTitle =
  | { readonly found: true; readonly title: string | null }
  | { readonly found: false; readonly reason: TranscriptRefusal };

/**
 * A Claude Code session's title from its transcript (Discover projects, design 2026-11-18 §7.6): one read of the file's
 * last `TRANSCRIPT_TAIL_FIRST` bytes, with every check `transcriptTail` makes, and `claudeTitle` of the whole lines in
 * them. The title is one line, cut to `SESSION_TITLE_MAX` characters, through the plain-text sanitiser and inside the
 * untrusted-content envelope with the answer's boundary: a title can carry the words of a message the session read.
 */
export async function transcriptTitle(
  where: { readonly path: string; readonly root: string },
  boundary: string,
): Promise<TranscriptTitle> {
  const read = await tailOf(where.path, where.root, TRANSCRIPT_TAIL_FIRST);
  if (typeof read === 'string') return { found: false, reason: read };
  const title = claudeTitle(read.lines);
  return {
    found: true,
    title:
      title === null ? null : sessionText(title.replace(/\s+/gu, ' '), SESSION_TITLE_MAX, 'session-title', boundary),
  };
}

/** A day's folder name parts, in this Mac's own time, as Codex makes them. */
function dayParts(at: Date): [string, string, string] {
  return [String(at.getFullYear()), String(at.getMonth() + 1).padStart(2, '0'), String(at.getDate()).padStart(2, '0')];
}

/**
 * Where Codex keeps the conversation's transcript: the one file named `rollout-<time>-<conversation>.jsonl` in the day
 * folders from the day after `lastSeen` back `CODEX_DAYS_BACK` days, each a real folder under `<home>/.codex/sessions`.
 * Null when the id is not one, or no such file is there.
 */
export async function codexTranscriptPath(
  home: string,
  thread: string,
  lastSeen: Date,
): Promise<{ readonly path: string; readonly root: string } | null> {
  if (!isTranscriptSessionId(thread) || Number.isNaN(lastSeen.getTime())) return null;
  const root = join(homeForDiscovery(home, "Codex's sessions"), '.codex', 'sessions');
  const name = new RegExp(`^rollout-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-${thread}\\.jsonl$`, 'u');
  for (let back = -1; back <= CODEX_DAYS_BACK; back += 1) {
    const [year, month, day] = dayParts(new Date(lastSeen.getTime() - back * DAY_MS));
    const folder = join(root, year, month, day);
    if (
      !(await realFolder(join(root, year))) ||
      !(await realFolder(join(root, year, month))) ||
      !(await realFolder(folder))
    )
      continue;
    let seen = 0;
    try {
      for await (const entry of await opendir(folder)) {
        seen += 1;
        if (seen > CODEX_DAY_ENTRIES) break;
        if (entry.isFile() && name.test(entry.name)) return { path: join(folder, entry.name), root };
      }
    } catch {
      // A folder that cannot be read holds nothing to read.
    }
  }
  return null;
}

/** Whether a Codex tool's output says it failed: its exit code, as the output's metadata or its first line says it. */
function codexFailed(output: unknown): boolean {
  let given: unknown = output;
  if (typeof given === 'string') {
    const said = /exited with code (-?[0-9]+)/u.exec(given.slice(0, 512));
    if (said !== null) return said[1] !== '0';
    try {
      given = given.length <= 64 * 1024 ? JSON.parse(given) : null;
    } catch {
      return false;
    }
  }
  const code = record(record(given)?.metadata)?.exit_code;
  return typeof code === 'number' && code !== 0;
}

/** What Codex writes as the person's turn but no person typed: the context and instructions it adds. */
const CODEX_NOT_ASKED = /^\s*<(?:environment_context|user_instructions|user_shell_command)>/u;

/**
 * Codex's records as lines (its rollout format, as Codex writes it: `{timestamp, type, payload}` — `event_msg` with a
 * `user_message` or `agent_message`, and `response_item` with a `function_call`, `custom_tool_call`, `local_shell_call` or
 * `web_search_call`, and their outputs). What the person asked; what the agent said; each tool it used, failed when its
 * output's exit code says so and running while none came. Reasoning and every output's text are left out.
 */
export function codexLines(records: readonly { offset: number; text: string }[], boundary: string): Made {
  const made: Made = { lines: [], lastAt: null, cwds: [] };
  const tools = new Map<string, number>();
  for (const { offset, text } of records) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    const entry = record(parsed);
    const payload = record(entry?.payload);
    if (entry === null || payload === null) continue;
    const at = isoTime(entry.timestamp);
    if (at !== null) made.lastAt = at;
    if (entry.type === 'event_msg') {
      const message = typeof payload.message === 'string' ? payload.message : null;
      if (message === null) continue;
      if (payload.type === 'user_message' && !CODEX_NOT_ASKED.test(message)) {
        const asked = sessionText(message, SESSION_ASKED_MAX, 'session-prompt', boundary);
        if (asked !== null) made.lines.push({ key: keyOf('asked', offset, 0), at, kind: 'asked', text: asked });
      } else if (payload.type === 'agent_message') {
        const said = sessionText(message, SESSION_SAID_MAX, 'session-said', boundary);
        if (said !== null) made.lines.push({ key: keyOf('said', offset, 0), at, kind: 'said', text: said });
      }
      continue;
    }
    if (entry.type !== 'response_item') continue;
    if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
      const index = typeof payload.call_id === 'string' ? tools.get(payload.call_id) : undefined;
      const line = index === undefined ? undefined : made.lines[index];
      if (index !== undefined && line !== undefined) {
        const { running: _running, ...rest } = line;
        made.lines[index] = codexFailed(payload.output) ? { ...rest, failed: true } : rest;
      }
      continue;
    }
    let name: unknown;
    let input: unknown;
    if (payload.type === 'function_call') [name, input] = [payload.name, payload.arguments];
    else if (payload.type === 'custom_tool_call') [name, input] = [payload.name, payload.input];
    else if (payload.type === 'local_shell_call') [name, input] = ['local_shell', record(payload.action)];
    else if (payload.type === 'web_search_call') [name, input] = ['web_search', record(payload.action)];
    else continue;
    const detail = toolDetail(name, input);
    const shown = detail === null ? null : sessionText(detail, SESSION_DETAIL_MAX, 'session-tool', boundary);
    made.lines.push({
      key: keyOf('did', offset, 0),
      at,
      kind: 'did',
      verb: toolVerb(name),
      ...(shown === null ? {} : { text: shown }),
      running: true,
    });
    if (typeof payload.call_id === 'string') tools.set(payload.call_id, made.lines.length - 1);
  }
  return made;
}

/**
 * The characters a linked folder may hold, and nothing else: letters and digits of any script, the space, and
 * `- _ . + @ , ~ /`. No quote, `$`, `;`, backquote, `|`, `&`, `<`, `>`, `*`, `?`, `!`, brace, bracket, `#`, `%`,
 * parenthesis or control character, so the folder cannot read as anything but a folder wherever it is handed on. The
 * app's opener holds a link to the same set (`links.rs`).
 */
const LINKABLE_FOLDER = /^[\p{L}\p{N} \-_.+@,~/]+$/u;

/** Whether `folder` may be a link's folder: absolute, at most 1,024 characters, of `LINKABLE_FOLDER`, no `.`, `..` or empty step. */
export function isLinkableFolder(folder: string): boolean {
  if (!folder.startsWith('/') || folder.length > 1_024 || !LINKABLE_FOLDER.test(folder)) return false;
  return !folder
    .split('/')
    .slice(1)
    .some((step) => step === '' || step === '.' || step === '..');
}

/**
 * The link Open session opens for a Claude Code session (Claude Code's `claude-cli://` deep link, documented at
 * code.claude.com/docs/en/deep-links, read 2026-11-16): a new terminal in the session's folder, `/resume <session>`
 * typed and not sent until the person presses Return. Null when the folder or the id is not one.
 */
export function claudeOpenLink(sessionId: string, folder: string): string | null {
  if (!isTranscriptSessionId(sessionId) || claudeProjectName(folder) === null || !isLinkableFolder(folder)) return null;
  return `claude-cli://open?cwd=${encodeURIComponent(folder)}&q=${encodeURIComponent(`/resume ${sessionId}`)}`;
}

/**
 * Open session's link for a Claude Code session whose transcript was read (security review of phase 8, MED-1): its
 * folder is one the transcript's own records name as their `cwd` — newest first — that Claude Code files under the
 * transcript's own project folder, and whose real path is the real path of the folder core's take recorded for the
 * session. A folder a take names that the transcript does not, or one whose name only maps to the same project folder,
 * gives no link; so does a take with no folder.
 */
export async function claudeOpenFor(
  sessionId: string,
  takeFolder: string | null,
  cwds: readonly string[],
): Promise<string | null> {
  if (takeFolder === null) return null;
  const project = claudeProjectName(takeFolder);
  if (project === null) return null;
  let taken: string;
  try {
    taken = await realpath(takeFolder);
  } catch {
    return null;
  }
  for (const cwd of [...cwds].reverse()) {
    if (claudeProjectName(cwd) !== project) continue;
    try {
      if ((await realpath(cwd)) !== taken) continue;
    } catch {
      continue;
    }
    return claudeOpenLink(sessionId, cwd);
  }
  return null;
}
