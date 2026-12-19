/**
 * What the Messages list shows, and in what shape (sub-navigation design 2026-11-11, board `Messages`), pure: where a
 * message came from — the rail's All messages, one channel, or one account inside the workspace chosen — and how many
 * each holds; whether it matches the person's words; and, with Group into threads on, one conversation's messages as one
 * row that opens.
 *
 * A thread is the id the event service keeps beside a message's own from 0.37 (spec T1): Gmail's thread id, or Slack's
 * `<channel>/<ts of its first message>`, within one account. A message with none — one the event service saw before
 * then, a WhatsApp or Resend message, or one only an agent read — shows on its own, as does a thread of one.
 */
import { splitEnvelopes } from '../envelope.ts';
import type { TenantAccountV1, TenantViewV1 } from '../tenants.ts';
import type { AccountsInfo } from './accounts.ts';
import { accountOf, groupDryRuns, type JoinedMessage, type ListEntry } from './join.ts';
import { directConversationOf } from './read.ts';
import type { MessageText } from './text.ts';

// ── Where messages came from ───────────────────────────────────────────────────────────────────────────────────

/** The channels a message comes in on, in the rail's order. */
export const CHANNELS: readonly string[] = ['gmail', 'slack', 'resend', 'whatsapp'];

/** One account the rail offers: its id, its name, and its channel. */
export interface PlaceAccount {
  id: string;
  name: string;
  channel: string;
}

/** The rail's choice: All messages, one channel, or one account. */
export type Place = { kind: 'all' } | { kind: 'channel'; channel: string } | { kind: 'account'; account: PlaceAccount };

/** A rail item's id: `all`, `ch:<channel>` or `acc:<account id>`. */
export const ALL_PLACE = 'all';
export const channelPlace = (channel: string): string => `ch:${channel}`;
export const accountPlace = (id: string): string => `acc:${id}`;

const channelRank = (channel: string): number => {
  const rank = CHANNELS.indexOf(channel);
  return rank === -1 ? CHANNELS.length : rank;
};

/**
 * The accounts the rail offers, inside the workspace chosen: the workspace's own (`inView`), or every workspace's in All,
 * or — with no workspaces to read — the accounts the app read; and any account a message names, or `extra` gives (the
 * accounts Search keeps, for People), that none of those has. Only accounts of a channel a message comes in on; each
 * once, by channel and then by name.
 */
export function railAccounts(input: {
  inView: readonly TenantAccountV1[] | null;
  tenants: readonly TenantViewV1[];
  accounts: AccountsInfo;
  messages: readonly JoinedMessage[];
  extra?: readonly PlaceAccount[] | undefined;
}): PlaceAccount[] {
  const found = new Map<string, PlaceAccount>();
  const add = (account: PlaceAccount) => {
    if (!CHANNELS.includes(account.channel) || found.has(account.id)) return;
    found.set(account.id, account);
  };
  const listed = input.inView ?? input.tenants.flatMap((tenant) => tenant.accounts);
  for (const account of listed) add({ id: account.id, name: account.name, channel: account.platform });
  if (input.inView === null && input.tenants.length === 0) {
    const named = (id: string) => input.accounts.aliases.get(id) ?? id;
    for (const id of input.accounts.gmailAddresses.keys()) add({ id, name: named(id), channel: 'gmail' });
    for (const id of input.accounts.slackTeams.keys()) add({ id, name: named(id), channel: 'slack' });
  }
  for (const account of input.extra ?? []) add(account);
  for (const message of input.messages) {
    const id = message.accountId ?? message.accountAlias;
    if (id === null) continue;
    add({ id, name: accountOf(message) ?? id, channel: message.channel });
  }
  return [...found.values()].sort(
    (a, b) => channelRank(a.channel) - channelRank(b.channel) || a.name.localeCompare(b.name),
  );
}

/** The channels the rail offers: each an account it offers is in, in the rail's order. */
export function railChannels(accounts: readonly PlaceAccount[]): string[] {
  return [...new Set(accounts.map((account) => account.channel))].sort((a, b) => channelRank(a) - channelRank(b));
}

/** Whether `message` came in to `account`: by its id, or by its name when it names no id (a message only an agent read). */
export function inAccount(message: JoinedMessage, account: PlaceAccount): boolean {
  return message.accountId === account.id || (message.accountId === null && message.accountAlias === account.name);
}

/** Whether `message` is in `place`. */
export function inPlace(message: JoinedMessage, place: Place): boolean {
  if (place.kind === 'all') return true;
  if (place.kind === 'channel') return message.channel === place.channel;
  return inAccount(message, place.account);
}

/** The place a rail item's id names, among the accounts offered; null for one that is not offered now. */
export function placeOf(id: string, accounts: readonly PlaceAccount[]): Place | null {
  if (id === ALL_PLACE) return { kind: 'all' };
  if (id.startsWith('ch:')) {
    const channel = id.slice('ch:'.length);
    return accounts.some((account) => account.channel === channel) ? { kind: 'channel', channel } : null;
  }
  const account = accounts.find((each) => accountPlace(each.id) === id);
  return account === undefined ? null : { kind: 'account', account };
}

// ── The person's words ─────────────────────────────────────────────────────────────────────────────────────────

/** A string folded for comparing: lower case, no accents. */
function folded(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase();
}

/** What a sender's field says, as plain text, for comparing — never for showing. */
function plain(value: string): string {
  return splitEnvelopes(value)
    .map((part) => part.text)
    .join('');
}

/**
 * Whether `text` is an id rather than a name (screens rework design 2026-11-16, W1: no raw ids on screen): one of the
 * app's own (`acc_…`, `in_…`, `wa_…`), a Slack user's, channel's or workspace's (`U0…`, `C0…`, `D0…`, `T0…`), or an event's
 * 32 hex digits. A screen shows a name in its place, or nothing; the id is behind Copy id.
 */
export function isRawId(text: string): boolean {
  const value = text.trim();
  return (
    /^[a-z]{2,5}_[0-9A-Za-z]{10,}$/u.test(value) ||
    /^[UWBCDGT](?=[A-Z0-9]*\d)[A-Z0-9]{8,}$/u.test(value) ||
    /^[0-9a-f]{32}$/u.test(value)
  );
}

/**
 * The first line of what a sender's field says — a row's start of a message — as plain text with its envelope's tags
 * left out. Still the sender's words: shown only as `SenderWords`, never in a line of the app's own.
 */
export function firstLine(value: string): string {
  return (
    plain(value)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line !== '') ?? ''
  );
}

/**
 * Whether `message` holds the person's `words` (board: "a name, an address, words in the subject"): in who sent it,
 * their address or its subject, as a workflow kept them or an agent's read named them, or in its text when the screen
 * has read it. Nothing is read for it: only what the screen already has. No words match every message.
 */
export function matchesWords(message: JoinedMessage, words: string, text: MessageText | null = null): boolean {
  const wanted = folded(words.trim());
  if (wanted === '') return true;
  const fields = [
    message.sender?.name,
    message.sender?.address,
    message.sender?.subject,
    text?.name,
    text?.address,
    text?.subject,
    text?.text,
  ];
  return fields.some((field) => field !== null && field !== undefined && folded(plain(field)).includes(wanted));
}

// ── Threads ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The thread `message` is in, within its account; null for one with none. A Slack direct message's thread is its whole
 * conversation (the owner, 2026-11-13: "DMs should be tracked as a thread"), known from its own id too, so the messages
 * only an agent read group with the rest; any other message's is the one the event service kept.
 */
export function threadKeyOf(message: JoinedMessage): string | null {
  const account = message.accountId ?? message.accountAlias ?? '';
  const direct = directConversationOf(message);
  if (direct !== null) return `thread:${account}:${direct}`;
  const thread = message.event?.thread ?? null;
  return thread === null ? null : `thread:${account}:${thread}`;
}

/** One conversation's messages, drawn as one row that opens. */
export interface ThreadGroup {
  /** `thread:<account>:<thread>`. */
  key: string;
  /** Every message of it the list holds under its place and words, newest first: what the row counts and says. */
  members: JoinedMessage[];
  /** Those Show shows, newest first: what the row opens to. */
  messages: JoinedMessage[];
}

export type Entry = ListEntry | { kind: 'thread'; group: ThreadGroup };

/**
 * The list as the screen draws it: dry runs that kept nothing in one quiet row per workflow (`groupDryRuns`); with
 * `threads`, the messages of one thread that has two or more in `members` as one entry, standing where its newest shown
 * message would; every other message its own. `members` is the list under its place and words but not Show, so a
 * thread counts every message of it there is, and opens to those Show shows.
 */
export function listEntries(
  shown: readonly JoinedMessage[],
  options: { threads: boolean; members?: readonly JoinedMessage[] | undefined },
): Entry[] {
  const entries: Entry[] = groupDryRuns(shown);
  if (!options.threads) return entries;
  const members = new Map<string, JoinedMessage[]>();
  for (const message of options.members ?? shown) {
    const key = message.status.kind === 'dry-run' ? null : threadKeyOf(message);
    if (key !== null) members.set(key, [...(members.get(key) ?? []), message]);
  }
  const groups = new Map<string, ThreadGroup>();
  const threaded: Entry[] = [];
  for (const entry of entries) {
    const key = entry.kind === 'message' ? threadKeyOf(entry.message) : null;
    const all = key === null ? undefined : members.get(key);
    if (entry.kind !== 'message' || key === null || all === undefined || all.length < 2) {
      threaded.push(entry);
      continue;
    }
    const group = groups.get(key);
    if (group === undefined) {
      const made: ThreadGroup = { key, members: all, messages: [entry.message] };
      groups.set(key, made);
      threaded.push({ kind: 'thread', group: made });
    } else group.messages.push(entry.message);
  }
  return threaded;
}

/** Whether `message` is one the mailbox sent — the person's or an agent's own — rather than one that came in. */
export function isSent(message: JoinedMessage): boolean {
  return message.event?.type === 'gmail.message.sent';
}

/**
 * The message whose status a thread's row shows: one that waits for the person, else one nobody took, else its newest
 * that came in — what the mailbox sent has no status of its own to say — else its newest (board: the thread's chip says
 * what most needs the person).
 */
export function threadLead(group: ThreadGroup): JoinedMessage {
  const { members } = group;
  return (
    members.find((message) => message.status.kind === 'waiting') ??
    members.find((message) => message.status.kind === 'not-taken') ??
    members.find((message) => !isSent(message)) ??
    (members[0] as JoinedMessage)
  );
}

/** How many conversations `messages` are: each thread once, and each message with none on its own. */
export function conversations(messages: readonly JoinedMessage[]): number {
  return new Set(messages.map((message) => threadKeyOf(message) ?? message.key)).size;
}
