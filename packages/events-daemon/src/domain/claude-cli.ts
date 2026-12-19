import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, chmod, lstat, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { CommsError, signalChildGroup } from '@agentcomms/core';
import { DESCRIBE_TOOL_SERVER } from '@agentcomms/events';
import { trackRunGroup } from '../runtime/run-groups.ts';
import { DESCRIBE_SYSTEM, DESCRIBE_SYSTEM_TOOLS, type DescribeFrameV2, plainText } from './describe-brief.ts';
import { toolSummary } from './tool-summary.ts';

/**
 * Describe it on the person's own Claude subscription (workflows design §11.4; 0.37.0 round 3, design
 * 2026-10-29-describe-test-bench §1.2, §1.3): `claude`, on this Mac, signed in, run in the CLI process the person
 * started — never in the event service. One file pins how: where it is looked for, the flags it is run with, its idle
 * limit and outer bound, and its answer's cap.
 *
 * It runs by `spawn` at an absolute path, with no shell, in its own process group; in one owner-only folder,
 * `<agentcomms state>/describe/`, which holds nothing, so Claude files every Describe it session under one project and
 * `claude --resume <id>` in that folder opens one; with the prompt on stdin; and with no tools, no MCP servers, and as
 * little of the person's own settings and hooks as the CLI allows. The flags were read from `claude --help` of Claude
 * Code 2.1.311 on 2026-10-29 (`test/fixtures/claude-help-2.1.311.txt`, which the tests check every flag against):
 *
 * - `-p` (`--print`), `--output-format stream-json`, `--verbose` and `--include-partial-messages`: one answer, streamed
 *   as it is written, one JSON event a line, ending with one result event, then exit (`stream-json` needs `--verbose`
 *   in print mode; the partial messages are what show the answer growing);
 * - `--safe-mode`: CLAUDE.md, skills, plugins, hooks, MCP servers, custom commands and agents off, sign-in kept (`--bare`
 *   would also skip hooks, but reads no subscription sign-in, so it is not used);
 * - `--tools ""`: no built-in tool at all;
 * - `--strict-mcp-config` with `--mcp-config {"mcpServers":{}}`: no MCP server, whatever is configured elsewhere;
 * - `--permission-prompts none`: anything that would ask is denied;
 * - `--session-id <uuid>` on a conversation's first turn, and `--resume <uuid>` on each later one (§1.2): the session is
 *   kept, so `--no-session-persistence` is gone, and the model holds the conversation, so a later turn sends only what
 *   is new;
 * - `--system-prompt`: Claude Code's own coding prompt replaced by Describe it's one line (`DESCRIBE_SYSTEM`); the
 *   brief, the grammar and the person's turn ride on stdin, so no word of the prompt is in its arguments.
 *
 * `--setting-sources` is not passed: an empty list is not one its help documents, and `--safe-mode` already turns the
 * person's customisations off. A CLI that refuses one of these flags says so, and the person is offered a key.
 *
 * A turn that looks things up (round 4, design 2026-10-30-describe-agent §3.1) keeps those flags but `--safe-mode`,
 * and changes or adds only what gives it our tools and nothing else:
 *
 * - `--setting-sources project --disable-slash-commands` in `--safe-mode`'s place: run in the empty describe folder,
 *   it loads no settings — the person's hooks, enabled plugins, MCP servers and CLAUDE.md stay out, their sign-in is
 *   kept — and no skill or slash command at all, Claude Code's own bundled ones included;
 * - `--tools ""` still: no built-in tool at all — no shell, file, web or edit, and no `Skill`;
 * - `--mcp-config <file>`, beside `--strict-mcp-config`, in place of the empty list: one server, `agentcomms`, the
 *   person's own gateway in `--describe` mode, which exposes only the allow-listed tools of the accounts they chose;
 * - `--allowedTools`, naming exactly those tools as `mcp__agentcomms__<tool>`: with `--permission-prompts none`, every
 *   other tool is refused without asking;
 * - `--system-prompt` with the line that says it looks things up (`DESCRIBE_SYSTEM_TOOLS`).
 *
 * The Describe skills reach the model as text, after the brief, on a conversation's first turn (`describe-skills.ts`),
 * never as skills Claude Code loads. The live checks on the owner's Claude 2.1.311 (2026-10-30, `CLAUDE_TOOLS_ISOLATION`)
 * found: `--safe-mode` drops the server it is given (no tools at all); `--bare` reads no subscription sign-in ("Not
 * logged in"); `--setting-sources project` with `--tools Skill` exposed Claude Code's bundled skills, among them ones
 * with inline shell and a code review that posts to a pull request (security review of round 4, M1); and
 * `--setting-sources project --disable-slash-commands --tools ""` listed exactly the 31 look-up tools, the `agentcomms`
 * server, no skill and no slash command, with the sign-in kept. Each such turn's `init` event is read before anything
 * else, and a turn that starts with more than that is stopped there (`DESCRIBE_SETUP_UNEXPECTED`).
 *
 * A turn has no deadline from its start (§1.3): it ends when the answer is complete, when the person presses Stop, or
 * after 120 seconds in which Claude sent nothing at all — the old deadline's number, from the last thing it said — and,
 * so a stream that trickles forever still ends, after 15 minutes in all. Every end kills `claude`'s whole process group.
 */

/** The CLI these flags were read from, and when. */
export const CLAUDE_CLI_CHECKED: { readonly version: '2.1.311'; readonly readAt: '2026-10-29' } = Object.freeze({
  version: '2.1.311',
  readAt: '2026-10-29',
} as const);

/** Where `claude` is looked for after `PATH`: the home's own installs first, then Homebrew's and the system's. */
export const CLAUDE_CLI_CANDIDATES: readonly string[] = Object.freeze([
  '~/.claude/local/claude',
  '~/.local/bin/claude',
  '/opt/homebrew/bin/claude',
  '/usr/local/bin/claude',
]);

/** The flags every call passes, before the session's flag, `--system-prompt` and its line. */
export const CLAUDE_CLI_FLAGS: readonly string[] = Object.freeze([
  '-p',
  '--output-format',
  'stream-json',
  '--verbose',
  '--include-partial-messages',
  '--safe-mode',
  '--tools',
  '',
  '--strict-mcp-config',
  '--mcp-config',
  '{"mcpServers":{}}',
  '--permission-prompts',
  'none',
]);

/**
 * How a turn that looks things up keeps the person's own setup out (round 4 §3.1), fixed by the live checks above:
 * project settings only, and no skill or slash command, in `--safe-mode`'s place. Its built-in tools stay `--tools ""`.
 */
export const CLAUDE_TOOLS_ISOLATION: {
  readonly replaces: '--safe-mode';
  readonly with: readonly string[];
} = Object.freeze({
  replaces: '--safe-mode',
  with: Object.freeze(['--setting-sources', 'project', '--disable-slash-commands']),
} as const);

/** The prefix Claude gives each tool of the one server a turn has: `mcp__agentcomms__slack_search`. */
export const CLAUDE_TOOL_PREFIX: string = `mcp__${DESCRIBE_TOOL_SERVER}__`;

/** What a turn that looks things up is given (round 4 §3.1): its server's config, and its tools. */
export interface ClaudeTools {
  /** The file naming the one MCP server, `agentcomms`, written in the describe folder for this turn alone. */
  readonly mcpConfigPath: string;
  /** The tools it may call, as the gateway names them (`slack_search`): `DESCRIBE_TOOL_ALLOW_LIST`. */
  readonly allowed: readonly string[];
}

const TOOL_WORD = /^[a-z][a-z0-9_]{0,63}$/u;

/**
 * The flags a turn passes before its session's: the pinned ones for a turn without tools, and for one with tools the
 * same with project settings and no skills in safe mode's place, its server's file in place of the empty list, and its
 * tools allowed (round 4 §3.1).
 */
export function claudeTurnFlags(tools: ClaudeTools | null): readonly string[] {
  if (tools === null) return CLAUDE_CLI_FLAGS;
  if (!isAbsolute(tools.mcpConfigPath)) throw new TypeError('a turn’s tools are given at absolute paths');
  if (tools.allowed.length === 0 || tools.allowed.some((tool) => !TOOL_WORD.test(tool)))
    throw new TypeError('a turn’s tools are named as the gateway names them');
  const flags = CLAUDE_CLI_FLAGS.flatMap((flag) =>
    flag === CLAUDE_TOOLS_ISOLATION.replaces
      ? CLAUDE_TOOLS_ISOLATION.with
      : flag === '{"mcpServers":{}}'
        ? [tools.mcpConfigPath]
        : [flag],
  );
  return [...flags, '--allowedTools', tools.allowed.map((tool) => `${CLAUDE_TOOL_PREFIX}${tool}`).join(',')];
}

/**
 * Whether a tools turn's `init` event lists no more than Describe it allows (round 4 §3.1, security review M1): its
 * tools a list of our server's allowed ones and nothing else — no built-in tool, no other server's — no skill, no slash
 * command, and no MCP server but `agentcomms`. Fewer of our tools is fine: a part that did not start. A list that is not
 * one is more than it allows.
 */
export function claudeInitAllowed(init: Readonly<Record<string, unknown>>, tools: ClaudeTools): boolean {
  const ours = new Set(tools.allowed.map((tool) => `${CLAUDE_TOOL_PREFIX}${tool}`));
  const empty = (value: unknown) => value === undefined || (Array.isArray(value) && value.length === 0);
  if (!Array.isArray(init.tools) || init.tools.some((tool) => typeof tool !== 'string' || !ours.has(tool)))
    return false;
  if (!empty(init.skills) || !empty(init.slash_commands)) return false;
  const servers = init.mcp_servers;
  if (servers === undefined) return true;
  return Array.isArray(servers) && servers.every((server) => isRecord(server) && server.name === DESCRIBE_TOOL_SERVER);
}

/** The session's flag: a new session on a conversation's first turn, and that session resumed on each later one. */
export function claudeSessionFlags(session: { readonly id: string; readonly resume: boolean }): readonly string[] {
  return session.resume ? ['--resume', session.id] : ['--session-id', session.id];
}

/** How long Claude may say nothing before a turn ends (§1.3), and the most a turn may take in all. */
export const CLAUDE_CLI_IDLE_MS = 120_000;
export const CLAUDE_CLI_BOUND_MS = 900_000;
/** The most the final answer's text may be (§11.4): the stream around it is not counted against it. */
export const CLAUDE_CLI_MAX_OUTPUT_BYTES = 262_144;
/** The most one line of the stream may be, and the stream in all: an answer at the cap, its events and its echo. */
export const CLAUDE_STREAM_MAX_LINE_BYTES = 1_048_576;
export const CLAUDE_STREAM_MAX_BYTES = 33_554_432;
/** How often the answer's length is shown, at most (§1.11), and the most of its thinking one frame or one turn carries. */
export const CLAUDE_WRITING_EVERY_MS = 250;
export const CLAUDE_THINKING_FRAME_CHARS = 2_000;
export const CLAUDE_THINKING_MAX_CHARS = 262_144;
/** The most of the agent's own words one frame or one turn carries (round 4 §2). */
export const CLAUDE_TEXT_FRAME_CHARS = 2_000;
export const CLAUDE_TEXT_MAX_CHARS = 262_144;
/**
 * The most of one look-up's result a frame carries (§2), and of all of them in one turn: past that a result's frame
 * still says what it found, but not the whole of it, so a turn that looks up a lot stays far inside the app's 8 MiB.
 */
export const CLAUDE_TOOL_CONTENT_BYTES = 16_384;
export const CLAUDE_TOOL_CONTENT_MAX_BYTES = 1_048_576;
/** The most of one look-up's arguments a frame carries, as JSON, and the most of them streamed that is read. */
const TOOL_INPUT_BYTES = 8_192;
const TOOL_INPUT_STREAM_BYTES = 65_536;
/** How long `claude`'s group has to end on SIGTERM before it is killed. */
const KILL_GRACE_MS = 1_000;

/** A Claude session's id: a UUID, written as the CLI writes one. */
export const CLAUDE_SESSION_ID: RegExp = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/**
 * The variables `claude` keeps: what it needs to find its sign-in and run. Nothing of Agent Comms', and nothing that
 * would mark it an agent's shell.
 */
const KEPT_VARIABLES: readonly string[] = [
  'HOME',
  'USER',
  'LOGNAME',
  'PATH',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TMPDIR',
  'CLAUDE_CONFIG_DIR',
];

async function executable(path: string): Promise<boolean> {
  try {
    const found = await stat(path);
    if (!found.isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * `claude`'s absolute path: the first executable file named `claude` in `PATH`'s absolute folders, then in the
 * candidates; null when there is none. A relative `PATH` entry is passed over, so the current folder never chooses.
 */
export async function findClaude(env: NodeJS.ProcessEnv): Promise<string | null> {
  const home = typeof env.HOME === 'string' && isAbsolute(env.HOME) ? env.HOME : null;
  const folders = (env.PATH ?? '').split(delimiter).filter((folder) => folder !== '' && isAbsolute(folder));
  const candidates = [
    ...folders.map((folder) => join(folder, 'claude')),
    ...CLAUDE_CLI_CANDIDATES.flatMap((candidate) =>
      candidate.startsWith('~/') ? (home === null ? [] : [join(home, candidate.slice(2))]) : [candidate],
    ),
  ];
  for (const candidate of candidates) if (await executable(candidate)) return candidate;
  return null;
}

/**
 * What the describe folder may hold of Describe it's own (round 4 §3.1): the folder of the turns' server files. Finder's
 * own `.DS_Store`, left when the person opens the folder, is no file of theirs either. Anything else is.
 */
const DESCRIBE_OWN_ENTRIES: readonly string[] = ['.DS_Store', 'tools'];

/**
 * What an earlier build of round 4 wrote there and no turn reads any more (security review M1): the Describe plugin,
 * and a copy of it left half-written. Cleared away — a link as a link, never what it points at.
 */
const DESCRIBE_OLD_ENTRIES: readonly (string | RegExp)[] = ['plugin', /^\.plugin-[A-Za-z0-9]{6}$/u];

const describeOld = (name: string): boolean =>
  DESCRIBE_OLD_ENTRIES.some((old) => (typeof old === 'string' ? old === name : old.test(name)));

/**
 * The one folder every Describe it session runs in (§1.2): `<agentcomms state>/describe/`, made on first use, the
 * person's alone (`0700`), a real folder rather than a link, and empty of anything but Describe it's own — so Claude
 * sees no file of theirs. Its real path is given back, as Claude files the sessions under it and `cd '<folder>' &&
 * claude --resume <id>` opens one.
 */
export async function describeFolder(stateDir: string): Promise<string> {
  const folder = join(stateDir, 'describe');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const found = await lstat(folder);
  if (!found.isDirectory() || found.isSymbolicLink())
    throw new CommsError('BAD_DATA', 'the folder Describe it runs Claude in is not a folder of its own', {
      details: { reason: 'DESCRIBE_FOLDER_UNSAFE' },
      hint: `Remove ${folder}, and Describe it makes it again.`,
    });
  if (process.platform !== 'win32') {
    if (typeof process.getuid === 'function' && found.uid !== process.getuid())
      throw new CommsError('BAD_DATA', 'the folder Describe it runs Claude in is not yours', {
        details: { reason: 'DESCRIBE_FOLDER_UNSAFE' },
        hint: `Remove ${folder}, and Describe it makes it again.`,
      });
    if ((found.mode & 0o777) !== 0o700) await chmod(folder, 0o700);
  }
  for (const name of await readdir(folder))
    if (describeOld(name)) await rm(join(folder, name), { recursive: true, force: true });
  if ((await readdir(folder)).some((name) => !DESCRIBE_OWN_ENTRIES.includes(name)))
    throw new CommsError('BAD_DATA', 'the folder Describe it runs Claude in is not empty', {
      details: { reason: 'DESCRIBE_FOLDER_NOT_EMPTY' },
      hint: `Describe it runs Claude in an empty folder, so it sees no file of yours: empty ${folder}, then try again.`,
    });
  return realpath(folder);
}

/** Why `claude` gave no draft, in closed words: never its own output, which could carry anything. */
export type ClaudeCliRefusal =
  | 'DESCRIBE_IDLE'
  | 'DESCRIBE_BOUND'
  | 'DESCRIBE_STOPPED'
  | 'CLAUDE_RESPONSE_TOO_LARGE'
  | 'CLAUDE_FLAG_REFUSED'
  | 'CLAUDE_SESSION_GONE'
  | 'CLAUDE_FAILED'
  | 'CLAUDE_RESPONSE_MALFORMED'
  | 'CLAUDE_REFUSED'
  /** A tools turn's `init` listed more than Describe it allows, or none came first (round 4, security review M1). */
  | 'DESCRIBE_SETUP_UNEXPECTED';

/** The words each early end says (§1.3). Never "did not answer within 120 seconds". */
export const DESCRIBE_ENDED_WORDS: Readonly<Record<'DESCRIBE_IDLE' | 'DESCRIBE_BOUND' | 'DESCRIBE_STOPPED', string>> =
  Object.freeze({
    DESCRIBE_IDLE: 'Claude stopped answering for 2 minutes. Your conversation is kept: send a message to carry on.',
    DESCRIBE_BOUND:
      'Claude was still answering after 15 minutes, so it was stopped. Your conversation is kept: send a message to carry on.',
    DESCRIBE_STOPPED: 'Stopped. Send a message to carry on.',
  });

/** A turn that ended early (§1.3), in its words alone, with no hint: the panel shows them as they are. */
export function describeEnded(reason: keyof typeof DESCRIBE_ENDED_WORDS): CommsError {
  return new CommsError('PROVIDER_UNAVAILABLE', DESCRIBE_ENDED_WORDS[reason], { details: { reason } });
}

/** The words for a tools turn stopped at its start (security review M1): plain, and nothing Claude said. */
export const DESCRIBE_SETUP_WORDS = 'Claude started with more than Describe it allows, so it was stopped';

function refused(reason: ClaudeCliRefusal): never {
  if (reason === 'DESCRIBE_IDLE' || reason === 'DESCRIBE_BOUND' || reason === 'DESCRIBE_STOPPED')
    throw describeEnded(reason);
  if (reason === 'DESCRIBE_SETUP_UNEXPECTED')
    throw new CommsError('PROVIDER_UNAVAILABLE', DESCRIBE_SETUP_WORDS, {
      details: { reason },
      hint: 'Update Agent Comms and Claude Code, or turn every account off to describe it without looking things up.',
    });
  const flags = reason === 'CLAUDE_FLAG_REFUSED';
  throw new CommsError(
    'PROVIDER_UNAVAILABLE',
    flags
      ? 'this Claude Code does not take the flags Describe it runs it with, which turn its tools, MCP servers and hooks off'
      : reason === 'CLAUDE_RESPONSE_TOO_LARGE'
        ? 'Claude’s answer was larger than 256 KB'
        : reason === 'CLAUDE_SESSION_GONE'
          ? 'Claude no longer has this conversation'
          : 'Claude gave no draft',
    {
      details: { reason },
      hint: flags
        ? 'Update Claude Code, or describe it with a key kept for Analyse: --provider openrouter or --provider anthropic.'
        : 'Try again, or describe it with a key kept for Analyse: --provider openrouter or --provider anthropic.',
    },
  );
}

/** Whether an error is `claude`'s refusal for `reason`. */
export function isClaudeRefusal(error: unknown, reason: ClaudeCliRefusal): boolean {
  return (
    error instanceof CommsError &&
    typeof error.details === 'object' &&
    error.details !== null &&
    (error.details as { reason?: unknown }).reason === reason
  );
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const MODEL_NAME = /^[A-Za-z0-9._:@/-]{1,128}$/u;

/** The model's text and name from `claude`'s one result event, `{ type: "result", … }`. */
function readClaudeResult(fields: Readonly<Record<string, unknown>>): {
  readonly text: string;
  readonly model: string | null;
} {
  if (fields.type !== 'result') return refused('CLAUDE_RESPONSE_MALFORMED');
  if (fields.is_error === true || fields.subtype !== 'success') return refused('CLAUDE_REFUSED');
  if (typeof fields.result !== 'string') return refused('CLAUDE_RESPONSE_MALFORMED');
  const usage = fields.modelUsage;
  const models = isRecord(usage) ? Object.keys(usage).filter((name) => MODEL_NAME.test(name)) : [];
  return { text: fields.result, model: models[0] ?? null };
}

/** The model's text and name from `claude -p --output-format json`'s one result. */
export function readClaudeOutput(stdout: string): { readonly text: string; readonly model: string | null } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return refused('CLAUDE_RESPONSE_MALFORMED');
  }
  if (!isRecord(parsed)) return refused('CLAUDE_RESPONSE_MALFORMED');
  return readClaudeResult(parsed);
}

/** What one turn needs: which `claude`, what it is told, which session, where, and who hears its progress. */
export interface ClaudeTurnOptions {
  /** `claude`'s absolute path, as `findClaude` found it. */
  readonly claude: string;
  /** The person's turn, on stdin after the brief. */
  readonly prompt: string;
  /** The brief and the grammar, on stdin before the turn: a conversation's first turn only; empty after. */
  readonly system: string;
  /** The session: a new one (`resume: false`) on a first turn, else the one to resume. */
  readonly session: { readonly id: string; readonly resume: boolean };
  /** `describeFolder`'s folder. */
  readonly folder: string;
  /** The CLI's environment: what `claude` keeps of it. */
  readonly env: NodeJS.ProcessEnv;
  /** The answer's length as it grows, its thinking, its words and its look-ups, as frames (§1.11; round 4 §2). */
  readonly onFrame: (frame: DescribeFrameV2) => void;
  /** Our tools and skills (round 4 §3.1), or none: the person's own Claude, with look-ups they agreed to. */
  readonly tools?: ClaudeTools | null | undefined;
  /** Stop: ends `claude`'s group, and the turn with `DESCRIBE_STOPPED`. */
  readonly signal: AbortSignal;
  readonly idleMs?: number | undefined;
  readonly boundMs?: number | undefined;
  /** Test seam: a smaller cap on the answer's text. */
  readonly maxOutputBytes?: number | undefined;
  /**
   * The event service's own folder (`EventPaths.root`), where `claude`'s group is written down while the turn runs, so
   * that if this process is killed mid-turn the event service's next start stops it (LOW 6). Left out, nothing is.
   */
  readonly groups?: string | undefined;
}

/** A turn's answer: the model's text and name, and the session it ran in, as Claude reported it. */
export interface ClaudeTurnAnswer {
  readonly text: string;
  readonly model: string | null;
  readonly session: { readonly id: string; readonly folder: string };
}

/**
 * Ends `child`'s whole group: its process group on macOS and Linux, its tree on Windows. Never throws. Only while
 * `child` is still there (security review of 0.37.0 round 3, L6): once it has exited, Node has reaped it, and its pid —
 * its group's id — may already be another process's, which a signal or `taskkill /T` would end instead. Until then,
 * alive or not yet reaped, the pid is still its own.
 */
function killGroup(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    const system = process.env.SystemRoot ?? 'C:\\Windows';
    execFile(
      join(system, 'System32', 'taskkill.exe'),
      ['/T', '/F', '/PID', String(pid)],
      { windowsHide: true },
      () => undefined,
    );
    return;
  }
  // Through core's guarded kill: refused for a pid that is not one, or for this process's own group.
  signalChildGroup(child, signal);
}

/*
 * Reading the agent at work from the stream (round 4 §2). What follows is modelled on Claude Stream's reader —
 * `parseClaudeNdjsonLine` and `ClaudeStreamSession` in `packages/claude-bridge/src/parse.ts` of the agent-stream
 * repository, MIT, Copyright (c) 2026 CUE++ contributors, the same owner's — copied in its approach and not imported,
 * since that package is unpublished and its entry pulls in Node's child_process: which events carry a look-up (a
 * `tool_use` block's start, the whole assistant message's block, the next user message's `tool_result` blocks), that a
 * look-up is shown once by its id, and how a result's content is its text. Bounds, plain text and the summaries are
 * Agent Comms' own.
 */

/** A tool call's id as Claude writes one (`toolu_…`), and a tool's name: anything else is not framed. */
const TOOL_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const TOOL_NAME = /^[A-Za-z0-9_.:-]{1,128}$/u;

/** A tool's name as a frame gives it: the gateway's own for our server's tools (`slack_search`), else Claude's. */
function frameToolName(name: string): string {
  return name.startsWith(CLAUDE_TOOL_PREFIX) && name.length > CLAUDE_TOOL_PREFIX.length
    ? name.slice(CLAUDE_TOOL_PREFIX.length)
    : name;
}

/** `text` cut to at most `bytes` of UTF-8, at a character's end. */
function cutBytes(text: string, bytes: number): string {
  if (Buffer.byteLength(text) <= bytes) return text;
  let out = '';
  let used = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char);
    if (used + size > bytes) break;
    out += char;
    used += size;
  }
  return out;
}

/**
 * A look-up's arguments as a frame shows them (round 4 §2): the model's, so every string is plain text and at most 1,000
 * characters, every list at most 50 items and every object 50 keys, four levels deep; and, as JSON, at most 8 KiB, or
 * nothing of them. Never an object that is not a plain record.
 */
function boundedInput(value: unknown): Readonly<Record<string, unknown>> {
  const bound = (item: unknown, depth: number): unknown => {
    if (typeof item === 'string') return [...plainText(item, true)].slice(0, 1_000).join('');
    if (typeof item === 'number') return Number.isFinite(item) ? item : null;
    if (typeof item === 'boolean' || item === null) return item;
    if (depth >= 4) return null;
    if (Array.isArray(item)) return item.slice(0, 50).map((entry) => bound(entry, depth + 1));
    if (isRecord(item)) {
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(item).slice(0, 50))
        Object.defineProperty(out, [...plainText(key, false)].slice(0, 64).join(''), {
          value: bound(entry, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      return out;
    }
    return null;
  };
  if (!isRecord(value)) return {};
  const input = bound(value, 0) as Record<string, unknown>;
  return Buffer.byteLength(JSON.stringify(input)) <= TOOL_INPUT_BYTES ? input : {};
}

/** A tool result's text blocks, as Claude hands them back: its content as a string, or the text of its blocks. */
function resultTexts(content: unknown): string[] {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((block) =>
    isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
  );
}

/** One content block of the message being streamed, by its index (round 4 §2). */
type Block =
  | { readonly kind: 'thinking' }
  /**
   * Text is the agent's words, or its answer — the JSON object, bare or fenced — once its first characters say which.
   * In words, `held` is the start of a line not yet shown: the answer may begin a line of its own after them.
   */
  | { readonly kind: 'text'; state: 'undecided' | 'words' | 'answer'; lead: string; held: string | null }
  | { readonly kind: 'tool'; readonly id: string; readonly name: string; json: string; overflow: boolean };

/** Whether a text block whose first characters are `lead` is the answer, the agent's words, or not yet known. */
function classify(lead: string): 'words' | 'answer' | null {
  const start = lead.trimStart();
  if (start === '') return null;
  if (start.startsWith('{')) return 'answer';
  if (!start.startsWith('`')) return 'words';
  if (start.length < 3) return null;
  return start.startsWith('```') ? 'answer' : 'words';
}

/**
 * Runs one turn of a Describe it conversation (§1.2, §1.3): `claude` at `claude` (absolute), with the pinned flags and
 * the session's, the brief (on a first turn) and the turn on stdin, in `folder`, in a process group of its own. Its
 * stream is read line by line: the answer's length reaches `onFrame` as `writing` at most every 250 ms, and its
 * thinking as `thinking`, at most 2,000 characters a frame; the answer is the result event's text, at most 256 KiB.
 * The turn ends early, killing the group, when Claude sends nothing for `idleMs`, at `boundMs` in all, or on `signal`.
 *
 * With `tools` (round 4 §2, §3.1) it runs with our server and skills, and the stream says more, parsed as Claude
 * Stream's `parseClaudeNdjsonLine` and `ClaudeStreamSession` read it: the agent's words as `text`, a text block being its
 * words or its answer by how it starts; each look-up as `tool` — its input from the `tool_use` block's start and its
 * streamed `input_json_delta`, or from the whole assistant message's block, whichever comes first, once — and what it
 * found as `tool-result`, from the next user message's `tool_result` blocks, with its summary and at most 16 KiB of it.
 * Thinking and words waiting to be shown go before a look-up's frame, so the frames keep the order things happened in;
 * and while a look-up runs, Claude saying nothing is not idleness: the idle limit waits for its result.
 */
export async function runClaudeTurn(options: ClaudeTurnOptions): Promise<ClaudeTurnAnswer> {
  if (!isAbsolute(options.claude)) throw new TypeError('claude runs at an absolute path');
  if (!CLAUDE_SESSION_ID.test(options.session.id)) throw new TypeError('a Claude session id is a UUID');
  const tools = options.tools ?? null;
  const flags = claudeTurnFlags(tools);
  if (options.signal.aborted) return refused('DESCRIBE_STOPPED');
  const env: NodeJS.ProcessEnv = {};
  for (const name of KEPT_VARIABLES) if (typeof options.env[name] === 'string') env[name] = options.env[name];
  const idleMs = options.idleMs ?? CLAUDE_CLI_IDLE_MS;
  const boundMs = options.boundMs ?? CLAUDE_CLI_BOUND_MS;
  const maxOutput = options.maxOutputBytes ?? CLAUDE_CLI_MAX_OUTPUT_BYTES;
  const child = spawn(
    options.claude,
    [
      ...flags,
      ...claudeSessionFlags(options.session),
      '--system-prompt',
      tools === null ? DESCRIBE_SYSTEM : DESCRIBE_SYSTEM_TOOLS,
    ],
    {
      cwd: options.folder,
      env,
      shell: false,
      windowsHide: true,
      // Its own process group (§1.3), so every end — Stop, the idle limit, the bound, the CLI's own SIGTERM — kills
      // `claude` and anything it started, at once. Windows ends its tree with taskkill instead.
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  // The CLI ending for any reason ends `claude` too, while it is there: it never outlives the process that started it.
  const reap = () => killGroup(child, 'SIGKILL');
  process.once('exit', reap);
  // A CLI killed outright runs no exit handler: its group is written down, for the event service's next start (LOW 6).
  if (options.groups !== undefined && process.platform !== 'win32')
    void trackRunGroup(options.groups, child, ['claude', basename(options.claude)]);

  let ended: ClaudeCliRefusal | null = null;
  let killer: NodeJS.Timeout | undefined;
  const end = (reason: ClaudeCliRefusal) => {
    if (ended !== null) return;
    ended = reason;
    killGroup(child, 'SIGTERM');
    killer = setTimeout(() => killGroup(child, 'SIGKILL'), KILL_GRACE_MS);
  };

  // Every chunk Claude sends restarts the idle clock, and so does every look-up's result; while a look-up runs (its call
  // made, its result not yet back) the clock waits. The bound counts from the start.
  const running = new Set<string>();
  let idle: NodeJS.Timeout | undefined;
  const awake = () => {
    clearTimeout(idle);
    idle = running.size > 0 ? undefined : setTimeout(() => end('DESCRIBE_IDLE'), idleMs);
  };
  awake();
  const bound = setTimeout(() => end('DESCRIBE_BOUND'), boundMs);
  const stop = () => end('DESCRIBE_STOPPED');
  options.signal.addEventListener('abort', stop, { once: true });

  // The answer's length so far, shown at most every 250 ms; the thinking and the words, buffered and sent in pieces.
  let chars = 0;
  let answerBytes = 0;
  let shownChars = 0;
  let shownAt = 0;
  let writingLater: NodeJS.Timeout | undefined;
  const showWriting = () => {
    // Shown now, a frame still waiting would follow at once: it goes, so frames stay 250 ms apart under any load.
    if (writingLater !== undefined) clearTimeout(writingLater);
    writingLater = undefined;
    if (ended !== null || chars === shownChars) return;
    shownChars = chars;
    shownAt = Date.now();
    options.onFrame({ frame: 'writing', chars });
  };
  let thinking = '';
  let thinkingSent = 0;
  let thinkingLater: NodeJS.Timeout | undefined;
  const showThinking = () => {
    clearTimeout(thinkingLater);
    thinkingLater = undefined;
    while (ended === null && thinking !== '') {
      const piece = [...thinking].slice(0, CLAUDE_THINKING_FRAME_CHARS).join('');
      thinking = thinking.slice(piece.length);
      options.onFrame({ frame: 'thinking', text: piece });
    }
  };
  let words = '';
  let wordsSent = 0;
  let wordsLater: NodeJS.Timeout | undefined;
  const showWords = () => {
    clearTimeout(wordsLater);
    wordsLater = undefined;
    while (ended === null && words !== '') {
      const piece = [...words].slice(0, CLAUDE_TEXT_FRAME_CHARS).join('');
      words = words.slice(piece.length);
      options.onFrame({ frame: 'text', text: piece });
    }
  };
  /** What waits to be shown goes first, so a look-up's frame comes after the thinking and the words before it. */
  const showWaiting = () => {
    if (thinking !== '') showThinking();
    if (words !== '') showWords();
  };
  const addWords = (text: string) => {
    const room = CLAUDE_TEXT_MAX_CHARS - wordsSent;
    if (room <= 0) return;
    // Model-written text is plain text everywhere (§6): no control or format character reaches a frame.
    const piece = [...plainText(text, true)].slice(0, room).join('');
    wordsSent += [...piece].length;
    words += piece;
    wordsLater ??= setTimeout(showWords, CLAUDE_WRITING_EVERY_MS);
  };
  const addAnswer = (text: string) => {
    chars += [...text].length;
    const wait = shownAt + CLAUDE_WRITING_EVERY_MS - Date.now();
    if (wait <= 0) showWriting();
    else writingLater ??= setTimeout(showWriting, wait);
  };

  // The look-ups: each framed once, by Claude's id for it, and what each found, within the turn's budget.
  const shownTools = new Map<string, string>();
  let contentBytes = 0;
  const showTool = (id: unknown, name: unknown, input: unknown) => {
    if (typeof id !== 'string' || !TOOL_ID.test(id) || typeof name !== 'string' || !TOOL_NAME.test(name)) return;
    running.add(id);
    if (shownTools.has(id)) return;
    shownTools.set(id, frameToolName(name));
    showWaiting();
    options.onFrame({ frame: 'tool', id, name: frameToolName(name), input: boundedInput(input) });
  };
  const showResult = (block: Readonly<Record<string, unknown>>) => {
    const id = block.tool_use_id;
    if (typeof id !== 'string' || !TOOL_ID.test(id)) return;
    running.delete(id);
    const ok = block.is_error !== true;
    const texts = resultTexts(block.content);
    const summary = toolSummary(shownTools.get(id) ?? '', ok, texts);
    let content: string | null = null;
    if (texts.length > 0 && contentBytes < CLAUDE_TOOL_CONTENT_MAX_BYTES) {
      content = cutBytes(
        plainText(texts.join('\n'), true),
        Math.min(CLAUDE_TOOL_CONTENT_BYTES, CLAUDE_TOOL_CONTENT_MAX_BYTES - contentBytes),
      );
      contentBytes += Buffer.byteLength(content);
    }
    showWaiting();
    options.onFrame({ frame: 'tool-result', id, ok, summary, content });
  };

  // The blocks of the message being streamed, by index: a new message starts them again.
  const blocks = new Map<number, Block>();
  const blockAt = (index: unknown): number => (typeof index === 'number' && Number.isSafeInteger(index) ? index : 0);
  type TextBlock = Extract<Block, { kind: 'text' }>;
  /**
   * The agent's words, a line at a time: each line's start is held until its first characters say whether it is still
   * words or the answer, begun on a line of its own after them — a sentence and then the draft, in one block (the owner,
   * 2026-11-02, saw the draft's JSON fill the conversation). From there the rest of the block is the answer.
   */
  const wordsText = (block: TextBlock, text: string) => {
    let rest = text;
    while (rest !== '') {
      const end = rest.indexOf('\n');
      const piece = end === -1 ? rest : rest.slice(0, end + 1);
      rest = rest.slice(piece.length);
      if (block.held === null) {
        addWords(piece);
        if (end !== -1) block.held = '';
        continue;
      }
      block.held += piece;
      const kind = classify(block.held);
      if (kind === 'answer') {
        block.state = 'answer';
        const answer = block.held + rest;
        block.held = null;
        addAnswer(answer);
        return;
      }
      // Words, or a line with nothing on it, is shown; the next line is held in its turn.
      if (kind === 'words' || end !== -1) {
        const line = block.held;
        block.held = end === -1 ? null : '';
        addWords(line);
      }
    }
  };
  /** What a text block has not shown yet: words too short to say which they are are words. */
  const unsaid = (block: TextBlock): string => {
    const left = block.state === 'undecided' ? block.lead : block.state === 'words' ? (block.held ?? '') : '';
    return left.trim() === '' ? '' : left;
  };
  const textDelta = (index: number, text: string) => {
    answerBytes += Buffer.byteLength(text);
    if (answerBytes > maxOutput) {
      end('CLAUDE_RESPONSE_TOO_LARGE');
      return;
    }
    let block = blocks.get(index);
    if (block === undefined || block.kind !== 'text') {
      block = { kind: 'text', state: 'undecided', lead: '', held: null };
      blocks.set(index, block);
    }
    if (block.state === 'undecided') {
      block.lead += text;
      const kind = classify(block.lead);
      if (kind === null) return;
      block.state = kind;
      text = block.lead;
      block.lead = '';
    }
    if (block.state === 'words') wordsText(block, text);
    else addAnswer(text);
  };
  const blockStop = (index: number) => {
    const block = blocks.get(index);
    blocks.delete(index);
    if (thinking !== '') showThinking();
    if (block === undefined) return;
    if (block.kind === 'text') {
      // An answer starts with its brace or its fence; anything else left is words.
      const left = unsaid(block);
      if (left !== '') addWords(left);
      if (words !== '') showWords();
    } else if (block.kind === 'tool') {
      let input: unknown = {};
      if (!block.overflow && block.json.trim() !== '')
        try {
          input = JSON.parse(block.json);
        } catch {
          input = {};
        }
      showTool(block.id, block.name, input);
    }
  };

  let sessionId = options.session.id;
  let result: Readonly<Record<string, unknown>> | null = null;
  /** Whether a tools turn's `init` came, and listed no more than it allows. */
  let started = false;
  const readEvent = (line: string) => {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      end('CLAUDE_RESPONSE_MALFORMED');
      return;
    }
    if (!isRecord(event)) return;
    if (typeof event.session_id === 'string' && CLAUDE_SESSION_ID.test(event.session_id)) sessionId = event.session_id;
    // A tools turn's first word is its `init` (security review M1): what it started with — its tools, skills, slash
    // commands and servers — is checked before anything it does is read, and a turn that started with more than
    // Describe it allows, or said anything before it, is stopped at once, its group killed.
    if (tools !== null && !started) {
      if (event.type === 'system' && event.subtype === 'init') {
        if (!claudeInitAllowed(event, tools)) {
          end('DESCRIBE_SETUP_UNEXPECTED');
          return;
        }
        started = true;
        return;
      }
      if (event.type !== 'system') {
        end('DESCRIBE_SETUP_UNEXPECTED');
        return;
      }
    }
    if (event.type === 'result') {
      result = event;
      // The turn is over: no look-up of it is still running.
      running.clear();
      return;
    }
    // A whole assistant message repeats what streamed; only a look-up not yet framed is taken from it.
    if (event.type === 'assistant') {
      const content = isRecord(event.message) ? event.message.content : undefined;
      if (Array.isArray(content))
        for (const block of content)
          if (isRecord(block) && block.type === 'tool_use') showTool(block.id, block.name, block.input);
      return;
    }
    // What each look-up found: the user message Claude Code writes after running them.
    if (event.type === 'user') {
      const content = isRecord(event.message) ? event.message.content : undefined;
      if (Array.isArray(content))
        for (const block of content) if (isRecord(block) && block.type === 'tool_result') showResult(block);
      return;
    }
    if (event.type !== 'stream_event' || !isRecord(event.event)) return;
    const inner = event.event;
    const index = blockAt(inner.index);
    if (inner.type === 'message_start') {
      blocks.clear();
      return;
    }
    if (inner.type === 'content_block_start' && isRecord(inner.content_block)) {
      const started = inner.content_block;
      if (started.type === 'text') blocks.set(index, { kind: 'text', state: 'undecided', lead: '', held: null });
      else if (started.type === 'thinking' || started.type === 'redacted_thinking')
        blocks.set(index, { kind: 'thinking' });
      else if (started.type === 'tool_use' && typeof started.id === 'string' && typeof started.name === 'string') {
        blocks.set(index, { kind: 'tool', id: started.id, name: started.name, json: '', overflow: false });
        // The call is under way from here: what follows until its result is the tool's time, not Claude's silence.
        if (TOOL_ID.test(started.id)) running.add(started.id);
      }
      return;
    }
    if (inner.type === 'content_block_stop') {
      blockStop(index);
      return;
    }
    if (inner.type !== 'content_block_delta' || !isRecord(inner.delta)) return;
    const delta = inner.delta;
    if (delta.type === 'text_delta' && typeof delta.text === 'string') textDelta(index, delta.text);
    else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
      const room = CLAUDE_THINKING_MAX_CHARS - thinkingSent;
      if (room <= 0) return;
      // Model-written text is plain text everywhere (§6): no control or format character reaches a frame.
      const piece = [...plainText(delta.thinking, true)].slice(0, room).join('');
      thinkingSent += [...piece].length;
      thinking += piece;
      thinkingLater ??= setTimeout(showThinking, CLAUDE_WRITING_EVERY_MS);
    } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
      const block = blocks.get(index);
      if (block?.kind !== 'tool' || block.overflow) return;
      block.json += delta.partial_json;
      // Arguments past any a look-up takes are not read: the frame shows none rather than a part of them.
      if (block.json.length > TOOL_INPUT_STREAM_BYTES) {
        block.overflow = true;
        block.json = '';
      }
    }
  };

  // Lines are read as bytes, so a line's bound holds before it is decoded.
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let total = 0;
  child.stdout.on('data', (chunk: Buffer) => {
    if (ended !== null) return;
    total += chunk.byteLength;
    if (total > CLAUDE_STREAM_MAX_BYTES) {
      end('CLAUDE_RESPONSE_TOO_LARGE');
      return;
    }
    let from = 0;
    for (let at = chunk.indexOf(10); at !== -1 && ended === null; at = chunk.indexOf(10, from)) {
      pending.push(chunk.subarray(from, at));
      const line = Buffer.concat(pending).toString('utf8').trim();
      pending = [];
      pendingBytes = 0;
      from = at + 1;
      if (line !== '') readEvent(line);
    }
    if (ended !== null) return;
    // After the chunk is read, so a look-up it started or finished already counts.
    awake();
    pending.push(chunk.subarray(from));
    pendingBytes += chunk.byteLength - from;
    if (pendingBytes > CLAUDE_STREAM_MAX_LINE_BYTES) end('CLAUDE_RESPONSE_TOO_LARGE');
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    if (stderr.length < 16_384) stderr += chunk;
  });
  child.stdin.on('error', () => undefined);
  child.stdin.end(options.system === '' ? options.prompt : `${options.system}\n\n${options.prompt}`);

  let closing: NodeJS.Timeout | undefined;
  const exit = await new Promise<{ code: number | null; error: Error | null }>((resolve) => {
    // A `claude` that could not be started is a failure at once; one that ran is read when its output has closed.
    child.once('error', (error) => resolve({ code: null, error }));
    // Once `claude` has exited, its group is never signalled (L6), so whatever it left running stays; one that holds
    // its output open does not hold the turn too: after the grace, the output is closed from this side.
    child.once('exit', () => {
      closing = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
      }, KILL_GRACE_MS);
    });
    child.once('close', (code) => resolve({ code, error: null }));
  });
  clearTimeout(closing);
  clearTimeout(idle);
  clearTimeout(bound);
  clearTimeout(killer);
  clearTimeout(writingLater);
  clearTimeout(thinkingLater);
  clearTimeout(wordsLater);
  options.signal.removeEventListener('abort', stop);
  process.removeListener('exit', reap);
  if (ended !== null) return refused(ended);
  if (pending.length > 0) {
    const line = Buffer.concat(pending).toString('utf8').trim();
    if (line !== '') readEvent(line);
    if (ended !== null) return refused(ended);
  }
  for (const block of blocks.values()) {
    const left = block.kind === 'text' ? unsaid(block) : '';
    if (left !== '') addWords(left);
  }
  showWaiting();
  clearTimeout(wordsLater);
  if (exit.error !== null) return refused('CLAUDE_FAILED');
  const said = (result as Readonly<Record<string, unknown>> | null) ?? null;
  // A session Claude does not have: said on stderr, or as an error result, whichever this version does.
  if (
    options.session.resume &&
    (exit.code !== 0 || said?.is_error === true) &&
    /no conversation found/iu.test(`${stderr}\n${said === null ? '' : JSON.stringify(said)}`)
  )
    return refused('CLAUDE_SESSION_GONE');
  if (exit.code !== 0 && said === null) {
    if (/unknown option|unrecognized option|unexpected argument|invalid option/iu.test(stderr))
      return refused('CLAUDE_FLAG_REFUSED');
    return refused('CLAUDE_FAILED');
  }
  if (said === null) return refused('CLAUDE_RESPONSE_MALFORMED');
  const answer = readClaudeResult(said);
  if (Buffer.byteLength(answer.text) > maxOutput) return refused('CLAUDE_RESPONSE_TOO_LARGE');
  return { ...answer, session: { id: sessionId, folder: options.folder } };
}
