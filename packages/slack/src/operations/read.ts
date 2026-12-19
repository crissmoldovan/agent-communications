import { CommsError, newBoundary, type TakenView } from '@agentcomms/core';
import { callSlack, paginate, type SlackCall } from '../api/call.ts';
import type { TakenLookup } from '../taken-lookup.ts';
import { senderField } from '../text/field.ts';
import { type ReadMessage, readMessage } from '../text/message.ts';
import { type NumberOption, numberOption } from './numbers.ts';
import { type Channel, channelOf, NameBook, type Person, personOf } from './people.ts';

/**
 * Reading a workspace: what channels there are, what was said, and what a thread contains.
 *
 * Two rules run through all of it. Every read is **bounded and says so** — a short list is either the whole
 * answer or a truncated one, and a caller is never left to infer which, because "nothing came back" and "nothing
 * came back from the part I looked at" are different sentences and only one of them is usually true. And every
 * message is resolved through one {@link NameBook} per read, so the ids in the text and the authors beside it
 * agree with each other and each name is fetched once.
 */

type Raw = Record<string, unknown>;

function list(value: unknown): Raw[] {
  return Array.isArray(value) ? (value.filter((v) => typeof v === 'object' && v !== null) as Raw[]) : [];
}

export interface ChannelsResult {
  readonly channels: readonly Channel[];
  /** False when a page remained: the list is the top of the answer, not the whole of it. */
  readonly complete: boolean;
  readonly cursor?: string | undefined;
}

export interface ChannelsOptions {
  /** Which kinds to include. Defaults to everything this token can see. */
  types?: readonly ('public_channel' | 'private_channel' | 'mpim' | 'im')[] | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
  /** Include channels this account is not in. Off by default: the useful list is the one you are part of. */
  all?: boolean | undefined;
  /**
   * These conversations only, by Slack conversation id, as given — a list; the command splits its comma list first.
   * Checked by {@link channelIds}. With them, `types`, `limit`, `cursor` and `all` are not read: the answer is the
   * conversations named.
   */
  ids?: unknown;
  /** Which surface asked, so a refusal names the ids as that surface spells them: `--ids` or `ids`. */
  surface?: 'cli' | 'mcp' | undefined;
}

/**
 * A Slack conversation's id, as `channels --ids` and `slack_channels`'s `ids` take one: `C` (a channel), `G` (an older
 * private one) or `D` (a direct message), then 2 to 20 capitals and digits.
 */
export const CONVERSATION_ID: RegExp = /^[CGD][A-Z0-9]{2,20}$/;

/** The most conversations one look-up names: each is a `conversations.info` call of its own. */
export const CONVERSATION_IDS_MAX = 50;

/**
 * The ids a look-up of conversations names, checked for both surfaces as {@link peopleIds} checks people's: `undefined`
 * when none were given, else 1 to {@link CONVERSATION_IDS_MAX} of them as given, each a {@link CONVERSATION_ID}, each
 * once in the order first given — or the USAGE refusal, before the workspace is opened.
 */
export function channelIds(options: Pick<ChannelsOptions, 'ids' | 'surface'>): string[] | undefined {
  if (options.ids === undefined) return undefined;
  const name = options.surface === 'mcp' ? 'ids' : '--ids';
  const given = options.ids;
  if (!Array.isArray(given) || given.length === 0 || given.length > CONVERSATION_IDS_MAX) {
    throw new CommsError('USAGE', `${name} takes 1 to ${CONVERSATION_IDS_MAX} Slack conversation ids`, {
      hint:
        options.surface === 'mcp'
          ? 'For example `ids: ["C0EXAMPLE1", "D0EXAMPLE2"]`.'
          : 'For example `--ids C0EXAMPLE1,D0EXAMPLE2`.',
    });
  }
  for (const id of given) {
    if (typeof id !== 'string' || !CONVERSATION_ID.test(id)) {
      throw new CommsError('USAGE', `${name}: ${JSON.stringify(id)} is not a Slack conversation id`, {
        hint: 'A conversation id is C, G or D and then 2 to 20 capitals and digits, such as C0EXAMPLE1.',
      });
    }
  }
  return [...new Set(given as string[])];
}

/**
 * The channels and conversations this account can see — or, with `ids`, only the conversations named, each read with
 * `conversations.info` (screens rework §9: the app names a conversation by its id, rather than showing the id). A
 * conversation Slack does not know, or this account cannot see, is left out, and the answer is then whole: `complete`
 * is true and there is no cursor. A direct message has no name of its own; its `withUserId` says whose it is.
 */
export async function listChannels(call: SlackCall, options: ChannelsOptions = {}): Promise<ChannelsResult> {
  const ids = channelIds(options);
  if (ids !== undefined) return { channels: await new NameBook().channelsByIds(call, ids), complete: true };
  const types = (options.types ?? ['public_channel', 'private_channel', 'mpim', 'im']).join(',');
  const page = await paginate(
    call,
    'conversations.list',
    { types, exclude_archived: true },
    (response) => list(response.channels).map(channelOf),
    { limit: options.limit ?? 100, cursor: options.cursor },
  );
  const channels = options.all ? page.items : page.items.filter((channel) => channel.isMember || channel.isIm);
  return { channels, complete: page.complete, ...(page.cursor ? { cursor: page.cursor } : {}) };
}

/**
 * One message with its author resolved, ready to hand to a model or print.
 *
 * The message carries its own envelope — see {@link ReadMessage.enveloped}. There is deliberately no second,
 * unwrapped copy of the same text on this row: the Gmail audit's worst cluster was read paths that returned
 * sender-controlled strings beside a carefully enveloped body, and a row that offers both makes the envelope
 * something a caller opts into.
 */
export interface ReadRow {
  readonly message: ReadMessage;
  readonly author?: Person | undefined;
  /**
   * Who has the message (design 2026-10-26-taking-messages §6), in closed words — `you`, `another session`, `the
   * person` — or null when nobody has taken, been offered or handed it back. Never another session's folder or client.
   */
  readonly taken?: TakenView | undefined;
}

/** Each row with who has its message, when a lookup is given: one file look per message, never failing the read. */
async function withTaken<R extends ReadRow>(
  rows: readonly R[],
  conversationOf: (row: R) => string | undefined,
  lookup: TakenLookup | undefined,
): Promise<R[]> {
  if (lookup === undefined) return [...rows];
  const asked = rows.flatMap((row) => {
    const channel = conversationOf(row);
    return channel === undefined ? [] : [{ channel, ts: row.message.ts }];
  });
  const views = await lookup(asked).catch(() => new Map<string, TakenView>());
  return rows.map((row) => {
    const channel = conversationOf(row);
    return { ...row, taken: channel === undefined ? null : (views.get(`${channel}/${row.message.ts}`) ?? null) };
  });
}

export interface HistoryResult {
  readonly channel: Channel | undefined;
  readonly rows: readonly ReadRow[];
  readonly complete: boolean;
  readonly cursor?: string | undefined;
  /** The window actually read, so a report can state it rather than implying the whole channel. */
  readonly window: { oldest?: string | undefined; latest?: string | undefined; limit: number };
}

export interface HistoryOptions {
  /** This workspace's own team id, so an author from another one is reported as external. */
  ourTeamId?: string | undefined;
  limit?: number | undefined;
  oldest?: string | undefined;
  latest?: string | undefined;
  cursor?: string | undefined;
  /** Resolve author names. On by default; a caller reading thousands of rows may turn it off. */
  resolveNames?: boolean | undefined;
  /** Who has each message, for the rows' `taken`: `takenLookupFor` (`taken-lookup.ts`), as both surfaces pass it. */
  taken?: TakenLookup | undefined;
}

async function rowsFrom(
  call: SlackCall,
  raws: Raw[],
  book: NameBook,
  options: { resolveNames: boolean; accountName: string; ourTeamId?: string | undefined },
): Promise<ReadRow[]> {
  if (options.resolveNames) {
    // Two passes: learn every id this page mentions or was written by, then render with a book that knows them.
    const userIds = new Set<string>();
    const channelIds = new Set<string>();
    for (const raw of raws) {
      const author = typeof raw.user === 'string' ? raw.user : undefined;
      if (author) userIds.add(author);
      /*
       * Both halves. A mention that appears only in the notification text still names somebody, and resolving
       * from the shown half alone left those as bare ids in the very place a reader is told the halves disagree.
       */
      const seen = readMessage(raw);
      for (const reference of [...seen.references, ...seen.fallbackReferences]) {
        if (reference.kind === 'user') userIds.add(reference.id);
        if (reference.kind === 'channel') channelIds.add(reference.id);
      }
    }
    await book.learnPeople(call, userIds);
    await book.learnChannels(call, channelIds);
  }

  // One boundary for the whole response, so a model sees a consistent marker across every message in it.
  const boundary = newBoundary();
  return raws.map((raw) => {
    const message = readMessage(raw, {
      names: book.names(),
      ourTeamId: options.ourTeamId,
      boundary,
      accountName: options.accountName,
    });
    const author = message.userId ? book.person(message.userId) : undefined;
    return { message, author };
  });
}

/**
 * A channel's recent messages, newest first, within a stated window.
 *
 * `accountName` goes on the envelope so a model reading two workspaces at once can tell which is which — the same
 * reason the Gmail envelope carries the mailbox.
 */
export async function readChannel(
  call: SlackCall,
  accountName: string,
  channelId: string,
  options: HistoryOptions = {},
): Promise<HistoryResult> {
  const limit = options.limit ?? 50;
  const book = new NameBook();
  const info = await callSlack(call, 'conversations.info', { channel: channelId }).catch(() => null);
  const channel = info ? channelOf((info.channel as Raw | undefined) ?? {}) : undefined;
  if (channel) book.addChannel(channel);

  const page = await paginate(
    call,
    'conversations.history',
    { channel: channelId, oldest: options.oldest, latest: options.latest, inclusive: true },
    (response) => list(response.messages),
    { limit, cursor: options.cursor },
  );

  const rows = await withTaken(
    await rowsFrom(call, page.items, book, {
      resolveNames: options.resolveNames ?? true,
      accountName,
      ourTeamId: options.ourTeamId,
    }),
    () => channelId,
    options.taken,
  );
  return {
    channel,
    rows,
    complete: page.complete,
    ...(page.cursor ? { cursor: page.cursor } : {}),
    window: { oldest: options.oldest, latest: options.latest, limit },
  };
}

export interface ThreadResult {
  readonly channelId: string;
  readonly parent?: ReadRow | undefined;
  readonly replies: readonly ReadRow[];
  readonly complete: boolean;
  /** Where to resume when the bound stopped the read. Without it a long thread could not be finished. */
  readonly cursor?: string | undefined;
}

/**
 * A thread, parent first.
 *
 * Slack returns the parent as the first element of `conversations.replies`, which is easy to miss and easy to
 * double-count — a caller that treats the whole array as replies reports one more reply than there are, every time.
 */
export async function readThread(
  call: SlackCall,
  accountName: string,
  channelId: string,
  threadTs: string,
  options: {
    limit?: number | undefined;
    resolveNames?: boolean | undefined;
    cursor?: string | undefined;
    ourTeamId?: string | undefined;
    /** Who has each message, for the rows' `taken`. */
    taken?: TakenLookup | undefined;
  } = {},
): Promise<ThreadResult> {
  const book = new NameBook();
  const page = await paginate(
    call,
    'conversations.replies',
    { channel: channelId, ts: threadTs },
    (response) => list(response.messages),
    { limit: options.limit ?? 100, cursor: options.cursor },
  );
  const rows = await withTaken(
    await rowsFrom(call, page.items, book, {
      resolveNames: options.resolveNames ?? true,
      accountName,
      ourTeamId: options.ourTeamId,
    }),
    () => channelId,
    options.taken,
  );
  /*
   * The parent is the row whose own timestamp is the thread's — not simply the first one.
   *
   * Slack returns the parent first *on the first page*. On a continuation page the first row is the next reply,
   * and taking it as the parent both invented a parent and removed a reply from the list. So it is identified by
   * identity, and a continuation page correctly reports no parent rather than promoting one.
   */
  const parentIndex = rows.findIndex((row) => row.message.ts === threadTs);
  const parent = parentIndex === -1 ? undefined : rows[parentIndex];
  const replies = rows.filter((_row, index) => index !== parentIndex);
  return { channelId, parent, replies, complete: page.complete, ...(page.cursor ? { cursor: page.cursor } : {}) };
}

export interface SearchHit extends ReadRow {
  readonly channelId?: string | undefined;
  readonly channelName?: string | undefined;
  readonly permalink?: string | undefined;
}

export interface SearchResult {
  readonly query: string;
  readonly hits: readonly SearchHit[];
  readonly total?: number | undefined;
  readonly complete: boolean;
  /** The next page to ask for when more remain. Slack's search pages by number, not by cursor. */
  readonly nextPage?: number | undefined;
}

/**
 * Which page of a search or a file list: Slack's own numbering, from 1. The last page is Slack's to say, in `paging`.
 */
export const PAGE: NumberOption = { flag: '--page', arg: 'page', min: 1 };

/** How many matches one search returns: at most one page of `search.messages`, which holds 100. */
export const SEARCH_LIMIT: NumberOption = { flag: '--limit', arg: 'limit', min: 1, max: 100 };

/** The page size and page number one request asks Slack for, once they have been checked. */
export interface Paging {
  readonly limit: number;
  readonly page: number;
}

export interface SearchOptions {
  /** How many matches, as given; checked against {@link SEARCH_LIMIT}. Twenty when left out. */
  limit?: unknown;
  /** Which page, as given; checked against {@link PAGE}. The first when left out. */
  page?: unknown;
  ourTeamId?: string | undefined;
  /** Which surface asked, so a refusal names the number as that surface spells it: `--limit` or `limit`. */
  surface?: 'cli' | 'mcp' | undefined;
  /** Who has each message, for the hits' `taken`. */
  taken?: TakenLookup | undefined;
}

/**
 * Slack's own search, which is a user-token method with no bot equivalent.
 *
 * The query goes to Slack verbatim — it is the person's search, in Slack's syntax, and rewriting it would mean
 * reporting results for a question nobody asked. What comes *back* is sender-controlled and goes through the same
 * funnel as everything else.
 *
 * The limit is refused above what one page holds, not cut down to it. It is also the page size, so a limit of 500
 * searched as 100 came back with a `nextPage` counted in pages of 100 — for a caller that believed it had asked for 500
 * at a time. Checked before anything is read, for the command and the tool alike: each checks the numbers with
 * {@link searchPaging} before it opens the workspace, and this checks them again for a caller that did not.
 */
export async function searchMessages(
  call: SlackCall,
  accountName: string,
  query: string,
  options: SearchOptions = {},
): Promise<SearchResult> {
  const { limit, page } = searchPaging(options);
  const response = await callSlack(call, 'search.messages', { query, count: limit, page });
  const matches = (response.messages as Raw | undefined) ?? {};
  const raws = list(matches.matches);
  const book = new NameBook();
  const rows = await rowsFrom(call, raws, book, { resolveNames: true, accountName, ourTeamId: options.ourTeamId });

  const found: SearchHit[] = rows.map((row, index) => {
    const raw = raws[index] ?? {};
    const channel = (raw.channel as Raw | undefined) ?? {};
    return {
      ...row,
      channelId: typeof channel.id === 'string' ? channel.id : undefined,
      channelName: senderField(typeof channel.name === 'string' ? channel.name : undefined)?.text,
      permalink: typeof raw.permalink === 'string' ? raw.permalink : undefined,
    };
  });
  const hits = await withTaken(found, (hit) => hit.channelId, options.taken);

  const total = typeof matches.total === 'number' ? matches.total : undefined;
  const paging = (matches.paging as Raw | undefined) ?? {};
  const pages = typeof paging.pages === 'number' ? paging.pages : 1;
  const current = typeof paging.page === 'number' ? paging.page : 1;
  const complete = current >= pages;
  return { query, hits, total, complete, ...(complete ? {} : { nextPage: current + 1 }) };
}

/**
 * A search's limit and page, checked against {@link SEARCH_LIMIT} and {@link PAGE}: the numbers, or the USAGE refusal.
 *
 * Its own function so that each surface can call it before it opens the workspace. The session `searchMessages` is
 * handed has already read the credential from the secret store — the keychain, in real use — and renewed a token that
 * was due, with Slack; both surfaces opened it first, so a refusal that needed nothing but the number cost a keychain
 * read and a token exchange.
 */
export function searchPaging(options: Pick<SearchOptions, 'limit' | 'page' | 'surface'>): Paging {
  return {
    limit: numberOption(options.surface, options.limit, SEARCH_LIMIT) ?? 20,
    page: numberOption(options.surface, options.page, PAGE) ?? 1,
  };
}

export interface PeopleResult {
  readonly people: readonly Person[];
  readonly complete: boolean;
  readonly cursor?: string | undefined;
}

/** A Slack user id, as `people --ids` and `slack_people`'s `ids` take one: `U` or `W`, then 2 to 20 capitals and digits. */
export const PERSON_ID: RegExp = /^[UW][A-Z0-9]{2,20}$/;

/** The most people one look-up names: each is a `users.info` call of its own. */
export const PEOPLE_IDS_MAX = 50;

export interface PeopleOptions {
  limit?: number | undefined;
  cursor?: string | undefined;
  /**
   * These people only, by Slack user id, as given — a list; the command splits its comma list first. Checked by
   * {@link peopleIds}. With them, `limit` and `cursor` are not read: the answer is the people named.
   */
  ids?: unknown;
  /** Which surface asked, so a refusal names the ids as that surface spells them: `--ids` or `ids`. */
  surface?: 'cli' | 'mcp' | undefined;
}

/**
 * The ids a look-up names, checked for both surfaces: `undefined` when none were given, else 1 to
 * {@link PEOPLE_IDS_MAX} of them as given, each a {@link PERSON_ID}, each once in the order first given — or the USAGE
 * refusal. Its own function, as {@link searchPaging} is, so each surface can call it before it opens the workspace: a
 * refusal that needs nothing but the ids should cost no keychain read and no token renewal.
 */
export function peopleIds(options: Pick<PeopleOptions, 'ids' | 'surface'>): string[] | undefined {
  if (options.ids === undefined) return undefined;
  const name = options.surface === 'mcp' ? 'ids' : '--ids';
  const given = options.ids;
  if (!Array.isArray(given) || given.length === 0 || given.length > PEOPLE_IDS_MAX) {
    throw new CommsError('USAGE', `${name} takes 1 to ${PEOPLE_IDS_MAX} Slack user ids`, {
      hint:
        options.surface === 'mcp'
          ? 'For example `ids: ["U0EXAMPLE1", "U0EXAMPLE2"]`.'
          : 'For example `--ids U0EXAMPLE1,U0EXAMPLE2`.',
    });
  }
  for (const id of given) {
    if (typeof id !== 'string' || !PERSON_ID.test(id)) {
      throw new CommsError('USAGE', `${name}: ${JSON.stringify(id)} is not a Slack user id`, {
        hint: 'A user id is U or W and then 2 to 20 capitals and digits, such as U0EXAMPLE1.',
      });
    }
  }
  return [...new Set(given as string[])];
}

/**
 * The workspace's members, bounded like everything else — or, with `ids`, only the people named, each read with
 * `users.info` (owner feedback 2026-11-06: the app names each id a workflow uses, straight from Slack, and keeps no
 * message to do it). Someone Slack does not know is left out, and the answer is then whole: `complete` is true and
 * there is no cursor.
 */
export async function listPeople(call: SlackCall, options: PeopleOptions = {}): Promise<PeopleResult> {
  const ids = peopleIds(options);
  if (ids !== undefined) return { people: await new NameBook().peopleByIds(call, ids), complete: true };
  const page = await paginate(call, 'users.list', {}, (response) => list(response.members).map(personOf), {
    limit: options.limit ?? 200,
    cursor: options.cursor,
  });
  return { people: page.items, complete: page.complete, ...(page.cursor ? { cursor: page.cursor } : {}) };
}

/** One file shared in the workspace. Every name and title is sender-controlled, like everything else here. */
export interface SharedFile {
  readonly id: string;
  readonly name?: string | undefined;
  readonly title?: string | undefined;
  readonly mimetype?: string | undefined;
  readonly size?: number | undefined;
  readonly userId?: string | undefined;
  readonly created?: number | undefined;
  /** Slack's own flag. A file anyone with the link can open is worth seeing as such. */
  readonly publicUrlShared?: boolean | undefined;
  /**
   * Where the bytes are.
   *
   * Carried, never fetched: downloading is S4's business and needs the jail core already has. A URL here is a
   * URL Slack gave us, and it is shown so a person can decide, not followed because it was in a message.
   */
  readonly urlPrivate?: string | undefined;
}

function fileOf(raw: Raw): SharedFile {
  const str_ = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined);
  const num_ = (value: unknown) => (typeof value === 'number' ? value : undefined);
  return {
    id: str_(raw.id) ?? '',
    name: senderField(str_(raw.name))?.text,
    title: senderField(str_(raw.title))?.text,
    mimetype: str_(raw.mimetype),
    size: num_(raw.size),
    userId: str_(raw.user),
    created: num_(raw.created),
    ...(typeof raw.public_url_shared === 'boolean' ? { publicUrlShared: raw.public_url_shared } : {}),
    urlPrivate: str_(raw.url_private),
  };
}

export interface FilesResult {
  readonly files: readonly SharedFile[];
  readonly complete: boolean;
  readonly page?: number | undefined;
}

/** How many files one list returns: at most 200, one page of `files.list` as this reads it. */
export const FILES_LIMIT: NumberOption = { flag: '--limit', arg: 'limit', min: 1, max: 200 };

export interface FilesOptions {
  channel?: string | undefined;
  user?: string | undefined;
  /** How many files, as given; checked against {@link FILES_LIMIT}. Fifty when left out. */
  limit?: unknown;
  /** Which page, as given; checked against {@link PAGE}. The first when left out. */
  page?: unknown;
  /** Which surface asked, so a refusal names the number as that surface spells it: `--limit` or `limit`. */
  surface?: 'cli' | 'mcp' | undefined;
}

/**
 * The files this account can see, newest first, bounded.
 *
 * The limit is the page size, as it is for {@link searchMessages}, and is refused above 200 rather than cut down to it
 * — for the same reason: the `page` an incomplete result names would be counted in pages the caller never asked for.
 * Checked before anything is read, as a search's are: each surface calls {@link filesPaging} before it opens the
 * workspace, and this checks again for a caller that did not.
 */
export async function listFiles(call: SlackCall, options: FilesOptions = {}): Promise<FilesResult> {
  const { limit, page } = filesPaging(options);
  const response = await callSlack(call, 'files.list', {
    channel: options.channel,
    user: options.user,
    count: limit,
    page,
  });
  const paging = (response.paging as Raw | undefined) ?? {};
  const pages = typeof paging.pages === 'number' ? paging.pages : 1;
  const current = typeof paging.page === 'number' ? paging.page : 1;
  const complete = current >= pages;
  return {
    files: list(response.files).map(fileOf),
    complete,
    ...(complete ? {} : { page: current + 1 }),
  };
}

/**
 * A file list's limit and page, checked against {@link FILES_LIMIT} and {@link PAGE}: the numbers, or the USAGE refusal.
 * Called by each surface before it opens the workspace, for the reason {@link searchPaging} is.
 */
export function filesPaging(options: Pick<FilesOptions, 'limit' | 'page' | 'surface'>): Paging {
  return {
    limit: numberOption(options.surface, options.limit, FILES_LIMIT) ?? 50,
    page: numberOption(options.surface, options.page, PAGE) ?? 1,
  };
}

/** Everything Slack knows about one file. */
export async function fileInfo(call: SlackCall, fileId: string): Promise<SharedFile> {
  const response = await callSlack(call, 'files.info', { file: fileId });
  return fileOf((response.file as Raw | undefined) ?? {});
}
