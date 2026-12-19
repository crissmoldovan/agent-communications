import {
  CommsError,
  canonicalAddress,
  decodeHeaderWords,
  neutralise,
  newBoundary,
  parseAddressList,
  refusePersonOnly,
  SEARCH_HANDLE,
  wrapUntrusted,
} from '@agentcomms/core';
import { describeMailYourThreads, recorded } from '../activity.ts';
import type { GmailContext } from '../context.ts';
import { buildBody, collapseQuoted } from '../domain/body.ts';
import { headerValue, readParts } from '../domain/mime.ts';
import type { RawMessage } from '../gmail-api/transport.ts';
import { type NumberOption, numberOption } from './numbers.ts';

/**
 * Discover workflows' read of a mailbox (design 2026-11-22 §4, §8, §9; plan R2): **the threads you wrote in** during a
 * span, newest first, and for each of your messages in the span the message before it in its thread — what you
 * answered — in batches the app can show and stop between.
 *
 * - **What is read.** `in:sent after:<the day before the span>` finds the threads (`threads.list`), and each is read
 *   whole (`threads.get`, `format=full`). A draft is no message. A message is yours when Gmail filed it as sent or it is
 *   from the mailbox's own address or a send-as address; only yours inside the span are items, so the query's day
 *   cannot widen it. A thread any message of which carries `List-Id` is a list's, and is left out whole.
 * - **Someone else's words.** Each body is the text a Gmail reader sees — the HTML part through the package's sanitiser
 *   when there is one, the plain part compared to it and never merged (`buildBody`), quoted history collapsed — then cut
 *   to {@link MAIL_YOUR_THREADS_TEXT} characters and put inside the untrusted-content envelope. The subject, the
 *   sender's display name and each file's name are decoded, defused, one line, and enveloped; one boundary per answer.
 *   The sender's address is canonical and fits Search's `email:` handle, or nothing of the message answered is given.
 * - **What is left out.** A message of yours with no words and no files; `answered` is null when nothing came before
 *   yours, or what did is yours.
 * - **Batches.** `limit` threads a call (1 to 50, 25 when left out). The cursor carries the span's start, the threads
 *   read so far and Gmail's page token, so every batch asks the same query and the {@link MAIL_YOUR_THREADS_MAX}-thread
 *   cap holds across them; `complete` is false when that cap stopped it with more to read. A cursor answers for the
 *   span it was made with: a `since` other than the one it began with is refused.
 * - **The person's alone** (§8): in bulk, what the person wrote and what each answered. No tool answers it, and it is
 *   refused inside an MCP server's process and under an agent's marker. Recorded as one Activity line per batch, with
 *   counts and no item (`describeMailYourThreads`); nothing of it is kept for Search.
 */

export interface MailYourThreadsRequest {
  readonly inbox: string;
  /** ISO, or 7d | 30d | 90d. */
  readonly since: string;
  /** base64url: the span, the threads read so far and Gmail's page token. */
  readonly cursor?: string | undefined;
  /** Threads this call, 1..50; 25 when left out. */
  readonly limit?: number | undefined;
}

export interface MailYourThreadItem {
  /** Gmail's, never sent to the model (the app keeps it). */
  readonly threadId: string;
  /** Enveloped. */
  readonly subject: string | null;
  readonly answered: {
    /** Gmail's id of the message answered, never sent to the model: what a real example names it by. */
    readonly messageId: string;
    /** Address canonical; name enveloped. */
    readonly from: { readonly address: string; readonly name: string | null };
    /** ISO. */
    readonly at: string;
    /** Sanitised, enveloped, cut to 600. */
    readonly text: string;
    /** Enveloped names, at most 5. */
    readonly files: readonly string[];
  } | null;
  /** Sanitised, enveloped, cut to 600. */
  readonly yours: { readonly at: string; readonly text: string };
}

export interface MailYourThreadsResult {
  readonly inbox: string;
  readonly items: readonly MailYourThreadItem[];
  /** Read in this call. */
  readonly threads: number;
  /** Threads read so far. */
  readonly read: number;
  readonly cursor: string | null;
  /** False when `MAIL_YOUR_THREADS_MAX` stopped it with more to read. */
  readonly complete: boolean;
}

/** The most threads a span is read for, across every batch (plan R2). */
export const MAIL_YOUR_THREADS_MAX = 200;

/** Threads a call reads. */
export const MAIL_YOUR_THREADS_LIMIT: NumberOption = { flag: '--limit', arg: 'limit', min: 1, max: 50 };

/** How much of a body is kept, in characters. */
export const MAIL_YOUR_THREADS_TEXT = 600;

/** The most file names kept for a message answered. */
export const MAIL_YOUR_THREADS_FILES = 5;

/** What only a person may do, in core's refusal: "only a person can …". */
export const MAIL_YOUR_THREADS_WHAT = 'read in bulk what you wrote in a mailbox';
export const MAIL_YOUR_THREADS_HINT =
  'Use Discover workflows in the Agent Comms app, or run this at your own terminal.';

/** The spans the app offers, besides an ISO time. */
const SPANS: Readonly<Record<string, number>> = Object.freeze({ '7d': 7, '30d': 30, '90d': 90 });
const DAY_MS = 86_400_000;
const ISO = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
/** A Gmail page token, as it travels inside the cursor: one opaque word. */
const PAGE_TOKEN = /^[A-Za-z0-9._~-]{1,512}$/;
/** How much of a display name or a subject is kept. */
const LINE_CHARS = 200;
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are exactly the characters a one-line field loses.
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
      { hint: 'For example --since 30d, or --since 2026-10-01.' },
    );
  }
  return Math.floor(at / 1000);
}

/**
 * The search's `after:` day, as Gmail's query takes one (`YYYY/MM/DD`): the day before the span's, so no time zone
 * Gmail reads it in leaves out the span's first hours. The span itself is kept exactly by each message's time.
 */
function afterDay(after: number): string {
  return new Date(after * 1000 - DAY_MS).toISOString().slice(0, 10).replaceAll('-', '/');
}

interface Cursor {
  /** The `since` the first batch was asked with. */
  readonly s: string;
  /** The span's start, in epoch seconds. */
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
    (value.n as number) < 1 ||
    (value.n as number) >= MAIL_YOUR_THREADS_MAX ||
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

/** A message's time: Gmail's own, else its `Date` header; null when neither can be read. */
function timeOf(message: RawMessage): number | null {
  const own = Number(message.internalDate ?? Number.NaN);
  if (Number.isFinite(own) && own > 0) return own;
  const date = headerValue(message.payload?.headers, 'Date');
  const said = date === undefined ? Number.NaN : Date.parse(date);
  return Number.isFinite(said) && said > 0 ? said : null;
}

/** A header-like field as an answer gives it: decoded, one line, defused, cut; undefined for none. */
function lineOf(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const text = neutralise(decodeHeaderWords(raw).replace(NOT_ONE_LINE, ' ')).text.replace(/\s+/g, ' ').trim();
  return text === '' ? undefined : [...text].slice(0, LINE_CHARS).join('');
}

/**
 * What a message says, as a Gmail reader sees it: sanitised and defused (`buildBody`), quoted history and a signature
 * collapsed away — without the note a read for an agent leaves in their place — and cut.
 */
function wordsOf(message: RawMessage): { text: string; files: string[] } {
  const parts = readParts(message.payload);
  const body = buildBody(parts, { includeQuoted: true });
  const collapsed = collapseQuoted(body.text);
  const kept = collapsed.quoted.collapsed
    ? collapsed.text.slice(0, collapsed.text.lastIndexOf('\n\n[quoted: '))
    : collapsed.text;
  const files = parts.attachments.flatMap((part) => {
    const name = lineOf(part.filename);
    return name === undefined ? [] : [name];
  });
  return { text: [...kept.trim()].slice(0, MAIL_YOUR_THREADS_TEXT).join(''), files };
}

/**
 * One batch of the threads you wrote in, each message of yours with the one it answered (Discover workflows, design
 * 2026-11-22 §4; plan R2): read-only, every text someone else's words, and refused to agents. No tool calls it.
 */
export async function mailYourThreads(
  context: GmailContext,
  request: MailYourThreadsRequest,
): Promise<MailYourThreadsResult> {
  refusePersonOnly(context.env, MAIL_YOUR_THREADS_WHAT, MAIL_YOUR_THREADS_HINT);
  if (typeof request.inbox !== 'string' || request.inbox === '') {
    throw new CommsError('USAGE', 'which mailbox: --inbox is required', { hint: 'For example --inbox cue/gmail.' });
  }
  const limit = numberOption(context, request.limit, MAIL_YOUR_THREADS_LIMIT) ?? 25;
  const since = request.since;
  const now = context.now();
  const cursor = request.cursor === undefined ? undefined : cursorOf(request.cursor, since);
  const after = cursor?.a ?? afterOf(since, now);
  return recorded(
    context,
    'gmail.your.threads',
    'read',
    request.inbox,
    () => yourThreadsIn(context, { inbox: request.inbox, since, after, limit, cursor }),
    describeMailYourThreads,
  );
}

async function yourThreadsIn(
  context: GmailContext,
  request: {
    readonly inbox: string;
    readonly since: string;
    readonly after: number;
    readonly limit: number;
    readonly cursor: Cursor | undefined;
  },
): Promise<MailYourThreadsResult> {
  const { inbox: alias, since, after, limit, cursor } = request;
  const resolved = await context.inbox(alias);
  await context.requireCapability(resolved, 'read');
  const transport = await context.transport(alias);
  const own = new Set<string>([canonicalAddress(resolved.inbox.email)]);
  for (const entry of await transport.listSendAs()) {
    if (entry.sendAsEmail) own.add(canonicalAddress(entry.sendAsEmail));
  }
  const fromOf = (message: RawMessage) => parseAddressList(headerValue(message.payload?.headers, 'From'))[0];
  const yoursIs = (message: RawMessage): boolean => {
    if ((message.labelIds ?? []).includes('SENT')) return true;
    const from = fromOf(message);
    return from !== undefined && own.has(canonicalAddress(from.address));
  };

  const readBefore = cursor?.n ?? 0;
  const want = Math.min(limit, MAIL_YOUR_THREADS_MAX - readBefore);
  const page = await transport.listThreads({
    query: `in:sent after:${afterDay(after)}`,
    maxResults: want,
    ...(cursor === undefined ? {} : { pageToken: cursor.p }),
  });
  const ids = page.ids.slice(0, want);

  const boundary = newBoundary();
  const envelope = (text: string, field: string) => wrapUntrusted(text, { field, inbox: alias }, boundary);
  const items: MailYourThreadItem[] = [];
  let threads = 0;
  for (const { id } of ids) {
    if (id === '') continue;
    let thread: Awaited<ReturnType<typeof transport.getThread>>;
    try {
      thread = await transport.getThread(id);
    } catch (error) {
      // A thread gone between the list and the read is no thread; anything else fails the batch.
      if (error instanceof CommsError && error.code === 'NOT_FOUND') {
        threads += 1;
        continue;
      }
      throw error;
    }
    threads += 1;
    const messages = (thread.messages ?? [])
      .filter((message) => !(message.labelIds ?? []).includes('DRAFT'))
      .map((message) => ({ message, at: timeOf(message) }))
      .sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    if (messages.some(({ message }) => headerValue(message.payload?.headers, 'List-Id') !== undefined)) continue;
    const first = messages[0]?.message;
    const subjectText = first === undefined ? undefined : lineOf(headerValue(first.payload?.headers, 'Subject'));
    const subject = subjectText === undefined ? null : envelope(subjectText, 'subject');

    for (const [index, { message, at }] of messages.entries()) {
      if (!yoursIs(message) || at === null || at < after * 1000) continue;
      const yours = wordsOf(message);
      if (yours.text === '' && yours.files.length === 0) continue;
      const before = index > 0 ? messages[index - 1] : undefined;
      items.push({
        threadId: thread.id ?? id,
        subject,
        answered:
          before === undefined || yoursIs(before.message) ? null : answeredOf(before.message, before.at, envelope),
        yours: { at: new Date(at).toISOString(), text: envelope(yours.text, 'body') },
      });
    }
  }

  const readInAll = readBefore + threads;
  const atMax = readInAll >= MAIL_YOUR_THREADS_MAX;
  const more = page.nextPageToken !== undefined && PAGE_TOKEN.test(page.nextPageToken) && ids.length > 0;
  return {
    inbox: alias,
    items,
    threads,
    read: readInAll,
    cursor: more && !atMax ? cursorText({ s: since, a: after, n: readInAll, p: page.nextPageToken as string }) : null,
    complete: !(more && atMax),
  };
}

/** The message yours answered, as the read answers it; null for one with no time, no address that fits, or no words. */
function answeredOf(
  message: RawMessage,
  at: number | null,
  envelope: (text: string, field: string) => string,
): MailYourThreadItem['answered'] {
  const from = parseAddressList(headerValue(message.payload?.headers, 'From'))[0];
  if (from === undefined || at === null || typeof message.id !== 'string' || message.id === '') return null;
  const address = canonicalAddress(from.address);
  if (!SEARCH_HANDLE.test(`email:${address}`)) return null;
  const words = wordsOf(message);
  if (words.text === '' && words.files.length === 0) return null;
  const name = lineOf(from.name);
  return {
    messageId: message.id,
    from: { address, name: name === undefined ? null : envelope(name, 'display-name') },
    at: new Date(at).toISOString(),
    text: envelope(words.text, 'body'),
    files: words.files.slice(0, MAIL_YOUR_THREADS_FILES).map((file) => envelope(file, 'filename')),
  };
}
