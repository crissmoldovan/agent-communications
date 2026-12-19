import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, lstat, mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { CommsError, launcherPaths, NAME_PATTERN } from '@agentcomms/core';
import { DESCRIBE_TOOL_ALLOW_LIST, DESCRIBE_TOOL_SERVER } from '@agentcomms/events';
import type { ClaudeTools } from './claude-cli.ts';

/**
 * Describe it as an agent at work (0.37.0 round 4, design 2026-10-30-describe-agent §3.1): what a turn of the person's
 * own Claude is given to look things up with — one MCP server, the person's own `agentcomms` gateway in `--describe`
 * mode, named in a file of the turn's own — and the checks that nothing else of the person's reaches it: no skill,
 * plugin, hook, MCP server or CLAUDE.md of theirs, no file of theirs in the folder it runs in, and no instructions in a
 * folder above it. Its skills go as text with the brief (`describe-skills.ts`).
 *
 * The gateway is started the way an MCP connection starts it (core's `connectionRegistrations`): this installation's
 * stable launcher, `<data>/launch/core`, with the folders this CLI is pinned to, then `mcp --describe --accounts <names>`
 * — so a test profile's Describe it looks in the test profile's accounts, never the real installation's.
 */

/**
 * What Claude Code reads as a project's instructions or settings in a folder it runs under (security review of round 4,
 * L2): its memory files, and the settings and memory in the folder's `.claude/`. `--setting-sources project` loads a
 * project's, and Claude Code looks for them in the folder it runs in and in every folder above it.
 */
const ABOVE_FILES: readonly (readonly string[])[] = Object.freeze([
  ['CLAUDE.md'],
  ['CLAUDE.local.md'],
  ['.claude', 'CLAUDE.md'],
  ['.claude', 'settings.json'],
  ['.claude', 'settings.local.json'],
]);

/**
 * Refuses, naming the file, when the describe folder or any folder above it, up to the root, holds Claude instructions or
 * settings (L2): the describe folder itself holds nothing of the kind (`describeFolder`), but a `CLAUDE.md` above it —
 * the home's own, a checkout's that a profile's state lives in — would be read as the agent's instructions. The
 * account's own `~/.claude` is user scope, which a tools turn does not load, so it is not in the way; a `~/CLAUDE.md` is.
 * Links count as what they are named, whatever they point at.
 */
export async function describeAncestorsClean(folder: string, home: string | undefined): Promise<void> {
  if (!isAbsolute(folder)) throw new TypeError('the describe folder is absolute');
  const own = home !== undefined && isAbsolute(home) ? resolve(home, '.claude') : null;
  for (let at = resolve(folder); ; at = dirname(at)) {
    for (const words of ABOVE_FILES) {
      const path = join(at, ...words);
      if (words[0] === '.claude' && own !== null && resolve(at, '.claude') === own) continue;
      const found = await lstat(path).catch(() => null);
      if (found !== null)
        throw new CommsError(
          'CONFIG',
          `Describe it would run your Claude under ${path}, which it reads as its instructions or settings`,
          {
            details: { reason: 'DESCRIBE_FOLDER_INSTRUCTIONS', file: path },
            hint: 'Move that file, or keep Agent Comms’ state folder outside that folder, or turn every account off to describe it without looking things up.',
          },
        );
    }
    if (dirname(at) === at) return;
  }
}

/** Where in the describe folder the turns' server files are. */
export const DESCRIBE_TOOLS_FOLDER = 'tools';

/** The folders the gateway is pinned to: the ones this CLI is, so it reads this installation and no other. */
export interface DescribeFolders {
  readonly configDir: string;
  readonly stateDir: string;
  readonly dataDir: string;
  readonly secretsDir: string;
}

/** How the gateway is started for a turn: the program, and its words. */
export interface DescribeGateway {
  readonly command: string;
  readonly args: readonly string[];
}

/**
 * The gateway a turn starts (§3.1): this installation's core launcher, `<data>/launch/core` — on Windows the script
 * this Node runs — with the folders pinned and `mcp --describe --accounts <names>`. Refused, saying so, when there is
 * no launcher to start: a checkout, or an installation that has never been set up.
 */
export async function describeGateway(input: {
  readonly folders: DescribeFolders;
  readonly accounts: readonly string[];
  /** The workspace this draft is for: the gateway is held to it (workspaces design WS13). */
  readonly tenant: string;
  readonly platform?: NodeJS.Platform | undefined;
}): Promise<DescribeGateway> {
  const { folders } = input;
  const platform = input.platform ?? process.platform;
  for (const folder of Object.values(folders))
    if (!isAbsolute(folder)) throw new TypeError('the gateway’s folders are absolute');
  if (input.accounts.length === 0 || input.accounts.some((account) => !NAME_PATTERN.test(account)))
    throw new TypeError('the gateway looks in accounts named organisation/platform');
  const { launcher } = launcherPaths(folders.dataDir, 'core');
  try {
    if (!(await stat(launcher)).isFile()) throw new Error('not a file');
    await access(launcher, platform === 'win32' ? constants.R_OK : constants.X_OK);
  } catch {
    throw new CommsError(
      'CONFIG',
      'Describe it looks things up through Agent Comms on this Mac, which is not set up here',
      {
        details: { reason: 'DESCRIBE_TOOLS_MISSING' },
        hint: 'Set up or update Agent Comms, or turn every account off to describe it without looking things up.',
      },
    );
  }
  const words = [
    '--config-dir',
    folders.configDir,
    '--state-dir',
    folders.stateDir,
    '--data-dir',
    folders.dataDir,
    '--secrets-dir',
    folders.secretsDir,
    'mcp',
    '--describe',
    '--accounts',
    input.accounts.join(','),
    '--tenant',
    input.tenant,
  ];
  return platform === 'win32'
    ? { command: process.execPath, args: [launcher, ...words] }
    : { command: launcher, args: words };
}

/** The one server a turn has, as Claude reads `--mcp-config`: `agentcomms`, started as `gateway` says. */
export function describeMcpConfig(gateway: DescribeGateway): string {
  return `${JSON.stringify(
    {
      mcpServers: {
        [DESCRIBE_TOOL_SERVER]: { type: 'stdio', command: gateway.command, args: gateway.args, env: {} },
      },
    },
    null,
    2,
  )}\n`;
}

/**
 * One turn's tools (§3.1): its server's file, written owner-only in `<folder>/tools/` under a name of its own — so turns
 * of two conversations at once, each with its own accounts, never read each other's — and removed when the turn ends.
 */
export async function withDescribeTools<T>(
  folder: string,
  gateway: DescribeGateway,
  turn: (tools: ClaudeTools) => Promise<T>,
): Promise<T> {
  const tools = join(folder, DESCRIBE_TOOLS_FOLDER);
  await mkdir(tools, { recursive: true, mode: 0o700 });
  const found = await lstat(tools);
  if (!found.isDirectory() || found.isSymbolicLink())
    throw new CommsError('BAD_DATA', 'the folder Describe it keeps its tools’ settings in is not a folder of its own', {
      details: { reason: 'DESCRIBE_FOLDER_UNSAFE' },
      hint: `Remove ${tools}, and Describe it makes it again.`,
    });
  if (process.platform !== 'win32' && (found.mode & 0o777) !== 0o700) await chmod(tools, 0o700);
  const path = join(await realpath(tools), `${randomUUID()}.json`);
  await writeFile(path, describeMcpConfig(gateway), { mode: 0o600, flag: 'wx' });
  try {
    return await turn({ mcpConfigPath: path, allowed: DESCRIBE_TOOL_ALLOW_LIST });
  } finally {
    await rm(path, { force: true });
  }
}

/** What `workflow describe --forget` removed of one session (security review of round 4, L7). */
export interface DescribeForgetResultV1 {
  readonly session: string;
  /** Whether anything of it was there to remove. */
  readonly forgotten: boolean;
  /** What was removed, by name in its folder: `<id>.jsonl`, its transcript, and `<id>/`, what Claude kept beside it. */
  readonly removed: readonly string[];
}

/** The folder Claude Code keeps a project's sessions in: its path with every character but a letter or digit a `-`. */
export function claudeProjectSlug(folder: string): string {
  return folder.replace(/[^A-Za-z0-9]/gu, '-');
}

function forgetRefused(message: string): CommsError {
  return new CommsError('BAD_DATA', message, {
    details: { reason: 'DESCRIBE_FORGET_REFUSED' },
    hint: 'Nothing was removed. Describe it forgets only its own conversations, in its own folder of Claude’s history.',
  });
}

/**
 * Forgets one Describe it conversation (security review of round 4, L7): removes the session's files from Claude's
 * history for the describe folder alone — `<claude>/projects/<the folder's slug>/<id>.jsonl` and its `<id>/` folder,
 * where `<claude>` is `CLAUDE_CONFIG_DIR` or `~/.claude`. Everything is checked before anything is removed: the id is
 * a canonical UUID (`sessionId`, the CLI's own check), the project folder is a real folder exactly where its slug says,
 * and each of the two is what it should be — a file, a folder — never a link, so nothing outside that one folder is
 * reached. A conversation already gone, or a describe folder never made, has nothing to forget.
 */
export async function forgetDescribeSession(input: {
  readonly stateDir: string;
  readonly session: string;
  readonly sessionId: RegExp;
  readonly env: NodeJS.ProcessEnv;
}): Promise<DescribeForgetResultV1> {
  const { session, env } = input;
  if (!input.sessionId.test(session))
    throw new CommsError('USAGE', 'a Describe it conversation is forgotten by its session’s id, a UUID');
  const none: DescribeForgetResultV1 = { session, forgotten: false, removed: [] };
  const describe = await realpath(join(input.stateDir, 'describe')).catch(() => null);
  if (describe === null) return none;
  const configured = env.CLAUDE_CONFIG_DIR;
  const home = env.HOME;
  const claude =
    typeof configured === 'string' && isAbsolute(configured)
      ? configured
      : typeof home === 'string' && isAbsolute(home)
        ? join(home, '.claude')
        : null;
  if (claude === null)
    throw new CommsError('CONFIG', 'Describe it cannot tell where Claude keeps its history: there is no home folder');
  const projects = await realpath(join(claude, 'projects')).catch(() => null);
  if (projects === null) return none;
  const project = join(projects, claudeProjectSlug(describe));
  const folder = await lstat(project).catch(() => null);
  if (folder === null) return none;
  if (!folder.isDirectory() || folder.isSymbolicLink() || (await realpath(project)) !== project)
    throw forgetRefused('Claude’s history for the describe folder is not a folder of its own');
  const transcript = join(project, `${session}.jsonl`);
  const kept = join(project, session);
  const [file, beside] = await Promise.all([lstat(transcript).catch(() => null), lstat(kept).catch(() => null)]);
  if (file !== null && (!file.isFile() || file.isSymbolicLink()))
    throw forgetRefused('that conversation’s transcript is not a file of its own');
  if (beside !== null && (!beside.isDirectory() || beside.isSymbolicLink()))
    throw forgetRefused('what Claude kept beside that conversation is not a folder of its own');
  const removed: string[] = [];
  if (file !== null) {
    await rm(transcript);
    removed.push(`${session}.jsonl`);
  }
  if (beside !== null) {
    // A folder's own links are removed as links: `rm` never follows one.
    await rm(kept, { recursive: true });
    removed.push(`${session}/`);
  }
  return { session, forgotten: removed.length > 0, removed };
}
