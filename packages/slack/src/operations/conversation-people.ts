import { CommsError, newBoundary, refusePersonOnly, wrapUntrusted } from '@agentcomms/core';
import { callSlack, paginate, type SlackCall, type SlackResponse } from '../api/call.ts';
import { EMAIL_SCOPE } from '../manifest.ts';
import { type NumberOption, numberOption } from './numbers.ts';
import { type Channel, channelOf, type Person, personOf, personWithEmailOf } from './people.ts';

/**
 * Discover people's read of a Slack workspace (design 2026-11-20 §3, §4, §9, §10): the people in the conversations you
 * are in that had a message in a span — direct messages, group direct messages and channels of fewer than 50 — each
 * named with `users.info`, with their address where the workspace's grant holds `users:read.email`.
 *
 * - **What is read.** `conversations.list`, kept to those you are in (`isMember || isIm`) and taken in a fixed order, a
 *   batch at a time. For each: a channel of 50 or more members is skipped (`bigChannels`); one `conversations.history`
 *   call (`limit: 1`, `oldest`) says whether anything was said in the span, and a conversation with nothing is skipped
 *   (`quiet`); then who is in it (`conversations.members`, or a direct message's other person). Never a message's text,
 *   and never a conversation's name.
 * - **Who is left out.** Bots and apps (Slackbot among them), deactivated people, strangers from another organisation
 *   (`is_stranger`) and you: each counted once, by person.
 * - **What it answers.** Each person's id and team, their display and real names — a workspace member's words, so
 *   defused and inside the untrusted-content envelope, one boundary per answer — their address (canonical, fitting
 *   Search's `email:` handle) only when `emails` is true and never a stranger's, how many of this batch's conversations
 *   they share with you, and when the newest of those last had a message.
 * - **Batches.** `limit` conversations a call (1 to 50, 20 when left out). A batch ends early, before the conversation
 *   that would take it past {@link CONVERSATION_PEOPLE_LOOKUPS} people to name, so everyone in a batch is named. The
 *   cursor carries the span's start and where the next batch begins; it answers for the `since` it began with.
 * - **The person's alone** (§9): it lists in bulk who a workspace's account talks with. No tool runs it, and it is
 *   refused inside an MCP server's process and under an agent's marker. `slack people` and `slack_people` are unchanged:
 *   `personOf` never carries an address.
 */

export interface ConversationPeopleRequest {
  readonly workspace: string;
  /** ISO, or 7d | 30d | 90d. */
  readonly since: string;
  readonly cursor?: string | undefined;
  /** Conversations this call, 1..50; 20 when left out. */
  readonly limit?: number | undefined;
}

export interface ConversationPerson {
  /** /^[UW][A-Z0-9]{2,31}$/ */
  readonly userId: string;
  readonly teamId: string;
  /** Enveloped. */
  readonly displayName: string | null;
  /** Enveloped. */
  readonly realName: string | null;
  /** Canonical; only when `emails` is true, and never a stranger's. */
  readonly email: string | null;
  readonly conversations: number;
  readonly lastAt: string | null;
}

export interface ConversationPeopleResult {
  readonly workspace: string;
  readonly teamId: string;
  /** The grant holds `EMAIL_SCOPE`. */
  readonly emails: boolean;
  /** Read in this call. */
  readonly conversations: number;
  /** Conversations you're in, in all. */
  readonly of: number;
  readonly cursor: string | null;
  readonly people: readonly ConversationPerson[];
  readonly leftOut: {
    readonly bots: number;
    readonly deleted: number;
    readonly strangers: number;
    readonly self: number;
    readonly bigChannels: number;
    readonly quiet: number;
  };
}

/** Who the workspace's account is, as its configuration keeps it: its team, its user and the scopes it was granted. */
export interface ConversationPeopleAccount {
  readonly teamId: string;
  readonly userId: string;
  readonly scopes: readonly string[];
}

export interface ConversationPeopleOptions {
  /** The process's environment, for the refusal of agents: this process's own when left out. */
  readonly env?: NodeJS.ProcessEnv | undefined;
  /**
   * Who the account is. Left out, `auth.test` names its team and user, and no address is read: nothing here says the
   * grant holds `users:read.email`.
   */
  readonly account?: ConversationPeopleAccount | undefined;
  /** Which surface asked, so a refused number is named as that surface spells it. */
  readonly surface?: 'cli' | 'mcp' | undefined;
  readonly now?: (() => Date) | undefined;
}

/** What only a person may do, in core's refusal: "only a person can …". */
export const CONVERSATION_PEOPLE_WHAT = 'list who a Slack workspace talks with';
export const CONVERSATION_PEOPLE_HINT = 'Use Discover people in the Agent Comms app, or run this at your own terminal.';

/** Conversations a call reads. */
export const CONVERSATION_PEOPLE_LIMIT: NumberOption = { flag: '--limit', arg: 'limit', min: 1, max: 50 };
/** A channel of this many members or more is not read. */
export const BIG_CHANNEL = 50;
/** The most people one batch names, one `users.info` each. */
export const CONVERSATION_PEOPLE_LOOKUPS = 200;
/** The most conversations listed, to find those you are in. */
const LISTED_MAX = 2000;

const USER_ID = /^[UW][A-Z0-9]{2,31}$/;
const TEAM_ID = /^[A-Z0-9]{1,40}$/;
const SPANS: Readonly<Record<string, number>> = Object.freeze({ '7d': 7, '30d': 30, '90d': 90 });
const DAY_MS = 86_400_000;
const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

type Raw = Record<string, unknown>;

/** The span's start, in whole epoch seconds, from `7d`, `30d`, `90d` or an ISO time no later than now. */
function oldestOf(since: unknown, now: Date): number {
  if (typeof since === 'string' && Object.hasOwn(SPANS, since)) {
    return Math.floor((now.getTime() - (SPANS[since] as number) * DAY_MS) / 1000);
  }
  const at = typeof since === 'string' && ISO.test(since) ? Date.parse(since) : Number.NaN;
  if (!Number.isFinite(at) || at > now.getTime() || at <= 0) {
    throw new CommsError(
      'USAGE',
      `since is 7d, 30d, 90d or an ISO time no later than now, not ${JSON.stringify(since)}`,
      { hint: 'For example --since 30d, or --since 2026-10-01.' },
    );
  }
  return Math.floor(at / 1000);
}

interface Cursor {
  /** The `since` the first batch was asked with. */
  readonly s: string;
  /** The span's start, in epoch seconds. */
  readonly o: number;
  /** Where in the conversations you're in the next batch begins. */
  readonly i: number;
}

function cursorText(cursor: Cursor): string {
  return Buffer.from(JSON.stringify({ v: 1, ...cursor }), 'utf8').toString('base64url');
}

function cursorOf(text: string, since: string): Cursor {
  const refused = () =>
    new CommsError('USAGE', 'that cursor is not one this read gave', {
      hint: 'Pass the cursor the last answer gave, with the same --since; or leave it out to start again.',
    });
  let raw: unknown;
  try {
    raw = /^[A-Za-z0-9_-]{1,512}$/.test(text) ? JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) : null;
  } catch {
    throw refused();
  }
  const value = raw as Raw | null;
  if (
    value === null ||
    typeof value !== 'object' ||
    value.v !== 1 ||
    typeof value.s !== 'string' ||
    !Number.isSafeInteger(value.o) ||
    (value.o as number) <= 0 ||
    !Number.isSafeInteger(value.i) ||
    (value.i as number) < 0 ||
    (value.i as number) > LISTED_MAX
  ) {
    throw refused();
  }
  if (value.s !== since) {
    throw new CommsError('USAGE', 'that cursor was made for another --since', {
      hint: `Pass --since ${value.s} with it, or leave the cursor out to start again.`,
    });
  }
  return { s: value.s, o: value.o as number, i: value.i as number };
}

function list(value: unknown): Raw[] {
  return Array.isArray(value) ? (value.filter((v) => typeof v === 'object' && v !== null) as Raw[]) : [];
}

/** A Slack ts, as an ISO time; null for one that is not a ts. */
function isoOf(ts: unknown): string | null {
  if (typeof ts !== 'string' || !/^\d{1,12}(?:\.\d{1,8})?$/.test(ts)) return null;
  return new Date(Math.floor(Number(ts) * 1000)).toISOString();
}

/** Everyone in a conversation, up to `BIG_CHANNEL` of them: enough to say a channel is big. */
async function membersOf(call: SlackCall, channel: Channel): Promise<string[]> {
  if (channel.isIm) return channel.withUserId === undefined ? [] : [channel.withUserId];
  const page = await paginate(
    call,
    'conversations.members',
    { channel: channel.id },
    (response) => (Array.isArray(response.members) ? response.members.filter((m) => typeof m === 'string') : []),
    { limit: BIG_CHANNEL, maxPages: 5 },
  );
  return [...new Set(page.items as string[])];
}

/** One conversation of a batch, as it was read: who is in it, and when it last had a message. */
interface ReadConversation {
  readonly members: readonly string[];
  readonly lastAt: string | null;
}

/** A person as `users.info` gives them, or null for someone Slack does not know. */
async function lookUp(call: SlackCall, id: string, emails: boolean): Promise<{ person: Person; raw: Raw } | null> {
  let response: SlackResponse;
  try {
    response = await callSlack(call, 'users.info', { user: id });
  } catch (error) {
    if (error instanceof CommsError && error.details?.slackError === 'user_not_found') return null;
    throw error;
  }
  const raw = (response.user as Raw | undefined) ?? {};
  const person = emails ? personWithEmailOf(raw) : personOf(raw);
  return person.id === id ? { person, raw } : null;
}

/**
 * One batch of the people in the conversations you're in (Discover people, design 2026-11-20 §3, §4): read-only, with
 * no message's words and no conversation's name, and refused to agents. No tool calls it.
 */
export async function conversationPeople(
  call: SlackCall,
  request: ConversationPeopleRequest,
  options: ConversationPeopleOptions = {},
): Promise<ConversationPeopleResult> {
  refusePersonOnly(options.env ?? process.env, CONVERSATION_PEOPLE_WHAT, CONVERSATION_PEOPLE_HINT);
  if (typeof request.workspace !== 'string' || request.workspace === '') {
    throw new CommsError('USAGE', 'which workspace: --workspace is required');
  }
  const limit = numberOption(options.surface, request.limit, CONVERSATION_PEOPLE_LIMIT) ?? 20;
  const since = request.since;
  const now = (options.now ?? (() => new Date()))();
  const cursor = request.cursor === undefined ? undefined : cursorOf(request.cursor, since);
  const oldest = cursor?.o ?? oldestOf(since, now);

  let account = options.account;
  if (account === undefined) {
    const said = await callSlack(call, 'auth.test', {});
    account = {
      teamId: typeof said.team_id === 'string' ? said.team_id : '',
      userId: typeof said.user_id === 'string' ? said.user_id : '',
      scopes: [],
    };
  }
  if (!TEAM_ID.test(account.teamId)) {
    throw new CommsError('PROVIDER_UNAVAILABLE', 'Slack did not say which workspace this account is in');
  }
  const emails = account.scopes.includes(EMAIL_SCOPE);

  // The conversations you're in, in one fixed order, so a cursor's place means the same in every batch.
  const listed = await paginate(
    call,
    'conversations.list',
    { types: 'public_channel,private_channel,mpim,im', exclude_archived: true },
    (response) => list(response.channels).map(channelOf),
    { limit: LISTED_MAX },
  );
  const yours = listed.items
    .filter((channel) => channel.id !== '' && (channel.isMember || channel.isIm))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const from = Math.min(cursor?.i ?? 0, yours.length);

  let bigChannels = 0;
  let quiet = 0;
  let next = from;
  const read: ReadConversation[] = [];
  const toName = new Set<string>();
  for (const channel of yours.slice(from, from + limit)) {
    const isChannel = !channel.isIm && !channel.isMpim;
    if (isChannel && (channel.memberCount ?? 0) >= BIG_CHANNEL) {
      bigChannels += 1;
      next += 1;
      continue;
    }
    const history = await callSlack(call, 'conversations.history', {
      channel: channel.id,
      oldest: String(oldest),
      limit: 1,
    });
    const newest = list(history.messages)[0];
    if (newest === undefined) {
      quiet += 1;
      next += 1;
      continue;
    }
    const members = await membersOf(call, channel);
    if (isChannel && members.length >= BIG_CHANNEL) {
      bigChannels += 1;
      next += 1;
      continue;
    }
    const added = members.filter((id) => !toName.has(id) && id !== account.userId).length;
    // Everyone in a batch is named: a conversation that would take it past the bound waits for the next one.
    if (read.length > 0 && toName.size + added > CONVERSATION_PEOPLE_LOOKUPS) break;
    for (const id of members) toName.add(id);
    read.push({ members, lastAt: isoOf(newest.ts) });
    next += 1;
  }

  const boundary = newBoundary();
  const enveloped = (text: string | undefined): string | null =>
    text === undefined || text.trim() === '' ? null : wrapUntrusted(text, { field: 'display-name' }, boundary);
  const left = {
    bots: new Set<string>(),
    deleted: new Set<string>(),
    strangers: new Set<string>(),
    self: new Set<string>(),
  };
  const named = new Map<string, ConversationPerson>();
  for (const id of toName) {
    if (id === account.userId) {
      left.self.add(id);
      continue;
    }
    if (!USER_ID.test(id)) continue;
    const found = await lookUp(call, id, emails);
    if (found === null) continue;
    const { person, raw } = found;
    if (person.isBot || raw.is_app_user === true || id === 'USLACKBOT') left.bots.add(id);
    else if (person.deleted) left.deleted.add(id);
    else if (person.isStranger) left.strangers.add(id);
    else {
      const team = person.teamId !== undefined && TEAM_ID.test(person.teamId) ? person.teamId : account.teamId;
      named.set(id, {
        userId: id,
        teamId: team,
        displayName: enveloped(person.displayName?.text),
        realName: enveloped(person.realName?.text),
        email: emails ? ((person as Person & { email?: string | null }).email ?? null) : null,
        conversations: 0,
        lastAt: null,
      });
    }
  }
  // Each read conversation counts once for each of its people, and the newest of them is when they last talked.
  const counted = new Map<string, { conversations: number; lastAt: string | null }>();
  for (const conversation of read) {
    for (const id of new Set(conversation.members)) {
      if (!named.has(id)) continue;
      const held = counted.get(id) ?? { conversations: 0, lastAt: null };
      held.conversations += 1;
      if (conversation.lastAt !== null && (held.lastAt === null || conversation.lastAt > held.lastAt)) {
        held.lastAt = conversation.lastAt;
      }
      counted.set(id, held);
    }
  }
  const people = [...named.values()]
    .map((person) => ({ ...person, ...(counted.get(person.userId) ?? { conversations: 0, lastAt: null }) }))
    .sort(
      (a, b) =>
        b.conversations - a.conversations ||
        (a.lastAt === b.lastAt ? (a.userId < b.userId ? -1 : 1) : (a.lastAt ?? '') < (b.lastAt ?? '') ? 1 : -1),
    );

  return {
    workspace: request.workspace,
    teamId: account.teamId,
    emails,
    conversations: next - from,
    of: yours.length,
    cursor: next >= yours.length ? null : cursorText({ s: since, o: oldest, i: next }),
    people,
    leftOut: {
      bots: left.bots.size,
      deleted: left.deleted.size,
      strangers: left.strangers.size,
      self: left.self.size,
      bigChannels,
      quiet,
    },
  };
}
