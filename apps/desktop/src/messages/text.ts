/**
 * A message's text, read on the person's screen and kept nowhere (owner feedback 2026-11-11: "These messages should have
 * the text."). Agent Comms keeps no message's words: a card says who a message is from only when a workflow kept it or an
 * agent's read named it. A message an agent only took has neither, so Messages reads that one message from its channel,
 * for the person to see, while its card is on screen.
 *
 * - **Through the channel's own CLI, read-only:** Gmail's `read <id> --inbox <account>`, and Slack's `thread <channel>
 *   <ts> --workspace <account> --limit 1`, which gives a message at the top of a conversation as its `parent`; a reply's
 *   ts names its whole thread, so a second read, one page wide, finds the reply as `parent`. What the sender wrote comes
 *   back through the CLI's sanitiser, its words inside the untrusted-content envelope; the names it gives are neutralised
 *   and bare. The screen shows each only as outside text.
 * - **Kept nowhere:** in memory, for the window's life, by `<channel>:<account id>:<id>`, one book per bridge (the app
 *   has one for its session, each test its own). Nothing is written to disk or local storage, logged, recorded in an
 *   activity or event line by the app, or handed to an agent, a workflow or a judge.
 * - **Gentle:** a message is read once per window, at most `MOST_AT_ONCE` at a time; a read that fails says why and is
 *   not tried again.
 * - **Never an agent's read:** the CLI records this read in the activity log as every command's, and the join leaves out
 *   what the app's own commands recorded (`join.ts`, `withoutTheApp`), so its status stays what agents did.
 */
import type { GmailReadResult, SlackReadRow, SlackThreadResult } from '../cli-types.ts';
import { isAccountName, isPlainValue } from '../grammar.ts';
import type { Bridge, Call, CliResult } from '../ipc.ts';
import type { AccountsInfo } from './accounts.ts';
import type { JoinedMessage } from './join.ts';
import { slackParts } from './read.ts';

/** What a message says, as its channel gave it. Every field is the sender's, shown only as outside text. */
export interface MessageText {
  channel: 'gmail' | 'slack';
  /** Who sent it: a display name, neutralised and bare; null when the channel gave none. */
  name: string | null;
  /** Gmail's sender's address. */
  address: string | null;
  /** Gmail's subject, neutralised and bare; null for none. */
  subject: string | null;
  /** Its words inside the CLI's untrusted-content envelope: Gmail's without its `Subject:` line. */
  text: string;
  /** Cut short by the channel CLI's bound. */
  cut: boolean;
}

/** Why a read could not give the text, in a closed word the screen says in plain words. */
export type TextWhy = 'gone' | 'sign-in' | 'busy' | 'unreachable' | 'not-set-up' | 'not-found' | 'other';

/** Where a message's text stands on the screen. */
export type TextRead =
  /** Nothing to read: a sender was kept, the channel reads none, or the app cannot tell when it is on screen. */
  | { state: 'off' }
  /** Its account is not one this Mac can read. */
  | { state: 'unreadable' }
  /** It will be read once it is on screen, or once the accounts are read. */
  | { state: 'waiting' }
  | { state: 'reading' }
  | { state: 'read'; text: MessageText }
  | { state: 'failed'; why: TextWhy };

/** The most messages read at once. */
export const MOST_AT_ONCE = 3;

/** How wide the second read of a Slack reply is: one page of Slack's, as Rust bounds it (`SLACK_THREAD_LIMIT_MAX`). */
export const SLACK_WIDE = 200;

/** A Gmail message's id, as Rust checks it (`allowlist.rs`, `GMAIL_MESSAGE_ID`). */
const GMAIL_ID = /^[0-9A-Za-z_-]{1,128}$/u;

/** One message to read: by its key, from its channel, in its account by name, by its id. */
export interface TextTarget {
  key: string;
  channel: 'gmail' | 'slack';
  account: string;
  id: string;
}

/**
 * What the screen can do for `message`: nothing, when a sender was kept or its channel is not Gmail or Slack; say its
 * account cannot be read; or read it, by its key.
 */
export function textTarget(
  message: JoinedMessage,
  accounts: AccountsInfo,
): { kind: 'off' } | { kind: 'unreadable' } | ({ kind: 'read' } & TextTarget) {
  if (message.sender !== null || message.sourceId === null) return { kind: 'off' };
  const { channel, sourceId: id } = message;
  if (channel === 'gmail') {
    if (!isPlainValue(id) || !GMAIL_ID.test(id)) return { kind: 'off' };
  } else if (channel === 'slack') {
    if (slackParts(id) === null) return { kind: 'off' };
  } else return { kind: 'off' };
  const account = message.accountId === null ? undefined : accounts.aliases.get(message.accountId);
  if (message.accountId === null || account === undefined || !isAccountName(account)) return { kind: 'unreadable' };
  return { kind: 'read', key: `${channel}:${message.accountId}:${id}`, channel, account, id };
}

// ── What the channels answer ───────────────────────────────────────────────────────────────────────────────────

type Fields = Record<string, unknown>;
const record = (value: unknown): Fields | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null;
const filled = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value : null);
const fieldText = (value: unknown): string | null => filled(record(value)?.text);

/** An envelope that opens with Gmail's `Subject:` line: the line, and the blank line after it, are left out. */
const SUBJECT_LINE = /^(<untrusted-content [^>\n]*>\n)Subject: [^\n]*\n\n/u;

/** Gmail's `read --json`, read: who sent it, its subject and its words; null when it is not that answer. */
export function readGmailText(data: unknown): MessageText | null {
  const result = record(data) as Partial<GmailReadResult> | null;
  const body = record(result?.body);
  const enveloped = filled(body?.enveloped);
  if (result === null || enveloped === null) return null;
  const from = record(result.from);
  return {
    channel: 'gmail',
    name: filled(from?.name),
    address: filled(from?.address),
    subject: filled(result.subject),
    text: enveloped.replace(SUBJECT_LINE, '$1'),
    cut: body?.truncated === true,
  };
}

/** One Slack row as its text: who wrote it — a person's name, or the app's — and its words. */
function slackRowText(row: SlackReadRow): MessageText | null {
  const message = record(row.message);
  const enveloped = filled(message?.enveloped);
  if (message === null || enveloped === null) return null;
  const author = record(row.author);
  const attribution = record(message.attribution);
  return {
    channel: 'slack',
    name:
      fieldText(author?.displayName) ??
      fieldText(author?.realName) ??
      fieldText(attribution?.chosenName) ??
      fieldText(attribution?.appName),
    address: null,
    subject: null,
    text: enveloped,
    cut: message.truncated === true,
  };
}

/** Slack's `thread --json`, read for the message at `ts`: its `parent`, when that is the row of `ts`; else null. */
export function readSlackText(data: unknown, ts: string): MessageText | null {
  const parent = record(record(data as Partial<SlackThreadResult>)?.parent) as SlackReadRow | null;
  if (parent === null || record(parent.message)?.ts !== ts) return null;
  return slackRowText(parent);
}

/** Why a read failed, from the CLI's exit: core's codes (`errors.ts`, `EXIT_CODES`). */
export function whyOf(result: Extract<CliResult, { status: 'failed' }>): TextWhy {
  switch (result.exit) {
    case 66:
      return 'gone';
    case 77:
      return 'sign-in';
    case 75:
      return 'busy';
    case 69:
      return 'unreachable';
    case 78:
      return 'not-set-up';
    default:
      return 'other';
  }
}

// ── The book ───────────────────────────────────────────────────────────────────────────────────────────────────

/** What a read came to: the text, or why not. */
type Outcome = Extract<TextRead, { state: 'read' | 'failed' }>;

const failedWith = (why: TextWhy): Outcome => ({ state: 'failed', why });

/** One answer, as an outcome: the text `read` finds in it, or why there is none. */
function outcomeOf(result: CliResult, read: (data: unknown) => MessageText | null): Outcome | null {
  if (result.status === 'failed') return failedWith(whyOf(result));
  if (result.status !== 'ok') return failedWith('other');
  const text = read(result.data);
  return text === null ? null : { state: 'read', text };
}

/**
 * Reads `target`'s message from its channel, now: never what a book kept (hand-over design 2026-11-22 §6, §7), so Discover's
 * examples kept as cases, and Gone, read it fresh. Its text inside the CLI's envelope, or why not.
 */
export async function readMessageText(
  bridge: Bridge,
  target: TextTarget,
): Promise<Extract<TextRead, { state: 'read' | 'failed' }>> {
  try {
    if (target.channel === 'gmail') {
      const call: Call = { kind: 'gmailRead', inbox: target.account, message: target.id };
      return outcomeOf(await bridge.cli(call), readGmailText) ?? failedWith('other');
    }
    const ts = slackParts(target.id)?.ts ?? '';
    const slack = (limit: number): Call => ({
      kind: 'slackThread',
      workspace: target.account,
      message: target.id,
      limit,
    });
    const read = (data: unknown) => readSlackText(data, ts);
    const one = outcomeOf(await bridge.cli(slack(1)), read);
    if (one !== null) return one;
    // A reply: its ts named its thread, given from its first message. One page wide finds it.
    return outcomeOf(await bridge.cli(slack(SLACK_WIDE)), read) ?? failedWith('not-found');
  } catch {
    return failedWith('other');
  }
}

/**
 * The messages read for one window, by key: each read once, at most `MOST_AT_ONCE` at a time, in the order they came on
 * screen. In memory only; a component subscribes to hear when one is read.
 */
export class TextBook {
  readonly #bridge: Bridge;
  readonly #reads = new Map<string, TextRead>();
  readonly #queue: TextTarget[] = [];
  readonly #listeners = new Set<() => void>();
  #running = 0;

  constructor(bridge: Bridge) {
    this.#bridge = bridge;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Where the message of `key` stands: undefined until it is wanted. */
  readonly read = (key: string): TextRead | undefined => this.#reads.get(key);

  /** Reads `target` once: nothing when it was wanted before, whatever came of it. */
  want(target: TextTarget): void {
    if (this.#reads.has(target.key)) return;
    this.#reads.set(target.key, { state: 'reading' });
    this.#queue.push(target);
    this.#told();
    this.#next();
  }

  #told(): void {
    for (const listener of this.#listeners) listener();
  }

  #next(): void {
    while (this.#running < MOST_AT_ONCE) {
      const target = this.#queue.shift();
      if (target === undefined) return;
      this.#running += 1;
      void this.#ask(target)
        .catch((): Outcome => failedWith('other'))
        .then((outcome) => {
          this.#reads.set(target.key, outcome);
          this.#running -= 1;
          this.#told();
          this.#next();
        });
    }
  }

  #ask(target: TextTarget): Promise<Outcome> {
    return readMessageText(this.#bridge, target);
  }
}

/** One book per bridge: the window's, for its life. */
const BOOKS = new WeakMap<Bridge, TextBook>();

export function textBookOf(bridge: Bridge): TextBook {
  let book = BOOKS.get(bridge);
  if (book === undefined) {
    book = new TextBook(bridge);
    BOOKS.set(bridge, book);
  }
  return book;
}
