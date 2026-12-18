/**
 * The live half of Find real examples (0.37 round 3 §3.1, §3.5): the query the app builds from the trigger for the
 * channel's own read-only search, and each search hit read into an `ExampleHitV1` — a case's message and where it came
 * from — for `workflow examples` to classify. No model writes a query: it is the trigger's sender, its conversations,
 * its attachments and the person's own words.
 *
 * The hits are the channels' CLIs' own search results (`packages/gmail/src/operations/search.ts`'s `SearchRow`,
 * `packages/slack/src/operations/read.ts`'s `SearchHit`), read here as they come: Gmail's subject, snippet and sender
 * neutralised, Slack's message inside its untrusted envelope. An envelope is unwrapped to its text with `splitEnvelopes`
 * — the text a case keeps — and every field stays what a sender wrote: shown only as outside text, and sent on only as
 * the case's message, which the event service sanitises as it builds the event.
 */
import { splitEnvelopes } from '../../../envelope.ts';
import { refusedInSearchText } from '../../../grammar.ts';
import { isObject, type JsonObject } from '../../../rule-editor/model.ts';
import type { CaseMessageV1, ExampleHitV1 } from '../../../workflows/conversation-types.ts';
import { CASE_BOUNDS } from './model.ts';

/** How far back the live search looks (§3.1). */
export const LOOK_BACK_DAYS = 90;
/** How many hits one search asks for: Gmail's most, and within Slack's page. */
export const SEARCH_LIMIT = 50;
/** The longest query the app's search calls take. */
export const QUERY_MAX = 500;
/** The person's words, at most: what `workflow examples` takes. */
export const WORDS_MAX = 200;

type Fields = Record<string, unknown>;

const record = (value: unknown): Fields | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null;
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

/** What a sender wrote, as text: an envelope's content without its tags, cut to `most`. */
function plain(value: string, most: number): string {
  const said = splitEnvelopes(value)
    .map((part) => part.text)
    .join('');
  const chars = [...said];
  return chars.length > most ? chars.slice(0, most).join('') : said;
}

/** A term of a query: quoted when it has a space, never with a quote or a line break of its own. */
function term(value: string): string {
  const clean = value.replaceAll(/["\r\n]/gu, ' ').trim();
  return /\s/u.test(clean) ? `"${clean}"` : clean;
}

/** The leaves a condition requires of every message: those of its `all`, never under `any` or `not`. */
function required(condition: unknown): Fields[] {
  const node = record(condition);
  if (node === null) return [];
  if (Array.isArray(node.all)) return node.all.flatMap(required);
  return typeof node.path === 'string' ? [node] : [];
}

/** A date `days` before `now`, as Slack's `after:` takes it. */
function dayBefore(now: number, days: number): string {
  return new Date(now - days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The query for the trigger's channel (§3.1): the last 90 days, the sender and attachments its condition requires
 * (Gmail), its conversations (Slack), then the person's words. At most 500 characters.
 */
export function searchQuery(document: JsonObject, words: string, now: number): string {
  const source = isObject(document.source) ? document.source : {};
  const options = isObject(source.options) ? source.options : {};
  const leaves = required(document.condition);
  const parts: string[] = [];
  if (source.channel === 'gmail') {
    parts.push(`newer_than:${LOOK_BACK_DAYS}d`);
    for (const leaf of leaves) {
      const value = typeof leaf.value === 'string' ? leaf.value : null;
      if (leaf.path === '/from/address' && value !== null && (leaf.op === 'equals' || leaf.op === 'domainIs'))
        parts.push(`from:${term(value)}`);
      if (
        (leaf.path === '/hasAttachments' && leaf.op === 'equals' && leaf.value === true) ||
        (leaf.path === '/attachments' && leaf.op === 'exists')
      )
        parts.push('has:attachment');
    }
  } else if (source.channel === 'slack') {
    parts.push(`after:${dayBefore(now, LOOK_BACK_DAYS + 1)}`);
    const conversations = Array.isArray(options.conversations) ? options.conversations : [];
    for (const conversation of conversations)
      if (typeof conversation === 'string' && /^[A-Z0-9]{1,32}$/u.test(conversation))
        parts.push(`in:<#${conversation}>`);
  }
  // The person's words, without a character the search refuses (a line break among them).
  const said = [...words]
    .map((char) => (refusedInSearchText(char) ? ' ' : char))
    .join('')
    .trim()
    .slice(0, WORDS_MAX);
  if (said !== '') parts.push(said);
  return [...new Set(parts)].join(' ').slice(0, QUERY_MAX);
}

/**
 * Gmail's `search --messages --json` (`SearchResult`): each row a message of the trigger's type from `account`. A row
 * gives only how many attachments a message has, so each is named by its place.
 */
export function gmailHits(data: unknown, account: string, type: string): ExampleHitV1[] {
  const rows = record(data)?.rows;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((raw): ExampleHitV1[] => {
    const row = record(raw);
    const messageId = text(row?.messageId);
    if (row === null || messageId === null) return [];
    const sender = record(row.from);
    const address = text(sender?.address);
    const name = text(sender?.name);
    const from = address === null ? '' : name === null ? address : `${name} <${address}>`;
    const subject = text(row.subject);
    const count = typeof row.attachmentCount === 'number' ? Math.min(row.attachmentCount, CASE_BOUNDS.attachments) : 0;
    const message: CaseMessageV1 = {
      type,
      from: plain(from, CASE_BOUNDS.from),
      where: null,
      subject: subject === null ? null : plain(subject, CASE_BOUNDS.subject) || null,
      text: plain(text(row.snippet) ?? '', CASE_BOUNDS.text),
      attachments: Array.from({ length: count }, (_each, index) => `attachment ${index + 1}`),
      account,
    };
    const at = text(row.date);
    return [
      {
        message,
        source: {
          kind: 'real',
          channel: 'gmail',
          account,
          sourceId: messageId.slice(0, 256),
          at: at !== null && !Number.isNaN(Date.parse(at)) ? at : new Date(0).toISOString(),
        },
      },
    ];
  });
}

/** A Slack timestamp, `1700000000.000100`, as an ISO time. */
function slackTime(ts: string): string {
  const seconds = Number(ts.split('.')[0]);
  return new Date(Number.isFinite(seconds) ? seconds * 1000 : 0).toISOString();
}

/** A `SenderField`'s text. */
const said = (value: unknown): string | null => text(record(value)?.text);

/**
 * A Slack message's own words, from its envelope (`enveloped`): what is inside the envelope, then only what comes before
 * Slack's own sections — what came attached, or unfurled — each of which starts with a heading line after a blank one.
 */
export function slackWords(enveloped: string): string {
  const body = splitEnvelopes(enveloped)
    .filter((part) => part.kind === 'outside')
    .map((part) => part.text)
    .join('\n');
  return body.split(/\n\n--- /u)[0] ?? '';
}

/**
 * Slack's `search --json` (`SearchResult`): each hit a message of the trigger's type from `account`, its body the
 * author's own words from inside the envelope — what came attached by Slack, or unfurled, is not the message.
 */
export function slackHits(data: unknown, account: string, type: string): ExampleHitV1[] {
  const hits = record(data)?.hits;
  if (!Array.isArray(hits)) return [];
  return hits.flatMap((raw): ExampleHitV1[] => {
    const hit = record(raw);
    const message = record(hit?.message);
    const ts = text(message?.ts);
    const channelId = text(hit?.channelId);
    if (hit === null || message === null || ts === null || channelId === null) return [];
    const author = record(hit.author);
    const attribution = record(message.attribution);
    const from =
      said(author?.displayName) ??
      said(author?.realName) ??
      said(attribution?.chosenName) ??
      said(attribution?.appName) ??
      '';
    // The author's words come first; Slack's own sections after them start with a heading line.
    const words = slackWords(text(message.enveloped) ?? '');
    const files = Array.isArray(message.files) ? message.files : [];
    const where = text(hit.channelName);
    return [
      {
        message: {
          type,
          from: plain(from, CASE_BOUNDS.from),
          where: where === null ? null : plain(where, CASE_BOUNDS.where) || null,
          subject: null,
          text: plain(words, CASE_BOUNDS.text),
          attachments: files
            .flatMap((file) => {
              const name = said(record(file)?.name);
              return name === null ? [] : [plain(name, CASE_BOUNDS.attachmentName)];
            })
            .slice(0, CASE_BOUNDS.attachments),
          account,
        },
        source: {
          kind: 'real',
          channel: 'slack',
          account,
          sourceId: `${channelId}/${ts}`.slice(0, 256),
          at: slackTime(ts),
        },
      },
    ];
  });
}
