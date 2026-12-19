/**
 * What a look-up found, in counts and dates (0.37.0 round 4, design 2026-10-30-describe-agent §2): the summary a tool
 * card shows before it is opened — "14 messages, newest yesterday" — derived by the CLI from the result as the tool
 * returned it, for the shapes the allow-listed tools are known to return (§3.2). Anything else is only its size. Pure:
 * no I/O, and nothing of what a sender wrote is in a summary, only numbers, ISO dates and closed words.
 */

/** What a result is counted in: the things the allow-listed tools return lists of. */
export type ToolSummaryNoun =
  | 'messages'
  | 'threads'
  | 'people'
  | 'channels'
  | 'workspaces'
  | 'inboxes'
  | 'labels'
  | 'events'
  | 'sources'
  | 'workflows'
  | 'versions'
  | 'targets'
  | 'judges'
  | 'kinds'
  | 'schemas'
  | 'problems'
  | 'steps'
  | 'proposals'
  | 'organisations';

/** A look-up's result in numbers (§2), for the card that shows it. */
export type ToolSummaryV1 =
  | {
      readonly kind: 'counted';
      /** What it holds, by what it is — `{ messages: 14 }`, `{ threads: 1, messages: 6 }` — and only what it holds. */
      readonly counts: Readonly<Partial<Record<ToolSummaryNoun, number>>>;
      /** The newest and the oldest message in it, as ISO 8601; null when it holds no dated message. */
      readonly newest: string | null;
      readonly oldest: string | null;
      /** False when the tool said more remain (a page left, an inbox that failed); null when it says nothing of it. */
      readonly complete: boolean | null;
      /** The result's size, in bytes of UTF-8. */
      readonly size: number;
    }
  /** A refusal: the tool's own code (`USAGE`, `NOT_FOUND`, …) when it gave one, and the result's size. */
  | { readonly kind: 'error'; readonly code: string | null; readonly size: number }
  /** A result of no shape known here: its size alone. */
  | { readonly kind: 'other'; readonly size: number };

type Fields = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The most of a result that is parsed for its summary: a stream line is at most 1 MiB, so this is never reached. */
const PARSE_MAX_BYTES = 4_194_304;

/** A Slack timestamp, `1700000000.000100`, as an ISO date; null for anything else. */
function slackDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,6})?$/u.test(value)) return null;
  const ms = Math.round(Number(value) * 1000);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** An ISO date as Gmail's results carry one, written again by this code; null for anything else. */
function isoDate(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 40 || !/^\d{4}-\d{2}-\d{2}T/u.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const list = (value: unknown): readonly unknown[] | null => (Array.isArray(value) ? value : null);
const flag = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);

/** The date of a Slack row, `{ message: { ts } }`. */
const slackRowDate = (row: unknown): string | null =>
  isRecord(row) && isRecord(row.message) ? slackDate(row.message.ts) : null;
/** The date of a Gmail row or message, `{ date }`. */
const gmailDate = (row: unknown): string | null => (isRecord(row) ? isoDate(row.date) : null);

interface Counted {
  readonly counts: Partial<Record<ToolSummaryNoun, number>>;
  readonly dates?: readonly (string | null)[];
  readonly complete?: boolean | null;
}

/** How each allow-listed tool's result is counted (§3.2), or null when it is not the shape that tool returns. */
type Reader = (result: unknown) => Counted | null;

/** A result that is a list, or holds one at `field`, counted as `noun`. */
const listed =
  (noun: ToolSummaryNoun, field?: string, date?: (item: unknown) => string | null): Reader =>
  (result) => {
    const items = field === undefined ? list(result) : isRecord(result) ? list(result[field]) : null;
    if (items === null) return null;
    return {
      counts: { [noun]: items.length },
      ...(date === undefined ? {} : { dates: items.map(date) }),
      complete: isRecord(result) ? flag(result.complete) : null,
    };
  };

/** A result that is one thing: an object, counted once as `noun`. */
const one =
  (noun: ToolSummaryNoun): Reader =>
  (result) =>
    isRecord(result) ? { counts: { [noun]: 1 } } : null;

const READERS: Readonly<Record<string, Reader>> = {
  slack_workspaces_list: listed('workspaces', 'workspaces'),
  slack_workspace_show: one('workspaces'),
  slack_channels: listed('channels', 'channels'),
  slack_people: listed('people', 'people'),
  slack_search: listed('messages', 'hits', slackRowDate),
  slack_read: listed('messages', 'rows', slackRowDate),
  // A thread, parent first: the parent is a message too, and on a continuation page there is none.
  slack_thread: (result) => {
    if (!isRecord(result)) return null;
    const replies = list(result.replies);
    if (replies === null) return null;
    const rows = isRecord(result.parent) ? [result.parent, ...replies] : replies;
    return {
      counts: { threads: 1, messages: rows.length },
      dates: rows.map(slackRowDate),
      complete: flag(result.complete),
    };
  },
  gmail_inboxes_list: listed('inboxes', 'inboxes'),
  gmail_inbox_show: one('inboxes'),
  gmail_labels_list: listed('labels', 'labels'),
  gmail_contacts_search: listed('people', 'contacts'),
  // Rows are threads, or messages with `kind: "messages"`; `hasMore` is the only word on whether rows were left.
  gmail_search: (result) => {
    if (!isRecord(result)) return null;
    const rows = list(result.rows);
    if (rows === null) return null;
    const complete = flag(result.complete);
    const more = flag(result.hasMore);
    return {
      counts: { [result.kind === 'messages' ? 'messages' : 'threads']: rows.length },
      dates: rows.map(gmailDate),
      complete: complete === null && more === null ? null : complete !== false && more !== true,
    };
  },
  gmail_message_get: (result) =>
    isRecord(result) && isRecord(result.message)
      ? { counts: { messages: 1 }, dates: [gmailDate(result.message)] }
      : null,
  // `messageCount` counts the thread's messages; `messages` holds those that fitted, oldest first.
  gmail_thread_get: (result) => {
    if (!isRecord(result) || !isRecord(result.thread)) return null;
    const messages = list(result.thread.messages) ?? [];
    const total = result.thread.messageCount;
    const count = typeof total === 'number' && Number.isSafeInteger(total) && total >= 0 ? total : messages.length;
    return {
      counts: { threads: 1, messages: count },
      dates: messages.map(gmailDate),
      complete: result.thread.truncated === true ? false : null,
    };
  },
  events_catalogue_list: listed('events'),
  events_catalogue_show: one('events'),
  events_sources_list: listed('sources'),
  events_source_show: one('sources'),
  events_rules_list: listed('workflows'),
  events_rule_show: listed('versions'),
  events_targets_list: listed('targets'),
  events_judges_list: listed('judges'),
  events_judge_show: one('judges'),
  events_judge_kinds_list: (result) => listed('kinds')(result) ?? listed('kinds', 'kinds')(result),
  events_workflow_events_list: listed('schemas', 'schemas'),
  events_workflow_events_show: one('schemas'),
  events_rule_check: listed('problems', 'problems'),
  events_rule_test: (result) => listed('steps', 'path')(result) ?? one('steps')(result),
  events_rule_simplify: listed('proposals', 'proposals'),
  comms_channels_available: (result) => listed('channels')(result) ?? listed('channels', 'channels')(result),
  comms_orgs_list: listed('organisations', 'organisations'),
};

/** A refusal's own code, `{ error: { code } }`, when it is a closed word. */
function errorCode(result: unknown): string | null {
  if (!isRecord(result) || !isRecord(result.error)) return null;
  const code = result.error.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/u.test(code) ? code : null;
}

function parsed(text: string): unknown {
  if (Buffer.byteLength(text) > PARSE_MAX_BYTES) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * A look-up's summary (§2): `tool` as the gateway names it (`slack_search`), whether it succeeded, and its result's text
 * blocks as Claude handed them back. The first block is the result's JSON and is read for its shape; a later one is a
 * note beside it (the update notice). Counts come only from a shape this tool is known to return; dates only from its
 * messages, the newest and the oldest; and a refusal is its code alone.
 */
export function toolSummary(tool: string, ok: boolean, texts: readonly string[]): ToolSummaryV1 {
  const size = texts.reduce((total, text) => total + Buffer.byteLength(text), 0);
  const result = texts.length === 0 ? undefined : (parsed(texts[0] as string) ?? parsed(texts.join('\n')));
  if (!ok) return { kind: 'error', code: errorCode(result), size };
  const reader = Object.hasOwn(READERS, tool) ? READERS[tool] : undefined;
  const read = reader === undefined || result === undefined ? null : reader(result);
  if (read === null) return { kind: 'other', size };
  const dates = (read.dates ?? []).filter((date): date is string => date !== null).sort();
  return {
    kind: 'counted',
    counts: read.counts,
    newest: dates.at(-1) ?? null,
    oldest: dates[0] ?? null,
    complete: read.complete ?? null,
    size,
  };
}
