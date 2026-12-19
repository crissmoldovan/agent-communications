import {
  CommsError,
  canonicalAddress,
  neutralise,
  newBoundary,
  parseAddressList,
  refusePersonOnly,
  SEARCH_HANDLE,
  wrapUntrusted,
} from '@agentcomms/core';
import { describeMailPeople, recorded } from '../activity.ts';
import type { GmailContext } from '../context.ts';
import { headerValue } from '../domain/mime.ts';
import { type NumberOption, numberOption } from './numbers.ts';

/**
 * Discover people's read of a mailbox (design 2026-11-20 §3, §9, §10): who you correspond with, from **the threads you
 * wrote in** during a span — the owner's answer (§12.2) — at most 500 of them, newest first, in batches the app can show
 * and stop between.
 *
 * - **What is read.** `in:sent after:<epoch seconds>` finds the threads (`threads.list`), and each is read with
 *   `format=metadata` and only `From`, `To`, `Cc`, `List-Id` and `Date` (`getThreadHeaders`): never a subject, a
 *   snippet, a body or another header. A thread any message of which carries `List-Id` is a list's, and is left out
 *   whole.
 * - **What it answers.** Each address seen, canonical and fitting Search's `email:` handle, with the newest display name
 *   it came with — someone else's words, so neutralised and inside the untrusted-content envelope, one boundary per
 *   answer — how many messages named it, and when the newest of them was. The mailbox's own address and its send-as
 *   addresses are left out (`own`), and so is an address no handle fits (`odd`): each counted once, by address.
 * - **Batches.** `limit` threads a call (1 to 50, 50 when left out). The cursor carries the span's start, the threads
 *   read so far and Gmail's page token, so every batch asks the same query and the 500-thread cap holds across them.
 *   A cursor answers for the span it was made with: a `since` other than the one it began with is refused.
 * - **The person's alone.** It lists in bulk who a mailbox corresponds with, which Search's People keeps from agents
 *   (§9): no tool answers it, and it is refused inside an MCP server's process and under an agent's marker.
 * - **Recorded** as one Activity line per batch, with counts and no item (`describeMailPeople`).
 */

export interface MailPeopleRequest {
  readonly inbox: string;
  /** ISO, or 7d | 30d | 90d. */
  readonly since: string;
  /** The last answer's. */
  readonly cursor?: string | undefined;
  /** Threads this call, 1..50; 50 when left out. */
  readonly limit?: number | undefined;
}

export interface MailPerson {
  /** `canonicalAddress`, fitting `SEARCH_HANDLE`'s email form. */
  readonly address: string;
  /** The newest display name it came with, enveloped; null when it came with none. */
  readonly name: string | null;
  readonly messages: number;
  readonly lastAt: string;
}

export interface MailPeopleResult {
  readonly inbox: string;
  readonly since: string;
  /** Read in this call. */
  readonly threads: number;
  /** Gmail's `resultSizeEstimate` for the whole span, capped at 500. */
  readonly estimate: number;
  /** Null when done, or when 500 threads are read in all. */
  readonly cursor: string | null;
  readonly people: readonly MailPerson[];
  readonly leftOut: { readonly own: number; readonly lists: number; readonly odd: number };
}

/** The most threads a span is read for, across every batch (owner, 2026-11-20). */
export const MAIL_PEOPLE_MAX_THREADS = 500;

/** Threads a call reads. */
export const MAIL_PEOPLE_LIMIT: NumberOption = { flag: '--limit', arg: 'limit', min: 1, max: 50 };

/** The headers a thread is read for, and no other. */
export const MAIL_PEOPLE_HEADERS: readonly string[] = Object.freeze(['From', 'To', 'Cc', 'List-Id', 'Date']);

/** The spans the app offers, besides an ISO time. */
const SPANS: Readonly<Record<string, number>> = Object.freeze({ '7d': 7, '30d': 30, '90d': 90 });
const DAY_MS = 86_400_000;
const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
/** A Gmail page token, as it travels inside the cursor: one opaque word. */
const PAGE_TOKEN = /^[A-Za-z0-9._~-]{1,512}$/;
/** How much of a display name is kept. */
const NAME_CHARS = 200;
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are exactly the characters a name loses.
const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu;

/** The span's start, in whole epoch seconds, from `7d`, `30d`, `90d` or an ISO time no later than now. */
function afterOf(since: unknown, now: Date): number {
  if (typeof since === 'string' && Object.hasOwn(SPANS, since)) {
    return Math.floor((now.getTime() - (SPANS[since] as number) * DAY_MS) / 1000);
  }
  const at = typeof since === 'string' && ISO.test(since) ? Date.parse(since) : Number.NaN;
  if (!Number.isFinite(at) || at > now.getTime() || at <= 0) {
    throw new CommsError(
      'USAGE',
      `since is 7d, 30d, 90d or an ISO time no later than now, not ${JSON.stringify(since)}`,
      {
        hint: 'For example --since 30d, or --since 2026-10-01.',
      },
    );
  }
  return Math.floor(at / 1000);
}

interface Cursor {
  /** The `since` the first batch was asked with. */
  readonly s: string;
  /** The span's start, in epoch seconds: the query every batch asks. */
  readonly a: number;
  /** Threads read in all, before this batch. */
  readonly n: number;
  /** Gmail's page token for this batch. */
  readonly p: string;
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
    raw = /^[A-Za-z0-9_-]{1,2048}$/.test(text) ? JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) : null;
  } catch {
    throw refused();
  }
  const value = raw as Record<string, unknown> | null;
  if (
    value === null ||
    typeof value !== 'object' ||
    value.v !== 1 ||
    typeof value.s !== 'string' ||
    !Number.isSafeInteger(value.a) ||
    (value.a as number) <= 0 ||
    !Number.isSafeInteger(value.n) ||
    (value.n as number) < 0 ||
    (value.n as number) >= MAIL_PEOPLE_MAX_THREADS ||
    typeof value.p !== 'string' ||
    !PAGE_TOKEN.test(value.p)
  ) {
    throw refused();
  }
  if (value.s !== since) {
    throw new CommsError('USAGE', 'that cursor was made for another --since', {
      hint: `Pass --since ${value.s} with it, or leave the cursor out to start again.`,
    });
  }
  return { s: value.s, a: value.a as number, n: value.n as number, p: value.p };
}

/** A display name as an answer gives it: one line, defused, cut, in the envelope; null for none. */
function nameOf(raw: string, alias: string, boundary: string): string | null {
  const text = neutralise(raw.replace(NOT_ONE_LINE, ' ')).text.replace(/\s+/g, ' ').trim();
  if (text === '') return null;
  return wrapUntrusted([...text].slice(0, NAME_CHARS).join(''), { field: 'display-name', inbox: alias }, boundary);
}

/** A message's time: Gmail's own, else its `Date` header; null when neither can be read. */
function timeOf(internalDate: string | null | undefined, date: string | undefined): number | null {
  const own = Number(internalDate ?? Number.NaN);
  if (Number.isFinite(own) && own > 0) return own;
  const said = date === undefined ? Number.NaN : Date.parse(date);
  return Number.isFinite(said) && said > 0 ? said : null;
}

interface Seen {
  name: string | null;
  nameAt: number;
  messages: number;
  lastAt: number | null;
}

/**
 * One batch of the people a mailbox writes with (Discover people, design 2026-11-20 §3): read-only, content-free but
 * for each address's display name, enveloped, and refused to agents. No tool calls it.
 */
export async function mailPeople(context: GmailContext, request: MailPeopleRequest): Promise<MailPeopleResult> {
  refusePersonOnly(
    context.env,
    'list who a mailbox writes with',
    'Use Discover people in the Agent Comms app, or run this at your own terminal.',
  );
  if (typeof request.inbox !== 'string' || request.inbox === '') {
    throw new CommsError('USAGE', 'which mailbox: --inbox is required', { hint: 'For example --inbox cue/gmail.' });
  }
  const limit = numberOption(context, request.limit, MAIL_PEOPLE_LIMIT) ?? 50;
  const since = request.since;
  const now = context.now();
  const cursor = request.cursor === undefined ? undefined : cursorOf(request.cursor, since);
  const after = cursor?.a ?? afterOf(since, now);
  return recorded(
    context,
    'gmail.people',
    'read',
    request.inbox,
    () => mailPeopleIn(context, { inbox: request.inbox, since, after, limit, cursor }),
    describeMailPeople,
  );
}

async function mailPeopleIn(
  context: GmailContext,
  request: {
    readonly inbox: string;
    readonly since: string;
    readonly after: number;
    readonly limit: number;
    readonly cursor: Cursor | undefined;
  },
): Promise<MailPeopleResult> {
  const { inbox: alias, since, after, limit, cursor } = request;
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'read');
  const transport = await context.transport(alias);
  const own = new Set<string>([canonicalAddress(resolved.inbox.email)]);
  for (const entry of await transport.listSendAs()) {
    if (entry.sendAsEmail) own.add(canonicalAddress(entry.sendAsEmail));
  }

  const readBefore = cursor?.n ?? 0;
  const page = await transport.listThreads({
    query: `in:sent after:${after}`,
    maxResults: Math.min(limit, MAIL_PEOPLE_MAX_THREADS - readBefore),
    ...(cursor === undefined ? {} : { pageToken: cursor.p }),
  });
  const ids = page.ids.slice(0, Math.min(limit, MAIL_PEOPLE_MAX_THREADS - readBefore));

  const boundary = newBoundary();
  const people = new Map<string, Seen>();
  const ownSeen = new Set<string>();
  const oddSeen = new Set<string>();
  let lists = 0;
  let threads = 0;
  for (const { id } of ids) {
    if (id === '') continue;
    const thread = await transport.getThreadHeaders(id, MAIL_PEOPLE_HEADERS);
    threads += 1;
    const messages = thread.messages ?? [];
    if (messages.some((message) => headerValue(message.payload?.headers, 'List-Id') !== undefined)) {
      lists += 1;
      continue;
    }
    for (const message of messages) {
      const headers = message.payload?.headers;
      const at = timeOf(message.internalDate, headerValue(headers, 'Date'));
      const named = new Set<string>();
      for (const header of ['From', 'To', 'Cc']) {
        for (const { name, address } of parseAddressList(headerValue(headers, header))) {
          if (own.has(address)) {
            ownSeen.add(address);
            continue;
          }
          if (!SEARCH_HANDLE.test(`email:${address}`)) {
            oddSeen.add(address);
            continue;
          }
          const seen = people.get(address) ?? {
            name: null,
            nameAt: Number.NEGATIVE_INFINITY,
            messages: 0,
            lastAt: null,
          };
          if (!named.has(address)) {
            named.add(address);
            seen.messages += 1;
            if (at !== null && (seen.lastAt === null || at > seen.lastAt)) seen.lastAt = at;
          }
          const shown = name === '' ? null : nameOf(name, alias, boundary);
          if (shown !== null && (at ?? 0) >= seen.nameAt) {
            seen.name = shown;
            seen.nameAt = at ?? 0;
          }
          people.set(address, seen);
        }
      }
    }
  }

  const readInAll = readBefore + threads;
  const more = page.nextPageToken !== undefined && PAGE_TOKEN.test(page.nextPageToken);
  const done = !more || readInAll >= MAIL_PEOPLE_MAX_THREADS || ids.length === 0;
  const spanStart = new Date(after * 1000).toISOString();
  return {
    inbox: alias,
    since: spanStart,
    threads,
    estimate: Math.min(page.resultSizeEstimate ?? readInAll, MAIL_PEOPLE_MAX_THREADS),
    cursor: done ? null : cursorText({ s: since, a: after, n: readInAll, p: page.nextPageToken as string }),
    people: [...people]
      .map(([address, seen]) => ({
        address,
        name: seen.name,
        messages: seen.messages,
        lastAt: new Date(seen.lastAt ?? after * 1000).toISOString(),
      }))
      .sort(
        (a, b) =>
          b.messages - a.messages ||
          (a.lastAt === b.lastAt ? a.address.localeCompare(b.address) : a.lastAt < b.lastAt ? 1 : -1),
      ),
    leftOut: { own: ownSeen.size, lists, odd: oddSeen.size },
  };
}
