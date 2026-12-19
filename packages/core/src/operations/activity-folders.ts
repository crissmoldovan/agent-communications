import { realpathSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { type ActivityLine, sharedFolder, type TemporaryFolderOptions, temporaryFolder } from '../activity.ts';
import { agentMarker } from '../cli-runtime.ts';
import type { Config } from '../config.ts';
import type { Core } from '../core.ts';
import { CommsError } from '../errors.ts';
import { MCP_SERVER_MARKER, mcpServerOf } from '../mcp-marker.ts';
import { homeDirectory, shortenHome } from '../paths.ts';
import { saveFolders } from '../save-destination.ts';
import type { SearchChannel } from '../search/capture.ts';
import { FILL_READS, fillReads } from '../search/fill.ts';
import { claudeTranscriptPath, transcriptTitle } from '../session-transcripts.ts';
import { tenantOfAccountId } from '../tenants.ts';
import { newBoundary, wrapUntrusted } from '../untrusted.ts';
import {
  type ActivityReadOptions,
  activitySettingsReport,
  activitySince,
  type ClaudeSessionOfKey,
  claudeSessionsOf,
} from './activity.ts';

/**
 * Discover projects (design 2026-11-18 §2–§3): the folders agent sessions worked in over a window of the activity
 * record, each with the evidence a suggestion shows — how many sessions, the messages read and written by account,
 * the Slack conversations read — for the app's Projects to offer as new projects.
 *
 * **Content-free.** It reads the record through `ActivityLog.folderLines`, which copies out of each line only the
 * session's key, folder, client and surface, the account's id and alias, the channel, operation, kind and outcome, item
 * ids and, for a Slack read, the conversation's name and id. It never reads a subject, a sender, a query, a recipient
 * or any text, and returns no item id: ids are only counted. A conversation's name is a workspace member's words, and
 * comes back in the untrusted-content envelope, one boundary per answer, as `activity show` gives it.
 *
 * **One transcript a row, for its title (§7.6).** A row's `title` is the one thing read outside the record: the title
 * Claude Code keeps for the folder's newest session whose transcript core can find as `activity transcript` finds it —
 * a take recorded its `CLAUDE_CODE_SESSION_ID` under the session's activity key, with a folder whose real path is the
 * row's, and the path is derived from that, never given — with every check that read makes, from the file's tail alone
 * (`transcriptTitle`). It is a session's words, so it is enveloped with the answer's boundary. A folder left out reads
 * no transcript.
 *
 * **The person's view alone (S3).** Every folder, with the accounts and conversations used in it, would hand one
 * project's clients to another project's agent: no MCP tool answers it, and it is refused inside an MCP server's
 * process and in an agent's shell, as `activity transcript` is — a speed bump against agents, not a boundary.
 *
 * **Read-only.** One pass over the days in [since, until): it neither prunes a day nor writes a day's index.
 */

export interface ActivityFoldersRequest {
  /** From when: an ISO time, or a span back from now — `30d`, `7d`, `24h`. The days the record keeps, when left out. */
  readonly since?: string | undefined;
  /** Until when, not included: an ISO time, or a span back from now. Now, when left out. */
  readonly until?: string | undefined;
}

/** One account used in a folder: what it is, and what its sessions there did with it. */
export interface ActivityFolderAccount {
  readonly id: string;
  /** Its name, as its newest line there recorded it; null when none was recorded. */
  readonly alias: string | null;
  readonly channel: string;
  /** The workspace it belongs to now (`tenantOfAccountId`); null for an account the configuration no longer has. */
  readonly tenant: string | null;
  /** Distinct messages its `ok` reads there named, counted as `search fill` counts them (`fillReads`). */
  readonly messagesRead: number;
  /** Its `ok` write lines there. */
  readonly wrote: number;
}

/** One folder agent sessions worked in: the home folder itself among them (§7.4). */
export interface ActivityFolder {
  /** The folder as a real absolute path, as the record keeps it. */
  readonly folder: string;
  /** The same, with the home written `~` — the home folder itself `~`. */
  readonly folderShown: string;
  /** Distinct agent sessions with an MCP client that worked here. */
  readonly sessions: number;
  readonly firstSeen: string;
  readonly lastSeen: string;
  /** The MCP clients' names, as each client said it: what it said, never proof of what it is. Sorted. */
  readonly clients: readonly string[];
  readonly accounts: readonly ActivityFolderAccount[];
  /** The Slack conversations read here, by name, each in the untrusted-content envelope. Never a direct message's. */
  readonly conversations: readonly string[];
  /** The direct messages and group direct messages read here: counted, never named. */
  readonly directMessages: number;
  /**
   * The title Claude Code keeps for the newest session here whose transcript core can find (§7.6), through a take whose
   * folder's real path is this one — its last `custom-title`, else its last `summary` — in the untrusted-content
   * envelope; null when none is found.
   */
  readonly title: string | null;
}

/**
 * How many each rule left out: `noFolder` counts sessions, which have no folder to tell apart; the others count
 * folders. A folder is judged by the first rule that holds, in this order: shared (`sharedFolder` — `/`, a folder above
 * the home, a system tree, a shared one such as `/tmp` — but not the home folder itself, which is a row of its own here
 * unless it is one of those too, §7.4); Agent Comms' own (`ownFolders`: its configuration, state, secrets, data, the
 * folder downloads are saved to, and the coding agents' records — `~/.claude` and `~/.codex`, and where
 * `CLAUDE_CONFIG_DIR` and `CODEX_HOME` move them), anything in one or a folder that holds one —
 * the more particular reason, since its folders may well sit in a temporary tree; the home folder holds them and is
 * left out only when it is inside one; and temporary (`temporaryFolder`). The home is compared by its text and its real
 * path. Then `noClient` counts the folders left with no session that had an MCP client — a command typed alone, the
 * event service's own session.
 */
export interface ActivityFoldersLeftOut {
  readonly noFolder: number;
  readonly shared: number;
  readonly temporary: number;
  readonly agentComms: number;
  readonly noClient: number;
}

export interface ActivityFoldersResult {
  readonly since: string;
  readonly until: string;
  /** Whether activity is being recorded now. */
  readonly recording: boolean;
  /** How many days the record keeps. */
  readonly keptDays: number;
  /** Newest `lastSeen` first. */
  readonly folders: readonly ActivityFolder[];
  readonly leftOut: ActivityFoldersLeftOut;
}

/** What a read takes besides its request; each is this machine's own when left out. A test gives its own. */
export interface ActivityFoldersOptions extends ActivityReadOptions {
  /** The system's temporary folder: `os.tmpdir()`. */
  readonly tmpdir?: string | undefined;
  /** A folder's real path, or null when it is not there. */
  readonly realpath?: ((path: string) => string | null) | undefined;
}

/** Refuses, as exit 10, inside an MCP server's process and in an agent's shell: every folder is the person's view. */
function refuseToAgents(env: NodeJS.ProcessEnv): void {
  if (mcpServerOf(env) !== undefined) {
    throw new CommsError(
      'APPROVAL_REQUIRED',
      'the folders every agent session worked in are for a person, in the app or at their terminal — an MCP server’s process cannot read them',
      {
        hint: 'Over MCP, comms_activity gives the calling window its own activity.',
        details: { reason: 'MCP_SERVER_PROCESS', marker: MCP_SERVER_MARKER },
      },
    );
  }
  const marker = agentMarker(env);
  if (marker !== null) {
    throw new CommsError(
      'APPROVAL_REQUIRED',
      'the folders every agent session worked in are for a person, in the app or at their terminal, not an agent',
      {
        hint: 'Over MCP, comms_activity gives the calling window its own activity.',
        details: { reason: 'AGENT_SHELL', marker },
      },
    );
  }
}

function realPathOrNull(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/** A Slack conversation's id, and a direct message's (`D…`). */
const SLACK_CONVERSATION = /^[CDG][A-Z0-9]{1,40}$/;
/** A group direct message's name, as Slack gives it: its members' handles, so never shown. */
const GROUP_DM_NAME = /^mpdm-/;

/** A line of an agent's read, as `fillReads` takes one: an MCP server's, or a command run in an agent's window. */
function agentLine(line: ActivityLine): boolean {
  return line.session.surface === 'mcp' || (line.session.surface === 'cli' && line.session.grouped);
}

/** A Slack read whose messages an agent had whole (`FILL_READS`), that ended ok: what names the conversations read. */
function slackRead(line: ActivityLine): boolean {
  return (
    line.channel === 'slack' &&
    Object.hasOwn(FILL_READS, line.operation) &&
    FILL_READS[line.operation] === 'slack' &&
    line.kind === 'read' &&
    line.outcome === 'ok' &&
    agentLine(line)
  );
}

/** The conversation a Slack read read, by id — the line's own, or the one its messages are in — and by name, if any. */
function conversationOf(line: ActivityLine): { id: string | undefined; name: string | undefined } {
  const id =
    line.channelId !== undefined && SLACK_CONVERSATION.test(line.channelId)
      ? line.channelId
      : (line.items ?? []).find((item) => item.conversation !== undefined && SLACK_CONVERSATION.test(item.conversation))
          ?.conversation;
  const name = (line.items ?? []).find(
    (item) =>
      item.conversation !== undefined && item.conversation !== '' && !SLACK_CONVERSATION.test(item.conversation),
  )?.conversation;
  return { id, name };
}

/** One session, as the lines in the window add up: the folder it worked in, and whether an MCP client was in it. */
interface SessionFacts {
  folder: string | null;
  /** The line its folder comes from: the first of an MCP server's, or the first at all, as `activity sessions` has it. */
  folderAt: string;
  folderMcp: boolean;
  mcp: boolean;
  lines: ActivityLine[];
}

function sessionsOf(lines: readonly ActivityLine[]): Map<string, SessionFacts> {
  const sessions = new Map<string, SessionFacts>();
  for (const line of lines) {
    const mcp = line.session.surface === 'mcp';
    const held = sessions.get(line.session.key);
    if (held === undefined) {
      sessions.set(line.session.key, {
        folder: line.session.folder,
        folderAt: line.at,
        folderMcp: mcp,
        mcp,
        lines: [line],
      });
      continue;
    }
    held.lines.push(line);
    held.mcp ||= mcp;
    // A server process's line names the window; among those, or among commands' lines, the earliest.
    if ((mcp && !held.folderMcp) || (mcp === held.folderMcp && line.at < held.folderAt)) {
      held.folder = line.session.folder;
      held.folderAt = line.at;
      held.folderMcp = mcp;
    }
  }
  return sessions;
}

/** A folder's text as it is compared: no trailing separator, and on Windows `\` and no case. */
function plainFolder(path: string, platform: NodeJS.Platform): string {
  return platform === 'win32'
    ? path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
    : (path.length > 1 ? path.replace(/\/+$/, '') : path) || '/';
}

/** Whether `inner` is `outer` or inside it, by text. */
function within(inner: string, outer: string, platform: NodeJS.Platform): boolean {
  const separator = platform === 'win32' ? '\\' : '/';
  const a = plainFolder(inner, platform);
  const b = plainFolder(outer, platform);
  return a === b || a.startsWith(b.endsWith(separator) ? b : `${b}${separator}`);
}

/** Whether a folder is the home folder: one of `homes`, its text and its real path. */
function atHomeOf(folder: string, homes: readonly string[], platform: NodeJS.Platform): boolean {
  return homes.some((home) => plainFolder(folder, platform) === plainFolder(home, platform));
}

/**
 * Whether a folder is shared for this read (§7.4): as `sharedFolder` has it against the home's text or its real path,
 * except the home folder itself, which a project may hold — unless it is shared on its own account too: judged with no
 * home at all, what still holds is `/`, a drive, a system tree or a folder such as `/tmp`. Folders above the home stay
 * shared. `sharedFolder` itself, which other reads use, is left as it is.
 */
function sharedHere(folder: string, homes: readonly string[], platform: NodeJS.Platform): boolean {
  if (!homes.some((home) => sharedFolder(folder, home, platform))) return false;
  if (!atHomeOf(folder, homes, platform)) return true;
  return sharedFolder(folder, '', platform);
}

/** A folder by its text and, where it is there, its real path. */
function formsOf(path: string, real: (path: string) => string | null): string[] {
  return [...new Set([path, real(path) ?? path])];
}

/**
 * Whether a folder is one of `owns` — Agent Comms' own and the coding agents' records (`ownFolders`) — or inside one,
 * or holds one, as `project folder` judges Agent Comms' own (`broadFolderProblem`'s `agent-comms`): by its text and,
 * where it is there, its real path. The home folder holds them as a matter of course and may still be a project, which
 * never holds them (§7.4): it is one of them only when it is inside one.
 */
function agentCommsFolder(
  folder: string,
  owns: readonly string[],
  real: (path: string) => string | null,
  platform: NodeJS.Platform,
  home: boolean,
): boolean {
  return formsOf(folder, real).some((at) =>
    owns.some((each) => within(at, each, platform) || (!home && within(each, at, platform))),
  );
}

/**
 * Where the person's settings put Agent Comms' downloads and the coding agents' records: the folder a download is saved
 * to for this configuration, as `saveFolders` resolves it for the channels — a pinned `--downloads-dir`, else
 * `defaults.downloadsDir`, else the person's Downloads folder — and `CLAUDE_CONFIG_DIR` and `CODEX_HOME`, which move
 * `~/.claude` and `~/.codex`, when they name an absolute folder. One that is shared (`sharedFolder` against any form of
 * the home: `/`, a drive, the home or a folder above it, a system tree, `/tmp`) is not taken: it would leave out every
 * folder in it. (`CODEX_HOME` also marks a shell as Codex's, so today a read where it is set is refused before this.)
 */
function movedFolders(
  core: Core,
  config: Config,
  env: NodeJS.ProcessEnv,
  homes: readonly string[],
  platform: NodeJS.Platform,
): string[] {
  const paths = platform === 'win32' ? win32 : posix;
  const downloads = saveFolders({
    configured: config.defaults.downloadsDir,
    pinnedDownloads: core.pathOverrides.downloadsDir,
    env,
    cwd: process.cwd(),
    platform,
  }).downloads;
  const agents = [env.CLAUDE_CONFIG_DIR, env.CODEX_HOME].flatMap((value) =>
    value === undefined || value === '' || !paths.isAbsolute(value) ? [] : [paths.resolve(value)],
  );
  return [downloads, ...agents].filter((folder) => !homes.some((home) => sharedFolder(folder, home, platform)));
}

/**
 * The folders this read leaves out as Agent Comms' own, each by its text and, where it is there, its real path: its
 * configuration, state, secrets, data and downloads — the event service's own folders (`deniedFolders`) and the
 * downloads folders besides — and the coding agents' own records, which hold every workspace's transcripts: `~/.claude`
 * and `~/.codex` under each form of the home, and wherever `moved` (`movedFolders`) says they and the downloads are.
 */
function ownFolders(
  paths: Core['paths'],
  homes: readonly string[],
  moved: readonly string[],
  real: (path: string) => string | null,
  platform: NodeJS.Platform,
): string[] {
  const separator = platform === 'win32' ? '\\' : '/';
  const agents = homes.flatMap((home) =>
    ['.claude', '.codex'].map((name) => `${home.replace(/[\\/]+$/, '')}${separator}${name}`),
  );
  const own = [
    paths.configDir,
    paths.stateDir,
    paths.secretsDir,
    paths.dataDir,
    paths.downloadsDir,
    ...agents,
    ...moved,
  ];
  return [...new Set(own.flatMap((path) => formsOf(path, real)))];
}

type Rule = 'shared' | 'temporary' | 'agentComms';
/** The rule for a folder of Agent Comms' own: a key of `leftOut`, never a command. */
const OWN_FOLDER_RULE: Rule = 'agentComms';

/** What a row's title is read with: the answer's own home, real paths, platform and boundary. */
interface TitleReading {
  readonly claude: ReadonlyMap<string, ClaudeSessionOfKey>;
  readonly home: string;
  readonly real: (path: string) => string | null;
  readonly platform: NodeJS.Platform;
  readonly boundary: string;
}

/**
 * A row's title (§7.6): the title Claude Code keeps for the newest of its sessions — by its newest line in the folder —
 * whose transcript core can find, as `activity transcript` finds one: a Claude Code session id a take recorded for the
 * session's key, the path derived from it and the take's folder (`claudeTranscriptPath`). Only a take whose folder, as a
 * real path, is the row's own counts: a take's folder can differ from where the session's calls were recorded, and
 * another folder's session names nothing here. One transcript is read at most: a session whose file is not there is
 * passed over unread, and the first one there answers, refused or not. Null when none answers with a title; a
 * transcript that cannot be read names nothing.
 */
async function titleOf(
  folder: string,
  sessions: ReadonlyMap<string, string>,
  reading: TitleReading,
): Promise<string | null> {
  const { claude, home, real, platform, boundary } = reading;
  const newest = [...sessions].sort(([a, at], [b, bt]) => (at === bt ? a.localeCompare(b) : at < bt ? 1 : -1));
  const row = plainFolder(real(folder) ?? folder, platform);
  try {
    for (const [key] of newest) {
      const session = claude.get(key);
      if (session === undefined) continue;
      const taken = real(session.folder);
      if (taken === null || plainFolder(taken, platform) !== row) continue;
      const where = await claudeTranscriptPath(home, session.sessionId, session.folder);
      if (where === null) continue;
      const read = await transcriptTitle(where, boundary);
      if (!read.found && read.reason === 'NO_TRANSCRIPT') continue;
      return read.found ? read.title : null;
    }
  } catch {
    // A transcript that cannot be read names nothing; the rest of the answer stands.
  }
  return null;
}

interface Bucket {
  /** Each session that worked here, by its key, with its newest line here. */
  sessions: Map<string, string>;
  firstSeen: string;
  lastSeen: string;
  clients: Set<string>;
  lines: ActivityLine[];
}

/**
 * The folders agent sessions worked in from `since` until `until` — the days the record keeps, up to now, when left out
 * — newest first, each with its evidence, and how many each rule left out (Discover projects, design 2026-11-18 §3).
 * Read-only and content-free; refused inside an MCP server's process and in an agent's shell. No tool calls it.
 */
export async function activityFolders(
  core: Core,
  request: ActivityFoldersRequest = {},
  options: ActivityFoldersOptions = {},
): Promise<ActivityFoldersResult> {
  const env = options.env ?? process.env;
  refuseToAgents(env);
  const platform = options.platform ?? process.platform;
  const real = options.realpath ?? realPathOrNull;
  const now = (options.now ?? (() => new Date()))();
  const settings = await activitySettingsReport(core);
  const since = activitySince(request.since ?? `${settings.retentionDays}d`, now) as string;
  const until = request.until === undefined ? now.toISOString() : (activitySince(request.until, now) as string);
  if (since >= until) {
    throw new CommsError('USAGE', `--since (${since}) is not before --until (${until})`, {
      hint: 'Give a window that starts before it ends: --since 30d, or --since and --until as ISO times.',
    });
  }
  const home = homeDirectory(env);
  const temporary: TemporaryFolderOptions = {
    platform,
    home,
    realpath: real,
    ...(options.tmpdir === undefined ? {} : { tmpdir: options.tmpdir }),
  };
  // The home by its text and its real path, resolved once: the record keeps real paths.
  const homes = formsOf(home, real);
  const config = await core.config.load();
  const owns = ownFolders(core.paths, homes, movedFolders(core, config, env, homes, platform), real, platform);
  // Each folder judged once, however many sessions worked in it.
  const judged = new Map<string, Rule | null>();
  const ruleOf = (folder: string): Rule | null => {
    if (judged.has(folder)) return judged.get(folder) as Rule | null;
    const rule: Rule | null = sharedHere(folder, homes, platform)
      ? 'shared'
      : agentCommsFolder(folder, owns, real, platform, atHomeOf(folder, homes, platform))
        ? OWN_FOLDER_RULE
        : temporaryFolder(folder, temporary)
          ? 'temporary'
          : null;
    judged.set(folder, rule);
    return rule;
  };

  const lines = await core.activity.folderLines({ since, until });
  let noFolder = 0;
  const left: Record<Rule, Set<string>> = { shared: new Set(), temporary: new Set(), agentComms: new Set() };
  const clientless = new Set<string>();
  const buckets = new Map<string, Bucket>();
  for (const [key, session] of sessionsOf(lines)) {
    const folder = session.folder;
    if (folder === null || folder === '') {
      noFolder += 1;
      continue;
    }
    const rule = ruleOf(folder);
    if (rule !== null) {
      left[rule].add(folder);
      continue;
    }
    if (!session.mcp) {
      clientless.add(folder);
      continue;
    }
    let bucket = buckets.get(folder);
    if (bucket === undefined) {
      bucket = { sessions: new Map(), firstSeen: until, lastSeen: since, clients: new Set(), lines: [] };
      buckets.set(folder, bucket);
    }
    for (const line of session.lines) {
      if (line.at < bucket.firstSeen) bucket.firstSeen = line.at;
      if (line.at > bucket.lastSeen) bucket.lastSeen = line.at;
      if (line.at > (bucket.sessions.get(key) ?? '')) bucket.sessions.set(key, line.at);
      if (line.session.surface === 'mcp' && line.session.client !== undefined)
        bucket.clients.add(line.session.client.name);
      bucket.lines.push(line);
    }
  }

  // A conversation's name from a history read in the window, by its workspace and id: a thread's read names only the id.
  // Only the reads `slackRead` takes, each of one conversation: a search's hits are of many, and name none here.
  const named = new Map<string, string>();
  for (const line of lines) {
    if (!slackRead(line)) continue;
    const { id, name } = conversationOf(line);
    if (id !== undefined && name !== undefined && !named.has(`${line.account.id} ${id}`)) {
      named.set(`${line.account.id} ${id}`, name);
    }
  }

  const boundary = newBoundary();
  // The Claude Code sessions takes recorded for the rows' sessions, in one pass over the takes: none for a folder left out.
  const claude = await claudeSessionsOf(
    core,
    new Set([...buckets.values()].flatMap((each) => [...each.sessions.keys()])),
  );
  const folders: ActivityFolder[] = [];
  for (const [folder, bucket] of buckets) {
    // Oldest first, so each account keeps the name and channel of its newest line.
    const ordered = [...bucket.lines].sort((a, b) => (a.at === b.at ? 0 : a.at < b.at ? -1 : 1));
    const accounts = new Map<string, { alias: string; channel: string; wrote: number }>();
    for (const line of ordered) {
      const id = line.account.id;
      if (id === '') continue;
      const held = accounts.get(id) ?? { alias: '', channel: line.channel, wrote: 0 };
      if (line.account.alias !== '') held.alias = line.account.alias;
      if (line.channel !== '') held.channel = line.channel;
      if (line.kind === 'write' && line.outcome === 'ok') held.wrote += 1;
      accounts.set(id, held);
    }
    // Messages read, exactly as a fill counts them: each message once, by its account and its id.
    const kept = new Map<string, { alias: string; channel: SearchChannel }>();
    for (const [id, account] of accounts) {
      if (account.channel === 'gmail' || account.channel === 'slack') {
        kept.set(id, { alias: account.alias, channel: account.channel });
      }
    }
    const read = new Map<string, number>();
    for (const each of fillReads(ordered, kept, () => false, Number.POSITIVE_INFINITY).reads) {
      read.set(each.accountId, (read.get(each.accountId) ?? 0) + each.ids.length);
    }
    const names = new Set<string>();
    const direct = new Set<string>();
    for (const line of ordered) {
      if (!slackRead(line)) continue;
      const { id, name: given } = conversationOf(line);
      const name = given ?? (id === undefined ? undefined : named.get(`${line.account.id} ${id}`));
      if (id?.startsWith('D') === true || (name !== undefined && GROUP_DM_NAME.test(name))) {
        direct.add(`${line.account.id} ${id ?? name}`);
        continue;
      }
      if (name !== undefined) names.add(name);
    }
    folders.push({
      folder,
      folderShown: homes.reduce(
        (shown, each) => (shown === folder ? shortenHome(folder, each, platform) : shown),
        folder,
      ),
      sessions: bucket.sessions.size,
      firstSeen: bucket.firstSeen,
      lastSeen: bucket.lastSeen,
      clients: [...bucket.clients].sort(),
      accounts: [...accounts]
        .map(([id, account]) => ({
          id,
          alias: account.alias === '' ? null : account.alias,
          channel: account.channel,
          tenant: tenantOfAccountId(config, id),
          messagesRead: read.get(id) ?? 0,
          wrote: account.wrote,
        }))
        .sort(
          (a, b) =>
            a.channel.localeCompare(b.channel) ||
            (a.alias ?? '').localeCompare(b.alias ?? '') ||
            a.id.localeCompare(b.id),
        ),
      conversations: [...names].sort().map((name) => wrapUntrusted(name, { field: 'conversation' }, boundary)),
      directMessages: direct.size,
      title: await titleOf(folder, bucket.sessions, { claude, home, real, platform, boundary }),
    });
  }
  folders.sort((a, b) =>
    a.lastSeen === b.lastSeen ? a.folder.localeCompare(b.folder) : a.lastSeen < b.lastSeen ? 1 : -1,
  );
  const noClient = [...clientless].filter((folder) => !buckets.has(folder)).length;
  return {
    since,
    until,
    recording: settings.record === 'on',
    keptDays: settings.retentionDays,
    folders,
    leftOut: {
      noFolder,
      shared: left.shared.size,
      temporary: left.temporary.size,
      agentComms: left.agentComms.size,
      noClient,
    },
  };
}
