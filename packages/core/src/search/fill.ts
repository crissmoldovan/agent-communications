import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ActivityLine } from '../activity.ts';
import { serverFacts } from '../channel-servers.ts';
import type { Core } from '../core.ts';
import { EXIT_CODES } from '../errors.ts';
import { FILE_MODE } from '../fs.ts';
import { launcherName, launcherPaths, readPointer } from '../launcher.ts';
import { CAPTURE_FAILURE_FILE, type SearchChannel, searchSourceId } from './capture.ts';
import { type SearchPaths, searchPaths } from './folder.ts';
import { loadSearchSqlite } from './sqlite.ts';

/**
 * Fill from the past 30 days (0.37.0, design 2026-11-11-sub-navigation T2): once, after the person says yes, Search
 * keeps the messages agents already read in the last 30 days.
 *
 * - **What is named.** Only the activity record says which: a line of an agent's read — an MCP server's, or a command
 *   run in an agent's window — that read whole messages (`FILL_READS`) from an account Search keeps, and ended ok. A
 *   search's hits, a timeline and a follow-up list showed an agent a snippet at most, and are left out. Nothing else is
 *   read: never a whole inbox, never a whole Slack, and never more than `FILL_MAX_MESSAGES`, the newest first.
 * - **How it is read.** Through the account's own read, unchanged: the channel's CLI, run by its stable launcher
 *   (`<data>/launch/gmail`, `<data>/launch/slack`) with this core's folders pinned, as the app runs it and as
 *   `event-service-ask.ts` asks the event service. Gmail `read <id> --inbox <alias>` for each message; Slack `read
 *   <channel> --oldest --latest --limit` for the page a history read covered, and `thread <channel> <ts> --limit` for a
 *   thread read. So the read is recorded in Activity as any read is, the sender's words pass the channel's sanitiser
 *   and envelope, and the capture after it is `captureForSearch`'s, in the channel's process, for the accounts Search
 *   keeps — exactly as when an agent read it. This process never sees what a message says: the read's output is not
 *   even opened, only how it ended.
 * - **Never spent by a failure** (the security review of 2026-11-11, M2). Only a message no longer there is done
 *   without a read. Anything else that ends a read stops that account's reads for this run, and its messages wait: a
 *   sign-in, a rate limit, a channel out of reach or not installed, a refusal, words the CLI would not take, a setup it
 *   could not run with — and a read whose capture could not keep it, which the channel's own process says in
 *   `capture-failure.json` under its process id. A read that crashed or met bad data may be the message itself: it is
 *   tried again on later runs, and only that message is given up after `FILL_GIVE_UP_AFTER` tries.
 * - **One at a time, and never past Delete everything** (M1, L3). A run holds `<state>/search-fill.lock`, so a second
 *   run — the app and a terminal at once — is refused, and Delete everything waits for it after asking it to stop. The
 *   run ends the read in hand — asked to stop, then killed — as soon as Delete everything's word appears or the folder it
 *   began with is gone, and writes nothing after that: its state goes into that folder only, never making it again.
 * - **Where it stands** is `fill.json` beside what Search keeps: the messages done, by account id and message id — ids
 *   only, as Activity keeps them — the tries of a message that crashed, and when the fill began and finished. Delete
 *   everything takes it with the folder. Only a fill of the whole 30 days marks it finished (L7).
 */

/** The reads whose lines name messages an agent had whole, by operation, and the channel each is. */
export const FILL_READS: Readonly<Record<string, SearchChannel>> = Object.freeze({
  'gmail.message.read': 'gmail',
  'gmail.thread.read': 'gmail',
  'slack.read': 'slack',
  'slack.thread': 'slack',
});

/** The most days back a fill reads, and the most messages it reads in all. */
export const FILL_MAX_DAYS = 30;
export const FILL_MAX_MESSAGES = 2000;
/** How long one read may take before it is asked to stop, and how long after that it is killed. */
export const FILL_READ_TIMEOUT_MS = 45_000;
export const FILL_KILL_GRACE_MS = 2_000;
/** How many runs a read that crashed is tried in, before its message is given up. */
export const FILL_GIVE_UP_AFTER = 3;

const SLACK_CONVERSATION = /^[CDG][A-Z0-9]{1,40}$/;
const SLACK_TS = /^\d{1,12}\.\d{1,8}$/;
const ACCOUNT_ID = /^(?:ibx|acc)_[A-Za-z0-9]{1,64}$/;
/** A message id as a word of a command: never one a parser could take for an option. */
const GMAIL_WORD = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;

/** One read of a channel's own CLI: the words after its program, and the messages it reads again. */
export interface FillRead {
  readonly channel: SearchChannel;
  readonly accountId: string;
  readonly alias: string;
  readonly words: readonly string[];
  /** The messages this read is for, by the id the Messages join uses, not yet done and not yet kept whole. */
  readonly ids: readonly string[];
}

/**
 * How a read ended. `read`: read, and its capture ran. `gone`: the message is no longer there. Every other stops the
 * account's reads for this run, and its messages wait: `error` — a crash or bad data, which may be the message — counts a
 * try; the rest never do.
 */
export type FillOutcome =
  | 'read'
  | 'gone'
  | 'sign-in'
  | 'busy'
  | 'unavailable'
  | 'not-installed'
  | 'not-kept'
  | 'error'
  | 'refused';

/** Why an account's messages wait, as a result says it: a crash and a refusal are both a read that failed. */
export type FillWait = 'sign-in' | 'busy' | 'unavailable' | 'not-installed' | 'not-kept' | 'failed';

export function waitOf(outcome: Exclude<FillOutcome, 'read' | 'gone'>): FillWait {
  return outcome === 'error' || outcome === 'refused' ? 'failed' : outcome;
}

/**
 * Runs one read; never throws. `signal` ends the read in hand — Delete everything began — as a timeout does. Injected
 * by tests: no test runs a channel.
 */
export type FillReader = (read: FillRead, signal: AbortSignal) => Promise<FillOutcome>;

/** A line of an agent's read: an MCP server's, or a command that joined an agent's window. */
function agentRead(line: ActivityLine): boolean {
  return line.session.surface === 'mcp' || (line.session.surface === 'cli' && line.session.grouped === true);
}

/** Slack timestamps compared as numbers, without the rounding a float would bring to sixteen digits. */
function compareTs(a: string, b: string): number {
  const [aSeconds = '0', aPart = ''] = a.split('.');
  const [bSeconds = '0', bPart = ''] = b.split('.');
  const seconds = Number(aSeconds) - Number(bSeconds);
  if (seconds !== 0) return seconds;
  const left = aPart.padEnd(8, '0');
  const right = bPart.padEnd(8, '0');
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The Slack conversation a line read, by its id: the line's own, or the one its messages are in. */
function conversationOf(line: ActivityLine): string | undefined {
  if (line.channelId !== undefined && SLACK_CONVERSATION.test(line.channelId)) return line.channelId;
  return (line.items ?? []).find(
    (item) => item.conversation !== undefined && SLACK_CONVERSATION.test(item.conversation),
  )?.conversation;
}

/** The reads that read again what one line names, each with every message it is for. */
function readsOf(line: ActivityLine, account: { id: string; alias: string; channel: SearchChannel }): FillRead[] {
  const items = line.items ?? [];
  if (account.channel === 'gmail') {
    return items.flatMap((item) => {
      const id = searchSourceId('gmail', item.id);
      if (id === undefined || !GMAIL_WORD.test(id)) return [];
      return [
        {
          channel: 'gmail',
          accountId: account.id,
          alias: account.alias,
          words: ['read', id, '--inbox', account.alias],
          ids: [id],
        },
      ];
    });
  }
  const conversation = conversationOf(line);
  if (conversation === undefined) return [];
  const stamps = [...new Set(items.map((item) => item.id).filter((id) => SLACK_TS.test(id)))];
  if (stamps.length === 0) return [];
  const ids = stamps.map((ts) => `${conversation}/${ts}`).filter((id) => searchSourceId('slack', id) !== undefined);
  const limit = String(stamps.length);
  if (line.operation === 'slack.thread') {
    // A thread's line lists its parent first, then the replies read: the same thread, the same number of messages.
    const [first] = stamps as [string];
    return [
      {
        channel: 'slack',
        accountId: account.id,
        alias: account.alias,
        words: ['thread', conversation, first, '--workspace', account.alias, '--limit', limit],
        ids,
      },
    ];
  }
  // A history read is one page, newest first: the same page again is from its oldest to its newest, both included.
  const sorted = [...stamps].sort(compareTs);
  return [
    {
      channel: 'slack',
      accountId: account.id,
      alias: account.alias,
      words: [
        'read',
        conversation,
        '--workspace',
        account.alias,
        '--oldest',
        sorted[0] as string,
        '--latest',
        sorted.at(-1) as string,
        '--limit',
        limit,
      ],
      ids,
    },
  ];
}

/** A message as `fill.json` names it: its account's id and its own. */
export function fillKey(accountId: string, id: string): string {
  return `${accountId} ${id}`;
}

/**
 * What a fill reads, newest first: each agent's read of whole messages in `lines`, from an account in `kept`, as the
 * reads that read those messages again — each message once, none `skip` says is done or kept whole, and at most `max`
 * messages in all. `capped` says more were named than that.
 */
export function fillReads(
  lines: readonly ActivityLine[],
  kept: ReadonlyMap<string, { readonly alias: string; readonly channel: SearchChannel }>,
  skip: (key: string) => boolean,
  max: number = FILL_MAX_MESSAGES,
): { reads: FillRead[]; capped: boolean } {
  const seen = new Set<string>();
  const reads: FillRead[] = [];
  let named = 0;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index] as ActivityLine;
    const channel = Object.hasOwn(FILL_READS, line.operation) ? FILL_READS[line.operation] : undefined;
    if (channel === undefined || line.channel !== channel || line.kind !== 'read' || line.outcome !== 'ok') continue;
    if (!agentRead(line)) continue;
    const account = kept.get(line.account.id);
    // An account's name is a word of the command too: one that starts like an option is not run.
    if (account === undefined || account.channel !== channel || account.alias.startsWith('-')) continue;
    for (const read of readsOf(line, { id: line.account.id, ...account })) {
      const fresh = read.ids.filter((id) => {
        const key = fillKey(read.accountId, id);
        const first = !seen.has(key);
        seen.add(key);
        return first && !skip(key);
      });
      if (fresh.length === 0) continue;
      if (named + fresh.length > max) return { reads, capped: true };
      named += fresh.length;
      reads.push({ ...read, ids: fresh });
    }
  }
  return { reads, capped: false };
}

// ── Where it stands ────────────────────────────────────────────────────────────────────────────────────────────

/** `fill.json`: the messages done, the tries of those that crashed, and when the fill began and finished. Ids only. */
export interface FillState {
  readonly startedAt: string | null;
  readonly filledAt: string | null;
  readonly done: readonly string[];
  readonly tries: Readonly<Record<string, number>>;
  /** The file was there and could not be read: read as nothing done, and said so. */
  readonly unreadable?: true | undefined;
}

const EMPTY: FillState = Object.freeze({ startedAt: null, filledAt: null, done: [], tries: {} });
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const KEY = /^(?:ibx|acc)_[A-Za-z0-9]{1,64} [A-Za-z0-9_/.-]{1,260}$/;

export function fillStateFile(paths: SearchPaths): string {
  return join(paths.dir, 'fill.json');
}

function timeOf(value: unknown): string | null {
  return typeof value === 'string' && ISO_TIME.test(value) ? value : null;
}

/** Where the fill stands; nothing begun when there is no file, and nothing begun — said so — when it cannot be read. */
export async function readFillState(paths: SearchPaths): Promise<FillState> {
  let text: string;
  try {
    text = await readFile(fillStateFile(paths), 'utf8');
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? EMPTY : { ...EMPTY, unreadable: true };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ...EMPTY, unreadable: true };
  }
  if (typeof raw !== 'object' || raw === null || (raw as { v?: unknown }).v !== 1)
    return { ...EMPTY, unreadable: true };
  const { startedAt, filledAt, done, tries } = raw as {
    startedAt?: unknown;
    filledAt?: unknown;
    done?: unknown;
    tries?: unknown;
  };
  const counted: Record<string, number> = {};
  if (typeof tries === 'object' && tries !== null && !Array.isArray(tries)) {
    for (const [key, value] of Object.entries(tries)) {
      if (KEY.test(key) && Number.isSafeInteger(value) && (value as number) > 0) counted[key] = value as number;
    }
  }
  return {
    startedAt: timeOf(startedAt),
    filledAt: timeOf(filledAt),
    done: Array.isArray(done) ? done.filter((key): key is string => typeof key === 'string' && KEY.test(key)) : [],
    tries: counted,
  };
}

/** The folder a run began with, by its device and inode: one made again since is another folder. */
export interface FolderIdentity {
  readonly dev: number;
  readonly ino: number;
}

export async function folderIdentity(paths: SearchPaths): Promise<FolderIdentity | null> {
  try {
    const info = await stat(paths.dir);
    return info.isDirectory() ? { dev: info.dev, ino: info.ino } : null;
  } catch {
    return null;
  }
}

/** Whether the run must stop: Delete everything's word is there, or the folder it began with is not. */
export async function fillHalted(paths: SearchPaths, began: FolderIdentity): Promise<boolean> {
  const now = await folderIdentity(paths);
  if (now === null || now.dev !== began.dev || now.ino !== began.ino) return true;
  try {
    await access(paths.stop);
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes where the fill stands into the folder the run began with, and nowhere else: never making the folder — or any
 * folder — again. False, with nothing written, once the run must stop.
 */
export async function writeFillState(paths: SearchPaths, began: FolderIdentity, state: FillState): Promise<boolean> {
  if (await fillHalted(paths, began)) return false;
  const body = `${JSON.stringify({
    v: 1,
    startedAt: state.startedAt,
    filledAt: state.filledAt,
    done: [...new Set(state.done)],
    tries: state.tries,
  })}\n`;
  const staged = join(paths.dir, `.fill.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    // `wx` in the folder itself: a folder that is gone is an error here, never made again.
    await writeFile(staged, body, { flag: 'wx', mode: FILE_MODE });
    await rename(staged, fillStateFile(paths));
    return true;
  } catch {
    await rm(staged, { force: true }).catch(() => undefined);
    return false;
  }
}

/** The lock a fill's run holds, beside the Search folder so Delete everything never takes it with the folder. */
export function fillRunLock(stateDir: string): string {
  return join(stateDir, 'search-fill.lock');
}

/**
 * The messages Search already keeps whole, by `fillKey`: a read of them again would add nothing. Read-only, and none
 * when the index cannot be read — then each is read again, which keeps it as it was.
 */
export async function keptWhole(paths: SearchPaths): Promise<Set<string>> {
  const found = new Set<string>();
  try {
    await access(paths.database);
    const sqlite = await loadSearchSqlite();
    const db = new sqlite.DatabaseSync(paths.database, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 2000');
      const rows = db
        .prepare("SELECT account_id, source_id FROM messages WHERE partial = 0 AND direction = 'in'")
        .all() as { account_id: unknown; source_id: unknown }[];
      for (const row of rows) {
        if (
          typeof row.account_id === 'string' &&
          ACCOUNT_ID.test(row.account_id) &&
          typeof row.source_id === 'string'
        ) {
          found.add(fillKey(row.account_id, row.source_id));
        }
      }
    } finally {
      db.close();
    }
  } catch {
    // No index yet, or none this Node can read.
  }
  return found;
}

// ── The read ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * How a channel's CLI ended, as its documented exit status says. Only `NOT_FOUND` is the message's own end. A crash
 * (`UNEXPECTED`) or bad data (`BAD_DATA`) may be the message, and is tried again. A refusal (`APPROVAL`), words it would
 * not take (`USAGE`), a setup it could not run with (`CONFIG`) and any status it does not document are the command or
 * this machine — never the message.
 */
export function outcomeOfExit(code: number | null): FillOutcome {
  switch (code) {
    case EXIT_CODES.OK:
      return 'read';
    case EXIT_CODES.NOT_FOUND:
      return 'gone';
    case EXIT_CODES.AUTH:
      return 'sign-in';
    case EXIT_CODES.TRANSIENT:
      return 'busy';
    case EXIT_CODES.UNAVAILABLE:
    case null:
      return 'unavailable';
    case EXIT_CODES.UNEXPECTED:
    case EXIT_CODES.BAD_DATA:
      return 'error';
    default:
      return 'refused';
  }
}

/** Whether the capture in process `pid` said, since `since`, that it could not keep what it had: its own failure. */
async function captureFailedIn(stateDir: string, pid: number | undefined, since: number): Promise<boolean> {
  if (pid === undefined) return false;
  try {
    const said = JSON.parse(await readFile(join(searchPaths(stateDir).dir, CAPTURE_FAILURE_FILE), 'utf8')) as {
      at?: unknown;
      pid?: unknown;
    };
    const at = typeof said.at === 'string' ? Date.parse(said.at) : Number.NaN;
    return said.pid === pid && Number.isFinite(at) && at >= since - 1_000;
  } catch {
    return false;
  }
}

/**
 * Each read run by the channel's own CLI, through this installation's stable launcher, with no shell: its words, then
 * `--json` and the four folders this core uses, pinned, so it reads the configuration, state and secrets this one does.
 * Nothing it prints is read; its exit status says how it ended. A launcher that is not there is a channel not installed.
 */
export function launcherReader(
  core: Pick<Core, 'paths'>,
  env: NodeJS.ProcessEnv,
  options: {
    readonly timeoutMs?: number | undefined;
    readonly killGraceMs?: number | undefined;
    readonly platform?: NodeJS.Platform | undefined;
  } = {},
): FillReader {
  const platform = options.platform ?? process.platform;
  const pins = [
    '--config-dir',
    core.paths.configDir,
    '--state-dir',
    core.paths.stateDir,
    '--data-dir',
    core.paths.dataDir,
    '--secrets-dir',
    core.paths.secretsDir,
  ];
  return async (read, signal) => {
    if (signal.aborted) return 'unavailable';
    let launcher: string;
    try {
      const name = launcherName(serverFacts(read.channel).packageName);
      if ((await readPointer(core.paths.dataDir, name)) === undefined) return 'not-installed';
      launcher = launcherPaths(core.paths.dataDir, name).launcher;
    } catch {
      return 'not-installed';
    }
    const words = [...read.words, '--json', ...pins];
    // On Windows a launcher is a script that Node starts, as a managed entry starts it.
    const [command, args] = platform === 'win32' ? [process.execPath, [launcher, ...words]] : [launcher, words];
    const started = Date.now();
    return new Promise<FillOutcome>((resolve) => {
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(command, args, {
          env: { ...env, NO_COLOR: '1', AGENT_COMMS_UPDATE_CHECK: 'off' },
          stdio: ['ignore', 'ignore', 'ignore'],
          windowsHide: true,
        });
      } catch {
        resolve('unavailable');
        return;
      }
      let ended: FillOutcome | null = null;
      let kill: NodeJS.Timeout | undefined;
      // Past its time, or stopped from outside: asked to stop, then killed — and answered only once it is gone, so
      // nothing it still had in hand is kept after the run lets go of its lock.
      const end = () => {
        if (ended !== null) return;
        ended = 'unavailable';
        child.kill('SIGTERM');
        kill = setTimeout(() => child.kill('SIGKILL'), options.killGraceMs ?? FILL_KILL_GRACE_MS);
      };
      const timer = setTimeout(end, options.timeoutMs ?? FILL_READ_TIMEOUT_MS);
      signal.addEventListener('abort', end, { once: true });
      const finish = (outcome: FillOutcome) => {
        clearTimeout(timer);
        if (kill !== undefined) clearTimeout(kill);
        signal.removeEventListener('abort', end);
        resolve(outcome);
      };
      child.on('error', () => finish(ended ?? 'unavailable'));
      child.on('exit', (code) => {
        if (ended !== null) {
          finish(ended);
          return;
        }
        const outcome = outcomeOfExit(code);
        if (outcome !== 'read') {
          finish(outcome);
          return;
        }
        // Read — and kept, unless that very process said its capture could not keep it.
        void captureFailedIn(core.paths.stateDir, child.pid, started).then(
          (failed) => finish(failed ? 'not-kept' : 'read'),
          () => finish('read'),
        );
      });
    });
  };
}
