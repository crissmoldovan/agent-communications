import {
  CommsError,
  newBoundary,
  refusePersonOnly,
  type SendPacing,
  sendPacing,
  wrapUntrusted,
} from '@agentcomms/core';
import { callSlack, type SlackCall, type SlackResponse } from '../api/call.ts';
import type { ReferenceNames } from '../text/decode.ts';
import { senderField } from '../text/field.ts';
import { readMessageForEvent } from '../text/message.ts';
import type { ConversationPeopleOptions } from './conversation-people.ts';
import { type NumberOption, numberOption } from './numbers.ts';
import { NameBook } from './people.ts';
import { CONVERSATION_ID } from './read.ts';

/**
 * Discover workflows' read of a Slack workspace (design 2026-11-22 §4, §8, §9; plan R1): the messages **you wrote** in a
 * span, newest first, each with **what it answered**, a batch at a time, for the app to find what came again and again.
 *
 * - **What is read.** `search.messages` with `from:me after:<the day before the span>`, sorted newest first, `limit`
 *   matches a call; a match older than the span ends the read. For each match one context read: a reply in a thread
 *   (its `thread_ts`, or its permalink's) reads the thread's first messages up to yours (`conversations.replies`, at most
 *   3) and pairs with the reply just before yours, else the thread's parent — never the channel's previous message; any
 *   other message reads the one before it (`conversations.history`, `latest`, `limit: 1`, `inclusive: false`). A
 *   context Slack will not give (a conversation gone or not granted) leaves `answered` null; anything else fails the
 *   batch. Context reads start at least {@link YOUR_THREADS_CONTEXT_SPACING_MS} apart, under Slack's tier 3; a batch
 *   searches once. A rate limit is still waited out after Slack's `Retry-After`, as a throttled send is (core's
 *   `sendPacing`).
 * - **What is left out.** A match that is not yours, one with no text and no files, and one in a conversation whose id
 *   is not one. `answered` is null when what came before is yours, has no text and no files, or names no author.
 *   Bots are kept as authors (`bot: true`): an alert is a common start. Shared channels are kept.
 * - **Someone else's words.** Every text, author name, conversation name and file name is decoded, cut, defused and
 *   inside the untrusted-content envelope, one boundary per answer. Texts are cut to {@link YOUR_THREADS_TEXT}
 *   characters; what Slack unfurled is not the message, and is left out. A mention the read could not name is written
 *   `@someone`, a conversation `#a-conversation`: no Slack id reaches a text. A direct message's name, and a group
 *   direct message's (its members' handles), are null: the app names them from the people in them.
 * - **Batches.** `limit` of your messages a call (1 to 100, 100 when left out), at most {@link YOUR_THREADS_MAX} across
 *   every batch; `complete` is false when that cap stopped it with more to read. The cursor carries the span's start,
 *   the page size, the next page and how many were read: it answers for the `since` and the `limit` it began with.
 * - **The person's alone** (§8): in bulk, what the person wrote and what each answered. No tool runs it, and it is
 *   refused inside an MCP server's process and under an agent's marker. Recorded as one Activity line a batch, with
 *   counts only, and nothing of it is kept for Search.
 */

export interface YourThreadsRequest {
  readonly workspace: string;
  /** ISO, or 7d | 30d | 90d. */
  readonly since: string;
  /** base64url: the span, the page size, the next page and how many were read. */
  readonly cursor?: string | undefined;
  /** Your messages this call, 1..100; 100 when left out. */
  readonly limit?: number | undefined;
}

export interface YourThreadAuthor {
  /** /^[UWB][A-Z0-9]{2,31}$/ (B…: a bot id). */
  readonly id: string;
  /** Enveloped. */
  readonly name: string | null;
  readonly bot: boolean;
}

export interface YourThreadItem {
  readonly conversation: {
    /** `CONVERSATION_ID`. */
    readonly id: string;
    /** Enveloped; null for a direct message or a group direct message (the app names it from the people in it). */
    readonly name: string | null;
    readonly kind: 'channel' | 'private' | 'dm' | 'group-dm';
  };
  /** Yours is a reply in a thread. */
  readonly thread: boolean;
  /** What yours answered; null when nothing came before it, or what came before is yours. */
  readonly answered: {
    readonly ts: string;
    readonly author: YourThreadAuthor;
    /** Enveloped, cut to 600 characters. */
    readonly text: string;
    /** Names, enveloped, at most 5. */
    readonly files: readonly string[];
  } | null;
  /** Enveloped, cut to 600 characters. */
  readonly yours: { readonly ts: string; readonly text: string };
}

export interface YourThreadsResult {
  readonly workspace: string;
  readonly teamId: string;
  readonly items: readonly YourThreadItem[];
  /** Distinct conversations in this call's items. */
  readonly conversations: number;
  /** Slack's own count for the search. */
  readonly total: number;
  /** Your messages read so far, this call included. */
  readonly read: number;
  /** Null when done, or at `YOUR_THREADS_MAX`. */
  readonly cursor: string | null;
  /** False when `YOUR_THREADS_MAX` stopped it with more to read. */
  readonly complete: boolean;
}

export interface YourThreadsOptions extends ConversationPeopleOptions {
  /**
   * How a read waits: the spacing between context reads, and how a rate-limited read waits and when it stops — core's
   * `sendPacing`, one per read, when left out.
   */
  readonly pacing?: (() => SendPacing) | undefined;
  /** The clock the spacing is timed by, in milliseconds: `Date.now` when left out. */
  readonly clock?: (() => number) | undefined;
}

/** The most of your messages a span is read for, across every batch (plan R1). */
export const YOUR_THREADS_MAX = 300;

/** Your messages a call reads: at most one page of `search.messages`. */
export const YOUR_THREADS_LIMIT: NumberOption = { flag: '--limit', arg: 'limit', min: 1, max: 100 };

/** How much of a text is kept, in characters. */
export const YOUR_THREADS_TEXT = 600;

/** The most file names kept for a message answered. */
export const YOUR_THREADS_FILES = 5;

/** How many messages of a thread one context read takes: the parent, and up to yours. */
const THREAD_READ = 3;

/**
 * The least time from the start of one context read to the start of the next: `conversations.replies` and
 * `conversations.history` are Slack's tier 3, about 50 a minute. A batch searches once (one page of
 * `search.messages`, tier 2), so the search needs no spacing of its own here.
 */
export const YOUR_THREADS_CONTEXT_SPACING_MS = 1250;

/** What only a person may do, in core's refusal: "only a person can …". */
export const YOUR_THREADS_WHAT = 'read in bulk what you wrote in a Slack workspace';
export const YOUR_THREADS_HINT = 'Use Discover workflows in the Agent Comms app, or run this at your own terminal.';

const USER_ID = /^[UW][A-Z0-9]{2,31}$/;
const AUTHOR_ID = /^[UWB][A-Z0-9]{2,31}$/;
const TEAM_ID = /^[A-Z0-9]{1,40}$/;
const TS = /^\d{1,12}\.\d{1,8}$/;
const SPANS: Readonly<Record<string, number>> = Object.freeze({ '7d': 7, '30d': 30, '90d': 90 });
const DAY_MS = 86_400_000;
const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
/** Where an unfurl starts among a message's sections: what Slack attached, which the author did not write. */
const UNFURL_SECTION = '\n\n--- unfurled from ';

type Raw = Record<string, unknown>;

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function list(value: unknown): Raw[] {
  return Array.isArray(value) ? (value.filter((v) => typeof v === 'object' && v !== null) as Raw[]) : [];
}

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

/**
 * The search's `after:` day: the day before the span's, as Slack's `after:` takes one — exclusive, so the span's own
 * first day is searched — with the span itself kept exactly by each match's ts.
 */
function afterDay(oldest: number): string {
  return new Date(oldest * 1000 - DAY_MS).toISOString().slice(0, 10);
}

interface Cursor {
  /** The `since` the first batch was asked with. */
  readonly s: string;
  /** The span's start, in epoch seconds. */
  readonly o: number;
  /** The page size every batch asks Slack for. */
  readonly n: number;
  /** The next page, Slack's numbering. */
  readonly p: number;
  /** Your messages read so far. */
  readonly r: number;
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
  const whole = (field: unknown, min: number, max: number) =>
    Number.isSafeInteger(field) && (field as number) >= min && (field as number) <= max;
  if (
    value === null ||
    typeof value !== 'object' ||
    value.v !== 1 ||
    typeof value.s !== 'string' ||
    !whole(value.o, 1, Number.MAX_SAFE_INTEGER) ||
    !whole(value.n, YOUR_THREADS_LIMIT.min, YOUR_THREADS_LIMIT.max as number) ||
    !whole(value.p, 2, YOUR_THREADS_MAX + 1) ||
    !whole(value.r, 1, YOUR_THREADS_MAX - 1)
  ) {
    throw refused();
  }
  if (value.s !== since) {
    throw new CommsError('USAGE', 'that cursor was made for another --since', {
      hint: `Pass --since ${value.s} with it, or leave the cursor out to start again.`,
    });
  }
  return { s: value.s, o: value.o as number, n: value.n as number, p: value.p as number, r: value.r as number };
}

/** A thread's ts from a search match: its own `thread_ts`, else its permalink's. */
function threadTsOf(raw: Raw): string | undefined {
  const own = str(raw.thread_ts);
  if (own !== undefined && TS.test(own)) return own;
  const permalink = str(raw.permalink);
  if (permalink === undefined) return undefined;
  try {
    const said = new URL(permalink).searchParams.get('thread_ts') ?? undefined;
    return said !== undefined && TS.test(said) ? said : undefined;
  } catch {
    return undefined;
  }
}

/** What kind of conversation a search match's channel is, from Slack's flags, else its id. */
function kindOf(channel: Raw, id: string): YourThreadItem['conversation']['kind'] {
  if (channel.is_im === true || (channel.is_im === undefined && id.startsWith('D'))) return 'dm';
  if (channel.is_mpim === true || /^mpdm-/.test(str(channel.name) ?? '')) return 'group-dm';
  if (channel.is_private === true || channel.is_group === true || id.startsWith('G')) return 'private';
  return 'channel';
}

/**
 * One Slack call, waited out while Slack refuses it with a rate limit: Slack's own wait when it gave one, else core's
 * backoff, three times and 45 seconds at most. Any other failure, and a rate limit past that, is thrown as it came.
 */
async function paced(
  call: SlackCall,
  pacing: () => SendPacing,
  method: string,
  params: Record<string, string | number | boolean | undefined>,
): Promise<SlackResponse> {
  const pace = pacing();
  for (;;) {
    try {
      return await callSlack(call, method, params);
    } catch (error) {
      const details = error instanceof CommsError ? (error.details ?? {}) : undefined;
      const limited = details !== undefined && (details.slackError === 'ratelimited' || 'retryAfterSeconds' in details);
      if (!limited) throw error;
      const seconds = details.retryAfterSeconds;
      const wait = pace.next(typeof seconds === 'number' && seconds > 0 ? seconds * 1000 : undefined);
      if (wait === null) throw error;
      await pace.wait(wait);
    }
  }
}

/** A context Slack will not give this account: a conversation gone, left, or not granted. Not a failed batch. */
function contextRefused(error: unknown): boolean {
  return error instanceof CommsError && (error.code === 'NOT_FOUND' || error.code === 'SCOPE_MISSING');
}

/** A message's words as the read answers them: decoded, defused, cut, and without what Slack unfurled. */
function wordsOf(raw: Raw, names: ReferenceNames): { text: string; files: string[] } {
  const read = readMessageForEvent(raw, { names });
  const text = read.cleanText.split(UNFURL_SECTION)[0] ?? '';
  const files = (read.message.files ?? []).flatMap((file) =>
    file.name === undefined || file.name.text.trim() === '' ? [] : [file.name.text],
  );
  return { text: [...text].slice(0, YOUR_THREADS_TEXT).join(''), files };
}

/** Every person a message names or was written by, for the book to learn before anything is rendered. */
function peopleIn(raw: Raw): string[] {
  const seen = readMessageForEvent(raw);
  return [
    ...(typeof raw.user === 'string' ? [raw.user] : []),
    ...[...seen.message.references, ...seen.message.fallbackReferences].flatMap((reference) =>
      reference.kind === 'user' ? [reference.id] : [],
    ),
  ].filter((id) => USER_ID.test(id));
}

/** One match as it was read: yours, and the raw message it answered, if any. */
interface Matched {
  readonly conversation: {
    readonly id: string;
    readonly name: string | undefined;
    readonly kind: YourThreadItem['conversation']['kind'];
  };
  readonly thread: boolean;
  readonly yours: Raw;
  readonly answered: Raw | undefined;
}

/**
 * One batch of the messages you wrote, each with what it answered (Discover workflows, design 2026-11-22 §4; plan R1):
 * read-only, every text someone else's words, and refused to agents. No tool calls it.
 */
export async function yourThreads(
  call: SlackCall,
  request: YourThreadsRequest,
  options: YourThreadsOptions = {},
): Promise<YourThreadsResult> {
  refusePersonOnly(options.env ?? process.env, YOUR_THREADS_WHAT, YOUR_THREADS_HINT);
  if (typeof request.workspace !== 'string' || request.workspace === '') {
    throw new CommsError('USAGE', 'which workspace: --workspace is required');
  }
  const limit = numberOption(options.surface, request.limit, YOUR_THREADS_LIMIT);
  const since = request.since;
  const now = (options.now ?? (() => new Date()))();
  const cursor = request.cursor === undefined ? undefined : cursorOf(request.cursor, since);
  if (cursor !== undefined && limit !== undefined && limit !== cursor.n) {
    throw new CommsError('USAGE', 'that cursor was made for another --limit', {
      hint: `Pass --limit ${cursor.n} with it, or leave --limit out.`,
    });
  }
  const oldest = cursor?.o ?? oldestOf(since, now);
  const count = cursor?.n ?? limit ?? 100;
  const page = cursor?.p ?? 1;
  const readBefore = cursor?.r ?? 0;
  const pacing = options.pacing ?? (() => sendPacing());
  const clock = options.clock ?? Date.now;
  // Context reads spaced under Slack's tier 3, before a rate limit is ever met; a 429 is still waited out on top.
  const spacer = pacing();
  let lastContext: number | undefined;
  const spaced = async (): Promise<void> => {
    if (lastContext !== undefined) {
      const due = lastContext + YOUR_THREADS_CONTEXT_SPACING_MS - clock();
      if (due > 0) await spacer.wait(due);
    }
    lastContext = clock();
  };

  let account = options.account;
  if (account === undefined) {
    const said = await paced(call, pacing, 'auth.test', {});
    account = {
      teamId: typeof said.team_id === 'string' ? said.team_id : '',
      userId: typeof said.user_id === 'string' ? said.user_id : '',
      scopes: [],
    };
  }
  if (!TEAM_ID.test(account.teamId) || !USER_ID.test(account.userId)) {
    throw new CommsError('PROVIDER_UNAVAILABLE', 'Slack did not say which workspace and person this account is');
  }
  const self = account.userId;

  const searched = await paced(call, pacing, 'search.messages', {
    query: `from:me after:${afterDay(oldest)}`,
    sort: 'timestamp',
    sort_dir: 'desc',
    count,
    page,
  });
  const found = (searched.messages as Raw | undefined) ?? {};
  const matches = list(found.matches);
  const total = typeof found.total === 'number' && Number.isSafeInteger(found.total) ? found.total : 0;
  const paging = (found.paging as Raw | undefined) ?? {};
  const pages = typeof paging.pages === 'number' ? paging.pages : page;
  const want = Math.min(count, YOUR_THREADS_MAX - readBefore);

  let consumed = 0;
  let older = false;
  const matched: Matched[] = [];
  for (const raw of matches.slice(0, want)) {
    consumed += 1;
    const ts = str(raw.ts);
    if (ts === undefined || !TS.test(ts)) continue;
    // Newest first: one older than the span says every match after it is too.
    if (Number(ts) < oldest) {
      older = true;
      break;
    }
    const channel = (raw.channel as Raw | undefined) ?? {};
    const id = str(channel.id);
    if (id === undefined || !CONVERSATION_ID.test(id)) continue;
    if (str(raw.user) !== self) continue;
    // No words and no files: nothing to find a repeat in, so no context is read for it.
    const bare = wordsOf(raw, {});
    if (bare.text.trim() === '' && bare.files.length === 0) continue;
    const kind = kindOf(channel, id);
    const threadTs = threadTsOf(raw);
    const thread = threadTs !== undefined && threadTs !== ts;
    let answered: Raw | undefined;
    await spaced();
    try {
      if (thread) {
        // The thread's first messages up to yours: the parent, then the replies before it.
        const replies = await paced(call, pacing, 'conversations.replies', {
          channel: id,
          ts: threadTs,
          latest: ts,
          inclusive: true,
          limit: THREAD_READ,
        });
        const read = list(replies.messages)
          .filter((message) => typeof message.ts === 'string' && TS.test(message.ts))
          .sort((a, b) => Number(a.ts) - Number(b.ts));
        const at = read.findIndex((message) => message.ts === ts);
        answered = at > 0 ? read[at - 1] : read.find((message) => message.ts === threadTs);
      } else {
        const history = await paced(call, pacing, 'conversations.history', {
          channel: id,
          latest: ts,
          limit: 1,
          inclusive: false,
        });
        answered = list(history.messages).find(
          (message) => typeof message.ts === 'string' && TS.test(message.ts) && Number(message.ts) < Number(ts),
        );
      }
    } catch (error) {
      if (!contextRefused(error)) throw error;
      answered = undefined;
    }
    matched.push({
      conversation: { id, name: str(channel.name), kind },
      thread,
      yours: raw,
      answered: answered !== undefined && str(answered.user) === self ? undefined : answered,
    });
  }

  // Everyone the batch's messages name or were written by, learned once, so every text and author agrees.
  const book = new NameBook();
  const ids = new Set<string>();
  for (const each of matched) {
    for (const id of [...peopleIn(each.yours), ...(each.answered === undefined ? [] : peopleIn(each.answered))]) {
      ids.add(id);
    }
  }
  await book.learnPeople(call, ids, 200);
  const known = book.names();
  // A reference the book could not name is written as no one in particular: never a Slack id in a text.
  const names: ReferenceNames = {
    user: (id) => known.user?.(id) ?? 'someone',
    channel: (id) => known.channel?.(id) ?? 'a-conversation',
    usergroup: () => 'a-group',
  };

  const boundary = newBoundary();
  const envelope = (text: string, field: string) => wrapUntrusted(text, { field }, boundary);
  const items: YourThreadItem[] = [];
  for (const each of matched) {
    const yours = wordsOf(each.yours, names);
    if (yours.text.trim() === '' && yours.files.length === 0) continue;
    const kind = each.conversation.kind;
    const shownName = senderField(each.conversation.name)?.text;
    const conversationName =
      kind === 'dm' || kind === 'group-dm' || shownName === undefined || shownName.trim() === ''
        ? null
        : envelope(shownName, 'conversation');
    items.push({
      conversation: { id: each.conversation.id, name: conversationName, kind },
      thread: each.thread,
      answered: answeredOf(each.answered, book, names, envelope),
      yours: { ts: str(each.yours.ts) as string, text: envelope(yours.text, 'message') },
    });
  }

  const readInAll = readBefore + consumed;
  const atMax = readInAll >= YOUR_THREADS_MAX;
  // More to read: matches of this page the cap left, or another page — never past one older than the span.
  const more = !older && (consumed < matches.length || (page < pages && matches.length >= count));
  return {
    workspace: request.workspace,
    teamId: account.teamId,
    items,
    conversations: new Set(items.map((item) => item.conversation.id)).size,
    total,
    read: readInAll,
    cursor: more && !atMax ? cursorText({ s: since, o: oldest, n: count, p: page + 1, r: readInAll }) : null,
    complete: !(more && atMax),
  };
}

/** The message yours answered, as the read answers it; null for none, or one with no words, no files or no author. */
function answeredOf(
  raw: Raw | undefined,
  book: NameBook,
  names: ReferenceNames,
  envelope: (text: string, field: string) => string,
): YourThreadItem['answered'] {
  if (raw === undefined) return null;
  const ts = str(raw.ts);
  if (ts === undefined || !TS.test(ts)) return null;
  const words = wordsOf(raw, names);
  if (words.text.trim() === '' && words.files.length === 0) return null;
  const userId = str(raw.user);
  const botId = str(raw.bot_id);
  const id = userId !== undefined && USER_ID.test(userId) ? userId : botId;
  if (id === undefined || !AUTHOR_ID.test(id)) return null;
  const person = userId === undefined ? undefined : book.person(userId);
  const attribution = readMessageForEvent(raw, { names }).message.attribution;
  const name =
    person?.displayName?.text ?? person?.realName?.text ?? attribution.appName?.text ?? attribution.chosenName?.text;
  return {
    ts,
    author: {
      id,
      name: name === undefined || name.trim() === '' ? null : envelope(name, 'display-name'),
      bot: botId !== undefined || str(raw.subtype) === 'bot_message' || person?.isBot === true,
    },
    text: envelope(words.text, 'message'),
    files: words.files.slice(0, YOUR_THREADS_FILES).map((file) => envelope(file, 'filename')),
  };
}
